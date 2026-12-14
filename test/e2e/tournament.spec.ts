import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ChannelModel, ConfirmChannel, connect } from 'amqplib';
import { setTimeout as delay } from 'node:timers/promises';
import request from 'supertest';
import type { StartedTestContainer } from 'testcontainers';
import { demo, scenarios } from '../../producer/scenarios';
import { AppModule } from '../../src/app.module';
import { Config } from '../../src/config/config';
import { BetsService } from '../../src/bets/bets.service';
import { BetsRepository } from '../../src/bets/bets.repository';
import { parseEvent, SETTLED, ROLLBACK } from '../../src/bets/domain/events';
import { LeaderboardRepository } from '../../src/leaderboard/leaderboard.repository';
import { Database } from '../../src/database/database';
import { declareTopology, EXCHANGE, DLQ, QUEUE } from '../../src/rabbitmq/topology';
import { config, startPostgres, startRabbit } from '../fixtures/infra';
import { settled } from '../fixtures/events';

let postgres: StartedTestContainer, rabbit: StartedTestContainer;
let publisher: ChannelModel, channel: ConfirmChannel;
let cfg: Config;
let db: Database;
let app: INestApplication;

async function eventually(assertion: () => Promise<void>) {
  const deadline = Date.now() + 15000;
  for (;;) {
    try {
      await assertion();
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await delay(50);
    }
  }
}
async function openPublisher() {
  publisher = await connect(cfg.RABBITMQ_URL);
  publisher.on('error', () => {});
  channel = await publisher.createConfirmChannel();
  await declareTopology(channel);
}
async function start(overrides: Partial<Config> = {}) {
  app = await NestFactory.create(AppModule.register({ ...cfg, ...overrides }), {
    logger: false,
    abortOnError: false,
  });
  await app.init();
  await eventually(async () => {
    await request(app.getHttpServer()).get('/health').expect(200);
  });
}
function get(id: string) {
  return request(app.getHttpServer()).get('/leaderboard').set('X-Player-Id', id);
}
function publish(key: string, payload: unknown) {
  channel.publish(EXCHANGE, key, Buffer.from(JSON.stringify(payload)), { persistent: true });
}
// Single prefetch in this suite makes this marker a FIFO barrier. Races use multiple pg connections in integration tests.
async function flush() {
  publish(SETTLED, settled('marker', '0', 'marker').data);
  await channel.waitForConfirms();
  await eventually(async () => {
    expect((await db.pool.query("SELECT 1 FROM bets WHERE bet_id='marker'")).rowCount).toBe(1);
  });
}
beforeAll(async () => {
  const [pg, broker] = await Promise.all([startPostgres(), startRabbit()]);
  postgres = pg.postgres;
  rabbit = broker;
  cfg = { ...config(pg.url, rabbit), PREFETCH: 1 };
  db = new Database(cfg);
  await openPublisher();
});
afterAll(async () => {
  await publisher?.close().catch(() => {});
  await db?.onApplicationShutdown();
  await Promise.all([postgres?.stop(), rabbit?.stop()]);
});
beforeEach(async () => {
  await db.pool.query('TRUNCATE bets,player_scores');
  await channel.purgeQueue(QUEUE);
  await channel.purgeQueue(DLQ);
});
afterEach(async () => {
  await app?.close();
});

test('a temporary database outage returns 503, distinct from an empty tournament or a broken query', async () => {
  await start();
  const read = jest.spyOn(app.get(LeaderboardRepository), 'read');
  for (const code of ['ENOTFOUND', 'ECONNREFUSED', '57P03']) {
    read.mockRejectedValueOnce(Object.assign(new Error('internal connection detail'), { code }));
    const result = await get('alice').expect(503);
    expect(result.text).not.toContain('internal connection detail');
  }
  read.mockRejectedValueOnce(Object.assign(new Error('broken query'), { code: '42601' }));
  await get('alice').expect(500);
  await get('alice').expect(200, { top: [], me: { playerId: 'alice', points: 0, position: null } });
});

