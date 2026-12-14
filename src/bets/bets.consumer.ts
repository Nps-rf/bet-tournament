import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { connect, Channel, ConsumeMessage } from 'amqplib';
import { setTimeout as delay } from 'node:timers/promises';
import { CONFIG, type Config } from '../config/config';
import { databaseUnavailable, readOnlyTransaction } from '../database/availability';
import { Database } from '../database/database';
import { declareTopology, QUEUE } from '../rabbitmq/topology';
import { BetsService } from './bets.service';
import { InvalidEvent, parseEvent } from './domain/events';

const RETRIES = [1000, 3000, 10000];

@Injectable()
export class BetsConsumer implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(BetsConsumer.name);
  private readonly stop = new AbortController();
  private task?: Promise<void>;
  private connected = false;

  constructor(
    private readonly bets: BetsService,
    private readonly db: Database,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  get ready() {
    return this.connected;
  }

  onApplicationBootstrap() {
    this.task = this.run();
  }
  async onModuleDestroy() {
    this.stop.abort();
    await this.task;
  }

  private async run() {
    let wait = 1000;
    while (!this.stop.signal.aborted) {
      try {
        await this.db.assertWritable();
        await this.consume();
        wait = 1000;
      } catch (error) {
        this.logger.error(error instanceof Error ? error.message : 'Consumer unavailable');
      }
      if (this.stop.signal.aborted) break;
      await delay(wait, undefined, { signal: this.stop.signal }).catch(() => {});
      wait = Math.min(wait * 2, 30000);
    }
  }

  private async consume() {
    const connection = await connect(this.config.RABBITMQ_URL, { timeout: 5000 });
    const { promise, resolve: disconnect } = Promise.withResolvers<void>();
    const pending = new Set<Promise<void>>();
    const session = new AbortController();
    const shutdown = () => disconnect();
    this.stop.signal.addEventListener('abort', shutdown);
    connection.on('error', (err: Error) => this.logger.error(err.message));
    connection.once('close', shutdown);
    try {
      if (this.stop.signal.aborted) return;
      const channel = await connection.createChannel();
      channel.once('close', shutdown);
      channel.on('error', (err: Error) => this.logger.error(err.message));
      await declareTopology(channel);
      await channel.prefetch(this.config.PREFETCH);
      const { consumerTag } = await channel.consume(
        QUEUE,
        (msg) => {
          if (!msg) return disconnect();
          if (session.signal.aborted) return;
          const task = this.deliver(channel, msg, session.signal)
            .catch((err: unknown) => {
              this.logger.error(err instanceof Error ? err.message : 'Delivery interrupted');
              disconnect();
            })
            .finally(() => pending.delete(task));
          pending.add(task);
        },
        { noAck: false },
      );
      this.connected = true;
      this.logger.log('Consumer ready');
      await promise;
      session.abort();
      await channel.cancel(consumerTag).catch(() => {});
    } finally {
      this.connected = false;
      session.abort();
      this.stop.signal.removeEventListener('abort', shutdown);
      await Promise.allSettled(pending);
      // Closing returns outstanding deliveries to the broker, including ambiguous commits.
      await connection.close().catch(() => {});
    }
  }

  private async deliver(channel: Channel, msg: ConsumeMessage, signal: AbortSignal) {
    for (let attempt = 0; !signal.aborted; attempt++) {
      try {
        const event = parseEvent(msg.fields.routingKey, msg.content.toString('utf8'));
        await this.bets.handle(event);
      } catch (error) {
        if (error instanceof InvalidEvent) {
          this.logger.warn({ reason: error.message, key: msg.fields.routingKey });
          channel.reject(msg, false);
          return;
        }
        // Stop this subscription and leave the delivery unacked until we have a writer.
        if (readOnlyTransaction(error)) throw error;
        const wait = RETRIES[attempt];
        if (wait === undefined) {
          // A database outage must not turn a whole queue of valid events into dead letters.
          if (databaseUnavailable(error)) throw error;
          await this.db.assertWritable();
          this.logger.error(error instanceof Error ? error.message : 'Processing failed');
          channel.reject(msg, false);
          return;
        }
        this.logger.warn(`Retrying delivery in ${wait} ms`);
        await delay(wait, undefined, { signal }).catch(() => {});
        continue;
      }
      channel.ack(msg);
      return;
    }
  }
}
