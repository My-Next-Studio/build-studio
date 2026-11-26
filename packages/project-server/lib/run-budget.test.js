'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { budgetConfig, runCost, capFor, shouldStop, resume } = require('./run-budget');

test('config: $100 and Opus 5.5 at medium by default; a project can change both, and 0 turns it off', () => {
  assert.deepEqual(budgetConfig({}), { max_usd: 100, fallback: { cli: 'claude', model: 'claude-opus-5-5', effort: 'medium' } });
  assert.equal(budgetConfig({ run_budget: { max_usd: 40 } }).max_usd, 40);
  assert.equal(budgetConfig({ run_budget: { max_usd: 0 } }).max_usd, 0);
  assert.equal(budgetConfig({ run_budget: { max_usd: 'lots' } }).max_usd, 100);
  assert.equal(budgetConfig({ run_budget: { fallback: { model: 'claude-opus-6' } } }).fallback.model, 'claude-opus-6');
});

test('cost: finished, replaced and running agents all count; advisor shown apart', () => {
  const wf = {
    agentHistory: [{ step: 'qa_validation', tokenUsage: { costUSD: 10 } }],
    steps: {
      task_execution: { agents: [{ status: 'done', tokenUsage: { costUSD: 30, advisor: { calls: 4, costUSD: 6 } } }] },
      code_review: { agents: [{ status: 'running', window: 'cr' }] },
    },
    taskExecution: { taskStates: { 0: { agents: [{ status: 'done', tokenUsage: { costUSD: null } }] } } },
  };
  const c = runCost(wf, (a) => (a.window === 'cr' ? { costUSD: 5.555 } : null));
  assert.deepEqual(c, { costUSD: 45.56, advisorCostUSD: 6, advisorCalls: 4, unpriced: 1 });
});

test('stop: at the cap, once; never with the cap off or a finished run', () => {
  const cfg = budgetConfig({});
  assert.equal(shouldStop({ currentStep: 'code_review' }, 99.99, cfg), false);
  assert.equal(shouldStop({ currentStep: 'code_review' }, 100, cfg), true);
  assert.equal(shouldStop({ currentStep: 'code_review', budgetStop: { at: 'x' } }, 150, cfg), false);
  assert.equal(shouldStop({ currentStep: 'completed' }, 150, cfg), false);
  assert.equal(shouldStop({ currentStep: 'code_review' }, 1e6, budgetConfig({ run_budget: { max_usd: 0 } })), false);
});

test('continue: the cap rises by another max_usd and auto-advance returns as it was', () => {
  const cfg = budgetConfig({});
  const wf = { currentStep: 'code_review', budgetStop: { costUSD: 104, maxUSD: 100, stoppedAgents: 1, autoAdvanceWas: true } };
  const r = resume(wf, 'budget_continue', cfg, 104.5, new Date('2026-11-26T10:00:00Z'));
  assert.deepEqual(r, { relaunch: true });
  assert.equal(wf.budgetMaxUSD, 204.5);
  assert.equal(capFor(wf, cfg), 204.5);
  assert.equal(wf.autoAdvance, true);
  assert.equal(wf.budgetStop, undefined);
  assert.equal(wf.fallbackLaunch, undefined);
  assert.equal(wf.budgetEvents[0].action, 'budget_continue');
});

test('fallback: later launches use the fallback agent; nothing to relaunch when no agent was stopped', () => {
  const cfg = budgetConfig({});
  const wf = { budgetStop: { costUSD: 101, maxUSD: 100, stoppedAgents: 0, autoAdvanceWas: false } };
  assert.deepEqual(resume(wf, 'budget_fallback', cfg, 101), { relaunch: false });
  assert.deepEqual(wf.fallbackLaunch, { cli: 'claude', model: 'claude-opus-5-5', effort: 'medium' });
  assert.equal(wf.autoAdvance, false);
  assert.match(resume(wf, 'budget_continue', cfg, 101).error, /not stopped/);
});