test('a read-only writer pauses consumption until the pending rollback can commit', async () => {
  await start();
  publish(SETTLED, settled('reverse-me').data);
  await flush();
  expect((await get('alice')).body.me.points).toBe(15);

  const admin = await db.pool.connect();
  try {
    // PostgreSQL applies database defaults at login. Retire every pre-failover session.
    await admin.query('ALTER DATABASE postgres SET default_transaction_read_only TO on');
    const pool = app.get(Database).pool;
    const clients = await Promise.all(
      Array.from({ length: pool.totalCount }, () => pool.connect()),
    );
    for (const client of clients) client.release(true);
    publish(ROLLBACK, { betId: 'reverse-me' });
    await channel.waitForConfirms();
    await eventually(async () => {
      expect(await channel.checkQueue(QUEUE)).toMatchObject({ consumerCount: 0, messageCount: 1 });
      await request(app.getHttpServer())
        .get('/health')
        .expect(503)
        .expect({ postgres: false, rabbitmq: false });
    });
    expect((await channel.checkQueue(DLQ)).messageCount).toBe(0);
    expect((await get('alice')).body.me.points).toBe(15);
  } finally {
    await admin.query('ALTER DATABASE postgres RESET default_transaction_read_only');
    admin.release();
  }
  await eventually(async () => {
    await request(app.getHttpServer()).get('/health').expect(200);
    expect((await get('alice')).body.me.points).toBe(0);
  });
  expect((await channel.checkQueue(DLQ)).messageCount).toBe(0);
  expect((await db.pool.query("SELECT status FROM bets WHERE bet_id='reverse-me'")).rows).toEqual([
    { status: 'rolled_back' },
  ]);
});

test('equivalent numeric IDs settle once and cancel across JSON encodings', async () => {
  await start();
  const raw = (betId: string, playerId: string) =>
    Buffer.from(
      JSON.stringify({
        ...settled('unused').data,
        betId: JSON.rawJSON(betId),
        playerId: JSON.rawJSON(playerId),
      }),
    );
  const player = '9007199254740993';
  channel.publish(EXCHANGE, SETTLED, raw('42', player));
  channel.publish(EXCHANGE, SETTLED, raw('42.0', '90071992547409930e-1'));
  publish(SETTLED, settled('0042', '7', player).data);
  await flush();
  expect((await get(player)).body.me.points).toBe(22);
  channel.publish(EXCHANGE, ROLLBACK, Buffer.from('{"betId":4.2e1}'));
  await channel.waitForConfirms();
  await eventually(async () => {
    expect((await get(player)).body.me.points).toBe(7);
  });
  expect((await channel.checkQueue(DLQ)).messageCount).toBe(0);
  expect(
    (
      await db.pool.query('SELECT bet_id,status FROM bets WHERE player_id=$1 ORDER BY bet_id', [
        player,
      ])
    ).rows,
  ).toEqual([
    { bet_id: '0042', status: 'settled' },
    { bet_id: '42', status: 'rolled_back' },
  ]);
});

test('demo, duplicates, unknown player, invalid header and a full rollback payload', async () => {
  await start();
  await request(app.getHttpServer()).get('/leaderboard').expect(400);
  await get('').expect(400);
  await get('new').expect(200, { top: [], me: { playerId: 'new', points: 0, position: null } });
  for (const event of [...demo(), ...demo(), ...scenarios(['early-rollback'])])
    publish(event.key, event.payload);
  publish(ROLLBACK, { ...settled('demo-b1', '999', 'wrong-player').data });
  await flush();
  const alice = { playerId: 'alice', points: 16, position: 1 };
  await get('alice').expect(200, { top: [alice], me: alice });
  await get('bob').expect(200, {
    top: [alice],
    me: { playerId: 'bob', points: 0, position: null },
  });
});

