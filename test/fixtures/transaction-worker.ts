import { strict as assert } from 'node:assert';
import { readConfig } from '../../src/config/config';
import { Database } from '../../src/database/database';
import { BetsService } from '../../src/bets/bets.service';
import { BetsRepository } from '../../src/bets/bets.repository';
import { settled } from './events';

// Run outside Jest so an unhandled Client error really terminates this process.
async function main() {
  const config = readConfig({
    DATABASE_URL: process.env.TEST_DATABASE_URL,
    RABBITMQ_URL: 'amqp://localhost',
  });
  const db = new Database(config);
  const repo = new BetsRepository();
  const bets = new BetsService(db, repo, config);
  const event = settled('interrupted');
  try {
    const insert = repo.addProfit;
    repo.addProfit = async (client) => {
      // Only terminate the current test transaction, after its first write.
      await client.query('SELECT pg_terminate_backend(pg_backend_pid())');
    };
    await assert.rejects(bets.handle(event), /terminat|connection/i);
    assert.equal(
      (await db.pool.query("SELECT 1 FROM bets WHERE bet_id='interrupted'")).rowCount,
      0,
    );
    repo.addProfit = insert;
    await bets.handle(event);
    await bets.handle(event);
  } finally {
    await db.onApplicationShutdown();
  }
}
void main();
