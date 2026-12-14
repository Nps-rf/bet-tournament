import { Injectable } from '@nestjs/common';
import { LeaderboardRepository } from './leaderboard.repository';

@Injectable()
export class LeaderboardService {
  constructor(private readonly repository: LeaderboardRepository) {}
  async get(id: string) {
    const rows = await this.repository.read(id);
    const entries = rows.map(({ player_id, points, position }) => ({
      playerId: player_id,
      // Preserve the PostgreSQL decimal as a JSON number even in fractional mode.
      points: JSON.rawJSON(points),
      position: Number(position),
    }));
    return {
      top: entries.filter((_, index) => rows[index]?.in_top),
      me: entries.find((entry) => entry.playerId === id) ?? {
        playerId: id,
        points: 0,
        position: null,
      },
    };
  }
}
