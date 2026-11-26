// What an agent runs on, as one line for the Workflow tab:
//   "Claude · Sonnet 5.5 1M · high · advisor Fable"
//   "Codex · gpt-6.2-sol · medium"
// Built from the fields the project-server records at launch (cli, model,
// cliModel, effort, advisor). Older runs lack some of them; those parts are
// left out rather than guessed.

export interface AgentLaunchFields {
  cli?: string
  model?: string
  cliModel?: string | null
  actualModel?: string
  effort?: string | null
  advisor?: string | null
  // Set when the group asked for an advisor but the project's settings make
  // Claude Code drop it (packages/project-server/lib/claude-settings.js).
  advisorBlocked?: { advisor: string; name: string; source: string } | null
}

const CLAUDE_FAMILIES = ['opus', 'sonnet', 'haiku', 'fable']

/**
 * A Claude model id or alias as people say it: 'claude-sonnet-5-5[1m]' is
 * "Sonnet 5.5 1M", 'opus' is "Opus". Anything else comes back as written.
 */
export function claudeModelName(id: string): string {
  const raw = String(id || '').trim()
  if (!raw) return ''
  const wide = /\[1m\]$/i.test(raw)
  const parts = raw.replace(/\[1m\]$/i, '').replace(/^claude-/, '').split('-')
  const family = parts[0].toLowerCase()
  if (!CLAUDE_FAMILIES.includes(family)) return raw
  const version = parts.slice(1).filter(p => /^\d+$/.test(p)).join('.')
  const name = family[0].toUpperCase() + family.slice(1)
  return [name, version, wide ? '1M' : ''].filter(Boolean).join(' ')
}

/** The CLI an agent ran on, also for runs recorded before `cli` was. */
export function agentCli(a: AgentLaunchFields): string {
  if (a.cli) return a.cli
  const m = String(a.model || '').toLowerCase()
  if (m.startsWith('codex')) return 'codex'
  if (m.startsWith('opencode')) return 'opencode'
  return 'claude'
}

/** The parts of the line, in order: CLI, model, effort, advisor. */
export function agentLaunchParts(a: AgentLaunchFields): string[] {
  const cli = agentCli(a)
  let cliName = 'Claude'
  let model = ''
  if (cli === 'codex') {
    cliName = 'Codex'
    model = a.cliModel || ''
  } else if (cli === 'opencode') {
    cliName = 'OpenCode'
    const configured = String(a.model || '').replace(/^opencode:?/, '')
    model = a.actualModel || configured
  } else {
    model = claudeModelName(a.model || '')
  }
  const parts = [cliName]
  if (model) parts.push(model)
  if (a.effort) parts.push(a.effort)
  if (a.advisor) parts.push(`advisor ${claudeModelName(a.advisor)}`)
  else if (a.advisorBlocked) parts.push(`advisor off: ${a.advisorBlocked.name} set`)
  return parts
}

export function agentLaunchLabel(a: AgentLaunchFields): string {
  return agentLaunchParts(a).join(' · ')
}

/**
 * Advisor calls to show for an agent: live while it runs (as of the server's
 * last once-a-minute check), from its final usage once it is done. Null when
 * it has no advisor and made no call.
 */
export function advisorCallsOf(a: AgentLaunchFields & {
  status?: string
  live?: { advisorCalls: number; at: string | null } | null
  tokenUsage?: { advisor?: { calls: number } | null } | null
}): { calls: number; live: boolean; at: string | null } | null {
  const done = a.tokenUsage?.advisor?.calls
  if (a.status === 'running' && a.live) {
    return a.advisor || a.live.advisorCalls > 0 ? { calls: a.live.advisorCalls, live: true, at: a.live.at } : null
  }
  if (done != null && done > 0) return { calls: done, live: false, at: null }
  return a.advisor ? { calls: 0, live: a.status === 'running', at: null } : null
}
