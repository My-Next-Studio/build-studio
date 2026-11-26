const fs = require('fs');
const path = require('path');

/**
 * Ensure the Claude Code settings file at <dir>/.claude/settings.local.json
 * pre-approves project-scoped MCP servers (enableAllProjectMcpServers).
 *
 * Without this, Claude Code shows an interactive "New MCP server found in
 * this project" trust prompt on first launch in a fresh checkout — which
 * stalls headless workflow agents in tmux until a human answers. Agents
 * already run with --dangerously-skip-permissions, so pre-trusting the
 * project's own .mcp.json is consistent with the session's trust model.
 *
 * Merges into an existing settings.local.json rather than overwriting; on a
 * parse error it leaves the file untouched (never clobber a user's config).
 */
function ensureMcpAutoApprove(dir) {
  try {
    const claudeDir = path.join(dir, '.claude');
    const file = path.join(claudeDir, 'settings.local.json');
    let settings = {};
    if (fs.existsSync(file)) {
      try {
        settings = JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch {
        return false; // unparseable user config — do not touch it
      }
      if (settings.enableAllProjectMcpServers === true) return true;
    }
    settings.enableAllProjectMcpServers = true;
    fs.mkdirSync(claudeDir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(settings, null, 2) + '\n');
    return true;
  } catch {
    return false; // best-effort: a failed write must never block agent launch
  }
}

// Environment variables with which Claude Code silently drops `--advisor`: no
// warning, no tool, and the agent never learns why. Both checked by hand
// (CLI 2.1.332, 2026-11-26). A value of "0" did not bring the advisor back
// either, so any non-empty value counts.
const ADVISOR_BLOCKING_ENV = ['DISABLE_TELEMETRY', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC'];

function settingsEnv(file) {
  try {
    const env = JSON.parse(fs.readFileSync(file, 'utf8')).env;
    return env && typeof env === 'object' ? env : {};
  } catch {
    return {};
  }
}

/**
 * The variable that will make Claude Code drop the advisor for an agent
 * started in `dir`, or null. Looks where an agent's environment comes from:
 * this process (the tmux shell inherits it), the user's settings, and the
 * project's shared and local settings. Returns `{ name, source }`.
 */
function advisorBlocker(dir, { env = process.env, home = require('os').homedir() } = {}) {
  const sources = [
    ['environment', env],
    ['~/.claude/settings.json', settingsEnv(path.join(home, '.claude', 'settings.json'))],
    ['.claude/settings.json', settingsEnv(path.join(dir, '.claude', 'settings.json'))],
    ['.claude/settings.local.json', settingsEnv(path.join(dir, '.claude', 'settings.local.json'))],
  ];
  for (const [source, vars] of sources) {
    for (const name of ADVISOR_BLOCKING_ENV) {
      if (vars[name] != null && String(vars[name]) !== '') return { name, source };
    }
  }
  return null;
}

module.exports = { ensureMcpAutoApprove, advisorBlocker, ADVISOR_BLOCKING_ENV };
