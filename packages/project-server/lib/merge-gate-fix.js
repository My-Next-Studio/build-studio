'use strict';

// When merge_to_main fails, decide whether a fix round on the run branch can
// clear it, so a run whose merge the gate refused does not simply stop.
//
// A managed project can install a pre-merge-commit hook as its merge gate
// (format, lint, build, tests, secret scan). Most refusals are code problems an
// agent can fix on the run branch: an unformatted file, a lint error, a secret
// scan hit in a fixture. Some are not: the machine (Docker down, a tool
// missing) or a decision only the owner makes (a change that weakens the gate).
// A gate marks those with a line containing `PREFLIGHT FAILED` or `BLOCKED`,
// and they are never sent to an agent. Neither is a merge conflict or a
// failure from git itself.

/** Fix rounds a run gets for refused merges before it stops for the owner. */
const MAX_MERGE_FIX_ROUNDS = 2;

/** The most gate output handed to the fix agent: the end, where the verdict is. */
const MAX_GATE_OUTPUT = 8000;

// Git's line when a pre-merge-commit hook exits non-zero.
const HOOK_REFUSED = /Not committing merge/;
// The gate stopped before judging the change, or the change needs the owner.
const NOT_FOR_AN_AGENT = /PREFLIGHT FAILED|\bBLOCKED\b/;
const CONFLICT = /CONFLICT \(|Automatic merge failed/;

/**
 * What stopped a merge, from git's error message.
 * @param {string} message  the failed `git merge`'s error message (it carries the hook's output)
 * @returns {'gate'|'environment'|'conflict'|'other'}
 */
function classifyMergeFailure(message) {
  const text = String(message || '');
  if (CONFLICT.test(text)) return 'conflict';
  if (!HOOK_REFUSED.test(text)) return 'other';
  if (NOT_FOR_AN_AGENT.test(text)) return 'environment';
  return 'gate';
}

/**
 * Whether this failed merge goes to a fix round.
 * @param {object} wf       the workflow
 * @param {string} message  the failed merge's error message
 * @param {object} opts
 * @param {boolean} opts.lean  whether the run is a lean execution run
 * @returns {{ fix: boolean, kind: string, round?: number, reason?: string }}
 *   round is the fix round this would be (1-based); reason says why not.
 */
function mergeFixDecision(wf, message, { lean, maxRounds = MAX_MERGE_FIX_ROUNDS }) {
  const kind = classifyMergeFailure(message);
  if (kind === 'environment') return { fix: false, kind, reason: 'the gate stopped on something outside the code (PREFLIGHT FAILED or BLOCKED)' };
  if (kind === 'conflict') return { fix: false, kind, reason: 'a merge conflict, not a gate refusal' };
  if (kind === 'other') return { fix: false, kind, reason: 'git failed outside the merge gate' };
  if (!lean) return { fix: false, kind, reason: 'automatic merge fixes run in lean execution runs only' };
  const done = (wf && wf.mergeFixRounds) || 0;
  if (done >= maxRounds) return { fix: false, kind, reason: `${done} automatic fix round(s) already ran for this merge` };
  return { fix: true, kind, round: done + 1 };
}

/** The end of the gate's output, where the failing stage is named. */
function gateOutputTail(message, max = MAX_GATE_OUTPUT) {
  const text = String(message || '').trim();
  return text.length > max ? `…${text.slice(-max)}` : text;
}

module.exports = { classifyMergeFailure, mergeFixDecision, gateOutputTail, MAX_MERGE_FIX_ROUNDS };
