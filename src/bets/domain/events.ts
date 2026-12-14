import Decimal from 'decimal.js';
import { z } from 'zod';

export const SETTLED = 'bet.settled';
export const ROLLBACK = 'bet.rollback';
const ID_LENGTH = 128;
export const identifier = z
  .string()
  .min(1)
  .max(ID_LENGTH)
  .regex(/^[!-~]+$/);
export const amount = z.string().regex(/^(0|[1-9]\d{0,17})(\.\d{1,12})?$/);
export const currency = z.string().regex(/^[A-Z]{3}$/);
const identity = z.object({ betId: identifier });
const settlement = identity.extend({
  playerId: identifier,
  currency,
  stake: amount,
  winAmount: amount,
  settledAt: z.iso
    .datetime({ offset: true })
    // PostgreSQL timestamptz has no year zero and supports offsets up to 15:59.
    .refine(
      (v) =>
        !v.startsWith('0000-') &&
        !/\.\d{7}/.test(v) &&
        /(?:Z|[+-](?:0\d|1[0-5]):[0-5]\d)$/.test(v) &&
        Number.isFinite(Date.parse(v)),
    ),
});
export type Settlement = z.infer<typeof settlement>;
export type BetEvent =
  | { type: typeof SETTLED; data: Settlement }
  | { type: typeof ROLLBACK; data: z.infer<typeof identity> };

export class InvalidEvent extends Error {}

// Normalize numeric IDs before losing their JSON type. Literal strings remain opaque.
function numericId(token: string): string | null {
  const id = new Decimal(token);
  // Bound the exponent before expanding scientific notation to a plain integer.
  if (!id.isInteger() || id.e >= ID_LENGTH) return null;
  // Decimal underflows extremely small exponents to zero. Only literal zero is a valid zero ID.
  if (id.isZero() && !/^-?0(?:\.0+)?(?:e[+-]?\d+)?$/i.test(token)) return null;
  return id.toFixed();
}

export function parseJson(json: string): unknown {
  return JSON.parse(json, (key: string, value: unknown, context?: { source?: string }) => {
    if (typeof value !== 'number') return value;
    const source = context?.source;
    if (!source) return null;
    return key === 'betId' || key === 'playerId' ? numericId(source) : source;
  });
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
