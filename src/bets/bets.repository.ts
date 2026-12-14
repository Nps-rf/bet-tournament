import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { InvalidEvent, Settlement } from './domain/events';

@Injectable()
export class BetsRepository {
  // A second statement after a conflicting INSERT gets a fresh READ COMMITTED snapshot.
  async alreadyHandled(client: PoolClient, bet: Settlement): Promise<boolean> {
    const {
      rows: [row],
    } = await client.query<{ status: string; identical: boolean }>(
      `SELECT status, (player_id=$2 AND currency=$3 AND stake=$4 AND win_amount=$5
                   AND settled_at=$6) AS identical
       FROM bets WHERE bet_id=$1`,
      [bet.betId, bet.playerId, bet.currency, bet.stake, bet.winAmount, bet.settledAt],
    );
    if (row?.status === 'settled' && !row.identical)
      throw new InvalidEvent('conflicting_settlement');
    return !!row;
  }

  async insertSettlement(client: PoolClient, bet: Settlement, rate: string, profit: string) {
    const insert = await client.query(
      `INSERT INTO bets (bet_id,player_id,currency,stake,win_amount,settled_at,exchange_rate,profit_usd,status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'settled')
       ON CONFLICT (bet_id) DO NOTHING RETURNING bet_id`,
      [
        bet.betId,
        bet.playerId,
        bet.currency,
        bet.stake,
        bet.winAmount,
        bet.settledAt,
        rate,
        profit,
      ],
    );
    return insert.rowCount === 1;
  }

  async addProfit(client: PoolClient, player: string, profit: string) {
    await client.query(
      `INSERT INTO player_scores (player_id,total_profit_usd,total_per_bet_points)
       VALUES ($1,$2::numeric,floor($2::numeric))
       ON CONFLICT (player_id) DO UPDATE SET
         total_profit_usd=player_scores.total_profit_usd+excluded.total_profit_usd,
         total_per_bet_points=player_scores.total_per_bet_points+excluded.total_per_bet_points,
         updated_at=clock_timestamp()`,
      [player, profit],
    );
  }

  async cancel(client: PoolClient, id: string) {
    const tombstone = await client.query(
      `INSERT INTO bets (bet_id,status,rolled_back_at) VALUES ($1,'rolled_back',now())
       ON CONFLICT (bet_id) DO NOTHING`,
      [id],
    );
    if (tombstone.rowCount) return;
    // The condition is rechecked after waiting for any concurrent rollback.
    const {
      rows: [bet],
    } = await client.query<{ player_id: string; profit_usd: string; zero: boolean }>(
      `UPDATE bets SET status='rolled_back',rolled_back_at=clock_timestamp()
       WHERE bet_id=$1 AND status='settled' RETURNING player_id,profit_usd,profit_usd = 0 AS zero`,
      [id],
    );
    if (!bet || bet.zero) return;
    const deduction = await client.query(
      `UPDATE player_scores SET total_profit_usd=total_profit_usd-$2::numeric,
         total_per_bet_points=total_per_bet_points-floor($2::numeric), updated_at=clock_timestamp()
       WHERE player_id=$1`,
      [bet.player_id, bet.profit_usd],
    );
    if (deduction.rowCount !== 1) throw new Error('Missing player aggregate');
  }
}
