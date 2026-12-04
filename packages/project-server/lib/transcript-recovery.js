'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const codexTelemetry = require('./codex-telemetry');

/**
 * Recover the output of an agent that finished but never reported.
 *
 * Observed twice on 2026-07-30/31, on different steps and different projects:
 * an agent completes its work — writes the files, makes the commit, prints the
 * full report — and then simply ends its turn without running the feedback
 * curl. The workflow has no idea it finished, so the watchdog eventually marks
 * it stalled, and the standard advice ("cancel and relaunch") throws away
 * twenty minutes of work to re-derive an answer that already exists.
 *
 * It already exists on disk. The Claude CLI writes every turn to a JSONL
 * transcript, and Build Studio already records the agent's `cliSessionId` when
 * it launches. So the final report can be read back verbatim — full fidelity,
 * not a reflowed terminal scrape — and delivered as the feedback the agent
 * failed to send.
 *
 * This is strictly better than nudging the pane. Under memory pressure the
 * process stops accepting input entirely (both observed cases), so a nudge
 * cannot land — but the transcript is unaffected.
 *
 * Codex agents do the same thing (phoclub PHO-014 review, 2026-11-17: the UX
 * reviewer printed a complete approval and exited without the curl). Their
 * transcript is the Codex rollout, which records the closing message as
 * `task_complete.last_agent_message`. Reading only Claude transcripts left
 * Recover empty for them, and the agent was reported failed instead.
 */

/** Where the Claude CLI keeps per-project transcripts. */
function projectsRoot(home = os.homedir()) {
  return path.join(home, '.claude', 'projects');
}

/**
 * Directory-name spellings the CLI may have used for a working directory.
 *
 * The encoding has changed across CLI versions — this machine carries both
 * `-Volumes-Extern-projects-sickla_tunneln` (underscore kept) and
 * `-Volumes-Extern-projects-sickla-tunneln` (underscore replaced) for the same
 * project. Dots always become dashes, so a worktree at `tmp/.worktrees/x`
 * encodes as `tmp--worktrees-x`. Case is preserved.
 *
 * These are a fast path only; `findTranscript` falls back to a scan, which is
 * what makes the lookup version-proof.
 */
function slugCandidates(cwd) {
  const s = String(cwd || '');
  if (!s) return [];
  return [
    s.replace(/[^a-zA-Z0-9_-]/g, '-'), // keeps underscores (older CLI)
    s.replace(/[^a-zA-Z0-9-]/g, '-'),  // replaces them (newer CLI)
  ].filter((v, i, a) => a.indexOf(v) === i);
}

/**
 * Locate an agent's transcript.
 *
 * Tries the derived directory names first, then scans every project directory
 * for the session id. A session id is a UUID, so a hit is unambiguous and the
 * scan does not care how the CLI spelled the path.
 *
 * @returns {string|null} absolute path, or null when there is no transcript
 */
function findTranscript(cliSessionId, agentCwd, { home = os.homedir() } = {}) {
  if (!cliSessionId) return null;
  const root = projectsRoot(home);
  const file = `${cliSessionId}.jsonl`;

  for (const slug of slugCandidates(agentCwd)) {
    const p = path.join(root, slug, file);
    try { if (fs.statSync(p).isFile()) return p; } catch (_) { /* keep looking */ }
  }

  let dirs = [];
  try { dirs = fs.readdirSync(root); } catch (_) { return null; }
  for (const d of dirs) {
    const p = path.join(root, d, file);
    try { if (fs.statSync(p).isFile()) return p; } catch (_) { /* keep looking */ }
  }
  return null;
}

/**
 * The agent's last piece of prose — its report.
 *
 * Walks the whole transcript rather than reading the final line: the last
 * entries are typically `system` records written after the assistant's closing
 * message, and tool-use blocks carry no text. Blank text blocks are skipped so
 * an empty trailing turn does not mask the real answer.
 *
 * @param {string} jsonlText  raw transcript contents
 * @returns {string|null}
 */
