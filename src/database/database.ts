import { Global, Inject, Injectable, Module, OnApplicationShutdown, Logger } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { readOnlyTransaction } from './availability';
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

  async assertWritable(): Promise<void> {
    await this.transaction(async (client) => {
      const {
        rows: [settings],
      } = await client.query<{ transaction_read_only: string }>('SHOW transaction_read_only');
      if (settings?.transaction_read_only !== 'off') {
        throw Object.assign(new Error('PostgreSQL connection is read-only'), { code: '25006' });
      }
      await client.query('SELECT 1 FROM bets, player_scores LIMIT 0');
    });
  }

  async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    // pg-pool removes its idle error listener while this client is checked out.
    let connectionError: Error | undefined;
    const onError = (error: Error) => {
      connectionError ??= error;
    };
    client.on('error', onError);
    let discard = false;
    try {
      await client.query('BEGIN');
      const result = await work(client);
      if (connectionError) throw connectionError;
      await client.query('COMMIT');
      return result;
    } catch (error) {
      discard = readOnlyTransaction(error);
      if (!connectionError) {
        try {
          await client.query('ROLLBACK');
        } catch {
          discard = true;
        }
      }
      throw connectionError ?? error;
    } finally {
      client.release(discard || !!connectionError);
      client.off('error', onError);
    }
  }

  async onApplicationShutdown() {
    await this.pool.end();
  }
}
@Global()
@Module({ providers: [Database], exports: [Database] })
export class DatabaseModule {}
