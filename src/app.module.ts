import { DynamicModule, Module } from '@nestjs/common';
import { ConfigModule, Config } from './config/config';
import { DatabaseModule } from './database/database';
import { BetsModule } from './bets/bets.module';
import { LeaderboardModule } from './leaderboard/leaderboard.module';
import { HealthController } from './health/health.controller';

@Module({
  imports: [DatabaseModule, BetsModule, LeaderboardModule],
  controllers: [HealthController],
})
export class AppModule {
  static register(config: Config): DynamicModule {
    return { module: AppModule, imports: [ConfigModule.register(config)] };
  }
}
