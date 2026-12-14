-- Up Migration
CREATE TABLE bets (
  bet_id text PRIMARY KEY,
  player_id text,
  currency text,
  stake numeric CHECK (stake >= 0),
  win_amount numeric CHECK (win_amount >= 0),
  exchange_rate numeric CHECK (exchange_rate > 0),
  profit_usd numeric CHECK (profit_usd >= 0 AND profit_usd = win_amount * exchange_rate),
  status text NOT NULL CHECK (status IN ('settled', 'rolled_back')),
  settled_at timestamptz,
  rolled_back_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'rolled_back') = (rolled_back_at IS NOT NULL)),
  CHECK (
    num_nonnulls(player_id, currency, stake, win_amount, exchange_rate, profit_usd, settled_at) = 7
    OR (status = 'rolled_back' AND
      num_nonnulls(player_id, currency, stake, win_amount, exchange_rate, profit_usd, settled_at) = 0)
  )
);

CREATE TABLE player_scores (
  player_id text COLLATE "C" PRIMARY KEY,
  total_profit_usd numeric NOT NULL CHECK (total_profit_usd >= 0),
  total_per_bet_points numeric NOT NULL CHECK (
    total_per_bet_points >= 0 AND total_per_bet_points = floor(total_per_bet_points)
    AND total_per_bet_points <= total_profit_usd
  ),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX scores_cumulative ON player_scores (floor(total_profit_usd) DESC, player_id);
CREATE INDEX scores_fractional ON player_scores (total_profit_usd DESC, player_id);
CREATE INDEX scores_per_bet ON player_scores (total_per_bet_points DESC, player_id);

-- Down Migration
DROP TABLE player_scores;
DROP TABLE bets;
