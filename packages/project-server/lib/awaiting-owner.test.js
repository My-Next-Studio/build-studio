'use strict';

// Findings only the owner can close are reported on their own marker line and
// held for the owner, instead of looping fix rounds that change nothing.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseAwaitingOwner, holdsForOwner, parseOwnerChecks, mergeOwnerChecks, fixNoteForOwnerItems, AWAITING_OWNER_INSTRUCTIONS } = require('./awaiting-owner');
const { blockingCount } = require('./gate-blocked');

const OWNER_ONLY = [
  '**Approved:** no',
  '**Blocking:** 0  |  **Medium:** 0  |  **Low:** 0',
  '**Tests passed:** 15964/15966',
  '**Awaiting owner:** approve the 20 study queries and acknowledge the labelling guide (AC-1–AC-4)',
  '**Awaiting owner:** No Study result in LS-019 until the measured study has run (AC-5)',
].join('\n');

test('every marker line is an item, including one that starts with "No"', () => {
  assert.deepEqual(parseAwaitingOwner(OWNER_ONLY), [
    'approve the 20 study queries and acknowledge the labelling guide (AC-1–AC-4)',
    'No Study result in LS-019 until the measured study has run (AC-5)',
  ]);
});

test('a line filled with a negative is the absent line it was meant to be', () => {
  for (const negative of ['N/A', 'none', 'None — nothing waits on the owner', 'no', '—']) {
    assert.deepEqual(parseAwaitingOwner(`**Approved:** no\n**Awaiting owner:** ${negative}`), [], negative);
  }
});

test('owner items with no code defect and no approval hold the run', () => {
  assert.equal(holdsForOwner(OWNER_ONLY, blockingCount).length, 2);
});

test('a code defect beside them goes to the fix loop, not a hold', () => {
  const withDefect = OWNER_ONLY.replace('**Blocking:** 0', '**Blocking:** 1');
  assert.equal(holdsForOwner(withDefect, blockingCount), null);
});

test('a certified approval does not hold: the owner items stay informational', () => {
  const approved = OWNER_ONLY.replace('**Approved:** no', '**Approved:** yes');
  assert.equal(holdsForOwner(approved, blockingCount), null);
});

test('no marker, no hold', () => {
  assert.equal(holdsForOwner('**Approved:** no\n**Blocking:** 0', blockingCount), null);
});

test('the fix note lists the items and says they are not tasks', () => {
  const note = fixNoteForOwnerItems(['approve the queries']);
  assert.match(note, /these are not tasks/);
  assert.match(note, /- approve the queries/);
});

