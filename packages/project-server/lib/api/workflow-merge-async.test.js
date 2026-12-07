'use strict';

// merge_to_main runs `git merge` without blocking the event loop.
//
// A managed project can install a pre-merge-commit hook as its merge gate,
// and git runs it inside the merge; a real one takes ~35 s. These tests give a
// fixture repo a slow fake hook and drive the real router: another request
// must be served while the hook runs, a second merge request must be refused
// rather than overlap, and a failing hook must leave the checkout as before
// with the hook's output in the step error.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const express = require('express');
const { execFileSync } = require('child_process');

const { createWorkflowRouter } = require('./workflow');
const { loadConfig } = require('../config');
const { createStateManager } = require('../state');
const { readItem } = require('../backlog');
const { gitMergeNoFf, gitMergeSyncOrAbort } = require('../git-merge');

const HOOK_SECONDS = 2;

test('merge_to_main: other requests are served while a slow pre-merge-commit hook runs', async () => {
  const fx = makeFixtureRepo();
  installHook(fx, { seconds: HOOK_SECONDS, exitCode: 0 });
  const srv = await mountRouter(fx.root);
  try {
    stageBugfixAtMerge(fx, srv);
    const mainBefore = gitRev(fx.root, 'main');

    let mergeDoneAt = null;
    const mergeStartedAt = Date.now();
    const merge = srv.post('/api/workflow/advance', {}).then((r) => { mergeDoneAt = Date.now(); return r; });

    // Wait until git is inside the hook. Under a blocking merge this loop
    // cannot run until the merge is over, and the ordering checks below fail.
    await waitFor(() => fs.existsSync(fx.hookStartedFile));

    const t0 = Date.now();
    const status = await srv.get('/api/workflow');
    const statusMs = Date.now() - t0;
    assert.equal(status.status, 200);
    assert.equal(mergeDoneAt, null, 'GET /workflow was only answered after the merge finished: the event loop was blocked');
    assert.ok(statusMs < 1000, `GET /workflow took ${statusMs} ms during the merge`);
    assert.equal(status.body.workflow.steps.merge_to_main.status, 'running');

    // A second merge for the same workflow is refused, not run alongside.
    const second = await srv.post('/api/workflow/advance', { action: 'retry' });
    assert.equal(second.status, 409, JSON.stringify(second.body));
    assert.match(second.body.error, /already running/);
    assert.equal(mergeDoneAt, null);

    // Cancel would move the checkout under the merge: refused too.
    const cancel = await srv.post('/api/workflow/cancel', {});
    assert.equal(cancel.status, 409, JSON.stringify(cancel.body));

    const res = await merge;
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.ok(mergeDoneAt - mergeStartedAt >= HOOK_SECONDS * 1000 - 100, 'the hook did not actually run inside the merge');

    const wf = srv.state.loadWorkflow();
    assert.equal(wf.steps.merge_to_main.status, 'completed');
    assert.equal(wf.currentStep, 'capture_learnings');
    assert.notEqual(gitRev(fx.root, 'main'), mainBefore);
    assert.equal(currentBranch(fx.root), 'main');
    assert.equal(readItem(fx.root, './docs', 'LS-001').status, 'Done');
  } finally {
    await srv.close();
    fx.clean();
  }
});

test('merge_to_main: a failing hook aborts the merge, returns to main, and shows the hook output', async () => {
  const fx = makeFixtureRepo();
  installHook(fx, { seconds: 0, exitCode: 1 });
  const srv = await mountRouter(fx.root);
  try {
    stageBugfixAtMerge(fx, srv);
    const mainBefore = gitRev(fx.root, 'main');
    const branchBefore = gitRev(fx.root, 'fix/ls-001');

    const res = await srv.post('/api/workflow/advance', {});
    assert.equal(res.status, 500, JSON.stringify(res.body));

    const wf = srv.state.loadWorkflow();
    assert.equal(wf.currentStep, 'merge_to_main');
    assert.equal(wf.steps.merge_to_main.status, 'error');
    // Git forwards the hook's stdout to stderr, which lands in the message.
    assert.match(wf.steps.merge_to_main.error, /ci-check: 1 test failed \(fake\)/);
    assert.match(wf.steps.merge_to_main.error, /Failed to merge fix\/ls-001 into main/);

    assert.equal(gitRev(fx.root, 'main'), mainBefore);
    assert.equal(gitRev(fx.root, 'fix/ls-001'), branchBefore);
    assert.equal(currentBranch(fx.root), 'main');
    assert.equal(fs.existsSync(path.join(fx.root, '.git', 'MERGE_HEAD')), false, 'merge was not aborted');

    // The lock was released: a retry with the gate passing goes through.
    installHook(fx, { seconds: 0, exitCode: 0 });
    // The run branch is no longer checked out; a retry merges it from main.
    const retry = await srv.post('/api/workflow/advance', { action: 'retry' });
    assert.equal(retry.status, 200, JSON.stringify(retry.body));
    assert.equal(srv.state.loadWorkflow().steps.merge_to_main.status, 'completed');
  } finally {
    await srv.close();
    fx.clean();
  }
});

