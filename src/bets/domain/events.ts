import { z } from 'zod';

export const SETTLED = 'bet.settled';
export const ROLLBACK = 'bet.rollback';
export const playerId = z.string().regex(/^[!-~]{1,128}$/);
export const amount = z.string().regex(/^(0|[1-9]\d{0,17})(\.\d{1,12})?$/);
export const currency = z.string().regex(/^[A-Z]{3}$/);
const identity = z.object({ betId: z.string().regex(/^[!-~]{1,128}$/) });
const settlement = identity.extend({
  playerId,
  currency,
  stake: amount,
  winAmount: amount,
  settledAt: z.iso
    .datetime({ offset: true })
    .refine((v) => !/\.\d{7}/.test(v) && Number.isFinite(Date.parse(v))),
});
export type Settlement = z.infer<typeof settlement>;
export type BetEvent =
  | { type: typeof SETTLED; data: Settlement }
  | { type: typeof ROLLBACK; data: z.infer<typeof identity> };

export class InvalidEvent extends Error {}

// Read the numeric token itself before any arithmetic with a JS double.
export function parseJson(json: string): unknown {
  return JSON.parse(json, (_key: string, value: unknown, context?: { source?: string }) =>
    typeof value === 'number' ? context?.source : value,
  );
}

export function parseEvent(type: string, raw: string): BetEvent {
  let payload: unknown;
  try {
    payload = parseJson(raw);
  } catch {
    throw new InvalidEvent('invalid_json');
  }
  if (type === SETTLED) {
    const result = settlement.safeParse(payload);
    if (!result.success) throw new InvalidEvent('invalid_settlement');
    return { type, data: result.data };
  }
  if (type === ROLLBACK) {
    const result = identity.safeParse(payload);
    if (!result.success) throw new InvalidEvent('invalid_rollback');
    return { type, data: result.data };
  }
  throw new InvalidEvent('unknown_event');
}
