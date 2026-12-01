'use strict';

// What a workflow run has cost so far, for the hub's run-cost line.
//
// The cost is Build Studio's estimate, tokens × API prices (lib/token-pricing.js),
// for every agent the run launched: finished ones from their recorded usage,
// replaced ones from wf.agentHistory, running ones read live from their
// transcript. On a subscription that figure is API-equivalent rather than
// money spent: it counts toward the plan's limits, advisor included, and only
// work past them draws on usage credits.
//
// This used to be run-budget.js, which also stopped a run at a cost cap
// (default $100) and offered a fallback agent. Removed on 2026-12-01 at the
// owner's request: on a subscription the cap guarded no money, and execution
// runs with fix rounds passed it in normal work, stopping agents mid-task.

/** Every agent record the run holds now, with where it sits. */
function currentAgents(wf) {
  const out = [];
  for (const st of Object.values((wf && wf.steps) || {})) {
    for (const a of (st && st.agents) || []) if (a) out.push(a);
  }
  for (const ts of Object.values(((wf && wf.taskExecution) || {}).taskStates || {})) {
    for (const a of (ts && ts.agents) || []) if (a) out.push(a);
  }
  return out;
}

/**
 * What the run has cost so far.
 *
 * @param {object} wf
 * @param {(agent: object) => ({costUSD: number|null}|null)} [live]
 *   usage of a running agent so far; agents it cannot read count as 0
 * @returns {{ costUSD: number, advisorCostUSD: number, advisorCalls: number, unpriced: number }}
 */
function runCost(wf, live) {
  let costUSD = 0;
  let advisorCostUSD = 0;
  let advisorCalls = 0;
  let unpriced = 0;
  const count = (u) => {
    if (!u) return;
    if (typeof u.costUSD === 'number' && Number.isFinite(u.costUSD)) costUSD += u.costUSD;
    else unpriced += 1;
    if (u.advisor) {
      advisorCalls += u.advisor.calls || 0;
      if (typeof u.advisor.costUSD === 'number') advisorCostUSD += u.advisor.costUSD;
    }
  };
  for (const h of (wf && wf.agentHistory) || []) count(h && h.tokenUsage);
  for (const a of currentAgents(wf)) {
    if (a.tokenUsage) count(a.tokenUsage);
    else if (a.status === 'running' && live) count(live(a));
  }
  const r = (v) => Math.round(v * 100) / 100;
  return { costUSD: r(costUSD), advisorCostUSD: r(advisorCostUSD), advisorCalls, unpriced };
}

module.exports = { runCost, currentAgents };
