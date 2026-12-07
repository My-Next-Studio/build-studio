'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const { parseAckRequest, writeAck } = require('./gate-ack');

const DIGEST = 'd0d02134567babfad476d64b83dfbf138690450214859adac3afa3061e05ba0c';
const refusal = (file) => [
  'Command failed: git merge exec/PHO-096 --no-ff -m Merge exec/PHO-096: PHO-096',
  'ci-check: mode=pre-merge',
  'ci-check: BLOCKED — this change weakens the gate (2 flagged item(s)):',
  '   scripts/lib/provision.mjs — gate file modified',
  '   scripts/test/pho007-migration.integration.test.mjs — 1 skip marker(s) added',
  '',
  'To merge it anyway, the owner acknowledges exactly this change and retries the merge:',
  `   mkdir -p '${path.dirname(file)}' && printf '%s\\n' ${DIGEST} > '${file}'`,
  "Not committing merge; use 'git commit' to complete the merge.",
].join('\n');

function makeRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-ack-'));
  execFileSync('git', ['init', '-q'], { cwd: root });
  return { root, clean: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('parse: the digest, the file and the flagged items of a refusal', () => {
  const r = parseAckRequest(refusal('/repo/.git/phoclub-gate/acknowledgement'));
  assert.equal(r.digest, DIGEST);
  assert.equal(r.file, '/repo/.git/phoclub-gate/acknowledgement');
  assert.deepEqual(r.items, [
    { path: 'scripts/lib/provision.mjs', detail: 'gate file modified' },
    { path: 'scripts/test/pho007-migration.integration.test.mjs', detail: '1 skip marker(s) added' },
  ]);
});

test('parse: an ordinary gate failure or a preflight stop asks for nothing', () => {
  assert.equal(parseAckRequest('✗ formatting (prettier --check) FAILED\nNot committing merge'), null);
  assert.equal(parseAckRequest('ci-check: PREFLIGHT FAILED — docker is not running'), null);
  assert.equal(parseAckRequest(''), null);
});

test('write: the matching digest is written into the git directory', () => {
  const repo = makeRepo();
  try {
    const file = path.join(repo.root, '.git', 'phoclub-gate', 'acknowledgement');
    const request = parseAckRequest(refusal(file));
    const out = writeAck({ projectRoot: repo.root, request, digest: DIGEST, approvedBy: 'owner in the hub' });
    assert.equal(fs.readFileSync(out.file, 'utf8'), `${DIGEST}\n`);
  } finally { repo.clean(); }
});

test('write: another digest, no approver, or no pending request is refused and writes nothing', () => {
  const repo = makeRepo();
  try {
    const file = path.join(repo.root, '.git', 'phoclub-gate', 'acknowledgement');
    const request = parseAckRequest(refusal(file));
    assert.throws(() => writeAck({ projectRoot: repo.root, request, digest: 'a'.repeat(64), approvedBy: 'owner' }), /is not the one this refusal asks for/);
    assert.throws(() => writeAck({ projectRoot: repo.root, request, digest: DIGEST, approvedBy: ' ' }), /approvedBy is required/);
    assert.throws(() => writeAck({ projectRoot: repo.root, request: null, digest: DIGEST, approvedBy: 'owner' }), /not waiting/);
    assert.equal(fs.existsSync(file), false);
  } finally { repo.clean(); }
});

test('write: a file outside the git directory is never written', () => {
  const repo = makeRepo();
  try {
    for (const file of [path.join(repo.root, 'tracked-ack'), path.join(repo.root, '.git', '..', 'escape')]) {
      const request = parseAckRequest(refusal(file));
      assert.throws(() => writeAck({ projectRoot: repo.root, request, digest: DIGEST, approvedBy: 'owner' }), /not inside the repository's git directory/);
      assert.equal(fs.existsSync(file), false);
    }
  } finally { repo.clean(); }
});

test('parseAckRequest keeps the count the gate states, so a short list can be told', () => {
  const r = parseAckRequest(refusal('/repo/.git/phoclub-gate/acknowledgement'));
  assert.equal(r.expectedCount, r.items.length);
});
