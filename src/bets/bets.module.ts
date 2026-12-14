import { Module } from '@nestjs/common';
import { BetsRepository } from './bets.repository';
import { BetsService } from './bets.service';
import { BetsConsumer } from './bets.consumer';

@Module({ providers: [BetsRepository, BetsService, BetsConsumer], exports: [BetsConsumer] })
export class BetsModule {}
