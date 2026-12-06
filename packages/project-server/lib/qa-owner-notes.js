'use strict';

/**
 * Notes from the owner to the next QA validation round.
 *
 * The owner could send notes to the developers (send_to_devs `notes`), but not
 * to QA. When the open problem was QA's own (its specs were wrong, or it
 * needed permission to reset a local database to run them), the only way to
 * reach the next QA round was to type into its terminal after it started, and
 * that message reached round 6 after it had already reported (phoclub
 * PHO-046, 2026-12-06).
 *
 * So the advance endpoint takes `qaNotes` (and, where the next agent can only
 * be QA, plain `notes`) and keeps them on the run until the next QA round's
 * prompt is built. That prompt carries them at the top, and the step records
 * them, so a later reader can see what QA was told.
 */

const MAX_CHARS = 8000;

/** Keep `text` for the next QA round. Empty text changes nothing. */
function stash(wf, text, { source } = {}) {
  const t = typeof text === 'string' ? text.trim() : '';
  if (!t) return false;
  const prior = wf.qaOwnerNotes && wf.qaOwnerNotes.text ? `${wf.qaOwnerNotes.text}\n\n` : '';
  wf.qaOwnerNotes = { text: (prior + t).slice(0, MAX_CHARS), at: new Date().toISOString(), source: source || null };
  return true;
}

/**
 * Take the stashed notes for the QA round being launched: returns the prompt
 * section ('' when there are none) and the record to keep on the step.
 * Clears them from the run, so they reach exactly one round.
 */
function take(wf) {
  const n = wf.qaOwnerNotes;
  if (!n || !n.text) return { section: '', record: null };
  delete wf.qaOwnerNotes;
  const section = `\n\n## OWNER NOTES FOR THIS ROUND — READ FIRST\n\nThe owner wrote these for this validation round. They take precedence over the defaults below where the two differ (for example, permission to reset a local database or restart a local server to run a test). They do not lift the rule that you change only test code.\n\n${n.text}`;
  return { section, record: { text: n.text, at: n.at, source: n.source } };
}

module.exports = { stash, take, MAX_CHARS };
