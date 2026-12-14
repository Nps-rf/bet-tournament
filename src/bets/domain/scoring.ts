import Decimal from 'decimal.js';
import { InvalidEvent, Settlement } from './events';

// Two inputs of up to 30 significant digits each. Never round the USD contribution.
const Exact = Decimal.clone({ precision: 60 });

export function convert(bet: Settlement, rates: Readonly<Record<string, string>>) {
  const rate = rates[bet.currency];
  if (!rate) throw new InvalidEvent('unknown_currency');
  const profit = new Exact(bet.winAmount).times(rate);
  return { rate, profit: profit.toFixed() };
}
