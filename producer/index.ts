import { once } from 'node:events';
import { connect } from 'amqplib';
import { declareTopology, EXCHANGE } from '../src/rabbitmq/topology';
import { scenarios } from './scenarios';

async function main() {
  const url = process.env.RABBITMQ_URL ?? 'amqp://tournament:tournament@127.0.0.1:5672';
  const connection = await connect(url, { timeout: 5000 });
  try {
    const channel = await connection.createConfirmChannel();
    await declareTopology(channel);
    let returned = 0;
    let count = 0;
    channel.on('return', () => {
      returned++;
    });
    for (const { key, payload } of scenarios(process.argv.slice(2))) {
      const writable = channel.publish(EXCHANGE, key, Buffer.from(JSON.stringify(payload)), {
        persistent: true,
        mandatory: true,
        contentType: 'application/json',
      });
      if (!writable) await once(channel, 'drain');
      count++;
      if (count % 250 === 0) await channel.waitForConfirms();
    }
    await channel.waitForConfirms();
    if (returned) throw new Error(`Unrouted messages: ${returned}`);
    console.log(`RabbitMQ confirmed ${count} messages`);
  } finally {
    await connection.close();
  }
}
main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
