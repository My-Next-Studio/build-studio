'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const emptyTurn = require('./codex-empty-turn');
const { endedWithoutWorking } = require('./codex-telemetry');

function rollout(rows) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-empty-'));
  const p = path.join(dir, 'rollout.jsonl');
  fs.writeFileSync(p, rows.map((r) => JSON.stringify(r)).join('\n'));
  return p;
}
const user = { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Implement TASK 1' }] } };
const answer = { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'I did not implement it.' }] } };
const done = { type: 'event_msg', payload: { type: 'task_complete' } };
const call = (type) => ({ type: 'response_item', payload: { type, name: 'exec' } });

test('endedWithoutWorking: a completed turn with no tool call at all', () => {
  assert.equal(endedWithoutWorking(rollout([user, answer, done])), true);
});

test('endedWithoutWorking: any tool call, an aborted turn, an unfinished or missing session is not it', () => {
  for (const type of ['function_call', 'custom_tool_call', 'local_shell_call']) {
    assert.equal(endedWithoutWorking(rollout([user, call(type), answer, done])), false, type);
  }
  assert.equal(endedWithoutWorking(rollout([user, { type: 'event_msg', payload: { type: 'turn_aborted' } }, done])), false);
  assert.equal(endedWithoutWorking(rollout([user, answer])), false, 'still running');
  assert.equal(endedWithoutWorking(null), false);
  assert.equal(endedWithoutWorking('/no/such/rollout.jsonl'), false);
});

const AGENT = { cli: 'codex', window: 't1-fullstac', agentCwd: '/p/phoclub', role: 'Fullstack Dev' };

test('decide: one restart for an exited Codex agent whose turn did nothing, then it stops', () => {
  const ask = (agent, over = {}) => emptyTurn.decide({ agent, stalledReason: 'exited_not_reported', endedWithoutWorking: true, ...over });
  assert.equal(ask(AGENT), 'retry');
  assert.equal(ask({ ...AGENT, emptyTurnRetries: 1 }), 'exhausted');
});

test('decide: leaves every other case to the owner', () => {
  const ask = (agent, over = {}) => emptyTurn.decide({ agent, stalledReason: 'exited_not_reported', endedWithoutWorking: true, ...over });
  assert.equal(ask(AGENT, { endedWithoutWorking: false }), null, 'it worked, then exited');
  assert.equal(ask(AGENT, { stalledReason: 'model_stalled' }), null);
  assert.equal(ask({ ...AGENT, cli: 'claude' }), null);
  assert.equal(ask({ ...AGENT, feedback: 'done' }), null);
  assert.equal(ask({ ...AGENT, agentCwd: undefined }), null, 'nowhere known to start it from');
});

test('relaunchCommand runs the agent\'s own start script from its directory', () => {
  assert.equal(emptyTurn.relaunchCommand(AGENT), "clear; cd '/p/phoclub' && bash start-t1-fullstac.sh");
  assert.equal(emptyTurn.relaunchCommand({ ...AGENT, agentCwd: "/p/it's" }), "clear; cd '/p/it'\\''s' && bash start-t1-fullstac.sh");
});

test('sessionSince: the latest restart, else the launch', () => {
  assert.equal(emptyTurn.sessionSince({ startedAt: 'a' }), 'a');
  assert.equal(emptyTurn.sessionSince({ startedAt: 'a', codexSessionSince: 'b' }), 'b');
});

test('server.js restarts once, drops the old rollout, and times rollouts from the restart', () => {
  const src = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
  assert.match(src, /rolloutPredates\(agent\.codexRolloutPath, since\)/);
  assert.match(src, /rolloutPredates\(found, since\)/);
  const block = src.slice(src.indexOf("if (emptyTurn === 'retry')"), src.indexOf("if (emptyTurn === 'exhausted')"));
  assert.match(block, /codexEmptyTurn\.relaunchCommand\(agent\)/);
  assert.match(block, /agent\.codexSessionSince = /);
  assert.match(block, /delete agent\.codexRolloutPath/);
  assert.match(block, /continue;/);
});
