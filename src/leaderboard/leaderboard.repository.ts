import { Inject, Injectable } from '@nestjs/common';
import { type Config, CONFIG } from '../config/config';
import { Database } from '../database/database';

const scores = {
  cumulative: 'floor(total_profit_usd)',
  fractional: 'total_profit_usd',
  per_bet: 'total_per_bet_points',
} as const;

// Only the closed set of expressions above enters the query. The player id is always bound.
export function leaderboardSql(scoring: Config['SCORING_MODE'], ranking: Config['RANKING_MODE']) {
  const score = scores[scoring];
  const ordinal = ranking === 'ordinal';
  const pick =
    ranking === 'competition_with_ties'
      ? 'ORDER BY points DESC FETCH FIRST 100 ROWS WITH TIES'
      : 'ORDER BY points DESC, player_id LIMIT 100';
  const rank = ordinal
    ? 'row_number() OVER (ORDER BY points DESC, player_id)'
    : 'rank() OVER (ORDER BY points DESC)';
  const tiedBefore = ordinal ? ' OR (p.points = m.points AND p.player_id < m.player_id)' : '';
  return `
    WITH scores AS NOT MATERIALIZED (
      SELECT player_id, ${score} AS points FROM player_scores WHERE ${score} > 0
    ), leaders AS (
      SELECT * FROM scores ${pick}
    ), ranked AS (
      SELECT *, ${rank} AS position FROM leaders
    )
    SELECT player_id, points, position, true AS in_top FROM ranked
    UNION ALL
    SELECT m.player_id, m.points,
      1 + (SELECT count(*) FROM scores p WHERE p.points > m.points${tiedBefore}),
      false AS in_top
    FROM scores m WHERE m.player_id=$1 AND NOT EXISTS (SELECT 1 FROM ranked WHERE player_id=$1)
    ORDER BY position, player_id`;
}

export type ScoreRow = { player_id: string; points: string; position: string; in_top: boolean };

@Injectable()
export class LeaderboardRepository {
  private readonly sql: string;
  constructor(
    private readonly db: Database,
    @Inject(CONFIG) config: Config,
  ) {
    this.sql = leaderboardSql(config.SCORING_MODE, config.RANKING_MODE);
  }
  async read(id: string) {
    return (await this.db.pool.query<ScoreRow>(this.sql, [id])).rows;
  }
}
