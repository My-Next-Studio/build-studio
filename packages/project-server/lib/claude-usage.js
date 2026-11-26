'use strict';

// Token usage from a Claude Code transcript, counted once per API response,
// with the advisor's share counted apart.
//
// Claude Code writes one transcript record per content block of a response,
// and every record carries the SAME `message.usage`. Summing records therefore
// counted a response once per block: measured on phoclub transcripts
// (2026-11-26), output tokens came out 1.8-2.9x too high and cache reads
// 1.6-2.3x, so every Claude cost Build Studio showed was roughly doubled. A
// response is counted here once, by `message.id` (the last record wins: it has
// the final usage).
//
// The advisor (`claude --advisor <model>`) is reported inside the same usage
// object, in `usage.iterations` entries of `type: "advisor_message"` with the
// advisor's `model`; the top-level token fields are the executor's only. A call
// is a `server_tool_use` content block named `advisor`.

/** Empty token counts. */
function zero() {
  return { inputTokens: 0, outputTokens: 0, cacheRead: 0, cacheCreate: 0 };
}

function add(t, u) {
  t.inputTokens += u.input_tokens || 0;
  t.outputTokens += u.output_tokens || 0;
  t.cacheRead += u.cache_read_input_tokens || 0;
  t.cacheCreate += u.cache_creation_input_tokens || 0;
}

/**
 * Sum a transcript's usage within [startMs, endMs].
 *
 * @param {string} text  the .jsonl transcript
 * @param {object} [opts]
 * @param {number} [opts.startMs]  ignore records before this (minus slack)
 * @param {number} [opts.endMs]    ignore records after this (plus slack)
 * @param {number} [opts.slackMs]  default 5000
 * @returns {{ found: boolean, model: string|null, tokens: object,
 *             advisor: { calls: number, byModel: Object<string, object> } }}
 */
function sumTranscript(text, { startMs = -Infinity, endMs = Infinity, slackMs = 5000 } = {}) {
  const responses = new Map(); // message id -> { usage, model }
  const advisorCalls = new Set();
  let model = null;
  for (const line of String(text || '').split('\n')) {
    if (!line.trim()) continue;
    let rec;
    try { rec = JSON.parse(line); } catch (_) { continue; }
    const ts = rec.timestamp ? Date.parse(rec.timestamp) : NaN;
    if (Number.isFinite(ts) && (ts < startMs - slackMs || ts > endMs + slackMs)) continue;
    const msg = rec.message;
    if (!msg) continue;
    for (const block of Array.isArray(msg.content) ? msg.content : []) {
      if (block && block.type === 'server_tool_use' && block.name === 'advisor') advisorCalls.add(block.id || `${msg.id}:${advisorCalls.size}`);
    }
    if (!msg.usage) continue;
    if (msg.model) model = msg.model;
    responses.set(msg.id || rec.uuid || `line:${responses.size}`, { usage: msg.usage, model: msg.model || null });
  }
  const tokens = zero();
  const byModel = {};
  for (const { usage } of responses.values()) {
    add(tokens, usage);
    for (const it of Array.isArray(usage.iterations) ? usage.iterations : []) {
      if (!it || it.type !== 'advisor_message') continue;
      const m = it.model || 'unknown';
      if (!byModel[m]) byModel[m] = zero();
      add(byModel[m], it);
    }
  }
  return { found: responses.size > 0, model, tokens, advisor: { calls: advisorCalls.size, byModel } };
}

/**
 * The advisor summary an agent's tokenUsage carries: calls, tokens, cost.
 * Null when the session made no advisor call and has no advisor usage.
 *
 * @param {{ calls: number, byModel: Object<string, object> }} advisor
 * @param {(model: string, tokens: object) => number|null} price
 */
function advisorSummary(advisor, price) {
  const models = Object.keys(advisor.byModel);
  if (!advisor.calls && !models.length) return null;
  const tokens = zero();
  let costUSD = 0;
  for (const m of models) {
    const t = advisor.byModel[m];
    for (const k of Object.keys(tokens)) tokens[k] += t[k];
    const c = price(m, t);
    costUSD = costUSD === null || c === null ? null : costUSD + c;
  }
  return {
    calls: advisor.calls,
    model: models.length === 1 ? models[0] : (models.length ? models.join(', ') : null),
    ...tokens,
    costUSD: costUSD === null ? null : Math.round(costUSD * 10000) / 10000,
  };
}

module.exports = { sumTranscript, advisorSummary };
