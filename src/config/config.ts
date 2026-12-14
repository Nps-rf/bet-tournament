import { DynamicModule, Global, Module } from '@nestjs/common';
import { z } from 'zod';
import { amount, currency, parseJson } from '../bets/domain/events';

const schema = z.object({
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  RABBITMQ_URL: z.url({ protocol: /^amqps?$/ }),
  EXCHANGE_RATES: z
    .record(
      currency,
      amount.refine((v) => /[1-9]/.test(v)),
    )
    .refine((rates) => /^1(\.0+)?$/.test(rates.USD ?? ''), 'USD must be 1'),
  SCORING_MODE: z.enum(['cumulative', 'per_bet', 'fractional']).default('cumulative'),
  RANKING_MODE: z.enum(['ordinal', 'competition', 'competition_with_ties']).default('ordinal'),
  PREFETCH: z.coerce.number().int().min(1).max(256).default(16),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
});
export type Config = Readonly<z.infer<typeof schema>>;
export const CONFIG = Symbol('config');

export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  let rates: unknown;
  try {
    rates = parseJson(env.EXCHANGE_RATES ?? '{"USD":"1","EUR":"1.15","GBP":"1.30"}');
  } catch {
    throw new Error('Invalid EXCHANGE_RATES JSON');
  }
  const parsed = schema.safeParse({ ...env, EXCHANGE_RATES: rates });
  if (!parsed.success) {
    throw new Error(
      'Invalid configuration: ' + parsed.error.issues.map((i) => i.path.join('.')).join(', '),
    );
  }
  Object.freeze(parsed.data.EXCHANGE_RATES);
  return Object.freeze(parsed.data);
}

@Global()
@Module({})
export class ConfigModule {
  static register(config: Config): DynamicModule {
    return {
      module: ConfigModule,
      providers: [{ provide: CONFIG, useValue: config }],
      exports: [CONFIG],
    };
  }
}
