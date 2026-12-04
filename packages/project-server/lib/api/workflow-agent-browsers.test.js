'use strict';

// The workflow closes the Playwright browsers an agent leaves open: when the
// agent reports, and when the run ends. What was closed goes into the run's
// log. The closing itself is agent-browsers.js's (agent-browsers.test.js);
// here, that the workflow asks for the right agent's browsers at the right time.

const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const agentBrowsers = require('../agent-browsers');
const { createWorkflowRouter } = require('./workflow');

let calls;
let realCloseLater;
beforeEach(() => {
  calls = [];
  realCloseLater = agentBrowsers.closeAgentBrowsersLater;
  agentBrowsers.closeAgentBrowsersLater = (opts) => calls.push(opts);
});
afterEach(() => { agentBrowsers.closeAgentBrowsersLater = realCloseLater; });

function makeApp(wf) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-browsers-test-'));
  const config = {
    projectRoot: root,
    docsPath: path.join(root, 'docs'),
    worktreesPath: path.join(root, 'tmp', '.worktrees'),
    logsPath: path.join(root, 'tmp', '.logs'),
    tmpPath: path.join(root, 'tmp'),
    roles: { review: [], execution: [], standalone: [] },
  };
  const state = {
    loadWorkflow: () => wf,
    saveWorkflow: (w) => { Object.assign(wf, w); },
    loadRun: () => null,
    registerCompletionHook: () => {},
  };
  const app = express();
  app.use(express.json());
  app.use('/api', createWorkflowRouter(config, state, {}, {}, () => {}));
  return { app, config, state };
}

async function postFeedback(app, body) {
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, r));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/workflow/feedback`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  } finally {
    server.close();
  }
}

function baseWf() {
  return {
    id: 'execution-2026-12-04T10-00-00',
    type: 'execution',
    input: 'test',
    createdAt: new Date().toISOString(),
    round: 1,
    currentStep: 'qa_tests',
    autoAdvance: false,
    autoIterateRemaining: 0,
    feedback: [],
    steps: {
      qa_tests: {
        status: 'running',
        agents: [
          { role: 'QA', window: 'qa-tests', status: 'running' },
          { role: 'Frontend Dev', window: 'fe', status: 'running' },
        ],
      },
    },
  };
}

const marker = (config, wf, window, scope = 'wf') => agentBrowsers.parseMarker(
  agentBrowsers.agentMarker({ projectRoot: config.projectRoot, scope, runKey: wf.id, agentKey: window }));

test('an agent that reports has its browsers closed, and only its own', async () => {
  const wf = baseWf();
  const { app, config } = makeApp(wf);
  const { status } = await postFeedback(app, { role: 'QA', feedback: '**Approved:** yes' });
  assert.equal(status, 200);
  assert.equal(calls.length, 1);
  const [call] = calls;
  assert.equal(call.projectRoot, config.projectRoot);
  assert.equal(call.match(marker(config, wf, 'qa-tests')), true);
  assert.equal(call.match(marker(config, wf, 'fe')), false, 'the agent still working keeps its browser');
  assert.equal(call.match(marker(config, { id: 'execution-older' }, 'qa-tests')), false, 'another run');
  assert.match(call.reason, /QA reported/);
});

test('what was closed is written to the run\'s log', async () => {
  const wf = baseWf();
  const { app, config } = makeApp(wf);
  await postFeedback(app, { role: 'QA', feedback: '**Approved:** yes' });
  calls[0].logTo(["closed Playwright session 'qa' (pid 1, wf x/qa-tests) by SIGTERM"], 'QA reported');
  const log = fs.readFileSync(path.join(config.tmpPath, 'logs', `workflow-${wf.id}.md`), 'utf8');
  assert.match(log, /browser cleanup: QA reported/);
  assert.match(log, /- closed Playwright session 'qa'/);
});

test('a task agent that reports has its browsers closed too', async () => {
  const wf = baseWf();
  wf.currentStep = 'task_execution';
  wf.taskExecution = {
    currentTaskIndex: 0,
    taskStates: {
      '0': {
        status: 'running',
        agents: [
          { role: 'Frontend Dev', window: 'fw-0', status: 'running' },
          { role: 'Backend Dev', window: 'be-0', status: 'running' }, // keeps allDone false
        ],
      },
    },
  };
  const { app, config } = makeApp(wf);
  const { status } = await postFeedback(app, { role: 'Frontend Dev', feedback: 'Done.', taskIndex: 0 });
  assert.equal(status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].match(marker(config, wf, 'fw-0')), true);
  assert.equal(calls[0].match(marker(config, wf, 'be-0')), false);
});

test('a run that completes has every one of its agents\' browsers closed', () => {
  const wf = baseWf();
  const { config, state } = makeApp(wf);
  state.saveWorkflow({ ...wf, currentStep: 'completed', sessionName: 'proj-1' });
  const call = calls.find((c) => c.reason === 'run completed');
  assert.ok(call, 'closes on completion');
  assert.equal(call.match(marker(config, wf, 'qa-tests')), true);
  assert.equal(call.match(marker(config, wf, 'fe')), true);
  assert.equal(call.match(marker(config, { id: 'execution-older' }, 'qa-tests')), false, 'another run');
  assert.equal(call.match(marker(config, wf, 'draft', 'tmux')), false, 'not a workflow agent');
});
