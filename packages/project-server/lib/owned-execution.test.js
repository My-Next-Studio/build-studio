'use strict';

// The owned chain's prompts (owned-execution.js): the ownership contract reaches
// both roles from its one file, the test plan travels from QA to the builder
// and back to validation, and nothing in it asks for subagents.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  contractSection, defectRulesFor, testPlanFrom, isOwned,
  ownedQaTestsInstruction, ownedBuilderSection, ownedFixSection, ownedReviewHeader, ownedReviewSection,
} = require('./owned-execution');

const PLAN = '#### Acceptance tests\n| AC-1 | save | unit | notes.test: saves |\n\n#### Regression scope\nnpm test -- notes\n\n#### Changed tests\nnone';
const QA_REPORT = `**Approved:** yes\n**Test files:** notes.test.ts\n\n### Test plan\n\n${PLAN}\n\n### Owner checks\n- look at it\n\n### Summary\nAll covered.`;
const wfWith = (feedback) => ({ steps: { qa_tests: { agents: [{ role: 'QA', feedback }] } } });

test('the contract has a Builder and a QA section, and a missing one fails loudly', () => {
  assert.match(contractSection('Builder'), /You own the code you change/);
  assert.match(contractSection('QA'), /You own the product's test suite/);
  assert.throws(() => contractSection('PM'), /no "## PM" section/);
});

test('the test plan is cut from QA\'s report, subsections kept, the rest left out', () => {
  assert.equal(testPlanFrom(wfWith(QA_REPORT)), PLAN);
  assert.equal(testPlanFrom(wfWith('no heading, just text')), 'no heading, just text');
  assert.equal(testPlanFrom({ steps: {} }), null);
});

test('only an owned execution run is owned', () => {
  assert.equal(isOwned({ type: 'execution', preset: 'owned' }), true);
  assert.equal(isOwned({ type: 'execution', preset: 'lean' }), false);
  assert.equal(isOwned({ type: 'review', preset: 'owned' }), false);
});

test('QA is told it owns the suite, works by area, and reports a test plan', () => {
  const p = ownedQaTestsInstruction({ prdPath: 'docs/prds/PRD-1.md', skill: 'qa' });
  assert.match(p, /You own the product's test suite/);
  assert.match(p, /docs\/qa\/suite-map\.md/);
  assert.match(p, /Update the existing tests the feature changes/);
  assert.match(p, /### Test plan/);
  assert.match(p, /#### Regression scope/);
});

test('the builder gets the contract and QA\'s plan, and no subagents', () => {
  const p = ownedBuilderSection({ prdPath: 'p.md', testClause: 'the suite passes', testGuidance: '', testPlan: PLAN });
  assert.match(p, /You own the code you change/);
  assert.match(p, /Refactor first/);
  assert.match(p, /npm test -- notes/);
  assert.match(p, /### Disputed acceptance tests/);
  assert.doesNotMatch(p, /subagent/i);
  assert.doesNotMatch(ownedFixSection({ prdPath: 'p.md', findings: 'x' }), /subagent/i);
});

test('validation runs the planned suite and checks the contract held', () => {
  assert.match(ownedReviewHeader({ testPlan: PLAN }), /THE PLANNED SUITE/);
  assert.match(ownedReviewHeader({ testPlan: PLAN }), /npm test -- notes/);
  const review = ownedReviewSection({ prdPath: 'p.md', defaultBranch: 'main', round: 1, acceptanceBase: 'abc123' });
  assert.match(review, /git diff abc123\.\.HEAD/);
  assert.match(review, /Ownership of the code/);
  assert.match(review, /Ownership of the suite/);
  assert.match(ownedReviewSection({ prdPath: 'p.md', round: 2, fixBase: 'f00' }), /git diff f00\.\.HEAD/);
});

test('the folded rules reach builders and reviewers, not other roles', () => {
  assert.match(defectRulesFor('Fullstack Dev'), /## Rules that have caught real defects/);
  assert.match(defectRulesFor('Fullstack Dev'), /canonical source/);
  assert.match(defectRulesFor('QA'), /pass green while enforcing nothing/);
  assert.match(defectRulesFor('Code Reviewer'), /fixture/i);
  assert.equal(defectRulesFor('PM'), '');
});

// phoclub PHO-146, 2026-12-04: a defect in QA's own acceptance test went to the
// builder, who may not edit it, for four fix rounds. QA now fixes its own tests
// in validation, and the engine holds if it changes anything else.
// deskrhythm DR-188, 2026-12-05: QA left an older PRD's test that the new PRD
// made stale, and test files failing ktlint, as "not my test"; the builder may
// not touch them either. QA owns every test-side failure, whoever wrote the test.
test('validation lets QA fix test-side failures in the whole suite, and only tests', () => {
  const { isTestPath, qaNonTestChanges } = require('./owned-execution');
  const header = ownedReviewHeader({ testPlan: PLAN });
  assert.match(header, /A DEFECT IN ONE IS YOURS TO FIX, HERE/);
  assert.match(header, /An existing test is stale/);
  assert.match(header, /lint or format gate/);
  assert.match(header, /Whoever wrote it, it is yours now/);
  assert.match(header, /### Acceptance tests fixed/);
  assert.match(header, /test\(qa\):/);
  const fix = ownedFixSection({ prdPath: 'p.md', findings: 'x' });
  assert.match(fix, /A finding about a test, not the product, is QA's/);
  assert.match(fix, /QA fixes tests in the next validation round/);
  assert.match(contractSection('QA'), /A test-side failure is yours to fix, whoever wrote the test/);

  for (const f of ['apps/web/e2e/albums.spec.ts', 'apps/web/e2e/support/ui.ts', 'supabase/tests/rls.sql',
    'src/lib/notes.test.ts', 'ios/AppTests/FooTests.swift', 'docs/qa/suite-map.md',
    'android/app/src/androidTest/kotlin/com/x/HistoryScreenComposeSmokeTest.kt',
    'android/app/src/androidTest/kotlin/com/x/support/ComposeHelpers.kt',
    'android/core/src/test/kotlin/com/x/HistoryAggregationContractTest.kt',
    'android/app/src/testFixtures/kotlin/com/x/Seed.kt', 'server/src/main/java/com/x/FooTest.java']) {
    assert.equal(isTestPath(f), true, f);
  }
  for (const f of ['apps/web/src/lib/notes.ts', 'supabase/migrations/1_x.sql', 'docs/prds/PRD-1.md',
    'android/app/src/main/kotlin/com/x/HistoryScreen.kt', 'android/app/build.gradle.kts',
    'android/app/src/main/kotlin/com/x/contest/Contest.kt']) {
    assert.equal(isTestPath(f), false, f);
  }

  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const { execFileSync } = require('child_process');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'owned-qa-'));
  const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8' }).trim();
  try {
    git('init', '-q');
    git('config', 'user.email', 't@example.com');
    git('config', 'user.name', 'T');
    fs.mkdirSync(path.join(root, 'e2e'));
    fs.writeFileSync(path.join(root, 'e2e/a.spec.ts'), 'a\n');
    fs.writeFileSync(path.join(root, 'app.ts'), 'a\n');
    git('add', '-A');
    git('commit', '-qm', 'init');
    const start = git('rev-parse', 'HEAD');
    assert.deepEqual(qaNonTestChanges(root, start), []);
    fs.writeFileSync(path.join(root, 'e2e/a.spec.ts'), 'b\n');
    git('commit', '-qam', 'test(qa): fix');
    assert.deepEqual(qaNonTestChanges(root, start), []);
    fs.writeFileSync(path.join(root, 'app.ts'), 'b\n');
    git('commit', '-qam', 'oops');
    assert.deepEqual(qaNonTestChanges(root, start), ['app.ts']);
    assert.equal(qaNonTestChanges(root, null), null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// phoclub PHO-169, 2026-12-18: the owner's PRD draft of another item committed
// to the run's branch mid-QA, and the round was held as if QA had edited docs.
// Only commits Build Studio recorded as drafts are excused, by SHA: a message
// or a path is something an agent can imitate.
test('a recorded PRD draft commit made during QA is not counted as QA changing non-test files', () => {
  const { qaNonTestChanges } = require('./owned-execution');
  const { recordDraftCommit, loadDraftCommits } = require('./drafting');
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const { execFileSync } = require('child_process');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'owned-qa-draft-'));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'owned-qa-draft-state-'));
  const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8' }).trim();
  const write = (f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c); };
  const commitAll = (msg) => { git('add', '-A'); git('commit', '-qm', msg); return git('rev-parse', 'HEAD'); };
  const check = (from, extra = {}) => qaNonTestChanges(root, from, { draftCommits: loadDraftCommits(stateDir), ...extra });
  try {
    git('init', '-q');
    git('config', 'user.email', 't@example.com');
    git('config', 'user.name', 'T');
    write('docs/backlog-index.md', 'a\n');
    write('docs/prds/PRD-1.md', 'a\n');
    write('app.ts', 'a\n');
    const start = commitAll('init');

    // An unrecorded commit with the drafting message is not excused.
    write('docs/prds/PRD-9.md', 'forged\n');
    const forged = commitAll('docs(PHO-9): draft PRD');
    assert.deepEqual(check(start), ['docs/prds/PRD-9.md']);
    git('reset', '-q', '--hard', start);
    assert.ok(forged);

    // A recorded draft is excused.
    write('docs/backlog-index.md', 'b\n');
    write('docs/prds/PRD-2.md', 'new\n');
    recordDraftCommit(commitAll('docs(PHO-2): draft PRD'), stateDir);
    assert.deepEqual(check(start), []);
    // A recorded draft that also touched code excuses only its draft files.
    write('docs/prds/PRD-4.md', 'x\n');
    write('app.ts', 'sneaked\n');
    recordDraftCommit(commitAll('docs(PHO-4): draft PRD'), stateDir);
    assert.deepEqual(check(start), ['app.ts']);
    git('reset', '-q', '--hard', 'HEAD~1');
    // ...and never the run's own PRD.
    assert.deepEqual(check(start, { protectedFiles: ['docs/prds/PRD-2.md'] }), ['docs/prds/PRD-2.md']);

    // QA editing a file the draft also touched is still QA's change.
    write('docs/prds/PRD-2.md', 'edited by qa\n');
    commitAll('docs: qa edit');
    assert.deepEqual(check(start), ['docs/prds/PRD-2.md']);

    // A merge in the range excuses nothing.
    const mid = git('rev-parse', 'HEAD');
    git('checkout', '-qb', 'side');
    write('docs/prds/PRD-3.md', 'side\n');
    recordDraftCommit(commitAll('docs(PHO-3): draft PRD'), stateDir);
    git('checkout', '-q', '-');
    git('merge', '-q', '--no-ff', '-m', 'merge side', 'side');
    assert.deepEqual(check(mid), ['docs/prds/PRD-3.md']);

    // Only full SHAs are recorded.
    recordDraftCommit('not-a-sha', stateDir);
    assert.ok(loadDraftCommits(stateDir).every((s) => /^[0-9a-f]{40}$/.test(s)));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});
