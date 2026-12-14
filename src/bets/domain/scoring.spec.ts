import { readConfig } from '../../config/config';
import { parseEvent, SETTLED, ROLLBACK } from './events';
import { convert } from './scoring';

const bet = {
  betId: 'x',
  playerId: 'p',
  currency: 'USD',
  stake: '100',
  winAmount: '10',
  settledAt: '2026-01-01T10:00:00Z',
};

describe('net winnings', () => {
  test.each([
    ['10', '1', '10'],
    ['0', '1', '0'],
    ['0.000000000001', '0.000000000001', '0.000000000000000000000001'],
    ['100', '0.29', '29'],
    ['15', '1.15', '17.25'],
    ['999999999999999999.999999999999', '1', '999999999999999999.999999999999'],
  ])('%s × %s = %s without subtracting stake', (winAmount, rate, expected) => {
    expect(convert({ ...bet, winAmount }, { USD: rate }).profit).toBe(expected);
  });
  test('unconfigured currency', () => {
    expect(() => convert(bet, {})).toThrow('unknown_currency');
  });
  test('preserves numeric tokens beyond floating point precision', () => {
    const raw = JSON.stringify({
      ...bet,
      winAmount: JSON.rawJSON('999999999999999999.000000000001'),
    });
    expect(parseEvent(SETTLED, raw).data).toMatchObject({
      winAmount: '999999999999999999.000000000001',
    });
  });
  test.each([
    { stake: -1 },
    { playerId: '' },
    { winAmount: '-2' },
    { currency: 'eur' },
    { winAmount: 0.0000000000001 },
    { settledAt: 'today' },
    { settledAt: '2026-01-01T12:00:00.1234567Z' },
    { betId: null },
  ])('rejects invalid %j', (change) => {
    expect(() => parseEvent(SETTLED, JSON.stringify({ ...bet, ...change }))).toThrow(
      'invalid_settlement',
    );
  });
  test('accepts both rollback formats and ignores supplied amounts', () => {
    const event = parseEvent(ROLLBACK, '{"betId":"x"}');
    expect(parseEvent(ROLLBACK, JSON.stringify(bet))).toEqual(event);
    expect(event.data).toEqual({ betId: 'x' });
  });
  test('rejects malformed or unknown messages', () => {
    expect(() => parseEvent(ROLLBACK, '{}')).toThrow('invalid_rollback');
    expect(() => parseEvent(SETTLED, '{')).toThrow('invalid_json');
    expect(() => parseEvent('invalid', '{}')).toThrow('unknown_event');
  });
});

describe('rules configuration', () => {
  const base = {
    DATABASE_URL: 'postgres://localhost/tournament',
    RABBITMQ_URL: 'amqp://localhost',
  };
  test('defaults to whole dollars on cumulative winnings and unique places', () => {
    expect(readConfig(base)).toMatchObject({ SCORING_MODE: 'cumulative', RANKING_MODE: 'ordinal' });
  });
  test.each([
    { SCORING_MODE: 'bad' },
    { RANKING_MODE: 'bad' },
    { PREFETCH: '0' },
    { EXCHANGE_RATES: '{}' },
    { EXCHANGE_RATES: '{"USD":2}' },
    { EXCHANGE_RATES: '{"USD":1,"EUR":0}' },
    { EXCHANGE_RATES: '{' },
  ])('invalid config %j', (change) => {
    expect(() => readConfig({ ...base, ...change })).toThrow();
  });
});
