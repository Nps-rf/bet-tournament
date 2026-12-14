import { Global, Inject, Injectable, Module, OnApplicationShutdown, Logger } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { CONFIG, type Config } from '../config/config';

@Injectable()
export class Database implements OnApplicationShutdown {
  readonly pool: Pool;
  private readonly logger = new Logger(Database.name);

  constructor(@Inject(CONFIG) config: Config) {
    this.pool = new Pool({
      connectionString: config.DATABASE_URL,
      connectionTimeoutMillis: 3000,
      statement_timeout: 15000,
      idle_in_transaction_session_timeout: 15000,
    });
    this.pool.on('error', (error) => this.logger.error(error.message));
  }

  async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let discard = false;
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        discard = true;
      }
      throw error;
    } finally {
      client.release(discard);
    }
  }

  async onApplicationShutdown() {
    await this.pool.end();
  }
}
@Global()
@Module({ providers: [Database], exports: [Database] })
export class DatabaseModule {}
