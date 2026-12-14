import { Inject, Injectable } from '@nestjs/common';
import { CONFIG, type Config } from '../config/config';
import { Database } from '../database/database';
import { BetsRepository } from './bets.repository';
import { BetEvent, ROLLBACK } from './domain/events';
import { convert } from './domain/scoring';

@Injectable()
export class BetsService {
  constructor(
    private readonly db: Database,
    private readonly bets: BetsRepository,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  handle(event: BetEvent): Promise<void> {
    return this.db.transaction(async (client) => {
      if (event.type === ROLLBACK) return this.bets.cancel(client, event.data.betId);
      const bet = event.data;
      // A replay of an old bet must not depend on today's exchange rates.
      if (await this.bets.alreadyHandled(client, bet)) return;
      const { rate, profit } = convert(bet, this.config.EXCHANGE_RATES);
      if (!(await this.bets.insertSettlement(client, bet, rate, profit))) {
        await this.bets.alreadyHandled(client, bet);
        return;
      }
      if (profit !== '0') await this.bets.addProfit(client, bet.playerId, profit);
    });
  }
}
