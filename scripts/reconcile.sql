-- No aggregate is required when the active contribution is exactly zero.
-- Players whose last win was reversed can still have a zero aggregate.
WITH expected AS (
  SELECT player_id, sum(profit_usd) AS total, sum(floor(profit_usd)) AS whole
  FROM bets WHERE status = 'settled' AND profit_usd > 0
  GROUP BY player_id
)
SELECT player_id, coalesce(total, 0) AS expected_usd, coalesce(total_profit_usd, 0) AS actual_usd,
       coalesce(whole, 0) AS expected_whole, coalesce(total_per_bet_points, 0) AS actual_whole
FROM expected FULL JOIN player_scores USING (player_id)
WHERE coalesce(total, 0) <> coalesce(total_profit_usd, 0)
   OR coalesce(whole, 0) <> coalesce(total_per_bet_points, 0);
