'use strict';

/**
 * "This agent is alive and will never make progress."
 *
 * `agent-recovery.js` answers a different question — is the PROCESS alive? — and
 * answers it correctly. Its core assumption is even documented there: *a live
 * Claude repaints its UI constantly, so a live agent's log never goes silent*.
 * That is true, and it is exactly why a permanently blocked agent is invisible:
 * it is alive, it is repainting, and the idle-stall timer never fires.
 *
 * Liveness and progress are different axes. Three real failures in one day, all
 * of which left the process healthy and nothing surfaced any of them:
 *
 *  - **Auth expiry mid-run.** Three reviewers hit `Login expired · Please run
 *    /login` and sat at the prompt for 39 minutes while the three that had
 *    already reported looked fine.
 *  - **Finished but never reported.** An agent wrote a complete review, then
 *    stopped without running its feedback POST. `workflow/feedback` appeared in
 *    its log exactly once — in the prompt, never executed. Twice in five days.
 *  - **Waiting at a prompt** with nothing recoverable behind it.
 *
 * The discriminator is what the pane ENDS with. A working agent shows a spinner
 * and an interrupt hint; a blocked one shows a bare prompt:
 *
 *     ✻ Whirlpooling… (1m 6s · ↓ 4.0k tokens)     <- working
 *     ⏵⏵ bypass permissions … · esc to interrupt
 *
 *     ❯                                            <- waiting, forever
 *     ⏵⏵ bypass permissions (shift+tab to cycle)
 *
 * Everything here is advisory. A false positive costs a glance; a false halt
 * costs a run — the same call the owner already made for human gates.
 */

/**
 * Auth and quota failures, which the agent cannot resolve and which typically
 * hit every running agent at once. Matched against pane text, so the strings
 * are what the CLI actually prints.
 */
const AUTH_PATTERNS = [
  { re: /Login expired/i, why: 'the CLI login expired', fix: 'Run `/login` in a terminal, then relaunch the step.' },
  { re: /Please run \/login/i, why: 'the CLI is asking for login', fix: 'Run `/login` in a terminal, then relaunch the step.' },
  { re: /Invalid API key/i, why: 'the API key was rejected', fix: 'Fix the credential, then relaunch the step.' },
  { re: /credit balance is too low/i, why: 'the account is out of credit', fix: 'Top up the account, then relaunch the step.' },
  { re: /(usage|rate) limit (reached|exceeded)/i, why: 'a usage limit was reached', fix: 'Wait for the limit to reset, then relaunch the step.' },
  { re: /session limit .*(reached|exceeded)/i, why: 'the session limit was reached', fix: 'Wait for the session limit to reset, then relaunch the step.' },
];

/** The CLI only prints this while it is actually working on something. */
const WORKING_MARKERS = [
  /esc to interrupt/i,
  /\besc\b to cancel/i,
];

/**
 * Positive evidence that the pane is at a DIALOG, checked before the working
 * markers and overriding them.
 *
 * The absence-of-working-marker rule below is right in general but has one
 * systematic blind spot: a selection dialog draws its own footer, and that
 * footer says "Esc to cancel" — which `WORKING_MARKERS` matches. So the single
 * most common way an agent blocks on a human, the CLI's own question prompt,
 * was read as proof it was busy.
 *
 * That is exactly what happened on fazon FAZ-261 (2026-08-18): a dev agent hit
 * a genuine design fork, drew a six-option menu, and waited. Nothing surfaced
 * it — the idle timeout eventually fired and reported the process as EXITED,
 * while it sat holding 50 minutes of context and uncommitted work.
 *
 * These markers are the dialog's navigation affordances, which no working
 * spinner prints.
 */
const WAITING_MARKERS = [
  /enter to select/i,
  /↑\/↓ to navigate/i,
  /\bto navigate\b.*\bto cancel\b/i,
];

