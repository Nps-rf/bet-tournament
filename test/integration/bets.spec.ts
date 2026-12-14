import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync } from 'node:fs';
import type { StartedTestContainer } from 'testcontainers';
import { Database } from '../../src/database/database';
import { BetsRepository } from '../../src/bets/bets.repository';
import { BetsService } from '../../src/bets/bets.service';
import { BetEvent } from '../../src/bets/domain/events';
import { LeaderboardRepository } from '../../src/leaderboard/leaderboard.repository';
import { Config } from '../../src/config/config';
import { startPostgres, config } from '../fixtures/infra';
import { rollback, settled } from '../fixtures/events';

let postgres: StartedTestContainer;
let db: Database;
let cfg: Config;
let bets: BetsService;
const reconcile = readFileSync('scripts/reconcile.sql', 'utf8');

beforeAll(async () => {
  const started = await startPostgres();
  postgres = started.postgres;
  cfg = config(started.url);
  db = new Database(cfg);
  bets = new BetsService(db, new BetsRepository(), cfg);
});
afterAll(async () => {
  await db?.onApplicationShutdown();
  await postgres?.stop();
});
beforeEach(async () => {
  await db.pool.query('TRUNCATE bets,player_scores');
});
function scores(
  scoring: Config['SCORING_MODE'] = 'cumulative',
  ranking: Config['RANKING_MODE'] = 'ordinal',
  id = 'alice',
) {
  return new LeaderboardRepository(db, {
    ...cfg,
    SCORING_MODE: scoring,
    RANKING_MODE: ranking,
  }).read(id);
}

describe('atomic bet transitions', () => {
  afterEach(async () => {
    expect((await db.pool.query(reconcile)).rows).toEqual([]);
  });
  test('survives a disconnected transaction and safely retries in the same process', async () => {
    await promisify(execFile)(
      process.execPath,
      ['--require', 'tsx/cjs', 'test/fixtures/transaction-worker.ts'],
      {
        env: { ...process.env, TEST_DATABASE_URL: cfg.DATABASE_URL },
        timeout: 20000,
      },
    );
    expect(await scores()).toMatchObject([{ player_id: 'alice', points: '15' }]);
  });

  test('zero contributions need no aggregate, even when cancelled', async () => {
    await bets.handle(settled('zero', '0.00'));
    expect((await db.pool.query('SELECT 1 FROM player_scores')).rowCount).toBe(0);
    expect((await db.pool.query(reconcile)).rows).toEqual([]);
    await bets.handle(rollback('zero'));
    await bets.handle(settled('zero', '9'));
    expect((await db.pool.query('SELECT status FROM bets')).rows).toEqual([
      { status: 'rolled_back' },
    ]);
    expect(await scores()).toEqual([]);
  });

  test('zero contributions do not lock an existing score row', async () => {
    await bets.handle(settled('positive', '0.70'));
    await db.transaction(async (client) => {
      await client.query("SELECT 1 FROM player_scores WHERE player_id='alice' FOR UPDATE");
      await bets.handle(settled('empty', '0'));
      await bets.handle(rollback('empty'));
    });
    expect(Number((await scores('fractional'))[0]?.points)).toBe(0.7);
  });

  test('reconciliation still detects a missing positive fractional aggregate', async () => {
    await bets.handle(settled('fraction', '0.70'));
    await db.pool.query('DELETE FROM player_scores');
    expect((await db.pool.query(reconcile)).rows).toMatchObject([
      { player_id: 'alice', expected_usd: '0.7', actual_usd: '0' },
    ]);
    await expect(bets.handle(rollback('fraction'))).rejects.toThrow('Missing player aggregate');
    expect((await db.pool.query('SELECT status FROM bets')).rows).toEqual([{ status: 'settled' }]);
    await db.pool.query(
      "INSERT INTO player_scores (player_id,total_profit_usd,total_per_bet_points) VALUES ('alice',0.7,0)",
    );
  });

  test('100 concurrent settlements and rollbacks apply once', async () => {
    await Promise.all(Array.from({ length: 100 }, () => bets.handle(settled('a'))));
    expect(await scores()).toMatchObject([{ points: '15' }]);
    await Promise.all(Array.from({ length: 100 }, () => bets.handle(rollback('a'))));
    expect(await scores()).toEqual([]);
  });
  test('100 concurrent bets on one player preserve both sums', async () => {
    await Promise.all(
      Array.from({ length: 100 }, (_, i) => bets.handle(settled(String(i), '1.77'))),
    );
    expect(await scores()).toMatchObject([{ points: '177' }]);
    expect(await scores('per_bet')).toMatchObject([{ points: '100' }]);
  });
  test('cancellation wins every interleaving', async () => {
    await bets.handle(rollback('early'));
    await bets.handle(settled('early'));
    await Promise.all(
      Array.from({ length: 25 }, (_, i) =>
        Promise.all(
          (i % 2
            ? [rollback(String(i)), settled(String(i))]
            : [settled(String(i)), rollback(String(i))]
          ).map((e) => bets.handle(e)),
        ),
      ),
    );
    expect(await scores()).toEqual([]);
    expect((await db.pool.query("SELECT * FROM bets WHERE status='rolled_back'")).rowCount).toBe(
      26,
    );
  });
  test('identical values compare by instant and amount, conflicts are rejected', async () => {
    const first = settled('a');
    await bets.handle(first);
    await bets.handle({
      ...first,
      data: { ...first.data, settledAt: '2026-01-10T15:00:00+03:00', stake: '10.00' },
    });
    await expect(bets.handle(settled('a', '99'))).rejects.toThrow('conflicting_settlement');
    await expect(bets.handle(settled('a', '15', 'bob'))).rejects.toThrow('conflicting_settlement');
    expect(await scores()).toMatchObject([{ player_id: 'alice', points: '15' }]);
  });
  test('rollback removes the historical contribution when the currency is no longer configured', async () => {
    const oldBet = settled('a', '10', 'alice', 'EUR');
    await bets.handle(oldBet);
    await bets.handle(settled('b', '0.5'));
    const changed = new BetsService(db, new BetsRepository(), {
      ...cfg,
      EXCHANGE_RATES: { USD: '1' },
    });
    await changed.handle(oldBet);
    expect(await scores()).toMatchObject([{ points: '12' }]);
    await changed.handle(rollback('a'));
    expect(await scores()).toEqual([]);
    expect(Number((await scores('fractional'))[0]?.points)).toBe(0.5);
  });
  test('the fractional remainder is restored on reversal', async () => {
    await bets.handle(settled('a', '0.70'));
    await bets.handle(settled('b', '0.70'));
    expect(await scores()).toMatchObject([{ points: '1' }]);
    expect(await scores('per_bet')).toEqual([]);
    expect(Number((await scores('fractional'))[0]?.points)).toBe(1.4);
    await bets.handle(rollback('b'));
    expect(await scores()).toEqual([]);
    expect(Number((await scores('fractional'))[0]?.points)).toBe(0.7);
  });
  test('an error between writes rolls back the settlement', async () => {
    const repo = new BetsRepository();
    jest.spyOn(repo, 'addProfit').mockRejectedValueOnce(new Error('interrupted'));
    const failing = new BetsService(db, repo, cfg);
    await expect(failing.handle(settled('a'))).rejects.toThrow('interrupted');
    expect((await db.pool.query('SELECT * FROM bets')).rows).toEqual([]);
    await bets.handle(settled('a'));
    expect(await scores()).toMatchObject([{ points: '15' }]);
  });
  test('replay and permutations match an independent model of cents', async () => {
    let seed = 73;
    const random = () => (seed = (seed * 16807) % 2147483647);
    const events: BetEvent[] = [];
    const expected = new Map<string, number>();
    for (let i = 0; i < 80; i++) {
      const id = String(i),
        player = 'p' + (random() % 8),
        cents = random() % 2000;
      const event = settled(id, (cents / 100).toFixed(2), player);
      events.push(event, event);
      if (random() % 3 === 0) events.push(rollback(id), rollback(id));
      else expected.set(player, (expected.get(player) ?? 0) + cents);
    }
    for (let i = events.length - 1; i > 0; i--) {
      const j = random() % (i + 1);
      [events[i], events[j]] = [events[j]!, events[i]!];
    }
    for (const batch of [events, [...events].reverse()]) {
      await db.pool.query('TRUNCATE bets,player_scores');
      for (let i = 0; i < batch.length; i += 10) {
        await Promise.all(batch.slice(i, i + 10).map((e) => bets.handle(e)));
        expect((await db.pool.query(reconcile)).rows).toEqual([]);
      }
      const rows = await scores('fractional');
      expect(new Map(rows.map((r) => [r.player_id, Math.round(Number(r.points) * 100)]))).toEqual(
        expected,
      );
    }
  });
});

