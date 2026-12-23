/**
 * Support API — owner-reported issue triage.
 *
 * Flow: the owner files a free-text report (+ optional attachments); a
 * propose-only oneshot "Support triage" agent classifies it into one of five
 * verdicts and writes a structured proposal; approved outcomes materialize as
 * backlog items — written by THIS SERVER, never by the agent.
 *
 * Storage (runtime state, deliberately gitignored — see the exclude pattern for
 * `.build-studio/support/`): one directory per report under
 *   <projectRoot>/.build-studio/support/reports/RPT-<NNN>/
 *     report.md            — YAML frontmatter (id, created, status, decision,
 *                            linked_item) + the owner's free text as the body.
 *     attachments/<name>   — uploaded files (names sanitized with path.basename).
 *     proposal.json        — the triage agent's structured proposal.
 *
 * Report status lifecycle:
 *   new → triaging → proposed → (filed | rejected | dismissed)
 * A `bug` verdict skips `proposed` and is filed immediately (no approval needed);
 * every other verdict waits in `proposed` for an owner decision.
 *
 * A report with a `source` comes from another application and was written by one
 * of the product's users. It follows docs/support-api-contract.md instead: every
 * verdict waits for the owner, and triage runs with read-only tools
 * (support-sourced-triage.js). Attachments sent with `ai: false` are stored
 * outside the project, where that agent cannot read:
 *   ~/.build-studio/support-owner-only/<project hash>/RPT-<NNN>/<name>
 * `support/deleted.json` keeps the ids of deleted reports, never their content.
 */
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const yaml = require('js-yaml');
const {
  readItem, writeItem, nextItemId, isValidId,
  backlogDir, backlogIndexPath, readBacklogGroups, writeBacklogSection,
  deriveItemPrefix, prefixFromName,
} = require('../backlog');
const { tidyMarkdown } = require('../markdown-tidy');
const { assertInside } = require('../path-guard');
const { BUILD_STUDIO_DIR } = require('@build-studio/shared/constants');
const { composePrompt, validateProposal, runSourcedTriage } = require('../support-sourced-triage');
const { scopedCommit } = require('../scoped-commit');
const {
  runOneShot: defaultRunOneShot,
  getOneShotStatus: defaultGetOneShotStatus,
} = require('../oneshot');

// Triage is a single-pass read-only investigation — bound it like the CI-fix
// investigation so a wedged agent can't hold the per-project oneshot slot forever.
const SUPPORT_TRIAGE_MAX_DURATION_MS = 15 * 60 * 1000;

// Total decoded attachment payload cap. base64 in the JSON body inflates by ~33%,
// so the route-level json parser is mounted at 40mb to leave headroom.
const MAX_ATTACHMENTS_BYTES = 25 * 1024 * 1024;

// Backlog section headings the server files new items under.
const BUGS_HEADING = 'Bugs — fix next';
const UNSCHEDULED_HEADING = 'Unscheduled';

const RPT_ID_RE = /^RPT-\d{3,}$/;
function isValidReportId(id) { return typeof id === 'string' && RPT_ID_RE.test(id); }

// What a calling application may send (docs/support-api-contract.md §3).
const SOURCE_APP_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const SOURCE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;
const MAX_SOURCED_TEXT_CHARS = 20000;

const VERDICTS = new Set(['invalid', 'duplicate', 'bug', 'bug_prd_scale', 'feature', 'task']);

// ─── report.md parse / serialize ─────────────────────────────────────────────

function parseReport(raw) {
  const m = raw.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) return { body: raw };
  const fm = yaml.load(m[1]) || {};
  return { ...fm, body: m[2].replace(/^\n+/, '') };
}

function serializeReport(report) {
  const { body, ...fm } = report;
  const ordered = {};
  for (const k of ['id', 'created', 'status', 'decision', 'linked_item']) {
    if (k in fm) ordered[k] = fm[k];
  }
  for (const k of Object.keys(fm)) if (!(k in ordered)) ordered[k] = fm[k];
  const fmText = yaml.dump(ordered, { lineWidth: 100, noRefs: true });
  return `---\n${fmText}---\n\n${(body || '').replace(/^\n+/, '')}${body && !body.endsWith('\n') ? '\n' : ''}`;
}

function appendNote(body, note) {
  return `${(body || '').replace(/\s+$/, '')}\n\n> [${new Date().toISOString()}] ${note}\n`;
}

