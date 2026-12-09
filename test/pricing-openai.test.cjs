'use strict';

/**
 * The fallback price table had no GPT rows, so a Codex agent on gpt-5 got
 * the default row: about 2.4x its input price and 1.5x its output price.
 * GPT models now resolve to OpenAI rows.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { priceFor, estimateCostUsd } = loadTs('src/main/pricing.ts');

test('GPT models are priced as OpenAI models, not with the default row', () => {
  assert.equal(priceFor('gpt-5').inputPerM, 1.25);
  assert.equal(priceFor('gpt-5.5').outputPerM, 10);
  assert.equal(priceFor('gpt-5-codex').inputPerM, 1.25);
  assert.equal(priceFor('GPT-5-mini').inputPerM, 0.25);
  assert.equal(priceFor('gpt-5-nano').outputPerM, 0.4);
});

test('OpenAI rows bill no cache writes', () => {
  const usd = estimateCostUsd('gpt-5', {
    inputTokens: 1_000_000,
    outputTokens: 1_000_000,
    cacheReadTokens: 1_000_000,
    cacheWriteTokens: 1_000_000
  });
  assert.equal(usd, 1.25 + 10 + 0.125);
});

test('an unknown model still gets the default row', () => {
  assert.equal(priceFor('some-local-model').inputPerM, 3);
  assert.equal(priceFor(undefined).inputPerM, 3);
});

test('OpenCode provider/model refs resolve to the same rows (Phase 8)', () => {
  // Value: protects=an OpenCode agent on openai/gpt-5 is priced as GPT-5, not Sonnet; fails_when=the provider prefix hides the family; why_new=OpenCode refs always carry provider/; seam=none; no_claim=live provider prices
  assert.equal(priceFor('openai/gpt-5').inputPerM, 1.25);
  assert.equal(priceFor('openai/gpt-5-mini').inputPerM, 0.25);
  assert.equal(priceFor('openai/gpt-5-nano').outputPerM, 0.4);
  assert.equal(priceFor('anthropic/claude-sonnet-4-5').inputPerM, 3);
  assert.equal(priceFor('anthropic/claude-opus-4-5').inputPerM, 5);
  assert.equal(priceFor('anthropic/claude-haiku-4-5').inputPerM, 1);
});

test('a local model prices at $0 and is a known price (Phase 8)', () => {
  // Value: protects=a local Qwen4 hour costs $0 in Pulse while its tokens still count; fails_when=local spend is priced as Sonnet or treated as unpriced; why_new=Phase 8; seam=none; no_claim=hardware cost
  const { knownPrice } = loadTs('src/main/pricing.ts');
  const p = priceFor('local/qwen4-opencode');
  assert.deepEqual(p, { inputPerM: 0, outputPerM: 0, cacheReadPerM: 0, cacheWritePerM: 0 });
  assert.equal(priceFor('qwen4-opencode').inputPerM, 0);
  assert.equal(knownPrice('local/qwen4-opencode'), 0);
  assert.equal(knownPrice('openai/gpt-5'), 10);
  assert.equal(estimateCostUsd('local/qwen4-opencode', {
    inputTokens: 1_000_000, outputTokens: 1_000_000, cacheReadTokens: 1_000_000, cacheWriteTokens: 1_000_000
  }), 0);
});