describe('rank boundaries', () => {
  beforeEach(async () => {
    await db.pool.query(`INSERT INTO player_scores(player_id,total_profit_usd,total_per_bet_points)
      SELECT 'player-'||lpad(i::text,3,'0'),CASE WHEN i IN (100,101) THEN 2 ELSE 103-i END,
        CASE WHEN i IN (100,101) THEN 2 ELSE 103-i END FROM generate_series(1,102) i`);
  });
  test.each(['ordinal', 'competition', 'competition_with_ties'] as const)('%s', async (mode) => {
    const rows = await scores('cumulative', mode, 'player-101');
    expect(rows.filter((r) => r.in_top)).toHaveLength(mode === 'competition_with_ties' ? 101 : 100);
    expect(rows[0]).toMatchObject({ position: '1', player_id: 'player-001' });
    expect(rows[99]).toMatchObject({ position: '100', player_id: 'player-100' });
    expect(rows[100]).toMatchObject({
      position: mode === 'ordinal' ? '101' : '100',
      player_id: 'player-101',
    });
    const last = await scores('cumulative', mode, 'player-102');
    expect(last.at(-1)).toMatchObject({ position: '102', in_top: false });
  });
  test('equal displayed scores ignore fractional remainders', async () => {
    await db.pool.query(
      "UPDATE player_scores SET total_profit_usd=2.9 WHERE player_id='player-101'",
    );
    expect((await scores('cumulative', 'competition', 'player-101')).at(-1)?.position).toBe('100');
    expect((await scores('fractional', 'ordinal', 'player-101'))[99]?.player_id).toBe('player-101');
  });
});
