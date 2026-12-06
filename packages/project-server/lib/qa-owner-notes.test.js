'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { stash, take, MAX_CHARS } = require('./qa-owner-notes');

test('stashed notes reach exactly one QA round, at the top of its prompt', () => {
  const wf = {};
  assert.equal(stash(wf, '  Reset the local DB to run the E2E specs.  ', { source: 'review cap' }), true);
  const first = take(wf);
  assert.match(first.section, /## OWNER NOTES FOR THIS ROUND/);
  assert.match(first.section, /Reset the local DB to run the E2E specs\./);
  assert.equal(first.record.source, 'review cap');
  assert.equal(wf.qaOwnerNotes, undefined);
  assert.deepEqual(take(wf), { section: '', record: null });
});

test('empty or missing notes change nothing', () => {
  const wf = {};
  assert.equal(stash(wf, '   '), false);
  assert.equal(stash(wf, undefined), false);
  assert.equal(wf.qaOwnerNotes, undefined);
});

test('a second note before the round starts is added, not lost', () => {
  const wf = {};
  stash(wf, 'first');
  stash(wf, 'second');
  assert.match(take(wf).section, /first\n\nsecond/);
});

test('notes are capped', () => {
  const wf = {};
  stash(wf, 'x'.repeat(MAX_CHARS + 500));
  assert.equal(wf.qaOwnerNotes.text.length, MAX_CHARS);
});
