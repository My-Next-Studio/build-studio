'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { classifyMergeFailure, mergeFixDecision, gateOutputTail, MAX_MERGE_FIX_ROUNDS } = require('./merge-gate-fix');

// Shapes of real refusals (phoclub's ci-check through git's pre-merge-commit hook).
const FORMAT_REFUSAL = [
  'Command failed: git merge exec/PHO-042 --no-ff -m Merge exec/PHO-042: PHO-042',
  'ci-check: mode=pre-merge',
  '━━ formatting (prettier --check)',
  '[warn] apps/web/test/admin-channel-copy.test.ts',
  '✗ formatting (prettier --check) FAILED (4.3s) — full log: /p/tmp/ci-check/last-run.log',
  "Not committing merge; use 'git commit' to complete the merge.",
].join('\n');
const DOCKER_DOWN = [
  'Command failed: git merge exec/PHO-087 --no-ff -m Merge exec/PHO-087: PHO-087',
  'ci-check: PREFLIGHT FAILED — docker is installed but the daemon is not running (start OrbStack/Docker)',
  "Not committing merge; use 'git commit' to complete the merge.",
].join('\n');
const WEAKENS_GATE = [
  'Command failed: git merge exec/PHO-050 --no-ff',
  'ci-check: BLOCKED — this change weakens the gate (1 flagged item(s)):',
  "Not committing merge; use 'git commit' to complete the merge.",
].join('\n');
const CONFLICT = 'Command failed: git merge x\nCONFLICT (content): Merge conflict in a.md\nAutomatic merge failed; fix conflicts and then commit the result.';

test('classify: a hook refusal is a gate failure an agent can fix', () => {
  assert.equal(classifyMergeFailure(FORMAT_REFUSAL), 'gate');
});

test('classify: PREFLIGHT FAILED and BLOCKED are not for an agent', () => {
  assert.equal(classifyMergeFailure(DOCKER_DOWN), 'environment');
  assert.equal(classifyMergeFailure(WEAKENS_GATE), 'environment');
});

test('classify: conflicts and git failures outside the hook are not gate failures', () => {
  assert.equal(classifyMergeFailure(CONFLICT), 'conflict');
  assert.equal(classifyMergeFailure('git merge timed out after 30 min'), 'other');
  assert.equal(classifyMergeFailure(''), 'other');
});

test('decision: a lean run gets a fix round for a gate refusal, numbered from 1', () => {
  assert.deepEqual(mergeFixDecision({}, FORMAT_REFUSAL, { lean: true }), { fix: true, kind: 'gate', round: 1 });
  assert.deepEqual(mergeFixDecision({ mergeFixRounds: 1 }, FORMAT_REFUSAL, { lean: true }), { fix: true, kind: 'gate', round: 2 });
});

test('decision: the rounds are capped, then the run stops for the owner', () => {
  const d = mergeFixDecision({ mergeFixRounds: MAX_MERGE_FIX_ROUNDS }, FORMAT_REFUSAL, { lean: true });
  assert.equal(d.fix, false);
  assert.match(d.reason, /already ran/);
});

test('decision: a full-chain run, the machine and the owner get no fix round', () => {
  assert.match(mergeFixDecision({}, FORMAT_REFUSAL, { lean: false }).reason, /lean execution runs only/);
  assert.equal(mergeFixDecision({}, DOCKER_DOWN, { lean: true }).fix, false);
  assert.equal(mergeFixDecision({}, WEAKENS_GATE, { lean: true }).fix, false);
  assert.equal(mergeFixDecision({}, CONFLICT, { lean: true }).fix, false);
});

test('gateOutputTail keeps the end of a long output, where the verdict is', () => {
  const long = `${'x'.repeat(100)}VERDICT`;
  assert.equal(gateOutputTail(long, 10), '…xxxVERDICT');
  assert.equal(gateOutputTail(' short \n'), 'short');
});