/** An image type the browser may show inline, by content, or null. */
function imageType(buf) {
  if (buf.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

// What `tmutil addexclusion` writes on a folder: the string "com.apple.backupd"
// as a binary property list.
const BACKUP_EXCLUSION_HEX = '62706c69737430305f1011636f6d2e6170706c652e6261636b75706408000000000000010100000000000000010000000000000000000000000000001c';

/**
 * Keep a folder out of Time Machine. The calling application promised its users
 * a deletion date, which a backup would outlive. The mark follows the folder
 * when it is renamed. Set directly, because `tmutil addexclusion` can take over
 * ten seconds and this server would answer nothing meanwhile.
 */
function excludeFromBackup(dir) {
  if (process.platform !== 'darwin') return;
  execFileSync('/usr/bin/xattr', ['-wx', 'com.apple.metadata:com_apple_backup_excludeItem', BACKUP_EXCLUSION_HEX, dir],
    { timeout: 10000, stdio: 'ignore' });
}

// ─── triage prompt ───────────────────────────────────────────────────────────

// Types the triage agent's Read tool opens as something else than text.
const TRIAGE_COPY_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp', '.pdf'];

/** Compose the single-pass, propose-only prompt for the Support triage agent. */
function composeTriagePrompt({ reportId, reportText, attachmentPaths = [], proposalFile }) {
  return [
    '== Support triage ==',
    'You are the Support triage agent. Use the /support skill; read your role definition at'
      + ' .claude/commands/support.md before you begin.',
    '',
    `Report ${reportId} — the project owner reported this issue:`,
    '```',
    reportText || '(no text provided)',
    '```',
    attachmentPaths.length
      ? `Attachments (read if relevant):\n${attachmentPaths.map(p => `- ${p}`).join('\n')}`
      : 'No attachments.',
    '',
    'Investigate READ-ONLY:',
    '- Do NOT modify any repo file, run git, or write anywhere except the single proposal file below.',
    '- FIRST check docs/backlog/ for an existing item with the same SYMPTOM (grep titles + bodies) —'
      + ' if one matches, this is a duplicate. Match on symptom, not wording.',
    '- Then read the relevant code (read-only) to localize the fault and gather evidence. In your'
      + ' findings, separate what you OBSERVED from what you INFER.',
    '',
    `Write your proposal — and NOTHING else — as JSON to ${proposalFile}:`,
    '{',
    '  "verdict": "invalid" | "duplicate" | "bug" | "bug_prd_scale" | "feature" | "task",',
    '  "duplicate_of": "XX-NNN" | null,',
    '  "title": "<concise backlog item title>",',
    '  "body": "<markdown body for the item: symptom, repro, expected vs actual, agent findings>",',
    '  "role": "<suggested builder role, or null>",',
    '  "severity": "critical" | "normal",',
    '  "findings": "<what your investigation actually found>",',
    '  "reasoning": "<one paragraph justifying the verdict>"',
    '}',
    '',
    'Write `body` as markdown that passes a docs linter: a blank line before every list (also right after a bold lead-in line), and blank lines around headings and code fences.',
    '',
    'Verdict rules:',
    '- invalid = not reproducible / not this product / user error. Be conservative — when unsure, prefer bug.',
    '- duplicate = same symptom as an existing backlog item (set duplicate_of to its id).',
    '- bug = a real defect with a localized fix.',
    '- bug_prd_scale = a real defect whose fix clearly spans multiple surfaces, needs design decisions,'
      + ' or touches schema/architecture. A bug is NEVER reclassified as a feature just for being big.',
    '- feature / task = a genuine new request (not a defect).',
    '',
    'Propose only. The dashboard files the backlog item after the owner decides. Never write to docs/,'
      + ' never touch git — your ONLY output is the proposal JSON file.',
  ].join('\n');
}

// ─── router ──────────────────────────────────────────────────────────────────

function createSupportRouter(config, {
  runOneShotFn = defaultRunOneShot,
  getOneShotStatusFn = defaultGetOneShotStatus,
  runSourcedTriageFn = runSourcedTriage,
  excludeFromBackupFn = excludeFromBackup,
} = {}) {
  const router = express.Router();
  const projectRoot = config.projectRoot;
  const docsPath = config.docs_path || './docs';

  // reportId → oneshot runId for an in-flight triage. Lost on restart, which the
  // status endpoint tolerates by falling back to on-disk proposal.json presence.
  const triageRunByReport = new Map();
  // Sourced reports being triaged by this process. One at a time per project.
  const sourcedRuns = new Set();
  // Reports whose decision is being filed; deleting one would break the filing.
  const deciding = new Set();

  const supportDir = path.join(projectRoot, '.build-studio', 'support');
  const triageCopyDir = path.join(supportDir, 'triage-attachments');
  const ownerOnlyBase = path.join(BUILD_STUDIO_DIR, 'support-owner-only',
    crypto.createHash('sha256').update(projectRoot).digest('hex').slice(0, 16));

  function reportsDir() {
    return path.join(projectRoot, '.build-studio', 'support', 'reports');
  }

  // Resolve <reportsDir>/<id>, guarding against traversal via a crafted id.
  function resolveReportDir(id) {
    const base = reportsDir();
    return assertInside(id, base); // throws FORBIDDEN if id escapes base
  }

  function readReport(reportDir) {
    return parseReport(fs.readFileSync(path.join(reportDir, 'report.md'), 'utf8'));
  }
  function writeReport(reportDir, report) {
    // Replaced whole: a half-written file would lose the report's source.
    const file = path.join(reportDir, 'report.md');
    fs.writeFileSync(`${file}.tmp`, serializeReport(report));
    fs.renameSync(`${file}.tmp`, file);
  }

  // { last, sources: [{ app, id }] }. An unreadable file is an error, not an
  // empty list: forgetting it would bring deleted reports back.
  function readDeleted() {
    const file = path.join(supportDir, 'deleted.json');
    if (!fs.existsSync(file)) return { last: 0, sources: [] };
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  }
  function rememberDeleted(id, source) {
    const deleted = readDeleted();
    deleted.last = Math.max(deleted.last, parseInt(id.slice(4), 10));
    if (source && !deleted.sources.some(s => sameSource(s, source))) {
      deleted.sources.push({ app: source.app, id: source.id });
    }
    const file = path.join(supportDir, 'deleted.json');
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(deleted, null, 2));
    fs.renameSync(`${file}.tmp`, file);
  }

  // Removes what is left of every report renamed for deletion, its folder last,
  // so an interrupted removal is found again and finished.
  function removeDeleted() {
    const dir = reportsDir();
    if (!fs.existsSync(dir)) return;
    const logDir = path.join(projectRoot, 'tmp', 'oneshot');
    for (const folder of fs.readdirSync(dir).filter(f => f.startsWith('.deleted-'))) {
      const id = folder.slice('.deleted-'.length);
      if (!isValidReportId(id)) continue;
      fs.rmSync(path.join(ownerOnlyBase, id), { recursive: true, force: true });
      // The agent log of a report without a source; a sourced one has none.
      for (const f of fs.existsSync(logDir) ? fs.readdirSync(logDir) : []) {
        if (f.startsWith(`oneshot-support-triage-${id}-`)) fs.rmSync(path.join(logDir, f), { force: true });
      }
      fs.rmSync(path.join(dir, folder), { recursive: true, force: true });
    }
  }

  function sameSource(a, b) { return !!a && a.app === b.app && a.id === b.id; }

  function reportIds() {
    const dir = reportsDir();
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).filter(f => isValidReportId(f) && fs.existsSync(path.join(dir, f, 'report.md')));
  }

  function findBySource(source) {
    return reportIds().find(id => sameSource(readReport(path.join(reportsDir(), id)).source, source)) || null;
  }

  // A sourced triage lives in this process. After a restart nothing will finish
  // it, so the report goes back to `new`, where it can be started again.
  function settleSourced(id) {
    const reportDir = path.join(reportsDir(), id);
    const report = readReport(reportDir);
    if (report.source && report.status === 'triaging' && !sourcedRuns.has(id)) {
      report.status = 'new';
      report.triage_error = 'interrupted';
      writeReport(reportDir, report);
    }
  }

  // The report's folder for a request, or null once an error has been answered.
  function requireReport(req, res) {
    const id = req.params.id;
    if (!isValidReportId(id)) {
      res.status(400).json({ error: 'invalid report id', code: 'invalid-request' });
      return null;
    }
    const reportDir = resolveReportDir(id);
    if (!fs.existsSync(path.join(reportDir, 'report.md'))) {
      res.status(404).json({ error: 'report not found', code: 'report-not-found' });
      return null;
    }
    return reportDir;
  }

  function nextReportId() {
    const dir = reportsDir();
    // Never a deleted report's id: the calling application still holds it.
    let max = readDeleted().last;
    if (fs.existsSync(dir)) {
      for (const f of fs.readdirSync(dir)) {
        const m = f.match(/^RPT-(\d{3,})$/);
        if (m) max = Math.max(max, parseInt(m[1], 10));
      }
    }
    return `RPT-${String(max + 1).padStart(3, '0')}`;
  }

  function attachmentNames(reportDir) {
    const attDir = path.join(reportDir, 'attachments');
    if (!fs.existsSync(attDir)) return [];
    return fs.readdirSync(attDir).filter(Boolean);
  }

  function ownerOnlyNames(id) {
    const dir = path.join(ownerOnlyBase, id);
    return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  }

  // Build the API-facing summary of a report (frontmatter + excerpt + attachment
  // names + proposal verdict + linked backlog item's live status).
  function summarizeReport(id) {
    const reportDir = path.join(reportsDir(), id);
    const report = readReport(reportDir);
    const proposal = report.decision || null;
    let linkedItemStatus = null;
    if (report.linked_item && isValidId(report.linked_item)) {
      try {
        const it = readItem(projectRoot, docsPath, report.linked_item);
        if (it) linkedItemStatus = it.status || null;
      } catch { /* linked item unreadable — leave null */ }
    }
    return {
      id: report.id,
      created: report.created || null,
      status: report.status || 'new',
      excerpt: (report.body || '').slice(0, 280),
      attachments: attachmentNames(reportDir),
      owner_only_attachments: ownerOnlyNames(id),
      source: report.source || null,
      // The owner decides on a stranger's report, so the tab shows all of it.
      ...(report.source ? { text: report.body || '' } : {}),
      triage_error: report.triage_error || null,
      closed_by_owner: report.closed_by_owner === true,
      verdict: proposal ? proposal.verdict : null,
      proposal,
      linked_item: report.linked_item || null,
      linkedItemStatus,
    };
  }

  // What GET /support/reports/:id promises other applications. Fields only,
  // never the text or the proposal.
  function contractReport(id) {
    const r = summarizeReport(id);
    return {
      id: r.id,
      created: r.created,
      status: r.status,
      verdict: r.verdict,
      linked_item: r.linked_item,
      linkedItemStatus: r.linkedItemStatus,
      triage_error: r.triage_error,
      source: r.source,
    };
  }

  // ─── sourced triage ──────────────────────────────────────────────────────────

  function itemExists(itemId) {
    if (!isValidId(itemId)) return false;
    try { return !!readItem(projectRoot, docsPath, itemId); } catch { return false; }
  }

  function startSourcedTriage(id, report, attachmentPaths) {
    const reportDir = path.join(reportsDir(), id);
    const agentDefaults = config.agent_defaults || {};
    // The agent is denied every report, those handed in while it works included.
    // What it may see of this one is copied to a folder of its own for the run.
    // Named here, never by the caller: a file called CLAUDE.md would be loaded as
    // instructions, and a name is text from outside.
    const copies = attachmentPaths.map((f, i) => {
      const ext = path.extname(f).toLowerCase();
      return path.join(triageCopyDir, `attachment-${i + 1}${TRIAGE_COPY_EXTENSIONS.includes(ext) ? ext : '.txt'}`);
    });
    fs.rmSync(triageCopyDir, { recursive: true, force: true });
    if (attachmentPaths.length) {
      fs.mkdirSync(triageCopyDir, { recursive: true, mode: 0o700 });
      excludeFromBackupFn(triageCopyDir);
      attachmentPaths.forEach((f, i) => fs.copyFileSync(f, copies[i]));
    }
    report.status = 'triaging';
    report.decision = null;
    report.triage_error = null;
    writeReport(reportDir, report);
    sourcedRuns.add(id);

    const finish = (change) => {
      sourcedRuns.delete(id);
      fs.rmSync(triageCopyDir, { recursive: true, force: true });
      const current = readReport(reportDir);
      Object.assign(current, change);
      writeReport(reportDir, current);
    };
    Promise.resolve()
      .then(() => runSourcedTriageFn({
        projectRoot,
        prompt: composePrompt({ reportId: id, reportText: report.body, attachmentPaths: copies, ownerNote: report.owner_note }),
        model: agentDefaults.model,
        unsetApiKey: agentDefaults.unset_api_key === true,
        denyRead: ['./.build-studio/support/reports/**', './.build-studio/support/deleted.json'],
        timeoutMs: SUPPORT_TRIAGE_MAX_DURATION_MS,
      }))
      .then(raw => validateProposal(raw, { itemExists }))
      .then(
        proposal => finish({ status: 'proposed', decision: proposal }),
        err => finish({ status: 'new', triage_error: err.code || 'agent-failed' }),
      )
      .catch(err => console.warn(`[support] could not save the triage result of ${id}: ${err.code || err.name}`));
  }

  // ─── materialization (server-written; the agent never writes items) ──────────

  /**
   * Add `<newId>` as a marker line to the backlog index's BACKLOG section.
   * `bucket === 'bugs'` files it under the "Bugs — fix next" heading (created
   * right after BACKLOG-START if absent); otherwise it goes under the first
   * existing (non-Bugs) release heading, or a new "Unscheduled" heading.
   */
  function addMarkerLine(newId, bucket) {
    const groups = readBacklogGroups(projectRoot, docsPath);
    if (bucket === 'bugs') {
      let g = groups.find(x => x.release === BUGS_HEADING);
      if (!g) { g = { release: BUGS_HEADING, items: [] }; groups.unshift(g); }
      g.items.push(newId);
    } else {
      let g = groups.find(x => x.release !== BUGS_HEADING);
      if (!g) { g = { release: UNSCHEDULED_HEADING, items: [] }; groups.push(g); }
      g.items.push(newId);
    }
    writeBacklogSection(projectRoot, docsPath, groups);
  }

  // Create the backlog item file + its marker line from an accepted proposal.
  function materializeItem(report, proposal) {
    const prefix = deriveItemPrefix(projectRoot, docsPath, config);
    const newId = nextItemId(projectRoot, docsPath, prefix);
    const isBug = proposal.verdict === 'bug' || proposal.verdict === 'bug_prd_scale';
    const type = isBug ? 'Bug' : (proposal.verdict === 'feature' ? 'Feature' : 'Task');

    let body = String(proposal.body || '').trim();
    if (proposal.verdict === 'bug_prd_scale') {
      body += '\n\n## Routing\n\nPRD-scale — the fix spans multiple surfaces or needs design decisions.'
        + ' Draft a PRD before implementing.';
    }
    body += `\n\n_Filed from support report ${report.id}._`;
    // Agents put lists straight under bold lead-ins; a project that lints docs in
    // pre-commit then refuses the auto-commit (fazon FAZ-382). See markdown-tidy.js.
    body = tidyMarkdown(body);

    const item = {
      id: newId,
      title: String(proposal.title || '(untitled)').trim(),
      type,
      status: 'Backlog',
      created: new Date().toISOString().slice(0, 10),
      reported_via: report.id,
      body,
    };
    if (proposal.severity === 'critical' || proposal.severity === 'normal') item.severity = proposal.severity;
    if (proposal.role) item.role = String(proposal.role);

    writeItem(projectRoot, docsPath, item);
    addMarkerLine(newId, isBug ? 'bugs' : 'other');
    return newId;
  }

  /**
   * Auto-commit a filed item + its backlog-index marker line so the owner
   * never has to commit filings manually (owner decision 2026-07-17,
   * `support.auto_commit`, default on). Commits land on WHATEVER branch is
   * checked out — during an execution run that is the feature branch, which
   * merges to main with the PRD; the report itself lives branch-independent
   * in .build-studio/support/. The pathspec-scoped commit never sweeps
   * concurrent agent work, and a failed commit NEVER fails the filing — the
   * files stay in the tree and the report carries a visible note instead.
   */
  async function autoCommitFiling(report, newId) {
    const enabled = !(config.support && config.support.auto_commit === false);
    if (!enabled || !newId || !fs.existsSync(path.join(projectRoot, '.git'))) return;
    const paths = [
      path.relative(projectRoot, path.join(projectRoot, docsPath || 'docs', 'backlog', `${newId}.md`)),
      path.relative(projectRoot, backlogIndexPath(projectRoot, docsPath)),
    ];
    const result = await scopedCommit(projectRoot, paths, `chore(support): file ${newId} (from ${report.id})`);
    if (result.committed) {
      report.filed_commit = result.sha || 'concurrent';
    } else {
      report.body = appendNote(report.body, `Filed as ${newId} but NOT committed — ${result.reason}. Commit docs/backlog/${newId}.md + ${path.relative(projectRoot, backlogIndexPath(projectRoot, docsPath))} manually.`);
    }
  }

  // Apply a completed triage run's proposal.json to the report. `bug` verdicts
  // are filed immediately; everything else parks in `proposed` for a decision.
  async function applyProposal(id) {
    const reportDir = path.join(reportsDir(), id);
    const report = readReport(reportDir);
    let proposal = null;
    try {
      proposal = JSON.parse(fs.readFileSync(path.join(reportDir, 'proposal.json'), 'utf8'));
    } catch { /* handled below */ }
    // An unknown verdict would otherwise park the report in `proposed`, where the
    // decision endpoint 409s (no valid proposal) and re-triage 409s (not `new`) —
    // a dead-end. Treat it like an unreadable proposal: back to `new`, re-run.
    if (!proposal || typeof proposal !== 'object' || !VERDICTS.has(proposal.verdict)) {
      report.status = 'new';
      report.body = appendNote(report.body, 'Triage produced an invalid proposal.json — re-run triage.');
      writeReport(reportDir, report);
      triageRunByReport.delete(id);
      return summarizeReport(id);
    }
    report.decision = proposal;
    if (proposal.verdict === 'bug') {
      try {
        report.linked_item = materializeItem(report, proposal);
        report.status = 'filed';
        writeReport(reportDir, report); // before the await — see the decision route
        await autoCommitFiling(report, report.linked_item);
      } catch (e) {
        // Filing failed (e.g. no backlog-index markers) — surface the proposal
        // so the owner can act rather than losing the triage.
        report.status = 'proposed';
        report.body = appendNote(report.body, `Auto-file failed: ${e.message}`);
      }
    } else {
      report.status = 'proposed';
    }
    writeReport(reportDir, report);
    triageRunByReport.delete(id);
    return summarizeReport(id);
  }

  // ─── POST /support/reports — create a report (route-level 40mb json parser) ───
  router.post('/support/reports', express.json({ limit: '40mb' }), (req, res) => {
    const body = req.body || {};
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    if (!text) return res.status(400).json({ error: 'text is required', code: 'invalid-request' });

    // Any `source` at all must be valid. Taking a malformed one for "none" would
    // give a stranger's text to the owner's triage agent, which has every tool.
    const source = 'source' in body ? body.source : null;
    if ('source' in body) {
      if (!source || typeof source.app !== 'string' || !SOURCE_APP_RE.test(source.app)
        || typeof source.id !== 'string' || !SOURCE_ID_RE.test(source.id)) {
        return res.status(400).json({ error: 'source must be { app, id }', code: 'invalid-request' });
      }
      if (text.length > MAX_SOURCED_TEXT_CHARS) {
        return res.status(400).json({ error: `text exceeds ${MAX_SOURCED_TEXT_CHARS} characters`, code: 'invalid-request' });
      }
    }

    const badAttachments = (error) => res.status(400).json({ error, code: 'invalid-request' });
    if (source && body.attachments !== undefined && !Array.isArray(body.attachments)) {
      return badAttachments('attachments must be an array');
    }
    const attachments = Array.isArray(body.attachments) ? body.attachments : [];
    const names = new Set();
    const decoded = [];
    let total = 0;
    for (const a of attachments) {
      if (!a || typeof a.name !== 'string' || typeof a.base64 !== 'string') {
        return res.status(400).json({ error: 'each attachment must be { name, base64 }', code: 'invalid-request' });
      }
      // Never guess at this one: a misread value would show the agent a private image.
      if (a.ai !== undefined && typeof a.ai !== 'boolean') {
        return res.status(400).json({ error: 'attachment.ai must be a boolean', code: 'invalid-request' });
      }
      const buf = Buffer.from(a.base64, 'base64');
      total += buf.length;
      const name = path.basename(a.name);
      const usable = name && name !== '.' && name !== '..';
      if (source) {
        // The caller was promised that a report is stored whole.
        if (!usable) return badAttachments('an attachment has no usable name');
        if (!/^[A-Za-z0-9+/]*={0,2}$/.test(a.base64)) return badAttachments('an attachment is not base64');
        const key = name.normalize('NFC').toLowerCase();
        if (names.has(key)) return badAttachments('two attachments have the same name');
        names.add(key);
      }
      if (!usable) continue;
      decoded.push({ name, buf, ownerOnly: a.ai === false });
    }
    if (total > MAX_ATTACHMENTS_BYTES) {
      return res.status(413).json({ error: `attachments exceed the ${MAX_ATTACHMENTS_BYTES}-byte limit`, code: 'too-large' });
    }

    try {
      if (source) {
        if (readDeleted().sources.some(s => sameSource(s, source))) {
          return res.status(410).json({ error: 'this report was deleted', code: 'report-deleted' });
        }
        const existing = findBySource(source);
        if (existing) return res.status(200).json({ report: summarizeReport(existing) });
      }

      const dir = reportsDir();
      fs.mkdirSync(dir, { recursive: true });
      const id = nextReportId();
      // Written beside the reports and renamed into place, so an interrupted
      // request never leaves a report without its attachments: a repeat with
      // the same source would find it and add nothing.
      const partial = path.join(dir, `.partial-${id}`);
      const ownerOnlyDir = path.join(ownerOnlyBase, id);
      const save = (folder, files) => {
        fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
        for (const f of files) fs.writeFileSync(assertInside(f.name, folder), f.buf);
      };
      fs.rmSync(partial, { recursive: true, force: true });
      fs.rmSync(ownerOnlyDir, { recursive: true, force: true });
      try {
        fs.mkdirSync(partial);
        const ownerOnly = decoded.filter(d => d.ownerOnly);
        if (ownerOnly.length) fs.mkdirSync(ownerOnlyDir, { recursive: true, mode: 0o700 });
        if (source) {
          try {
            excludeFromBackupFn(partial);
            if (ownerOnly.length) excludeFromBackupFn(ownerOnlyDir);
          } catch {
            const err = new Error('the report could not be kept out of Time Machine, so it was not saved');
            err.code = 'backup-exclusion-failed';
            throw err;
          }
        }
        if (ownerOnly.length) save(ownerOnlyDir, ownerOnly);
        const forAgent = decoded.filter(d => !d.ownerOnly);
        if (forAgent.length) save(path.join(partial, 'attachments'), forAgent);
        writeReport(partial, {
          id,
          created: new Date().toISOString(),
          status: 'new',
          decision: null,
          linked_item: null,
          ...(source ? { source: { app: source.app, id: source.id } } : {}),
          body: text,
        });
        fs.renameSync(partial, path.join(dir, id));
      } catch (err) {
        fs.rmSync(partial, { recursive: true, force: true });
        fs.rmSync(ownerOnlyDir, { recursive: true, force: true });
        throw err;
      }
      res.status(201).json({ report: summarizeReport(id) });
    } catch (err) {
      if (err.code === 'backup-exclusion-failed') return res.status(503).json({ error: err.message, code: err.code });
      res.status(500).json({ error: err.message, code: 'internal' });
    }
  });

  // ─── GET /support/reports — list, newest first ───────────────────────────────
  router.get('/support/reports', (req, res) => {
    try {
      const ids = reportIds()
        .sort((a, b) => parseInt(b.slice(4), 10) - parseInt(a.slice(4), 10));
      ids.forEach(settleSourced);
      res.json({ reports: ids.map(summarizeReport) });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ─── GET /support/reports/:id — one report's state, for other applications ───
  router.get('/support/reports/:id', (req, res) => {
    try {
      if (!requireReport(req, res)) return;
      settleSourced(req.params.id);
      res.json({ report: contractReport(req.params.id) });
    } catch (err) {
      res.status(500).json({ error: err.message, code: 'internal' });
    }
  });

  // ─── DELETE /support/reports/:id — the text, attachments and proposal ────────
  // A filed backlog item stays. The id is remembered first, so an interrupted
  // delete is finished by the caller's repeat and never lets the report back in.
  router.delete('/support/reports/:id', (req, res) => {
    try {
      removeDeleted();
      const reportDir = requireReport(req, res);
      if (!reportDir) return;
      const id = req.params.id;
      settleSourced(id);
      const report = readReport(reportDir);
      const run = triageRunByReport.has(id) ? getOneShotStatusFn(triageRunByReport.get(id)) : null;
      if (sourcedRuns.has(id) || (report.status === 'triaging' && run && run.state === 'running')) {
        return res.status(409).json({ error: 'triage is running', code: 'triage-running' });
      }
      if (deciding.has(id)) {
        return res.status(409).json({ error: 'the decision is being filed', code: 'decision-running' });
      }
      rememberDeleted(id, report.source);
      triageRunByReport.delete(id);
      fs.renameSync(reportDir, path.join(reportsDir(), `.deleted-${id}`));
      removeDeleted();
      res.json({ deleted: true, id });
    } catch (err) {
      res.status(500).json({ error: err.message, code: 'internal' });
    }
  });

  // ─── GET /support/reports/:id/attachments/:name — for the Support tab ────────
  // The bytes are a stranger's. Only real images are shown, by content and not by
  // name; anything else downloads, so nothing can run on this server's origin.
  router.get('/support/reports/:id/attachments/:name', (req, res) => {
    try {
      const reportDir = requireReport(req, res);
      if (!reportDir) return;
      const { id, name } = req.params;
      const folder = ownerOnlyNames(id).includes(name) ? path.join(ownerOnlyBase, id)
        : attachmentNames(reportDir).includes(name) ? path.join(reportDir, 'attachments') : null;
      if (!folder) return res.status(404).json({ error: 'attachment not found' });
      const buf = fs.readFileSync(assertInside(name, folder));
      const type = imageType(buf);
      res.set({
        'Content-Type': type || 'application/octet-stream',
        'Content-Disposition': type ? 'inline' : 'attachment',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'Cross-Origin-Resource-Policy': 'same-site',
        'Cache-Control': 'no-store',
      });
      res.end(buf);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ─── POST /support/reports/:id/triage — launch the propose-only triage agent ──
  router.post('/support/reports/:id/triage', (req, res) => {
    const reportDir = requireReport(req, res);
    if (!reportDir) return;
    const id = req.params.id;

    settleSourced(id);
    const report = readReport(reportDir);
    if (report.status === 'triaging') {
      return res.status(409).json({ error: 'triage already in progress', code: 'triage-running' });
    }
    if (report.status !== 'new') {
      return res.status(409).json({ error: `cannot triage a report in status "${report.status}"`, code: 'not-new' });
    }

    const attDir = path.join(reportDir, 'attachments');
    const attachmentPaths = fs.existsSync(attDir)
      ? fs.readdirSync(attDir).map(f => path.join(attDir, f))
      : [];

    if (report.source) {
      if (sourcedRuns.size) {
        return res.status(409).json({ error: 'another report is being triaged', code: 'triage-busy' });
      }
      try { startSourcedTriage(id, report, attachmentPaths); }
      catch (err) { return res.status(500).json({ error: err.message, code: 'internal' }); }
      return res.json({ report: summarizeReport(id) });
    }

    const proposalFile = path.join(reportDir, 'proposal.json');
    try { fs.unlinkSync(proposalFile); } catch { /* no stale proposal */ }

    const prompt = composeTriagePrompt({ reportId: id, reportText: report.body, attachmentPaths, proposalFile });
    let result;
    try {
      result = runOneShotFn({
        projectRoot,
        prompt,
        label: `support-triage-${id}`,
        maxDurationMs: SUPPORT_TRIAGE_MAX_DURATION_MS,
        agentDefaults: config.agent_defaults,
      });
    } catch (e) {
      if (e.code === 'CONFLICT') return res.status(409).json({ error: e.message, code: 'triage-busy' });
      return res.status(500).json({ error: e.message });
    }

    report.status = 'triaging';
    report.decision = null;
    writeReport(reportDir, report);
    triageRunByReport.set(id, result.runId);
    res.json({ runId: result.runId, sessionName: result.sessionName, report: summarizeReport(id) });
  });

  // ─── GET /support/reports/:id/triage/status — poll the triage run ────────────
  router.get('/support/reports/:id/triage/status', async (req, res) => {
    const reportDir = requireReport(req, res);
    if (!reportDir) return;
    const id = req.params.id;

    settleSourced(id);
    const report = readReport(reportDir);

    // Terminal / non-triaging states — nothing to poll, just echo current state.
    if (report.status !== 'triaging') {
      const terminalComplete = report.status === 'proposed' || report.status === 'filed';
      return res.json({ state: terminalComplete ? 'complete' : report.status, report: summarizeReport(id) });
    }

    if (report.source) return res.json({ state: 'running', report: summarizeReport(id) });

    const proposalExists = fs.existsSync(path.join(reportDir, 'proposal.json'));
    if (proposalExists) {
      return res.json({ state: 'complete', report: await applyProposal(id) });
    }

    const runId = triageRunByReport.get(id);
    const runStatus = runId ? getOneShotStatusFn(runId) : null;

    if (runStatus && runStatus.state === 'running') {
      return res.json({ state: 'running', report: summarizeReport(id) });
    }

    if (!runStatus) {
      // Run unknown (e.g. server restart) and no proposal on disk — revert to
      // `new` so the owner can re-trigger triage.
      report.status = 'new';
      writeReport(reportDir, report);
      return res.json({ state: 'idle', report: summarizeReport(id) });
    }

    // Run finished/errored without writing a proposal — treat as a failed triage.
    report.status = 'new';
    report.body = appendNote(report.body, `Triage did not complete (${runStatus.state}) — re-run triage.`);
    writeReport(reportDir, report);
    triageRunByReport.delete(id);
    res.json({ state: runStatus.state, error: runStatus.stderr || runStatus.state, report: summarizeReport(id) });
  });

  // ─── POST /support/reports/:id/decision — accept/reject a proposed report ─────
  router.post('/support/reports/:id/decision', async (req, res) => {
    const reportDir = requireReport(req, res);
    if (!reportDir) return;
    const id = req.params.id;

    const body = req.body || {};
    if (typeof body.accept !== 'boolean') {
      return res.status(400).json({ error: 'body.accept (boolean) is required' });
    }
    const note = typeof body.note === 'string' ? body.note.trim() : '';
    if (body.close !== undefined && typeof body.close !== 'boolean') {
      return res.status(400).json({ error: 'body.close must be a boolean' });
    }

    const report = readReport(reportDir);
    if (report.status !== 'proposed') {
      return res.status(409).json({ error: `report is not awaiting a decision (status "${report.status}")` });
    }
    const proposal = report.decision;
    if (!proposal || !VERDICTS.has(proposal.verdict)) {
      return res.status(409).json({ error: 'report has no valid proposal to decide on' });
    }
    if (proposal.verdict === 'bug' && !report.source) {
      return res.status(409).json({ error: 'bug verdicts are filed automatically — no decision needed' });
    }

    // Rejecting a sourced report: close it for good, or back to `new` for another
    // triage. The note is kept apart from the text, which is not the owner's.
    if (!body.accept && report.source) {
      if (body.close) {
        report.status = 'rejected';
        report.closed_by_owner = true;
      } else {
        report.status = 'new';
        report.decision = null;
      }
      report.owner_note = note || null;
      writeReport(reportDir, report);
      return res.json({ report: summarizeReport(id) });
    }

    // Reject → back to `new` with the note appended, so the owner can edit or re-triage.
    if (!body.accept) {
      report.status = 'new';
      report.decision = null;
      report.body = appendNote(report.body, `Proposal rejected${note ? `: ${note}` : ''}. Re-triage or edit the report.`);
      writeReport(reportDir, report);
      return res.json({ report: summarizeReport(id) });
    }

    // Accept.
    deciding.add(id);
    try {
      if (proposal.verdict === 'duplicate') {
        report.status = 'dismissed';
        report.linked_item = isValidId(proposal.duplicate_of) ? proposal.duplicate_of : null;
        if (note) report.body = appendNote(report.body, `Dismissed as duplicate: ${note}`);
      } else if (proposal.verdict === 'invalid') {
        report.status = 'rejected';
        if (note) report.body = appendNote(report.body, `Marked invalid: ${note}`);
      } else {
        // feature | task | bug_prd_scale (and a sourced bug) → file a backlog item.
        report.linked_item = materializeItem(report, proposal);
        report.status = 'filed';
        if (note) report.body = appendNote(report.body, `Filed: ${note}`);
        // Persist 'filed' BEFORE awaiting the commit. The commit runs the
        // project's pre-commit hook and can take seconds; while the report
        // still read 'proposed', a second click on Accept passed the status
        // check and filed the item again (fazon FAZ-383/384, 2026-09-30).
        writeReport(reportDir, report);
        await autoCommitFiling(report, report.linked_item);
      }
    } catch (e) {
      return res.status(500).json({ error: `Could not apply decision: ${e.message}` });
    } finally {
      deciding.delete(id);
    }
    writeReport(reportDir, report);
    res.json({ report: summarizeReport(id) });
  });

  // A body the JSON parser refused, in the shape every other error has.
  router.use('/support', (err, req, res, next) => {
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'request too large', code: 'too-large' });
    if (err.status === 400) return res.status(400).json({ error: 'request is not valid JSON', code: 'invalid-request' });
    next(err);
  });

  // Finish what a restart interrupted.
  try {
    removeDeleted();
    fs.rmSync(triageCopyDir, { recursive: true, force: true });
  } catch (err) {
    console.warn(`[support] could not finish an interrupted clean-up: ${err.code || err.name}`);
  }

  return router;
}

module.exports = {
  createSupportRouter,
  composeTriagePrompt,
  deriveItemPrefix,
  prefixFromName,
  parseReport,
  serializeReport,
};