// A failed merge leaves the checkout on main. The retry's pre-merge docs
// commit (status flips, evidence) must still land on the run branch: on main it
// became a commit the run branch then conflicted with (phoclub PHO-049,
// 2026-11-16: backlog-index.md, adjacent lines changed on both sides).
test('merge_to_main: a retry after a failed merge commits its docs on the run branch, not main', async () => {
  const fx = makeFixtureRepo();
  installHook(fx, { seconds: 0, exitCode: 1 });
  const srv = await mountRouter(fx.root);
  try {
    stageBugfixAtMerge(fx, srv);
    const mainBefore = gitRev(fx.root, 'main');

    const first = await srv.post('/api/workflow/advance', {});
    assert.equal(first.status, 500, JSON.stringify(first.body));
    assert.equal(currentBranch(fx.root), 'main');

    // Docs evidence written between the attempts, as a status flip or a QA
    // re-render would be. It is uncommitted on main when the retry starts.
    fs.mkdirSync(path.join(fx.root, 'docs/pr-evidence/LS-001'), { recursive: true });
    fs.writeFileSync(path.join(fx.root, 'docs/pr-evidence/LS-001/retry.md'), 'evidence\n');

    installHook(fx, { seconds: 0, exitCode: 0 });
    const retry = await srv.post('/api/workflow/advance', { action: 'retry' });
    assert.equal(retry.status, 200, JSON.stringify(retry.body));

    // A bugfix adds its "mark Done" commit on main after the merge, so find
    // the merge itself rather than reading main's tip.
    const mergeParents = execFileSync('git', ['rev-list', '--merges', '--parents', '-n', '1', 'main'], { cwd: fx.root, encoding: 'utf8' }).trim().split(' ');
    assert.equal(mergeParents.length, 3, 'no merge commit on main');
    assert.equal(mergeParents[1], mainBefore, 'the retry committed onto main before merging');
    const onBranchSide = execFileSync('git', ['log', '--format=%s', `${mainBefore}..${mergeParents[2]}`], { cwd: fx.root, encoding: 'utf8' });
    assert.match(onBranchSide, /commit workflow docs\/evidence before merge/);
  } finally {
    await srv.close();
    fx.clean();
  }
});

// A lean run whose merge the gate refuses does not stop: the run branch goes to
// a fix round with the gate's output, and the merge is retried when it reports.
test('merge_to_main: a lean run whose merge the gate refuses gets a fix round, then the merge is retried', async () => {
  const fx = makeFixtureRepo();
  installHook(fx, { seconds: 0, exitCode: 1 });
  const srv = await mountRouter(fx.root);
  try {
    stageLeanAtMerge(fx, srv);
    const mainBefore = gitRev(fx.root, 'main');

    const res = await srv.post('/api/workflow/advance', {});
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.mergeFixRound, 1);

    let wf = srv.state.loadWorkflow();
    assert.equal(wf.currentStep, 'fix_execution');
    assert.equal(wf.fixSource, 'merge_to_main');
    assert.equal(wf.mergeFixRounds, 1);
    assert.match(wf.steps.merge_to_main.error, /Fix round 1 of 2 started on exec\/ls-002/);
    assert.equal(wf.fixPlan.tasks[0].name, 'Fix what the merge gate refused');
    assert.match(wf.fixPlan.tasks[0].description, /ci-check: 1 test failed \(fake\)/);
    // The fix agent is told what the gate said, and that it must not weaken it.
    const instruction = wf.steps.fix_execution.agents[0].instruction;
    assert.match(instruction, /MERGE GATE FIX — THE MERGE TO main WAS REFUSED \(fix round 1 of 2\)/);
    assert.match(instruction, /ci-check: 1 test failed \(fake\)/);
    assert.match(instruction, /Never weaken the gate/);
    // The fix round works on the run branch; main is untouched.
    assert.equal(currentBranch(fx.root), 'exec/ls-002');
    assert.equal(gitRev(fx.root, 'main'), mainBefore);

    // The fix agent reports; approving the round returns to the merge, which
    // now passes the gate.
    wf.steps.fix_execution.agents = wf.steps.fix_execution.agents.map((a) => ({ ...a, status: 'done', feedback: '**All issues addressed:** yes' }));
    srv.state.saveWorkflow(wf);
    const approved = await srv.post('/api/workflow/advance', { action: 'approve' });
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    wf = srv.state.loadWorkflow();
    assert.equal(wf.currentStep, 'merge_to_main');
    assert.equal(wf.steps.merge_to_main.status, 'pending');

    installHook(fx, { seconds: 0, exitCode: 0 });
    const merged = await srv.post('/api/workflow/advance', { action: 'approve' });
    assert.equal(merged.status, 200, JSON.stringify(merged.body));
    assert.equal(srv.state.loadWorkflow().steps.merge_to_main.status, 'completed');
    assert.notEqual(gitRev(fx.root, 'main'), mainBefore);
  } finally {
    await srv.close();
    fx.clean();
  }
});

