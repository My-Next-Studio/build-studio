'use strict';

// The owner's acknowledgement of a merge the project's gate refused as
// weakening it, written through the API instead of pasted into a terminal.
//
// A gate can refuse a merge that removes, skips or loosens tests, or edits the
// gate itself, until the owner acknowledges exactly that change. phoclub's
// gate prints the flagged items and a one-line shell command that writes a
// digest of (base, merged tree, flagged items) into a file in the git
// directory. The owner used to copy that line into a terminal; an agent running
// the queue on the owner's behalf, with the owner away from the machine, had no
// way to act on the owner's approval at all.
//
// So the request is parsed from the refusal and kept on the step, and the
// `acknowledge_gate` action writes it, on two conditions that keep it the
// owner's decision rather than a way around the gate:
//   - the digest must be the one this refusal printed: nothing else can be
//     acknowledged, and a changed merge needs a new refusal and a new approval;
//   - `approvedBy` must say who approved and how (the owner in the hub, or the
//     owner's words relayed by an agent). It is kept on the run and shown.
//
// Contract for a gate (any project): print the flagged items as indented
// `<path> — <detail>` lines under a line containing `BLOCKED`, and the write as
//   printf '%s\n' <64 hex digest> > '<file inside the repository's git dir>'
// A file outside the git directory is never written.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const WRITE_LINE = /printf '%s\\n' ([0-9a-f]{64}) > '([^'\n]+)'/;

/**
 * The acknowledgement a refused merge asks for, or null.
 * @param {string} message  the failed merge's error message (it carries the hook's output)
 * @returns {{ digest: string, file: string, items: { path: string, detail: string }[] } | null}
 */
function parseAckRequest(message) {
  const text = String(message || '');
  const write = text.match(WRITE_LINE);
  if (!write || !/\bBLOCKED\b/.test(text)) return null;
  const items = [];
  const lines = text.split('\n');
  const start = lines.findIndex((l) => /\bBLOCKED\b/.test(l));
  for (let i = start + 1; i < lines.length; i++) {
    const m = lines[i].match(/^\s{2,}(\S.*?) — (.+)$/);
    if (!m) break;
    items.push({ path: m[1], detail: m[2].trim() });
  }
  // The count the gate states on its BLOCKED line, when it states one, so a
  // reader can tell a list it parsed short (gate-auto-review.js holds on it).
  const count = lines[start].match(/\((\d+) flagged item/);
  return { digest: write[1], file: write[2], items, ...(count ? { expectedCount: Number(count[1]) } : {}) };
}

/** The repository's common git directory (shared by worktrees), resolved. */
function gitCommonDir(projectRoot) {
  const rel = execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: projectRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  return fs.realpathSync(path.resolve(projectRoot, rel));
}

/**
 * Write the acknowledgement. Throws with a message for the caller to return
 * as a 400 when the request does not hold.
 *
 * @param {object} args
 * @param {string} args.projectRoot
 * @param {object} args.request   the step's stored ackRequest
 * @param {string} args.digest    the digest the caller acknowledges
 * @param {string} args.approvedBy  who approved, and how
 * @returns {{ file: string }}
 */
function writeAck({ projectRoot, request, digest, approvedBy }) {
  if (!request) throw new Error('this merge step is not waiting for a gate acknowledgement');
  if (typeof approvedBy !== 'string' || !approvedBy.trim()) {
    throw new Error('approvedBy is required: who approved the flagged changes, and how (e.g. "owner in the hub", or the owner\'s words relayed by an agent)');
  }
  if (digest !== request.digest) {
    throw new Error(`digest ${String(digest).slice(0, 12)}… is not the one this refusal asks for (${request.digest.slice(0, 12)}…): acknowledge exactly the change the gate printed`);
  }
  const gitDir = gitCommonDir(projectRoot);
  const target = path.resolve(projectRoot, request.file);
  const dir = path.dirname(target);
  fs.mkdirSync(dir, { recursive: true });
  // Resolve links only after the folder exists, so a link cannot point it out.
  const realDir = fs.realpathSync(dir);
  const rel = path.relative(gitDir, realDir);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`refusing to write ${request.file}: it is not inside the repository's git directory`);
  }
  const file = path.join(realDir, path.basename(target));
  fs.writeFileSync(file, `${request.digest}\n`);
  return { file };
}

module.exports = { parseAckRequest, writeAck };
