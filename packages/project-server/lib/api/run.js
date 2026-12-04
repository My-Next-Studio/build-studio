const express = require('express');
const fs = require('fs');
const path = require('path');
// Shared model-name → CLI model-id map. Was a private inline copy pinned to
// Opus/Sonnet 4.6, two generations behind the workflow launch path.
const { MODEL_IDS } = require('@build-studio/shared/cli');
const { createMergeLock } = require('../git-merge');
const agentBrowsers = require('../agent-browsers');

// The run's title: the first heading of docs/execution-plan.md, when one exists.
function executionPlanTitle(docsPath) {
  try {
    const line = fs.readFileSync(path.join(docsPath, 'execution-plan.md'), 'utf8').split('\n').find((l) => l.startsWith('#')) || '';
    return line.replace(/^#+\s*/, '');
  } catch (_) { return ''; }
}

function createRunRouter(config, state, gitOps, tmuxOps, broadcast) {
  const router = express.Router();
  const { projectRoot, worktreesPath, logsPath } = config;
  const runMergeLock = createMergeLock();

  router.get('/run', (req, res) => res.json({ run: state.loadRun() }));

  router.get('/run/commits', (req, res) => {
    const run = state.loadRun();
    if (!run) return res.json({ commits: {} });
    const commits = {};
    for (const worker of run.workers || []) {
      const count = gitOps.commitsAhead(worker.branch);
      const last = count > 0 ? gitOps.lastCommit(worker.branch) : '';
      commits[worker.branch] = { count, last };
    }
    res.json({ commits });
  });

  // Async: the merge runs the project's pre-merge-commit hook, if any, which
  // can take minutes (see git-merge.js). The lock keeps a second click from
  // racing it and aborting it from its own failure path.
  router.post('/run/merge/:branch', async (req, res) => {
    const { branch } = req.params;
    const run = state.loadRun();
    if (!run) return res.status(404).json({ error: 'no active run' });
    const worker = run.workers.find(w => w.branch === branch);
    if (!worker) return res.status(404).json({ error: `worker ${branch} not found` });

    const count = gitOps.commitsAhead(branch);
    if (count === 0) return res.json({ status: 'empty', message: 'No commits to merge' });
    if (!runMergeLock.acquire(projectRoot)) {
      return res.status(409).json({ error: 'A merge is already in progress for this run; wait for it to finish.' });
    }
    try {
      const msg = `Merge ${branch}: ${worker.role}`;
      await gitOps.mergeBranch(branch, projectRoot, msg);
      // Re-read: other requests may have saved the run while the merge ran.
      const fresh = state.loadRun() || run;
      const freshWorker = (fresh.workers || []).find(w => w.branch === branch) || worker;
      freshWorker.merged = true;
      state.saveRun(fresh);

      // Cleanup worktree
      gitOps.removeWorktree(branch);
      broadcast('worktrees-updated', {});
      res.json({ status: 'merged', message: msg });
    } catch (e) {
      gitOps.abortMerge(projectRoot);
      res.status(500).json({ status: 'conflict', error: e.message });
    } finally {
      runMergeLock.release(projectRoot);
    }
  });

  router.post('/run/cancel', (req, res) => {
    const run = state.loadRun();
    if (!run) return res.status(404).json({ error: 'no active run' });

    // Kill tmux session
    if (run.sessionName) tmuxOps.killSession(run.sessionName);
    // And the Playwright browsers its agents left open (agent-browsers.js).
    if (run.sessionName) {
      const markers = new Set((run.workers || []).filter((w) => w.window).map((w) => agentBrowsers.tmuxAgentMarker({ projectRoot, sessionName: run.sessionName, window: w.window })));
      if (markers.size) agentBrowsers.closeAgentBrowsersLater({ projectRoot, reason: 'run cancelled', match: (m) => markers.has(m.value) });
    }

    // Remove worktrees
    for (const worker of run.workers || []) {
      if (worker.branch && !worker.merged) {
        gitOps.removeWorktree(worker.branch);
      }
    }

    state.deleteRun();
    broadcast('worktrees-updated', {});
    res.json({ ok: true });
  });

  router.post('/run/open', (req, res) => {
    const run = state.loadRun();
    if (!run) return res.status(404).json({ error: 'no active run' });
    tmuxOps.openTerminal(run.sessionName);
    res.json({ ok: true });
  });

  router.get('/worktrees', (req, res) => res.json({ worktrees: gitOps.listWorktrees() }));

  router.post('/launch', (req, res) => {
    const activeWorkflow = state.loadWorkflow();
    if (activeWorkflow && activeWorkflow.currentStep !== 'completed') {
      return res.status(409).json({ error: 'A workflow is active — cancel it before using the Execution tab' });
    }

    const { tasks, allowAll = true } = req.body;
    if (!tasks || !Array.isArray(tasks))
      return res.status(400).json({ error: 'tasks array required' });

    fs.mkdirSync(worktreesPath, { recursive: true });
    fs.mkdirSync(logsPath, { recursive: true });

    const sessionName = tmuxOps.generateSessionName();
    const workers = [];
    let sessionCreated = false;
    const unsetKey = config.agent_defaults.unset_api_key;

    for (const task of tasks) {
      const branch = String(task.branch || '').replace(/[^a-zA-Z0-9\-_]/g, '-').slice(0, 60);
      if (!branch) { workers.push({ branch: '?', role: task.role, error: 'invalid branch name', status: 'error' }); continue; }

      let wtPath;
      try {
        wtPath = gitOps.createWorktree(branch);
      } catch (e) {
        workers.push({ branch, role: task.role, error: `Worktree: ${e.message}`, status: 'error' });
        continue;
      }

      const skill = task.skill || task.role.toLowerCase().replace(/[\s/]/g, '_');

      // Write TASK.md
      fs.writeFileSync(path.join(wtPath, 'TASK.md'),
        [`# Task: ${task.role}`, '', task.instruction, '', '---', `Skill: /${skill}`].join('\n'));

      // Write startup script
      const { resolvePermissionMode, claudePermissionFlag } = require('../permission-mode');
      const dangerFlag = allowAll ? claudePermissionFlag(resolvePermissionMode(config.agent_defaults)) : '';
      const taskModel = task.model || config.agent_defaults.model || 'opus';
      const modelFlag = ` --model ${MODEL_IDS[taskModel] || taskModel}`;
      const initialPrompt = `Read TASK.md and execute the task using /${skill}. When you are done, commit your output files with git (git add docs/ src/ && git commit -m "feat: <short description>"). Do NOT add or commit TASK.md or start.sh. Do not skip the commit.`;
      // Brew shellenv is Apple-Silicon-pathed; add a command -v fallback probe
      // (Intel /usr/local, npm-global, ~/.local) like workflow.js/oneshot.js.
      // Marks the agent so the browsers it opens are closed with it (agent-browsers.js).
      const windowName = branch.replace(/^agent-/, '').replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 15);
      const browserEnvLine = agentBrowsers.envLine(agentBrowsers.tmuxAgentMarker({ projectRoot, sessionName, window: windowName }));
      const startScript = `#!/bin/bash\neval "$(/opt/homebrew/bin/brew shellenv)" 2>/dev/null\n${browserEnvLine}if ! command -v claude >/dev/null 2>&1; then\n  for p in /opt/homebrew/bin /usr/local/bin "$HOME/.npm-global/bin" "$HOME/.local/bin"; do\n    if [ -x "$p/claude" ]; then PATH="$p:$PATH"; break; fi\n  done\nfi\nclaude${dangerFlag}${modelFlag} "${initialPrompt.replace(/"/g, '\\"')}"\n`;
      fs.writeFileSync(path.join(wtPath, 'start.sh'), startScript, { mode: 0o755 });

      const logFile = path.join(logsPath, `${branch}.log`);
      const keyUnset = unsetKey ? 'unset ANTHROPIC_API_KEY && ' : '';

      try {
        // ensureWindow also covers the session vanishing mid-launch (a reaped
        // last window takes the tmux server with it).
        const target = tmuxOps.ensureWindow(sessionName, windowName, projectRoot);
        sessionCreated = true;
        tmuxOps.sendKeys(target, `cd '${wtPath}' && ${keyUnset}bash start.sh`, projectRoot);
        tmuxOps.pipePaneToLog(target, logFile, projectRoot);
      } catch (e) {
        workers.push({ branch, role: task.role, error: `tmux: ${e.message}`, status: 'error' });
        continue;
      }

      workers.push({ branch, role: task.role, skill, window: windowName, logFile, status: 'running', startedAt: new Date().toISOString() });
    }

    const run = {
      id: new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19),
      sessionName,
      title: executionPlanTitle(config.docsPath) || 'Agent Run',
      state: 'executing',
      allowAll,
      startedAt: new Date().toISOString(),
      workers,
    };
    state.saveRun(run);

    if (sessionCreated) tmuxOps.openTerminal(sessionName);

    broadcast('worktrees-updated', {});
    res.json({ results: workers, sessionName, runId: run.id });
  });

  return router;
}

module.exports = { createRunRouter };
