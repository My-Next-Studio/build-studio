#!/usr/bin/env node
/**
 * Claude Code PreToolUse hook (Bash) installed on Build Studio's agents with
 * `--settings` — see heavy-gate.js for what it does and why.
 *
 * It only ever delays a command, never refuses one: every path out of here,
 * including any error, is exit 0 with no output, which lets the tool call
 * proceed under the agent's normal permission mode.
 */

const { heavyJob, waitForRoomSync } = require('./heavy-gate');

function main(raw) {
  let input;
  try { input = JSON.parse(raw); } catch (_) { return; }
  if (!input || input.tool_name !== 'Bash') return;
  const job = heavyJob(input.tool_input && input.tool_input.command);
  if (!job) return;
  waitForRoomSync({ job, source: 'agent', cwd: input.cwd || process.cwd() });
}

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { raw += chunk; });
process.stdin.on('end', () => {
  try { main(raw); } catch (_) { /* never block the agent */ }
  process.exit(0);
});
