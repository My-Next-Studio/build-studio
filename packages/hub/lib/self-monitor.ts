// Build Studio watching its own repository in the Monitor tab.
//
// Managed projects get their Dependabot advisories and failing scheduled jobs
// from their project-server. Build Studio has no project-server of its own, so
// its advisories were visible only on GitHub — eighteen of them sat there
// unnoticed until a `git push` happened to print the count.
//
// Opt-in, in ~/.build-studio/config.json:
//
//   "self_monitor": {
//     "repo": "owner/build-studio",
//     "path": "/absolute/path/to/your/build-studio/checkout"
//   }
//
// Off unless configured, because the right answer differs per installation: a
// fork should watch its own repo, and a plain clone of someone else's repo has
// no rights to read that repo's Dependabot alerts at all — turning this on by
// default would put a permanent error row in front of every downstream user.
//
// `path` is required, not derived from where the app runs: the installed app
// bundle is not a checkout, and reachability analysis (which turns an advisory
// into "run one command" or "blocked upstream") reads the checkout's lockfile
// and runs `npm audit` in it.
//
// The monitor itself is the project-server's own module, run in the hub's
// process, so every label and every fix-readiness rule is the same as for a
// managed project. It refreshes on its own backoff (advisories every ~15 min);
// the Monitor tab's 30-second poll is a memory read.

import fs from 'fs'

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { loadHubConfig } = require(/* turbopackIgnore: true */ '@build-studio/shared/cli')
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { createMonitor } = require(/* turbopackIgnore: true */ '@build-studio/project-server/lib/monitor')

export const SELF_NAME = 'build-studio'

interface SelfMonitorConfig { repo: string; path: string }

interface MonitorResult {
  configured: boolean
  alerts: unknown[]
  error?: string | null
}

let current: { key: string; monitor: { prime(): void; getAlerts(): MonitorResult } } | null = null

function readConfig(): SelfMonitorConfig | null {
  let raw: unknown
  try { raw = loadHubConfig()?.self_monitor } catch { return null }
  if (!raw || typeof raw !== 'object') return null
  const { repo, path } = raw as Record<string, unknown>
  if (typeof repo !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return null
  if (typeof path !== 'string' || !path.startsWith('/')) return null
  return { repo, path }
}

/**
 * The self-monitor's current result, or null when it is not configured.
 *
 * A misconfigured path is reported as a warning rather than skipped, so a typo
 * does not look exactly like "no advisories".
 */
export function selfMonitorResult(): { configured: boolean; alerts: unknown[]; warning?: string } | null {
  const cfg = readConfig()
  if (!cfg) { current = null; return null }
  if (!fs.existsSync(cfg.path)) {
    current = null
    return { configured: true, alerts: [], warning: `self_monitor.path does not exist: ${cfg.path}` }
  }
  // Re-created when the config changes, so editing it needs no restart.
  const key = `${cfg.repo}|${cfg.path}`
  if (!current || current.key !== key) {
    const monitor = createMonitor({
      name: SELF_NAME,
      projectRoot: cfg.path,
      deployment: { repo: cfg.repo },
    })
    monitor.prime()
    current = { key, monitor }
  }
  const r = current.monitor.getAlerts()
  return {
    configured: !!r.configured,
    alerts: Array.isArray(r.alerts) ? r.alerts : [],
    ...(r.error ? { warning: String(r.error) } : {}),
  }
}

/**
 * The Monitor tab's "enable" button for Build Studio's own repo. Returns null
 * when the self-monitor is not configured, so the caller can fall through to
 * the project-server proxy.
 */
export async function enableSelfAlerts(): Promise<unknown | null> {
  if (!selfMonitorResult() || !current) return null
  const m = current.monitor as unknown as { enableAlerts(): Promise<unknown> }
  return m.enableAlerts()
}