function extractFinalAssistantText(jsonlText) {
  let final = null;
  for (const line of String(jsonlText || '').split('\n')) {
    const t = line.trim();
    if (!t) continue;
    let row;
    try { row = JSON.parse(t); } catch (_) { continue; } // a partial trailing write
    if (!row || row.type !== 'assistant') continue;
    const content = row.message && row.message.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (block && block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
        final = block.text;
      }
    }
  }
  return final;
}

/**
 * Is the agent in a conversation with the owner?
 *
 * True when the last tool result in the transcript answers the agent's own
 * question to the person (AskUserQuestion), and the agent has used no tool
 * since: it has only talked back. That is the shape of "Chat about this": the
 * owner declined to pick an option, the agent asked what to clarify, and its
 * turn ended. The pane then looks exactly like an agent that finished and
 * forgot to report, and the overseer typed the report reminder into the
 * conversation six seconds later; the agent obeyed and the run moved on
 * without the owner's answer (phoclub PHO-134, 2026-12-03).
 *
 * An answered question the agent then works on is followed by tool calls, so
 * it does not count.
 *
 * @param {string} jsonlText raw transcript contents
 * @returns {null|{question: string}} what the agent said last, shortened
 */
function extractOwnerConversation(jsonlText) {
  const askIds = new Set();
  let open = false;
  let said = '';
  for (const line of String(jsonlText || '').split('\n')) {
    const t = line.trim();
    if (!t) continue;
    let row;
    try { row = JSON.parse(t); } catch (_) { continue; }
    const content = row && row.message && row.message.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (!block) continue;
      if (row.type === 'assistant' && block.type === 'tool_use') {
        if (block.name === 'AskUserQuestion') askIds.add(block.id);
        open = false;
        said = '';
      } else if (row.type === 'user' && block.type === 'tool_result') {
        open = askIds.has(block.tool_use_id);
        said = '';
      } else if (row.type === 'assistant' && block.type === 'text' && open && block.text.trim()) {
        said = block.text;
      }
    }
  }
  if (!open) return null;
  return { question: shortQuestion(said) };
}

/** The line of `text` that asks, else its opening, kept short for a banner. */
function shortQuestion(text) {
  const lines = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);
  const asking = lines.find((l) => l.includes('?')) || lines[0] || '';
  return asking.length > 400 ? `${asking.slice(0, 399)}…` : asking;
}

/**
 * Whether a Claude agent is talking with the owner (extractOwnerConversation).
 * Codex agents run without a person at their prompt, so never.
 */
function readOwnerConversation(agent, opts = {}) {
  if (!agent || agent.cli === 'codex' || !agent.cliSessionId) return null;
  const file = findTranscript(agent.cliSessionId, agent.agentCwd, opts);
  if (!file) return null;
  try { return extractOwnerConversation(fs.readFileSync(file, 'utf8')); } catch (_) { return null; }
}

/**
 * The closing message of a Codex session, from its rollout.
 *
 * `task_complete` carries the turn's final message as `last_agent_message`;
 * the latest non-blank one wins, since a resumed session completes more than
 * one turn. A rollout cut off before `task_complete` falls back to the last
 * assistant `message` item, which Codex writes as each reply streams in.
 *
 * @param {string} jsonlText  raw rollout contents
 * @returns {string|null}
 */
function extractCodexFinalMessage(jsonlText) {
  let completed = null;
  let lastMessage = null;
  for (const line of String(jsonlText || '').split('\n')) {
    const t = line.trim();
    if (!t) continue;
    let row;
    try { row = JSON.parse(t); } catch (_) { continue; } // a partial trailing write
    const p = row && row.payload;
    if (!p) continue;
    if (row.type === 'event_msg' && p.type === 'task_complete'
        && typeof p.last_agent_message === 'string' && p.last_agent_message.trim()) {
      completed = p.last_agent_message;
    } else if (row.type === 'response_item' && p.type === 'message' && p.role === 'assistant' && Array.isArray(p.content)) {
      const text = p.content
        .filter((c) => c && c.type === 'output_text' && typeof c.text === 'string')
        .map((c) => c.text)
        .join('');
      if (text.trim()) lastMessage = text;
    }
  }
  return completed || lastMessage;
}

