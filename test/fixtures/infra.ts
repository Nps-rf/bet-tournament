import { execFileSync } from 'node:child_process';
import { GenericContainer, StartedTestContainer, Wait } from 'testcontainers';
import { readConfig } from '../../src/config/config';

export async function startPostgres() {
  const postgres = await new GenericContainer('postgres:16-alpine')
    .withEnvironment({ POSTGRES_PASSWORD: 'test' })
    .withExposedPorts(5432)
    .withWaitStrategy(Wait.forLogMessage(/database system is ready to accept connections/, 2))
    .start();
  const url = `postgresql://postgres:test@${postgres.getHost()}:${postgres.getMappedPort(5432)}/postgres`;
  execFileSync(process.execPath, ['node_modules/node-pg-migrate/bin/node-pg-migrate.js', 'up'], {
    env: { ...process.env, DATABASE_URL: url },
  });
  return { postgres, url };
}

export async function startRabbit() {
  return new GenericContainer('rabbitmq:4-alpine')
    .withEnvironment({ RABBITMQ_DEFAULT_USER: 'test', RABBITMQ_DEFAULT_PASS: 'test' })
    .withExposedPorts(5672)
    .withWaitStrategy(Wait.forLogMessage(/Server startup complete/))
    .start();
}
export function config(url: string, rabbit?: StartedTestContainer) {
  return readConfig({
    DATABASE_URL: url,
    RABBITMQ_URL: rabbit
      ? `amqp://test:test@${rabbit.getHost()}:${rabbit.getMappedPort(5672)}`
      : 'amqp://localhost',
  });
}
