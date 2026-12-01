'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { runCost } = require('./run-cost');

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

test('cost: a run with no agents costs nothing', () => {
  assert.deepEqual(runCost({}), { costUSD: 0, advisorCostUSD: 0, advisorCalls: 0, unpriced: 0 });
});