test('merge_to_main: after two fix rounds a refused merge stops for the owner', async () => {
  const fx = makeFixtureRepo();
  installHook(fx, { seconds: 0, exitCode: 1 });
  const srv = await mountRouter(fx.root);
  try {
    stageLeanAtMerge(fx, srv, { mergeFixRounds: 2 });
    const res = await srv.post('/api/workflow/advance', {});
    assert.equal(res.status, 500, JSON.stringify(res.body));
    const wf = srv.state.loadWorkflow();
    assert.equal(wf.currentStep, 'merge_to_main');
    assert.equal(wf.steps.merge_to_main.status, 'error');
    assert.match(wf.steps.merge_to_main.error, /No automatic fix round: 2 automatic fix round\(s\) already ran/);
    assert.equal(currentBranch(fx.root), 'main');
  } finally {
    await srv.close();
    fx.clean();
  }
});

test('merge_to_main: a gate that stops on the machine, not the code, gets no fix round', async () => {
  const fx = makeFixtureRepo();
  installHook(fx, { seconds: 0, exitCode: 1, line: 'ci-check: PREFLIGHT FAILED — docker is installed but the daemon is not running' });
  const srv = await mountRouter(fx.root);
  try {
    stageLeanAtMerge(fx, srv);
    const res = await srv.post('/api/workflow/advance', {});
    assert.equal(res.status, 500, JSON.stringify(res.body));
    const wf = srv.state.loadWorkflow();
    assert.equal(wf.currentStep, 'merge_to_main');
    assert.match(wf.steps.merge_to_main.error, /No automatic fix round: the gate stopped on something outside the code/);
  } finally {
    await srv.close();
    fx.clean();
  }
});

// A gate that refuses a weakening change until the owner acknowledges it: the
// refusal is kept on the step, and acknowledge_gate writes exactly that
// digest, records who approved, and retries the merge.
test('merge_to_main: acknowledge_gate writes the refusal\'s digest and retries the merge', async () => {
  const fx = makeFixtureRepo();
  const digest = 'd0d02134567babfad476d64b83dfbf138690450214859adac3afa3061e05ba0c';
  const ackFile = path.join(fx.root, '.git', 'test-gate', 'acknowledgement');
  installAckHook(fx, { ackFile, digest });
  const srv = await mountRouter(fx.root);
  try {
    stageLeanAtMerge(fx, srv);
    const mainBefore = gitRev(fx.root, 'main');

    const refused = await srv.post('/api/workflow/advance', {});
    assert.equal(refused.status, 500, JSON.stringify(refused.body));
    let wf = srv.state.loadWorkflow();
    assert.equal(wf.currentStep, 'merge_to_main', 'a BLOCKED refusal must not start a fix round');
    assert.deepEqual(wf.steps.merge_to_main.ackRequest, {
      digest, file: ackFile, items: [{ path: 'scripts/test/x.test.mjs', detail: '1 skip marker(s) added' }], expectedCount: 1,
    });
    // No automatic review unless the project turns it on.
    assert.equal(wf.steps.merge_to_main.autoReview, undefined);

    // Only exactly that digest, and only with an approver.
    const wrong = await srv.post('/api/workflow/advance', { action: 'acknowledge_gate', digest: 'a'.repeat(64), approvedBy: 'owner' });
    assert.equal(wrong.status, 400);
    const anonymous = await srv.post('/api/workflow/advance', { action: 'acknowledge_gate', digest });
    assert.equal(anonymous.status, 400);
    assert.equal(fs.existsSync(ackFile), false);

    const ok = await srv.post('/api/workflow/advance', { action: 'acknowledge_gate', digest, approvedBy: 'owner in the hub' });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    wf = srv.state.loadWorkflow();
    assert.equal(wf.steps.merge_to_main.status, 'completed');
    assert.notEqual(gitRev(fx.root, 'main'), mainBefore);
    assert.equal(wf.gateAcks.length, 1);
    assert.equal(wf.gateAcks[0].approvedBy, 'owner in the hub');
    assert.equal(wf.gateAcks[0].digest, digest);
  } finally {
    await srv.close();
    fx.clean();
  }
});

