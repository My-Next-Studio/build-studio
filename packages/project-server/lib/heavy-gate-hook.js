#!/usr/bin/env node
/**
 * PreToolUse hook (Bash) on Build Studio's agents — see heavy-gate.js for what
 * it does and why. Claude Code agents get it with `--settings`. Codex agents
 * get it from the owner's ~/.codex/hooks.json, which every Codex session reads,
 * so there it is installed with --build-studio-agents-only and acts only when
 * the agent's start script exported BUILD_STUDIO_HEAVY_GATE=1. Both CLIs send
 * the same input: { tool_name: 'Bash', tool_input: { command }, cwd }.
 *
 * It only ever delays a command, never refuses one: every path out of here,
 * including any error, is exit 0 with no output, which lets the tool call
 * proceed under the agent's normal permission mode.
 */

const { heavyJob, waitForRoomSync, AGENT_ENV_VAR, AGENTS_ONLY_FLAG } = require('./heavy-gate');

function main(raw) {
  if (process.argv.includes(AGENTS_ONLY_FLAG) && process.env[AGENT_ENV_VAR] !== '1') return;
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
