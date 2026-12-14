import { BadRequestException, Controller, Get, Headers } from '@nestjs/common';
import { playerId } from '../bets/domain/events';
import { LeaderboardService } from './leaderboard.service';

@Controller('leaderboard')
export class LeaderboardController {
  constructor(private readonly leaderboard: LeaderboardService) {}
  @Get()
  get(@Headers('x-player-id') header: unknown) {
    const id = playerId.safeParse(header);
    if (!id.success) throw new BadRequestException('Expected X-Player-Id');
    return this.leaderboard.get(id.data);
  }
}
