import { parseArgs } from 'node:util';
import { ROLLBACK, SETTLED, parseEvent } from '../src/bets/domain/events';

const MODULUS = 2147483647;
const date = '2026-01-10T12:00:00Z';
function settlement(
  betId: string,
  playerId: string,
  winAmount: string,
  currency = 'USD',
  stake = '10',
  settledAt = date,
) {
  const payload = { betId, playerId, stake, winAmount, currency, settledAt };
  parseEvent(SETTLED, JSON.stringify(payload));
  return {
    key: SETTLED,
    payload: { ...payload, stake: JSON.rawJSON(stake), winAmount: JSON.rawJSON(winAmount) },
  };
}
function rollback(betId: string) {
  const payload = { betId };
  parseEvent(ROLLBACK, JSON.stringify(payload));
  return { key: ROLLBACK, payload };
}

export function* demo() {
  const foreign = settlement('demo-b2', 'bob', '15', 'EUR');
  yield settlement('demo-a1', 'alice', '15');
  yield settlement('demo-b1', 'bob', '1');
  yield foreign;
  yield foreign;
  yield settlement('demo-a2', 'alice', '0.70');
  yield settlement('demo-a3', 'alice', '0.70');
  yield rollback('demo-b2');
  yield rollback('demo-b2');
  yield foreign;
  yield settlement('demo-lost', 'charlie', '0');
}

function integer(name: string, value: string) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1) throw new Error(`Expected positive integer --${name}`);
  return n;
}
export function* scenarios(args: string[]) {
  const [command, ...rest] = args;
  const { values } = parseArgs({
    args: rest,
    options: {
      'bet-id': { type: 'string' },
      'player-id': { type: 'string' },
      'win-amount': { type: 'string' },
      currency: { type: 'string' },
      stake: { type: 'string' },
      'settled-at': { type: 'string' },
      players: { type: 'string' },
      bets: { type: 'string' },
      seed: { type: 'string' },
    },
  });
  switch (command) {
    case 'demo':
      yield* demo();
      return;
    case 'settled':
      yield settlement(
        values['bet-id'] ?? '',
        values['player-id'] ?? '',
        values['win-amount'] ?? '',
        values.currency ?? 'USD',
        values.stake ?? '',
        values['settled-at'] ?? new Date().toISOString(),
      );
      return;
    case 'rollback':
      yield rollback(values['bet-id'] ?? '');
      return;
    case 'early-rollback':
      yield rollback('early-1');
      yield settlement('early-1', 'early', '500');
      return;
    case 'unknown-currency':
      yield settlement('unknown-1', 'unknown', '1', 'ZZZ');
      return;
    case 'ties':
      for (let i = 1; i <= 102; i++) {
        const player = `p${String(i).padStart(3, '0')}`;
        yield settlement('ties-' + player, player, String(i === 100 ? 2 : 103 - i));
      }
      return;
    case 'generate': {
      const players = integer('players', values.players ?? '1000');
      const count = integer('bets', values.bets ?? '10000');
      const seed = integer('seed', values.seed ?? '42');
      if (seed >= MODULUS) throw new Error('Expected --seed between 1 and 2147483646');
      let state = seed;
      const random = () => (state = (state * 16807) % MODULUS);
      for (let i = 0; i < count; i++) {
        const player = random() % players;
        const cents = random() % 50000;
        const profit = `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
        yield settlement(`gen-${seed}-${players}-${i}`, 'player-' + player, profit);
      }
      return;
    }
    default:
      throw new Error(
        'Expected demo | settled | rollback | generate | ties | early-rollback | unknown-currency',
      );
  }
}
