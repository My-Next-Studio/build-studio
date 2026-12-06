'use strict';

// Starting a lean execution run (lean-execution.js), over a fixture git repo:
// the preset is accepted only for execution, refused when the build steps are
// not on Claude, and the run gets the lean sequence and the lean task. The
// steps that launch agents are not driven here; they need tmux.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const express = require('express');
const { execFileSync } = require('child_process');

const { createWorkflowRouter, stepSequence } = require('./workflow');
const { loadConfig } = require('../config');
const { createStateManager } = require('../state');
const { LEAN_EXECUTION_STEPS } = require('../lean-execution');

function makeFixtureRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lean-test-'));
  const files = {
    '.build-studio/config.yaml': [
      'name: lean-fixture',
      'port: 5198',
      'docs_path: ./docs',
      'roles:',
      '  execution:',
      '    - role: Fullstack Dev',
      '      skill: fullstack_dev',
      '      branch_prefix: fs',
      '  review: []',
      '  standalone: []',
      '',
    ].join('\n'),
    '.gitignore': [
      '.build-studio/workflow-state.json',
      '.build-studio/run-state.json',
      '.build-studio/snapshots/',
      'docs/agent-status.json',
      '',
    ].join('\n'),
    'docs/prds/PRD-001-notes.md': '# PRD-001 Notes\n\n## Acceptance criteria\n- AC-1: a note can be saved\n',
    'docs/backlog/LS-002.md':
      '---\nid: LS-002\ntitle: Save notes\ntype: Feature\nstatus: Reviewed\nprd: docs/prds/PRD-001-notes.md\n---\n\nSave a note.\n',
    'docs/project-state.md':
      '# Project State\n\n<!-- BACKLOG-START -->\n\n### Release 0.1\n\n'
      + '- LS-002 — Save notes  [Feature · Reviewed]\n\n<!-- BACKLOG-END -->\n',
  };
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root });
  execFileSync('git', ['add', '-A'], { cwd: root });
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: root });
  execFileSync('git', ['branch', '-M', 'main'], { cwd: root });
  return { root, clean: () => { try { fs.rmSync(root, { recursive: true, force: true }); } catch {} } };
}

