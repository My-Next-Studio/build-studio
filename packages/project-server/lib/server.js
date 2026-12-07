try { require('dotenv').config(); } catch {}
const express = require('express');
const http = require('http');
const { WebSocketServer } = require('ws');
const pty = require('node-pty');
const path = require('path');
const fs = require('fs');

const { loadConfig, watchConfig } = require('./config');
const { createStateManager } = require('./state');
const { createGitOps } = require('./git');
const { createTmuxOps, releaseOrphanViews } = require('./tmux');
const { createFilesRouter } = require('./api/files');
const { createStatusRouter } = require('./api/status');
const { createTerminalRouter } = require('./api/terminal');
const { createDraftingRouter } = require('./api/drafting');
const { createWorkflowRouter } = require('./api/workflow');
const { createWorkQueueRouter } = require('./api/work-queue');
const { createRunRouter } = require('./api/run');
const { createDeploymentRouter } = require('./api/deployment');
const { createMonitorRouter } = require('./api/monitor');
const { createMonitor } = require('./monitor');
const { createCiRuntime } = require('./ci-runtime');
const { createCiMaintenance } = require('./ci-maintenance');
const { createCiRuntimeRouter } = require('./api/ci-runtime');
const { createPublisher, createPublishingRouter } = require('./api/publishing');
const { createRunbooksRouter } = require('./api/runbooks');
const { createOpsUITestsRouter } = require('./api/ops-uitests');
const { createDemoSetupRouter } = require('./api/demo-setup');
const { createBacklogRouter } = require('./api/backlog');
const { createReconcileRouter } = require('./api/reconcile');
const { createHealthHandler } = require('./api/health');
const { createLocalCiRouter } = require('./api/local-ci');
const { createNightly } = require('./api/nightly');
const { createSuiteWatch } = require('./api/suite-watch');
const { createSupportRouter } = require('./api/support');
const { createCliConfigRouter } = require('./api/cli-config');
const { createOverseer } = require('./overseer');
const { parseAllowedOrigins, isAllowedOrigin, corsMiddleware } = require('./allowed-origins');

