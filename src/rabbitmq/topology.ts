import type { Channel } from 'amqplib';
import { SETTLED, ROLLBACK } from '../bets/domain/events';
export const EXCHANGE = 'bets';
export const QUEUE = 'tournament.bets';
export const DLQ = QUEUE + '.dlq';
export async function declareTopology(channel: Channel) {
  await channel.assertExchange(EXCHANGE, 'direct', { durable: true });
  await channel.assertQueue(DLQ, { durable: true });
  await channel.assertQueue(QUEUE, {
    durable: true,
    deadLetterExchange: '',
    deadLetterRoutingKey: DLQ,
  });
  for (const key of [SETTLED, ROLLBACK]) await channel.bindQueue(QUEUE, EXCHANGE, key);
}