/**
 * Claude Code is idle between turns but NOT finished: background shells or
 * goal mode will wake it again. Between turns it shows a bare prompt without
 * "esc to interrupt", which the prompt reading took as "waiting" — and with a
 * one-line status message in its transcript, as "finished but never reported"
 * (fazon FAZ-376, 2026-10-05: a dev agent waiting on its full test suite in two
 * background shells, offered for Recover with a 44-character "report").
 *
 *     ✻ Worked for 10m 6s · done 8:00 AM · 2 shells still running
 *     ◎ /goal active (1h)
 *     ⏵⏵ bypass permissions on · 2 shells · ← for agents
 *
 * Monitors are listed beside shells, and count the same:
 *
 *     ✻ Churned for 21s · done 10:58 AM · 1 shell, 1 monitor still running
 *     ⏵⏵ auto mode on · 1 shell, 1 monitor · ↓ to manage
 *
 * Trade-off, stated: an agent that finished but left a dev server running in a
 * background shell is no longer flagged here; the idle timeout catches it later.
 */
const BACKGROUND_WORK_MARKERS = [
  /\b\d+\s+(?:shells?|monitors?)(?:,\s*\d+\s+(?:shells?|monitors?))*\s+still\s+running\b/i,
  /·\s*\d+\s+(?:shells?|monitors?)(?:,\s*\d+\s+(?:shells?|monitors?))*\s*·/,
  /\/goal\s+active\b/i,
];

/**
 * A pane this short cannot show a dialog's footer, so reading it proves
 * nothing either way. The hub's live terminal sizes the agent's window
 * (tmux window-size latest), and a viewer squeezed under a tall banner once
 * left a waiting agent's pane one row tall: the screen showed only the
 * highlighted option, the "Enter to select" footer was gone, and the question
 * vanished from the banner while the agent still waited (fazon FAZ-414,
 * 2026-10-12). Below this height the last reading stands.
 */
const MIN_READABLE_PANE_ROWS = 8;

function paneTooShortToRead(rows) {
  return Number.isFinite(rows) && rows < MIN_READABLE_PANE_ROWS;
}

function hasBackgroundWork(paneText) {
  const t = String(paneText || '');
  return BACKGROUND_WORK_MARKERS.some((re) => re.test(t));
}

// Claude Code emits a "✻ <Word> for <time>" line when an agent's turn ends
// (e.g. "✻ Cogitated for 3m 39s", "✻ Crunched for 24s"). While processing it
// shows "✶ <Word>ing… still thinking" instead. This signal disambiguates
// "agent finished and is waiting" from "agent is still working" — and it also
// disambiguates the agent's own output from prompt scrollback (prompts may
// contain prior-round feedback markers like **Approved:** but never the
// turn-complete glyph).
// Anchor on the duration unit ("for 32s" / "for 4m 32s"), not just "for <digit>":
// Claude Code 2.1.x shows `✻ Waiting for 2 background agents to finish` WHILE
// the agent is still working, which the unit-less pattern false-matched —
// nudging (and risking a premature feedback POST from) mid-task agents.
const TURN_COMPLETE_PATTERN = /✻\s+\S+\s+for\s+\d+[smh]\b/g;

/**
 * Did the agent's most recent turn end, with nothing after it?
 *
 * The turn-end line alone is not enough, because it stays on screen after the
 * agent starts again. `claude --resume` reprints the earlier conversation, old
 * turn-end lines included, so an agent resumed after a power cut was told its
 * output "looks complete" seconds after it woke (fazon FAZ-460, 2026-10-25).
 * A later turn shows as a submitted prompt (`❯ text` in the transcript) or
 * as output (`⏺ ...`) below the last turn-end line. The composer also starts
 * with `❯`, but it sits directly under a box rule, so it is not counted.
 */