test('malformed, unsupported and conflicting messages go to DLQ without blocking reads', async () => {
  await start();
  channel.publish(EXCHANGE, SETTLED, Buffer.from('{'));
  publish(SETTLED, { betId: 'incomplete' });
  publish(SETTLED, settled('b', '15', 'alice', 'ZZZ').data);
  publish(SETTLED, settled('a').data);
  publish(SETTLED, settled('a', '99').data);
  await flush();
  await eventually(async () => {
    expect((await channel.checkQueue(DLQ)).messageCount).toBe(4);
  });
  expect((await get('alice')).body.me.points).toBe(15);
});

test('loss of the channel after COMMIT redelivers the event without incrementing twice', async () => {
  publish(SETTLED, settled('lost-ack').data);
  await channel.waitForConfirms();
  const interrupted = await publisher.createChannel();
  const msg = await interrupted.get(QUEUE, { noAck: false });
  if (!msg) throw new Error('Expected delivery');
  await new BetsService(db, new BetsRepository(), cfg).handle(
    parseEvent(msg.fields.routingKey, msg.content.toString()),
  );
  await interrupted.close();
  expect((await channel.checkQueue(QUEUE)).messageCount).toBe(1);
  await start();
  await flush();
  expect((await get('alice')).body.me.points).toBe(15);
});

test('retries an interrupted write and consumers reconnect after a broker restart', async () => {
  await start();
  const writes = jest
    .spyOn(app.get(BetsRepository), 'addProfit')
    .mockImplementationOnce(async (client) => {
      await client.query('SELECT pg_terminate_backend(pg_backend_pid())');
    });
  publish(SETTLED, settled('retry').data);
  await flush();
  expect((await get('alice')).body.me.points).toBe(15);
  expect(writes).toHaveBeenCalledTimes(2);
  expect((await channel.checkQueue(DLQ)).messageCount).toBe(0);
  await publisher.close();
  expect((await rabbit.exec(['rabbitmqctl', 'stop_app'])).exitCode).toBe(0);
  await eventually(async () => {
    await request(app.getHttpServer()).get('/health').expect(503);
  });
  expect((await rabbit.exec(['rabbitmqctl', 'start_app'])).exitCode).toBe(0);
  await eventually(async () => {
    await request(app.getHttpServer()).get('/health').expect(200);
  });
  await openPublisher();
  publish(SETTLED, settled('after').data);
  await channel.waitForConfirms();
  await eventually(async () => {
    expect((await get('alice')).body.me.points).toBe(30);
  });
});

test('real tie at the cutoff and a last place outside the top', async () => {
  await start();
  for (const e of scenarios(['ties'])) publish(e.key, e.payload);
  await flush();
  const result = await get('p101').expect(200);
  expect(result.body.top).toHaveLength(100);
  expect(result.body.top[99]).toEqual({ playerId: 'p100', points: 2, position: 100 });
  expect(result.body.me).toEqual({ playerId: 'p101', points: 2, position: 101 });
  expect((await get('p102')).body.me.position).toBe(102);
});

for (const scoring of ['cumulative', 'per_bet', 'fractional'] as const) {
  for (const ranking of ['ordinal', 'competition', 'competition_with_ties'] as const) {
    test(`${scoring} + ${ranking}`, async () => {
      await start({ SCORING_MODE: scoring, RANKING_MODE: ranking });
      for (const player of ['a', 'b']) {
        publish(SETTLED, settled(player + '1', '1.7', player).data);
        publish(SETTLED, settled(player + '2', '0.7', player).data);
      }
      await flush();
      const { body } = await get('b').expect(200);
      const points = { cumulative: 2, per_bet: 1, fractional: 2.4 }[scoring];
      expect(body.me).toEqual({ playerId: 'b', points, position: ranking === 'ordinal' ? 2 : 1 });
      expect(body.top[1]).toEqual(body.me);
    });
  }
}
