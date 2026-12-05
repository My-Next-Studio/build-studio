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
test('validation lets QA fix its own tests, and only its tests', () => {
  const { isTestPath, qaNonTestChanges } = require('./owned-execution');
  const header = ownedReviewHeader({ testPlan: PLAN });
  assert.match(header, /A DEFECT IN ONE IS YOURS TO FIX, HERE/);
  assert.match(header, /### Acceptance tests fixed/);
  assert.match(header, /test\(qa\):/);
  assert.match(ownedFixSection({ prdPath: 'p.md', findings: 'x' }), /QA fixes its own tests in the next validation round/);
  assert.match(contractSection('QA'), /Your tests can be wrong too/);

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