function lastTurnEnded(paneText) {
  const t = String(paneText || '');
  let last = null;
  for (const m of t.matchAll(TURN_COMPLETE_PATTERN)) last = m;
  if (!last) return false;
  const after = t.slice(last.index + last[0].length).split('\n').slice(1);
  return !after.some((line, i) => /^⏺/.test(line)
    || (/^❯\s*\S/.test(line) && !/^─{3,}/.test(after[i - 1] || '')));
}

/**
 * What the idle timeout does with an agent whose log has been silent `idleMs`.
 *
 * Background work pending (above) stretches the limit from `shortMs` to
 * `longMs` instead of switching the timeout off: an agent that finished but
 * left a dev server running in a background shell must still surface. An
 * agent waiting on the owner's decision never times out. An agent the short
 * limit already stamped "Stalled", now seen waiting on its own background work
 * within the long limit, is revived (fazon FAZ-367, 2026-10-10: a lean builder
 * waiting on Lighthouse was reported failed after 15 minutes).
 *
 * Returns 'timeout', 'revive', or null (leave it alone).
 */
function idleTimeoutVerdict({ idleMs, shortMs, longMs, backgroundWork, waitingForOwner, status, error }) {
  if (waitingForOwner) return null;
  const limit = backgroundWork ? longMs : shortMs;
  if (idleMs > limit) return 'timeout';
  if (backgroundWork && status === 'error' && /^Stalled — no log activity/.test(error || '')) return 'revive';
  return null;
}

/**
 * Is the pane sitting at an input prompt rather than working?
 *
 * Deliberately positive-evidence-based: we look for the WORKING marker and
 * treat its absence as waiting, rather than trying to enumerate every shape a
 * prompt can take. A pane we cannot read at all is not evidence of anything.
 */
function isAwaitingInput(paneText) {
  const t = String(paneText || '');
  if (!t.trim()) return false;
  // A dialog's own footer beats the working markers it happens to contain.
  if (WAITING_MARKERS.some((re) => re.test(t))) return true;
  return !WORKING_MARKERS.some((re) => re.test(t));
}

/**
 * Classify a RUNNING agent that the process check already called alive.
 *
 * @param {object} p
 * @param {string} p.paneText        recent pane capture
 * @param {number} p.idleMs          ms since the agent's log last changed
 * @param {boolean} p.hasFeedback    has it reported?
 * @param {boolean} [p.hasRecoverableReport]  does a transcript/commit report exist?
 * @param {number} [p.waitConfirmMs] how long a bare prompt must persist
 * @returns {{reason,title,detail,action}|null}
 */
/**
 * The question an agent is holding at, as the pane shows it: the dialog's
 * heading and options, up to the navigation footer. So the card can show what
 * is being asked, not just that something is (launch-studio LS-167,
 * 2026-09-30: an agent waited ten hours on a dependency question nobody saw).
 */
function extractQuestion(paneText) {
  const lines = String(paneText || '').split('\n').map((l) => l.replace(/\s+$/, ''));
  let end = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (WAITING_MARKERS.some((re) => re.test(lines[i]))) { end = i; break; }
  }
  if (end < 0) return null;
  // The dialog starts at the last rule line (────) or checkbox heading (☐)
  // above the footer; fall back to the previous 16 lines.
  let start = Math.max(0, end - 16);
  for (let i = end - 1; i >= Math.max(0, end - 40); i--) {
    if (/^\s*[☐☒]/.test(lines[i]) || /^\s*[─━]{8,}/.test(lines[i])) { start = i; if (/[☐☒]/.test(lines[i])) break; }
  }
  const body = lines.slice(start, end)
    .filter((l) => !/^\s*[─━]{8,}\s*$/.test(l))
    .map((l) => l.replace(/^\s*[│|]\s?/, '').replace(/^\s*[☐☒]\s*/, ''))
    .join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return body ? body.slice(0, 2000) : null;
}