function startServer(projectRoot, opts = {}) {
  const config = loadConfig(projectRoot);
  if (opts.portOverride) config.port = opts.portOverride;

  // PRD-001 backlog #8: watch config.yaml for edits and hot-reload without
  // restarting the project-server. Frozen keys (port, paths) stay; everything
  // else (step_strategies, step_models, step_efforts, roles, workflow) updates
  // in-place so existing closures (workflow router, overseer) pick it up.
  watchConfig(config);

  const app = express();
  // Default (small-limit) JSON parsing for every route EXCEPT the Support
  // report-create endpoint, which accepts base64 attachments and mounts its own
  // express.json({ limit: '40mb' }) route middleware.
  //
  // WHY this skip exists (do NOT "simplify" it away): body-parser runs in
  // registration order and marks the body consumed on the first parser to touch
  // it, so a global express.json() mounted here would ALWAYS run before any
  // route-level parser and reject the request at its own limit first — the
  // route-level 40mb cap could never take effect. base64 inflates payloads ~33%,
  // so the default 100kb cap actually bites at ~75KB of raw attachment. Skipping
  // exactly POST /api/support/reports lets its route-level parser govern that one
  // endpoint while the app-wide limit (and its narrow DoS surface) stays 100kb
  // everywhere else. Mounting the router before this line isn't an option — CORS
  // is registered after it, so that would drop CORS/preflight for support routes.
  const defaultJsonParser = express.json();
  app.use((req, res, next) => {
    if (req.method === 'POST' && req.path === '/api/support/reports') return next();
    return defaultJsonParser(req, res, next);
  });

  // CORS — echo back an allow-listed origin, never '*'. See lib/allowed-origins.js
  // for why the 127.0.0.1 bind does not already cover this.
  const allowedOrigins = parseAllowedOrigins(process.env.BUILD_STUDIO_ALLOWED_ORIGINS);
  app.use(corsMiddleware(allowedOrigins));

  app.use(express.static(path.join(__dirname, '..', 'public')));

  // Health check
  const startedAt = new Date().toISOString();
  // Bundle version stamp written by packages/desktop/inject-resources.js into
  // lib/.bundle-version. Read once at startup; reported via /api/health so the
  // hub's process-manager can detect when the on-disk bundle has been updated
  // and auto-restart this server on the next Start click.
  // Falls back to null in dev (running from source without an inject step).
  let bundleVersion = null;
  try {
    bundleVersion = fs.readFileSync(path.join(__dirname, '.bundle-version'), 'utf8').trim() || null;
  } catch {}

  app.get('/api/health', createHealthHandler(config, { startedAt, bundleVersion }));

  // SSE
  const sseClients = new Set();
  app.get('/api/sse', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();
    const send = (data) => res.write(`data: ${JSON.stringify(data)}\n\n`);
    sseClients.add(send);
    req.on('close', () => sseClients.delete(send));
  });

  function broadcast(event, data) {
    for (const send of sseClients) send({ event, ...data });
  }

  // Shared services
  const state = createStateManager(config, broadcast);
  const gitOps = createGitOps(config);
  const tmuxOps = createTmuxOps(config);
  const overseer = createOverseer(config, state, broadcast);

  // Start overseer when a workflow is live on server startup
  const existingWf = state.loadWorkflow();
  if (existingWf && existingWf.currentStep && existingWf.currentStep !== 'completed') {
    overseer.startOverseer();
  }

  // Watch workflow saves to start/stop overseer on workflow lifecycle changes
  const _baseSaveWorkflow = state.saveWorkflow.bind(state);
  state.saveWorkflow = function (wf) {
    _baseSaveWorkflow(wf);
    const terminal = ['completed', 'cancelled', 'failed'];
    if (terminal.includes(wf.currentStep)) {
      overseer.stopOverseer();
    } else if (wf.currentStep && !overseer.isRunning()) {
      overseer.startOverseer();
    }
  };

  // Overseer API endpoint — dismiss a pending escalation
  app.post('/api/overseer/dismiss', (req, res) => {
    overseer.dismissEscalation();
    res.json({ ok: true });
  });

  // Overseer API endpoint — nudge a stuck agent by sending "continue" to
  // its tmux pane. Triggered from the UI when the user believes a usage
  // limit has lifted.
  app.post('/api/overseer/nudge-agent', (req, res) => {
    const { window: windowName } = req.body || {};
    const result = overseer.nudgeAgent(windowName);
    if (!result.ok) return res.status(400).json({ error: result.error });
    res.json({ ok: true });
  });

  // G2 — Force-complete a stuck task. Takes the agent's pane scrollback as
  // synthetic feedback, marks the task done. For wallclock overruns where
  // the work is likely committed but the agent is iterating uselessly.
  app.post('/api/overseer/force-complete-task', (req, res) => {
    const { window: windowName } = req.body || {};
    const result = overseer.forceCompleteTaskAgent(windowName);
    if (!result.ok) return res.status(400).json({ error: result.error });
    res.json({ ok: true });
  });

  // G2 — Kill-and-skip a stuck task. Terminates the agent and marks the
  // task done with no work attribution. For ill-conceived tasks that the
  // planner anti-pattern check should have rejected.
  app.post('/api/overseer/kill-skip-task', (req, res) => {
    const { window: windowName } = req.body || {};
    const result = overseer.killAndSkipTaskAgent(windowName);
    if (!result.ok) return res.status(400).json({ error: result.error });
    res.json({ ok: true });
  });

  // API routers
  const { router: filesRouter } = createFilesRouter(config, broadcast);
  const statusRouter = createStatusRouter(config, gitOps, state);
  const terminalRouter = createTerminalRouter(config, state, tmuxOps);
  const draftingRouter = createDraftingRouter(config, state, tmuxOps);
  const workflowRouter = createWorkflowRouter(config, state, gitOps, tmuxOps, broadcast);
  const workQueueRouter = createWorkQueueRouter(config, { state, workflowRouter, draftingRouter, broadcast });
  const runRouter = createRunRouter(config, state, gitOps, tmuxOps, broadcast);
  // One monitor per project-server, shared by the CI/CD tab and the Monitor
  // tab so a single cached `gh run list` answers both.
  // Content publishing — off unless the project enables it. Built before the
  // monitor so its failures can surface there as alerts.
  const publisher = createPublisher(config);
  // CI runtime per workflow, and its drift notice (docs/plans/test-suite-drift.md).
  const ciRuntime = createCiRuntime(config);
  const ciMaintenance = createCiMaintenance(config, ciRuntime);
  // The project's scheduled test run (Operations → Nightly); its failures are alerts too.
  const nightly = createNightly(config, { state });
  // Test-suite health measured on this machine (Operations → Tests).
  const suiteWatch = createSuiteWatch(config);
  const monitor = createMonitor(config, {
    extraAlerts: () => [...publisher.alerts(), ...ciRuntime.alerts(), ...nightly.alerts(), ...suiteWatch.alerts()],
  });
  const deploymentRouter = createDeploymentRouter(config, gitOps, { monitor });
  const localCiRouter = createLocalCiRouter(config);
  const monitorRouter = createMonitorRouter(config, monitor);
  const ciRuntimeRouter = createCiRuntimeRouter(config, ciRuntime, ciMaintenance);
  const publishingRouter = createPublishingRouter(config, publisher);
  const runbooksRouter = createRunbooksRouter(config);
  const opsUITestsRouter = createOpsUITestsRouter(config);
  const demoSetupRouter = createDemoSetupRouter(config);
  const backlogRouter = createBacklogRouter(config);
  const supportRouter = createSupportRouter(config);
  const cliConfigRouter = createCliConfigRouter(config);

  app.use('/api', filesRouter);
  app.use('/api', statusRouter);
  app.use('/api/terminal', terminalRouter);
  app.use('/api', draftingRouter);
  app.use('/api', workflowRouter);
  app.use('/api', workQueueRouter);
  app.use('/api', runRouter);
  app.use('/api', deploymentRouter);
  app.use('/api', localCiRouter);
  app.use('/api', nightly.router);
  app.use('/api', suiteWatch.router);
  app.use('/api', monitorRouter);
  app.use('/api', ciRuntimeRouter);
  app.use('/api', publishingRouter);
  app.use('/api', runbooksRouter);
  app.use('/api', opsUITestsRouter);
  app.use('/api', demoSetupRouter);
  app.use('/api', backlogRouter);
  app.use('/api', createReconcileRouter(config, tmuxOps, { launchAgents: workflowRouter.launchAgents }));
  app.use('/api', supportRouter);
  app.use('/api', cliConfigRouter);

  // Config endpoint for frontend
  const { listPresets } = require('./presets');
  app.get('/api/config', (req, res) => res.json({
    name: config.name,
    port: config.port,
    preset: config.preset || null,
    roles: config.roles,
    workflow: config.workflow,
    step_models: config.step_models,
    agent_defaults: { model: config.agent_defaults.model },
  }));

  // Presets endpoint — lists available workflow presets
  app.get('/api/presets', (req, res) => res.json({ presets: listPresets() }));

  // WebSocket / persistent pty terminal
  const server = http.createServer(app);
  // Origin check on the handshake. This is NOT redundant with the CORS
  // middleware above: WebSockets are exempt from the same-origin policy
  // entirely, so no CORS header this server sends can stop a page from opening
  // ws://localhost:<port>. And this socket is not a read-only feed — the
  // connection handler below hands every client the persistent pty and writes
  // their {type:'input'} straight to the shell. Unguarded, any page you visit
  // gets an interactive shell running as you, in your project directory.
  //
  // Browsers set Origin on every WebSocket handshake and it cannot be forged
  // from page JavaScript, which is exactly what makes it usable here.
  const wss = new WebSocketServer({
    server,
    verifyClient: ({ origin }, done) => {
      if (isAllowedOrigin(origin, allowedOrigins)) return done(true);
      console.warn(`[ws] rejected handshake from origin ${origin}`);
      done(false, 403, 'Forbidden origin');
    },
  });
  wss.on('error', () => {}); // Suppress WSS error when server fails to bind

  let persistentPty = null;
  let ptyScrollback = [];
  const PTY_BUFFER_LIMIT = 50000;
  const ptyClients = new Set();

  function spawnPersistentPty() {
    const shell = process.env.SHELL || '/bin/zsh';
    const env = { ...process.env };
    delete env.ANTHROPIC_API_KEY;

    try {
      persistentPty = pty.spawn(shell, [], {
        name: 'xterm-256color',
        cols: 220,
        rows: 50,
        cwd: config.projectRoot,
        env,
      });
    } catch (e) {
      console.warn(`⚠ Terminal tab unavailable: ${e.message}`);
      console.warn('  node-pty may not support your Node.js version. Terminal features disabled.');
      persistentPty = null;
      return;
    }

    ptyScrollback = [];

    persistentPty.onData((data) => {
      ptyScrollback.push(data);
      let totalLen = ptyScrollback.reduce((s, c) => s + c.length, 0);
      while (totalLen > PTY_BUFFER_LIMIT && ptyScrollback.length > 1) {
        totalLen -= ptyScrollback.shift().length;
      }
      for (const client of ptyClients) {
        if (client.readyState === client.OPEN) {
          client.send(JSON.stringify({ type: 'output', data }));
        }
      }
    });

    persistentPty.onExit(() => {
      for (const client of ptyClients) {
        if (client.readyState === client.OPEN) {
          client.send(JSON.stringify({ type: 'exit' }));
        }
      }
      persistentPty = null;
      ptyScrollback = [];
    });
  }

  // Live agent terminal: a dedicated pty per connection that attaches to the
  // agent's tmux window through a grouped "view" session. Grouped = shares the
  // workflow session's windows but keeps its own current-window, so viewing
  // one agent never flips what another viewer (or the run itself) sees.
  // destroy-unattached reaps the view session the moment the socket closes.
  // ── agent terminals: one pty per WINDOW, shared and reused ────────────────
  //
  // Every attach used to spawn its own pty, and node-pty 1.1.0 leaks one
  // descriptor per pty that no call releases — kill(), destroy(), both, and
  // closing the streams by hand each free one of the two handles it opens.
  // macOS caps ptys system-wide at 511 (kern.tty.ptmx_max), so the cost of
  // attaching was permanent and the ceiling was reachable: one server was found
  // holding 466 with zero child processes (2026-09-18).
  //
  // So the pty is keyed by window and OUTLIVES the viewer. Opening the same
  // terminal ten times costs one descriptor, not ten, and the total is bounded
  // by how many agent windows have ever been viewed rather than by how often
  // anyone looked. It is released when the pty exits — which happens when the
  // window or its session goes away — so a finished run reaps its own.
  //
  // Mirrors the persistent shell terminal below: a client Set, a rolling buffer,
  // and a replay on join so a late viewer sees the pane rather than a blank
  // screen until the next byte of output.
  const agentPtys = new Map();
  const AGENT_BUFFER_LIMIT = 50000;
  // The size a viewer pty opens at, and returns to when its last viewer leaves.
  const AGENT_PTY_COLS = 220;
  const AGENT_PTY_ROWS = 50;

  function reapAgentPty(agentWindow) {
    const entry = agentPtys.get(agentWindow);
    if (!entry) return;
    agentPtys.delete(agentWindow);
    // destroy() over kill(): it is the more correct call even though neither
    // frees the second descriptor. See the note above.
    try { entry.pty.destroy(); } catch (_) {
      try { entry.pty.kill(); } catch (_) {}
    }
    try {
      require('child_process').execFile('tmux', ['kill-session', '-t', `=${entry.viewSession}`], () => {});
    } catch (_) {}
  }

  function openAgentPty(agentWindow, target, baseId) {
    const viewSession = `view-${String(agentWindow).replace(/[^a-zA-Z0-9_-]/g, '')}-${Date.now().toString(36)}`;
    const env = { ...process.env };
    delete env.ANTHROPIC_API_KEY;
    let ptyProc;
    try {
      ptyProc = pty.spawn('tmux', [
        'new-session', '-t', `=${target.sessionName}`, '-s', viewSession, ';',
        'set-option', 'destroy-unattached', 'on', ';',
        // Mouse mode on the VIEW session only (grouped sessions keep their own
        // options, so the agent's session is untouched): the hub viewer's wheel
        // enters tmux copy-mode and scrolls real pane history — without this,
        // scrolling is impossible in the hub (tmux runs the alternate screen,
        // so xterm.js has no scrollback of its own to offer).
        'set-option', 'mouse', 'on', ';',
        'select-window', '-t', `${viewSession}:=${target.window}`,
      ], { name: 'xterm-256color', cols: AGENT_PTY_COLS, rows: AGENT_PTY_ROWS, cwd: config.projectRoot, env });
    } catch (e) {
      return { error: e.message };
    }
    const entry = {
      pty: ptyProc, viewSession, clients: new Set(), buffer: [],
      sessionName: target.sessionName, window: target.window, baseId,
    };
    ptyProc.onData((data) => {
      entry.buffer.push(data);
      let total = entry.buffer.reduce((n, c) => n + c.length, 0);
      while (total > AGENT_BUFFER_LIMIT && entry.buffer.length > 1) {
        total -= entry.buffer.shift().length;
      }
      for (const client of entry.clients) {
        if (client.readyState === client.OPEN) client.send(JSON.stringify({ type: 'output', data }));
      }
    });
    ptyProc.onExit(() => {
      for (const client of entry.clients) {
        if (client.readyState === client.OPEN) {
          client.send(JSON.stringify({ type: 'exit' }));
          client.close();
        }
      }
      // Only if this pty is still the one on file. A replaced pty exits after
      // its replacement is stored under the same key, and reaping by key then
      // closed the terminal that had just been opened.
      if (agentPtys.get(agentWindow) === entry) reapAgentPty(agentWindow);
    });
    agentPtys.set(agentWindow, entry);
    return entry;
  }

  function handleAgentTerminal(ws, agentWindow) {
    const { resolveAgentTarget } = require('./api/terminal');
    const target = resolveAgentTarget(state, agentWindow, config.statePath, config.projectRoot);
    if (!target) {
      ws.send(JSON.stringify({ type: 'error', data: `No agent "${agentWindow}" found in the active workflow or run` }));
      ws.close();
      return;
    }

    // The agent's session must exist before a view is grouped with it. tmux's
    // `new-session -t NAME` does not fail when NAME is gone: it starts a new
    // group of that name holding a bare shell, and starts a tmux server if none
    // is running. After the 2026-10-23 tmux crash that is what the hub showed: a
    // zsh where the agent had been, still cached here when the run relaunched
    // under the same session name, so the new agent could not be watched.
    let baseId;
    try {
      baseId = tmuxOps.sessionId(target.sessionName);
    } catch (_) {
      ws.send(JSON.stringify({ type: 'error', data: 'tmux is not answering; try again in a moment' }));
      ws.close();
      return;
    }
    if (!baseId) {
      ws.send(JSON.stringify({ type: 'error', data: `The tmux session for "${agentWindow}" is gone, so there is nothing to show. Relaunch the step to start the agent again.` }));
      ws.close();
      return;
    }

    let entry = agentPtys.get(agentWindow);
    // A window name can be reused against a different session — ensureWindow
    // kills and recreates, and drafting reuses one name per item, and a
    // relaunch reuses the session name too. Reattaching a pty pinned to the old
    // target would show a pane that no longer exists, so compare the session's
    // id, not just its name.
    if (entry && (entry.sessionName !== target.sessionName || entry.window !== target.window || entry.baseId !== baseId)) {
      reapAgentPty(agentWindow);
      entry = null;
    }
    if (!entry) {
      // A view left in an old group of this name would pull the session into
      // that group, and the terminal would show the old windows.
      releaseOrphanViews(target.sessionName);
      const opened = openAgentPty(agentWindow, target, baseId);
      if (opened.error) {
        ws.send(JSON.stringify({ type: 'error', data: `Could not attach to agent terminal: ${opened.error}` }));
        ws.close();
        return;
      }
      entry = opened;
    }

    entry.clients.add(ws);
    if (entry.buffer.length > 0) {
      ws.send(JSON.stringify({ type: 'replay', data: entry.buffer.join('') }));
    }

    ws.on('message', (raw) => {
      try {
        const { type, data, cols, rows } = JSON.parse(raw);
        if (type === 'input') entry.pty.write(data);
        if (type === 'resize') entry.pty.resize(Math.max(cols, 2), Math.max(rows, 2));
      } catch (_) {}
    });
    // The viewer leaves; the pty stays. That is the point — see the note above.
    // But the pty stays attached as a tmux client, and tmux sizes the agent's
    // window to it (window-size latest), so it would keep the last viewer's
    // size for the rest of the run. A viewer closed while squeezed left a
    // waiting agent one row tall, its question unreadable (fazon FAZ-414,
    // 2026-10-12). With nobody watching, go back to the size it opened at.
    ws.on('close', () => {
      entry.clients.delete(ws);
      if (entry.clients.size === 0) {
        try { entry.pty.resize(AGENT_PTY_COLS, AGENT_PTY_ROWS); } catch (_) {}
      }
    });
  }

  wss.on('connection', (ws, req) => {
    let agentWindow = null;
    try {
      agentWindow = new URL(req.url, 'http://localhost').searchParams.get('agentWindow');
    } catch (_) {}
    if (agentWindow) return handleAgentTerminal(ws, agentWindow);

    if (!persistentPty) spawnPersistentPty();
    if (!persistentPty) {
      ws.send(JSON.stringify({ type: 'error', data: 'Terminal unavailable — node-pty failed to spawn' }));
      ws.close();
      return;
    }
    ptyClients.add(ws);

    if (ptyScrollback.length > 0) {
      ws.send(JSON.stringify({ type: 'replay', data: ptyScrollback.join('') }));
    }

    ws.on('message', (raw) => {
      try {
        const { type, data, cols, rows } = JSON.parse(raw);
        if (type === 'input' && persistentPty) persistentPty.write(data);
        if (type === 'resize' && persistentPty) persistentPty.resize(Math.max(cols, 2), Math.max(rows, 2));
      } catch (_) {}
    });

    ws.on('close', () => ptyClients.delete(ws));
  });

  // Agent timeout — mark agents as stalled only when the log file shows no
  // activity for AGENT_IDLE_TIMEOUT_MS. Differentiates "stuck" from "still
  // working" so a long-running QA regression (>30min of streaming output)
  // isn't marked as timed out while it's actively producing logs.
  const AGENT_IDLE_TIMEOUT_MS = 15 * 60 * 1000; // 15 min of log silence = stalled
  // While the pane shows background work pending (a background shell, goal
  // mode), log silence is expected: Claude Code is idle between turns and wakes
  // when the shell reports. A full test suite or a Lighthouse pass easily runs
  // past 15 min that way (fazon FAZ-367, 2026-10-10: a lean builder waiting on
  // ci:local's Lighthouse step was marked failed). The longer limit keeps the
  // backstop for an agent that finished and left a dev server running.
  const AGENT_BACKGROUND_IDLE_TIMEOUT_MS = 60 * 60 * 1000;
  const AGENT_MIN_RUNTIME_MS = 5 * 60 * 1000; // don't apply idle check before this
  // Dead-process discrimination + auto-resume (see lib/agent-recovery.js):
  const AGENT_DEAD_CONFIRM_MS = 2 * 60 * 1000;  // shell pane + this much silence = process dead
  const AGENT_RESUME_GRACE_MS = 3 * 60 * 1000;  // after firing a resume, let the CLI boot before re-judging
  const AGENT_MAX_AUTO_RESUMES = 2;             // then fall through to the loud halt
  const agentRecovery = require('./agent-recovery');
  const agentStalled = require('./agent-stalled');
  const codexTelemetry = require('./codex-telemetry');
  const codexEmptyTurn = require('./codex-empty-turn');
  const qaSuiteRun = require('./qa-suite-run');
  const transcriptRecovery = require('./transcript-recovery');
  // Shadow-mode second opinions on the verdicts below (lib/decision-points.js).
  // Fire-and-forget, on transitions only, and nothing here reads their answers.
  const decisionPoints = require('./decision-points');
  // Provider usage limits (see lib/limit-block.js). Capped so a limit that keeps
  // re-blocking surfaces instead of being hammered the instant each reset lands.
  const limitBlock = require('./limit-block');
  const LIMIT_MAX_AUTO_RESUMES = 3;
  // Non-interactive CLIs (codex) exit on a usage limit, so resuming means
  // relaunching the conversation, and a relaunch that is still limited is
  // refused at once for free. Probe at this interval before the announced reset.
  const LIMIT_PROBE_EVERY_MS = 60 * 60 * 1000;
  // After a relaunch, a pane with no limit notice proves only that the screen was
  // cleared. Keep the block (and its counters) this long before calling it
  // resumed, so a relaunch that hits the limit again is counted, not restarted.
  const LIMIT_RELAUNCH_GRACE_MS = 5 * 60 * 1000;
  const LIMIT_RESUME_MESSAGE = 'The usage limit that interrupted you has reset. Continue your assigned task from where you left off — your original instructions still apply in full, including reporting your structured feedback via the curl POST at the end of your prompt.';

  // The workflow's tmux session is gone (machine restart, power loss, killed
  // by hand). Each claude agent is resumed with its context in a recreated
  // window; the rest halt for a relaunch. See planLostSessionRecovery.
  // Returns whether it changed the workflow.
  function recoverLostSession(wf) {
    let changed = false;
    const plan = agentRecovery.planLostSessionRecovery(wf, {
      maxAutoResumes: AGENT_MAX_AUTO_RESUMES,
      cwdExists: dir => fs.existsSync(dir),
    });
    for (const p of plan) {
      let why = 'the tmux session is gone (machine restart, or the session was killed)';
      if (p.action === 'resume') {
        try {
          const target = tmuxOps.ensureWindow(wf.sessionName, p.window, config.projectRoot);
          tmuxOps.sendKeys(target, `cd '${p.cwd}' && bash ${p.resumeScript}`, config.projectRoot);
          tmuxOps.pipePaneToLog(target, path.join(config.logsPath, `${p.window}-${wf.id}.log`), config.projectRoot);
          const at = new Date().toISOString();
          for (const a of p.agents) {
            a.autoResumeCount = (a.autoResumeCount || 0) + 1;
            a.lastAutoResumeAt = at;
          }
          console.log(`[agent-recovery] ${p.agents[0].role}: tmux session ${wf.sessionName} was gone — resumed with context in a new "${p.window}" window (attempt ${p.agents[0].autoResumeCount}/${AGENT_MAX_AUTO_RESUMES})`);
          changed = true;
          continue;
        } catch (e) {
          why += `, and resuming it in a new window failed (${e.message})`;
        }
      }
      for (const a of p.agents) {
        a.status = 'error';
        a.error = `Session lost — ${why}. Relaunch the step.`;
      }
      console.log(`[agent-recovery] ${p.agents[0].role}: tmux session ${wf.sessionName} is gone — halted`);
      changed = true;
    }
    return changed;
  }

  // A session lost while this server was down is handled now, not on the
  // first tick 30s from now.
  {
    const wf = state.loadWorkflow();
    if (wf && wf.currentStep !== 'completed' && wf.sessionName && !tmuxOps.hasSession(wf.sessionName)) {
      try {
        if (recoverLostSession(wf)) state.saveWorkflow(wf);
      } catch (e) {
        console.warn(`[agent-recovery] startup check failed: ${e.message}`);
      }
    }
  }

  // Periodic stale session + timeout check (every 30s)
  setInterval(() => {
   // A throw anywhere in this tick used to be an uncaught exception, which
   // exits the process — so a single bad line in the watchdog took the whole
   // project-server down and the project simply vanished from the hub, showing
   // "Start server" with no indication why (2026-08-03: a ReferenceError from a
   // hoisting mistake did exactly that, mid-run). The watchdog is advisory; it
   // must never be able to kill the server it is watching.
   try {
    const activeWf = state.loadWorkflow();
    if (activeWf && activeWf.currentStep !== 'completed' && activeWf.sessionName) {
      let changed = false;

      // A server-run test suite that outlived its server.
      //
      // qa_validation can run xcodebuild itself and launch its agent only when
      // the run finishes (see lib/qa-suite-run.js). That child is OUR child, so
      // a project-server restart kills it — and nothing else would ever notice:
      // the step sits 'running' with an empty agent list, which is not a dead
      // step and not a stalled agent, so no other rule here or in
      // needs-attention applies. Mark it blocked so the owner is told to
      // relaunch, rather than leaving the run inert forever.
      for (const [stepKey, step] of Object.entries(activeWf.steps || {})) {
        const sr = step && step.suiteRun;
        if (!sr || sr.status !== 'running') continue;
        // A run started by THIS process is being awaited; leave it alone.
        if (sr.serverPid === process.pid) continue;
        // Anything else belongs to a server that is gone. Two shapes, and the
        // live one is the dangerous one: because the suite runs in its own
        // process group it can outlive its server, and an orphan xcodebuild
        // holds the simulator against every other project while nothing is
        // left that can wait for it or read its result.
        const stillRunning = qaSuiteRun.isPidAlive(sr.pid);
        if (stillRunning) qaSuiteRun.killGroup(sr.pid, 'SIGTERM');
        sr.status = 'interrupted';
        sr.finishedAt = new Date().toISOString();
        step.status = 'blocked';
        step.error = `The test suite this step was running (pid ${sr.pid}) was started by a project-server that is no longer running`
          + `${stillRunning ? ', and was still going — it has been stopped so it does not hold the simulator' : ''}. `
          + `Partial output is at ${sr.logPath}. Relaunch ${stepKey} to run it again.`;
        changed = true;
        console.warn(`[qa-suite] ${stepKey}: orphaned suite pid ${sr.pid}${stillRunning ? ' (killed)' : ' (already gone)'} — step blocked for relaunch`);
      }

      // Check for dead tmux session.
      //
      // Sweep BOTH agent homes. Task-execution agents live on
      // wf.taskExecution.taskStates[i].agents and are only mirrored onto
      // steps.task_execution.agents by updateStepAgents — which the normal
      // launch path does not call, so the mirror is routinely empty while a
      // task is running. Reading only steps[*].agents therefore missed exactly
      // the case this check exists for: a machine restart kills the tmux
      // session, and a task_execution agent stays 'running' forever with no
      // process behind it (deskrhythm DR-092, 2026-07-29 — the run sat inert
      // for hours, needsAttention stayed null, and the project could not start
      // anything else because the slot was still held).
      if (!tmuxOps.hasSession(activeWf.sessionName)) {
        if (recoverLostSession(activeWf)) changed = true;
      }

      // Idle-based timeout — mark stalled when the agent's log file has not
      // been written to for AGENT_IDLE_TIMEOUT_MS. tmux pipe-pane streams all
      // pane output (including the Claude CLI's per-second spinner updates)
      // to the log, so log mtime is a reliable "is the agent alive" signal.
      //
      // Read through the task_execution mirror, for the same reason the
      // stale-session sweep above does: task agents live on
      // taskExecution.taskStates[i].agents and the step's copy is routinely
      // empty, so watching only the step skipped every task_execution run. A
      // codex agent that died on a usage limit therefore sat 'running' with a
      // shell prompt in its pane and nothing reported it (fazon FAZ-196,
      // 2026-07-31 — 40 minutes past a 15-minute timeout, needsAttention null).
      // allAgentsOf rather than the current step's list: it yields BOTH homes,
      // so marking an agent updates the mirror and the source together. (The
      // mirror is a shallow copy — marking one and not the other leaves the
      // launch guard still seeing 'running'.) Scoping by status is equivalent
      // to scoping by step, since only current-step agents are ever 'running'.
      {
        const now = Date.now();
        for (const agent of agentRecovery.allAgentsOf(activeWf)) {
          // An agent already marked 'error' by the idle timeout is still worth
          // examining, because that verdict may be the mislabel this code
          // exists to correct: a usage-limit block reads as a stall. If the
          // pane still shows the limit state, it is reclassified below and the
          // run recovers — otherwise the error stands and it is skipped.
          //
          // Without this the fix would only help blocks that happen AFTER a
          // deploy; an agent already sitting in 'error' would stay there.
          const errorMaybeLimit = agent.status === 'error' && !agent.feedback;
          if ((agent.status !== 'running' && !errorMaybeLimit) || !agent.startedAt || !agent.window) continue;
          const elapsed = now - new Date(agent.startedAt).getTime();
          if (elapsed < AGENT_MIN_RUNTIME_MS) continue;

          const logFile = path.join(config.logsPath, `${agent.window}-${activeWf.id}.log`);
          let idleMs;
          try {
            idleMs = now - fs.statSync(logFile).mtimeMs;
          } catch (_) {
            // Log missing — fall back to elapsed time so we still time out a runaway agent
            idleMs = elapsed;
          }

          // The agent's tmux target — needed by both the limit check below and
          // the dead/stalled classifier further down.
          const target = `${activeWf.sessionName}:${agent.window}`;

          // Waiting on a provider usage limit looks exactly like a stall to an
          // idle-timeout — no output for fifteen minutes either way — but it
          // needs the opposite handling: nothing, until the reset lands.
          //
          // Read the PANE, not the log tail. The notice scrolls far back in the
          // log because an idle TUI keeps repainting: measured 140 KB of redraw
          // after the notice in a real agent log, so any fixed tail misses it.
          // The pane still shows it, because nothing has happened since.
          let logText = '';
          let logSeenAt = null;
          try {
            logText = fs.readFileSync(logFile, 'utf8');
            logSeenAt = fs.statSync(logFile).mtimeMs;
          } catch (_) { /* no log yet */ }
          const limitPane = tmuxOps.capturePane(target, 200);
          const limit = limitBlock.detectLimitState({
            pane: limitPane,
            log: logText,
            // Anchor to when the notice was printed, not to now — see
            // lib/limit-block.js. Getting this wrong parks an agent for a day
            // over a reset that already passed.
            seenAt: agent.blockedOnLimit ? agent.blockedOnLimit.detectedAt : (logSeenAt || now),
          }, new Date(now));
          if (limit) {
            if (!agent.blockedOnLimit) {
              agent.blockedOnLimit = {
                kind: limit.kind,
                raw: limit.raw,
                resetsAt: limit.resetsAt ? limit.resetsAt.toISOString() : null,
                detectedAt: new Date(now).toISOString(),
                resumeCount: 0,
              };
              changed = true;
              console.log(`[limit] ${agent.role} blocked in ${activeWf.currentStep} — ${limitBlock.describeBlock(agent.blockedOnLimit, new Date(now))}`);
              decisionPoints.shadowAgentPane({ projectConfig: config, wf: activeWf, agent, trigger: 'limit_detected', pane: limitPane, limit: true });
            } else if ((agent.blockedOnLimit.kind || 'usage') !== limit.kind) {
              // A relaunch after a rate limit ran into the usage limit, or the
              // other way round: a new situation, with its own wait.
              console.log(`[limit] ${agent.role} — the ${agent.blockedOnLimit.kind || 'usage'} limit is now a ${limit.kind} limit: ${limit.raw}`);
              agent.blockedOnLimit = {
                kind: limit.kind,
                raw: limit.raw,
                resetsAt: limit.resetsAt ? limit.resetsAt.toISOString() : null,
                detectedAt: new Date(now).toISOString(),
                resumeCount: 0,
              };
              changed = true;
            }
            // Deliberately NOT marked 'error'. An errored agent is treated as a
            // terminal state by the review-advance guard, which is how one
            // returning agent came to carry a whole step forward while five
            // others had said nothing (2026-08-03). It is still running; it is
            // just waiting.
            const nonInteractive = agentStalled.NON_INTERACTIVE_CLIS.has(agent.cli);
            const verdict = limitBlock.isResumeDue(agent.blockedOnLimit, new Date(now), {
              maxResumes: LIMIT_MAX_AUTO_RESUMES,
              ...(nonInteractive ? { probeEveryMs: LIMIT_PROBE_EVERY_MS } : {}),
            });
            if (verdict.due) {
              try {
                if (nonInteractive) {
                  // The process has EXITED; typing the resume message into its
                  // pane typed it into a bare shell (zsh: command not found:
                  // The), three times, and the run never continued
                  // (launch-studio, 2026-10-06). Relaunch the conversation
                  // instead, and only when the pane really is back at a shell.
                  const exited = agentRecovery.paneReturnedToShell({
                    paneCommand: tmuxOps.paneCommand(target),
                    hasLiveChild: tmuxOps.hasLiveDescendant(tmuxOps.panePid(target)),
                  });
                  const sessionId = agent.cliSessionId
                    || (agent.cli === 'codex' ? codexTelemetry.sessionIdFromLog(logFile) : null);
                  if (!exited) {
                    // Still running (it may be printing the notice on its way
                    // out). Next tick.
                  } else if (!agent.limitResumeScript || !sessionId) {
                    if (!agent.blockedOnLimit.cannotRelaunch) {
                      agent.blockedOnLimit.cannotRelaunch = !agent.limitResumeScript
                        ? `${agent.cli} agent launched before limit relaunch existed; relaunch the step`
                        : 'no session id in the agent log to resume';
                      console.warn(`[limit] ${agent.role} cannot be relaunched automatically — ${agent.blockedOnLimit.cannotRelaunch}`);
                      changed = true;
                    }
                  } else {
                    // Clear the old notice first, screen and scrollback, or the
                    // relaunched agent still reads as blocked.
                    tmuxOps.clearHistory(target);
                    tmuxOps.sendKeys(target, `clear; zsh ${agent.limitResumeScript} ${sessionId}`, config.projectRoot);
                    const b = agent.blockedOnLimit;
                    b.relaunchedAt = new Date(now).toISOString();
                    if (verdict.probe) {
                      b.probeCount = (b.probeCount || 0) + 1;
                      b.lastProbeAt = b.relaunchedAt;
                    } else {
                      b.resumeCount = (b.resumeCount || 0) + 1;
                      b.lastResumeAt = b.relaunchedAt;
                    }
                    console.log(`[limit] ${agent.role} relaunched (${agent.cli} session ${sessionId}) — ${verdict.reason}`);
                    changed = true;
                  }
                } else if (limit.needsConfirm) {
                  // The CLI's chooser is on screen with "Stop and wait for
                  // limit to reset" already highlighted. It needs a bare Enter,
                  // NOT a pasted sentence — prose typed into a chooser goes
                  // nowhere and the trailing Enter then confirms whatever was
                  // selected. Dismiss it here; the nudge follows on a later tick
                  // once the pane is back to a prompt.
                  tmuxOps.sendKeysRaw(target, 'Enter');
                  console.log(`[limit] ${agent.role} — confirmed the CLI's wait-for-reset choice`);
                } else {
                  tmuxOps.sendMessage(target, LIMIT_RESUME_MESSAGE);
                  agent.blockedOnLimit.resumeCount = (agent.blockedOnLimit.resumeCount || 0) + 1;
                  agent.blockedOnLimit.lastResumeAt = new Date(now).toISOString();
                  console.log(`[limit] ${agent.role} auto-resumed (attempt ${agent.blockedOnLimit.resumeCount}/${LIMIT_MAX_AUTO_RESUMES}) — ${verdict.reason}`);
                }
                changed = true;
              } catch (e) {
                console.warn(`[limit] ${agent.role} auto-resume failed: ${e.message}`);
              }
            }
            continue; // never fall through to the stall timeout while blocked
          }
          // Output resumed after a block — the agent is working again. Not yet
          // straight after a relaunch: the cleared screen is not evidence.
          const inRelaunchGrace = !!(agent.blockedOnLimit && agent.blockedOnLimit.relaunchedAt
            && now - Date.parse(agent.blockedOnLimit.relaunchedAt) < LIMIT_RELAUNCH_GRACE_MS);
          if (agent.blockedOnLimit && !inRelaunchGrace) {
            console.log(`[limit] ${agent.role} resumed — clearing the block`);
            agent.blockedOnLimit = undefined;
            changed = true;
          }

          // An agent already in 'error' has had its verdict, and re-running the
          // dead/stall judgement would just rewrite the same error — EXCEPT when
          // the fact underneath it has changed. A human answering a blocking
          // prompt in the live terminal revives an agent the watchdog wrote off,
          // and nothing used to notice: the card kept showing an error and kept
          // offering Recover/Approve, either of which moves the step and gets the
          // agent's eventual report rejected as belonging to a closed one.
          if (agent.status === 'error') {
            if (agentRecovery.isRevived({
              paneCommand: tmuxOps.paneCommand(target),
              idleMs,
              deadConfirmMs: AGENT_DEAD_CONFIRM_MS,
              hasLiveChild: tmuxOps.hasLiveDescendant(tmuxOps.panePid(target)),
            })) {
              console.log(`[watchdog] ${agent.role} is alive again — clearing the dead-process error`);
              agent.status = 'running';
              agent.error = undefined;
              agent.revivedAt = new Date().toISOString();
              changed = true;
            }
            continue;
          }

          // Just fired a resume — let the CLI boot and start repainting before
          // any further dead/stall judgement (the 30s tick would double-fire).
          if (agentRecovery.inResumeGrace(agent, now, AGENT_RESUME_GRACE_MS)) continue;

          // Dead-vs-stalled discrimination: a DEAD process (pane fell back to
          // the login shell — SIGKILL, crash fallout, CLI update) is recovered
          // immediately via the pre-written resume script (claude --resume with
          // the pinned session id = context intact). A live-but-silent process
          // (e.g. waiting at an interactive dialog) falls through to the slow
          // stall timeout below — resuming that one would destroy context.
          let cls = agentRecovery.classifyAgentProcess({
            paneCommand: tmuxOps.paneCommand(target),
            idleMs,
            deadConfirmMs: AGENT_DEAD_CONFIRM_MS,
            hasLiveChild: tmuxOps.hasLiveDescendant(tmuxOps.panePid(target)),
          });
          // The shell-pane dead heuristic is only trustworthy for claude agents
          // (constant repaints; stable pane command) and only pays off when a
          // resume script exists — it false-fired on a healthy opencode agent
          // (launch-studio qa_tests, 2026-07-20). Agents without resume
          // artifacts fall through to the idle stall timeout below, whose
          // verdict is accurate for a genuinely dead process too.
          if (cls === 'dead' && !agentRecovery.hasResumeArtifacts(agent)) cls = 'alive';
          if (cls !== 'alive') {
            decisionPoints.shadowAgentPane({
              projectConfig: config, wf: activeWf, agent, trigger: `process_${cls}`,
              pane: tmuxOps.capturePane(target, 40), exited: cls === 'dead',
            });
            const decision = cls === 'dead'
              ? agentRecovery.decideRecovery(agent, { maxAutoResumes: AGENT_MAX_AUTO_RESUMES })
              : 'halt'; // window gone — nowhere to resume in place
            if (decision === 'resume') {
              try {
                tmuxOps.sendKeys(target, `bash ${agent.resumeScript}`, config.projectRoot);
                agent.autoResumeCount = (agent.autoResumeCount || 0) + 1;
                agent.lastAutoResumeAt = new Date(now).toISOString();
                changed = true;
                console.log(`[agent-recovery] ${agent.role} process died in ${activeWf.currentStep} — auto-resumed with context (attempt ${agent.autoResumeCount}/${AGENT_MAX_AUTO_RESUMES}, session ${agent.cliSessionId})`);
              } catch (e) {
                agent.status = 'error';
                agent.error = `Agent process died and auto-resume failed (${e.message}). Relaunch the step.`;
                changed = true;
              }
            } else {
              agent.status = 'error';
              agent.error = cls === 'gone'
                ? 'Agent window disappeared — cannot recover in place. Relaunch the step.'
                : `Agent process died (pane returned to a shell prompt)${agent.cliSessionId ? ` — auto-resume exhausted after ${agent.autoResumeCount || 0} attempt(s)` : ' — auto-resume unavailable for this CLI'}. Relaunch the step.`;
              changed = true;
              console.log(`[agent-recovery] ${agent.role} ${cls} in ${activeWf.currentStep} — halted (${agent.error})`);
            }
            continue;
          }

          // ── Alive, but will never progress ────────────────────────────────
          // The checks above answer "is the process alive?" and answer it
          // correctly. That is a different axis from "is it making progress":
          // an agent blocked on an expired login, or one that finished and
          // never posted its report, stays alive and keeps repainting, so the
          // idle-stall timer below never fires. Three such failures in one day
          // went entirely unsurfaced. Read the pane and say so.
          //
          // RUNS BEFORE THE IDLE TIMEOUT, and no longer asks whether the agent
          // is still 'running'. It used to sit after the timeout with exactly
          // that guard, so once the timeout flipped an agent to 'error' this
          // never executed — and the timeout is precisely how a waiting agent
          // surfaces, since waiting produces no log output. The one component
          // that recognises "waiting for input" was therefore unreachable for
          // its main case (fazon FAZ-261, 2026-08-18).
          //
          // Derived onto the agent, never a halt — the owner decides.
          //
          // A pane squeezed too short to show a dialog is skipped, so the last
          // reading stands: re-reading it would drop a pending question (see
          // MIN_READABLE_PANE_ROWS).
          const paneRows = typeof tmuxOps.paneHeight === 'function' ? tmuxOps.paneHeight(target) : null;
          if (!agent.feedback && !agentStalled.paneTooShortToRead(paneRows)) {
            try {
              // A codex agent's truest sign of life is its rollout, which moves
              // as the model streams; the pane log only moves when a command
              // finishes. Found once (the search walks every session) and kept.
              let modelLastActivityMs = null;
              if (agent.cli === 'codex') {
                // A path recorded from an earlier session in the same pane log
                // (a re-run or an automatic restart appends to it) is looked up
                // again.
                const since = codexEmptyTurn.sessionSince(agent);
                if (!agent.codexRolloutPath || codexTelemetry.rolloutPredates(agent.codexRolloutPath, since)) {
                  const sid = agent.cliSessionId || codexTelemetry.sessionIdFromLog(logFile);
                  const found = sid ? codexTelemetry.findRolloutFile(sid) : null;
                  const usable = found && !codexTelemetry.rolloutPredates(found, since) ? found : null;
                  if (usable !== (agent.codexRolloutPath || null)) {
                    if (usable) agent.codexRolloutPath = usable;
                    else delete agent.codexRolloutPath;
                    changed = true;
                  }
                }
                modelLastActivityMs = codexTelemetry.rolloutLastWrittenMs(agent.codexRolloutPath);
              }
              const stalledPane = tmuxOps.capturePane(target, 40);
              const recovered = transcriptRecovery.recoverAgentOutput(agent);
              const stalled = agentStalled.classifyStalledAgent({
                paneText: stalledPane,
                idleMs,
                hasFeedback: !!agent.feedback,
                hasRecoverableReport: !!recovered,
                waitConfirmMs: AGENT_DEAD_CONFIRM_MS,
                cli: agent.cli || null,
                modelLastActivityMs,
                now,
                ownerConversation: transcriptRecovery.readOwnerConversation(agent),
                // Only a non-interactive CLI reads this: its exit is otherwise
                // indistinguishable from a model that stopped answering.
                exited: agentStalled.NON_INTERACTIVE_CLIS.has(agent.cli) && agentRecovery.paneReturnedToShell({
                  paneCommand: tmuxOps.paneCommand(target),
                  hasLiveChild: tmuxOps.hasLiveDescendant(tmuxOps.panePid(target)),
                }),
              });
              // A Codex agent that exited after a turn with no command at all
              // is started again once (codex-empty-turn.js); it changed nothing.
              const emptyTurn = stalled && codexEmptyTurn.decide({
                agent,
                stalledReason: stalled.reason,
                endedWithoutWorking: stalled.reason === 'exited_not_reported'
                  && codexTelemetry.endedWithoutWorking(agent.codexRolloutPath),
              });
              if (emptyTurn === 'retry') {
                tmuxOps.clearHistory(target);
                tmuxOps.sendKeys(target, codexEmptyTurn.relaunchCommand(agent), config.projectRoot);
                agent.emptyTurnRetries = (agent.emptyTurnRetries || 0) + 1;
                agent.codexSessionSince = new Date(now).toISOString();
                delete agent.codexRolloutPath;
                delete agent.stalled;
                delete agent.stalledReason;
                changed = true;
                console.log(`[codex-empty-turn] ${agent.role} in ${activeWf.currentStep} ended its turn without running a command — started again (${agent.emptyTurnRetries}/${codexEmptyTurn.MAX_EMPTY_TURN_RETRIES})`);
                continue;
              }
              if (emptyTurn === 'exhausted') {
                stalled.detail = `${stalled.detail} ${codexEmptyTurn.EXHAUSTED_NOTE}`;
              }
              if (stalled) {
                if (agent.stalledReason !== stalled.reason
                    || (agent.stalled && agent.stalled.question) !== stalled.question) {
                  console.warn(`[agent-stalled] ${agent.role} in ${activeWf.currentStep}: ${stalled.reason} — ${stalled.action}`);
                  changed = true;
                  const trigger = `stalled:${stalled.reason}`;
                  decisionPoints.shadowAgentPane({ projectConfig: config, wf: activeWf, agent, trigger, pane: stalledPane, stalledReason: stalled.reason });
                  if (stalled.reason === 'finished_not_reported' && recovered) {
                    decisionPoints.shadowReportFinal({ projectConfig: config, wf: activeWf, agent, trigger, text: recovered.text });
                  }
                }
                agent.stalled = stalled;
                agent.stalledReason = stalled.reason;
                // Waiting for a person is not a failure. An agent the idle
                // timeout already stamped 'error' goes back to running.
                if (stalled.reason === 'awaiting_decision' && agent.status === 'error') {
                  agent.status = 'running';
                  delete agent.error;
                  changed = true;
                }
              } else if (agent.stalledReason) {
                // It recovered on its own — clear rather than leave a stale
                // "needs you", which is worse than none.
                delete agent.stalled;
                delete agent.stalledReason;
                changed = true;
              }
            } catch (_) { /* advisory — never let detection break the tick */ }
          }

          // An agent holding at a question produces no output by design, so
          // the idle timeout must not call it failed: the step then read as
          // "cannot advance — all agents failed" while it waited for an answer
          // (launch-studio LS-167, 2026-09-30).
          const waitingForOwner = !!(agent.stalled && agent.stalled.reason === 'awaiting_decision');
          // Read the pane only once the short limit has passed: before that the
          // answer changes nothing.
          const backgroundWork = idleMs > AGENT_IDLE_TIMEOUT_MS && !waitingForOwner
            && agentStalled.hasBackgroundWork(tmuxOps.capturePane(target, 40));
          const idleVerdict = agentStalled.idleTimeoutVerdict({
            idleMs, shortMs: AGENT_IDLE_TIMEOUT_MS, longMs: AGENT_BACKGROUND_IDLE_TIMEOUT_MS,
            backgroundWork, waitingForOwner, status: agent.status, error: agent.error,
          });
          if (idleVerdict === 'revive') {
            agent.status = 'running';
            delete agent.error;
            changed = true;
            console.log(`[workflow] Agent ${agent.role} is waiting on background work, not stalled — back to running`);
          }
          if (idleVerdict === 'timeout') {
            agent.status = 'error';
            // Say which of the two it is. An agent on a CLI with no resumable
            // session (codex, opencode) is downgraded from 'dead' to 'alive'
            // above — deliberately, because the shell-pane heuristic false-fired
            // on a healthy opencode agent at the 2-minute mark. But that
            // downgrade only means "not confident enough to auto-resume"; it
            // does not mean the agent is alive, and reporting the result as
            // "may be stuck, waiting for input, or context exhausted" sends you
            // hunting for a live process that exited cleanly a quarter of an
            // hour ago (launch-studio, 2026-08-03: a codex QA agent that had
            // committed 557 lines of tests and quit).
            //
            // By the time the 15-minute timeout fires, the shell-pane signal is
            // far more trustworthy than it was at 2 minutes, so it is worth
            // reading again to name the outcome correctly.
            // Not `isShellCommand` alone: the pane reads `bash` for a healthy
            // agent's whole life (the launcher's wrapper script is the
            // foreground group leader), so that spelling reported every
            // waiting agent as exited and told the owner to relaunch it —
            // which would kill a live process holding uncommitted work.
            const exited = agentRecovery.paneReturnedToShell({
              paneCommand: tmuxOps.paneCommand(target),
              hasLiveChild: tmuxOps.hasLiveDescendant(tmuxOps.panePid(target)),
            });
            // A live agent the classifier has already identified — waiting at a
            // prompt, blocked on auth, finished without reporting — gets ITS
            // verdict rather than a generic "may be stuck", and never an
            // instruction that hides the cost: relaunching a live agent throws
            // away its context and any uncommitted work, so that tradeoff is
            // stated even when the classifier's own action offers a relaunch.
            // An exited agent whose report survives in its transcript finished
            // its work; it only skipped the curl. Say so, rather than sending
            // the owner to inspect commits for a review that never commits.
            const exitedWithReport = exited && !!transcriptRecovery.recoverAgentOutput(agent);
            agent.error = exitedWithReport
              ? `Process exited ${Math.round(idleMs / 60000)} minutes ago without posting its report, but the report is in its transcript. `
                + 'Use Recover to deliver it instead of relaunching.'
              : exited
              ? `Process exited ${Math.round(idleMs / 60000)} minutes ago (pane is back at a shell prompt) after ${Math.round(elapsed / 60000)}m of work`
                + `${agent.cliSessionId ? '' : ` — ${agent.cli || 'this CLI'} has no resumable session, so it cannot be continued in place`}. `
                + 'Check whether it committed its work before relaunching — if it did, recover that instead of redoing it.'
              : agent.stalled
                ? `${agent.stalled.title || agent.stalled.reason} — the process is still alive after ${Math.round(elapsed / 60000)}m of work. ${agent.stalled.action || ''} (Relaunching discards its context and any uncommitted work.)`.replace(/\s+/g, ' ').trim()
                : backgroundWork
                  ? `Waiting on background work for ${Math.round(idleMs / 60000)} minutes (total elapsed ${Math.round(elapsed / 60000)}m) — the pane still shows a background shell running. It may be a long suite, or a server left running after the work finished. Check the pane before relaunching — a relaunch discards its context and any uncommitted work.`
                  : `Stalled — no log activity for ${Math.round(idleMs / 60000)} minutes (total elapsed ${Math.round(elapsed / 60000)}m), but the process is still alive. Check the pane before relaunching — a relaunch discards its context and any uncommitted work.`;
            changed = true;
            console.log(`[workflow] Agent ${agent.role} stalled — log idle for ${Math.round(idleMs / 60000)}m in step ${activeWf.currentStep}`);
            // The timeout is where a verdict the patterns MISSED shows up: a
            // limit they did not recognise, a question they could not see, a
            // progress note they would not call a report. Ask both, so the log
            // holds the negatives too, not only what the patterns flagged.
            decisionPoints.shadowAgentPane({
              projectConfig: config, wf: activeWf, agent, trigger: 'idle_timeout',
              pane: tmuxOps.capturePane(target, 40), exited, stalledReason: agent.stalledReason || null,
            });
            const lastWords = transcriptRecovery.readFinalAssistantText(agent);
            if (lastWords) decisionPoints.shadowReportFinal({ projectConfig: config, wf: activeWf, agent, trigger: 'idle_timeout', text: lastWords.text });
          }

        }
      }

      if (changed) {
        state.saveWorkflow(activeWf);
        broadcast('workflow-updated', {});
      }
    }

    const activeRun = state.loadRun();
    if (activeRun && activeRun.state === 'executing' && activeRun.sessionName) {
      if (!tmuxOps.hasSession(activeRun.sessionName)) {
        activeRun.state = 'stale';
        state.saveRun(activeRun);
      }
    }
   } catch (e) {
     console.error('[watchdog] tick failed (server stays up):', e && e.stack ? e.stack : e);
   }
  }, 30000);

  // Listen on exactly the configured port. It used to move up to the next free
  // one on a conflict, which made the port unpredictable for anything outside
  // Build Studio: Launch Studio finds this server from the `port:` in the
  // project's .build-studio/config.yaml (docs/backlog-api-contract.md §1). A
  // taken port now fails the start with a message saying so.
  const currentPort = config.port;

  // Bind to loopback. Omitting the host makes Node listen on 0.0.0.0, which put
  // this API — workflow control, config writes, project file reads, tmux session
  // proxying, all of it unauthenticated — on every network the machine joins.
  // The only client is the Electron app on the same machine, over localhost.
  // Set BUILD_STUDIO_LISTEN_HOST=0.0.0.0 to opt back in deliberately.
  const listenHost = process.env.BUILD_STUDIO_LISTEN_HOST || '127.0.0.1';

  // A server-run test suite lives in its own process group so a timeout can
  // kill the whole xcodebuild tree — which also means it does NOT die with us.
  // Take ours down on the way out, or quitting the app leaves an xcodebuild
  // holding the simulator with nothing left that knows how to wait for it.
  const stopSuiteRuns = () => { try { require('./qa-suite-run').killAllActive(); } catch (_) {} };
  process.on('exit', stopSuiteRuns);
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(sig, () => { stopSuiteRuns(); process.exit(0); });
  }

  const tryListen = () => {
    server.listen(currentPort, listenHost, () => {
      config.port = currentPort;
      publisher.start();
      console.log(`\nBuild Studio — ${config.name}`);
      console.log(`  Server:  http://localhost:${currentPort}`);
      console.log(`  Project: ${config.projectRoot}`);
      console.log(`  Docs:    ${config.docsPath}`);
      const allRoles = [
        ...(config.roles.review || []),
        ...(config.roles.execution || []),
        ...(config.roles.standalone || []),
      ];
      console.log(`  Roles:   ${allRoles.length} (${(config.roles.review || []).length} review, ${(config.roles.execution || []).length} execution, ${(config.roles.standalone || []).length} standalone)\n`);
      // Warm the CI/alert caches so the first hub poll after a restart shows
      // real state instead of an empty light. No-ops without deployment.repo.
      monitor.prime();
      ciRuntime.prime();
      // Codex reads a project's skills from .agents/skills, not .claude/skills.
      try {
        const links = require('./agent-skill-links').syncAgentSkillLinks(config.projectRoot);
        if (links.linked.length || links.removed.length) {
          console.log(`  Skills:  linked for Codex: ${links.linked.join(', ') || 'none'}${links.removed.length ? `; removed: ${links.removed.join(', ')}` : ''}`);
        }
      } catch (e) {
        console.warn(`[skills] could not link .claude/skills for Codex: ${e.message}`);
      }
      // Files a finished maintenance analysis, and restarts the runtime
      // baseline once its item has merged.
      ciMaintenance.startTicking();
      // Starts a project's scheduled test run when it is due (lib/nightly.js).
      nightly.startTicking();
      // Counts test code as the branch moves, and moves a suite review along.
      suiteWatch.startTicking();
    });
  };

  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') {
      // Structured JSON so process-manager / hub can surface a clear message.
      const message = `Port ${currentPort} is already in use. It is this project's port (the port: key in .build-studio/config.yaml); stop whatever holds it, or change that key.`;
      process.stderr.write(JSON.stringify({ event: 'port_conflict', port: currentPort, project: config.name, message }) + '\n');
      console.error(`\nError: ${message}`);
      process.exit(1);
    }
    throw e;
  });

  tryListen();
}

module.exports = { startServer };