test('router start: a merge left running by a stopped server becomes a retryable error', async () => {
  const fx = makeFixtureRepo();
  const srv0 = await mountRouter(fx.root);
  stageBugfixAtMerge(fx, srv0);
  const wf0 = srv0.state.loadWorkflow();
  wf0.steps.merge_to_main = { status: 'running', startedAt: '2026-11-14T10:00:00.000Z' };
  srv0.state.saveWorkflow(wf0);
  await srv0.close();

  const srv = await mountRouter(fx.root);
  try {
    const wf = srv.state.loadWorkflow();
    assert.equal(wf.steps.merge_to_main.status, 'error');
    assert.match(wf.steps.merge_to_main.error, /stopped while this merge was running/);
  } finally {
    await srv.close();
    fx.clean();
  }
});

test('gitMergeNoFf: a hook that outlives the timeout is killed and named in the error', async () => {
  const fx = makeFixtureRepo();
  installHook(fx, { seconds: 3, exitCode: 0 });
  try {
    execFileSync('git', ['checkout', '-q', '-b', 'side'], { cwd: fx.root });
    fs.writeFileSync(path.join(fx.root, 'side.txt'), 'x\n');
    execFileSync('git', ['add', '-A'], { cwd: fx.root });
    execFileSync('git', ['commit', '-q', '-m', 'side'], { cwd: fx.root });
    execFileSync('git', ['checkout', '-q', 'main'], { cwd: fx.root });

    await assert.rejects(
      gitMergeNoFf(fx.root, 'side', 'Merge side', { timeoutMs: 300 }),
      /timed out after 0\.3 s .*pre-merge-commit hook may be hanging/,
    );
  } finally {
    fx.clean();
  }
});

// The qa_tests approve merges the QA branch synchronously. A hook that stops
// that merge left MERGE_HEAD behind, and every retry then failed with "You have
// not concluded your merge" (phoclub PHO-051, 2026-11-16).
test('gitMergeSyncOrAbort: a merge the hook stops is aborted, so a retry starts clean', () => {
  const fx = makeFixtureRepo();
  installHook(fx, { seconds: 0, exitCode: 1 });
  try {
    execFileSync('git', ['checkout', '-q', '-b', 'qa-tests-x'], { cwd: fx.root });
    fs.writeFileSync(path.join(fx.root, 'spec.test.js'), 'test("red before the code")\n');
    execFileSync('git', ['add', '-A'], { cwd: fx.root });
    execFileSync('git', ['commit', '-q', '-m', 'tests first'], { cwd: fx.root });
    execFileSync('git', ['checkout', '-q', 'main'], { cwd: fx.root });
    // The run branch moved on too; otherwise git fast-forwards and no hook runs.
    fs.writeFileSync(path.join(fx.root, 'impl.js'), 'module.exports = 1;\n');
    execFileSync('git', ['add', '-A'], { cwd: fx.root });
    execFileSync('git', ['commit', '-q', '-m', 'run branch work'], { cwd: fx.root });
    const mainBefore = gitRev(fx.root, 'main');

    assert.throws(
      () => gitMergeSyncOrAbort(fx.root, 'qa-tests-x', 'Merge qa-tests-x'),
      /ci-check: 1 test failed \(fake\)/,
    );
    assert.equal(fs.existsSync(path.join(fx.root, '.git', 'MERGE_HEAD')), false, 'the failed merge was left in progress');
    assert.equal(gitRev(fx.root, 'main'), mainBefore);
    assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: fx.root, encoding: 'utf8' }).trim(), '');

    installHook(fx, { seconds: 0, exitCode: 0 });
    gitMergeSyncOrAbort(fx.root, 'qa-tests-x', 'Merge qa-tests-x');
    assert.notEqual(gitRev(fx.root, 'main'), mainBefore);
  } finally {
    fx.clean();
  }
});

