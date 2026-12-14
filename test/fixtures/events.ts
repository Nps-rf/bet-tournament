import { BetEvent, ROLLBACK, SETTLED } from '../../src/bets/domain/events';

export function settled(id: string, winAmount = '15', playerId = 'alice', currency = 'USD') {
  return {
    type: SETTLED,
    data: {
      betId: id,
      playerId,
      stake: '10',
      winAmount,
      currency,
      settledAt: '2026-01-10T12:00:00Z',
    },
  } as const;
}
export function rollback(betId: string): BetEvent {
  return { type: ROLLBACK, data: { betId } };
}