/**
 * CLIs whose workflow agents run NON-interactively (`codex exec`,
 * `opencode run`). They never draw a prompt or a dialog and never print
 * Claude's "esc to interrupt", so the prompt reading below — absence of a
 * working marker means "waiting" — called every quiet codex agent "sitting at
 * an input prompt… answer it in the live terminal". There is nothing to answer:
 * a quiet non-interactive agent is either working on a long model turn or
 * waiting on a model that has stopped answering (launch-studio LS-187,
 * 2026-10-05: codex sent a tool result at 06:43 and got nothing back).
 */
const NON_INTERACTIVE_CLIS = new Set(['codex', 'opencode']);

/** How long a non-interactive agent may be silent before it reads as stalled. */
const MODEL_STALL_MS = 10 * 60 * 1000;

const clock = (ms) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

function classifyNonInteractive({ cli, idleMs, modelLastActivityMs, now, modelStallMs, hasRecoverableReport, waitConfirmMs, exited }) {
  // The model's own activity record (codex's rollout) beats the pane log: the
  // log only moves when a command finishes, the rollout moves as tokens stream.
  const silentMs = Number.isFinite(modelLastActivityMs) ? now - modelLastActivityMs : idleMs;
  // A quiet rollout that ENDS in a report is a finished agent, not a stalled
  // model: it wrote its report and exited without the curl (phoclub PHO-014,
  // 2026-11-17, read as "waiting on the model" and then failed). Recover
  // delivers it; relaunching would redo the work.
  if (hasRecoverableReport && Number.isFinite(silentMs) && silentMs >= waitConfirmMs) {
    return {
      reason: 'finished_not_reported',
      title: 'An agent finished but never reported',
      detail: `The ${cli} agent produced a complete report and stopped without posting it, so the step will wait indefinitely. Its own output is still recoverable.`,
      action: 'Use Recover on that agent to deliver its report, or relaunch the step.',
    };
  }
  // The CLI has ended and the pane is back at a shell, with no report. Silence
  // here is not a model that stopped answering: nothing is waiting on anything
  // (deskrhythm DR-188, 2026-12-05: codex ended its turn in two seconds without
  // running a command, and was reported for 20 minutes as "waiting on the
  // model"). Same confirmation window as a finished agent.
  if (exited && Number.isFinite(idleMs) && idleMs >= waitConfirmMs) {
    return {
      reason: 'exited_not_reported',
      title: 'An agent ended without reporting',
      detail: `The ${cli} agent has exited and its terminal is back at a shell prompt, without posting its report. It is not waiting for the model or for you.`,
      action: 'Check its log and whether it committed anything, then relaunch the step. Relaunching starts a fresh agent; anything it already committed is kept.',
    };
  }
  if (!Number.isFinite(silentMs) || silentMs < modelStallMs) return null;
  const minutes = Math.round(silentMs / 60000);
  if (Number.isFinite(modelLastActivityMs)) {
    return {
      reason: 'model_stalled',
      title: 'An agent is waiting on the model',
      detail: `The ${cli} agent has had nothing back from the model for ${minutes} min (last activity ${clock(modelLastActivityMs)}). It runs non-interactively, so there is nothing to answer in its terminal.`,
      action: 'Wait a little longer if it was mid-way through a long task, otherwise relaunch the step. Relaunching starts a fresh agent; anything it already committed is kept.',
    };
  }
  return {
    reason: 'agent_silent',
    title: 'An agent has gone quiet',
    detail: `The ${cli} agent has printed nothing for ${minutes} min. It runs non-interactively, so it is not waiting for input; it is either on a long model turn or stuck.`,
    action: 'Check the agent log, then wait or relaunch the step.',
  };
}