// ─── Fixtures ────────────────────────────────────────────────────────────────

function gitRev(root, ref) {
  return execFileSync('git', ['rev-parse', ref], { cwd: root, encoding: 'utf8' }).trim();
}

function currentBranch(root) {
  return execFileSync('git', ['branch', '--show-current'], { cwd: root, encoding: 'utf8' }).trim();
}

async function waitFor(cond, timeoutMs = 5000) {
  const until = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > until) throw new Error('waitFor: condition not met in time');
    await new Promise((r) => setTimeout(r, 20));
  }
}

// A pre-merge-commit hook outside the repo (core.hooksPath), so the working
// tree stays clean. It marks that it started, prints like a CI summary, sleeps,
// and exits with `exitCode`.
function installHook(fx, { seconds, exitCode, line }) {
  const hook = path.join(fx.hooksDir, 'pre-merge-commit');
  fs.writeFileSync(hook, [
    '#!/bin/sh',
    `touch "${fx.hookStartedFile}"`,
    'echo "ci-check: running fake gate"',
    `sleep ${seconds}`,
    `echo "${line || (exitCode === 0 ? 'ci-check: all green' : 'ci-check: 1 test failed (fake)')}"`,
    `exit ${exitCode}`,
    '',
  ].join('\n'));
  fs.chmodSync(hook, 0o755);
  try { fs.unlinkSync(fx.hookStartedFile); } catch (_) {}
  execFileSync('git', ['config', 'core.hooksPath', fx.hooksDir], { cwd: fx.root });
}

// A bugfix run at merge_to_main: committed fix/ls-001 branch, checked out.
function stageBugfixAtMerge(fx, srv) {
  execFileSync('git', ['checkout', '-q', '-b', 'fix/ls-001'], { cwd: fx.root });
  const abs = path.join(fx.root, 'src/save.js');
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, 'module.exports = (body) => String(body || "");\n');
  execFileSync('git', ['add', '-A'], { cwd: fx.root });
  execFileSync('git', ['commit', '-q', '-m', 'fix: LS-001 empty save'], { cwd: fx.root });

  srv.state.saveWorkflow({
    id: 'bugfix-merge-async', type: 'bugfix', input: 'LS-001', itemId: 'LS-001',
    prdPath: 'docs/backlog/LS-001.md', currentStep: 'merge_to_main',
    branch: 'fix/ls-001', defaultBranch: 'main', reviewBranch: 'fix/ls-001',
    round: 1, feedback: [], sessionName: 'wf-merge-async',
    steps: {
      task_execution: { status: 'completed', agents: [] },
      qa_validation: { status: 'completed', agents: [] },
      code_review: { status: 'completed', agents: [] },
      merge_to_main: { status: 'pending' },
      capture_learnings: { status: 'pending', agents: [] },
    },
    taskExecution: { currentTaskIndex: 0, taskStates: { '0': { status: 'done', agents: [] } } },
  });
}

// A gate that refuses as weakening, like phoclub's, until `ackFile` holds
// `digest`; then it passes.
function installAckHook(fx, { ackFile, digest }) {
  const hook = path.join(fx.hooksDir, 'pre-merge-commit');
  fs.writeFileSync(hook, [
    '#!/bin/sh',
    `if [ "$(cat '${ackFile}' 2>/dev/null)" = "${digest}" ]; then echo "ci-check: acknowledged by the owner"; exit 0; fi`,
    'echo "ci-check: BLOCKED — this change weakens the gate (1 flagged item(s)):"',
    'echo "   scripts/test/x.test.mjs — 1 skip marker(s) added"',
    'echo ""',
    // A quoted heredoc, so no shell's echo turns the literal \n into a newline.
    "cat <<'EOF'",
    `   mkdir -p '${path.dirname(ackFile)}' && printf '%s\\n' ${digest} > '${ackFile}'`,
    'EOF',
    'exit 1',
    '',
  ].join('\n'));
  fs.chmodSync(hook, 0o755);
  execFileSync('git', ['config', 'core.hooksPath', fx.hooksDir], { cwd: fx.root });
}