test('the instructions: owner checks never block, and the hold is for an open product decision only', () => {
  assert.match(AWAITING_OWNER_INSTRUCTIONS, /### Owner checks/);
  assert.match(AWAITING_OWNER_INSTRUCTIONS, /never blocking/);
  assert.match(AWAITING_OWNER_INSTRUCTIONS, /no proof is ever required/);
  assert.match(AWAITING_OWNER_INSTRUCTIONS, /\*\*Awaiting owner:\*\* </);
  assert.match(AWAITING_OWNER_INSTRUCTIONS, /Never use it for anything the owner would only check or sign off/);
});

test('owner checks: bullets under the heading (or the older Owner action items), deduped across reports', () => {
  const qa = '**Approved:** yes\n\n### Owner checks\n- Look at every view at 1024 × 720\n- [ ] AC-4: the fatal error screen\n\n### AC Coverage\n- not a check';
  const ac = '### Owner action items\n- AC-4: the fatal error screen\n* AC-7: launch from the Dock\n';
  assert.deepEqual(parseOwnerChecks(qa), ['Look at every view at 1024 × 720', 'AC-4: the fatal error screen']);
  let list = mergeOwnerChecks(undefined, parseOwnerChecks(qa), 'qa_validation');
  list = mergeOwnerChecks(list, parseOwnerChecks(ac), 'ac_verification');
  assert.deepEqual(list.map((c) => c.text), ['Look at every view at 1024 × 720', 'AC-4: the fatal error screen', 'AC-7: launch from the Dock']);
  assert.equal(list[2].step, 'ac_verification');
  assert.deepEqual(parseOwnerChecks('### Owner checks\n- None'), []);
});

// --- A round of several reviewers (the PRD review) ---

const { roundHoldsForOwner, roundOwnerItems, pmNoteForOwnerItems, PRD_REVIEW_OWNER_RULE } = require('./awaiting-owner');

const APPROVED = '**Approved:** yes\n**Blocking:** 0  |  **Medium:** 0  |  **Low:** 0';
const ARCHITECT_ASKS = [
  '**Approved:** no',
  '**Blocking:** 0  |  **Medium:** 0  |  **Low:** 0',
  '**Awaiting owner:** OQ-1: which role does the operator keep after handover (Member, Admin or co-Owner)? Sets AC-5 and AC-7.',
].join('\n');

test('five approving reviewers do not cancel the sixth one\'s question', () => {
  // phoclub PHO-022, 2026-11-30: five approved, Architect waited on OQ-1 for
  // eight rounds. Joined into one report, the approvals hid the question.
  const round = [APPROVED, APPROVED, APPROVED, ARCHITECT_ASKS, APPROVED, APPROVED];
  assert.equal(holdsForOwner(round.join('\n\n'), blockingCount), null);
  assert.deepEqual(roundHoldsForOwner(round, blockingCount), [
    'OQ-1: which role does the operator keep after handover (Member, Admin or co-Owner)? Sets AC-5 and AC-7.',
  ]);
});

test('a blocking defect anywhere in the round goes to the PM, not a hold', () => {
  const defect = '**Approved:** no\n**Blocking:** 1  |  **Medium:** 0  |  **Low:** 0';
  assert.equal(roundHoldsForOwner([ARCHITECT_ASKS, defect], blockingCount), null);
  // ...but the question still rides along to the PM.
  assert.equal(roundOwnerItems([ARCHITECT_ASKS, defect]).length, 1);
});

test('a clean round, or a question from an approving reviewer, does not hold', () => {
  assert.equal(roundHoldsForOwner([APPROVED, APPROVED], blockingCount), null);
  const approvedButAsks = `${APPROVED}\n**Awaiting owner:** pick a colour`;
  assert.equal(roundHoldsForOwner([approvedButAsks, APPROVED], blockingCount), null);
});

test('the same question from two reviewers is asked once', () => {
  assert.equal(roundHoldsForOwner([ARCHITECT_ASKS, ARCHITECT_ASKS], blockingCount).length, 1);
});

test('the PM is told to apply the owner\'s answer, and never to choose for the owner', () => {
  const note = pmNoteForOwnerItems(['OQ-1: which role?']);
  assert.match(note, /OQ-1: which role\?/);
  assert.match(note, /notes from the user/);
  assert.match(note, /do not\s+choose for the owner/);
});

test('PRD reviewers are told to mark owner questions instead of counting them as blocking', () => {
  assert.match(PRD_REVIEW_OWNER_RULE, /\*\*Awaiting owner:\*\*/);
  assert.match(PRD_REVIEW_OWNER_RULE, /Do NOT count it in `\*\*Blocking:\*\*`/);
});

test('the steps that prepare the build are told to ask the owner, not fake the approval', () => {
  const { blockedOnOwnerRule } = require('./awaiting-owner');
  const qa = blockedOnOwnerRule();
  assert.match(qa, /\*\*Awaiting owner:\*\* </);
  assert.match(qa, /Report `\*\*Approved:\*\*  ?no` while it is open/);
  assert.match(qa, /Never record an approval/);
  assert.doesNotMatch(qa, /§10/);

  // A spec author leaves its row alone: approving the step marks it Done.
  const spec = blockedOnOwnerRule({ specRow: true });
  assert.match(spec, /row in §10 as it was/);
  assert.match(spec, /\*\*All issues addressed:\*\*/);
});

test('the companion specs and the acceptance tests both carry the rule', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, 'api', 'workflow.js'), 'utf8');
  assert.match(src, /instruction \+= awaitingOwner\.blockedOnOwnerRule\(\{ specRow: true \}\)/);
  assert.match(src, /qaAgent\[0\]\.instruction \+= awaitingOwner\.blockedOnOwnerRule\(\)/);
});
