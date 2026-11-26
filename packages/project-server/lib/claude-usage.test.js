'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { sumTranscript, advisorSummary } = require('./claude-usage');
const tokenPricing = require('./token-pricing');

// The shape Claude Code wrote for one response with an advisor call
// (claude-sonnet-5-5 executor, --advisor opus, 2026-11-26): three records, one
// per content block, each with the response's whole usage.
const usage = {
  input_tokens: 4, output_tokens: 50, cache_read_input_tokens: 54656, cache_creation_input_tokens: 54828,
  iterations: [
    { type: 'message', input_tokens: 2, output_tokens: 26, cache_read_input_tokens: 0, cache_creation_input_tokens: 54656 },
    { type: 'advisor_message', model: 'claude-opus-5-5', input_tokens: 56239, output_tokens: 209, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    { type: 'message', input_tokens: 2, output_tokens: 24, cache_read_input_tokens: 54656, cache_creation_input_tokens: 172 },
  ],
};
const rec = (content, ts = '2026-11-26T05:00:00.000Z') => JSON.stringify({
  type: 'assistant', timestamp: ts, uuid: Math.random().toString(36),
  message: { id: 'msg_1', model: 'claude-sonnet-5-5', content, usage },
});
const transcript = [
  rec([{ type: 'server_tool_use', id: 'srvtoolu_1', name: 'advisor', input: {} }]),
  rec([{ type: 'advisor_tool_result', tool_use_id: 'srvtoolu_1', content: { type: 'advisor_redacted_result', encrypted_content: 'x' } }]),
  rec([{ type: 'text', text: 'No, 91 is 7 × 13.' }]),
].join('\n');

test('a response split over several records is counted once', () => {
  const s = sumTranscript(transcript);
  assert.deepEqual(s.tokens, { inputTokens: 4, outputTokens: 50, cacheRead: 54656, cacheCreate: 54828 });
  assert.equal(s.model, 'claude-sonnet-5-5');
});

test('advisor calls and the advisor\'s own tokens are counted apart, per model', () => {
  const s = sumTranscript(transcript);
  assert.equal(s.advisor.calls, 1);
  assert.deepEqual(s.advisor.byModel, { 'claude-opus-5-5': { inputTokens: 56239, outputTokens: 209, cacheRead: 0, cacheCreate: 0 } });
  const a = advisorSummary(s.advisor, (m, t) => tokenPricing.costUSD(m, t));
  assert.equal(a.calls, 1);
  assert.equal(a.model, 'claude-opus-5-5');
  // 56239 in × $4 + 209 out × $20 per million
  assert.equal(a.costUSD, Math.round(((56239 * 4 + 209 * 20) / 1e6) * 10000) / 10000);
});

test('no advisor: no summary; records outside the window are skipped', () => {
  const plain = JSON.stringify({ timestamp: '2026-11-26T05:00:00.000Z', message: { id: 'm2', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'hi' }], usage: { input_tokens: 10, output_tokens: 5 } } });
  const s = sumTranscript(plain);
  assert.equal(advisorSummary(s.advisor, () => 0), null);
  const outside = sumTranscript(plain, { startMs: Date.parse('2026-11-26T06:00:00Z') });
  assert.equal(outside.found, false);
});

test('an unpriced advisor model makes the advisor cost null, not zero', () => {
  const a = advisorSummary({ calls: 2, byModel: { 'claude-unknown-9': { inputTokens: 1, outputTokens: 1, cacheRead: 0, cacheCreate: 0 } } }, (m, t) => tokenPricing.costUSD(m, t));
  assert.equal(a.costUSD, null);
});