// A lean execution run at merge_to_main: committed exec/ls-002 branch with its
// PRD and Feature item, checked out.
function stageLeanAtMerge(fx, srv, { mergeFixRounds = 0 } = {}) {
  execFileSync('git', ['checkout', '-q', '-b', 'exec/ls-002'], { cwd: fx.root });
  const files = {
    'docs/prds/PRD-001-notes.md': '# PRD-001 Notes\n\n## Acceptance criteria\n- AC-1: a note can be saved\n',
    'docs/backlog/LS-002.md':
      '---\nid: LS-002\ntitle: Save notes\ntype: Feature\nstatus: In Progress\nprd: docs/prds/PRD-001-notes.md\n---\n\nSave a note.\n',
    'src/notes.js': 'module.exports = (body) => String(body || "");\n',
  };
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(fx.root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  execFileSync('git', ['add', '-A'], { cwd: fx.root });
  execFileSync('git', ['commit', '-q', '-m', 'feat: LS-002 save notes'], { cwd: fx.root });

  srv.state.saveWorkflow({
    id: 'lean-merge-fix', type: 'execution', preset: 'lean', input: 'LS-002', itemId: 'LS-002',
    prdPath: 'docs/prds/PRD-001-notes.md', currentStep: 'merge_to_main',
    branch: 'exec/ls-002', defaultBranch: 'main', builderRole: 'Fullstack Dev',
    round: 1, feedback: [], sessionName: 'wf-lean-merge-fix', mergeFixRounds,
    steps: {
      planning: { status: 'completed', agents: [] },
      task_execution: { status: 'completed', agents: [] },
      merge_for_review: { status: 'completed' },
      qa_validation: { status: 'completed', agents: [] },
      merge_to_main: { status: 'pending' },
      capture_learnings: { status: 'pending', agents: [] },
    },
    taskExecution: { currentTaskIndex: 0, taskStates: { '0': { status: 'done', agents: [] } } },
  });
}

function makeFixtureRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-async-test-'));
  const hooksDir = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-async-hooks-'));
  const files = {
    '.build-studio/config.yaml': [
      'name: merge-async-fixture',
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
      'tmp/', // agent launch scripts and logs, as in a managed project
      '',
    ].join('\n'),
    'docs/backlog/LS-001.md':
      '---\nid: LS-001\ntitle: Crash on empty save\ntype: Bug\nstatus: Fixing\n---\n\nThe Save button throws on an empty note.\n',
    'docs/project-state.md':
      '# Project State\n\n<!-- BACKLOG-START -->\n\n### Release 0.1\n\n' +
      '- LS-001 — Crash on empty save  [Bug · Fixing]\n\n<!-- BACKLOG-END -->\n',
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

  return {
    root,
    hooksDir,
    hookStartedFile: path.join(hooksDir, 'started'),
    clean: () => {
      for (const d of [root, hooksDir]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} }
    },
  };
}

async function mountRouter(root) {
  const config = loadConfig(root);
  const state = createStateManager(config, () => {});
  const gitOps = {
    branchExists: () => false, removeWorktree: () => {}, deleteBranch: () => {},
    commitsAhead: () => 0, mergeBranch: () => {}, abortMerge: () => {},
    createBranchFromMain: () => {},
  };
  const tmuxOps = { killSessionAndDevPorts: () => {}, killWindowAndChildren: () => {} };
  const app = express();
  app.use(express.json());
  app.use('/api', createWorkflowRouter(config, state, gitOps, tmuxOps, () => {}));

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  const send = (method, urlPath, body) => new Promise((resolve, reject) => {
    const data = body !== undefined ? Buffer.from(JSON.stringify(body)) : null;
    const req = http.request(
      {
        hostname: '127.0.0.1', port, path: urlPath, method,
        headers: data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {},
      },
      (res) => {
        let buf = '';
        res.on('data', (c) => { buf += c; });
        res.on('end', () => {
          let parsed = null;
          try { parsed = JSON.parse(buf); } catch { parsed = buf; }
          resolve({ status: res.statusCode, body: parsed });
        });
      },
    );
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });

  return {
    state,
    get: (p) => send('GET', p),
    post: (p, b) => send('POST', p, b),
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
