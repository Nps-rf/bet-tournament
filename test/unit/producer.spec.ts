import { scenarios } from '../../producer/scenarios';

function generate(seed: string) {
  return Array.from(scenarios(['generate', '--seed', seed, '--bets', '10']), (event) =>
    JSON.stringify(event.payload),
  );
}

test.each(['1', '42', '2147483646'])('seed %s produces repeatable, non-empty scores', (seed) => {
  const events = generate(seed);
  expect(events).toEqual(generate(seed));
  expect(events.some((raw) => JSON.parse(raw).winAmount > 0)).toBe(true);
});

test.each(['0', '2147483647', '4294967294'])('rejects degenerate seed %s', (seed) => {
  expect(() => generate(seed)).toThrow('--seed');
});