async function mountRouter(root, configure) {
  const config = loadConfig(root);
  if (configure) configure(config);
  const state = createStateManager(config, () => {});
  const gitOps = {
    branchExists: () => false, removeWorktree: () => {}, deleteBranch: () => {},
    commitsAhead: () => 0, mergeBranch: () => {}, abortMerge: () => {},
    createBranchFromMain: () => {},
  };
  const tmuxOps = { killSessionAndDevPorts: () => {}, killWindowAndChildren: () => {} };
  const app = express();
  app.use(express.json());
  const router = createWorkflowRouter(config, state, gitOps, tmuxOps, () => {});
  app.use('/api', router);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const send = (method, urlPath, body) => new Promise((resolve, reject) => {
    const data = body !== undefined ? Buffer.from(JSON.stringify(body)) : null;
    const req = http.request(
      { hostname: '127.0.0.1', port, path: urlPath, method,
        headers: data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {} },
      (res) => {
        let raw = '';
        res.on('data', (c) => (raw += c));
        res.on('end', () => {
          let parsed = {};
          try { parsed = raw ? JSON.parse(raw) : {}; } catch { parsed = { raw }; }
          resolve({ status: res.statusCode, body: parsed });
        });
      },
    );
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
  return {
    post: (urlPath, body) => send('POST', urlPath, body || {}),
    get: (urlPath) => send('GET', urlPath),
    state, config, router, close: () => new Promise((r) => server.close(r)),
  };
}

test('start lean: the run carries the preset and only the lean steps', async () => {
  const repo = makeFixtureRepo();
  const srv = await mountRouter(repo.root);
  try {
    const res = await srv.post('/api/workflow/start', { type: 'execution', input: 'LS-002', preset: 'lean' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const wf = res.body.workflow;
    assert.equal(wf.preset, 'lean');
    assert.deepEqual(Object.keys(wf.steps), LEAN_EXECUTION_STEPS);
    assert.equal(wf.currentStep, 'planning');
    assert.deepEqual(stepSequence(wf, srv.config), LEAN_EXECUTION_STEPS);
  } finally { await srv.close(); repo.clean(); }
});

test('start without a preset is lean: lean is the default', async () => {
  const repo = makeFixtureRepo();
  const srv = await mountRouter(repo.root);
  try {
    const res = await srv.post('/api/workflow/start', { type: 'execution', input: 'LS-002' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.workflow.preset, 'lean');
    assert.deepEqual(Object.keys(res.body.workflow.steps), LEAN_EXECUTION_STEPS);
    assert.equal(res.body.workflow.presetFallback, undefined);
  } finally { await srv.close(); repo.clean(); }
});

test('start with preset full is the full chain', async () => {
  const repo = makeFixtureRepo();
  const srv = await mountRouter(repo.root);
  try {
    const res = await srv.post('/api/workflow/start', { type: 'execution', input: 'LS-002', preset: 'full' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.workflow.preset, undefined);
    assert.ok(res.body.workflow.steps.qa_tests, 'the full chain keeps qa_tests');
  } finally { await srv.close(); repo.clean(); }
});

test('a defaulted lean start falls back to the full chain when the build group runs on another CLI', async () => {
  const repo = makeFixtureRepo();
  const srv = await mountRouter(repo.root, (config) => {
    config.cli = { ...(config.cli || {}), groups: { ...((config.cli || {}).groups || {}), build: { cli: 'codex' } } };
  });
  try {
    const res = await srv.post('/api/workflow/start', { type: 'execution', input: 'LS-002' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.workflow.preset, undefined);
    assert.ok(res.body.workflow.steps.qa_tests, 'the full chain keeps qa_tests');
    assert.match(res.body.workflow.presetFallback, /task_execution runs on codex/);
  } finally { await srv.close(); repo.clean(); }
});

test('a review start is unaffected by the lean default', async () => {
  const repo = makeFixtureRepo();
  const srv = await mountRouter(repo.root);
  try {
    const res = await srv.post('/api/workflow/start', { type: 'review', input: 'LS-002' });
    assert.notEqual(res.body.leanRefused, true);
    assert.equal((res.body.workflow || {}).preset, undefined);
  } finally { await srv.close(); repo.clean(); }
});

test('start lean is refused when the build group runs on another CLI', async () => {
  const repo = makeFixtureRepo();
  const srv = await mountRouter(repo.root, (config) => {
    config.cli = { ...(config.cli || {}), groups: { ...((config.cli || {}).groups || {}), build: { cli: 'codex' } } };
  });
  try {
    const res = await srv.post('/api/workflow/start', { type: 'execution', input: 'LS-002', preset: 'lean' });
    assert.equal(res.status, 400);
    assert.equal(res.body.leanRefused, true);
    assert.match(res.body.error, /task_execution runs on codex/);
    // Refused before anything changed: no workflow and no run branch.
    assert.equal(srv.state.loadWorkflow(), null);
    const branches = execFileSync('git', ['branch', '--list', 'exec/*'], { cwd: repo.root, encoding: 'utf8' });
    assert.equal(branches.trim(), '');
  } finally { await srv.close(); repo.clean(); }
});

test('a preset on a review run is refused', async () => {
  const repo = makeFixtureRepo();
  const srv = await mountRouter(repo.root);
  try {
    const res = await srv.post('/api/workflow/start', { type: 'review', input: 'LS-002', preset: 'lean' });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /execution runs only/);
  } finally { await srv.close(); repo.clean(); }
});

test('lean planning synthesises the lean task, with no planner agent', async () => {
  const repo = makeFixtureRepo();
  const srv = await mountRouter(repo.root, (config) => {
    // Lean is monolithic whatever the project chose.
    config.step_strategies = { task_execution: 'fine-grained' };
  });
  try {
    await srv.post('/api/workflow/start', { type: 'execution', input: 'LS-002', preset: 'lean' });
    const res = await srv.post('/api/workflow/advance', {});
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const wf = srv.state.loadWorkflow();
    assert.equal(wf.currentStep, 'task_execution');
    assert.equal(wf.taskPlan.monolithic, true);
    assert.match(wf.taskPlan.tasks[0].description, /no pre-implementation tests/);
  } finally { await srv.close(); repo.clean(); }
});

test('GET /workflow exposes the lean sequence for the hub timeline', async () => {
  const repo = makeFixtureRepo();
  const srv = await mountRouter(repo.root);
  try {
    const res = await srv.get('/api/workflow');
    assert.equal(res.status, 200);
    // Learnings are retired, so the hub is not shown the step that skips itself.
    assert.deepEqual(res.body.projectWorkflowSteps.lean, LEAN_EXECUTION_STEPS.filter((k) => k !== 'capture_learnings'));
  } finally { await srv.close(); repo.clean(); }
});

// A QA agent marked done by hand has a report with no test counts. Approve
// refuses it; force approve used to refuse it too, because the override only
// reached the strict failing-tests gate (fazon, 2026-10-10).
async function atQaWithReport(srv, feedback, status = 'done') {
  await srv.post('/api/workflow/start', { type: 'execution', input: 'LS-002', preset: 'lean' });
  const wf = srv.state.loadWorkflow();
  wf.currentStep = 'qa_validation';
  wf.steps.qa_validation = { status: 'running', agents: [{ role: 'QA', window: 'qa-validate-r5', status, feedback }] };
  srv.state.saveWorkflow(wf);
}

test('force approve passes a QA agent marked done by hand, and records it', async () => {
  const repo = makeFixtureRepo();
  const srv = await mountRouter(repo.root);
  try {
    await atQaWithReport(srv, 'Manually marked as done.');
    const plain = await srv.post('/api/workflow/advance', { action: 'approve' });
    assert.equal(plain.status, 400);
    assert.match(plain.body.error, /recognizable test results/);

    const forced = await srv.post('/api/workflow/advance', { action: 'approve', override: true, note: 'owner accepts' });
    assert.equal(forced.status, 200, JSON.stringify(forced.body));
    const wf = srv.state.loadWorkflow();
    assert.equal(wf.steps.qa_validation.status, 'completed');
    assert.notEqual(wf.currentStep, 'qa_validation');
    assert.match(wf.steps.qa_validation.overrides.at(-1).reason, /owner accepts \(bypassed: QA report gates\)/);
  } finally { await srv.close(); repo.clean(); }
});

test('force approve still waits for a QA agent that is running', async () => {
  const repo = makeFixtureRepo();
  const srv = await mountRouter(repo.root);
  try {
    await atQaWithReport(srv, '', 'running');
    const forced = await srv.post('/api/workflow/advance', { action: 'approve', override: true });
    assert.equal(forced.status, 400);
    assert.match(forced.body.error, /still running/);
  } finally { await srv.close(); repo.clean(); }
});

// A QA round that still blocks after a fix round which changed nothing is held
// for the owner instead of going back to the devs for the same state again.
const BLOCKING_QA = '**Approved:** no\n**Blocking:** 1  |  **Medium:** 0  |  **Low:** 0\n**Tests passed:** 5655/5685 (carried from round 4)\n\n### Findings\n1. BLOCKING: the go-live gate exits 1.';

async function tickOnce(srv) {
  await srv.post('/api/workflow/auto-advance', { enabled: true });
  await new Promise((r) => setTimeout(r, 900)); // the first tick runs after 500 ms
  await srv.post('/api/workflow/auto-advance', { enabled: false });
}

test('auto-advance holds a blocking QA round that follows a fix round with no change', async () => {
  const repo = makeFixtureRepo();
  const srv = await mountRouter(repo.root);
  try {
    await atQaWithReport(srv, BLOCKING_QA);
    const wf = srv.state.loadWorkflow();
    wf.round = 5;
    wf.qaUnchangedRound = 5;
    srv.state.saveWorkflow(wf);
    await tickOnce(srv);
    const after = srv.state.loadWorkflow();
    assert.equal(after.currentStep, 'qa_validation');
    assert.match(after.steps.qa_validation.autoAdvanceError, /changed no code/);
  } finally { await srv.close(); repo.clean(); }
});

test('auto-advance does not hold a blocking QA round after a fix round that changed code', async () => {
  const repo = makeFixtureRepo();
  const srv = await mountRouter(repo.root);
  try {
    await atQaWithReport(srv, BLOCKING_QA);
    const wf = srv.state.loadWorkflow();
    wf.round = 5;
    wf.qaUnchangedRound = 4; // an earlier round was unchanged, this one is not
    srv.state.saveWorkflow(wf);
    await tickOnce(srv);
    assert.equal(srv.state.loadWorkflow().steps.qa_validation.autoAdvanceError, undefined);
  } finally { await srv.close(); repo.clean(); }
});

// An owned QA round may commit fixes to its own tests and nothing else
// (phoclub PHO-146, 2026-12-04): a change to any other file holds the run.
const CLEAN_QA = '**Approved:** yes\n**Blocking:** 0  |  **Medium:** 0  |  **Low:** 0\n**Tests passed:** 12/12\n\n### Acceptance tests fixed\n- notes.spec.ts: missing language, fixed in abc';

async function ownedQaRoundThatCommits(srv, root, file) {
  await srv.post('/api/workflow/start', { type: 'execution', input: 'LS-002', preset: 'owned' });
  const wf = srv.state.loadWorkflow();
  wf.currentStep = 'qa_validation';
  wf.qaTestedHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  wf.steps.qa_validation = { status: 'running', agents: [{ role: 'QA', window: 'qa-validate', status: 'done', feedback: CLEAN_QA }] };
  srv.state.saveWorkflow(wf);
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), 'changed by QA\n');
  execFileSync('git', ['add', file], { cwd: root });
  execFileSync('git', ['commit', '-qm', 'qa commit'], { cwd: root });
}

test('auto-advance holds an owned QA round that changed a file that is not a test', async () => {
  const repo = makeFixtureRepo();
  const srv = await mountRouter(repo.root);
  try {
    await ownedQaRoundThatCommits(srv, repo.root, 'src/notes.js');
    await tickOnce(srv);
    const after = srv.state.loadWorkflow();
    assert.equal(after.currentStep, 'qa_validation');
    assert.match(after.steps.qa_validation.autoAdvanceError, /not tests \(src\/notes\.js\)/);
  } finally { await srv.close(); repo.clean(); }
});

test('auto-advance lets an owned QA round through that fixed only its own test', async () => {
  const repo = makeFixtureRepo();
  const srv = await mountRouter(repo.root);
  try {
    await ownedQaRoundThatCommits(srv, repo.root, 'e2e/notes.spec.ts');
    await tickOnce(srv);
    const after = srv.state.loadWorkflow();
    assert.ok(!/not tests/.test(after.steps.qa_validation.autoAdvanceError || ''), after.steps.qa_validation.autoAdvanceError);
  } finally { await srv.close(); repo.clean(); }
});

// Findings only the owner can close (lib/awaiting-owner.js): auto-advance
// holds instead of approving on Blocking: 0 or starting a fix round, and send
// to devs refuses unless the owner directs it.
const OWNER_ONLY_QA = '**Approved:** no\n**Blocking:** 0  |  **Medium:** 0  |  **Low:** 0\n**Tests passed:** 120/120\n\n**Awaiting owner:** approve the study queries (AC-1)';

test('auto-advance holds a QA round whose only open findings wait on the owner', async () => {
  const repo = makeFixtureRepo();
  const srv = await mountRouter(repo.root);
  try {
    await atQaWithReport(srv, OWNER_ONLY_QA);
    await tickOnce(srv);
    const after = srv.state.loadWorkflow();
    assert.equal(after.currentStep, 'qa_validation');
    assert.notEqual(after.steps.qa_validation.status, 'completed');
    assert.match(after.steps.qa_validation.autoAdvanceError, /waiting on you, not on a developer: approve the study queries/);
  } finally { await srv.close(); repo.clean(); }
});

// phoclub PHO-134, 2026-12-03: QA found the design still awaiting the owner's
// approval. The step must hold and ask, not try to approve a step with no tests.
test('auto-advance holds acceptance tests that wait on an owner decision', async () => {
  const repo = makeFixtureRepo();
  const srv = await mountRouter(repo.root);
  try {
    await srv.post('/api/workflow/start', { type: 'execution', input: 'LS-002', preset: 'lean' });
    const wf = srv.state.loadWorkflow();
    wf.currentStep = 'qa_tests';
    wf.steps.qa_tests = { status: 'running', agents: [{ role: 'QA', window: 'qa-tests', status: 'done',
      feedback: '**Approved:** no\n**Test files:** none\n\n**Awaiting owner:** approve the design in docs/design/README.md §1' }] };
    srv.state.saveWorkflow(wf);
    await tickOnce(srv);
    const after = srv.state.loadWorkflow();
    assert.equal(after.currentStep, 'qa_tests');
    assert.notEqual(after.steps.qa_tests.status, 'completed');
    assert.match(after.steps.qa_tests.autoAdvanceError, /waiting on you, not on a developer: approve the design/);
    assert.match(after.steps.qa_tests.autoAdvanceError, /relaunch the step/);
  } finally { await srv.close(); repo.clean(); }
});

test('send to devs refuses owner-only findings, and accepts them with the owner’s notes', async () => {
  const repo = makeFixtureRepo();
  const srv = await mountRouter(repo.root);
  try {
    await atQaWithReport(srv, OWNER_ONLY_QA);
    const refused = await srv.post('/api/workflow/advance', { action: 'send_to_devs' });
    assert.equal(refused.status, 400);
    assert.deepEqual(refused.body.awaitingOwner, ['approve the study queries (AC-1)']);

    const directed = await srv.post('/api/workflow/advance', { action: 'send_to_devs', notes: 'Queries approved; run the study.' });
    assert.equal(directed.status, 200, JSON.stringify(directed.body));
    assert.equal(srv.state.loadWorkflow().steps.qa_validation.status, 'completed');
  } finally { await srv.close(); repo.clean(); }
});

// The work queue asks "would this start?" with the start's own checks
// (startWorkflow's dryRun): the same refusals, and nothing created.
test('readiness: a startable run is ready, and nothing is created', async () => {
  const repo = makeFixtureRepo();
  const srv = await mountRouter(repo.root);
  try {
    const r = srv.router.workflowReadiness({ type: 'execution', input: 'LS-002' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.ready, true);
    assert.equal(r.json.branch, 'exec/LS-002');
    assert.equal(r.json.preset, 'lean');
    assert.equal(srv.state.loadWorkflow(), null);
    const branches = execFileSync('git', ['branch', '--list', 'exec/*'], { cwd: repo.root, encoding: 'utf8' });
    assert.equal(branches.trim(), '');
    assert.equal(execFileSync('git', ['branch', '--show-current'], { cwd: repo.root, encoding: 'utf8' }).trim(), 'main');
  } finally { await srv.close(); repo.clean(); }
});

test('readiness refuses exactly as the start does', async () => {
  const repo = makeFixtureRepo();
  const srv = await mountRouter(repo.root);
  try {
    // LS-002 is Reviewed, so a review run is refused with the start's own reason.
    const body = { type: 'review', input: 'LS-002' };
    const ready = srv.router.workflowReadiness(body);
    const start = await srv.post('/api/workflow/start', body);
    assert.equal(ready.status, 409);
    assert.deepEqual({ status: ready.status, json: ready.json }, { status: start.status, json: start.body });

    // With a workflow active, every readiness check says so.
    await srv.post('/api/workflow/start', { type: 'execution', input: 'LS-002' });
    const busy = srv.router.workflowReadiness({ type: 'execution', input: 'LS-002' });
    assert.equal(busy.status, 409);
    assert.equal(busy.json.error, 'workflow already active');
  } finally { await srv.close(); repo.clean(); }
});

// The run's last step, owner_checks (owner, 2026-10-11): the manual checks the
// run recommended. With checks it waits for the owner's Done, which asks for
// no proof; with none the run completes. Ticks never complete it.
async function atCaptureLearnings(srv, ownerChecks) {
  await srv.post('/api/workflow/start', { type: 'execution', input: 'LS-002', preset: 'lean' });
  const wf = srv.state.loadWorkflow();
  wf.currentStep = 'capture_learnings';
  wf.steps.capture_learnings = { status: 'pending', agents: [] };
  if (ownerChecks) wf.ownerChecks = ownerChecks;
  srv.state.saveWorkflow(wf);
}

test('owner checks: with checks the run stops there, a tick leaves it, and Done completes it', async () => {
  const repo = makeFixtureRepo();
  const srv = await mountRouter(repo.root);
  try {
    await atCaptureLearnings(srv, [{ text: 'Look at every view at 1024 × 720', step: 'qa_validation' }]);
    await srv.post('/api/workflow/advance', {}); // a clean run skips capture, then reaches owner_checks
    let wf = srv.state.loadWorkflow();
    assert.equal(wf.currentStep, 'owner_checks');
    assert.deepEqual(wf.steps.owner_checks.checks.map((c) => c.text), ['Look at every view at 1024 × 720']);
    assert.equal(wf.steps.owner_checks.status, 'pending');

    await tickOnce(srv);
    await srv.post('/api/workflow/advance', {});
    assert.equal(srv.state.loadWorkflow().currentStep, 'owner_checks', 'nothing but Done completes it');

    const done = await srv.post('/api/workflow/advance', { action: 'approve' });
    assert.equal(done.status, 200);
    wf = srv.state.loadWorkflow();
    assert.equal(wf.currentStep, 'completed');
    assert.equal(wf.steps.owner_checks.status, 'completed');
  } finally { await srv.close(); repo.clean(); }
});

test('owner checks: with none, the run completes by itself', async () => {
  const repo = makeFixtureRepo();
  const srv = await mountRouter(repo.root);
  try {
    await atCaptureLearnings(srv, null);
    await srv.post('/api/workflow/advance', {});
    const wf = srv.state.loadWorkflow();
    assert.equal(wf.currentStep, 'completed');
    assert.equal(wf.steps.owner_checks.status, 'completed');
  } finally { await srv.close(); repo.clean(); }
});

test('owner checks are gathered from every report as it arrives', async () => {
  const repo = makeFixtureRepo();
  const srv = await mountRouter(repo.root);
  try {
    await srv.post('/api/workflow/start', { type: 'execution', input: 'LS-002', preset: 'lean' });
    const wf = srv.state.loadWorkflow();
    wf.currentStep = 'qa_validation';
    wf.steps.qa_validation = { status: 'running', agents: [{ role: 'QA', status: 'running', window: 'qa-validate' }] };
    srv.state.saveWorkflow(wf);
    const r = await srv.post('/api/workflow/feedback', { role: 'QA', step: 'qa_validation', feedback: '**Approved:** yes\n**Blocking:** 0\n**Tests passed:** 10/10\n\n### Owner checks\n- Inspect the fatal error screen\n' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(srv.state.loadWorkflow().ownerChecks, [{ text: 'Inspect the fatal error screen', step: 'qa_validation' }]);
  } finally { await srv.close(); repo.clean(); }
});

// Accepting the open findings at the fix-loop cap closes that loop. The next
// review that sends work back gets a budget of its own: it used to inherit the
// spent one, and one fix round later the cap fired again (launch-studio LS-277,
// 2026-11-23, a full-chain run: accepted qa_validation at round 6,
// ac_verification sent it back, the cap fired at round 7).
test('full chain: accepting the findings at the cap gives the next review loop a fresh budget', async () => {
  const repo = makeFixtureRepo();
  const srv = await mountRouter(repo.root);
  try {
    await srv.post('/api/workflow/start', { type: 'execution', input: 'LS-002', preset: 'full' });
    const wf = srv.state.loadWorkflow();
    wf.round = 6;
    wf.fixSource = 'qa_validation';
    wf.currentStep = 'review_cap_reached';
    wf.steps.review_cap_reached = { status: 'blocked', cap: 'qa_validation', rounds: 6 };
    wf.steps.qa_validation = { status: 'completed', agents: [{ role: 'QA', window: 'qa-validate-r5', status: 'done', feedback: BLOCKING_QA }] };
    srv.state.saveWorkflow(wf);

    const res = await srv.post('/api/workflow/advance', { action: 'skip' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const after = srv.state.loadWorkflow();
    assert.equal(after.capOverrides.length, 1);
    assert.notEqual(after.currentStep, 'review_cap_reached');
    // The next loop is measured from here: a fix round sent by the next review
    // (round 7) is its first, not the seventh against a cap of 5.
    assert.equal(after.capBaseRound, 5);
    assert.ok((7 - after.capBaseRound) <= srv.config.max_review_rounds);
  } finally { await srv.close(); repo.clean(); }
});

// The run's cost is shown, never acted on (lib/run-cost.js). A cost cap used
// to stop runs at $100, killing agents mid-task; removed 2026-12-01.
test('run cost: a run far past $100 keeps its agents and still launches', async () => {
  const repo = makeFixtureRepo();
  const srv = await mountRouter(repo.root);
  try {
    await srv.post('/api/workflow/start', { type: 'execution', input: 'LS-002', preset: 'full' });
    const wf = srv.state.loadWorkflow();
    wf.currentStep = 'code_review';
    wf.autoAdvance = true;
    wf.steps.task_execution = { status: 'completed', agents: [{ role: 'Fullstack Dev', window: 'build', status: 'done', startedAt: '2026-11-26T08:00:00Z', tokenUsage: { costUSD: 420, advisor: { calls: 3, costUSD: 20 } } }] };
    wf.steps.code_review = { status: 'running', agents: [{ role: 'Code Reviewer', window: 'code-review', status: 'running', cli: 'codex', startedAt: '2026-11-26T09:00:00Z' }] };
    srv.state.saveWorkflow(wf);
    srv.router.liveUsageTick();
    const after = srv.state.loadWorkflow();
    assert.equal(after.steps.code_review.agents[0].status, 'running');
    assert.equal(after.autoAdvance, true);
    assert.equal(after.budgetStop, undefined);
    const launched = srv.router.launchAgents(after, [{ role: 'QA', window: 'qa', instruction: 'x' }]);
    assert.doesNotMatch(String(launched[0].error || ''), /cost cap/);
    const view = await srv.get('/api/workflow');
    assert.equal(view.body.runCost.costUSD, 420);
    assert.equal(view.body.runCost.advisorCalls, 3);
    assert.equal(view.body.budget, undefined);
  } finally { await srv.close(); repo.clean(); }
});

// The hub's running-agent line: advisor calls so far, from the minute's
// live read of the agent's transcript. Shown in GET /workflow, never saved.
test('a running agent shows its advisor calls so far, as of the last live read', async () => {
  const repo = makeFixtureRepo();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lean-home-'));
  const oldHome = process.env.HOME;
  process.env.HOME = home;
  const srv = await mountRouter(repo.root);
  try {
    await srv.post('/api/workflow/start', { type: 'execution', input: 'LS-002', preset: 'full' });
    const sid = '11111111-2222-3333-4444-555555555555';
    const now = Date.now();
    const dir = path.join(home, '.claude', 'projects', repo.root.replace(/[/.]/g, '-'));
    fs.mkdirSync(dir, { recursive: true });
    const record = {
      type: 'assistant',
      timestamp: new Date(now - 30_000).toISOString(),
      message: {
        id: 'msg_1', model: 'claude-sonnet-5-5',
        content: [{ type: 'server_tool_use', id: 'srvtoolu_1', name: 'advisor', input: {} }],
        usage: {
          input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0,
          iterations: [{ type: 'advisor_message', model: 'claude-fable-5-2', input_tokens: 100, output_tokens: 50 }],
        },
      },
    };
    fs.writeFileSync(path.join(dir, `${sid}.jsonl`), JSON.stringify(record) + '\n');
    const wf = srv.state.loadWorkflow();
    wf.currentStep = 'task_execution';
    wf.steps.task_execution = { status: 'running', agents: [{
      role: 'Fullstack Dev', window: 'build', status: 'running', cli: 'claude', model: 'claude-sonnet-5-5',
      effort: 'high', advisor: 'fable', cliSessionId: sid, agentCwd: repo.root,
      startedAt: new Date(now - 60_000).toISOString(),
    }] };
    srv.state.saveWorkflow(wf);

    const before = await srv.get('/api/workflow');
    assert.equal(before.body.workflow.steps.task_execution.agents[0].live, undefined);

    srv.router.liveUsageTick();
    const view = await srv.get('/api/workflow');
    const live = view.body.workflow.steps.task_execution.agents[0].live;
    assert.equal(live.advisorCalls, 1);
    assert.ok(live.costUSD > 0);
    assert.ok(live.at);
    assert.equal(srv.state.loadWorkflow().steps.task_execution.agents[0].live, undefined);
  } finally {
    process.env.HOME = oldHome;
    await srv.close(); repo.clean();
    fs.rmSync(home, { recursive: true, force: true });
  }
});


// --- The owned chain (owned-execution.js) ---

const { OWNED_EXECUTION_STEPS } = require('../owned-execution');

test('start owned: QA writes the acceptance tests first, and the run has its own steps', async () => {
  const repo = makeFixtureRepo();
  const srv = await mountRouter(repo.root);
  try {
    const res = await srv.post('/api/workflow/start', { type: 'execution', input: 'LS-002', preset: 'owned' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const wf = res.body.workflow;
    assert.equal(wf.preset, 'owned');
    assert.deepEqual(Object.keys(wf.steps), OWNED_EXECUTION_STEPS);
    assert.equal(wf.currentStep, 'qa_tests');
    assert.deepEqual(stepSequence(wf, srv.config), OWNED_EXECUTION_STEPS);
  } finally { await srv.close(); repo.clean(); }
});

test('start owned on a Codex build group: no subagents, so it is not refused', async () => {
  const repo = makeFixtureRepo();
  const srv = await mountRouter(repo.root, (config) => {
    config.cli = { ...(config.cli || {}), groups: { ...((config.cli || {}).groups || {}), build: { cli: 'codex' } } };
  });
  try {
    const res = await srv.post('/api/workflow/start', { type: 'execution', input: 'LS-002', preset: 'owned' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.workflow.preset, 'owned');
    assert.equal(res.body.workflow.presetFallback, undefined);
  } finally { await srv.close(); repo.clean(); }
});

test('a project whose default chain is owned starts owned runs when the start names none', async () => {
  const repo = makeFixtureRepo();
  const srv = await mountRouter(repo.root, (config) => { config.execution = { ...config.execution, default_chain: 'owned' }; });
  try {
    const got = await srv.get('/api/workflow');
    assert.equal(got.body.defaultExecutionChain, 'owned');
    const res = await srv.post('/api/workflow/start', { type: 'execution', input: 'LS-002' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.workflow.preset, 'owned');
    assert.equal(res.body.workflow.currentStep, 'qa_tests');
  } finally { await srv.close(); repo.clean(); }
});

test('owned planning synthesises the owned task, built on QA\'s tests', async () => {
  const repo = makeFixtureRepo();
  const srv = await mountRouter(repo.root);
  try {
    await srv.post('/api/workflow/start', { type: 'execution', input: 'LS-002', preset: 'owned' });
    const wf = srv.state.loadWorkflow();
    wf.steps.qa_tests = { status: 'completed', agents: [{ role: 'QA', status: 'done', feedback: '**Approved:** yes\n\n### Test plan\n\n#### Regression scope\nnpm test -- notes\n\n### Summary\nok' }] };
    wf.currentStep = 'planning';
    srv.state.saveWorkflow(wf);
    const res = await srv.post('/api/workflow/advance', {});
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const after = srv.state.loadWorkflow();
    assert.equal(after.currentStep, 'task_execution');
    assert.equal(after.taskPlan.monolithic, true);
    assert.match(after.taskPlan.tasks[0].description, /QA has already committed the acceptance tests/);
  } finally { await srv.close(); repo.clean(); }
});

test('GET /workflow exposes the owned sequence for the hub timeline', async () => {
  const repo = makeFixtureRepo();
  const srv = await mountRouter(repo.root);
  try {
    const res = await srv.get('/api/workflow');
    assert.deepEqual(res.body.projectWorkflowSteps.owned, OWNED_EXECUTION_STEPS.filter((k) => k !== 'capture_learnings'));
    assert.ok(!res.body.projectWorkflowSteps.owned.includes('capture_learnings'));
  } finally { await srv.close(); repo.clean(); }
});

test('learnings are retired: capture is skipped unless a project opts back in', async () => {
  const repo = makeFixtureRepo();
  const srv = await mountRouter(repo.root);
  try {
    await srv.post('/api/workflow/start', { type: 'execution', input: 'LS-002', preset: 'lean' });
    const wf = srv.state.loadWorkflow();
    wf.currentStep = 'capture_learnings';
    wf.round = 3; // a run with fix work, which used to be captured
    wf.steps.capture_learnings = { status: 'pending', agents: [] };
    srv.state.saveWorkflow(wf);
    await srv.post('/api/workflow/advance', {});
    const after = srv.state.loadWorkflow();
    assert.equal(after.steps.capture_learnings.status, 'skipped');
    assert.match(after.steps.capture_learnings.skipReason, /retired/);
  } finally { await srv.close(); repo.clean(); }
});

test('recovery: a running QA agent is not offered, and recovering it is refused', async () => {
  const repo = makeFixtureRepo();
  const srv = await mountRouter(repo.root);
  try {
    await srv.post('/api/workflow/start', { type: 'execution', input: 'LS-002', preset: 'lean' });
    const wf = srv.state.loadWorkflow();
    wf.currentStep = 'qa_validation';
    wf.steps.qa_validation = { status: 'running', agents: [{ role: 'QA', window: 'qa-validate', status: 'running', cli: 'codex', startedAt: new Date(Date.now() - 3600_000).toISOString() }] };
    srv.state.saveWorkflow(wf);
    const list = await srv.get('/api/workflow/recoverable');
    assert.deepEqual(list.body.recoverable, []);
    const rec = await srv.post('/api/workflow/recover', { role: 'QA' });
    assert.equal(rec.status, 409);
    assert.match(rec.body.error, /still running/);
    // Exited, it is still refused from git: validation delivers a verdict.
    const exited = srv.state.loadWorkflow();
    exited.steps.qa_validation.agents[0].status = 'error';
    srv.state.saveWorkflow(exited);
    const rec2 = await srv.post('/api/workflow/recover', { role: 'QA' });
    assert.equal(rec2.status, 404);
    assert.match(rec2.body.error, /delivers a verdict/);
  } finally { await srv.close(); repo.clean(); }
});

// Owner notes for QA (lib/qa-owner-notes.js). Past the cap the next agent is
// QA itself, so the notes are kept for that round (phoclub PHO-046, 2026-12-06:
// the owner's go-ahead could only be typed into the terminal, and arrived late).
test('continuing past the review cap keeps the notes for the next QA round', async () => {
  const repo = makeFixtureRepo();
  const srv = await mountRouter(repo.root);
  try {
    await srv.post('/api/workflow/start', { type: 'execution', input: 'LS-002', preset: 'owned' });
    const wf = srv.state.loadWorkflow();
    wf.round = 6;
    wf.fixSource = 'qa_validation';
    wf.currentStep = 'review_cap_reached';
    wf.steps.review_cap_reached = { status: 'blocked', cap: 'qa_validation', rounds: 6 };
    wf.steps.qa_validation = { status: 'completed', agents: [{ role: 'QA', window: 'qa-validate-r6', status: 'done', feedback: BLOCKING_QA }] };
    srv.state.saveWorkflow(wf);

    const res = await srv.post('/api/workflow/advance', { action: 'another_round', notes: 'Fix your E2E specs; you may reset the local DB.' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const after = srv.state.loadWorkflow();
    assert.equal(after.currentStep, 'qa_validation');
    assert.match(after.qaOwnerNotes.text, /reset the local DB/);
    assert.equal(after.qaOwnerNotes.source, 'review cap');
  } finally { await srv.close(); repo.clean(); }
});

test('send to devs keeps qaNotes for the QA round after the fix, and notes stay with the devs', async () => {
  const repo = makeFixtureRepo();
  const srv = await mountRouter(repo.root);
  try {
    await atQaWithReport(srv, BLOCKING_QA);
    const res = await srv.post('/api/workflow/advance', { action: 'send_to_devs', notes: 'devs: fix the label', qaNotes: 'QA: re-run J1 only' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const after = srv.state.loadWorkflow();
    assert.equal(after.qaOwnerNotes.text, 'QA: re-run J1 only');
    assert.doesNotMatch(after.qaOwnerNotes.text, /devs: fix the label/);
  } finally { await srv.close(); repo.clean(); }
});
