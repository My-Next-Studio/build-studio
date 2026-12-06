'use strict';

/**
 * Typing a message into an agent's terminal, and making sure it was sent.
 *
 * A message is pasted into the CLI's input box and submitted with Enter. Sent
 * back to back, the Enter can arrive while the CLI is still taking in the
 * paste, and it is lost: the text stays in the input box as "[Pasted text #1]",
 * unsent, and nothing says so. The owner's decision for a QA round sat there
 * until the agent had already reported (phoclub, 2026-12-06).
 *
 * So the delivery waits for the paste to land in the input box, presses Enter,
 * and reads the box again. If the text is still there, it presses Enter once
 * more. It reports whether the box ended up empty, so a caller can tell the
 * owner a message did not go through instead of assuming it did.
 *
 * The input box is the region between the last two horizontal rules the CLI
 * draws (Claude Code frames its prompt with lines of "─"). A pane that has no
 * such frame (a shell, a non-interactive agent) has no box to read; delivery
 * then sends once and reports `submitted: null`, unknown.
 */

const RULE = /^\s*[─━]{8,}\s*$/;

/** The text inside the CLI's input box, or null when the pane shows none. */
function inputBoxText(paneText) {
  const lines = String(paneText || '').split('\n');
  const rules = [];
  lines.forEach((line, i) => { if (RULE.test(line)) rules.push(i); });
  if (rules.length < 2) return null;
  const end = rules[rules.length - 1];
  const start = rules[rules.length - 2];
  return lines.slice(start + 1, end)
    .map((l) => l.replace(/^\s*[❯>]\s?/, '').trimEnd())
    .join('\n')
    .trim();
}

/** Whether the box holds (part of) a pending paste of `message`. */
function holdsMessage(box, message) {
  if (!box) return false;
  if (/\[Pasted text/.test(box)) return true;
  // A short message shows as itself. Its first words are enough: the box may
  // wrap or cut the rest.
  const head = String(message || '').replace(/\s+/g, ' ').trim().slice(0, 20).trim();
  return head.length > 0 && box.replace(/\s+/g, ' ').includes(head);
}

const DEFAULTS = {
  landPollMs: 250,
  landTimeoutMs: 3000,
  settleMs: 300,
  confirmMs: 1500,
  maxEnters: 2,
};

/**
 * Paste `message`, press Enter, and confirm the input box emptied.
 *
 * @param {object} io
 * @param {(message: string) => void} io.paste   paste the text, no Enter
 * @param {() => void} io.enter                  press Enter
 * @param {() => string} io.capture              the pane's visible text
 * @param {(ms: number) => Promise<void>} [io.sleep]
 * @returns {Promise<{ submitted: boolean|null, enters: number }>}
 */
async function deliverMessage(message, io, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const sleep = io.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const box = () => inputBoxText(io.capture());

  io.paste(message);

  // Wait for the paste to show in the box. A pane with no box (null) cannot
  // be read: send once and stop.
  let waited = 0;
  let current = box();
  while (current !== null && !holdsMessage(current, message) && waited < o.landTimeoutMs) {
    await sleep(o.landPollMs);
    waited += o.landPollMs;
    current = box();
  }
  if (current === null) {
    await sleep(o.settleMs);
    io.enter();
    return { submitted: null, enters: 1 };
  }

  let enters = 0;
  while (enters < o.maxEnters) {
    await sleep(o.settleMs);
    io.enter();
    enters += 1;
    await sleep(o.confirmMs);
    if (!holdsMessage(box(), message)) return { submitted: true, enters };
  }
  return { submitted: false, enters };
}

module.exports = { inputBoxText, holdsMessage, deliverMessage, DEFAULTS };
