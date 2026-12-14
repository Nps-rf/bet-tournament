import { Client } from 'pg';
import { leaderboardSql } from '../src/leaderboard/leaderboard.repository';

async function main() {
  if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL for a migrated test database');
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    await db.query('BEGIN');
    // A session-local table shadows the real leaderboard, even when the latter contains data.
    await db.query(
      'CREATE TEMP TABLE player_scores (LIKE public.player_scores INCLUDING ALL) ON COMMIT DROP',
    );
    const sql = leaderboardSql('cumulative', 'ordinal');
    for (const n of [10000, 100000]) {
      await db.query('TRUNCATE pg_temp.player_scores');
      await db.query(
        `INSERT INTO pg_temp.player_scores (player_id,total_profit_usd,total_per_bet_points)
        SELECT i::text,$1::integer-i+1,$1::integer-i+1 FROM generate_series(1,$1::integer) AS i`,
        [n],
      );
      await db.query('ANALYZE pg_temp.player_scores');
      for (const position of [1, n / 2, n]) {
        const id = String(position);
        const warmup = await db.query(sql, [id]);
        if (Number(warmup.rows.find((row) => row.player_id === id)?.position) !== position)
          throw new Error('Unexpected rank');
        const samples = [];
        for (let i = 0; i < 5; i++) {
          const result = await db.query('EXPLAIN (ANALYZE, BUFFERS) ' + sql, [id]);
          const plan = result.rows.map((row) => row['QUERY PLAN']).join('\n');
          const ms = Number(plan.match(/Execution Time: ([\d.]+)/)?.[1]);
          samples.push({ ms, plan });
        }
        const median = samples.sort((a, b) => a.ms - b.ms)[2]!;
        console.log(`players=${n} rank=${id} median=${median.ms}ms`);
        if (process.argv.includes('--plans')) console.log(median.plan);
      }
    }
  } finally {
    await db.end();
  }
}
void main();
