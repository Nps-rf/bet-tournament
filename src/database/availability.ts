// Node socket errors and PostgreSQL connection, shutdown, startup and capacity failures.
const unavailableCodes = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  '57P01',
  '57P02',
  '57P03',
  '53300',
]);

export function databaseUnavailable(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = 'code' in error ? error.code : null;
  if (typeof code === 'string' && (code.startsWith('08') || unavailableCodes.has(code)))
    return true;
  // pg and pg-pool also emit connection errors without a SQLSTATE.
  return (
    error instanceof Error &&
    /^(Connection terminated|timeout exceeded when trying to connect)/i.test(error.message)
  );
}

// SQLSTATE read_only_sql_transaction. Reads may still work on this connection.
export function readOnlyTransaction(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === '25006';
}
