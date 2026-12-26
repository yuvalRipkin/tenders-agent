import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readMaxCost } from '../../src/cli/settings.ts';
import { DEFAULT_LIMITS } from '../../src/graph/graph.ts';

describe('readMaxCost', () => {
  it('takes the flag, then the environment, then the default', () => {
    expect(readMaxCost('0.02', { MAX_COST_USD: '0.03' })).toBe(0.02);
    expect(readMaxCost(undefined, { MAX_COST_USD: '0.03' })).toBe(0.03);
    expect(readMaxCost(undefined, { MAX_COST_USD: '' })).toBe(DEFAULT_LIMITS.maxCostUsd);
    expect(readMaxCost(undefined, {})).toBe(DEFAULT_LIMITS.maxCostUsd);
  });

  it.each(['0', '-1', '$1', 'Infinity', ''])('refuses "%s"', (text) => {
    expect(() => readMaxCost(text, {})).toThrow(/above 0/);
  });

  it('is the same default in the example settings', () => {
    expect(readFileSync('env.example', 'utf8')).toContain(`\nMAX_COST_USD=${DEFAULT_LIMITS.maxCostUsd}\n`);
  });
});
