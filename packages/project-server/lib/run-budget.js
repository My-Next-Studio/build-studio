'use strict';

// A cost cap per workflow run: a safety stop, so one run cannot burn far more
// than intended (owner request, 2026-11-26: "so a single run can't burn $100").
//
// The cost is Build Studio's estimate, tokens × API prices (lib/token-pricing.js),
// for every agent the run launched: finished ones from their recorded usage,
// replaced ones from wf.agentHistory, running ones read live from their
// transcript. On a subscription that figure is API-equivalent rather than
// money spent: it counts toward the plan's limits, advisor included, and only
// work past them draws on usage credits.
//
// When the cost reaches the cap the run stops: running agents are stopped,
// nothing new launches, and auto-advance pauses. The owner then chooses:
//   budget_continue — keep the same agents (e.g. after topping up usage
//                     credits); the cap rises by another `max_usd`;
//   budget_fallback — continue on the configured fallback agent (today
//                     Opus 5.5 at medium effort), with no advisor; the cap
//                     rises the same way.
//
// Config (.build-studio/config.yaml), every key optional:
//   run_budget:
//     max_usd: 100          # 0 turns the cap off
//     fallback: { cli: claude, model: claude-opus-5-5, effort: medium }

const DEFAULT_RUN_BUDGET = Object.freeze({
  max_usd: 100,
  fallback: Object.freeze({ cli: 'claude', model: 'claude-opus-5-5', effort: 'medium' }),
});

/** The project's run_budget with defaults filled in. */
function budgetConfig(config) {
  const raw = (config && config.run_budget) || {};
  const max = Number(raw.max_usd);
  const fb = raw.fallback && typeof raw.fallback === 'object' ? raw.fallback : {};
  return {
    max_usd: Number.isFinite(max) && max >= 0 ? max : DEFAULT_RUN_BUDGET.max_usd,
    fallback: {
      cli: fb.cli || DEFAULT_RUN_BUDGET.fallback.cli,
      model: fb.model || DEFAULT_RUN_BUDGET.fallback.model,
      effort: fb.effort || DEFAULT_RUN_BUDGET.fallback.effort,
    },
  };
}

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

/** The cap that applies to this run now: raised on each continue, else the config's. */
function capFor(wf, cfg) {
  const raised = Number(wf && wf.budgetMaxUSD);
  return Number.isFinite(raised) && raised > 0 ? raised : cfg.max_usd;
}

/** Whether this run must stop now. A stopped run, or a cap of 0, never stops again. */
function shouldStop(wf, costUSD, cfg) {
  if (!wf || wf.budgetStop || wf.currentStep === 'completed') return false;
  const cap = capFor(wf, cfg);
  return cap > 0 && costUSD >= cap;
}

/**
 * Leave the stop: raise the cap by another max_usd from the cost so far, and
 * for budget_fallback switch every later launch to the fallback agent.
 * Mutates wf. Returns { error } when the run is not stopped.
 */
function resume(wf, action, cfg, costUSD, now = new Date()) {
  if (!wf.budgetStop) return { error: 'this run is not stopped at its cost cap' };
  const stop = wf.budgetStop;
  wf.budgetMaxUSD = Math.round((Math.max(costUSD, stop.costUSD || 0) + cfg.max_usd) * 100) / 100;
  if (action === 'budget_fallback') wf.fallbackLaunch = { ...cfg.fallback };
  wf.budgetEvents = wf.budgetEvents || [];
  wf.budgetEvents.push({
    at: now.toISOString(), action, costUSD: stop.costUSD, capWas: stop.maxUSD, capNow: wf.budgetMaxUSD,
    ...(action === 'budget_fallback' ? { fallback: { ...cfg.fallback } } : {}),
  });
  wf.autoAdvance = stop.autoAdvanceWas === true;
  delete wf.budgetStop;
  return { relaunch: (stop.stoppedAgents || 0) > 0 };
}

module.exports = { DEFAULT_RUN_BUDGET, budgetConfig, runCost, capFor, shouldStop, resume, currentAgents };