function classifyStalledAgent({
  paneText, idleMs, hasFeedback, hasRecoverableReport = false, waitConfirmMs = 2 * 60 * 1000,
  cli = null, modelLastActivityMs = null, now = Date.now(), modelStallMs = MODEL_STALL_MS,
  ownerConversation = null, exited = false,
}) {
  if (hasFeedback) return null;               // it reported; nothing to see
  const text = String(paneText || '');

  // 1. Auth/quota — highest confidence, and independent of timing: the message
  //    is terminal, so there is no point waiting out a confirmation window.
  for (const { re, why, fix } of AUTH_PATTERNS) {
    if (re.test(text)) {
      return {
        reason: 'auth_blocked',
        title: 'An agent is blocked on credentials',
        detail: `The CLI reported that ${why}. The agent is still running but cannot proceed, and every other agent in this step is likely blocked the same way.`,
        action: fix,
      };
    }
  }

  // Non-interactive agents: no prompt, no dialog, so none of the readings below
  // apply. Judge them on silence alone.
  if (NON_INTERACTIVE_CLIS.has(cli)) {
    return classifyNonInteractive({ cli, idleMs, modelLastActivityMs, now, modelStallMs, hasRecoverableReport, waitConfirmMs, exited });
  }

  if (!text.trim()) return null;              // unreadable pane proves nothing

  // Idle between turns with background work pending is working, not waiting.
  // A dialog still wins: an agent can ask a question while a shell runs.
  if (hasBackgroundWork(text) && !WAITING_MARKERS.some((re) => re.test(text))) return null;

  // Below here the signal is "sitting at a prompt", which needs to persist —
  // a pause between tool calls is not a stall.
  if (!isAwaitingInput(text)) return null;
  if (!Number.isFinite(idleMs) || idleMs < waitConfirmMs) return null;

  // 2. At a DIALOG, asking a question. This is positive evidence — the CLI's
  //    own navigation footer — and it outranks the recoverable-report heuristic
  //    below, which is only an inference.
  //
  //    Order matters here, and getting it wrong is expensive. An agent drawing
  //    a numbered menu has NOT finished: it is holding its context open waiting
  //    for a person, usually with uncommitted work in its worktree. But a long
  //    run has almost always left something report-shaped in its transcript by
  //    then, so `hasRecoverableReport` is true and the next branch claimed the
  //    agent had "finished but never reported" — offering two actions that both
  //    destroy what it is waiting to be told. Recover posts a partial answer as
  //    the step's result; relaunch throws away the context and the uncommitted
  //    work. The actual fix is one keystroke in the pane (2026-08-23: a QA agent
  //    blocked on a pre-commit hook question, reported as finished, ~50 minutes
  //    of work one Recover click away from being silently discarded).
  if (WAITING_MARKERS.some((re) => re.test(text))) {
    const question = extractQuestion(text);
    return {
      reason: 'awaiting_decision',
      ...(question ? { question } : {}),
      title: 'An agent is waiting for your decision',
      detail: 'The agent asked a question and is holding at its own prompt. It has not finished — its context and any uncommitted work are intact, and it will wait indefinitely.',
      action: 'Open that agent\'s terminal and answer it. Do NOT recover or relaunch — recovering posts a partial report as the step result, and relaunching discards its context and any uncommitted work.',
    };
  }

  // 2b. In a conversation with the owner, at its plain prompt: the owner chose
  //     "Chat about this" on the agent's question and it asked back
  //     (transcript-recovery.js extractOwnerConversation). Same standing as a
  //     dialog, and ahead of the recoverable report for the same reason: what
  //     it said last is often report-shaped (phoclub PHO-134, 2026-12-03).
  if (ownerConversation) {
    return {
      reason: 'awaiting_decision',
      ...(ownerConversation.question ? { question: ownerConversation.question } : {}),
      title: 'An agent is waiting for your answer',
      detail: 'The agent asked you a question, you chose to talk it over, and it is waiting at its prompt for your reply. It has not finished — its context and any uncommitted work are intact, and it will wait indefinitely.',
      action: 'Open that agent\'s terminal and reply there. Do NOT recover or relaunch — recovering posts a partial report as the step result, and relaunching discards its context and any uncommitted work.',
    };
  }

  // 3. Finished but never reported. The strong clause is the recoverable
  //    report: the agent's own words already exist, it simply never sent them.
  if (hasRecoverableReport) {
    return {
      reason: 'finished_not_reported',
      title: 'An agent finished but never reported',
      detail: 'The agent produced a complete report and stopped without posting it, so the step will wait indefinitely. Its own output is still recoverable.',
      action: 'Use Recover on that agent to deliver its report, or relaunch the step.',
    };
  }

  // 4. Waiting, with nothing behind it and no dialog on screen. Weakest signal —
  //    say so rather than implying a diagnosis, and offer no automatic action.
  return {
    reason: 'agent_waiting',
    title: 'An agent is waiting and will not proceed',
    detail: 'The agent is alive but sitting at an input prompt with nothing to recover — it may be at a dialog, or have stopped without producing output.',
    action: 'Check the agent log, answer it in the live terminal, or relaunch the step.',
  };
}

