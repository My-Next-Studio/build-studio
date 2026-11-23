'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const { e2eScope, changedSpecsCommand, qaSuiteClause, qaE2eStep, builderE2eClause } = require('./e2e-scope');

const FULL = { qa_validation: { e2e_scope: 'full' } };

test('the default scope is the changed specs; full only when a project sets it', () => {
  assert.equal(e2eScope({}), 'changed');
  assert.equal(e2eScope(null), 'changed');
  assert.equal(e2eScope({ qa_validation: { scope: 'new-uitests' } }), 'changed');
  assert.equal(e2eScope(FULL), 'full');
});

test('QA step 1 no longer sends the agent to the test:e2e script', () => {
  const clause = qaSuiteClause({}, ['apps/web/playwright.config.ts']);
  assert.match(clause, /NOT the E2E suite/);
  assert.doesNotMatch(clause, /and any `test:e2e`/);
  assert.match(clause, /use that config in step 3/);
  // A project that opts back in keeps the old wording.
  assert.match(qaSuiteClause(FULL, ['p.config.ts']), /and any `test:e2e`\/`e2e` script/);
});

test('QA step 3 runs only the branch specs, capped; the full scope keeps the PRD specs', () => {
  const step = qaE2eStep({}, 'main');
  assert.match(step, /ONLY the E2E specs this branch adds or modifies/);
  assert.match(step, /git diff --name-only --diff-filter=AM main\.\.\.HEAD/);
  assert.match(step, /--max-failures=5/);
  assert.match(step, /runs nightly/);
  assert.match(qaE2eStep(FULL, 'main'), /written for this PRD/);
  assert.match(qaE2eStep(FULL, 'main'), /--max-failures=5/);
});

test('the builder is told E2E is the exception to the complete suite', () => {
  const b = builderE2eClause({}, 'develop');
  assert.match(b.goalClause, /except the E2E suite/);
  assert.match(b.guidance, /develop\.\.\.HEAD/);
  assert.deepEqual(builderE2eClause(FULL, 'main'), { goalClause: '', guidance: '' });
});

test('the listing command finds added and modified specs in nested folders, not unit tests', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-scope-'));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  try {
    git('init', '-q');
    git('config', 'user.email', 't@e');
    git('config', 'user.name', 't');
    const write = (rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); };
    write('apps/web/e2e/old.spec.ts', 'a');
    write('apps/web/e2e/untouched.spec.ts', 'a');
    git('add', '-A');
    git('commit', '-qm', 'base');
    git('branch', '-M', 'main');
    git('checkout', '-qb', 'exec/x');
    write('apps/web/e2e/old.spec.ts', 'changed');
    write('apps/web/e2e/new.spec.ts', 'new');
    write('apps/web/test/unit.test.ts', 'unit');
    git('add', '-A');
    git('commit', '-qm', 'work');
    const listed = execFileSync('sh', ['-c', changedSpecsCommand('main')], { cwd: root, encoding: 'utf8' }).trim().split('\n').sort();
    assert.deepEqual(listed, ['apps/web/e2e/new.spec.ts', 'apps/web/e2e/old.spec.ts']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