/**
 * Does this look like a step's report, rather than a passing remark?
 *
 * The final assistant text is whatever the agent said last, and an agent that
 * is still working says things too: "Still running; waiting for the
 * notification." was offered for Recover as a 44-character "complete report"
 * (fazon FAZ-376, 2026-10-05). Delivered, it would have closed the task on a
 * status line.
 *
 * A report carries the structured markers every step's feedback format asks
 * for, or is substantial prose: some agents write free-form summaries instead
 * of the mandated markers, and those are still worth recovering.
 */
const REPORT_MARKERS = [
  /\*\*(All issues addressed|Approved|Blocking|Committed|Tests passed|Gate could not run):\*\*/i,
  /^#{2,3}\s+(Changes|Findings|Summary|Review)\b/im,
  /```json[\s\S]*"tasks"\s*:/,
];
const MIN_PROSE_REPORT_CHARS = 800;

function looksLikeReport(text) {
  const t = String(text || '');
  return REPORT_MARKERS.some((re) => re.test(t)) || t.trim().length >= MIN_PROSE_REPORT_CHARS;
}

/**
 * Read back what an agent produced, if anything report-shaped.
 *
 * @returns {null|{text:string, chars:number, transcript:string}}
 */
function recoverAgentOutput(agent, opts = {}) {
  const found = readFinalAssistantText(agent, opts);
  if (!found || !looksLikeReport(found.text)) return null;
  return { text: found.text, chars: found.text.length, transcript: found.transcript };
}

/**
 * What an agent said last, report-shaped or not.
 *
 * @returns {null|{text:string, transcript:string}}
 */
function readFinalAssistantText(agent, opts = {}) {
  if (agent && agent.cli === 'codex') return readCodexFinalMessage(agent, opts);
  if (!agent || !agent.cliSessionId) return null;
  const file = findTranscript(agent.cliSessionId, agent.agentCwd, opts);
  if (!file) return null;
  let text = null;
  try { text = extractFinalAssistantText(fs.readFileSync(file, 'utf8')); } catch (_) { return null; }
  return text ? { text, transcript: file } : null;
}

/**
 * A Codex agent's rollout: the path the watchdog already recorded, else a
 * lookup by session id.
 */
function readCodexFinalMessage(agent, { home = os.homedir() } = {}) {
  const file = agent.codexRolloutPath || codexTelemetry.findRolloutFile(agent.cliSessionId, home);
  if (!file) return null;
  let text = null;
  try { text = extractCodexFinalMessage(fs.readFileSync(file, 'utf8')); } catch (_) { return null; }
  return text ? { text, transcript: file } : null;
}

/**
 * looksLikeReport's question, asked in words, for the decision layer's shadow
 * mode (decide.js, decision-points.js). The incident it must get right is the
 * one above: "Still running; waiting for the notification." is not a report,
 * however it is formatted. The plan's second founding case is the same one: a
 * progress note offered for delivery as a final report.
 */
const REPORT_SHADOW_QUESTIONS = {
  final_report: {
    type: 'noul',
    instructions: 'This message is the agent\'s final report on the task it was given.',
    criteria: {
      true: 'It reports the finished outcome: what was done, found or decided, as the close of the task. A report that lists remaining risks or follow-ups still counts.',
      false: 'Work is still under way: it says something is running, that it is waiting for a result or a notification, or that a report will follow. Or it is a passing remark, a question to a person, or a plan for work not yet done.',
    },
  },
};

/**
 * Bump whenever REPORT_SHADOW_QUESTIONS text changes.
 *   1  2026-10-25  final_report
 */
const REPORT_SHADOW_QUESTIONS_VERSION = 1;

module.exports = {
  projectsRoot, slugCandidates, findTranscript, extractFinalAssistantText, extractCodexFinalMessage,
  recoverAgentOutput, readFinalAssistantText, looksLikeReport,
  extractOwnerConversation, readOwnerConversation,
  REPORT_SHADOW_QUESTIONS, REPORT_SHADOW_QUESTIONS_VERSION,
};