/**
 * What an agent's terminal shows, asked in words, for the decision layer's
 * shadow mode (decide.js, decision-points.js). One question for three modules
 * that each read the pane with patterns: this one (waiting at a question,
 * blocked on a login, idle at a prompt), limit-block.js (a usage limit) and
 * agent-recovery.js (the program exited to a shell). A Choice rather than one
 * Noul per module, because the states exclude each other and probabilities from
 * separate questions are not guaranteed comparable.
 *
 * This is the case no pattern can settle, written up in the plan: an agent
 * WORKING versus one WAITING at a menu, from the screen alone.
 */
const PANE_SHADOW_QUESTIONS = {
  pane_state: {
    type: 'choice',
    instructions: 'What is the coding agent in this terminal doing, judging by what the screen ends with?',
    criteria: {
      working: 'Busy: a spinner, an elapsed-time or token counter, a command still running, or output still arriving.',
      waiting_for_answer: 'It asked a question or shows a menu, numbered options or a confirmation, and is holding until a person answers.',
      usage_limit: 'A notice or dialog says a session, usage or weekly limit was hit, and the agent waits for it to reset.',
      login_blocked: 'A login has expired or authentication failed, and the agent cannot continue until someone signs in.',
      idle_at_prompt: 'Its own input prompt is empty and nothing is running: it stopped without asking anything.',
      exited_to_shell: 'The agent program has ended and the terminal is back at a shell prompt.',
    },
  },
};

/**
 * Bump whenever PANE_SHADOW_QUESTIONS text changes.
 *   1  2026-10-25  pane_state
 */
const PANE_SHADOW_QUESTIONS_VERSION = 1;

/** The stalled verdicts that read the pane, as pane_state options. */
const STALLED_REASON_TO_PANE_STATE = {
  auth_blocked: 'login_blocked',
  awaiting_decision: 'waiting_for_answer',
  finished_not_reported: 'idle_at_prompt',
  agent_waiting: 'idle_at_prompt',
  exited_not_reported: 'exited_to_shell',
  // model_stalled / agent_silent judge a non-interactive agent on silence, not
  // on its screen, so they have no pane_state.
};

/**
 * The engine's own answer to pane_state, from the pattern verdicts it reached
 * at that moment, or null when none of them read the screen as anything (an
 * idle timeout with no reason found).
 */
function existingPaneState({ limit = false, exited = false, stalledReason = null } = {}) {
  if (limit) return 'usage_limit';
  if (exited) return 'exited_to_shell';
  return STALLED_REASON_TO_PANE_STATE[stalledReason] || null;
}

module.exports = {
  classifyStalledAgent, isAwaitingInput, extractQuestion, hasBackgroundWork, lastTurnEnded, idleTimeoutVerdict, paneTooShortToRead,
  MIN_READABLE_PANE_ROWS, AUTH_PATTERNS, WAITING_MARKERS, NON_INTERACTIVE_CLIS, MODEL_STALL_MS,
  PANE_SHADOW_QUESTIONS, PANE_SHADOW_QUESTIONS_VERSION, existingPaneState,
};
