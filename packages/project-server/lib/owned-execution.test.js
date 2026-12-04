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
