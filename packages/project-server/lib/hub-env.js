/**
 * Environment the hub leaves behind, which nothing this server starts may see.
 *
 * The packaged hub is a Next.js standalone server. It spawns every
 * project-server with its own environment, and the project-server is what
 * starts the tmux server, so the hub's variables reach every agent shell, dev
 * server and test run in every managed project:
 *
 * - `__NEXT_PRIVATE_STANDALONE_CONFIG` holds the HUB's whole next.config, and
 *   Next reads it in place of the project's own (next/dist/server/config.js).
 *   A managed Next.js app started from tmux then builds with Build Studio's
 *   config, Turbopack root included, and dies on "distDirRoot must stay inside
 *   the project root" (sickla_tunneln ST-013, 2026-11-20: QA found no server
 *   on its port and ran 0 tests).
 * - `TURBOPACK`, `NEXT_DEPLOYMENT_ID` and the other `__NEXT_PRIVATE_*` values
 *   describe the hub's build, not the project's.
 * - `NODE_ENV=production` flips project backends into production mode and makes
 *   npm omit devDependencies. Dev servers were already forced back to
 *   development one by one (workflow.js startDevServers); this covers the rest.
 *
 * The project-server is not a Next.js app and reads none of these itself.
 */

const HUB_ONLY_VARS = ['TURBOPACK', 'NEXT_DEPLOYMENT_ID', 'NODE_ENV'];
const HUB_ONLY_PREFIX = '__NEXT_PRIVATE_';

/** Names in `env` that came from the hub and must not reach a child. */
function hubOnlyVarNames(env) {
  return Object.keys(env).filter((name) => HUB_ONLY_VARS.includes(name) || name.startsWith(HUB_ONLY_PREFIX));
}

/** Remove the hub's variables from `env` in place. Returns the names removed. */
function stripHubEnv(env) {
  const names = hubOnlyVarNames(env);
  for (const name of names) delete env[name];
  return names;
}

/**
 * Remove the hub's variables from a tmux server that is already running.
 *
 * tmux copies its environment once, when the server starts, and the server
 * outlives any project-server: one started by a project-server from before
 * this fix (or by another tool) still hands the hub's values to every new
 * window. `set-environment -g -u` fixes that for windows opened from now on.
 * With no tmux server running there is nothing to clean, and the next one
 * starts from this process's already-stripped environment.
 *
 * @param {(args: string[]) => string} runTmux runs tmux and returns stdout; throws when tmux fails
 * @returns {string[]} the names removed
 */
function stripHubEnvFromTmux(runTmux) {
  let listing;
  try {
    listing = runTmux(['show-environment', '-g']);
  } catch (_) {
    return []; // no server running
  }
  const present = {};
  for (const line of String(listing).split('\n')) {
    const eq = line.indexOf('=');
    if (eq > 0) present[line.slice(0, eq)] = true;
  }
  const names = hubOnlyVarNames(present);
  const removed = [];
  for (const name of names) {
    try {
      runTmux(['set-environment', '-g', '-u', name]);
      removed.push(name);
    } catch (_) { /* server went away meanwhile: nothing left to clean */ }
  }
  return removed;
}

module.exports = { HUB_ONLY_VARS, HUB_ONLY_PREFIX, hubOnlyVarNames, stripHubEnv, stripHubEnvFromTmux };
