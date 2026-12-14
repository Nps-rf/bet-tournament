import {
  BadRequestException,
  Controller,
  Get,
  Headers,
  ServiceUnavailableException,
} from '@nestjs/common';
import { databaseUnavailable } from '../database/availability';
import { identifier } from '../bets/domain/events';
import { LeaderboardService } from './leaderboard.service';

@Controller('leaderboard')
export class LeaderboardController {
  constructor(private readonly leaderboard: LeaderboardService) {}
  @Get()
  async get(@Headers('x-player-id') header: unknown) {
    const id = identifier.safeParse(header);
    if (!id.success) throw new BadRequestException('Expected X-Player-Id');
    try {
      return await this.leaderboard.get(id.data);
    } catch (error) {
      if (!databaseUnavailable(error)) throw error;
      throw new ServiceUnavailableException('Leaderboard temporarily unavailable', {
        cause: error,
      });
    }
  }
}
