/**
 * A Codex agent that ends its turn without doing anything is started again,
 * once.
 *
 * `gpt-6.2-sol` sometimes answers a long execution prompt in about a second,
 * with no reasoning and no command ("I did not implement PHO-156 or run its
 * acceptance tests."), and `codex exec` exits. It is chance, not the prompt:
 * the same task relaunched by hand runs normally, and 9 of 10 execution runs
 * at effort high in a week worked. Left alone, the run waits for the owner
 * until morning, which is what blocked queueing stories overnight.
 *
 * Narrow on purpose: only an agent that exited without a report AND whose
 * rollout shows a completed turn with no tool call at all
 * (codex-telemetry.js endedWithoutWorking). Such an agent changed nothing, so
 * starting it fresh with its own start script is the same as the owner's
 * "relaunch task", only sooner. A second empty turn stops as before.
 */

const MAX_EMPTY_TURN_RETRIES = 1;

/**
 * @param {object} p
 * @param {object} p.agent
 * @param {string|null} p.stalledReason  agent-stalled.js verdict
 * @param {boolean} p.endedWithoutWorking codex-telemetry.js endedWithoutWorking
 * @returns {'retry'|'exhausted'|null}
 */
function decide({ agent, stalledReason, endedWithoutWorking, max = MAX_EMPTY_TURN_RETRIES }) {
  if (!agent || agent.cli !== 'codex' || agent.feedback) return null;
  if (stalledReason !== 'exited_not_reported' || !endedWithoutWorking) return null;
  if (!agent.window || !agent.agentCwd) return null;
  return (agent.emptyTurnRetries || 0) < max ? 'retry' : 'exhausted';
}

/** The same command the launch sent into the pane (workflow.js launchWorkflowAgents). */
function relaunchCommand(agent) {
  const cwd = String(agent.agentCwd).replace(/'/g, `'\\''`);
  return `clear; cd '${cwd}' && bash start-${agent.window}.sh`;
}

/**
 * When the agent's current Codex session began: its last automatic restart,
 * or its launch. A rollout born before this belongs to the session it
 * replaced.
 */
function sessionSince(agent) {
  return (agent && (agent.codexSessionSince || agent.startedAt)) || null;
}

const EXHAUSTED_NOTE = 'It ended its turn without running a single command, and did the same again after one automatic restart.';

module.exports = { decide, relaunchCommand, sessionSince, MAX_EMPTY_TURN_RETRIES, EXHAUSTED_NOTE };
