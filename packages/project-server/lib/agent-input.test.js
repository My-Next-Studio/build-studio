'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { inputBoxText, holdsMessage, deliverMessage } = require('./agent-input');

const RULE = '─'.repeat(40);
const pane = (box) => ['⏺ earlier output', '', RULE, `❯ ${box}`, RULE, '  ⏵⏵ auto mode on'].join('\n');

test('inputBoxText reads the text between the last two rules, without the prompt mark', () => {
  assert.equal(inputBoxText(pane('[Pasted text #1 +4 lines]')), '[Pasted text #1 +4 lines]');
  assert.equal(inputBoxText(pane('')), '');
});

test('inputBoxText is null for a pane with no input box (a shell)', () => {
  assert.equal(inputBoxText('$ ls\nfile.txt\n$ '), null);
});

test('holdsMessage sees a collapsed paste or the start of the message', () => {
  assert.equal(holdsMessage('[Pasted text #1 +3 lines]', 'anything'), true);
  assert.equal(holdsMessage('Owner decision for this round', 'Owner decision for this round: fix the specs'), true);
  assert.equal(holdsMessage('', 'Owner decision'), false);
});

// A fake terminal: the box shows the paste once it lands, and an Enter
// empties it only from the `acceptFrom`-th press on.
function fakeTerminal({ landsAfter = 0, acceptFrom = 1, hasBox = true } = {}) {
  let box = '';
  let captures = 0;
  let enters = 0;
  let pasted = false;
  return {
    paste: () => { pasted = true; },
    enter: () => { enters += 1; if (enters >= acceptFrom) box = ''; },
    capture: () => {
      captures += 1;
      if (pasted && enters === 0 && captures > landsAfter) box = '[Pasted text #1 +2 lines]';
      return hasBox ? pane(box) : '$ ';
    },
    sleep: async () => {},
    get enters() { return enters; },
  };
}

test('a paste that lands is submitted with one Enter', async () => {
  const t = fakeTerminal();
  const r = await deliverMessage('hello\nworld', t);
  assert.deepEqual(r, { submitted: true, enters: 1 });
});

test('an Enter swallowed during the paste is pressed again (the phoclub race)', async () => {
  const t = fakeTerminal({ acceptFrom: 2 });
  const r = await deliverMessage('hello\nworld', t);
  assert.deepEqual(r, { submitted: true, enters: 2 });
});

test('waits for a slow paste to land before pressing Enter', async () => {
  const t = fakeTerminal({ landsAfter: 4 });
  const r = await deliverMessage('hello\nworld', t);
  assert.equal(r.submitted, true);
  assert.equal(t.enters, 1);
});

test('reports not submitted when the text stays in the box', async () => {
  const t = fakeTerminal({ acceptFrom: 99 });
  const r = await deliverMessage('hello\nworld', t);
  assert.deepEqual(r, { submitted: false, enters: 2 });
});

test('a pane without an input box gets one Enter and an unknown result', async () => {
  const t = fakeTerminal({ hasBox: false });
  const r = await deliverMessage('hello', t);
  assert.deepEqual(r, { submitted: null, enters: 1 });
});
