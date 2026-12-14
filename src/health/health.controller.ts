import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { BetsConsumer } from '../bets/bets.consumer';
import { Database } from '../database/database';

@Controller('health')
export class HealthController {
  constructor(
    private readonly db: Database,
    private readonly consumer: BetsConsumer,
  ) {}
  @Get()
  async check() {
    const postgres = await this.db.assertWritable().then(
      () => true,
      () => false,
    );
    const rabbitmq = this.consumer.ready;
    const health = { postgres, rabbitmq };
    if (!postgres || !rabbitmq) throw new ServiceUnavailableException(health);
    return health;
  }
}
