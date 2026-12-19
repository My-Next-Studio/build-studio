// Local Express router — not a Vercel Function or Vercel Workflow step.
// Intentional: uses CommonJS require, fs writes to local disk, setTimeout for polling.
const express = require('express');
const fs = require('fs');
const path = require('path');
const { stripAnsi, renderPipePaneLog } = require('../tmux');
const opencodeTelemetry = require('../opencode-telemetry');
const codexTelemetry = require('../codex-telemetry');
const heavyGate = require('../heavy-gate');
const tokenPricing = require('../token-pricing');
const obsidianWorklog = require('../obsidian-worklog');
const agentScorecard = require('../agent-scorecard');
const { transitionFeaturesForPRD, refreshBacklogIndex, readBacklogGroups, BACKLOG_INDEX_FILE, readItem, isValidId, writeItem } = require('../backlog');
const { deriveNeedsAttention } = require('../needs-attention');
const { DEFAULT_MAX_REVIEW_ROUNDS } = require('../config');
const agentRecovery = require('../agent-recovery');
const agentRelaunch = require('../agent-relaunch');
const uitestScope = require('../uitest-scope');
const devPorts = require('../dev-ports');
const runEmulators = require('../run-emulators');
const agentBrowsers = require('../agent-browsers');
const { targetLive } = require('../interactive-session');
const suiteScope = require('../suite-scope');
const learningScope = require('../learning-scope');
const limitBlock = require('../limit-block');
const memoryGuard = require('../memory-guard');
const transcriptRecovery = require('../transcript-recovery');
const exitRecovery = require('../exit-recovery');
const agentSkills = require('../agent-skills');
const gateBlocked = require('../gate-blocked');
const decisionPoints = require('../decision-points');
const kickoffInterview = require('../kickoff-interview');
const kickoffPrompts = require('../kickoff-prompts');
const { inputsGuide } = require('../kickoff-inputs');
const { stackDecision } = require('../adr-status');
const learningsArchive = require('../learnings-archive');
const { scopedCommit } = require('../scoped-commit');
const qaSuite = require('../qa-suite-run');
const { reconcilePrdPath } = require('../prd-path');
const { resolveScreenshotCommand, qaScreenshotInstructions, builderScreenshotInstructions } = require('../screenshot-tool');
const { killWindowSafely } = require('../tmux');
const { extractOwnerAction } = require('../owner-action');
const { suggestBuilderRole, parseBuilderRoleHint } = require('../builder-role-hint');
const { gitMergeNoFf, gitMergeSyncOrAbort, createMergeLock } = require('../git-merge');
const mergeGateFix = require('../merge-gate-fix');
const gateAck = require('../gate-ack');
const gateAutoReview = require('../gate-auto-review');
const claudeUsage = require('../claude-usage');
const runCostLib = require('../run-cost');
const owned = require('../owned-execution');
const { syncAgentSkillLinks } = require('../agent-skill-links');
const { extractFixPlan, checkFeedbackContract, rejectionOutcome, MAX_REJECTIONS } = require('../plan-contract');
const { assertInside } = require('../path-guard');
const { commitScorecard } = require('../scorecard-commit');
const { commitDocsSync } = require('../workflow-docs-commit');
const lean = require('../lean-execution');
const suiteGuardrail = require('../suite-guardrail');
const uncommittedWork = require('../uncommitted-work');
const { itemsFiledOnBranch } = require('../filed-on-branch');
const qaUnchangedLib = require('../qa-unchanged');
const qaOwnerNotes = require('../qa-owner-notes');
const awaitingOwner = require('../awaiting-owner');
const { PREPARATION_OWNER_STEPS } = awaitingOwner;
const jsTestScope = require('../js-test-scope');
const workQueue = require('../work-queue');
const savedOwnerChecks = require('../saved-owner-checks');
const { ensureIgnoreRule } = require('../ignore-rule');
const docBudget = require('../doc-budget');
const { subagentUsage, withSubagents } = require('../subagent-usage');

// Which E2E specs a step runs, and the failure cap on every E2E run.
const e2eScopeLib = require('../e2e-scope');

// Common instruction fragments injected into all agent prompts.
// Placeholders {{CONTEXT_BUDGET}} and {{SOFT_THRESHOLD}} are replaced
// per-agent in launchWorkflowAgents based on the resolved model's
// context window (200K default, 1M for `[1m]` models, ~258K for Codex).
const EFFICIENCY_INSTRUCTIONS = `

## CONTEXT BUDGET — READ THIS

You have a context window of {{CONTEXT_BUDGET}}. Be efficient:
1. Execute your primary task FIRST — don't explore the codebase extensively before acting
2. Report feedback as soon as you have results — don't keep investigating
3. If you need to read files, read only what's necessary for your task
4. Do NOT attempt to fix issues outside your assigned scope
5. If you're stuck or unsure, report what you know and stop — don't burn context exploring`;

// Fix-execution agents are doing root-cause investigation by definition —
// they're called BECAUSE QA / review found a bug that requires diagnosis.
// The standard EFFICIENCY_INSTRUCTIONS' "don't explore extensively" and
// "if stuck, stop" rules fight against legitimate debugging. This variant
// permits investigation but keeps scope discipline + the soft compaction
// threshold. Observed failure (example-ios PRD-009 fix-1, 2026-05-23): agent
// found a real reactive-binding bug behind a test failure but was nudged
// by the standard rules toward shipping a partial-symptom fix.
const FIX_EXECUTION_EFFICIENCY_INSTRUCTIONS = `

## FIX-TASK CONTEXT BUDGET — READ THIS

You have {{CONTEXT_BUDGET}}. Fix tasks involve investigation — that's why this is a separate step from initial implementation. Don't rush a fix that requires understanding the bug.

1. **Investigation is expected.** Read enough to understand WHY the test fails, not just patch the symptom. A failing identifier check often hides a reactive-binding, seam fixture, or observer-notification bug behind it. Trace the data path.
2. **Trust your diagnostic instincts.** If a test passes after your initial fix but other related tests now fail differently, you patched a symptom — not the cause. Keep going.
3. **Stay within the assigned scope.** If your investigation reveals a deeper bug outside this fix task's scope, document it in your feedback as an Action Item for fix_plan — do NOT expand the current task to fix everything you find.
4. **Commit incrementally** as you make verified progress. Compaction won't lose committed work — uncommitted investigation IS at risk.
5. **At >{{SOFT_THRESHOLD}} consumed without a complete fix**, stop and POST your investigation findings as Action Items rather than burning more context. fix_plan will reassign with a fresh context budget plus your findings as a hint.

## ITERATION DISCIPLINE — DON'T SPIRAL

6. **Scope every test run to the failure.** While iterating, run ONLY the failing test(s) via \`-only-testing:Target/Class[/method]\` — NEVER the full \`xcodebuild test\` / whole suite. A full iOS suite run costs minutes per cycle; qa_validation re-runs the whole suite once at the end. Repeated full-suite runs are the #1 cause of fix-step time + context blowups.
7. **Cap attempts, then escalate.** If the SAME test still fails after ~3 focused attempts, STOP. Post your diagnosis + the specific recommended fix as Action Items (for fix_plan / human triage) instead of trying a 4th. A 4th+ attempt on the same failure rarely converges — escalating with a clear hypothesis is faster than spiralling.
8. **Screenshot / PR-evidence failures = check the FIXTURE first.** A blank, empty, or wrong-data capture almost always means the test didn't seed the state it asserts on (no open phase, empty store, missing record). Fix the test's data-seeding/setup. Do NOT modify production code to make a screenshot pass — that risks changing real behaviour to satisfy an evidence artifact.
9. **Leave no debug cruft.** If you add temporary logging/probes (NSLog, print, etc.) to diagnose, REMOVE them before reporting. Never commit debug code.`;

/**
 * Resolve the context budget LABEL for a model.
 *
 * Advisory only. Nothing enforces these numbers — the sole consumer interpolates
 * them into {{CONTEXT_BUDGET}}/{{SOFT_THRESHOLD}} in an agent prompt, so they
 * tell an agent how much room to assume and nothing more. There is no
 * truncation and no check against the provider's real window; an overflow
 * surfaces as a provider error, not as anything this code catches.
 *
 * Keyed on the CLI rather than the model, because that is the granularity the
 * launcher resolves. That makes the figure approximate by construction: every
 * model on a given CLI is described identically. It previously also named a
 * specific model ("Codex GPT-5.5") which drifted out of date the moment the
 * configured model changed — measured 2026-09-10, the label read GPT-5.5 while
 * the configured model was gpt-5.6-sol. Name the CONFIGURED model instead, so
 * the label cannot claim a model nobody is running.
 */
function contextBudgetFor(modelId, cli) {
  if (cli === 'codex') {
    return {
      budget: `~258K tokens${modelId ? ` (Codex, ${modelId})` : ' (Codex)'}`,
      softThreshold: '~130K tokens',
    };
  }
  if (cli === 'opencode') return { budget: '~200K tokens (varies by model — check your provider)', softThreshold: '~100K tokens' };
  if (modelId && modelId.includes('[1m]')) return { budget: '~1M tokens (1M-context tier)', softThreshold: '~500K tokens' };
  return { budget: '~200K tokens', softThreshold: '~100K tokens' };
}

const STRUCTURED_FEEDBACK_INSTRUCTIONS = `

## FEEDBACK FORMAT — MANDATORY

Use the structured format defined in AGENTS.md. Your feedback is machine-parsed.

For reviews: **Approved:** yes|no, **Blocking:** N, **Medium:** N, **Low:** N, ### Summary, ### Findings, ### Action Items
For QA: **Approved:** yes|no, **Tests passed:** N/N, **Failures:** N, ### Summary, ### Failures, ### Action Items
For fix reports: **All issues addressed:** yes|no, **Committed:** hash, ### Changes, ### Notes`;

// Appended to every prompt that tells a root-running agent (useWorktrees: false)
// to commit. Without this, an agent sitting on main may follow the default
// "branch first" git caution and strand its commit on a stray branch the
// workflow never merges (example-app PRD-031, 2026-06-09: pm_fix created
// prd-031-r1-revisions and left main without the approved PRD revision).
const COMMIT_ON_CURRENT_BRANCH = 'Commit on the currently checked-out branch — do NOT create a new branch or switch branches.';

/**
 * One DerivedData directory per RUN, reused by every agent in it.
 *
 * Isolating from the IDE's DerivedData is right and stays. What went wrong is
 * that agents invented a NEW directory name per step and per round —
 * `DerivedDataFix116Round2`, `DerivedDataReview116R3`, `DerivedDataQA116R3` —
 * because nothing told them to reuse one. Two costs, both compounding: every
 * such build is COLD (no cached modules to reuse, minutes of wall clock per
 * round), and every directory is kept forever. One iOS project reached 41 dirs
 * and 21.8 GB in-tree this way (2026-08-17).
 *
 * A per-run path keeps the IDE isolation, makes the second and later builds
 * incremental, and bounds the leftovers to one directory per run — which the
 * `--scan-projects` reaper then collects.
 */
const IOS_DERIVED_DATA_GUIDANCE = `

## BUILDING AND TESTING — REUSE THIS RUN'S DerivedData

If you run \`xcodebuild\`, pass \`-derivedDataPath ios/build/dd-{{RUN_ID}}\` — the
same path for every build in this run, whichever step or round you are in.

Do NOT invent a fresh directory name per step or per round. A new path forces a
cold build (slow) and is never cleaned up (~0.3–1.7 GB each, kept forever). Reuse
makes every build after the first incremental. Keep using this path even if a
previous agent already built there — that cache is the point.

Do NOT use the IDE's default DerivedData either; the isolation is deliberate, so
an open Xcode does not fight the agent's builds.`;

/** This run's shared DerivedData path, substituted into the guidance above. */
function iosDerivedDataGuidance(config, wf) {
  if (!config.simulator || !config.simulator.destination) return '';
  // Sanitised: the id reaches a shell command line as a path segment.
  const runId = String((wf && (wf.itemId || wf.input || wf.id)) || 'run')
    .replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 40) || 'run';
  return IOS_DERIVED_DATA_GUIDANCE.replace('{{RUN_ID}}', runId);
}

/**
 * What the goal-harness builder must run before it is done.
 *
 * The goal used to require "the COMPLETE test suite" everywhere. On a project
 * that sets qa_validation.scope=new-uitests that overrode the project's own
 * decision: QA skips the XCUITest regression (it runs periodically and before
 * a release), but the builder ran all of it, serially, before reporting. On
 * fazon FAZ-062 (2026-10-05) that was ~700 UI tests at ~16 s each, over three
 * hours of a single task, followed by QA testing the same branch again.
 *
 * So the builder follows the same scope QA does. Unit tests and every other
 * suite still run in full; only the XCUITest regression narrows to the tests
 * the branch adds or modifies (uitest-scope.js). The list cannot be precomputed
 * the way QA's is (the builder writes those tests), so it gets a command that
 * computes it from the working tree.
 * Projects without the setting keep the complete suite.
 *
 * @returns {{goalClause: string, guidance: string}}
 */
function builderTestRequirement(config, baseBranch = 'main', suites = []) {
  const scope = (config && config.qa_validation && config.qa_validation.scope) || 'full';
  // Device suites (iOS unit tests, qa_validation.path_suites) run only when the
  // branch touches their paths, as in CI (suite-scope.js).
  const deviceClause = suiteScope.goalException(suites, baseBranch);
  const deviceGuidance = suiteScope.builderGuidance(suites, baseBranch);
  // qa_validation.js_scope=changed narrows the JS suite the same way: CI runs
  // all of it, so the builder runs what its branch can affect (js-test-scope.js).
  const jsGuidance = jsTestScope.builderJsScopeGuidance(config, baseBranch);
  const jsClause = jsGuidance
    ? ', except that the JS/TS suite is scoped to the test files this branch adds or modifies plus the tests related to the source files it changes (this project sets qa_validation.js_scope=changed; CI runs the full JS suite)'
    : '';
  // The full E2E suite runs nightly, never in a workflow (lib/e2e-scope.js).
  const e2e = e2eScopeLib.builderE2eClause(config, baseBranch);
  if (scope !== 'new-uitests') {
    return {
      goalClause: `the COMPLETE test suite (including the pre-implementation tests committed before this session started) has been run and passes${deviceClause}${jsClause}${e2e.goalClause}`,
      guidance: `- The objective requires the COMPLETE test suite, not a relevant subset. Iterate on targeted tests while implementing, but the final verification run is the full suite.${deviceGuidance}${jsGuidance}${e2e.guidance}`,
    };
  }
  const unitTarget = config.qa_validation.unit_test_target || 'the unit-test target';
  return {
    goalClause: 'every unit test (including the pre-implementation tests committed before this session started) and every other non-XCUITest suite has been run in full and passes, and every XCUITest that `node "$BUILD_STUDIO_UITEST_SCOPE"` lists for this branch versus '
      + `${baseBranch} has been run and passes (the test files it adds in full; in the test files it modifies, the tests that reach the changed code); the full XCUITest regression suite is NOT required (this project sets qa_validation.scope=new-uitests, so it runs periodically and before a release)${deviceClause}${jsClause}${e2e.goalClause}`,
    // The list is computed by uitest-scope.js, the same code QA's run uses, so
    // the builder and QA cover the same tests. A modified file runs only the
    // tests that reach its changed code: one copy edit in a helper had pulled a
    // 44-minute class into both runs (fazon FAZ-460, 2026-10-25).
    guidance: `- The final verification run is every unit test (${unitTarget}) and every other non-XCUITest suite in full, plus ONLY the XCUITests this branch adds or modifies. Do NOT run the full XCUITest regression suite: this project runs it periodically and before a release, not per task. Get the XCUITests to run with\n  \`node "$BUILD_STUDIO_UITEST_SCOPE" ${baseBranch}\`\n  It prints one \`-only-testing:\` flag per line, and on stderr why: a test file the branch adds runs in full; in a test file it modifies, only the tests that reach the changed code run (a test whose code did not change is left to the regression run, like an unchanged class). Pass every line to xcodebuild exactly as printed, and run the command again after your last change to a UI test file, since the list follows your edits. QA runs the same list. If it prints nothing, no XCUITests are required. Only if \`$BUILD_STUDIO_UITEST_SCOPE\` is unset: list the files with \`git diff --name-only --diff-filter=AM ${baseBranch}...HEAD -- '*UITests/*.swift'\` and pass every XCTestCase subclass they declare as \`-only-testing:<UITestTarget>/<Class>\` (a shared support file declares none and adds nothing).${deviceGuidance}${jsGuidance}${e2e.guidance}`,
  };
}

// Agent-CLI plumbing (claude / codex / opencode) lives in @build-studio/shared/cli:
// the role sets (developer → wf.developerCli, reviewer → wf.reviewerCli), the
// per-role resolver (everything else → project default CLI), the OpenCode model
// resolver, and the deterministic auto-reviewer rule.
const {
  VALID_CLIS,
  resolveEnabledClis,
  resolveStepLaunchSettings,
  resolveAutoReviewerCli,
  buildCliFlags,
  advisorInstruction,
  resolveStepModelForCli,
  resolveStepEffortForCli,
  MODEL_IDS,
} = require('@build-studio/shared/cli');

// The LEGACY per-run reviewerCli knob (cross-model review) applies ONLY to
// execution workflows. In a PRD review it adds no value (reviewing a doc, not
// code) and just risks a second-CLI auth/availability failure (the codex-token
// stall, 2026-06-05). It survives only so a run started before step groups
// existed finishes on the CLI it began with; new runs leave it unset and take
// their CLI from the step's group. See resolveStepLaunchSettings in shared/cli.

// Normalize role names for lookup so the API accepts every reasonable form an
// agent might reconstruct from its skill filename or memory after compaction
// (e.g. "iOS Dev", "ios_dev", "iOS_Dev", "iosdev" all match the same agent).
function normalizeRole(s) {
  return String(s || '').toLowerCase().replace(/[\s_-]+/g, '');
}

// Reviewer CLI at workflow start (server-side, so ALL callers get the same
// semantics): explicit value wins; 'auto' → a DIFFERENT CLI than the
// developer's (deterministic first-enabled-≠-developer — cross-model review
// diversity is enforced here, not just in the hub); omitted → the developer
// CLI (conservative same-CLI default — cross-model review remains opt-in).
// The flip only takes effect in execution workflows (legacy per-run pin).
function resolveReviewerCliAtStart(startReviewerCli, developerCli, enabledClis) {
  if (startReviewerCli === 'auto') return resolveAutoReviewerCli(developerCli, enabledClis);
  return startReviewerCli || developerCli;
}

/**
 * The approved Pencil designs a PRD's Companion Specs table lists as Done.
 * The same rule code_review's design check applies, for the lean review.
 */
function approvedDesignFiles(prdText) {
  const m = String(prdText || '').match(/^##\s+[^\n]*\bcompanion\s+specs?\b[^\n]*\n([\s\S]*?)(?=\n## |(?![\s\S]))/im);
  if (!m) return [];
  const out = [];
  for (const line of m[1].split('\n')) {
    if (/\|\s*Done\s*\|/i.test(line) && /\.pen\b|pencil|visual design/i.test(line)) {
      const cells = line.split('|').map(c => c.trim()).filter(c => c);
      if (cells.length >= 3) out.push(cells[cells.length - 1]);
    }
  }
  return out;
}

// ─── bugfix workflow (pure helpers — unit-testable, no I/O) ───────────────────
// A bugfix run is a lean execution flow driven by a single Bug backlog item:
// no PRD, no planning step, no review panel. The bug file IS the spec.

// Default step sequence when config.workflow.bugfix isn't set.
const DEFAULT_BUGFIX_STEPS = ['task_execution', 'qa_validation', 'code_review', 'merge_to_main', 'capture_learnings'];

// Appended verbatim to the synthetic fix task's description. `id` is the bug id.
function bugfixDisciplineBlock(id) {
  return `## BUG-FIX DISCIPLINE — REPRO TEST FIRST
1. Write a failing regression test that reproduces this bug BEFORE touching production code. Run it and paste the failing output in your feedback.
2. Fix the bug. Re-run: paste the passing output.
3. The regression test is part of the fix — it must be committed with it and named so its connection to ${id} is obvious.
4. Keep the diff minimal: fix the bug, do not refactor around it.
Report with the FIX-REPORT format; include the regression test path.`;
}

// The active step sequence for a bugfix run (config override or the default).
// The last step of every execution and bugfix run (owner, 2026-10-11): the
// manual checks recommended during the run, listed for the owner to run or
// not. It completes the moment it is reached and never holds the run.
const OWNER_CHECKS_STEP = 'owner_checks';
function withOwnerChecks(seq) {
  const list = (seq || []).slice();
  if (!list.length || list.includes(OWNER_CHECKS_STEP) || !list.includes('merge_to_main')) return list;
  return [...list, OWNER_CHECKS_STEP];
}

function bugfixSequence(config) {
  const configured = config && config.workflow && config.workflow.bugfix;
  return withOwnerChecks((Array.isArray(configured) && configured.length) ? configured.slice() : DEFAULT_BUGFIX_STEPS.slice());
}

// A reconcile run is the second half of a reconcile track (lib/reconcile-track.js):
// the track already aligned, reviewed and applied on the branch, so the slot
// only verifies and merges. security_audit runs in the Sensitive tier only.
const DEFAULT_RECONCILE_STEPS = ['qa_validation', 'security_audit', 'merge_to_main', 'capture_learnings'];

function reconcileSequence(config, wf) {
  const configured = config && config.workflow && config.workflow.reconcile;
  const seq = (Array.isArray(configured) && configured.length) ? configured.slice() : DEFAULT_RECONCILE_STEPS.slice();
  const tier = wf && wf.reconcileTier;
  return withOwnerChecks(tier === 'sensitive' ? seq : seq.filter((s) => s !== 'security_audit'));
}

// Where a fix round returns once its fixes are in. A lean run returns to the
// step that sent it; a reconcile run, which has no code_review, does the same;
// a full execution run goes through code_review.
function fixReturnStep(wf) {
  if (wf.returnTo) return wf.returnTo;
  if (lean.isLean(wf)) return lean.leanFixReturnStep(wf);
  if (wf.type === 'reconcile') return wf.fixSource || 'qa_validation';
  return 'code_review';
}

// The active step sequence for a workflow — bugfix uses its own list, everything
// else uses the resolved execution list. Used by the step→step transitions so a
// bugfix run advances by ITS dict order, not the (longer) execution order.
/**
 * A Scaffold run: DevOps plans the scaffold and provisioning from ADR-001, the
 * owner approves the plan, then devops_init carries it out. For a project
 * whose kickoff deferred the stack, so its own devops_init did not run.
 */
const SCAFFOLD_STEPS = ['scaffold_plan', 'devops_init'];

function stepSequence(wf, config) {
  if (wf && wf.type === 'bugfix') return bugfixSequence(config);
  if (wf && wf.type === 'reconcile') return reconcileSequence(config, wf);
  // Without this a kickoff was looked up in the EXECUTION sequence, where none
  // of its steps exist: every lookup returned null, so the kickoff's routing by
  // sequence silently fell back to its defaults.
  if (wf && wf.type === 'kickoff') return (config && config.workflow && config.workflow.kickoff) || [];
  if (wf && wf.type === 'onboarding') return (config && config.workflow && config.workflow.onboarding) || [];
  if (wf && wf.type === 'scaffold') return SCAFFOLD_STEPS.slice();
  // A lean or owned run has its own fixed sequence, whatever the project's preset says.
  if (owned.isOwned(wf)) return owned.OWNED_EXECUTION_STEPS.slice();
  if (lean.isLean(wf)) return lean.LEAN_EXECUTION_STEPS.slice();
  return withOwnerChecks((config && config.workflow && config.workflow.execution) || []);
}

/**
 * The kickoff or onboarding step after `current`: the next one in `seq`, 'completed' after
 * the last, or `fallback` when `seq` does not list `current` (a custom config,
 * which keeps the old fixed chain).
 */
function sequenceNextStep(seq, current, fallback) {
  const i = (seq || []).indexOf(current);
  if (i === -1) return fallback;
  return i < seq.length - 1 ? seq[i + 1] : 'completed';
}

// The step that follows `current` in a workflow's active sequence, or null at the end.
function nextStepInSequence(wf, config, current) {
  const seq = stepSequence(wf, config);
  const idx = seq.indexOf(current);
  return (idx >= 0 && idx < seq.length - 1) ? seq[idx + 1] : null;
}

// Validate a bugfix /workflow/start request against the resolved backlog item.
// Returns { status, error } on rejection, or null when the item is startable.
// NO PRD requirement — the prd-field gates that review/execution apply are
// deliberately skipped; a Bug's own file is its spec.
function validateBugfixStart(item, id) {
  if (!item) return { status: 404, error: `Backlog item ${id} not found.` };
  if (item.type !== 'Bug') {
    return { status: 400, error: `bugfix runs accept Bugs only; ${id} is a ${item.type || 'item with no type'}. Features and Tasks go through the PRD flow.` };
  }
  if (item.status === 'Fixing') return { status: 409, error: `a fix run for ${id} already happened or is in flight` };
  if (item.status === 'Done') return { status: 409, error: `${id} is already fixed (status Done).` };
  if (item.status !== 'Backlog' && item.status !== 'Blocked') {
    return { status: 409, error: `${id} is "${item.status || 'unset'}", but a bugfix run requires status Backlog or Blocked. Move the item there first.` };
  }
  return null;
}

// Resolve the builder role for a bugfix: honor the bug's frontmatter `role:`
// (matched by role name or skill, case-insensitive) when present and resolvable;
// otherwise fall back to the first execution role (the solo builder).
function resolveBuilderRole(config, item) {
  const { findRole } = require('../config');
  if (item && item.role) {
    const matched = findRole(config, String(item.role));
    if (matched) return matched;
  }
  return (config.roles && config.roles.execution && config.roles.execution[0]) || null;
}

/**
 * Validate an EXPLICIT builder-role choice made when a run was started.
 *
 * Deliberately stricter than resolveBuilderRole. That function's fallback to
 * execution[0] is right for a bugfix's frontmatter `role:` — a best-effort hint
 * where a typo should not stop a run. It is wrong for a picker selection:
 * silently building under a role the owner did not choose is precisely the
 * failure the picker exists to remove, and it would do it while the UI claimed
 * otherwise.
 *
 * `findRole` treats a category as a preference rather than a filter, so a match
 * has to be confirmed against the execution list — a review-only role must not
 * be selectable as the builder.
 *
 * @returns {{role: object}|{error: string}}
 */
function validateBuilderRole(config, name) {
  const execution = (config.roles && config.roles.execution) || [];
  if (execution.length === 0) return { error: 'this project has no roles.execution configured' };
  const { findRole } = require('../config');
  const matched = name ? findRole(config, String(name), 'execution') : null;
  if (!matched || !execution.some(r => r.role === matched.role)) {
    return { error: `builderRole must be one of: ${execution.map(r => r.role).join(', ')}` };
  }
  return { role: matched };
}

// Build the synthetic single-task plan entry for a bugfix. The bug body is the
// spec; the discipline block enforces repro-test-first. `role` is a resolved
// role object; task.role holds its canonical name so launchTaskImpl re-resolves it.
function buildBugfixTask(id, item, role) {
  const title = String(item.title || id).replace(/\s+/g, ' ').trim();
  const body = String(item.body || '').trim();
  const description = `${body ? body + '\n\n' : ''}${bugfixDisciplineBlock(id)}`;
  return {
    role: role ? role.role : undefined,
    name: `Fix ${id} — ${title}`,
    description,
  };
}

// ─── owner-gated AC checklist (pure, exported for unit tests) ────────────────
//
// Owner-gated ACs — checks that need a human at the machine (Dock launch,
// native Keychain dialogs, DevTools probes on the running packaged app) — are
// deferred by the AC verifier (UNTESTABLE, Approved: yes) and listed under
// `### Owner action items`. A dedicated `owner_verification` step used to gate
// on this list with committed evidence (a .md file or screenshots under
// pr-evidence/<prd>/manual-verification/); removed 2026-07-22 as more friction
// than value in practice (launch-studio LS-074 dogfood) — the owner already
// knows what they checked, and writing it down for a gate to grep for added no
// real assurance. The checklist is now surfaced informationally in
// `demo_review` instead (see the demo_review handler below): the owner sees
// what couldn't be automatically verified, with the hint text each bullet
// already carries, and approving demo_review logs which ACs were owner-
// confirmed straight to workflow state — no evidence artifact required.

// Extract the owner checklist from the AC verifier's feedback: bullets under
// `### Owner action items` that name an AC/US id. Returns [{ ac, text }],
// deduped by id. Empty array ⇒ nothing owner-gated ⇒ nothing to surface.
function extractOwnerChecklist(acFeedback) {
  const text = String(acFeedback || '');
  const header = text.match(/^###\s+Owner action items[ \t]*$/mi);
  if (!header) return [];
  const bodyStart = header.index + header[0].length;
  // Section runs to the next markdown heading or end of feedback. (Not a
  // lookahead terminator — multiline `$` matches at every line end and
  // silently truncates the section to its first line.)
  const nextHeading = text.slice(bodyStart).search(/\n#{1,6}\s/);
  const body = nextHeading >= 0 ? text.slice(bodyStart, bodyStart + nextHeading) : text.slice(bodyStart);
  const seen = new Set();
  const items = [];
  for (const line of body.split('\n')) {
    const b = line.match(/^\s*[-*]\s*(?:\[[ xX]\]\s*)?(.*)$/);
    if (!b) continue;
    const idMatch = b[1].match(/\b((?:AC|US)-[\w.]+)/);
    if (!idMatch || seen.has(idMatch[1])) continue;
    seen.add(idMatch[1]);
    items.push({ ac: idMatch[1], text: b[1].trim() });
  }
  return items;
}

// Parses a PRD's Companion Specs table (any "## … Companion Spec[s] …"
// heading, or legacy §10) and returns every row where Required is truthy
// and Status isn't Done — the Preparation → Execution gate project
// conventions assign to PM ("every Required Companion Specs row must have
// a path and exist on disk before Execution starts"). Column-order-aware,
// same resolution approach as updateCompanionSpecsInPrd (header row
// determines which cell is which — don't assume canonical order). Returns
// [] if no section/table is found (nothing to gate on) or on any parse
// hiccup — this must never itself block a start it can't confidently judge.
function findIncompleteRequiredSpecs(prdContent) {
  try {
    let csMatch = prdContent.match(/^##\s+[^\n]*\bcompanion\s+specs?\b[^\n]*\n([\s\S]*?)(?=\n## |(?![\s\S]))/im);
    if (!csMatch) csMatch = prdContent.match(/## 10[.\s].*?\n([\s\S]*?)(?=\n## \d|$)/m);
    if (!csMatch) return [];

    const lines = csMatch[1].split('\n');
    const isTableRow = (l) => { const t = l.trim(); return t.startsWith('|') && t.endsWith('|'); };
    const isSeparatorRow = (l) => /^\|[-\s|:]+\|$/.test(l.trim());

    let colSpec = -1, colRequired = -1, colStatus = -1;
    for (const line of lines) {
      if (!isTableRow(line) || isSeparatorRow(line)) continue;
      const headerParts = line.split('|');
      colSpec = headerParts.findIndex(c => /\bspec\b/i.test(c));
      colRequired = headerParts.findIndex(c => /\brequired\b/i.test(c));
      colStatus = headerParts.findIndex(c => /\bstatus\b/i.test(c));
      break;
    }
    if (colRequired < 0 || colStatus < 0) return [];

    const incomplete = [];
    for (const line of lines) {
      if (!isTableRow(line) || isSeparatorRow(line)) continue;
      const parts = line.split('|');
      if (parts.length <= Math.max(colRequired, colStatus)) continue;
      const requiredCell = parts[colRequired].replace(/\*/g, '').trim();
      if (!/^yes$/i.test(requiredCell)) continue; // only Required:Yes rows gate
      const statusCell = parts[colStatus].replace(/\*/g, '').trim();
      // "Done" as a prefix, not an exact match: a common, reasonable pattern
      // annotates WHERE it landed — "Done (§1.16)", "Done — see below" — and
      // an exact-match regex treated those as still-incomplete (launch-studio
      // LS-094/PRD-039, 2026-07-24: blocked ADR-013/UX-014 rows that were
      // actually done, just annotated). Word-bounded so "Done" alone or
      // "Done(...)" match but "Doneish"/"Not done" correctly don't.
      if (/^done\b/i.test(statusCell)) continue; // already delivered
      const specCell = colSpec >= 0 && parts.length > colSpec ? parts[colSpec].trim().replace(/\s+/g, ' ').slice(0, 120) : '(unnamed spec)';
      incomplete.push({ spec: specCell, status: statusCell || '(empty)' });
    }
    return incomplete;
  } catch (_) {
    return [];
  }
}

// Pure verdict for the qa_validation strict gate — exported for unit tests;
// the approve handler applies its result to the response/state.
//
// Strict mode (default on): any failing test in the QA feedback blocks
// approval — UNLESS the QA agent certified a clean verdict (Approved: yes +
// Blocking: 0, i.e. it triaged every failure as non-blocking: pre-existing /
// flaky / out-of-scope) and honor_clean_approval is not disabled.
//
// honor_clean_approval DEFAULTS ON (owner decision 2026-07-19). It began as
// opt-in ("don't trust the agent's pre-existing classification", 2026-05-25),
// but the auto-advance tick has always honored the certified verdict
// unconditionally, so the default-off gate contradicted the default-on tick:
// tick fires approve, gate 400s, step pauses after the rejection cap. Three
// green-with-triaged-failures runs stalled that way (example-ios PRD-026,
// example-app PRD-025, launch-studio PRD-016) and every one was resolved by a
// manual override; the block never caught a real regression. Uncertified
// failures (Approved: no, Blocking > 0, or missing markers) still block —
// that is the strict property that matters. Opt out with
// qa_validation.honor_clean_approval: false to require a conscious operator
// override for every failure again.
//
// Returns { blocked, failingCount, cleanApproval, honoredBypass }:
//   blocked       → reject the approval (strict, failures, no bypass)
//   honoredBypass → approval proceeds on the agent's certified verdict DESPITE
//                   a non-zero failing count (record it on the step; a clean
//                   zero-failure run is NOT a bypass and must not log one)
function qaStrictGateVerdict(qaFeedback, config, operatorOverride) {
  const strict = (config.qa_validation && config.qa_validation.strict) !== false;
  const honorCleanApproval = !(config.qa_validation && config.qa_validation.honor_clean_approval === false);
  const cleanApproval = /\*\*Approved:\*\*\s*yes\b/i.test(qaFeedback) && /\*\*Blocking:\*\*\s*0\b/i.test(qaFeedback);
  // Negative lookbehind `(?<![\w-])` prevents a PRD number from being read
  // as a failure count: without it, "0 PRD-080 failures" matches "080 failures"
  // → parseInt("080") = 80, blocking a clean run. The digit run must not be
  // preceded by a word char or hyphen (i.e. not the tail of "PRD-080").
  const failMatch = qaFeedback.match(/(?<![\w-])(\d+)\s+(?:failed|failures)\b/i)
    || qaFeedback.match(/\*\*Failures:\*\*\s*(\d+)/i)
    || qaFeedback.match(/\((\d+)\s+failed/i);
  const failingCount = failMatch ? parseInt(failMatch[1]) : 0;

  if (!strict || failingCount === 0) {
    return { blocked: false, failingCount, cleanApproval, honoredBypass: false };
  }
  if (operatorOverride) {
    return { blocked: false, failingCount, cleanApproval, honoredBypass: false };
  }
  if (honorCleanApproval && cleanApproval) {
    return { blocked: false, failingCount, cleanApproval, honoredBypass: true };
  }
  return { blocked: true, failingCount, cleanApproval, honoredBypass: false };
}

// Scan an AC verifier's matrix for MET rows whose cited evidence doesn't hold
// up, and return [{ ac, path }] for each failure. Pure apart from the injected
// `exists` probe — exported so the citation parsing can be unit-tested without
// a workflow or a filesystem.
//
// Two rules, matching the gate's intent:
//   - MANUAL-only + MET   → every cited path must resolve on disk. There's no
//                           test backing the claim, so the artifact IS the proof.
//                           (AUTOMATED+MANUAL hybrids are exempt — the automated
//                           test is load-bearing, the manual layer supplementary.)
//   - AUTOMATED + MET     → under `strict`, must cite a test name or a file path,
//                           catching the "tests pass so the AC is met" cop-out.
// Rows that aren't MET (UNMET/PARTIAL/UNTESTABLE/…) are never gated here.
/**
 * Does this project configure Playwright anywhere it would be run from?
 * The repo root, one level down (web/, frontend/, app/), and packages/*.
 *
 * QA prompts used to assume every JS/TS project has Playwright E2E. fazon's
 * web app runs its browser tests inside Vitest and has no Playwright config;
 * the QA agent ran `npx playwright test` as told, got "No tests found", and
 * reported a gate that could not run — blocking a run whose tests had all been
 * executed (FAZ-362, 2026-09-29).
 */
function findPlaywrightConfigs(projectRoot) {
  const names = ['playwright.config.ts', 'playwright.config.js', 'playwright.config.mjs', 'playwright.config.cjs', 'playwright.config.mts'];
  const dirs = [projectRoot];
  const skip = new Set(['node_modules', '.git', 'dist', 'build', 'out', 'tmp', 'ios', 'android']);
  const kids = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory() && !skip.has(e.name) && !e.name.startsWith('.')).map((e) => path.join(d, e.name)); } catch (_) { return []; } };
  for (const c of kids(projectRoot)) {
    dirs.push(c);
    if (path.basename(c) === 'packages' || path.basename(c) === 'apps') dirs.push(...kids(c));
  }
  const found = [];
  for (const d of dirs) for (const n of names) if (fs.existsSync(path.join(d, n))) found.push(path.relative(projectRoot, path.join(d, n)) || n);
  return found;
}

function collectMissingAcArtifacts(acFb, { projectRoot, strict = false, exists, commitExists = null }) {
  const missing = [];
  // Match matrix rows: `| <id> | <desc> | <status> | <type> | <evidence> |`
  const rowRe = /^\|\s*(AC-[\w.]+|US-[\w.]+)\s*\|[^|]*\|\s*(MET|PARTIAL|UNMET|UNTESTABLE|MOCK-ONLY|AT-RISK)\s*\|\s*([^|]+?)\s*\|\s*(.*?)\s*\|/gm;
  // Path candidates inside the evidence column — backticked or bare, ending in
  // a file extension or a fragment. The char class must exclude the punctuation
  // that separates or wraps paths in prose: verifiers routinely cite several
  // artifacts as `a.txt, b.txt, c.txt`, and a class that swallows the comma
  // stats `a.txt,` → ENOENT → a real, committed artifact reported missing.
  // (Observed on finance-studio PRD-004 AC-1: all four files were committed,
  // but only the last — the one with no trailing comma — resolved, so the gate
  // blocked approval on three phantom paths and auto-advance stalled.)
  const pathRe = /`?(docs\/pr-evidence\/[^\s`)\],;]+|docs\/[A-Za-z0-9_\/.\-]+\.(?:md|png|jpg|jpeg|svg|txt|html|json))`?/g;
  // Test-name patterns the verifier might cite as evidence (loose match —
  // covers `Suite.testName`, `Suite/testName`, `testFooBar()` etc.).
  const testNameRe = /\b[A-Z][A-Za-z0-9_]*(?:Tests?|Suite|Spec)[\/.][a-zA-Z_][\w]*\b|\btest[A-Z][\w]*\b/;

  for (const m of acFb.matchAll(rowRe)) {
    const id = m[1];
    const status = m[2].toUpperCase();
    const type = m[3].toUpperCase();
    const evidence = m[4];
    if (status !== 'MET') continue;
    const isManual = /MANUAL/.test(type);
    const isAutomated = /AUTOMATED/.test(type);

    if (isManual && !isAutomated) {
      let foundAny = false;
      for (const p of evidence.matchAll(pathRe)) {
        // Strip a trailing sentence period the char class can't exclude (an
        // extension needs the dot, so `.` stays legal mid-path).
        const rel = p[1].split('#')[0].trim().replace(/\.+$/, '');
        const abs = path.isAbsolute(rel) ? rel : path.join(projectRoot, rel);
        if (exists(abs)) foundAny = true;
        else missing.push({ ac: id, path: rel });
      }
      // A commit is evidence too, when the AC is about the commit itself (its
      // message, what it contains): "Commit 6084d44d message lists each …".
      // Without this the gate reported "(no path cited)" for a row the verifier
      // had checked with `git log` (launch-studio PRD-077 AC-9, 2026-09-28).
      // Only a hash introduced by the word "commit" counts, so a stray hex
      // string is never taken for one, and it must resolve in this repo.
      if (commitExists) {
        for (const c of evidence.matchAll(/\bcommit\s+`?([0-9a-f]{7,40})\b/gi)) {
          if (commitExists(c[1])) foundAny = true;
          else missing.push({ ac: id, path: `commit ${c[1]} (not in this repository)` });
        }
      }
      if (!foundAny && !/(docs\/pr-evidence|\.png|\.jpg|\.md|\.html|\.txt|\.json)/.test(evidence)
          && !(commitExists && /\bcommit\s+`?[0-9a-f]{7,40}\b/i.test(evidence))) {
        missing.push({ ac: id, path: '(no path cited)' });
      }
      continue;
    }

    if (strict && isAutomated) {
      const hasPath = pathRe.test(evidence);
      const hasTest = testNameRe.test(evidence);
      if (!hasPath && !hasTest) {
        missing.push({ ac: id, path: '(strict mode: AUTOMATED row cites no test name or file path in evidence column)' });
      }
      // Reset regex state — sticky (g flag) and would skip rows otherwise.
      pathRe.lastIndex = 0;
    }
  }
  return missing;
}

function createWorkflowRouter(config, state, gitOps, tmuxOps, broadcast) {
  const router = express.Router();
  const { docsPath, projectRoot, worktreesPath, logsPath } = config;

  // ── Merges run async ──────────────────────────────────────────────────────
  // A managed project's pre-merge-commit hook runs inside `git merge` and can
  // take minutes (a full local check), so merges are awaited child processes
  // (git-merge.js) rather than execFileSync, which blocked every API call,
  // poll and WebSocket of this project for the hook's whole run.
  //
  // Yielding the event loop brings two things the sync version never had to
  // handle. A second advance for the same workflow can now arrive mid-merge
  // (a double click, the hub's or the server's auto-advance), and its failure
  // path would `git merge --abort` the first one's merge: hence the lock, and
  // the step's `running` status, which both auto-advance loops skip. And other
  // requests can save the workflow while the merge runs, so the handler
  // re-reads it afterwards instead of saving its stale copy over theirs.
  const mergeLock = createMergeLock();

  // A step left `running` by a server that stopped mid-merge has no live merge
  // behind it (the lock is in-memory) and no button in the hub. Surface it as a
  // merge error, which the hub offers Retry Merge for.
  try {
    const wf0 = state.loadWorkflow();
    const st = wf0 && wf0.steps && wf0.steps[wf0.currentStep];
    if (st && st.status === 'running' && (wf0.currentStep === 'merge_to_main' || wf0.currentStep === 'merge_for_review')) {
      wf0.steps[wf0.currentStep] = { ...st, status: 'error', error: `The project-server stopped while this merge was running (started ${st.startedAt || 'at an unknown time'}). Check the checkout with git status (a merge may be half-done: git merge --abort undoes it), then retry the merge.` };
      state.saveWorkflow(wf0);
    }
  } catch (e) { console.error('[workflow] merge-state recovery check failed:', e.message); }

  /**
   * Re-read the workflow after an awaited merge. Returns null when it was
   * cancelled or replaced meanwhile, so the caller does not resurrect it.
   */
  function reloadAfterMerge(wf) {
    const fresh = state.loadWorkflow();
    return fresh && fresh.id === wf.id ? fresh : null;
  }

  /**
   * Advance any backlog items (Feature, Bug, or Task) linked to this PRD to
   * `targetStatus`, then re-render the BACKLOG section of the backlog index so
   * the display lines reflect the new statuses. Safe to call when there's no
   * PRD path (no-op) or when no items match (no-op). Forward-only — never reverts.
   */
  function advanceLinkedFeatures(prdRelPath, targetStatus) {
    if (!prdRelPath) return;
    try {
      const result = transitionFeaturesForPRD(projectRoot, config.docs_path || './docs', prdRelPath, targetStatus);
      if (result.transitioned.length === 0) return;
      console.log(`[backlog] PRD ${prdRelPath}: ${result.transitioned.length} item(s) → ${targetStatus}: ${result.transitioned.map(t => t.id).join(', ')}`);
      // Re-render the order block so display lines pick up new statuses.
      refreshBacklogIndex(projectRoot, config.docs_path || './docs');
    } catch (e) {
      console.warn(`[backlog] advanceLinkedFeatures(${prdRelPath} → ${targetStatus}) failed:`, e.message);
    }
  }

  /**
   * Finish a review run: the ONE place a review reaches 'completed'.
   *
   * There used to be three, and only one of them did the whole job — which is
   * how a finished review left its item at Drafted with its companion specs
   * unwritten, and the owner with no signal that anything had been skipped
   * (fazon FAZ-218, 2026-08-01). Marking the backlog item is the workflow's
   * output; it must not depend on which branch happened to reach the end.
   */
  function completeReviewWorkflow(wf) {
    wf.currentStep = 'completed';
    advanceLinkedFeatures(wf.prdPath, 'Reviewed');
    // The status commit goes before the worklog: writeWorklog starts the
    // scorecard commit in the background, and the two git processes then
    // raced for the index lock, leaving the Reviewed status uncommitted.
    commitWorkflowDocs(`docs(${String(wf.input || '').replace(/\s+/g, '-')}): mark Reviewed in backlog`);
    writeWorklog(wf);
  }

  /**
   * Set a backlog item's status (bugfix lifecycle: Backlog/Blocked → Fixing →
   * Done, or Fixing → Backlog on cancel) and re-render the BACKLOG section of
   * the backlog index so its marker line reflects the new status. `extraFields`
   * merges additional frontmatter (e.g. `{ fixed_in: <sha> }` at merge).
   *
   * Uses the validated backlog `writeItem` — all three bugfix statuses (Fixing,
   * Done, Backlog) are in VALID_STATUSES. Returns true when the item existed.
   */
  function setBugItemStatus(id, status, extraFields) {
    const relDocs = config.docs_path || './docs';
    const item = readItem(projectRoot, relDocs, id);
    if (!item) return false;
    const updated = { ...item, status, ...(extraFields || {}) };
    writeItem(projectRoot, relDocs, updated);
    try {
      refreshBacklogIndex(projectRoot, relDocs);
    } catch (e) {
      console.warn(`[bugfix] backlog index re-render for ${id}→${status} failed:`, e.message);
    }
    return true;
  }

  /**
   * Commit uncommitted docs changes (backlog item status, project-state.md,
   * worklog) on the CURRENT branch. The server writes these status transitions
   * directly to the working tree; without this they'd be left dirty (review:
   * stranded on the default branch; execution: dirty after merge, blocking the
   * next run's clean-tree guardrail). No-op when nothing under docs/ is dirty.
   */
  function commitWorkflowDocs(message) {
    const docsRel = (config.docs_path || './docs').replace(/^\.\//, '');
    // Scope strictly to the backlog status files. A review may legitimately run
    // with the owner's unrelated PRD drafts uncommitted (the start guardrail
    // allows it), so a broad `git add docs/` would sweep those into this commit.
    // The index is its own file after the move, a section of project-state.md
    // before it; only the existing ones are added (lib/workflow-docs-commit.js).
    const paths = [`${docsRel}/project-state.md`, `${docsRel}/${BACKLOG_INDEX_FILE}`, `${docsRel}/backlog`];
    return commitDocsSync(projectRoot, paths, message).committed;
  }

  /** Try JSON.parse with repair for common LLM output issues. */
  function tryParseJSON(raw) {
    if (!raw) return null;
    const trimmed = raw.trim();
    // 1. Direct parse
    try { return JSON.parse(trimmed); } catch {}
    // 2. Regex-extract just the task objects we need (id, roles, description, name)
    //    This handles cases where agents embed code with unescaped quotes in detail/verification fields
    try {
      const tasks = [];
      const taskBlocks = trimmed.split(/\{\s*"id"/);
      for (let i = 1; i < taskBlocks.length; i++) {
        const block = '{"id"' + taskBlocks[i];
        const id = block.match(/"id"\s*:\s*"?([^",}\s]+)/);
        // Handle both "roles": ["Backend Dev"] and "role": "Backend Dev"
        const rolesArr = block.match(/"roles"\s*:\s*\[\s*"([^"]+)"/);
        const roleSingle = block.match(/"role"\s*:\s*"([^"]+)"/);
        const role = rolesArr ? rolesArr[1] : (roleSingle ? roleSingle[1] : null);
        const name = block.match(/"name"\s*:\s*"([^"]+)"/);
        const desc = block.match(/"description"\s*:\s*"([^"]+)"/);
        const deps = block.match(/"dependencies"\s*:\s*\[([^\]]*)\]/);
        const acs = block.match(/"acs_covered"\s*:\s*\[([^\]]*)\]/);
        const size = block.match(/"estimated_size"\s*:\s*"([^"]+)"/);
        if (id && (role || desc || name)) {
          tasks.push({
            id: isNaN(Number(id[1])) ? i : Number(id[1]),
            name: name ? name[1] : (desc ? desc[1].slice(0, 80) : `Task ${id[1]}`),
            description: desc ? desc[1] : (name ? name[1] : ''),
            roles: role ? [role] : ['Backend Dev'],
            dependencies: deps ? deps[1].split(',').map(s => Number(s.trim())).filter(n => !isNaN(n)) : [],
            acs_covered: acs ? acs[1].match(/"([^"]+)"/g)?.map(s => s.replace(/"/g, '')) || [] : [],
            estimated_size: size ? size[1] : 'medium',
          });
        }
      }
      if (tasks.length > 0) {
        console.log(`[workflow] tryParseJSON: extracted ${tasks.length} tasks via regex fallback`);
        return { validation: 'passed', tasks };
      }
    } catch {}
    // 3. Truncate at last valid closing brace
    try {
      const lastBrace = trimmed.lastIndexOf('}');
      if (lastBrace > 0) return JSON.parse(trimmed.slice(0, lastBrace + 1));
    } catch {}
    return null;
  }

  // Wrap state.saveWorkflow to auto-kill the tmux session when a workflow
  // reaches 'completed'. This prevents zombie sessions when /workflow/finish
  // is never called (e.g. merge resolved manually, or dashboard stopped).
  const _origSaveWorkflow = state.saveWorkflow.bind(state);
  state.saveWorkflow = function (wf) {
    _origSaveWorkflow(wf);
    if (wf.currentStep === 'completed' && wf.sessionName) {
      try { tmuxOps.killSessionAndDevPorts(wf.sessionName, devPorts.ownedPorts(wf)); } catch (_) {}
      runEmulators.stopRunEmulators(runEmulators.runIdFor(wf.id, projectRoot));
      closeRunBrowsers(wf, 'run completed');
    }
  };

  // --- Agent launching ---
  // The `[1m]` suffix selects Anthropic's 1M-context tier on the same model.
  // Configure via `step_models: { task_execution: 'opus[1m]' }` etc. — see
  // docs/experiments/prd-009-orchestration-model-matrix.md for the use case.
  // Higher per-token price; right choice for monolithic tasks that exceed 200K.
  // MODEL_IDS comes from @build-studio/shared/cli (top-level import).

  function appendTelemetryLog(wf, entry) {
    try {
      const logDir = path.join(config.tmpPath, 'logs');
      fs.mkdirSync(logDir, { recursive: true });
      const logFile = path.join(logDir, `workflow-${wf.id}.md`);

      let line = `### Round ${entry.round} — ${entry.step} — ${entry.role}\n`;
      line += `*${entry.at}*\n\n`;
      line += `${entry.feedback}\n\n---\n\n`;

      // Write header on first entry
      if (!fs.existsSync(logFile)) {
        const header = `# Workflow Log: ${wf.id}\n\n**Type:** ${wf.type}\n**Input:** ${wf.input}\n**Started:** ${wf.createdAt}\n\n---\n\n`;
        fs.writeFileSync(logFile, header);
      }
      fs.appendFileSync(logFile, line);
    } catch (_) {}
  }

  // --- Browsers agents leave open (lib/agent-browsers.js) ---
  // Every agent's start script exports a marker naming this run and its
  // window; the Playwright session daemons it opens inherit it. They are closed
  // when the agent reports, when it is relaunched, when the run ends, and by a
  // sweep for whatever those miss. What was closed goes into the run's log.
  function browserLogTo(wf) {
    return (lines, reason) => appendTelemetryLog(wf, {
      round: wf.round || 1,
      step: wf.currentStep,
      role: `Build Studio (browser cleanup: ${reason})`,
      feedback: lines.map((l) => `- ${l}`).join('\n'),
      at: new Date().toISOString(),
    });
  }

  function agentBrowserMarker(wf, window) {
    return agentBrowsers.agentMarker({ projectRoot, scope: 'wf', runKey: wf.id, agentKey: window });
  }

  /** Close the browsers one agent left open. Returns at once. */
  function closeAgentBrowsersOf(wf, agent, why) {
    if (!wf || !wf.id || !agent || !agent.window) return;
    const marker = agentBrowserMarker(wf, agent.window);
    agentBrowsers.closeAgentBrowsersLater({
      projectRoot,
      reason: `${agent.role || agent.window} ${why}`,
      match: (m) => m.value === marker,
      logTo: browserLogTo(wf),
    });
  }

  /** Close every browser an agent of this run left open. Returns at once. */
  function closeRunBrowsers(wf, why) {
    if (!wf || !wf.id) return;
    const runKey = agentBrowsers.markerPart(wf.id);
    agentBrowsers.closeAgentBrowsersLater({
      projectRoot,
      reason: why,
      match: (m) => m.scope === 'wf' && m.runKey === runKey,
      logTo: browserLogTo(wf),
    });
  }

  // The sweep: closes what the explicit closes above miss (a step skipped by
  // hand, an agent given up on, an interview whose CLI exited, a server
  // restarted mid-run). Its rule is agentBrowsers.isAgentLive.
  function sweepAgentBrowsers() {
    agentBrowsers.sweep({
      projectRoot,
      isLive: (m) => agentBrowsers.isAgentLive(m, {
        loadWorkflow: () => state.loadWorkflow(),
        agentsOf: agentRecovery.allAgentsOf,
        tmuxAgentRunning: (target) => targetLive(tmuxOps, target).agentRunning,
      }),
      logTo: (lines, reason) => {
        const wf = state.loadWorkflow();
        if (wf && wf.id) browserLogTo(wf)(lines, reason);
      },
    }).catch(() => {});
  }
  const browserSweepTimer = setInterval(sweepAgentBrowsers, 2 * 60 * 1000);
  if (browserSweepTimer.unref) browserSweepTimer.unref();

  /**
   * Write a worklog entry to the Obsidian daily note when a workflow completes.
   * Uses the `obsidian` CLI to append to 2nd Brain vault: Daily/YYYY/MM/build-studio-YYYY-MM-DD.md.
   */
  const OBSIDIAN_VAULT = '2nd Brain';
  const OBSIDIAN_FILE_PREFIX = 'build-studio';

  function obsidianDailyPath() {
    const now = new Date();
    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    return {
      path: `Daily/${yyyy}/${mm}/${yyyy}-${mm}-${dd}-${OBSIDIAN_FILE_PREFIX}.md`,
      yyyy, mm, dd,
      hhmm: now.toTimeString().slice(0, 5),
    };
  }

  /** Fire-and-forget: never blocks the server, logs its own outcome (lib/obsidian-worklog.js). */
  function obsidianAppend(dailyPath, content, yyyy, mm, dd, label) {
    obsidianWorklog.obsidianAppend({ vault: OBSIDIAN_VAULT, dailyPath, content, date: `${yyyy}-${mm}-${dd}`, label });
  }

  /**
   * Log-and-drop wrapper around commitScorecard. The decision logic and its
   * guards live in lib/scorecard-commit.js so they can be tested without
   * booting a workflow; this only reports what happened.
   */
  async function autoCommitScorecard(wf) {
    const result = await commitScorecard(projectRoot, config.statePath, config, wf);
    if (result.committed) {
      console.log(`[scorecard] committed (${result.sha || result.reason})`);
    } else {
      console.warn(`[scorecard] not committed: ${result.reason} — row left in the working tree`);
    }
  }

  function writeWorklog(wf) {
    try {
      // FU-1 final sweep: harvest opencode telemetry for agents that ended
      // without posting feedback (error/stalled) before the workflow closes.
      sweepOpencodeTelemetry(wf);
      // Append this run to the durable scorecard log. MUST follow the sweep —
      // it reads the usage the sweep just attached, and a record written first
      // would permanently show those agents as unmeasured.
      //
      // Its own log rather than the snapshots, because snapshots are capped at
      // ten FILES per project: one multi-step run fills the cap and evicts every
      // earlier run, so history depends on how many steps recent runs happened
      // to have. See lib/agent-scorecard.js.
      const scorecardRows = agentScorecard.appendRun(config.statePath, wf, config.name || path.basename(projectRoot));
      // Commit the row we just wrote. Without this the file sits dirty in the
      // working tree and the NEXT workflow refuses to start until someone
      // commits it by hand from the Operations tab — a manual step between
      // every pair of runs, for a file the run itself produced.
      //
      // Fire-and-forget: writeWorklog is sync and its six callers do not await,
      // so awaiting here would mean changing all of them for a commit that is
      // advisory anyway. A failure leaves the row in the working tree exactly
      // as today, which is the pre-existing behaviour, not a regression.
      if (scorecardRows > 0) autoCommitScorecard(wf).catch(() => {});
      const projectName = config.name || path.basename(projectRoot);
      const { path: dailyPath, yyyy, mm, dd, hhmm } = obsidianDailyPath();

      // Build summary bullets
      const bullets = [];
      const wfType = wf.type || 'workflow';
      const prdMatch = (wf.input || '').match(/PRD-\d+[a-z]*/i);
      const prdId = prdMatch ? prdMatch[0].toUpperCase() : null;
      if (prdId) bullets.push(`${wfType} workflow completed for ${prdId}`);
      else bullets.push(`${wfType} workflow completed`);

      // Summarize which steps ran
      const stepNames = Object.keys(wf.steps || {}).filter(s => {
        const st = wf.steps[s];
        return st && st.status && st.status !== 'pending';
      });
      if (stepNames.length > 0) bullets.push(`Steps: ${stepNames.join(' → ')}`);

      // Rounds
      if (wf.round > 1) bullets.push(`${wf.round} rounds`);

      // Token usage
      const tokens = sumWorkflowTokens(wf);
      if (tokens > 0) bullets.push(`Tokens: ${fmtTok(tokens)}`);

      // Input description (truncated)
      if (wf.input && !prdMatch) {
        const desc = wf.input.length > 80 ? wf.input.slice(0, 80) + '…' : wf.input;
        bullets.push(desc);
      }

      const content = `\\n### ${hhmm} — ${projectName}\\n${bullets.map(b => `- ${b}`).join('\\n')}`;
      obsidianAppend(dailyPath, content, yyyy, mm, dd, `Worklog for ${projectName}`);
    } catch (e) {
      console.warn(`[workflow] Failed to write worklog: ${e.message}`);
    }
  }

  /**
   * Auto-tag and push to remote after merge-to-main, based on deployment config.
   */
  function tagAndPush(wf) {
    const dep = config.deployment || {};
    const { execFileSync } = require('child_process');
    const execGit = (args) => execFileSync('git', args, { cwd: projectRoot, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();

    // Auto-tag (skip if HEAD already has a tag — allows manual major/minor tags)
    if (dep.auto_tag && dep.versioning !== 'none') {
      try {
        const prefix = dep.tag_prefix || 'v';

        // Check if HEAD already has a tag (manual tag takes precedence)
        try {
          const existing = execGit(['tag', '--points-at', 'HEAD']);
          if (existing) {
            wf.releaseTag = existing.split('\n')[0];
            console.log(`[workflow] HEAD already tagged ${wf.releaseTag} — skipping auto-tag`);
            // Skip to auto-push
            if (dep.auto_deploy) {
              try {
                execGit(['remote', 'get-url', 'origin']);
                execGit(['push', 'origin', 'main']);
                execGit(['push', 'origin', wf.releaseTag]);
                console.log(`[workflow] Pushed to origin/main with tag ${wf.releaseTag}`);
                writeChangelog(wf);
              } catch (e) {
                console.warn(`[workflow] Auto-push failed: ${e.message}`);
              }
            }
            return;
          }
        } catch {}

        let nextVersion;

        if (dep.versioning === 'calver') {
          const now = new Date();
          const datePart = `${now.getFullYear()}.${String(now.getMonth() + 1).padStart(2, '0')}.${String(now.getDate()).padStart(2, '0')}`;
          // Find existing tags for today, increment build number
          let build = 0;
          try {
            const tags = execGit(['tag', '-l', `${prefix}${datePart}*`]);
            if (tags) build = tags.split('\n').length;
          } catch {}
          nextVersion = build > 0 ? `${datePart}.${build}` : datePart;
        } else {
          // semver: find latest tag, bump patch
          let latest = dep.initial_version || '0.1.0';
          try {
            const tag = execGit(['describe', '--tags', '--abbrev=0', '--match', `${prefix}*`]);
            if (tag) latest = tag.replace(new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`), '');
          } catch {} // no tags yet
          const parts = latest.split('.').map(Number);
          parts[2] = (parts[2] || 0) + 1;
          nextVersion = parts.join('.');
        }

        const tag = `${prefix}${nextVersion}`;
        const prdMatch = (wf.input || '').match(/PRD-\d+[a-z]*/i);
        const message = prdMatch ? `${prdMatch[0]}: ${wf.input}` : wf.input || 'release';
        execGit(['tag', '-a', tag, '-m', message]);
        wf.releaseTag = tag;
        console.log(`[workflow] Tagged ${tag}`);
      } catch (e) {
        console.warn(`[workflow] Auto-tag failed: ${e.message}`);
      }
    }

    // Auto-push (push commits + tags to remote, triggering CD)
    if (dep.auto_deploy) {
      try {
        // Check if remote exists
        execGit(['remote', 'get-url', 'origin']);
        execGit(['push', 'origin', 'main']);
        if (wf.releaseTag) execGit(['push', 'origin', wf.releaseTag]);
        console.log(`[workflow] Pushed to origin/main${wf.releaseTag ? ` with tag ${wf.releaseTag}` : ''}`);
        writeChangelog(wf);
      } catch (e) {
        // No remote or push failed — not fatal, log and continue
        console.warn(`[workflow] Auto-push failed (no remote or auth issue): ${e.message}`);
      }
    }
  }

  /**
   * Write a deploy changelog entry to the Obsidian daily note after pushing to production.
   */
  function writeChangelog(wf) {
    try {
      const { execFileSync } = require('child_process');
      const projectName = config.name || path.basename(projectRoot);
      const execGit = (args) => execFileSync('git', args, { cwd: projectRoot, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();

      const { path: dailyPath, yyyy, mm, dd, hhmm } = obsidianDailyPath();

      // Get commits between previous tag and current tag (or HEAD)
      const tag = wf.releaseTag;
      let commits = [];
      try {
        const prefix = (config.deployment || {}).tag_prefix || 'v';
        let range = tag;
        try {
          const prevTag = execGit(['describe', '--tags', '--abbrev=0', `${tag}^`, '--match', `${prefix}*`]);
          if (prevTag) range = `${prevTag}..${tag}`;
        } catch {}
        const log = execGit(['log', range, '--oneline', '--no-decorate']);
        if (log) commits = log.split('\n').slice(0, 10);
      } catch {}

      if (commits.length === 0) {
        commits = [wf.input || 'release'];
      }

      const lines = [`\\n### ${hhmm} — ${projectName} deployed ${tag || ''}`];
      for (const c of commits) {
        const sp = c.indexOf(' ');
        const msg = sp > 0 ? c.slice(sp + 1) : c;
        lines.push(`- ${msg}`);
      }
      const content = lines.join('\\n');
      obsidianAppend(dailyPath, content, yyyy, mm, dd, `Changelog for ${projectName} ${tag || ''}`.trim());
    } catch (e) {
      console.warn(`[workflow] Failed to write changelog: ${e.message}`);
    }
  }

  function buildFeedbackHistory(wf) {
    if (!wf.feedback || wf.feedback.length === 0 || wf.round <= 1) return '';

    // Group by round
    const byRound = {};
    for (const fb of wf.feedback) {
      const r = fb.round || 1;
      if (!byRound[r]) byRound[r] = [];
      byRound[r].push(fb);
    }

    const rounds = Object.keys(byRound).map(Number).sort((a, b) => a - b);
    // Only include last 3 rounds to keep prompt size manageable
    const recentRounds = rounds.slice(-3);

    let history = '\n\n## Previous Feedback History\n\nThis is round ' + wf.round + '. Here is feedback from previous rounds — use this context to avoid repeating already-fixed issues and to verify that prior fixes actually worked.\n';

    for (const r of recentRounds) {
      history += `\n### Round ${r}\n`;
      for (const fb of byRound[r]) {
        // Truncate long feedback to keep prompt size reasonable
        const text = fb.feedback.length > 500 ? fb.feedback.slice(0, 500) + '... (truncated)' : fb.feedback;
        history += `**${fb.role}** (${fb.step}): ${text}\n\n`;
      }
    }

    return history;
  }

  // --- Knowledge compounding: learnings injection ---
  const ROLE_DOMAIN_MAP = {
    'architect': ['architecture'],
    'frontend dev': ['frontend'],
    'backend dev': ['backend'],
    // Monolithic builders own the whole change — give them the full dev-domain
    // union. These were MISSING until 2026-07-03: iOS Dev (example-ios's builder since
    // May) and Fullstack Dev silently received zero learnings because the
    // role lookup returned no domains.
    'fullstack dev': ['frontend', 'backend', 'architecture'],
    'ios dev': ['frontend', 'backend', 'architecture'],
    'android dev': ['frontend', 'backend', 'architecture'],
    'devops': ['devops'],
    'qa': ['qa'],
    'security': ['security'],
    'code reviewer': ['architecture', 'frontend', 'backend'],
    'designer': ['frontend'],
    'pm': ['workflow'],
    'ceo': [],
    'brand': [],
    'marketing': [],
    'ux': ['frontend'],
  };

  /**
   * Read a learning file with YAML frontmatter.
   * Returns { title, date, severity, tags, component, content } or null.
   */
  function readLearningFile(filePath) {
    try {
      const raw = fs.readFileSync(filePath, 'utf-8');
      const fmMatch = raw.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
      if (!fmMatch) return null;
      const fm = {};
      for (const line of fmMatch[1].split('\n')) {
        const m = line.match(/^(\w+):\s*(.*)$/);
        if (m) {
          let val = m[2].trim();
          if (val.startsWith('"') && val.endsWith('"')) val = val.slice(1, -1);
          if (val.startsWith('[') && val.endsWith(']')) val = val.slice(1, -1).split(',').map(s => s.trim());
          fm[m[1]] = val;
        }
      }
      return {
        title: fm.title || path.basename(filePath, '.md'),
        date: fm.date || '',
        severity: fm.severity || 'medium',
        tags: Array.isArray(fm.tags) ? fm.tags : [],
        component: fm.component || 'general',
        content: fmMatch[2].trim(),
        path: filePath,
      };
    } catch { return null; }
  }

  /**
   * Scan a learnings directory for all .md files in category subdirs.
   * Returns array of parsed learning objects.
   */
  function scanLearningsDir(baseDir, domains) {
    const results = [];
    for (const domain of domains) {
      const domainDir = path.join(baseDir, domain);
      if (!fs.existsSync(domainDir)) continue;
      try {
        for (const file of fs.readdirSync(domainDir)) {
          if (!file.endsWith('.md')) continue;
          const learning = readLearningFile(path.join(domainDir, file));
          if (learning) {
            learning.domain = domain;
            results.push(learning);
          }
        }
      } catch {}
    }
    return results;
  }

  /**
   * Score a learning's relevance to a task description.
   * Returns 0-100. Higher = more relevant.
   */
  function scoreLearningRelevance(learning, taskKeywords) {
    let score = 0;
    const tags = learning.tags.map(t => t.toLowerCase());
    const title = learning.title.toLowerCase();
    const content = learning.content.toLowerCase();

    for (const kw of taskKeywords) {
      if (tags.includes(kw)) score += 15;
      if (title.includes(kw)) score += 10;
      if (content.includes(kw)) score += 3;
    }

    // Severity boost
    if (learning.severity === 'high') score += 8;
    else if (learning.severity === 'medium') score += 4;

    return score;
  }

  /**
   * Extract search keywords from a task/PRD description.
   */
  function extractTaskKeywords(text) {
    if (!text) return [];
    const stop = new Set(['the', 'a', 'an', 'and', 'or', 'for', 'to', 'in', 'on', 'of', 'is', 'it', 'this', 'that', 'with', 'as', 'be']);
    const words = text.toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').split(/\s+/).filter(w => w.length > 2 && !stop.has(w));
    // Also extract technical terms
    const techTerms = text.toLowerCase().match(/\b(api|auth|cors|xss|csrf|test|ci|cd|deploy|database|db|sql|html|css|js|typescript|ts|node|react|svelte|vue|next|fastify|express|json|jwt|session|cookie|rate.limit|webhook|websocket|ssr|csr|cache|cdn|proxy|docker|redis|postgres|vitest|jest|playwright|e2e|unit.test)\b/g) || [];
    return [...new Set([...words, ...techTerms])];
  }

  // What this project is built with. Read once per server lifetime — a repo's
  // stack changes about as often as it is rewritten, and a restart re-reads it.
  let projectStacksCache = null;
  function projectStacks() {
    if (projectStacksCache) return projectStacksCache;
    projectStacksCache = learningScope.detectProjectStacks(
      learningScope.collectStackEvidence(projectRoot, fs));
    return projectStacksCache;
  }

  function buildLearningsContext(role, taskDescription) {
    const domains = ROLE_DOMAIN_MAP[role.toLowerCase()] || [];
    if (domains.length === 0) return { text: '', injected: [] };

    // Injection cap — deliberately small. The old behavior used
    // max_entries_per_domain (25) as the injection cap and flooded every prompt
    // with ~25 mostly-irrelevant bullets (81k lifetime injections, effectiveness
    // unmeasurable). max_injected is the per-PROMPT budget; max_entries_per_domain
    // remains the curator's per-domain file cap.
    const maxEntries = (config.learnings && config.learnings.max_injected) || 6;
    const { LEARNINGS_DIR } = require('@build-studio/shared/constants');
    const builtinDir = path.join(__dirname, '../../docs/learnings');
    const crossProjectDir = LEARNINGS_DIR;
    const projectDir = path.join(projectRoot, 'docs/learnings');

    // Three-tier scan: project > cross-project (shared ~/.build-studio/learnings) > built-in
    const builtinLearnings = scanLearningsDir(builtinDir, domains);
    const crossProjectLearnings = scanLearningsDir(crossProjectDir, domains);
    const projectLearnings = scanLearningsDir(projectDir, domains);
    const allLearnings = [
      ...projectLearnings.map(l => ({ ...l, source: 'project' })),
      ...crossProjectLearnings.map(l => ({ ...l, source: 'cross-project' })),
      ...builtinLearnings.map(l => ({ ...l, source: 'builtin' })),
    ];

    // Drop framework trivia that cannot apply here. General learnings — the
    // ones that actually get applied — are never filtered. See learning-scope.js.
    const stacks = projectStacks();
    const scoped = allLearnings.filter((l) => learningScope.isLearningEligible(l.tags, stacks));

    if (scoped.length === 0) return { text: '', injected: [] };

    // If we have a task description, score and rank by relevance
    // Otherwise, include all (capped)
    const keywords = extractTaskKeywords(taskDescription || '');
    let selected;

    if (keywords.length > 0) {
      // Score each learning
      for (const l of scoped) {
        l.relevance = scoreLearningRelevance(l, keywords);
      }
      // Relevance is the ONLY admission ticket. The old `|| severity === 'high'`
      // bypass admitted every high-severity entry in the role's domains
      // regardless of the task — the main source of prompt flooding.
      selected = scoped
        .filter(l => l.relevance > 0)
        .sort((a, b) => b.relevance - a.relevance)
        .slice(0, maxEntries);
      // Safety net: nothing matched → the 2 highest-severity entries only.
      if (selected.length === 0) {
        selected = scoped
          .filter(l => l.severity === 'high')
          .slice(0, 2);
      }
    } else {
      // No keywords — include all, prioritize high severity
      selected = scoped
        .sort((a, b) => {
          const sev = { high: 3, medium: 2, low: 1 };
          return (sev[b.severity] || 0) - (sev[a.severity] || 0);
        })
        .slice(0, maxEntries);
    }

    if (selected.length === 0) return { text: '', injected: [] };

    // Deduplicate by title (project entries take priority over global)
    const seen = new Set();
    const deduped = [];
    for (const l of selected) {
      const key = l.title.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        deduped.push(l);
      }
    }

    const MAX_CONTENT = 250;
    let ctx = '\n\n## Known Learnings — apply these, they are verified pitfalls\n\n';
    for (const l of deduped) {
      const sev = l.severity === 'high' ? '🔴' : l.severity === 'medium' ? '🟡' : '⚪';
      const body = l.content.length > MAX_CONTENT ? l.content.slice(0, MAX_CONTENT) + '…' : l.content;
      ctx += `${sev} **${l.title}** — ${body}\n\n`;
    }
    // Self-reported usage is the effectiveness signal that decides which
    // learnings survive (never-applied entries get archived). Honest "none" is
    // a valid and useful answer.
    ctx += `In your feedback POST, include the line \`**Learnings applied:** <exact titles of the entries above that materially changed what you did, comma-separated, or "none">\`. Only list a learning if it actually altered your approach — "none" is a perfectly good answer.\n`;
    return {
      text: ctx,
      injected: deduped.map(l => ({ title: l.title, tags: l.tags, severity: l.severity, domain: l.domain })),
    };
  }

  // --- Learnings effectiveness tracking ---
  const LEARNINGS_STATS_PATH = path.join(require('@build-studio/shared/constants').BUILD_STUDIO_DIR, 'learnings-stats.json');

  function loadLearningsStats() {
    try {
      if (fs.existsSync(LEARNINGS_STATS_PATH)) {
        return migrateLegacyStats(JSON.parse(fs.readFileSync(LEARNINGS_STATS_PATH, 'utf8')));
      }
    } catch {}
    return { entries: {} };
  }

  /**
   * Retire `timesCited` and `recurrences`.
   *
   * Both come from the keyword-citation era, which "cited" 67% of injections on
   * coincidence, and NEITHER has been written since self-reporting replaced it.
   * They read as live metrics — a `recurrences: 5536` total invites the
   * conclusion that recurrence is being measured, when nothing measures it. A
   * dead counter that looks alive is worse than no counter.
   *
   * The values are not thrown away: they move under `legacy` on the entry, and
   * the whole file is backed up once before the first rewrite.
   */
  function migrateLegacyStats(stats) {
    if (!stats || !stats.entries || stats.legacyRetiredAt) return stats || { entries: {} };
    let touched = false;
    for (const entry of Object.values(stats.entries)) {
      if (!entry || typeof entry !== 'object') continue;
      if (entry.timesCited === undefined && entry.recurrences === undefined) continue;
      entry.legacy = {
        note: 'keyword-citation era; not written since self-reporting replaced it',
        timesCited: entry.timesCited,
        recurrences: entry.recurrences,
      };
      delete entry.timesCited;
      delete entry.recurrences;
      touched = true;
    }
    if (touched) {
      try {
        const backup = LEARNINGS_STATS_PATH.replace(/\.json$/, `.pre-legacy-retire.json`);
        if (!fs.existsSync(backup)) fs.copyFileSync(LEARNINGS_STATS_PATH, backup);
      } catch {}
    }
    stats.legacyRetiredAt = new Date().toISOString();
    return stats;
  }

  function saveLearningsStats(stats) {
    try {
      const dir = path.dirname(LEARNINGS_STATS_PATH);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(LEARNINGS_STATS_PATH, JSON.stringify(stats, null, 2));
    } catch {}
  }

  // --- Project-state cost tracking ---

  function parseTok(s) {
    if (!s) return 0;
    const m = s.trim().replace(/\s*tok\s*$/i, '').match(/^([\d.]+)([kKmM]?)$/);
    if (!m) return 0;
    const n = parseFloat(m[1]);
    return m[2].toLowerCase() === 'm' ? Math.round(n * 1_000_000)
         : m[2].toLowerCase() === 'k' ? Math.round(n * 1000) : Math.round(n);
  }

  function fmtTok(n) {
    return n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M`
         : n >= 1000 ? `${Math.round(n / 1000)}k`
         : String(n);
  }

  function sumWorkflowTokens(wf) {
    let t = 0;
    for (const step of Object.values(wf.steps || {})) {
      // Use cumulativeTokens if available (captures tokens across review/fix cycles)
      if (step.cumulativeTokens) {
        t += step.cumulativeTokens.inputTokens + step.cumulativeTokens.outputTokens;
      }
      // Also count current agents (not yet captured to cumulative)
      for (const a of (step.agents || [])) {
        if (a.tokenUsage) t += a.tokenUsage.inputTokens + a.tokenUsage.outputTokens;
      }
    }
    for (const ts of Object.values(wf.taskExecution?.taskStates || {})) {
      if (ts.cumulativeTokens) {
        t += ts.cumulativeTokens.inputTokens + ts.cumulativeTokens.outputTokens;
      }
      // Count current agents not yet captured
      for (const a of (ts.agents || [])) {
        if (a.tokenUsage) t += a.tokenUsage.inputTokens + a.tokenUsage.outputTokens;
      }
    }
    return t;
  }

  function updateProjectStateCost(wf) {
    const psFile = path.join(docsPath, 'project-state.md');
    if (!fs.existsSync(psFile)) return;

    const prdMatch = (wf.input || '').match(/PRD-\d+[a-z]*/i);
    if (!prdMatch) return;
    const prdId = prdMatch[0].toUpperCase();

    const wfTokens = sumWorkflowTokens(wf);
    if (wfTokens === 0) return;

    const lines = fs.readFileSync(psFile, 'utf8').split('\n');

    // Find the first table inside the ## Backlog section
    let headerIdx = -1;
    let inBacklog = false;
    for (let i = 0; i < lines.length; i++) {
      if (/^## Backlog\b/i.test(lines[i])) { inBacklog = true; continue; }
      if (inBacklog && /^## /.test(lines[i])) break;
      if (inBacklog && /^\|.*\|.*\|/.test(lines[i]) && !/^[|\s-]+$/.test(lines[i])) {
        headerIdx = i;
        break;
      }
    }
    if (headerIdx === -1) return;
    const sepIdx = headerIdx + 1;

    // Add Cost column to header + separator if not present
    if (!/Cost/i.test(lines[headerIdx])) {
      lines[headerIdx] = lines[headerIdx].trimEnd().replace(/\|$/, '| Cost |');
      lines[sepIdx]    = lines[sepIdx].trimEnd().replace(/\|$/, '| --- |');
    }

    // Count data columns from (possibly updated) header
    const numCols = lines[headerIdx].split('|').length - 2;

    // Find PRD row and update cost cell
    for (let i = sepIdx + 1; i < lines.length; i++) {
      if (!lines[i].startsWith('|')) break;
      if (!new RegExp(`\\b${prdId}\\b`, 'i').test(lines[i])) continue;

      const cells = lines[i].split('|').map(c => c.trim());
      // Pad to numCols data cells (+ 2 for leading/trailing empty)
      while (cells.length - 2 < numCols) cells.splice(-1, 0, '—');

      const existing = parseTok(cells[numCols] === '—' || cells[numCols] === '-' ? '' : cells[numCols]);
      cells[numCols] = fmtTok(existing + wfTokens);
      lines[i] = '| ' + cells.slice(1, -1).join(' | ') + ' |';
      break;
    }

    // Recompute project total from all Cost column values
    let totalTokens = 0;
    for (let i = sepIdx + 1; i < lines.length; i++) {
      if (!lines[i].startsWith('|')) break;
      const cells = lines[i].split('|').map(c => c.trim());
      if (cells.length - 2 >= numCols) totalTokens += parseTok(cells[numCols]);
    }

    // Update or insert total line before the table
    const totalRe = /^\*\*Total AI usage:\*\*/;
    let totalIdx = -1;
    for (let i = headerIdx - 1; i >= 0; i--) {
      if (totalRe.test(lines[i])) { totalIdx = i; break; }
      if (/^## /.test(lines[i])) break;
    }
    const totalLine = `**Total AI usage:** ${fmtTok(totalTokens)} tokens`;
    if (totalIdx !== -1) {
      lines[totalIdx] = totalLine;
    } else {
      // Insert before the table with a blank line separator
      lines.splice(headerIdx, 0, totalLine, '');
    }

    fs.writeFileSync(psFile, lines.join('\n'), 'utf8');
    console.log(`[workflow] project-state.md: ${prdId} +${fmtTok(wfTokens)} tok, project total ${fmtTok(totalTokens)} tok`);
  }

  state.registerCompletionHook(updateProjectStateCost);

  // Pricing moved to lib/token-pricing.js. The table that lived here had two
  // keys — `opus` and `sonnet`, at Opus 4.x rates — and resolved with
  // `TOKEN_COSTS[model] || TOKEN_COSTS.sonnet`. Every model id actually in use
  // (`claude-opus-5[1m]`, `gpt-5.6-sol`, `openrouter/…`) matched neither, so
  // every agent everywhere was priced at Sonnet 4.x and nobody noticed. An
  // unknown model now prices to null instead of to the cheapest row.

  /**
   * The directory Claude Code keeps a cwd's transcripts in.
   *
   * It slugifies the working directory by replacing BOTH `/` and `.` with `-`.
   * This used to replace only `/`, which is correct for a project root and
   * wrong for every agent that runs in a worktree: `tmp/.worktrees/qa-tests-X`
   * became `tmp-.worktrees-qa-tests-X` where Claude wrote `tmp--worktrees-...`
   * (two dashes — one from the slash, one from the dot).
   *
   * The lookup then found no directory and the agent reported no usage at all.
   * It failed silently and selectively: agents launched in the project root
   * were measured, agents in worktrees were invisible — which is qa_tests,
   * fix agents, and every task_execution on a project that uses worktrees. 34
   * such transcript directories existed on this machine when it was found.
   */
  function claudeProjectSlug(agentCwd) {
    return String(agentCwd || '').replace(/[/.]/g, '-');
  }

  /**
   * Token usage for ONE agent.
   *
   * `sessionId` is what makes the answer an agent's own. Without it this fell
   * back to "every transcript in the project touched during the agent's time
   * window", and a review step runs six agents concurrently in the same cwd —
   * so each was charged for all six, plus any other Claude session open in that
   * project. Measured on a fazon review round (2026-08-22): one reviewer was
   * reported at 1,711,835 cache-read tokens against a real 421,411, and the
   * round totalled $41.67 against ~4x fewer tokens than that implies. The
   * owner's own terminal session in the same project — 873M cache-read tokens
   * on the day — was being swept in too.
   *
   * The window still applies as a second filter: a resumed session's transcript
   * carries turns from before this agent started.
   *
   * @param {string|null} sessionId  the agent's cliSessionId; without it the
   *   result is null rather than a guess, because a wrong number that looks
   *   precise is worse than no number.
   */
  function computeTokenUsage(startedAt, completedAt, agentCwd, modelShortName, sessionId) {
    try {
      const os = require('os');
      const claudeDir = path.join(os.homedir(), '.claude', 'projects', claudeProjectSlug(agentCwd));
      if (!fs.existsSync(claudeDir)) return null;
      if (!sessionId) return null;

      const start = new Date(startedAt).getTime();
      const end = new Date(completedAt).getTime();

      // This agent's transcript only: the file is named for the session id.
      // Each response counts once, and the advisor's share apart
      // (lib/claude-usage.js); a file untouched in the run window is skipped.
      const filePath = path.join(claudeDir, `${sessionId}.jsonl`);
      let sum = null;
      if (fs.existsSync(filePath) && fs.statSync(filePath).mtimeMs >= start - 5000) {
        sum = claudeUsage.sumTranscript(fs.readFileSync(filePath, 'utf8'), { startMs: start, endMs: end });
      }
      const found = !!(sum && sum.found);
      const { inputTokens, outputTokens, cacheCreate, cacheRead } = found ? sum.tokens : { inputTokens: 0, outputTokens: 0, cacheCreate: 0, cacheRead: 0 };

      // The session's subagents keep their own transcripts; without them an
      // agent that delegates looks cheaper than it was (subagent-usage.js).
      const subs = subagentUsage(claudeDir, sessionId, start, end, (m, t) => tokenPricing.costUSD(m, t));
      if (!found && !subs) return null;

      // null when the model is not in the rate table — the caller renders that
      // as "not priced" rather than summing it as zero.
      const executorCost = found ? tokenPricing.costUSD(modelShortName, { inputTokens, outputTokens, cacheRead, cacheCreate }) : 0;
      // The advisor bills at its own model's rates, on top of the executor.
      const advisor = found ? claudeUsage.advisorSummary(sum.advisor, (m, t) => tokenPricing.costUSD(m, t)) : null;
      const cost = advisor && executorCost !== null
        ? (advisor.costUSD === null ? null : Math.round((executorCost + advisor.costUSD) * 10000) / 10000)
        : executorCost;
      return withSubagents({ inputTokens, outputTokens, cacheCreate, cacheRead, costUSD: cost, model: modelShortName || null, ...(advisor ? { advisor } : {}) }, subs);
    } catch (_) {
      return null;
    }
  }

  // ── OpenCode telemetry (FU-1) ─────────────────────────────────────────────
  // opencode agents launch with `--format json | tee <events.jsonl>`; on
  // completion we harvest real tokens + cost into agent.tokenUsage (synchronously,
  // so the values land in the same state save) and resolve the actual serving
  // model asynchronously (opencode export reads local session storage).
  function makeActualModelPatcher(wfId, findAgent) {
    return (model) => {
      try {
        const fresh = state.loadWorkflow();
        if (!fresh || fresh.id !== wfId) return;
        const target = findAgent(fresh);
        if (!target || target.actualModel) return;
        target.actualModel = model;
        state.saveWorkflow(fresh);
        broadcast('workflow-updated', {});
      } catch (_) {}
    };
  }

  // ── Codex telemetry ───────────────────────────────────────────────────────
  // The third CLI had no usage at all: computeTokenUsage needs a session id and
  // only Claude gets one at launch, so every Codex agent reported nothing. That
  // blind spot follows role assignment — where a project runs its monolithic
  // builder on Codex, the most expensive step in the run had no cost attached.
  //
  // `codex exec` cannot be given a session id, but it prints the one it chose,
  // and the launcher already pipes the pane to <window>-<wfid>.log. See
  // lib/codex-telemetry.js for why that beats matching on a time window.
  function captureCodexTelemetry(wf, agent) {
    try {
      if (!agent || agent.cli !== 'codex' || !agent.window || agent.tokenUsage) return;
      const logFile = path.join(logsPath, `${agent.window}-${wf.id}.log`);
      const got = codexTelemetry.captureFromLog(logFile);
      if (!got) return;   // unreadable id or missing rollout: no usage beats a guess
      const u = got.usage;
      agent.cliSessionId = agent.cliSessionId || got.sessionId;
      agent.tokenUsage = {
        inputTokens: u.inputTokens,
        outputTokens: u.outputTokens,
        cacheCreate: u.cacheCreate,
        cacheRead: u.cacheRead,
        reasoningTokens: u.reasoningTokens,
        // Price on the model the ROLLOUT reports, not agent.model — the latter
        // is the literal "codex" for these agents and prices to nothing.
        costUSD: tokenPricing.costUSD(u.model || agent.model, u),
        model: u.model || agent.model || null,
        source: 'codex-rollout',
      };
    } catch (_) { /* telemetry is advisory — never break a completion path */ }
  }

  function captureOpencodeTelemetry(wf, agent, findAgent) {
    try {
      if (!agent || agent.cli !== 'opencode' || !agent.window) return;
      const eventsFile = path.join(logsPath, `${agent.window}-${wf.id}.events.jsonl`);
      const sessionId = opencodeTelemetry.captureFromEvents(agent, eventsFile);
      if (!sessionId || agent.actualModel) return;
      opencodeTelemetry.resolveActualModel(sessionId)
        .then((model) => { if (model) makeActualModelPatcher(wf.id, findAgent)(model); })
        .catch(() => {});
    } catch (_) {}
  }

  // Final sweep at workflow completion (called from writeWorklog — the
  // completion choke point): catches opencode agents that ended WITHOUT a
  // feedback POST (error/stalled) — their events files hold real usage too.
  function sweepOpencodeTelemetry(wf) {
    try {
      // Both non-Claude CLIs, and both for the same reason: an agent that ended
      // WITHOUT posting feedback (errored, stalled, reaped) never reached the
      // per-completion capture, but its files hold real usage all the same.
      for (const [stepName, step] of Object.entries(wf.steps || {})) {
        for (const a of (step.agents || [])) {
          if (!a || !a.window) continue;
          if (a.cli === 'opencode') captureOpencodeTelemetry(wf, a, (f) => (f.steps?.[stepName]?.agents || []).find(x => x.window === a.window));
          if (a.cli === 'codex') captureCodexTelemetry(wf, a);
        }
      }
      for (const [k, ts] of Object.entries(wf.taskExecution?.taskStates || {})) {
        for (const a of (ts.agents || [])) {
          if (!a || !a.window) continue;
          if (a.cli === 'opencode') captureOpencodeTelemetry(wf, a, (f) => (f.taskExecution?.taskStates?.[k]?.agents || []).find(x => x.window === a.window));
          if (a.cli === 'codex') captureCodexTelemetry(wf, a);
        }
      }
    } catch (_) {}
  }

  function trackLearningsEffectiveness(injectedLearnings, feedbackText) {
    if (!injectedLearnings || injectedLearnings.length === 0 || !feedbackText) return;
    const stats = loadLearningsStats();

    // Self-reported usage: agents that received a Known Learnings block are asked
    // to include `**Learnings applied:** <titles | none>` in their feedback.
    // This replaces the old keyword-citation heuristic (≥2 title-word hits in
    // feedback prose), which "cited" 67% of 81k injections on coincidence and
    // made effectiveness unmeasurable.
    const appliedLine = feedbackText.match(/\*\*Learnings applied:\*\*\s*([^\n]+)/i);
    const appliedRaw = appliedLine ? appliedLine[1].toLowerCase() : '';
    const appliedIsNone = /^\s*[-"'`]*none/.test(appliedRaw);

    for (const l of injectedLearnings) {
      const key = l.title.toLowerCase();
      if (!stats.entries[key]) {
        stats.entries[key] = { title: l.title, severity: l.severity, domain: l.domain, timesInjected: 0, timesApplied: 0, injectionsSinceApplied: 0, lastSeen: null, lastApplied: null };
      }
      const entry = stats.entries[key];
      // Per-project counters. The global rate answers "is the system working";
      // only this answers "is it working in the project I am actually in",
      // which is the question that decides whether to keep feeding it.
      const projectKey = (config && config.name) || 'unknown';
      if (!entry.byProject) entry.byProject = {};
      if (!entry.byProject[projectKey]) {
        entry.byProject[projectKey] = { timesInjected: 0, timesApplied: 0, lastSeen: null, lastApplied: null };
      }
      const perProject = entry.byProject[projectKey];
      perProject.timesInjected++;
      perProject.lastSeen = new Date().toISOString();
      // Legacy fields from the keyword era (timesCited/recurrences) are left
      // untouched on old entries; new counters start from this deploy.
      if (entry.timesApplied === undefined) entry.timesApplied = 0;
      if (entry.injectionsSinceApplied === undefined) entry.injectionsSinceApplied = 0;
      entry.timesInjected++;
      entry.lastSeen = new Date().toISOString();

      // Match: the applied line names this learning (normalized substring either
      // direction, so truncated or slightly-reworded titles still count).
      const norm = (s) => s.replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
      const normTitle = norm(key);
      const applied = !appliedIsNone && appliedRaw && (norm(appliedRaw).includes(normTitle) || normTitle.length > 20 && norm(appliedRaw).includes(normTitle.slice(0, 40)));
      if (applied) {
        entry.timesApplied++;
        entry.injectionsSinceApplied = 0;
        entry.lastApplied = entry.lastSeen;
        perProject.timesApplied++;
        perProject.lastApplied = entry.lastSeen;
      } else {
        entry.injectionsSinceApplied++;
      }
    }

    saveLearningsStats(stats);
  }

  // Archive learnings that keep being injected but never get applied. Runs when
  // capture_learnings completes — low frequency, and by then the run's feedback
  // has already updated the stats. Only project-tier and cross-project files are
  // eligible (builtins ship with the tool). Files move to <dir>/_archive/<domain>/
  // so nothing is lost — restore by moving back.
  const LEARNINGS_ARCHIVE_THRESHOLD = 30; // injections without a single "applied"
  function archiveStaleLearnings() {
    const moved = [];
    let movedInProject = false;
    const touchedOutsideLearnings = new Set();
    try {
      const stats = loadLearningsStats();
      const { LEARNINGS_DIR } = require('@build-studio/shared/constants');
      const allDomains = Object.values(ROLE_DOMAIN_MAP).flat();
      const domains = [...new Set(allDomains)];
      const projectLearningsDir = path.join(projectRoot, 'docs/learnings');
      for (const baseDir of [projectLearningsDir, LEARNINGS_DIR]) {
        for (const l of scanLearningsDir(baseDir, domains)) {
          const entry = stats.entries[l.title.toLowerCase()];
          if (!entry || !entry.injectionsSinceApplied) continue;
          if (entry.injectionsSinceApplied < LEARNINGS_ARCHIVE_THRESHOLD) continue;
          // Not a plain rename: links into and out of the moved file are
          // rewritten, and an entry whose move would break a link is kept
          // where it is (lib/learnings-archive.js). In the project, inbound
          // links are looked for across all of docs/, which is what a docs
          // link check reads.
          const r = learningsArchive.archiveLearning({
            file: l.path, baseDir, domain: l.domain,
            scanRoot: baseDir === projectLearningsDir ? path.join(projectRoot, 'docs') : baseDir,
          });
          if (!r.archived) {
            console.warn(`[learnings] not archiving ${l.domain}/${path.basename(l.path)}: ${r.reason}`);
            continue;
          }
          if (r.rewritten.length) console.log(`[learnings] archived ${l.domain}/${path.basename(l.path)}, links rewritten in ${r.rewritten.length} file(s)`);
          moved.push(`${l.domain}/${path.basename(l.path)}`);
          if (baseDir === projectLearningsDir) {
            movedInProject = true;
            // Rewritten links outside docs/learnings (e.g. in project-state.md)
            // must land in the same commit, or the tree is broken in between.
            for (const f of r.rewritten) {
              const rel = path.relative(projectRoot, f);
              if (!rel.startsWith(`docs${path.sep}learnings`)) touchedOutsideLearnings.add(rel);
            }
          }
        }
      }
      if (moved.length > 0) console.log(`[learnings] archived ${moved.length} stale entries (≥${LEARNINGS_ARCHIVE_THRESHOLD} injections, never applied): ${moved.join(', ')}`);
      // Commit the project-tier moves. renameSync alone leaves the project git
      // tree dirty (deletions + untracked _archive files) — it accumulates run
      // over run and reads as "learnings not getting checked in". The
      // cross-project LEARNINGS_DIR is not a git repo, so nothing to commit there.
      // Runs post-merge (capture_learnings is after merge_to_main), so the
      // checkout is on the default branch — the right place for these doc moves.
      if (movedInProject) {
        try {
          const { execFileSync } = require('child_process');
          execFileSync('git', ['add', '-A', 'docs/learnings', ...touchedOutsideLearnings], { cwd: projectRoot, stdio: ['pipe', 'pipe', 'pipe'] });
          execFileSync('git', ['commit', '-m', `docs(learnings): archive ${moved.length} stale never-applied entr${moved.length === 1 ? 'y' : 'ies'}`], { cwd: projectRoot, stdio: ['pipe', 'pipe', 'pipe'] });
          console.log(`[learnings] committed archive moves to docs/learnings`);
        } catch (ce) {
          console.log(`[learnings] archive commit failed (moves left uncommitted): ${ce.message}`);
        }
      }
    } catch (e) {
      console.log(`[learnings] archive sweep failed (non-fatal): ${e.message}`);
    }
    return moved;
  }

  /**
   * Unified fix flow: collect feedback from a failing step, launch the planner
   * to create targeted fix tasks, then execute them one by one with code review.
   *
   * Used by: code_review, qa_validation, ac_verification, security_audit, demo_review
   * send_to_devs handlers.
   */
  function launchFixPlan(wf, sourceStep, feedback, notes, prdId) {
    wf.steps[sourceStep].status = 'completed';
    wf.fixSource = sourceStep; // track where the fix originated
    // What this QA round tested and found, for the next round: if the fix
    // changes nothing, that round carries this forward (lib/qa-unchanged.js).
    if (sourceStep === 'qa_validation') {
      wf.lastQaReport = qaUnchangedLib.qaReportRecord({ cwd: projectRoot, round: wf.round, startHead: wf.qaTestedHead, feedback });
    }
    if (lean.isLean(wf)) return launchLeanFix(wf, feedback, notes);
    wf.currentStep = 'fix_plan';

    const roleList = (config.roles.execution || []).map(r => `- ${r.role} (/${r.skill})`).join('\n');
    const plannerAgent = [{
      role: 'Fix Planner', window: 'fix-planner', status: 'pending', reportFeedback: true,
      instruction: `## YOU ARE A FIX PLANNER — NOT A FIX EXECUTOR — READ THIS FIRST

**Your job is to produce a JSON plan of fix tasks based on the review feedback below. You do NOT write code. You do NOT fix bugs yourself. You do NOT run tests. Each task in your plan is dispatched to a separate Dev agent for execution.**

**FORBIDDEN FEEDBACK FORMAT** — your feedback will be REJECTED if you use any of these patterns:
- \`**All issues addressed:** yes|no\` / \`**Committed:** <hash>\` / \`### Changes\` (fix-report format — you plan fixes, you don't execute them)
- \`**Approved:** yes|no\` / \`**Blocking:** N\` / \`### Findings\` (review format — you are not re-reviewing; you trust the upstream review and plan against it)
- Any phrasing that implies you made code changes or ran tests

**REQUIRED FEEDBACK FORMAT** — your feedback MUST contain a \`\`\`json code block with a \`tasks\` array. Each task object specifies the fix to make + the role to assign it to. The workflow parses this JSON and launches one Dev agent per task. Plain text or prose-only feedback will be rejected.

**IF THE UPSTREAM FEEDBACK IS EMPTY OR AMBIGUOUS:** Output \`{ "tasks": [] }\` and explain in a short prose note why no fix tasks are needed (or why the feedback was unparseable). The workflow handles 0-task plans as "no fixes needed" and advances to the next step.

---

PRD path: ${wf.prdPath}

Use the /fix_planner skill. A post-implementation review step ("${sourceStep}") found blocking issues.

## Available execution roles:
${roleList}

**CHOOSING THE RIGHT ROLE PER TASK.** When multiple execution roles are
listed above, the right role for each task is determined by the FILES the
task will modify — NOT by which role ran the original task_execution.
Mapping:
- Swift / SwiftUI / iOS APIs / \`.xcodeproj\` / iOS test targets / \`.entitlements\` / \`PrivacyInfo.xcprivacy\` / \`Info.plist\` → \`/ios_dev\`
- HTML / CSS / JS / TS / React / Svelte / Vue / Astro / Vite / Tailwind / web frameworks → \`/frontend_dev\`
- Server code (Node/Go/Python backends), SQL migrations, API contracts, server-side auth → \`/backend_dev\`
- Kotlin / Jetpack Compose / Android Studio → \`/android_dev\`
- Infrastructure-as-code, CI YAML, Docker / Kubernetes → \`/devops\`

If a task touches files predominantly owned by one role, assign that role.
Cross-cutting work goes to the role whose conventions cover the MAJORITY
of the change. **Do not default to whichever role ran the previous
task_execution.** The fix loop is the right place to correct mis-assigned
work — if task_execution ran as Frontend Dev but the actual fix is in
Swift files, the fix task assignment is iOS Dev.

## Feedback from ${sourceStep}

${feedback}
${notes ? `\n## User Notes\n\n${notes}` : ''}

Analyze the feedback and produce a JSON fix plan. Your final output MUST include a \`\`\`json code block containing a "tasks" array — this is machine-parsed.

**A finding only the owner can clear is not a task.** Some blocking findings are not development work: a check that needs the owner's physical device or accounts, a store or console action, a product decision. Do not invent a task for one (an agent would only fake its evidence). Instead, under a heading exactly \`### Owner action required\`, list the concrete steps the owner must take, where the result goes, and what happens after. The workflow shows that section to the owner as the reason the run is waiting.

**POSTING THE PLAN — write it to a file, then send the file.** Build the JSON in
a file in the system temp directory — never in the project directory — and post
it with \`--data-binary @<file>\`:

    f="$(mktemp "\${TMPDIR:-/tmp}/bs-feedback.XXXXXX")"
    curl -s -X POST http://localhost:${config.port}/api/workflow/feedback \\
      -H 'Content-Type: application/json' --data-binary @"$f"
    rm -f "$f"   # once the POST returned {"ok":true}

Do NOT assemble the payload inline in a shell string, a heredoc, or a multi-line
\`python3 -c\`. Quoting has silently destroyed a real plan that way: the shell
mangled the script, the POST still returned \`{"ok":true}\`, and only the prose
summary arrived — the 4-task plan sat unread in the scratchpad while the run
stalled. The server now rejects a plan-less POST, so a mangled payload costs you
a retry rather than the run.

${EFFICIENCY_INSTRUCTIONS}`,
    }];
    wf.steps.fix_plan = { status: 'running', agents: launchWorkflowAgents(wf, plannerAgent, { useWorktrees: false }) };
    state.saveWorkflow(wf);
  }

  // A lean fix round has no fix planner. The review's findings go to the
  // builder's role as one task, the builder orchestrates the fix, and the
  // re-review reads only what this round changes — so the round's starting
  // commit is recorded here.
  function launchLeanFix(wf, feedback, notes, { name = 'Fix the review findings' } = {}) {
    const builder = resolveBuilderRole(config, { role: wf.builderRole });
    let base = null;
    try {
      base = require('child_process').execFileSync('git', ['rev-parse', 'HEAD'], { cwd: projectRoot, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
    } catch (_) { /* no base: the re-review falls back to the whole branch */ }
    wf.leanFixBase = base || null;
    wf.fixPlan = {
      lean: true,
      tasks: [{
        id: `lean-fix-r${wf.round || 1}`,
        name,
        description: feedback,
        notes: notes || null,
        roles: builder ? [builder.role] : [],
      }],
    };
    wf.fixExecutionRound = (wf.fixExecutionRound || 0) + 1;
    wf.currentStep = 'fix_execution';
    wf.steps.fix_execution = { status: 'pending', agents: [], completedTasks: [] };
    state.saveWorkflow(wf);
    const fakeRes = { json: () => {}, status: () => ({ json: () => {} }) };
    try { handleExecutionAdvance(wf, 'launch', notes, fakeRes, {}); } catch (e) {
      console.error('[workflow] lean fix launch failed:', e.message);
    }
  }

  // Detect the project's backlog id prefix from existing item files (e.g. LS,
  // FS). Falls back to a 2-letter uppercase code from the project dir name.
  // Backlog helpers join projectRoot + a RELATIVE docs path; config.docsPath is
  // absolute (path.resolve'd), which path.join would nest into garbage. Always
  // pass this relative form to backlog.js helpers.
  const docsRel = config.docs_path || path.relative(projectRoot, docsPath) || 'docs';
  function detectBacklogPrefix() {
    try {
      const dir = require('../backlog').backlogDir(projectRoot, docsRel);
      const counts = {};
      for (const f of fs.readdirSync(dir)) {
        const m = f.match(/^([A-Z]{2,5})-\d{1,5}\.md$/);
        if (m) counts[m[1]] = (counts[m[1]] || 0) + 1;
      }
      const top = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
      if (top) return top;
    } catch (_) {}
    const base = path.basename(projectRoot).replace(/[^a-zA-Z]/g, '');
    return (base.slice(0, 2) || 'BL').toUpperCase();
  }

  // File-findings proposer: reads a review step's findings and drafts a
  // grouped set of backlog items into a staging dir — it does NOT touch
  // docs/backlog or project-state.md and does NOT commit. The owner reviews
  // the proposal in the hub; commit_findings then files the approved items
  // deterministically (two-place contract) via the engine. Aggressive grouping
  // is the point: the owner does not want 15 findings to become 15 items, each
  // dragging its own bugfix-workflow regression cycle.
  const FINDINGS_PROPOSAL_DIR = path.join(projectRoot, 'tmp', 'finding-proposals');
  function launchFindingsProposal(wf, sourceStep, note) {
    const feedback = ((wf.steps[sourceStep] || {}).agents || [])
      .filter(a => a.feedback).map(a => a.feedback).join('\n\n---\n\n');
    const prefix = detectBacklogPrefix();
    let releases = [];
    try {
      releases = readBacklogGroups(projectRoot, path.relative(projectRoot, docsPath) || 'docs').map(g => g.release);
    } catch (_) {}
    // Clean the staging dir so a re-propose never mixes with a stale run.
    try { fs.rmSync(FINDINGS_PROPOSAL_DIR, { recursive: true, force: true }); } catch (_) {}
    fs.mkdirSync(FINDINGS_PROPOSAL_DIR, { recursive: true });

    const stagingRel = path.relative(projectRoot, FINDINGS_PROPOSAL_DIR);
    const agent = [{
      role: 'Findings Filer', window: 'file-findings', status: 'pending', reportFeedback: true,
      instruction: `## YOU FILE REVIEW FINDINGS AS BACKLOG ITEMS — YOU DO NOT FIX ANYTHING

A review step ("${sourceStep}") produced findings. Your job: turn them into the
SMALLEST sensible set of self-contained backlog items, staged for the owner's
approval. You write ONLY into \`${stagingRel}/\`. You do NOT edit docs/backlog/,
you do NOT edit docs/project-state.md, you do NOT commit, you do NOT fix code.

## GROUPING — BE AGGRESSIVE (this is the whole point)

The owner does not want one item per finding. Minimize item count:
- **Same locus / same subsystem** → one item (e.g. a BLOCKING and a MEDIUM both in publish.ts step-7 → one bug).
- **Small, unrelated one-liners** → combine into ONE "cheap sweep" item EVEN IF unrelated, so they ride a single bugfix workflow and a single regression cycle. The owner explicitly does not want to fix a one-line bug, wait for regression, then fix another one-line bug and wait again.
- Give a **substantial** finding its own item only when its fix + test genuinely needs independent review (most BLOCKING findings; anything large or risky).
- Never merge two things that truly need independent verification just to cut the count.

Aim: 15 findings → a handful of items, not 15.

## TYPE — Bug vs Task

- **Bug**: a defect in behavior that shipped or should work — needs repro test + fix + regression.
- **Task**: non-defect work — refactor, dead-code removal, doc fix, test-only hardening, hygiene.
- A finding that actually needs a PRD (a real feature, multi-surface) → a **Task** titled "Scope PRD for <X>". Findings rarely need this.

## SELF-CONTAINED BODIES (mandatory)

Whoever picks up the item sees only the file — never this review. Each item body MUST have:
- A one-paragraph statement of the problem.
- **Every absorbed finding as its own \`### <SEVERITY> — <short label>\` subsection**, carrying that finding's failure scenario + \`file:line\` anchors. VERIFY each anchor against the CURRENT source before writing it; fix stale line numbers.
- A **Fix design** section (concrete, per the review's suggested direction).
- **Acceptance** bullets, including the regression test each bug needs.

## OUTPUT — write these files, nothing else

For each proposed item, in \`${stagingRel}/\`:
1. \`<tempId>.md\` — the item BODY ONLY (markdown; NO YAML frontmatter — the engine adds it). tempId = a short slug like \`a\`, \`b\`, \`sweep\`.
2. Then write \`${stagingRel}/manifest.json\` LAST (its presence signals you are done):
\`\`\`json
{
  "sourceStep": "${sourceStep}",
  "prefix": "${prefix}",
  "summary": "<N> findings (<b> blocking, <m> medium, <l> low) → <k> items",
  "items": [
    { "tempId": "a", "title": "<concise, specific>", "type": "Bug", "release": "<one of the releases below>",
      "absorbs": ["BLOCKING: <label>", "MEDIUM: <label>"], "bodyFile": "a.md", "rationale": "<why grouped this way>" }
  ]
}
\`\`\`

## PROJECT FACTS

- Backlog id prefix: **${prefix}** (the engine assigns real numbers on commit — your tempIds are placeholders).
- Existing release headings (pick the best fit per item; bugs usually go to a "Bugs — fix next" heading if present, else the earliest active release):
${releases.length ? releases.map(r => `  - ${r}`).join('\n') : '  (none parsed — use "Bugs — fix next")'}
- All items are filed with status Backlog and prd: null (the engine sets these).

## FINDINGS FROM ${sourceStep}

${feedback || '(no findings feedback captured — if truly empty, write a manifest with an empty items array and a note)'}
${note ? `\n## OWNER REGROUPING INSTRUCTIONS (this is a re-proposal — honor these)\n\n${note}\n` : ''}

When done, your final message: one line — "Staged <k> items from <N> findings." The manifest is what the owner reads.

${EFFICIENCY_INSTRUCTIONS}`,
    }];
    wf.findingsProposal = { status: 'running', sourceStep, dir: FINDINGS_PROPOSAL_DIR, agentWindow: 'file-findings', startedAt: new Date().toISOString(), note: note || null };
    // Launch in a dedicated window; keep it OFF wf.steps so it never disturbs
    // the source step's own agents / completion detection.
    launchWorkflowAgents(wf, agent, { useWorktrees: false, stepKey: sourceStep });
    state.saveWorkflow(wf);
  }

  // Read the staged proposal (manifest + each item body). Returns null if the
  // agent hasn't written the manifest yet (still working or never launched).
  function readFindingsProposal() {
    try {
      const manifestPath = path.join(FINDINGS_PROPOSAL_DIR, 'manifest.json');
      if (!fs.existsSync(manifestPath)) return null;
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const items = (manifest.items || []).map(it => {
        let body = '';
        try { body = fs.readFileSync(path.join(FINDINGS_PROPOSAL_DIR, it.bodyFile || `${it.tempId}.md`), 'utf8'); } catch (_) {}
        return { ...it, body };
      });
      return { ...manifest, items };
    } catch (_) { return null; }
  }

  // Deterministically file approved proposal items: allocate a real id, write
  // the item file (frontmatter + body), add the marker line under the chosen
  // release heading (creating it if absent), then commit all of it scoped.
  // Returns { filed: [{id, title}], error? }. The engine owns this — never the
  // agent — so the two-place backlog contract can't be half-applied.
  function commitFindingsItems(approvedItems) {
    const bl = require('../backlog');
    // Prefix is a deterministic project fact — always derive it server-side.
    // Never trust the agent's manifest value (it invented "LA" for a project
    // whose 65 items are all "LS").
    const prefix = detectBacklogPrefix();
    const psFile = bl.backlogIndexPath(projectRoot, docsRel);
    if (!fs.existsSync(psFile)) return { filed: [], error: `${path.relative(projectRoot, psFile)} not found` };
    const filed = [];
    const today = new Date().toISOString().slice(0, 10);
    for (const it of approvedItems) {
      const id = bl.nextItemId(projectRoot, docsRel, prefix);
      const type = ['Bug', 'Task', 'Feature', 'Chore'].includes(it.type) ? it.type : 'Task';
      const release = it.release || 'Bugs — fix next';
      bl.writeItem(projectRoot, docsRel, {
        id, title: it.title || id, type, status: 'Backlog',
        release, created: `${today}T00:00:00.000Z`, prd: null,
        body: (it.body || '').trim() + '\n',
      });
      // Splice the marker line: find/create the release group, append the id.
      const groups = bl.parseBacklogSection(fs.readFileSync(psFile, 'utf8'));
      let group = groups.find(g => g.release === release);
      if (!group) { group = { release, items: [] }; groups.unshift(group); }
      if (!group.items.includes(id)) group.items.push(id);
      bl.writeBacklogSection(projectRoot, docsRel, groups);
      filed.push({ id, title: it.title || id });
    }
    if (filed.length === 0) return { filed: [] };
    // Scoped commit — item files + the backlog index only, race-safe against
    // any concurrently-staging agent.
    try {
      const { execFileSync } = require('child_process');
      const paths = filed.map(f => path.join(path.relative(projectRoot, bl.backlogDir(projectRoot, docsRel)), `${f.id}.md`));
      paths.push(path.relative(projectRoot, psFile));
      execFileSync('git', ['add', ...paths], { cwd: projectRoot });
      const idList = filed.map(f => f.id).join(', ');
      execFileSync('git', ['commit', '-m',
        `docs(backlog): file review findings as ${idList}\n\nFiled from a workflow review step via the file-findings button.\n\nCo-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>`,
        '--', ...paths], { cwd: projectRoot });
    } catch (e) {
      return { filed, error: `Items written but commit failed: ${e.stderr ? e.stderr.toString() : e.message}` };
    }
    return { filed };
  }

  // Launcher artifacts (start-*.sh, prompt-*.txt, goal-*.txt) are written into
  // the agent's working directory, which is a git checkout — agents have
  // committed them by accident (EX-157's builder committed its goal file, then
  // spent a commit removing it). Register them in the repo-local exclude file
  // (.git/info/exclude — shared by all worktrees, never committed) instead of
  // the project's .gitignore. Patterns are root-anchored so a legitimate
  // project file like docs/prompt-library.txt is never masked.
  // Also exclude Build Studio's runtime state. It lives inside the repo
  // (.build-studio/ next to the tracked config.yaml), and a project whose
  // .gitignore doesn't cover it (onboarded repos, projects migrated from
  // older config-dir names) otherwise trips the merge gate — or worse, gets
  // snapshots committed by an agent's git add -A. Deliberately NOT the whole
  // .build-studio/ dir: config.yaml is tracked and its changes must stay
  // visible. Unanchored so the patterns hold in every worktree.
  const LAUNCHER_EXCLUDE_PATTERNS = [
    '/start-*.sh', '/prompt-*.txt', '/goal-*.txt',
    '.build-studio/workflow-state.json',
    '.build-studio/run-state.json',
    '.build-studio/snapshots/',
    '.build-studio/support/',
    '.build-studio/*.bak*',
  ];
  function ensureLauncherArtifactsIgnored(agentCwd) {
    try {
      const { execFileSync } = require('child_process');
      const excludeRel = execFileSync('git', ['rev-parse', '--git-path', 'info/exclude'], {
        cwd: agentCwd, encoding: 'utf8', timeout: 5000,
      }).trim();
      const excludePath = path.isAbsolute(excludeRel) ? excludeRel : path.join(agentCwd, excludeRel);
      let current = '';
      try { current = fs.readFileSync(excludePath, 'utf8'); } catch (_) {}
      const lines = new Set(current.split('\n').map(l => l.trim()));
      const missing = LAUNCHER_EXCLUDE_PATTERNS.filter(p => !lines.has(p));
      if (missing.length === 0) return;
      fs.mkdirSync(path.dirname(excludePath), { recursive: true });
      const sep = current && !current.endsWith('\n') ? '\n' : '';
      fs.appendFileSync(excludePath, `${sep}# build-studio launcher artifacts (auto-added)\n${missing.join('\n')}\n`);
    } catch (_) {
      // Best-effort: a non-git cwd or missing git must never block agent launch.
    }
  }

  function launchWorkflowAgents(wf, agents, { useWorktrees = false, allowAll = true, cwd = projectRoot, stepKey = null, settingsStep = null, feedbackPath = '/api/workflow/feedback' } = {}) {
    // Needed before the CLI probe below, which now checks the one CLI this
    // step resolves to rather than one per agent role.
    const resolvedStep = stepKey || wf.currentStep;
    // The step whose CLI, model and effort the agents launch with. Usually the
    // step itself; an owned run's qa_tests borrows qa_validation's, so QA writes
    // its tests on the model that validates. Feedback still reports to the step.
    const launchStep = settingsStep || resolvedStep;
    // No model in this line on purpose: each agent resolves its own CLI, model
    // and effort in the loop below (a step's agents can differ), and each is
    // logged with its provenance there. A single step-level model here was an
    // approximation that could disagree with what actually launched.
    console.log(`[workflow] Launching ${agents.length} agents for step=${wf.currentStep} round=${wf.round}`);
    fs.mkdirSync(worktreesPath, { recursive: true });
    fs.mkdirSync(logsPath, { recursive: true });

    // Pre-launch guard: verify required CLI binaries are reachable from the same
    // env the spawned start-*.sh scripts will use (zsh + brew shellenv). Without
    // this, a missing binary makes the script die silently with "command not
    // found" and the agent sits in 'running' state until the 15-min idle
    // watchdog notices.
    //
    // For each binary: first try the same `zsh -c 'eval brew shellenv;
    // command -v <bin>'` the start scripts use. If that fails, fall back to a
    // direct existence check on known absolute paths — the project-server's
    // spawn env may not have zsh on PATH, but the start script itself is
    // invoked via `bash` + an explicit zsh shebang, so a literal binary is
    // enough to rule out a real install gap.
    const { execFileSync } = require('child_process');
    function probeBinary(bin, installHint) {
      let zshErrDetail = '';
      try {
        execFileSync('zsh', ['-c', `eval "$(/opt/homebrew/bin/brew shellenv)" 2>/dev/null; command -v ${bin} >/dev/null`], { stdio: 'pipe' });
        return null;
      } catch (e) {
        zshErrDetail = e && (e.stderr ? e.stderr.toString().trim() : '') || (e && e.message) || '';
      }
      const candidates = [
        `/opt/homebrew/bin/${bin}`,
        `/usr/local/bin/${bin}`,
        `${process.env.HOME || ''}/.npm-global/bin/${bin}`,
        `${process.env.HOME || ''}/.local/bin/${bin}`,
      ];
      const found = candidates.find(p => p && fs.existsSync(p));
      if (found) {
        console.warn(`[workflow] zsh pre-launch probe for ${bin} failed (${zshErrDetail || 'no detail'}), but binary present at ${found} — proceeding.`);
        return null;
      }
      return `${bin} binary not found. zsh check: ${zshErrDetail || 'failed (zsh may not be on PATH for this process)'}. Looked at: ${candidates.filter(Boolean).join(', ')}. ${installHint}`;
    }

    // Determine which CLI binaries this batch actually needs. Each agent's CLI
    // resolves from the step's group via resolveStepLaunchSettings.
    // wf.developerCli then cli.developer_cli, reviewers (execution only) →
    // resolved from the step's group (see resolveStepLaunchSettings).
    const INSTALL_HINTS = {
      claude: 'Install with `npm i -g @anthropic-ai/claude-code` or verify `which claude` from a normal shell.',
      codex: 'Install with `npm i -g @openai/codex` or verify `which codex` from a normal shell.',
      opencode: 'Install with `brew install anomalyco/tap/opencode` (or see opencode.ai) and verify `which opencode` from a normal shell.',
    };
    // One CLI per step now, not one per role — probe that.
    const neededClis = new Set([resolveStepLaunchSettings(launchStep, wf, config.cli, config.step_groups).cli]);

    let cliError = null;
    for (const cli of neededClis) {
      cliError = probeBinary(cli, INSTALL_HINTS[cli] || `Install ${cli} and verify \`which ${cli}\` from a normal shell.`);
      if (cliError) break;
    }
    if (cliError) {
      console.error(`[workflow] Pre-launch check failed: ${cliError}`);
      const failed = agents.map(a => ({ ...a, status: 'error', error: cliError }));
      return failed;
    }

    // Pre-launch guard: don't fan out into a machine with no room for it.
    // See lib/memory-guard.js — agents that thrash stop accepting input, so
    // refusing here (one Relaunch to recover) beats launching and wedging.
    // The budget scales with this batch, so a one-agent bugfix is not blocked
    // by a ceiling that exists for six-agent review fan-outs. Fails open:
    // memory we cannot read never blocks a launch.
    const memCfg = config.memory_guard || {};
    if (memCfg.enabled !== false) {
      let mem = null;
      try {
        mem = memoryGuard.parseAvailableMemory(
          execFileSync('vm_stat', { encoding: 'utf8' }),
          Number(execFileSync('sysctl', ['-n', 'hw.memsize'], { encoding: 'utf8' }).trim()),
        );
      } catch (_) { mem = null; }
      const verdict = memoryGuard.evaluate(mem, agents.length, {
        perAgentMb: memCfg.per_agent_mb,
        headroomMb: memCfg.headroom_mb,
      });
      if (verdict.defer) {
        console.error(`[workflow] ${verdict.reason}`);
        return agents.map(a => ({ ...a, status: 'error', error: verdict.reason }));
      }
      if (mem) console.log(`[workflow] memory check: ${mem.availableMb} MB available (${mem.pct}%), need ~${verdict.neededMb} MB for ${agents.length} agent(s)`);
    }

    const results = [];
    const dashboardPort = config.port;
    const { resolvePermissionMode, claudePermissionFlag } = require('../permission-mode');
    const permissionMode = resolvePermissionMode(config.agent_defaults);
    const unsetKey = config.agent_defaults.unset_api_key;
    // Per-step model/effort, split by PROVENANCE. Owner-specified order
    // (2026-07-31) — what the UI shows is what runs:
    //
    //   per-run override  >  UI role slot  >  project config.yaml  >  preset
    //                        (project Model page when "Use default" is
    //                         unchecked, otherwise the global Model page —
    //                         resolveEffectiveCliConfig picks between them)
    //
    // config.yaml is a FALLBACK for what the UI has not configured, not an
    // override of it. It previously outranked the role slots, which meant a
    // model chosen in the UI silently did nothing on any step config.yaml
    // happened to name, and the agent card showed the config.yaml value with no
    // hint that the picker had been ignored. A per-run override still wins over
    // everything: it is an explicit choice made for this run.
    //
    // A PRESET entry stays last — it is a shipped default from before models
    // were configurable at all, and still covers a project nobody has
    // configured, including mid-reconfig when a slot is momentarily unset.
    //
    // Kept RAW here — each entry is narrowed to the agent's own CLI inside the
    // loop below, since a step can carry a per-CLI map.
    const runModelEntry = (wf.stepModelOverrides && wf.stepModelOverrides[launchStep]) || null;
    const stepModelEntry = (config.projectStepModels && config.projectStepModels[launchStep]) || null;
    const presetModelEntry = (config.presetStepModels && config.presetStepModels[launchStep]) || null;
    // Effort level for the agent's reasoning depth. Valid values: low, medium,
    // high (default), xhigh, max. Configure via `step_efforts: {
    // task_execution: xhigh }` for per-step control, or `agent_defaults.effort`
    // for a global default. The token vocabulary is shared by all three CLIs,
    // so a bare value applies to whichever one the step's agents land on. See
    // docs/experiments/prd-009-orchestration-model-matrix.md.
    const runEffortEntry = (wf.stepEffortOverrides && wf.stepEffortOverrides[launchStep]) || null;
    const stepEffortEntry = (config.projectStepEfforts && config.projectStepEfforts[launchStep]) || null;
    const presetEffortEntry = (config.presetStepEfforts && config.presetStepEfforts[launchStep]) || null;

    for (const agent of agents) {
      const branch = agent.branch;
      let agentCwd = cwd;

      if (useWorktrees && branch) {
        try {
          agentCwd = gitOps.createWorktree(branch);
        } catch (e) {
          agent.status = 'error';
          agent.error = `Worktree: ${e.message}`;
          results.push(agent);
          continue;
        }
      }

      const taskIndexParam = agent.taskIndex !== undefined ? `,"taskIndex":${agent.taskIndex}` : '';
      const isPlanner = ['Planner', 'Fix Planner'].includes(agent.role);
      const isFixPlanner = agent.role === 'Fix Planner';
      const plannerFeedbackHint = isFixPlanner
        ? `the feedback field must contain your complete \`\`\`json code block — this is machine-parsed`
        : `the feedback field must contain your FULL task plan output — either the complete \`\`\`json code block OR the full markdown task list with ### Role headers and numbered tasks. Do NOT summarise — paste the actual plan`;
      const feedbackCurl = agent.reportFeedback
        ? isPlanner
          ? `\n\nWhen you are done, report your feedback by running (${plannerFeedbackHint}):\ncurl -s -X POST http://localhost:${dashboardPort}${feedbackPath} -H 'Content-Type: application/json' -d '{"role":"${agent.role}","step":"${resolvedStep}"${taskIndexParam},"feedback":"<paste full plan here>"}'`
          : `\n\nWhen you are done, report your feedback by running:\ncurl -s -X POST http://localhost:${dashboardPort}${feedbackPath} -H 'Content-Type: application/json' -d '{"role":"${agent.role}","step":"${resolvedStep}"${taskIndexParam},"feedback":"<your structured feedback here>"}'`
        : '';
      // Agents with long feedback write the JSON body to a file and post that —
      // the right call, inline quoting has destroyed payloads before. Left to
      // pick the location themselves they used the project root, and the files
      // stayed behind as untracked litter on the default branch
      // (.qa-review-feedback.json, .tmp-qa-feedback-<prd>.json). So name the
      // place: the OS temp dir is outside every repo and needs no ignore rule.
      const feedbackFileNote = agent.reportFeedback
        ? `\n\nIf the feedback is too long or too full of quotes to pass inline, write the JSON body to a file and send it with \`--data-binary @<file>\` instead of \`-d\`. Put that file in the system temp directory — \`f="$(mktemp "\${TMPDIR:-/tmp}/bs-feedback.XXXXXX")"\` — NEVER in the project directory, and delete it once the POST returns \`{"ok":true}\`. A payload file left in the repo is an untracked file on the branch, which blocks the next run.`
        : '';

      // Build feedback history from previous rounds
      // A re-reviewing role gets its OWN findings + PM's fix reports instead of
      // all six roles' feedback (review-rereview.js). Set per agent, because
      // every other step still wants the full cross-role history.
      const history = agent.historyOverride !== undefined ? agent.historyOverride : buildFeedbackHistory(wf);

      // Injected learnings were retired on 2026-12-02 (docs/plans/owned-execution.md):
      // two months of self-reported use could not show that runs got better.
      // A project can still opt in with learnings.enabled: true. In their place
      // builders and reviewers of the execution-type runs get the few rules
      // that were applied most, from the ownership contract (an owned run has
      // them in its contract section already).
      const taskDesc = `${wf.input || ''} ${agent.instruction || ''}`;
      const learningsResult = (config.learnings && config.learnings.enabled === true)
        ? buildLearningsContext(agent.role, taskDesc)
        : {
          text: ['execution', 'bugfix', 'reconcile'].includes(wf.type) && !owned.isOwned(wf) ? owned.defectRulesFor(agent.role) : '',
          injected: [],
        };

      // Which CLI / model / effort this agent launches with — shared pure
      // resolver (also unit-tested), with the per-step overrides layered on
      // top for EVERY CLI, not just claude.
      // Resolved from the STEP, not the agent's role: every agent in a step
      // does the same kind of work and now shares one setting. (Under the old
      // per-role slots the six agents of a `reviewing` round were split across
      // two slots purely because one of them was named Security.)
      const launch = resolveStepLaunchSettings(launchStep, wf, config.cli, config.step_groups);
      const agentCli = launch.cli;
      const runModel = resolveStepModelForCli(runModelEntry, agentCli);
      const runEffort = resolveStepEffortForCli(runEffortEntry, agentCli);
      const stepModel = resolveStepModelForCli(stepModelEntry, agentCli);
      const stepEffort = resolveStepEffortForCli(stepEffortEntry, agentCli);
      const presetModel = resolveStepModelForCli(presetModelEntry, agentCli);
      const presetEffort = resolveStepEffortForCli(presetEffortEntry, agentCli);
      // Model chain: per-run override > UI group slot > project config.yaml >
      // preset > agent_defaults. The agent_defaults tail is claude-only — its
      // `model` holds a claude short name, so it can't stand in for a codex
      // slug or an opencode id.
      const modelShortName = runModel || launch.model || stepModel || presetModel
        || (agentCli === 'claude' ? (config.agent_defaults.model || 'opus') : null);
      // Effort chain: same shape, and agent_defaults.effort IS CLI-agnostic.
      const effortLevel = runEffort || launch.effort || stepEffort || presetEffort
        || (config.agent_defaults && config.agent_defaults.effort) || null;
      // Which layer decided, so the card can say so instead of showing a value
      // with no explanation of why the Model-page pick didn't apply.
      const modelSource = runModel ? 'run' : launch.model ? 'group' : stepModel ? 'step' : presetModel ? 'preset' : 'default';
      // One builder for all three CLIs — drops a model that doesn't fit the CLI
      // and an effort that isn't a plain token, so a mistyped step_models entry
      // can never reach a shell command line.
      const flags = buildCliFlags(agentCli, modelShortName, effortLevel);
      const modelId = flags.model ? (MODEL_IDS[flags.model] || flags.model) : null;
      // The group's advisor (Claude Code only; lib/cli.js advisorFlag).
      // A project whose settings disable telemetry gets no advisor from Claude
      // Code, silently. Launching without one keeps the prompt from promising
      // a tool that isn't there: a builder told it has an advisor and finding
      // none started full Fable subagents to play the part (phoclub PHO-099).
      const advisorBlocked = launch.advisorFlag
        ? require('../claude-settings').advisorBlocker(agentCwd)
        : null;
      const advisorArg = advisorBlocked ? '' : (launch.advisorFlag || '');
      // Permission mapping per CLI. Claude gets --permission-mode (default
      // resolves to 'auto': no routine prompts, classifier-reviewed). Codex has
      // no classifier equivalent — never-prompt intents keep its bypass flag.
      // OpenCode allows all operations by default; --auto additionally
      // auto-approves anything the user's opencode config marked as "ask",
      // which unattended agents require (an ask would stall the tmux session).
      const dangerFlag = agentCli === 'codex'
        ? (['auto', 'bypassPermissions'].includes(permissionMode) ? ' --dangerously-bypass-approvals-and-sandbox' : '')
        : agentCli === 'opencode'
          ? ' --auto'
          : claudePermissionFlag(permissionMode);
      // Append efficiency + structured feedback instructions to ALL agents
      // (skip if already present in the instruction to avoid duplication)
      const hasEfficiency = agent.instruction.includes('CONTEXT BUDGET');
      const hasFeedback = agent.instruction.includes('FEEDBACK FORMAT');
      // Planner and fix_planner output JSON — don't inject the review feedback format
      // On simulator projects every agent that MIGHT run xcodebuild gets the
      // shared-DerivedData rule. Injected here rather than in each step's
      // template because the builders turned out to be more roles than expected:
      // dev agents, qa_validation, and code reviewers verifying a fix report's
      // test claims all build. Planners never do.
      const iosDD = isPlanner ? '' : iosDerivedDataGuidance(config, wf);
      // An agent launched with an advisor is told so once (shared/cli.js).
      const advisorNote = advisorInstruction(agentCli, advisorArg ? launch.advisor : null);
      const extraInstructions = `${hasEfficiency ? '' : EFFICIENCY_INSTRUCTIONS}${(hasFeedback || isPlanner) ? '' : STRUCTURED_FEEDBACK_INSTRUCTIONS}${agent.instruction.includes('REUSE THIS RUN') ? '' : iosDD}${advisorNote}`;
      // Replace the {{CONTEXT_BUDGET}} / {{SOFT_THRESHOLD}} placeholders with
      // values resolved from the actual model assigned to this agent — keeps
      // the prompts accurate when a project bumps to opus[1m] / sonnet[1m] or
      // when Codex (which has its own ~258K window) is the implementer.
      const ctx = contextBudgetFor(modelId, agentCli);
      const interpolate = (s) => s.replace(/\{\{CONTEXT_BUDGET\}\}/g, ctx.budget).replace(/\{\{SOFT_THRESHOLD\}\}/g, ctx.softThreshold);
      // `/qa`, `` `qa-browser-testing` `` and friends live under `.claude/`,
      // which only the claude CLI loads. Resolve them here — the one place the
      // agent's CLI is known — so a codex/opencode agent gets the definition
      // rather than inventing a substitute for it (see agent-skills.js).
      const inlinedSkills = agentSkills.inlineReferencedDefinitions(agent.instruction, {
        cli: agentCli, roots: [agentCwd, projectRoot], fs,
      });
      // And list them natively for Codex, in this checkout (a worktree has its
      // own .claude/skills): see agent-skill-links.js.
      if (agentCli !== 'claude') {
        try { syncAgentSkillLinks(agentCwd); } catch (e) { console.warn(`[workflow] could not link skills in ${agentCwd}: ${e.message}`); }
      }
      if (inlinedSkills) {
        console.log(`[workflow] inlined .claude definitions for ${agent.role} (${agentCli}): ${inlinedSkills.length} chars`);
      }
      // Capabilities with no file to inline (they live in the claude binary)
      // get their method spelled out instead — see agent-skills.js.
      const translated = agentSkills.translateClaudeOnlyCapabilities(agent.instruction, agentCli);
      if (translated.translated.length) {
        console.log(`[workflow] translated claude-only capabilities for ${agent.role} (${agentCli}): ${translated.translated.join(', ')}`);
      }
      const prompt = interpolate(`${translated.text}${extraInstructions}${inlinedSkills}${learningsResult.text}${history}${feedbackCurl}${feedbackFileNote}`);

      const baseWindow = (agent.window || agent.role).replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 12).replace(/-+$/, '');
      const windowName = wf.round > 1 ? `${baseWindow}-r${wf.round}` : baseWindow;

      const scriptName = `start-${windowName}.sh`;
      const promptFileName = `prompt-${windowName}.txt`;
      // Model/effort flags — one step-aware chain for all three CLIs. The
      // per-CLI spelling (--effort / --variant / -c model_reasoning_effort)
      // lives in buildCliFlags, so there is a single source of truth.
      const { modelFlag, effortFlag } = flags;
      const cliBin = agentCli;
      // Pin the Claude session id at launch so a killed agent process can be
      // auto-resumed WITH its context (`claude --resume <id>` — see the
      // agent-recovery monitor in server.js). Codex and OpenCode get no resume
      // artifacts (OpenCode can --continue/--session, but can't pin a session
      // id at launch — recovery halts with a clear message, same as codex).
      const cliSessionId = agentCli === 'claude' ? require('crypto').randomUUID() : null;
      // Prompt delivery per CLI. Claude/codex take it as a single argument via
      // command substitution (their historical path). OpenCode reads it from
      // stdin instead — verified 2026-07-20: `opencode run … < prompt.txt`
      // delivers multi-KB prompts literally (backticks/$()/quotes safe), with
      // no ARG_MAX or shell-escaping exposure.
      // OpenCode additionally runs with --format json (FU-1): the raw NDJSON
      // event stream (step_finish carries per-step tokens + real OpenRouter
      // cost) is tee'd to <window>-<wfid>.events.jsonl for post-hoc telemetry
      // parsing. The pane shows NDJSON instead of the pretty renderer —
      // accepted tradeoff, the pane is for debugging.
      const eventsFileName = agentCli === 'opencode'
        ? path.join(logsPath, `${windowName}-${wf.id}.events.jsonl`)
        : null;
      // Memory brake on the agent's heavy commands (lib/heavy-gate.js): a
      // PreToolUse hook. Claude gets it passed with --settings, so it reaches
      // this agent and not the owner's own sessions in the same checkout.
      // Codex reads it from ~/.codex/hooks.json, where it stays inert unless
      // the start script exports the gate's env var (codexGateEnvLine), and
      // runs it only once the owner has trusted it under /hooks. OpenCode has
      // no such hook. `heavy_gate: false` in a project's config.yaml switches
      // it off.
      let settingsFlag = '';
      let codexGateEnvLine = '';
      if (agentCli === 'claude' && config.heavy_gate !== false) {
        try {
          const settingsFile = path.join(logsPath, 'agent-heavy-gate.settings.json');
          fs.writeFileSync(settingsFile, JSON.stringify(heavyGate.agentHookSettings(), null, 2) + '\n');
          settingsFlag = ` --settings '${settingsFile}'`;
        } catch (e) {
          console.warn(`[heavy-gate] could not write the agent hook settings, launching without: ${e.message}`);
        }
      }
      if (agentCli === 'codex' && config.heavy_gate !== false) {
        const installed = heavyGate.ensureCodexHook();
        if (installed.status === 'installed' || installed.status === 'updated') {
          console.log(`[heavy-gate] ${installed.status} the Codex hook in ${installed.file}. Codex skips it until it is trusted: run codex, open /hooks and trust it once.`);
        } else if (installed.status === 'skipped') {
          console.warn(`[heavy-gate] could not install the Codex hook in ${installed.file}: ${installed.reason}`);
        }
        codexGateEnvLine = `export ${heavyGate.AGENT_ENV_VAR}=1\n`;
      }
      const cliInvocation = agentCli === 'codex'
        ? `codex exec${dangerFlag}${modelFlag}${effortFlag} "$(cat '${promptFileName}')"`
        : agentCli === 'opencode'
          ? `opencode run --format json${dangerFlag}${modelFlag}${effortFlag} < '${promptFileName}' | tee '${eventsFileName}'`
          : `claude --session-id ${cliSessionId}${dangerFlag}${modelFlag}${effortFlag}${advisorArg}${settingsFlag} "$(cat '${promptFileName}')"`;
      // Write prompt to a separate file to avoid shell escaping issues with backticks, quotes, etc.
      fs.writeFileSync(path.join(agentCwd, promptFileName), prompt, 'utf-8');
      ensureLauncherArtifactsIgnored(agentCwd);

      // builder_strategy=goal: /goal has no CLI flag — it must be typed into
      // the live session. The start script backgrounds a delayed tmux paste of
      // the goal file: by then the CLI has booted and is processing the initial
      // prompt, and the pasted line queues as the next input. The goal file has
      // NO trailing newline — the explicit Enter keypress submits it. Failure
      // mode is benign: if the paste ever lands as plain text instead of a
      // command, the agent just reads the done condition as one more instruction.
      let goalArmLine = '';
      if (agent.goalCondition && agentCli === 'claude') {
        const goalFileName = `goal-${windowName}.txt`;
        fs.writeFileSync(path.join(agentCwd, goalFileName), `/goal ${agent.goalCondition}`, 'utf-8');
        goalArmLine = `( sleep 25; tmux load-buffer -b goal-${windowName} '${goalFileName}'; tmux paste-buffer -d -b goal-${windowName} -t "$TMUX_PANE"; sleep 1; tmux send-keys -t "$TMUX_PANE" Enter ) &\n`;
      }
      // Resolve CLI binary defensively: try `brew shellenv` first, then fall
      // back to the literal absolute path if PATH still doesn't contain it.
      // This avoids "<cli>: command not found" when the spawning shell inherits
      // a sanitized PATH (intermittent under Electron + tmux windows that don't
      // load the user's interactive shell config).
      //
      // G3: For iOS projects with `simulator.destination` in config, export
      // BUILD_STUDIO_SIMULATOR_DESTINATION so the agent uses a single stable sim
      // across tasks. Stable destination = booted-sim reuse = warm
      // DerivedData = ~3x faster xcodebuild runs. Variable name is project-
      // generic on purpose (any simulator-bearing project picks the same
      // convention).
      const simDest = config.simulator && config.simulator.destination;
      // For iOS projects, also expose the concurrency-safe XCTest clone reaper so
      // the QA agent can clean up leaked parallel-testing clones (see the
      // iOS-SPECIFIC PROTECTIONS block). Reaper only touches Shutdown+idle clones,
      // so it's safe to run while another project is mid-test.
      const xctestCleanScript = path.join(__dirname, '..', 'xctest-clean.js');
      // The XCUITests the branch has to run, for the builder (uitest-scope-cli.js).
      const uitestScopeScript = path.join(__dirname, '..', 'uitest-scope-cli.js');
      const simEnvLine = simDest
        ? `export BUILD_STUDIO_SIMULATOR_DESTINATION=${JSON.stringify(simDest)}\n` +
          `export XCTEST_CLEAN=${JSON.stringify(xctestCleanScript)}\n` +
          `export BUILD_STUDIO_UITEST_SCOPE=${JSON.stringify(uitestScopeScript)}\n`
        : '';
      // Tell the agent's test runs where the workflow's dev servers actually
      // listen, so an E2E suite follows the run's own port instead of hitting
      // whatever holds the project default (another project's dev server
      // answering on 5173 turns a whole suite into phantom 404s). Exported ONLY
      // for servers this workflow started — same rule as the QA prompt's DEV
      // SERVER PORTS section: say what is true, or say nothing. The values come
      // only from the workflow's own ports, so they also override any
      // BACKEND_URL inherited from the hub's environment. Every script below
      // that starts the CLI carries them: a resume runs in a fresh shell, and
      // without them a resumed QA agent tested against the defaults again.
      const devUrlEnvLine = devPorts.devUrlEnvLines(wf.devServerPorts, config.dev_commands);
      // Marks every process the agent starts as this run's, so the Android
      // emulator it boots can be stopped when the run ends (run-emulators.js).
      // The second marker names the agent too, so the Playwright browsers it
      // opens can be closed when it reports or is relaunched (agent-browsers.js).
      const runIdEnvLine = `export ${runEmulators.RUN_ID_VAR}=${JSON.stringify(runEmulators.runIdFor(wf.id, projectRoot))}\n`
        + agentBrowsers.envLine(agentBrowserMarker(wf, windowName));
      // Which device suites the branch must run (suite-scope.js). Empty for a
      // project without any.
      const suiteEnvLine = suiteScope.envLines(suiteScope.deviceSuites(config, projectRoot), suiteScope.CLI_PATH);
      // Unset PORT before launching the agent. The Electron hub runs on
      // PORT=18080; that value propagates hub → project-server → tmux server →
      // agent shell. If an agent then starts a project dev server to test its
      // work (e.g. `tsx src/index.ts`, whose port is `process.env.PORT ?? 4000`),
      // it inherits PORT=18080 and binds the HUB's port — colliding on IPv4
      // 127.0.0.1:18080 and serving JSON where the renderer expects the hub
      // (the "Pretty print" black screen). The workflow's own dev servers set
      // PORT explicitly and are unaffected; this only stops the stray
      // inheritance for agent-started processes.
      const startScript = `#!/bin/zsh
eval "$(/opt/homebrew/bin/brew shellenv)" 2>/dev/null
unset PORT
if ! command -v ${cliBin} >/dev/null 2>&1; then
  for p in /opt/homebrew/bin /usr/local/bin "$HOME/.npm-global/bin" "$HOME/.local/bin"; do
    if [ -x "$p/${cliBin}" ]; then PATH="$p:$PATH"; break; fi
  done
fi
${simEnvLine}${devUrlEnvLine}${runIdEnvLine}${suiteEnvLine}${codexGateEnvLine}${goalArmLine}${cliInvocation}
`;
      // Pre-trust project-scoped MCP servers so Claude Code's interactive
      // "New MCP server found in this project" prompt can't stall the agent.
      require('../claude-settings').ensureMcpAutoApprove(agentCwd);
      fs.writeFileSync(path.join(agentCwd, scriptName), startScript, { mode: 0o755 });

      // Agent-recovery artifacts (claude only): a pre-written resume script the
      // monitor (server.js) fires into the pane's surviving shell when the
      // agent PROCESS dies (SIGKILL under memory pressure, daemon-crash
      // fallout, CLI update — launch-studio PRD-010 qa_validation, 2026-07-17).
      // Everything recovery needs is captured here at launch; the pane's shell
      // keeps sitting in agentCwd after the process dies, so `bash <script>`
      // resolves relative paths, and --resume restores the pinned session's
      // full conversation context. Codex and OpenCode agents get no resume
      // artifacts — recovery decides 'halt' for them (same as codex today).
      if (agentCli === 'claude') {
        const resumePromptFile = `prompt-resume-${windowName}.txt`;
        const resumeScriptName = `start-${windowName}-resume.sh`;
        fs.writeFileSync(path.join(agentCwd, resumePromptFile),
          'Your CLI process was killed mid-run by an external event (system pressure, a crash, or an update) and this session has been resumed automatically with your context intact. Re-establish your bearings first: check the working tree and the outcome of whatever command was running when you were killed (it may have been interrupted or may have completed), then continue your assigned task from where you left off. Your original instructions — including reporting your structured feedback via the curl POST at the end — still apply in full.', 'utf-8');
        const resumeScript = `#!/bin/zsh
eval "$(/opt/homebrew/bin/brew shellenv)" 2>/dev/null
unset PORT
${unsetKey ? 'unset ANTHROPIC_API_KEY\n' : ''}if ! command -v claude >/dev/null 2>&1; then
  for p in /opt/homebrew/bin /usr/local/bin "$HOME/.npm-global/bin" "$HOME/.local/bin"; do
    if [ -x "$p/claude" ]; then PATH="$p:$PATH"; break; fi
  done
fi
${simEnvLine}${devUrlEnvLine}${runIdEnvLine}${suiteEnvLine}claude --resume ${cliSessionId}${dangerFlag}${modelFlag}${effortFlag}${advisorArg}${settingsFlag} "$(cat '${resumePromptFile}')"
`;
        fs.writeFileSync(path.join(agentCwd, resumeScriptName), resumeScript, { mode: 0o755 });
        agent.cliSessionId = cliSessionId;
        agent.resumeScript = resumeScriptName;
      }

      // Codex: a script to continue the conversation after a usage limit lifts.
      // `codex exec` EXITS on the limit, so the watchdog's "the limit has
      // reset, continue" message landed in a bare shell as a command (zsh:
      // command not found: The) and the run never resumed (launch-studio,
      // 2026-10-06). The session id is not known at launch — codex picks it and
      // prints it — so it is the script's argument, read from the log when the
      // watchdog runs it. Same flags as the launch, so the model and effort hold.
      if (agentCli === 'codex') {
        const limitPromptFile = `prompt-limit-resume-${windowName}.txt`;
        const limitScriptName = `start-${windowName}-limit-resume.sh`;
        fs.writeFileSync(path.join(agentCwd, limitPromptFile),
          'The usage or rate limit that interrupted you has lifted and this session has been resumed with your context intact. Continue your assigned task from where you left off. Your original instructions still apply in full, including reporting your structured feedback via the curl POST at the end of your prompt.', 'utf-8');
        fs.writeFileSync(path.join(agentCwd, limitScriptName), `#!/bin/zsh
eval "$(/opt/homebrew/bin/brew shellenv)" 2>/dev/null
unset PORT
if ! command -v codex >/dev/null 2>&1; then
  for p in /opt/homebrew/bin /usr/local/bin "$HOME/.npm-global/bin" "$HOME/.local/bin"; do
    if [ -x "$p/codex" ]; then PATH="$p:$PATH"; break; fi
  done
fi
${simEnvLine}${devUrlEnvLine}${runIdEnvLine}${suiteEnvLine}${codexGateEnvLine}codex exec resume${dangerFlag}${modelFlag}${effortFlag} "$1" "$(cat '${limitPromptFile}')"
`, { mode: 0o755 });
        agent.limitResumeScript = limitScriptName;
      }

      const logFile = path.join(logsPath, `${windowName}-${wf.id}.log`);
      const keyUnset = unsetKey ? 'unset ANTHROPIC_API_KEY && ' : '';

      try {
        // ensureWindow handles both cases AND the race between them: reaping a
        // finished agent's window can end the session (and take the tmux server
        // with it) part-way through a launch that already checked the session
        // was alive.
        const target = tmuxOps.ensureWindow(wf.sessionName, windowName, projectRoot);
        tmuxOps.sendKeys(target, `cd '${agentCwd}' && ${keyUnset}bash ${scriptName}`, projectRoot);
        tmuxOps.pipePaneToLog(target, logFile, projectRoot);
      } catch (e) {
        agent.status = 'error';
        agent.error = `tmux: ${e.message}`;
        results.push(agent);
        continue;
      }

      agent.window = windowName;
      agent.status = 'running';
      // Which CLI + model this agent actually runs on — the hub badges both.
      // claude → the step_models short name; codex → 'codex' (self-selected
      // model); opencode → 'opencode:<provider/model>' or 'opencode' when
      // using opencode's own default model.
      agent.cli = agentCli;
      agent.model = agentCli === 'claude'
        ? modelShortName
        : agentCli === 'opencode'
          ? (opencodeModel ? `opencode:${opencodeModel}` : 'opencode')
          : 'codex';
      // Which layer chose that model — 'step' (project config.yaml or a per-run
      // override), 'role' (Agents-tab slot), 'preset' (shipped default), or
      // 'default'. Recorded so the UI can explain a model that isn't the one
      // picked in the UI, rather than leaving it to be read as a bug.
      agent.modelSource = modelSource;
      agent.advisor = advisorArg ? launch.advisor : null;
      // The advisor the group asked for and why this agent runs without it.
      agent.advisorBlocked = advisorBlocked
        ? { advisor: launch.advisor, name: advisorBlocked.name, source: advisorBlocked.source }
        : null;
      // What the hub's "which agent is running" line shows. `model` stays
      // 'codex' for a Codex agent (other code keys on it), so the slug it was
      // actually launched with is kept apart.
      agent.effort = flags.effort || null;
      agent.cliModel = agentCli === 'codex' ? (flags.model || null) : null;
      agent.startedAt = new Date().toISOString();
      agent.agentCwd = agentCwd;
      agent.injectedLearnings = learningsResult.injected;
      results.push(agent);

      // Stagger launches to avoid simultaneous API cold-start collisions
      if (agents.indexOf(agent) < agents.length - 1) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2500);
      }
    }

    return results;
  }

  // --- Helpers ---

  // Walk the Companion Specs table in a PRD and mark rows as Done when their
  // spec file exists on disk. Locates the section by heading text (any
  // "## … Companion Spec[s] …" heading), regardless of section number — example-site
  // PRDs put it at §6, example-web at §10, others may differ.
  //
  // Column-order-aware: resolves the Path and Status columns from the table's
  // own header row (same approach as the companion_specs launcher parser), so
  // both the canonical `| Spec | Required | Owner | Path | Status |` order and
  // variants like `| Spec | Owner | Path | Required | Status |` (launch-studio)
  // reconcile. The previous positional regex assumed the cell after Path was
  // Status and silently no-op'd on the latter order — launch-studio LS-091's
  // /architect and /ux rows stayed Pending despite authored specs (2026-07-24).
  function updateCompanionSpecsInPrd(prdAbsPath) {
    if (!fs.existsSync(prdAbsPath)) return;
    try {
      const content = fs.readFileSync(prdAbsPath, 'utf8');
      let csMatch = content.match(/^##\s+[^\n]*\bcompanion\s+specs?\b[^\n]*\n([\s\S]*?)(?=\n## |(?![\s\S]))/im);
      if (!csMatch) csMatch = content.match(/## 10[.\s].*?\n([\s\S]*?)(?=\n## \d|$)/m);
      if (!csMatch) return;

      const section = csMatch[1];
      const sectionStart = content.indexOf(section);
      const lines = section.split('\n');
      const isTableRow = (l) => {
        const t = l.trim();
        return t.startsWith('|') && t.endsWith('|');
      };
      const isSeparatorRow = (l) => /^\|[-\s|:]+\|$/.test(l.trim());

      // The first non-separator table row is the header. Cells are split
      // WITHOUT filtering empties so data-row indexes align 1:1 with it.
      let colPath = -1;
      let colStatus = -1;
      for (const line of lines) {
        if (!isTableRow(line) || isSeparatorRow(line)) continue;
        const headerParts = line.split('|');
        colPath = headerParts.findIndex(c => /\b(file|path)\b/i.test(c));
        colStatus = headerParts.findIndex(c => /\bstatus\b/i.test(c));
        break;
      }
      if (colPath < 0 || colStatus < 0) return;

      let changed = false;
      const updatedLines = lines.map(line => {
        if (!isTableRow(line) || isSeparatorRow(line)) return line;
        const parts = line.split('|');
        if (parts.length <= Math.max(colPath, colStatus)) return line;
        if (!/^\s*\*{0,2}(?:pending|required)\*{0,2}\s*$/i.test(parts[colStatus])) return line;
        // Path cell: strip backticks; unwrap a [label](path) markdown link.
        let filePath = parts[colPath].replace(/`/g, '').trim();
        const link = filePath.match(/^\[[^\]\n]*\]\(([^)\n]+)\)$/);
        if (link) filePath = link[1].trim();
        if (!filePath || /^[-—–]+$/.test(filePath)) return line;
        if (!fs.existsSync(path.join(projectRoot, filePath))) return line;
        parts[colStatus] = ' Done ';
        changed = true;
        return parts.join('|');
      });
      const updatedContent = content.slice(0, sectionStart)
        + updatedLines.join('\n')
        + content.slice(sectionStart + section.length);

      if (changed) {
        fs.writeFileSync(prdAbsPath, updatedContent, 'utf8');
        console.log(`[workflow] Updated §10 companion spec statuses in ${path.basename(prdAbsPath)}`);
        try {
          const { execFileSync } = require('child_process');
          execFileSync('git', ['add', prdAbsPath], { cwd: projectRoot });
          execFileSync('git', ['commit', '-m', `docs: mark companion specs as Done in ${path.basename(prdAbsPath)} §10`], { cwd: projectRoot });
        } catch (e) {
          console.log(`[workflow] Could not commit §10 update: ${e.message}`);
        }
      }
    } catch (e) {
      console.log(`[workflow] updateCompanionSpecsInPrd failed: ${e.message}`);
    }
  }

  function markPrdDone(prdInput) {
    const psFile = path.join(docsPath, 'project-state.md');
    if (!fs.existsSync(psFile)) return;
    const original = fs.readFileSync(psFile, 'utf8');
    const prdId = prdInput.replace(/\s+/g, '-');
    const today = new Date().toISOString().slice(0, 10);
    const { content, backlogRowChanged } = markPrdDoneContent(original, prdId, today);

    if (content === original) {
      console.log(`[workflow] markPrdDone(${prdId}): no changes to project-state.md (no active row matched + no Active PRD/Phase update applied)`);
      return;
    }
    fs.writeFileSync(psFile, content);

    // Commit the change so it lands on main alongside the merge.
    try {
      const { execFileSync } = require('child_process');
      execFileSync('git', ['add', psFile], { cwd: projectRoot });
      execFileSync('git', [
        'commit',
        '-m',
        `chore(${prdId.toLowerCase()}): mark ${prdId} done in project-state.md`,
      ], { cwd: projectRoot });
      console.log(`[workflow] markPrdDone(${prdId}): backlog${backlogRowChanged ? ' row updated' : ' row unchanged'}, project-state.md committed`);
    } catch (e) {
      console.log(`[workflow] markPrdDone(${prdId}): wrote project-state.md but commit failed: ${e.message}`);
    }
  }

  // --- Orchestrator/Sequential review mode ---
  function launchOrchestratorReview(wf, reviewRoles, prdPath, feedbackDir, closureBlock = '') {
    const mode = wf.reviewMode || config.review_mode || 'parallel';
    fs.mkdirSync(feedbackDir, { recursive: true });

    const roleList = reviewRoles.map(r =>
      `- **${r.role}**: Read .claude/commands/${r.command}, review from this perspective, write feedback to ${feedbackDir}/${r.role.toLowerCase().replace(/\s+/g, '-')}-feedback.md`
    ).join('\n');

    const docRef = prdPath
      ? `Read the PRD at ${prdPath}.`
      : `Read docs/vision.md and any PRDs in docs/prds/.`;

    const companionScopeNote = `\n\n## SCOPE NOTE — pass this to every subagent/perspective\n\nCompanion-spec files (UX-XXX, ADRs, copy specs, anything in docs/ux/, docs/brand/, docs/adrs/, etc.) are written and refined in the dedicated \`companion_specs\` step that runs AFTER this PRD review approves. Reviewers must NOT raise BLOCKING findings about missing or incomplete content inside companion-spec files — those gaps will be closed by the spec owner in the next step. Surface them as NON-BLOCKING action items targeted at the \`companion_specs\` step.${wf.type === 'kickoff' ? `\n\n${kickoffPrompts.DEFERRED_DECISIONS_REVIEW_RULE}` : ''}`;
    let instruction;
    if (mode === 'orchestrator') {
      instruction = `You are a review orchestrator. ${docRef}\n\nLaunch parallel subagents (using the Agent tool) for each reviewer role below. Each subagent should read its role command file, review the document, and write structured feedback to its feedback file.\n\nRoles:\n${roleList}${companionScopeNote}\n\nAfter all subagents complete, report a summary of all feedback via curl:\ncurl -s -X POST http://localhost:${config.port}/api/workflow/feedback -H 'Content-Type: application/json' -d '{"role":"Orchestrator","step":"${wf.currentStep}","feedback":"<combined summary of all role feedback>"}'${closureBlock}`;
    } else {
      // Sequential mode
      instruction = `You are reviewing a document from multiple perspectives. ${docRef}\n\nFor EACH role below, in order:\n1. Read the role command file at .claude/commands/<command>\n2. Review the document from that role's perspective\n3. Write structured feedback to the specified file\n\nRoles:\n${roleList}${companionScopeNote}\n\nAfter completing all reviews, report a combined summary via curl:\ncurl -s -X POST http://localhost:${config.port}/api/workflow/feedback -H 'Content-Type: application/json' -d '{"role":"Reviewer","step":"${wf.currentStep}","feedback":"<combined summary of all role feedback>"}'${closureBlock}`;
    }

    const agent = [{
      role: mode === 'orchestrator' ? 'Orchestrator' : 'Reviewer',
      window: 'review',
      status: 'pending',
      reportFeedback: true,
      instruction,
    }];

    return launchWorkflowAgents(wf, agent, { useWorktrees: false });
  }

  // Dev servers run on their configured port + 100 when that is free, else the
  // next free one, chosen per workflow (lib/dev-ports.js). A fixed +100 for
  // every project put two projects with the same default on one port, and the
  // second to reach QA killed the first one's server to take it.
  function startDevServers(wf, worktreePath) {
    const devCmds = config.dev_commands || [];
    if (devCmds.length === 0) return;

    console.log(`[workflow] Starting ${devCmds.length} dev server(s) from ${worktreePath}`);
    let sessionExists = tmuxOps.hasSession(wf.sessionName);

    // Kill this workflow's own servers from a previous round — they may be
    // serving the wrong worktree and holding the port. ONLY ports this workflow
    // recorded: a port merely matching the default + offset may be another
    // project's server. kill-window only kills the shell, not child processes,
    // so the port is killed too; with no session (a crashed run) the recorded
    // ports are all that is left of it.
    const { execFileSync: execKill } = require('child_process');
    const previous = wf.devServerPorts || {};
    // Servers a previous round borrowed from the project are not this run's to kill.
    const previouslyReused = wf.devServersReused || {};
    for (const dev of devCmds) {
      const ownPort = previouslyReused[dev.name] ? null : (previous[dev.name] || null);
      if (sessionExists) {
        tmuxOps.killWindowAndChildren(`${wf.sessionName}:dev-${dev.name}`, ownPort);
      } else if (ownPort) {
        tmuxOps.killWindowAndChildren(null, ownPort);
      }
      if (ownPort) console.log(`[workflow] Killed dev server window dev-${dev.name} and port ${ownPort}`);
    }
    // Brief pause for ports to be released
    try { execKill('sleep', ['1']); } catch (_) {}

    // A run with no worktree works in the main checkout, which the project's
    // own dev server already serves: use that one rather than start a second
    // in the same directory (dev-ports.js reusableServers — Next 16 refuses a
    // second `next dev` there, and QA got connection refused).
    const reused = path.resolve(worktreePath) === path.resolve(projectRoot)
      ? devPorts.reusableServers({
          devCmds, projectRoot, worktreesPath: config.worktreesPath,
          isListening: devPorts.portListening, cwdsOf: devPorts.listenerCwds,
        })
      : {};
    for (const [name, port] of Object.entries(reused)) {
      console.log(`[workflow] ${name}: using the project's own dev server on :${port} (the run is in the main checkout)`);
    }
    // In the main checkout, never start one of our own either
    // (devPorts.devServersToStart). QA is told no server was started and serves
    // the app from the project's own configuration, as Playwright's webServer does.
    const inMainCheckout = path.resolve(worktreePath) === path.resolve(projectRoot);
    const toStart = devPorts.devServersToStart({ devCmds, reused, inMainCheckout });
    for (const d of devCmds) {
      if (inMainCheckout && !reused[d.name]) console.log(`[workflow] ${d.name}: not started (the run is in the main checkout; QA serves the app itself)`);
    }

    // Choose every port before starting anything, so the frontend server can be
    // given the backend's URL (BACKEND_URL).
    const owner = `${config.name || path.basename(projectRoot)}/${wf.id}`;
    const claimsFile = devPorts.claimsPath();
    const claims = devPorts.readClaims(claimsFile);
    const { ports: started, moved } = devPorts.allocateDevPorts({
      devCmds: toStart,
      previous: Object.fromEntries(Object.entries(previous).filter(([n]) => !previouslyReused[n])),
      isTaken: (port) => devPorts.portListening(port)
        || devPorts.claimedByOther(claims, port, owner, { isListening: devPorts.portListening }),
    });
    for (const m of moved) {
      console.log(`[workflow] ${m.name}: port ${m.wanted} is in use by something else — using ${m.port}`);
    }
    wf.devServerPorts = { ...started, ...reused };
    if (Object.keys(reused).length) wf.devServersReused = reused;
    else delete wf.devServersReused;
    // Claims only for ports this run serves itself: a borrowed one is the project's.
    devPorts.writeClaims(claimsFile, started, owner, { isListening: devPorts.portListening });
    const roles = devPorts.devServerRoles(devCmds);

    // Pass 2: start each server with full env (PORT + BACKEND_URL for frontend)
    for (const dev of toStart) {
      const windowName = `dev-${dev.name}`;
      const cwd = dev.cwd ? path.join(worktreePath, dev.cwd) : worktreePath;
      const target = `${wf.sessionName}:${windowName}`;

      let cmd = dev.cmd;
      const wtPort = wf.devServerPorts[dev.name];
      if (wtPort) {
        // Determine how to inject the port.
        // Vite ignores PORT= env var and requires --port CLI flag.
        // Other servers (node, tsx, next custom server) read PORT= env var.
        //
        // Priority: explicit config `type` field > package.json script resolution > command pattern.
        let isViteBased = false;
        if (dev.type === 'vite') {
          isViteBased = true;
        } else if (dev.type === 'node' || dev.type === 'custom') {
          isViteBased = false;
        } else {
          // Auto-detect: direct vite invocations
          if (/\bvite\b/.test(cmd) || /\bnpx vite\b/.test(cmd)) {
            isViteBased = true;
          } else {
            // npm run <script> or yarn <script> → resolve actual command via package.json
            const npmMatch = cmd.match(/^(?:npm run|yarn) (\S+)/);
            if (npmMatch) {
              try {
                const pkgPath = path.join(cwd, 'package.json');
                const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
                const resolved = (pkg.scripts || {})[npmMatch[1]] || '';
                isViteBased = /\bvite\b/.test(resolved);
              } catch (_) {
                console.warn(`[workflow] warning: cannot read ${cwd}/package.json to resolve script "${npmMatch[1]}", defaulting to PORT= prefix`);
              }
            } else if (!/\b(node|tsx|ts-node|deno|bun|python|ruby|php)\b/.test(cmd)) {
              console.warn(`[workflow] warning: cannot determine server type for "${cmd}", defaulting to PORT= prefix`);
            }
          }
        }

        if (isViteBased) {
          // --strictPort: fail with EADDRINUSE instead of silently moving to the
          // next free port, which would leave the agent's E2E_BASE_URL pointing
          // at a port this server never bound.
          cmd = `${cmd} -- --port ${wtPort} --strictPort`;
        } else {
          cmd = `PORT=${wtPort} ${cmd}`;
        }
        console.log(`[workflow] ${dev.name} worktree port: ${wtPort} (${isViteBased ? '--port flag' : 'PORT= env'})`);
      }

      // Inject BACKEND_URL so vite's proxy target points to the worktree backend,
      // not the hardcoded main-branch port. Affects browser-initiated /api/* fetches.
      const backendPort = roles.backend ? wf.devServerPorts[roles.backend] : null;
      if (dev.name === roles.frontend && backendPort) {
        cmd = `BACKEND_URL=http://localhost:${backendPort} ${cmd}`;
        console.log(`[workflow] frontend BACKEND_URL → http://localhost:${backendPort}`);
      }

      // Force development mode unless the command sets NODE_ENV itself. The tmux
      // server (and thus every window shell) can inherit NODE_ENV=production from
      // the packaged Electron/hub chain that spawned it — which flips QA worktree
      // backends into production mode (EX-159: prod-only guards 500'd registration,
      // session cookies got Domain=vlkmn.se and never returned on localhost).
      if (!/\bNODE_ENV=/.test(cmd)) {
        cmd = `NODE_ENV=development ${cmd}`;
      }

      try {
        const devTarget = tmuxOps.ensureWindow(wf.sessionName, windowName, projectRoot);
        sessionExists = true;
        tmuxOps.sendKeys(devTarget, `cd '${cwd}' && ${cmd}`, projectRoot);
      } catch (e) {
        console.error(`[workflow] Failed to start dev server ${dev.name}: ${e.message}`);
      }
    }

    // Wait a few seconds for servers to start
    const { execFileSync } = require('child_process');
    try { execFileSync('sleep', ['3']); } catch (_) {}
  }

  /**
   * Get the cwd for post-execution review agents.
   * In sequential execution, code is on the main branch — no review worktree exists yet.
   * Falls back to projectRoot if the review branch doesn't exist.
   */
  function resolveReviewCwd(prdId, reviewBranch) {
    try {
      const { execFileSync } = require('child_process');
      execFileSync('git', ['rev-parse', '--verify', reviewBranch], { cwd: projectRoot, stdio: 'ignore' });
      return ensureReviewWorktree(prdId, reviewBranch);
    } catch (_) {
      return projectRoot;
    }
  }

  function ensureReviewWorktree(prdId, reviewBranch) {
    const wtName = `review-${prdId}`;
    const wtPath = path.join(worktreesPath, wtName);
    if (!fs.existsSync(wtPath)) {
      fs.mkdirSync(worktreesPath, { recursive: true });
      const { execFileSync } = require('child_process');
      // The branch name has a slash (review/PRD-008) which may have created
      // a wrong worktree path. Remove any existing checkout of this branch first.
      try {
        execFileSync('git', ['worktree', 'remove', '--force', path.join(worktreesPath, reviewBranch)], { cwd: projectRoot, stdio: 'ignore' });
      } catch (_) {}
      // Also try pruning stale worktree entries
      try {
        execFileSync('git', ['worktree', 'prune'], { cwd: projectRoot, stdio: 'ignore' });
      } catch (_) {}
      try {
        execFileSync('git', ['worktree', 'add', wtPath, reviewBranch], { cwd: projectRoot, stdio: 'ignore' });
      } catch (e) {
        console.error(`[workflow] Failed to create review worktree: ${e.message}`);
      }
    }
    return wtPath;
  }

  // Stop agents without deleting branches — safe for cancel
  function stopWorkflow(wf) {
    if (wf.sessionName) tmuxOps.killSessionAndDevPorts(wf.sessionName, devPorts.ownedPorts(wf));
    runEmulators.stopRunEmulators(runEmulators.runIdFor(wf.id, projectRoot));
    closeRunBrowsers(wf, 'run stopped');
    // Clean up generated start scripts from project root
    try {
      const files = fs.readdirSync(projectRoot);
      for (const f of files) {
        if ((f.startsWith('start-') && f.endsWith('.sh')) || (f.startsWith('prompt-') && f.endsWith('.txt'))) {
          fs.unlinkSync(path.join(projectRoot, f));
        }
      }
    } catch (_) {}
    // New branching strategy: if the run was on its own branch, return the checkout to
    // the default branch so it's never stranded on an abandoned run branch (and so the
    // branch can be deleted). Only when the tree is clean — never clobber uncommitted work.
    if (wf.branch) {
      try {
        const { execFileSync } = require('child_process');
        const run = (args) => execFileSync('git', args, { cwd: projectRoot, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
        const def = wf.defaultBranch || 'main';
        const cur = run(['branch', '--show-current']);
        const dirty = run(['status', '--porcelain']);
        if (cur === wf.branch && cur !== def && !dirty) run(['checkout', def]);
      } catch (e) { console.error('[workflow] stopWorkflow return-to-default:', e.message); }
    }
    state.deleteWorkflow();
  }

  // Full cleanup: remove worktrees and branches — only safe after merge to main
  function cleanupBranches(wf) {
    const branches = new Set();
    for (const step of Object.values(wf.steps || {})) {
      for (const agent of step.agents || []) {
        if (agent.branch) branches.add(agent.branch);
      }
    }
    // Sequential task execution — no per-task branches to clean up
    for (const branch of branches) gitOps.removeWorktree(branch);
    if (wf.reviewBranch) {
      try { gitOps.removeWorktree(`review-${wf.input.replace(/\s+/g, '-')}`); } catch (_) {}
      gitOps.deleteBranch(wf.reviewBranch, true);
    }
  }

  // Scan test files in `cwd` (committed diff vs `baseBranch`) for forbidden
  // patterns that would cause paid or networked LLM calls at test time.
  // Returns { violations: string[] } — caller decides how to surface.
  // Used by both the qa_tests approval gate and the merge_for_review gate so
  // task-execution tests can't bypass the check that only ran pre-implementation.
  /**
   * Endpoints a test must never reach: billed per call, and reachable with a
   * key that is already on the machine.
   *
   * `openrouter.ai` was missing until 2026-08-02, which mattered because it is
   * a *gateway* — one key fronts every model behind it, so a test calling it
   * bills exactly like a direct provider call while naming none of the
   * providers this list knew about. It was found by a file that named both
   * OpenRouter and Anthropic: the scan flagged the Anthropic line and walked
   * past the OpenRouter one directly above it.
   *
   * Add a host here rather than at a call site — the gate runs from two places
   * (the qa_tests approval and the merge), and a second copy of this list is
   * how one of them comes to allow what the other blocks.
   */
  const PAID_LLM_ENDPOINTS = /api\.anthropic\.com|api\.openai\.com|generativelanguage\.googleapis\.com|openrouter\.ai/i;

  function scanTestFilesForLlmViolations(cwd, baseBranch = 'main') {
    const violations = [];
    try {
      const { execFileSync } = require('child_process');
      const diffOutput = execFileSync('git', ['diff', '--name-only', `${baseBranch}...HEAD`], {
        cwd, encoding: 'utf8', timeout: 10000,
      }).trim();
      const untrackedOutput = execFileSync('git', ['ls-files', '--others', '--exclude-standard'], {
        cwd, encoding: 'utf8', timeout: 10000,
      }).trim();
      const allFiles = [...new Set([...diffOutput.split('\n'), ...untrackedOutput.split('\n')])].filter(f => f.trim());
      const testFiles = allFiles.filter(f => /\.(test|spec)\.(ts|js|tsx|jsx|mjs|cjs|mts|cts)$/.test(f));

      for (const relPath of testFiles) {
        const fullPath = path.join(cwd, relPath);
        let content;
        try { content = fs.readFileSync(fullPath, 'utf8'); } catch (_) { continue; }

        // BLOCK: Real LLM API URLs — unless the file is tagged @llm-url-fixture.
        // Legitimate exceptions, all files where the URL is DATA, never a
        // destination: a test asserting a real endpoint is REJECTED (an
        // EU-residency guard sets LLM_ENDPOINT=api.anthropic.com and expects
        // validateEndpoint to throw); a test asserting the URL a STUBBED fetch
        // was called with; a source-scan test whose search pattern is the
        // endpoint. The message used to name only the first, so a QA agent
        // whose files were the other two did not recognise them as waivable
        // and the owner's Approve was refused (launch-studio LS-191,
        // 2026-10-05). The tag is a visible, reviewable waiver — reviewers
        // should verify the file truly never reaches the network (same trust
        // model as the @real-llm tag below).
        if (PAID_LLM_ENDPOINTS.test(content)) {
          if (/@llm-url-fixture/.test(content)) {
            console.log(`[workflow] llm-gate: ${relPath} contains a real LLM URL but is tagged @llm-url-fixture (URL asserted as rejected, not called) — allowed`);
          } else {
            violations.push(`${relPath}: contains real LLM API URL. Tests must NOT call paid external APIs. (If the file never requests the URL — it is asserted as REJECTED by a guard, asserted on a stubbed fetch's call args, or used as a source-scan pattern — add a comment tagging the file @llm-url-fixture that says which, and commit.)`);
          }
        }
        // BLOCK: LLM SDK imports without a mock
        if (/from\s+['"](@anthropic-ai\/sdk|openai|@google\/generative)['"]/.test(content) || /require\s*\(\s*['"](@anthropic-ai\/sdk|openai)['"]\s*\)/.test(content)) {
          const hasMock = /vi\.mock|jest\.mock/i.test(content);
          if (!hasMock) {
            violations.push(`${relPath}: imports LLM SDK without mocking — would call real API. Forbidden in automated tests.`);
          }
        }
        // BLOCK: leaky LLM-via-backend tests. Count only ACTIONS that actually
        // invoke generate/refine — clicks on Generera/Skapa buttons and direct
        // .post() / .fetch() to /api/(generate|refine). Discount any file that
        // installs a top-level page.route() mock (which would intercept all
        // such calls) or tags every leaky test with @real-llm.
        // Pattern observed in example-web's prd-010a: 17 untagged Generera-clicks
        // billed real Anthropic tokens for ~4 days because the backend's
        // LLM_PROVIDER defaulted to 'anthropic'.
        const clickTriggers = (content.match(/\.click\s*\(\s*[^)]*?(Generera|Skapa|generate-btn)/gi) || []).length;
        const directApiCalls = (content.match(/\.(post|fetch|get|put)\s*\(\s*[^,)]*\/api\/(generate|refine)/gi) || []).length;
        const triggers = clickTriggers + directApiCalls;
        if (triggers > 0) {
          const realLlmTagCount = (content.match(/@real-llm/g) || []).length;
          // Treat ANY presence of these as evidence the file knows about
          // mocking. We deliberately don't require per-trigger 1:1 coverage
          // because mocks are commonly factored into helper functions that
          // call page.route() once per file but apply per test.
          const hasAnyRouteMock = /page\.route\s*\(\s*['"`][^'"`]*\/api\/(generate|refine)/i.test(content);
          // Match an actual function reference like `mockGenerateRoute(`,
          // not constant names like `MOCK_GENERATE_SSE` that just spell those words.
          const hasMockHelper = /\bmock\w*(Generate|Refine|Llm|Anthropic)\w*\s*\(/i.test(content);
          // Pass when the file installs a route mock (beforeEach or per-test)
          // OR uses a mock helper — any one of these covers all triggers.
          // Otherwise, every trigger must be matched by a @real-llm tag —
          // intentional opt-in, one tag per trigger.
          const hasMockingEvidence = hasAnyRouteMock || hasMockHelper;
          if (!hasMockingEvidence && triggers > realLlmTagCount) {
            const leakCount = triggers - realLlmTagCount;
            violations.push(
              `${relPath}: ${leakCount} of ${triggers} interaction(s) with /api/(generate|refine) lack LLM-guarding. ` +
              `Found ${realLlmTagCount} @real-llm tag(s) but no page.route() mock or mockGenerate/mockRefine helper. ` +
              `Each unguarded interaction can invoke the real Anthropic backend and bill tokens. ` +
              `Fix one of: (a) add a top-level test.beforeEach with page.route('**/api/generate*'), ` +
              `(b) add per-test page.route() mocks, or (c) tag every leaky test with @real-llm.`
            );
          }
        }
      }
    } catch (e) {
      console.log(`[workflow] LLM test scan failed in ${cwd}: ${e.message}`);
    }
    return { violations };
  }

  // Mechanical pre-merge hygiene gate (#3): scan PRODUCTION source (non-test)
  // files added/modified on the branch for test scaffolding that must never
  // ship — env-based failure/behavior hooks and ungated test seams. Near-zero
  // cost, permanent. Defaults are deliberately tight (high precision) to avoid
  // blocking merges spuriously; projects extend via config.hygiene.extra_patterns
  // and exempt files via config.hygiene.allow.
  function scanSourceForTestScaffolding(cwd, baseBranch = 'main', hygiene = {}) {
    const violations = [];   // blocking — fail the merge gate
    const advisories = [];   // non-blocking — surfaced as notes only
    if (hygiene.enabled === false) return { violations, advisories };
    // High-precision defaults. Each entry: { re, msg }. The env `=== 'fail'`
    // family is the exact class that shipped a live test hook in a prod handler.
    // Blocking patterns = actual MECHANISMS that gate/backdoor production
    // behavior. Advisory patterns = documentation markers that only *describe* a
    // seam — surfaced as a note, never block the merge. Rationale (2026-07-05):
    // three consecutive merge blocks (example-web ADR-033 module, example-ios XCTest
    // markers, example-graph test-fixtures) were ALL honest `// TEST-ONLY` comments
    // on properly-guarded seams — zero real catches. The mechanism patterns below
    // still block; a comment alone no longer does.
    const patterns = [
      { severity: 'blocking', re: /process\.env\.\w+\s*===?\s*['"](fail|error|throw|crash|break|force[-_]?\w*)['"]/i,
        msg: "env-based failure/behavior hook (process.env.X === 'fail'-style) — test scaffolding must not gate production behavior" },
      { severity: 'blocking', re: /\b(globalThis|window|global)\.__(TEST|MOCK|E2E|DEBUG)\w*/,
        msg: 'global test/mock backdoor (__TEST__/__MOCK__/…) reachable in production' },
      { severity: 'blocking', re: /\b__(TEST|E2E)_HOOK__\b/,
        msg: 'test-hook backdoor identifier reachable in production' },
      { severity: 'advisory', re: /\/\/\s*@?test[-_]?only\b/i,
        msg: 'test-only comment marker in production source — verify the seam it documents is production-guarded and unreachable from prod (advisory: does not block merge)' },
    ];
    // Project extra_patterns are blocking by default (the project opted into
    // them deliberately).
    for (const p of (hygiene.extra_patterns || [])) {
      try { patterns.push({ severity: 'blocking', re: new RegExp(p, 'i'), msg: `matched project hygiene pattern: ${p}` }); }
      catch (_) { /* skip invalid project regex rather than crash the gate */ }
    }
    const allow = hygiene.allow || [];
    try {
      const { execFileSync } = require('child_process');
      const diffOutput = execFileSync('git', ['diff', '--name-only', `${baseBranch}...HEAD`], {
        cwd, encoding: 'utf8', timeout: 10000,
      }).trim();
      const untrackedOutput = execFileSync('git', ['ls-files', '--others', '--exclude-standard'], {
        cwd, encoding: 'utf8', timeout: 10000,
      }).trim();
      const allFiles = [...new Set([...diffOutput.split('\n'), ...untrackedOutput.split('\n')])].filter(f => f.trim());
      // Production source only: skip test files and test/e2e directories.
      // Covers web conventions (.test.ts, tests/, fixtures/, test-fixtures/) AND
      // XCTest/Kotlin naming (FooTests.swift, MyAppTests/, MyAppUITests/). Test
      // directories missed here get scanned as production source and false-flag
      // their legitimate test-only markers: iOS naming until 2026-07-02, and
      // hyphenated test dirs (`test-fixtures/`, example-graph) until 2026-07-05.
      const isTest = f => /\.(test|spec)\.(ts|js|tsx|jsx|mjs|cjs|mts|cts|swift|kt)$/.test(f)
        || /Tests\.(swift|kt)$/.test(f)
        || /(^|\/)(__tests__|__mocks__|__fixtures__|tests?|e2e|fixtures|mocks|test-fixtures|test-utils|test-helpers|test-data|testdata)\//.test(f)
        || /(^|\/)[^/]*Tests\//.test(f);
      const isSource = f => /\.(ts|js|tsx|jsx|mjs|cjs|mts|cts|swift|kt|go|py)$/.test(f);
      const srcFiles = allFiles.filter(f => isSource(f) && !isTest(f));
      for (const relPath of srcFiles) {
        if (allow.some(a => relPath.includes(a))) continue;
        let content;
        try { content = fs.readFileSync(path.join(cwd, relPath), 'utf8'); } catch (_) { continue; }
        for (const { re, msg, severity } of patterns) {
          const m = content.match(re);
          if (!m) continue;
          const line = `${relPath}: ${msg} — found \`${m[0].slice(0, 80)}\``;
          (severity === 'advisory' ? advisories : violations).push(line);
        }
      }
    } catch (e) {
      console.log(`[workflow] hygiene scan failed in ${cwd}: ${e.message}`);
    }
    return { violations, advisories };
  }

  // Async: each merge runs the project's pre-merge-commit hook, if it has one
  // (see the note at mergeLock).
  async function mergeDevBranches(wf, res) {
    if (!mergeLock.acquire(wf.id)) {
      return res.status(409).json({ workflow: wf, error: `merge_for_review is already running for this workflow (since ${mergeLock.startedAt(wf.id)}). Wait for it to finish.` });
    }
    try {
      return await mergeDevBranchesLocked(wf, res);
    } finally {
      mergeLock.release(wf.id);
    }
  }

  async function mergeDevBranchesLocked(wf, res) {
    const prdId = wf.input.replace(/\s+/g, '-');

    try {
      // New branching strategy: the run owns `wf.branch`, checked out in the main dir,
      // and task_execution already committed the work there. Do NOT recreate an
      // integration branch from main (that orphans the work) and do NOT make a review
      // worktree (the branch is checked out in the main dir). Merge only the
      // fix_execution worktree branches into wf.branch in place. Legacy runs with no
      // wf.branch keep the original review/<id>-from-main behaviour.
      let reviewBranch, reviewWtPath, devBranches;
      if (wf.branch) {
        reviewBranch = wf.branch;
        wf.reviewBranch = reviewBranch;
        reviewWtPath = projectRoot;
        devBranches = [...new Set(wf.fixBranches || [])];
      } else {
        reviewBranch = `review/${prdId}`;
        wf.reviewBranch = reviewBranch;
        // Round 1: (re)create review branch fresh from main; round 2+: keep it.
        if (wf.round <= 1 || !gitOps.branchExists(reviewBranch)) {
          if (gitOps.branchExists(reviewBranch)) {
            try { gitOps.deleteBranch(reviewBranch, true); } catch (_) {}
          }
          gitOps.createBranchFromMain(reviewBranch);
        }
        reviewWtPath = resolveReviewCwd(prdId, reviewBranch);
        devBranches = [...new Set([
          ...(config.roles.execution || []).map(r => `${r.branch_prefix}-${prdId}`),
          ...(wf.fixBranches || []),
        ])];
      }
      const mergeResults = [];
      if (devBranches.length > 0) markMergeRunning(wf, 'merge_for_review');
      for (const branch of devBranches) {
        try {
          const ahead = gitOps.commitsAhead(branch, reviewBranch);
          console.log(`[workflow] ${branch}: ${ahead} commits ahead of ${reviewBranch}`);
          if (ahead === 0) { mergeResults.push({ branch, status: 'empty' }); continue; }
          try {
            // Try clean merge first
            await gitOps.mergeBranch(branch, reviewWtPath, `Merge ${branch} for review`);
            mergeResults.push({ branch, status: 'merged' });
          } catch (_) {
            // Conflict — abort and mark as conflict (do NOT auto-resolve: -X theirs silently
            // drops changes from previously-merged tasks that modified the same file)
            gitOps.abortMerge(reviewWtPath);
            mergeResults.push({ branch, status: 'conflict', error: 'Merge conflict — task branch must be rebased onto the review branch before it can be merged' });
            console.log(`[workflow] ${branch}: merge conflict, marking as conflict (manual rebase required)`);
          }
        } catch (e) {
          mergeResults.push({ branch, status: 'error', error: e.message });
        }
      }
      if (devBranches.length > 0) {
        const fresh = reloadAfterMerge(wf);
        if (!fresh) return mergeOutlivedWorkflow(wf, res, null);
        wf = fresh;
        wf.reviewBranch = reviewBranch;
      }

      const conflictedBranches = mergeResults.filter(r => r.status === 'conflict');
      if (conflictedBranches.length > 0) {
        wf.steps.merge_for_review = { status: 'error', mergeResults, error: `${conflictedBranches.length} task branch(es) have merge conflicts and must be rebased: ${conflictedBranches.map(r => r.branch).join(', ')}` };
        state.saveWorkflow(wf);
        return res.json({ workflow: wf, mergeResults });
      }

      // LLM test gate: scan EVERY test file added/modified by task_execution or
      // fix_execution agents — the pre-implementation qa_tests gate only saw
      // tests written up front. Without this, a specialist-QA task could commit
      // tests that hit api.anthropic.com / api.openai.com / etc. and slip by.
      const llmScan = scanTestFilesForLlmViolations(reviewWtPath, wf.defaultBranch || 'main');
      if (llmScan.violations.length > 0) {
        wf.steps.merge_for_review = {
          status: 'error',
          mergeResults,
          error: `${llmScan.violations.length} test file(s) in the review branch would call real LLM APIs. Fix the test files on their source branches, re-merge, and retry.\n\n${llmScan.violations.join('\n')}`,
          violations: llmScan.violations,
        };
        state.saveWorkflow(wf);
        return res.status(400).json({ workflow: wf, mergeResults, violations: llmScan.violations });
      }

      // Hygiene gate (#3): block test scaffolding leaked into production source.
      const hygieneScan = scanSourceForTestScaffolding(reviewWtPath, wf.defaultBranch || 'main', config.hygiene || {});
      const hygieneAdvisories = hygieneScan.advisories || [];
      if (hygieneAdvisories.length > 0) {
        console.log(`[workflow] hygiene advisories (non-blocking): ${hygieneAdvisories.length}\n  ${hygieneAdvisories.join('\n  ')}`);
      }
      if (hygieneScan.violations.length > 0) {
        wf.steps.merge_for_review = {
          status: 'error',
          mergeResults,
          error: `${hygieneScan.violations.length} production source file(s) contain test scaffolding that must not ship (env failure hooks / test seams). Remove them on the source branch, re-merge, and retry. If a match is legitimate, exempt it via config.hygiene.allow.\n\n${hygieneScan.violations.join('\n')}`,
          violations: hygieneScan.violations,
          advisories: hygieneAdvisories,
        };
        state.saveWorkflow(wf);
        return res.status(400).json({ workflow: wf, mergeResults, violations: hygieneScan.violations, advisories: hygieneAdvisories });
      }

      // Advisories surfaced on the completed step (visible in the UI / API) but
      // never block — e.g. a `// test-only` comment on a properly-guarded seam.
      wf.steps.merge_for_review = { status: 'completed', mergeResults, advisories: hygieneAdvisories };
      // A lean run's one review is qa_validation, launched through its own
      // handler, so it gets the suite run and every QA gate. The inline QA
      // launch further down is an older, gate-less prompt.
      if (lean.isLean(wf) && !wf.returnTo) {
        wf.currentStep = 'qa_validation';
        wf.steps.qa_validation = { status: 'pending', agents: [] };
        state.saveWorkflow(wf);
        return handleExecutionAdvance(wf, 'launch', null, res, {});
      }
      const nextStep = wf.returnTo || 'code_review';
      wf.currentStep = nextStep;
      wf.returnTo = null;

      if (nextStep === 'code_review') {
        const crAgent = [{
          role: 'Code Reviewer', window: 'code-review', status: 'pending', reportFeedback: true,
          instruction: (() => {
            // Build context about what triggered this review round
            const prevFixStep = wf.steps.fix_execution || wf.steps.fix_review || wf.steps.fix_qa || wf.steps.fix_security;
            const prevQA = wf.steps.qa_validation;
            const prevSecurity = wf.steps.security_audit;
            let reviewContext = '';
            if (wf.round > 1 && prevFixStep) {
              const fixFeedback = (prevFixStep.agents || []).filter(a => a.feedback).map(a => `${a.role}: ${a.feedback}`).join('\n\n');
              reviewContext = `\n\n## THIS IS A RE-REVIEW (Round ${wf.round})\nFocus on verifying the fixes from the previous round. Do not re-raise issues that were already fixed.\n\n### Previous fix reports:\n${fixFeedback}`;
              if (prevQA && prevQA.agents) {
                const qaFb = prevQA.agents.filter(a => a.feedback).map(a => a.feedback).join('\n');
                if (qaFb) reviewContext += `\n\n### QA issues that prompted the fixes:\n${qaFb}`;
              }
              if (prevSecurity && prevSecurity.agents) {
                const secFb = prevSecurity.agents.filter(a => a.feedback).map(a => a.feedback).join('\n');
                if (secFb) reviewContext += `\n\n### Security issues that prompted the fixes:\n${secFb}`;
              }
            }
            // Add design conformance check if a Pencil design file exists in
            // the Companion Specs section. Locates by heading text (handles
            // any section number — example-site §6, example-web §10, etc.).
            let designCheck = '';
            try {
              const prdContent = fs.readFileSync(path.join(docsPath, wf.prdPath || ''), 'utf8');
              let csMatch = prdContent.match(/^##\s+[^\n]*\bcompanion\s+specs?\b[^\n]*\n([\s\S]*?)(?=\n## |(?![\s\S]))/im);
              if (!csMatch) csMatch = prdContent.match(/## §?10[.\s].*?\n([\s\S]*?)(?=\n## §?\d|$)/m);
              if (csMatch) {
                const penFiles = [];
                for (const line of csMatch[1].split('\n')) {
                  if (/\|\s*Done\s*\|/i.test(line) && /\.pen\b|pencil|visual design/i.test(line)) {
                    const cells = line.split('|').map(c => c.trim()).filter(c => c);
                    if (cells.length >= 3) penFiles.push(cells[cells.length - 1]);
                  }
                }
                if (penFiles.length > 0) {
                  const pwCliAvail = config.features && config.features.playwright_cli;
                  const screenshotHint = pwCliAvail ? ` If the match % is borderline or missing, take an independent screenshot with \`playwright-cli\` and re-run the heatmap diff yourself.` : '';
                  const pencilHalt = ` If you need to read .pen files directly, first call \`get_editor_state\` to verify the Pencil MCP is available. If it fails, **STOP** and report: "BLOCKED: Pencil MCP unavailable — please start the Pencil app and re-run this step." Do NOT skip design verification.`;
                  designCheck = `\n6. **DESIGN CONFORMANCE** — A Pencil visual design was approved for this PRD (${penFiles.join(', ')}). Verify that frontend code matches the approved design. Check: colors, spacing, typography, layout, component structure. If the implementation deviates from the design without justification, mark it BLOCKING. Check the dev's fix report for a heatmap match % — if missing, that is BLOCKING.${screenshotHint}${pencilHalt}`;
                }
              }
            } catch {}

            if (wf.round > 1 && reviewContext) {
              // Re-review: targeted single-pass, no parallel sub-agents
              return `## YOU ARE A CODE REVIEWER — NOT A FIX AGENT — READ THIS FIRST\n\n**Your job is to review code changes and report findings. You do NOT write code. You do NOT fix bugs. You do NOT modify files. You read the diff, identify issues, and submit a structured review.**\n\n**FORBIDDEN FEEDBACK FORMAT** — your feedback will be REJECTED if you use any of these patterns (FIX-REPORT format used by Dev agents — wrong for reviewers):\n- \`**All issues addressed:** yes|no\` / \`**Committed:** <hash>\` / \`### Changes\` listing files you modified\n- Any phrasing that implies you made code changes\n\n**REQUIRED FEEDBACK FORMAT** — your feedback MUST contain:\n- \`**Approved:** yes | no\`\n- \`**Blocking:** N  |  **Medium:** N  |  **Low:** N\`\n- \`### Summary\`, \`### Findings\`, \`### Action Items\` sections\n\n**IF YOU SEE A BUG:** REPORT it as a finding with severity (BLOCKING / MEDIUM / LOW) and an Action Item naming the role responsible. DO NOT fix it yourself.\n\n---\n\nYou are a Code Reviewer doing a targeted re-review.\n\nDo NOT use the /code-review skill and do NOT launch parallel sub-agents. Do a single-pass focused review.\n\nPRD path: ${wf.prdPath}\n${reviewContext}\n\n## YOUR TASK\nVerify that each fix listed above actually resolves the issue it claims to fix. Read the relevant changed files directly. Check for regressions introduced by the fixes. Do not re-audit code that was already approved in round 1.\n\n## OUTPUT FORMAT (machine-parsed — use exactly)\n\n## Review: Code Reviewer\n\n**Approved:** yes | no\n**Blocking:** N  |  **Medium:** N  |  **Low:** N\n\n### Summary\n[1-3 sentences]\n\n### Findings\n[Only issues with the fixes. If fixes are clean, say "All blocking issues from round 1 are resolved."]\n\n### Action Items\n- [ ] [role] — description`;
            }
            return `## YOU ARE A CODE REVIEWER — NOT A FIX AGENT — READ THIS FIRST\n\n**Your job is to review code changes and report findings. You do NOT write code. You do NOT fix bugs. You do NOT modify files. You read the diff, identify issues, and submit a structured review.**\n\n**FORBIDDEN FEEDBACK FORMAT** — your feedback will be REJECTED if you use any of these patterns (FIX-REPORT format used by Dev agents — wrong for reviewers):\n- \`**All issues addressed:** yes|no\` / \`**Committed:** <hash>\` / \`### Changes\` listing files you modified\n- Any phrasing that implies you made code changes\n\n**REQUIRED FEEDBACK FORMAT** — your feedback MUST contain:\n- \`**Approved:** yes | no\`\n- \`**Blocking:** N  |  **Medium:** N  |  **Low:** N\`\n- \`### Summary\`, \`### Findings\`, \`### Action Items\` sections\n\n**IF YOU SEE A BUG:** REPORT it as a finding with severity (BLOCKING / MEDIUM / LOW) and an Action Item naming the role responsible. DO NOT fix it yourself. The fix happens in a separate fix_execution step by Dev agents.\n\n---\n\nYou are a Code Reviewer. Review the code changes in this branch.\n\nPRD path: ${wf.prdPath}\nUse the /code-review skill at ${(config.code_review && config.code_review.effort) || 'high'} effort — a multi-angle, recall-biased pass: surface every plausible issue then verify, don't stop at the first few. Review all changes, check for quality, correctness, and adherence to project standards.\n\n## REVIEW SCOPE RULES\n1. **Only review code changes in this branch** — do not review pre-existing code or suggest refactors outside the PRD scope.\n2. **Check the PRD's "Out of scope" section** — do not raise issues about excluded items.\n3. **Classify findings** as BLOCKING or NON-BLOCKING. Be conservative with BLOCKING.\n4. **If code is correct, say "APPROVE."** Do not invent concerns.\n5. **Use the structured review format** from AGENTS.md.${designCheck}\n7. **ACCEPTANCE CRITERIA COVERAGE** — Read the PRD and verify that EVERY acceptance criterion has corresponding code changes. If an AC has no implementation at all, mark it BLOCKING. Include an "AC Coverage" section in your review listing each AC and whether it's covered by the code changes.\n8. **MOCK-ONLY COVERAGE** — Check if any acceptance criteria that depend on external services (LLM calls, third-party APIs, hardware) are only tested with mocked responses. Flag these as "MOCK-ONLY — real integration unverified" in your review so they are flagged for manual testing during demo review. Not all projects use mocks — only flag this when the project's tests actually mock external dependencies.\n9. **MULTI-ANGLE RECALL** — cover these angles explicitly (each has shipped real merged defects): (a) correctness across ALL entity/type variants the spec covers and BOTH directions of every toggle — not just the path the implementation took; (b) silent fail-safe drops (returns 200 while quietly discarding an invalid field); (c) removed or weakened prior behavior; (d) cross-file / contract drift; (e) altitude — a third copy of logic that will drift; (f) dead / unused error contracts; (g) test scaffolding leaked into production (env hooks, ungated test seams).\n10. ${suiteGuardrail.REVIEW_RULE}\n\nThis is round ${wf.round}.${reviewContext}`;
          })(),
        }];
        wf.steps.code_review = { status: 'running', agents: launchWorkflowAgents(wf, crAgent, { useWorktrees: false, cwd: projectRoot }) };
      } else if (nextStep === 'qa_validation') {
        // Extract test file list from qa_tests feedback to focus validation
        const qaTestFeedback = (wf.steps.qa_tests?.agents || []).map(a => a.feedback || '').join('\n');
        const testFileMatches = qaTestFeedback.match(/`([^`]+\.test\.[^`]+)`/g) || [];
        const testFiles = testFileMatches.map(m => m.replace(/`/g, ''));
        // Same JS scope as the main QA launch (lib/js-test-scope.js).
        let inlineJsChanged = null;
        if (config.qa_validation && config.qa_validation.js_scope === 'changed') {
          try {
            inlineJsChanged = execFileSync('git', ['diff', '--name-only', '--diff-filter=AM', `${wf.defaultBranch || 'main'}...${reviewBranch}`], { cwd: reviewWtPath, encoding: 'utf8' })
              .split('\n').map((l) => l.trim()).filter(Boolean);
          } catch (_) { inlineJsChanged = null; }
        }
        const inlineJsScope = jsTestScope.jsScopeSection(config, { projectRoot: reviewWtPath, changedFiles: inlineJsChanged, baseBranch: wf.defaultBranch || 'main' });
        const testFileList = testFiles.length > 0
          ? `\n\n## TEST FILES TO RUN\nThese unit test files were written by the QA step for this PRD:\n${testFiles.map(f => `- ${f}`).join('\n')}\n\nRun these FIRST. ${inlineJsScope ? 'Then run the scoped JS tests in QA SCOPE — CHANGED JS TESTS ONLY below, not the whole suite.' : 'If they all pass, run the broader unit test suite (vitest/jest) to check for regressions.'} Then run any E2E/Playwright .spec.* files written for this PRD.`
          : '';

        let qaRoundContext = '';
        if (wf.round > 1) {
          const prevFix = wf.steps.fix_execution || wf.steps.fix_plan;
          const fixFeedback = prevFix ? (prevFix.agents || []).filter(a => a.feedback).map(a => a.feedback).join('\n') : '';
          if (fixFeedback) qaRoundContext = `\n\n## THIS IS RE-VALIDATION (Round ${wf.round})\nFixes were applied. Focus on verifying the fixes resolved the failures from the previous round.\n\n### Fix reports:\n${fixFeedback}`;
        }

        // Check if PRD has visual designs and playwright-cli is enabled
        let qaVisualSection = '';
        const hasBrowserTesting = config.features && config.features.playwright_cli;
        if (hasBrowserTesting) {
          try {
            const qaPrdContent = fs.readFileSync(path.join(docsPath, wf.prdPath || ''), 'utf8');
            const qaS10 = qaPrdContent.match(/## 10[.\s].*?\n([\s\S]*?)(?=\n## \d|$)/);
            if (qaS10 && /\.pen\b|pencil|visual design/i.test(qaS10[1])) {
              qaVisualSection = `\n\n## VISUAL VERIFICATION — REQUIRED\nThis PRD has an approved Pencil design. After running tests, use the \`qa-browser-testing\` skill to screenshot key pages and verify visual correctness.\nUse \`playwright-cli\` to screenshot at desktop (1440×900) and mobile (390×844) viewports. Verify all key states: default, error, empty, loading.\nInclude screenshot paths in your feedback as evidence.\n\n### PENCIL MCP — CHECK FIRST\nIf you need to export or read .pen design files for heatmap comparison, first call \`get_editor_state\` to verify the Pencil MCP is available. If it fails, **STOP IMMEDIATELY** and report: "BLOCKED: Pencil MCP unavailable — please start the Pencil app and re-run this step." Do NOT skip visual verification.`;
            }
          } catch {}
        }
        const browserSkillRef = hasBrowserTesting ? ' Use the `qa-browser-testing` skill for any browser-based verification.' : '';

        const qaAgent = [{
          role: 'QA', window: 'qa-validate', status: 'pending', reportFeedback: true,
          instruction: `You are QA. Validate that the implementation passes all tests.\n\nPRD path: ${wf.prdPath}\nUse the /qa_review skill.${browserSkillRef}${testFileList}${qaRoundContext}${inlineJsScope}\n\n## VALIDATION STEPS\n\n1. Run the PRD-specific unit tests listed above\n2. ${inlineJsScope ? 'Run the scoped JS tests in QA SCOPE — CHANGED JS TESTS ONLY above (NOT the full suite)' : 'If they pass, run the full unit test suite (e.g. `npx vitest run`) to check for regressions'}\n3. Run any E2E/Playwright .spec.* files written for this PRD\n4. Report results using the structured QA feedback format\n\n## TEST DATA CLEANUP — MANDATORY\nAfter ALL tests finish (pass or fail), delete every test record created during this run.\n- Test users (emails matching \`test-*@example.com\` or \`preflight@example.com\`)\n- Test events, sessions, and any other DB rows created by tests\n- Use the project's delete endpoints or direct DB queries\n- Verify cleanup: query the DB and confirm test records are gone\n- Report cleanup status in your feedback (e.g., "Cleaned up 12 test users, 3 test events")\nDo NOT leave test data behind — it accumulates across runs and pollutes the database.\n\n## IMPORTANT\n- If tests fail, report the EXACT failure output — do not summarize\n- Distinguish between PRD test failures (blocking) and pre-existing failures (non-blocking)\n- Do NOT fix code — only report what fails${qaVisualSection}`,
        }];
        wf.steps.qa_validation = { status: 'running', agents: launchWorkflowAgents(wf, qaAgent, { useWorktrees: false, cwd: projectRoot }) };
      } else if (nextStep === 'security_audit') {
        // Capped loop — skip to security audit after merge
        wf.steps.security_audit = { status: 'pending', agents: [] };
      }

      state.saveWorkflow(wf);
      return res.json({ workflow: wf, mergeResults, ...(nextStep === 'security_audit' ? { needsAdvance: true } : {}) });
    } catch (e) {
      wf.steps.merge_for_review = { status: 'error', error: e.message };
      state.saveWorkflow(wf);
      return res.status(500).json({ workflow: wf, error: e.message });
    }
  }

  // Scan a task agent's log file for API error patterns (last ~4KB).
  function detectLogError(wf, windowName) {
    try {
      const logFile = path.join(logsPath, `${windowName}-${wf.id}.log`);
      if (!fs.existsSync(logFile)) return null;
      const size = fs.statSync(logFile).size;
      const buf = Buffer.alloc(Math.min(4096, size));
      const fd = fs.openSync(logFile, 'r');
      fs.readSync(fd, buf, 0, buf.length, Math.max(0, size - buf.length));
      fs.closeSync(fd);
      const tail = buf.toString('utf8');
      if (/API Error: 5\d\d|"type":"api_error"|Internal server error|Claude AI error/i.test(tail)) return 'api_error';
    } catch (_) {}
    return null;
  }


  // --- Routes ---
  router.get('/workflow', (req, res) => {
    const wf = state.loadWorkflow();
    attachLiveUsage(wf);
    // Enrich running task agents with log error flags (in-memory only — not persisted)
    if (wf?.currentStep === 'task_execution' && wf.taskExecution) {
      for (const ts of Object.values(wf.taskExecution.taskStates)) {
        for (const a of (ts.agents || [])) {
          if (a.status === 'running' && a.window) {
            const err = detectLogError(wf, a.window);
            if (err) a.logError = err;
          }
        }
      }
    }
    // Expose the project's resolved workflow step lists so the UI can render
    // the correct timeline per project (e.g. static-site projects don't have
    // device_testing, iOS projects do). The UI previously used a hardcoded
    // full step list which showed steps that this project never runs.
    // capture_learnings stays in the sequences, because merge_to_main hands
    // off to it by name, but with learnings retired it only skips itself, so
    // the hub's timeline does not show it (an owned run, 2026-12-03, listed a
    // step that can never run). A project that opted back in sees it.
    const learningsOn = !!(config.learnings && config.learnings.enabled === true);
    const shown = (steps) => (learningsOn ? steps : steps.filter((k) => k !== 'capture_learnings'));
    const projectWorkflowSteps = config.workflow ? {
      kickoff: config.workflow.kickoff || [],
      review: config.workflow.review || [],
      execution: shown(withOwnerChecks(config.workflow.execution || [])),
      onboarding: config.workflow.onboarding || [],
      // Resolved server-side (config.workflow.bugfix override or DEFAULT_BUGFIX_STEPS)
      // so the hub can render the bugfix timeline the same way it does the others.
      bugfix: shown(bugfixSequence(config)),
      // The lean trial preset's fixed sequence, for a run with preset: lean.
      lean: shown(lean.LEAN_EXECUTION_STEPS.slice()),
      // The owned chain's fixed sequence, for a run with preset: owned.
      owned: shown(owned.OWNED_EXECUTION_STEPS.slice()),
      // A reconcile run's verify-and-merge sequence, for the active run's tier.
      reconcile: shown(reconcileSequence(config, wf)),
    } : null;
    // Owner-gated AC checklist — surfaced informationally in demo_review (not
    // persisted; recomputed on every fetch from ac_verification's feedback, so
    // it doesn't matter which of the many paths into demo_review was taken).
    // Approving demo_review logs which of these were owner-confirmed to
    // wf.ownerConfirmations — no evidence artifact required (owner_verification
    // removed 2026-07-22; see the extractOwnerChecklist comment above it).
    if (wf?.currentStep === 'demo_review' && wf.steps.demo_review) {
      const acFb = ((wf.steps.ac_verification || {}).agents || []).map(a => a.feedback || '').join('\n');
      wf.steps.demo_review.ownerChecklist = extractOwnerChecklist(acFb);
    }
    // PRD-001 pathology signals — surfaces "is this monolithic run healthy?" signals.
    const pathologySignals = computePathologySignals(wf);
    // PRD-001 findings — parsed from code_review / qa_validation feedback. Read-only.
    const findings = extractFindings(wf);
    // "Can this proceed without a human, and if not, why?" — one derived answer
    // (lib/needs-attention.js) instead of every consumer reassembling it from a
    // different subset of autoAdvanceError / blocked / gate / cap / completed.
    const needsAttention = deriveNeedsAttention(wf);
    // Agents parked on a provider usage limit. Deliberately NOT a
    // needsAttention reason: that list is defined as things waiting on a
    // PERSON, and nothing here resolves itself with time. This one does — so it
    // is reported separately, as information rather than a demand.
    const limitBlocked = agentRecovery.allAgentsOf(wf)
      .filter(a => a && a.blockedOnLimit)
      .map(a => ({
        role: a.role,
        step: a.step || null,
        kind: a.blockedOnLimit.kind || 'usage',
        resetsAt: a.blockedOnLimit.resetsAt || null,
        resumeCount: a.blockedOnLimit.resumeCount || 0,
        detail: limitBlock.describeBlock(a.blockedOnLimit),
      }));
    res.json({
      workflow: wf, projectWorkflowSteps, preset: config.preset, pathologySignals, findings, needsAttention,
      defaultExecutionChain: (config.execution && config.execution.default_chain) || 'lean',
      // project-state.md / ARCHITECTURE.md over their size limits, for the
      // hub's notice. Two stat calls; empty when both are within limits.
      docBudget: docBudget.docBudgetWarnings(projectRoot, path.relative(projectRoot, docsPath) || 'docs'),
      // Which lens actually implemented what. Derived, not stored — the agents
      // already carry their roles, and a run has more than one lens by design
      // (the fix loop retargets deliberately). See lib/run-roles.js.
      runRoles: require('../run-roles').runRoleSummary(wf),
      limitBlocked: limitBlocked.length ? limitBlocked : null,
      maxReviewRounds: config.max_review_rounds || DEFAULT_MAX_REVIEW_ROUNDS,
      // What the run has cost so far (lib/run-cost.js). Running agents are as
      // of the last live read (once a minute), not this request.
      runCost: wf ? costView(wf) : null,
      // The kickoff interview's session is not a workflow agent, so its
      // liveness is reported here for the step card (lib/kickoff-interview.js).
      interview: wf && wf.currentStep === kickoffInterview.STEP
        ? kickoffInterview.interviewLive(wf.steps[kickoffInterview.STEP] && wf.steps[kickoffInterview.STEP].session, tmuxOps)
        : null,
    });
  });

  // PRD-001 pathology signals — pure function, derives "is this run healthy?"
  // hints from current workflow state + running agents' tmux pane output.
  // Returns null when there's no monolithic task agent to monitor.
  function computePathologySignals(wf) {
    if (!wf || wf.currentStep !== 'task_execution' || !wf.taskExecution) return null;
    const states = wf.taskExecution.taskStates || {};
    const stateList = Object.values(states);
    // Only meaningful when monolithic — fine-grained has its own task ticker
    const taskCount = (wf.taskPlan && wf.taskPlan.tasks || []).length;
    if (taskCount !== 1) return null;
    const ts = stateList[0];
    if (!ts) return null;
    const startedAt = ts.startedAt ? new Date(ts.startedAt).getTime() : null;

    // Time since last commit (uses gitOps so it sees the same git state as the ribbon)
    let minutesSinceLastCommit = null;
    if (startedAt) {
      try {
        const commits = gitOps.commitsSince(new Date(startedAt).toISOString(), 5);
        if (commits.length > 0) {
          minutesSinceLastCommit = Math.floor((Date.now() - new Date(commits[0].isoDate).getTime()) / 60_000);
        } else {
          // No commits yet — "minutes since start" is the meaningful number for the stale-commit signal
          minutesSinceLastCommit = Math.floor((Date.now() - startedAt) / 60_000);
        }
      } catch (_) {}
    }

    // Pane-text heuristics — cheap, requires the agent's tmux window
    const runningAgent = (ts.agents || []).find(a => a.status === 'running' && a.window);
    let compactionDetected = false;
    let secondsSincePaneActivity = null;
    let building = false;
    if (runningAgent && wf.sessionName) {
      try {
        const pane = require('child_process').execFileSync('tmux',
          ['capture-pane', '-t', `${wf.sessionName}:${runningAgent.window}`, '-p', '-S', '-200'],
          { encoding: 'utf8', timeout: 3000 });
        // Compaction marker (both Claude and Codex produce one when context fills)
        // Match both past-tense ("Conversation compacted" — visible after the
        // compaction completes) and in-progress ("Compacting conversation…" —
        // visible while the agent is actively compacting). Both states are
        // useful operator signals; pane checks may catch either depending on
        // when the polling interval samples the agent.
        compactionDetected = /Conversation compacted|Compacting conversation|context_compacted|context compacted/i.test(pane);
        // Build-success heuristic: recent xcodebuild/swift build line ending in BUILD SUCCEEDED, or `npm run build` exit 0
        building = /\*\*\s*(?:TEST\s+)?BUILD\s+SUCCEEDED\s*\*\*|Build succeeded|build successful/i.test(pane);
        // Activity: roughly approximate via the tmux pane's display-time — we don't have a true "last update" tmux signal
        // exposed cheaply, so default to "active" if pane is non-empty and the agent is running.
        secondsSincePaneActivity = pane.trim().length > 0 ? 0 : null;
      } catch (_) {}
    }

    // Format-POST retry: any intervention referencing the agent's window
    const formatPostRetried = (wf.overseer && (wf.overseer.interventions || [])
      .some(i => /format|forgot.*feedback|nudge/i.test(i.symptom || i.action || ''))) || false;

    return {
      minutesSinceLastCommit,
      compactionDetected,
      building,
      secondsSincePaneActivity,
      formatPostRetried,
    };
  }

  /**
   * PRD-001: parse structured findings from the most recent code_review and
   * qa_validation agent feedback. Read-only — doesn't alter fix_execution.
   *
   * Returns [{ id, severity, source, label, body, status, matchedBy }] when
   * fix_execution is active or has completed; [] otherwise.
   */
  function extractFindings(wf) {
    if (!wf || !wf.steps) return [];
    const fe = wf.steps.fix_execution;
    if (!fe) return [];

    const out = [];

    // Code review: matches both **BLOCKING-N — ...** style and abbreviated
    // **B1 — ...** / **M5 — ...** / **L1 — ...** style. Different reviewers
    // use different conventions; the dashboard normalizes them.
    const cr = wf.steps.code_review;
    if (cr && cr.agents) {
      for (const a of cr.agents) {
        if (!a.feedback) continue;
        const seen = new Set();
        // Group 1: severity tag (BLOCKING|MEDIUM|LOW|B|M|L). Group 2: number. Group 3: label.
        const rx = /\*\*\s*(BLOCKING|MEDIUM|LOW|B|M|L)[-\s]*(\d+)\s*[—\-:]\s*([^\n*]+?)\s*\*\*/gi;
        let m;
        while ((m = rx.exec(a.feedback)) !== null) {
          const raw = m[1].toUpperCase();
          const severity = raw === 'B' ? 'BLOCKING' : raw === 'M' ? 'MEDIUM' : raw === 'L' ? 'LOW' : raw;
          const num = m[2];
          const label = m[3].trim();
          const id = `code_review-r${wf.round || 1}-${severity.toLowerCase()}-${num}`;
          if (seen.has(id)) continue;
          seen.add(id);
          out.push({
            id, severity, source: `code_review-r${wf.round || 1}`,
            label, body: extractBodyAfter(a.feedback, m.index, m[0].length),
            status: 'pending', matchedBy: null,
          });
        }
      }
    }

    // QA validation: numbered list items under ### Failures
    const qv = wf.steps.qa_validation;
    if (qv && qv.agents) {
      for (const a of qv.agents) {
        if (!a.feedback) continue;
        const failuresMatch = a.feedback.match(/### Failures\s*\n([\s\S]*?)(?=\n###|\n$|$)/);
        if (!failuresMatch) continue;
        const block = failuresMatch[1];
        const rx = /^\s*(\d+)\.\s+(.+?)(?=\n\s*\d+\.|\n###|$)/gms;
        let m;
        while ((m = rx.exec(block)) !== null) {
          const num = m[1];
          const text = m[2].trim();
          const label = text.split('\n')[0].slice(0, 200);
          const id = `qa_validation-r${wf.round || 1}-failure-${num}`;
          out.push({
            id, severity: 'BLOCKING', source: `qa_validation-r${wf.round || 1}`,
            label, body: text,
            status: 'pending', matchedBy: null,
          });
        }
      }
    }

    // Status inference: in_progress if currentTask matches, done if completed
    // Task and finding ids are not reliably strings: a fix planner may emit
    // numeric task ids (the WorkflowStep type has always said `id?: number`),
    // and the monolithic path copies them through verbatim. Calling .split /
    // .includes on a number threw a TypeError out of GET /workflow, which took
    // the whole endpoint down with a 500 — so the Workflow tab rendered nothing
    // and the run could not be closed out, which in turn blocked every start in
    // that project. Coerce rather than assume.
    function tailToken(id) {
      const parts = String(id == null ? '' : id).split('-');
      return parts[parts.length - 1];
    }
    function looseMatch(findingId, taskId) {
      const tail = tailToken(findingId);
      if (!tail || taskId == null) return false;
      return String(taskId).includes(tail);
    }

    const currentTaskId = fe.currentTask && typeof fe.currentTask === 'object' ? fe.currentTask.id : null;
    const completedIds = (fe.completedTasks || []).map(t => t.id).filter(Boolean);
    const completedCommits = (fe.completedTasks || []).map(t => t.commit).filter(Boolean);

    for (const f of out) {
      if (currentTaskId && looseMatch(f.id, currentTaskId)) {
        f.status = 'in_progress';
        f.matchedBy = currentTaskId;
        continue;
      }
      const hit = completedIds.find(cid => looseMatch(f.id, cid));
      if (hit) {
        f.status = 'done';
        const idx = completedIds.indexOf(hit);
        f.matchedBy = completedCommits[idx] || hit;
      }
    }
    return out;
  }

  function extractBodyAfter(text, startIdx, headerLen) {
    const after = text.slice(startIdx + headerLen);
    const stop = after.search(/\n\s*\n\s*\*\*/);
    return (stop > 0 ? after.slice(0, stop) : after.slice(0, 500)).trim();
  }

  // One start path, two callers: the route, and a readiness check (dryRun)
  // that the work queue uses to say whether its next entry would start.
  function reply(status, json) { return { status, json }; }

  function startWorkflow(body, { dryRun = false } = {}) {
    const { type, input, reviewMode: startReviewMode, autoIterateRemaining: startAutoIterate, developerCli: startDeveloperCli, reviewerCli: startReviewerCli, builderRole: startBuilderRole, override: startOverride, preset: startPreset } = body || {};
    if (!type) return reply(400, { error: 'type required' });
    if (!['review', 'execution', 'kickoff', 'onboarding', 'bugfix', 'reconcile', 'scaffold'].includes(type)) return reply(400, { error: 'type must be review, execution, kickoff, onboarding, bugfix, or reconcile' });
    // Which execution chain: lean (the default, or asked for) or full. See lean-execution.js.
    const presetCheck = lean.validatePreset(type, startPreset, config.execution && config.execution.default_chain);
    if (presetCheck.error) return reply(400, { error: presetCheck.error });
    let leanRefusal = null;
    if (presetCheck.preset === lean.LEAN_PRESET) {
      // Resolved the way the launcher will resolve it, including a legacy
      // per-run developerCli, so the refusal names the CLI that would really run.
      const probe = { type, ...(startDeveloperCli ? { developerCli: startDeveloperCli } : {}) };
      leanRefusal = lean.leanStartRefusal((step) => resolveStepLaunchSettings(step, probe, config.cli, config.step_groups).cli);
    }
    const presetResolution = lean.resolveStartPreset(presetCheck, leanRefusal);
    if (presetResolution.refusal) return reply(400, { error: presetResolution.refusal, leanRefused: true });
    const runPreset = presetResolution.preset;
    if (presetResolution.fallback && !dryRun) console.log(`[workflow] Lean default not available, starting the full chain: ${presetResolution.fallback}`);
    if (startDeveloperCli && !VALID_CLIS.includes(startDeveloperCli)) {
      return reply(400, { error: `developerCli must be one of ${VALID_CLIS.join(', ')}` });
    }
    // reviewerCli additionally accepts 'auto' — resolved server-side (below)
    // to a CLI different from the developer's, so the cross-model diversity
    // property holds for ALL callers, not just hub-originated starts.
    if (startReviewerCli && startReviewerCli !== 'auto' && !VALID_CLIS.includes(startReviewerCli)) {
      return reply(400, { error: `reviewerCli must be 'auto' or one of ${VALID_CLIS.join(', ')}` });
    }
    // A CLI disabled installation-wide can't be requested — enabled_clis comes
    // from ~/.build-studio/config.json when present, else binary auto-detection.
    // The hub pickers filter by the same list, so this only trips on
    // hand-crafted requests or a stale UI.
    const enabledClis = resolveEnabledClis();
    for (const requested of [startDeveloperCli, startReviewerCli]) {
      if (requested && requested !== 'auto' && !enabledClis.includes(requested)) {
        return reply(400, { error: `CLI '${requested}' is not enabled on this installation (enabled: ${enabledClis.join(', ')}). Adjust enabled_clis in ~/.build-studio/config.json.` });
      }
    }
    // Which role builds this run. Rejected rather than defaulted: see
    // validateBuilderRole. Absent = the PRD's own `**Role:**` line if it has
    // one (applied further down, once the PRD is resolved), else execution[0].
    let resolvedBuilderRole = null;
    let builderRoleSource = null;
    if (startBuilderRole) {
      const picked = validateBuilderRole(config, startBuilderRole);
      if (picked.error) return reply(400, { error: picked.error });
      resolvedBuilderRole = picked.role.role;
      builderRoleSource = 'picker';
    }
    // Onboarding, kickoff and scaffold take no input: the project (its files,
    // docs/inputs/, its ADRs) is the input. Kickoff used to require one and used
    // it only as a label.
    if (!['onboarding', 'kickoff', 'scaffold'].includes(type) && !input) return reply(400, { error: 'input required' });

    const existing = state.loadWorkflow();
    if (existing) return reply(409, { error: 'workflow already active', workflow: existing });

    const activeRun = state.loadRun();
    if (activeRun && activeRun.state === 'executing') {
      return reply(409, { error: 'execution tab has an active run — cancel it first' });
    }

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    let prdPath = null;
    let itemId = null; // set when `input` named a backlog user story / task
    let steps, currentStep;
    let taskPlan = null; // bugfix synthesizes its single-task plan up front (no planning step)
    let reconcileTrack = null; // the track a reconcile run verifies and merges

    if (type === 'reconcile') {
      // `input` is the track's record id. The track must have finished its own
      // steps (align, reviews, decisions, apply) on reconcile/<id>.
      const tracksLib = require('../reconcile-track');
      const recordId = String(input || '').trim();
      try { reconcileTrack = tracksLib.loadTrack(projectRoot, recordId); } catch (_) { reconcileTrack = null; }
      if (!reconcileTrack) return reply(404, { error: `No reconcile track ${recordId}.` });
      if (reconcileTrack.status !== tracksLib.OPEN) return reply(409, { error: `Reconcile track ${recordId} is ${reconcileTrack.status}.` });
      if (reconcileTrack.currentStep !== 'ready' || !reconcileTrack.branch) {
        return reply(409, { error: `Reconcile track ${recordId} is at ${reconcileTrack.currentStep}, not ready: finish its steps first.` });
      }
      itemId = recordId;
      prdPath = reconcileTrack.record;
      const seq = reconcileSequence(config, { reconcileTier: reconcileTrack.tier });
      steps = {};
      for (const k of seq) steps[k] = k === 'merge_to_main' ? { status: 'pending' } : { status: 'pending', agents: [] };
      currentStep = seq[0];
    } else if (type === 'kickoff') {
      steps = {
        ceo_synthesis: { status: 'pending', agents: [] },
        pm_scoping: { status: 'pending', agents: [] },
        // Both are created; the project's kickoff sequence decides which one
        // pm_scoping hands over to (owner_interview in the shipped presets).
        owner_interview: { status: 'pending', agents: [] },
        owner_consultations: { status: 'pending', agents: [] },
        team_review: { status: 'pending', agents: [] },
        pm_revision: { status: 'pending', agents: [] },
        companion_specs: { status: 'pending', agents: [] },
        devops_init: { status: 'pending', agents: [] },
      };
      // The first step of this project's kickoff sequence: fast-track has no
      // CEO synthesis and starts at scoping. Only a step the kickoff handler
      // knows is accepted, so a malformed sequence still starts somewhere real.
      const kickoffSeq = (config.workflow && config.workflow.kickoff) || [];
      currentStep = kickoffSeq.length && steps[kickoffSeq[0]] ? kickoffSeq[0] : 'ceo_synthesis';
    } else if (type === 'scaffold') {
      // Builds what ADR-001 decided: the kickoff's devops_init, run later,
      // after a plan the owner approves. Only once ADR-001 exists and is no
      // longer Pending; a kickoff whose inputs deferred the stack ends without
      // a scaffold, and this is how it gets one.
      const stack = stackDecision(docsPath);
      if (!stack.exists) {
        return reply(400, { error: 'No ADR-001 in docs/adrs/. A Scaffold run builds the stack ADR-001 decides; write and accept it first.' });
      }
      if (stack.pending) {
        return reply(409, { error: `${stack.file} is still Pending. A Scaffold run starts once the stack decision is made and ADR-001 is updated.` });
      }
      const { findRole } = require('../config');
      if (!findRole(config, 'DevOps')) {
        return reply(400, { error: 'No DevOps role in this project. A Scaffold run is done by DevOps; add the role under roles.standalone in .build-studio/config.yaml.' });
      }
      steps = {};
      for (const k of SCAFFOLD_STEPS) steps[k] = { status: 'pending', agents: [] };
      currentStep = SCAFFOLD_STEPS[0];
    } else if (type === 'onboarding') {
      // PRD-001 v1: only available when docs/onboarding/inventory.json exists
      // (the button has run) AND docs/vision.md does not (workflow hasn't completed yet).
      const inventoryPath = path.join(projectRoot, 'docs', 'onboarding', 'inventory.json');
      const visionPath = path.join(docsPath, 'vision.md');
      if (!fs.existsSync(inventoryPath)) {
        return reply(400, { error: 'No docs/onboarding/inventory.json — run Onboard project from the home screen first.' });
      }
      if (fs.existsSync(visionPath)) {
        return reply(400, { error: 'docs/vision.md already exists — onboarding has already run for this project.' });
      }
      steps = {
        discovery:           { status: 'pending', agents: [] },
        ceo_synthesis:       { status: 'pending', agents: [] },
        architect_backfill:  { status: 'pending', agents: [] },
        pm_synthesis:        { status: 'pending', agents: [] },
        devops_detect:       { status: 'pending', agents: [] },
        owner_interview:     { status: 'pending', agents: [] },
        team_review:         { status: 'pending', agents: [] },
        pm_revision:         { status: 'pending', agents: [] },
        owner_signoff:       { status: 'pending', agents: [] },
      };
      // First step of this project's onboarding sequence, as the kickoff does.
      const onboardingSeq = (config.workflow && config.workflow.onboarding) || [];
      currentStep = onboardingSeq.length && steps[onboardingSeq[0]] ? onboardingSeq[0] : 'discovery';
    } else if (type === 'bugfix') {
      // Bugfix: a lean execution flow driven by a single Bug backlog item. No
      // PRD, no planning, no review panel — the bug file is the spec. `input` is
      // the bug id (e.g. LS-029). Validate the item, synthesize a one-task plan,
      // and build the bugfix step dict. The Fixing status flip + fix/<id> branch
      // happen below (after the clean-tree guard, so they land on the run branch).
      const relDocsPath = config.docs_path || './docs';
      const bugId = input.trim().toUpperCase().replace(/\s+/g, '-');
      if (!isValidId(bugId)) {
        return reply(400, { error: `bugfix input must be a backlog item id (e.g. LS-029), got "${input}".` });
      }
      let bug = null;
      try {
        bug = readItem(projectRoot, relDocsPath, bugId);
      } catch (e) {
        return reply(400, { error: `Could not read backlog item ${bugId}: ${e.message}` });
      }
      const invalid = validateBugfixStart(bug, bugId);
      if (invalid) return reply(invalid.status, { error: invalid.error });

      const builderRole = resolveBuilderRole(config, bug);
      if (!builderRole) {
        return reply(400, { error: `No execution role configured to build the fix for ${bugId}. Add at least one role under roles.execution in .build-studio/config.yaml.` });
      }

      itemId = bugId;
      // wf.prdPath points downstream prompts at the bug file (derived the same way
      // readItem locates it) — "PRD path: X" then hands agents the bug as the spec.
      const docsRel = relDocsPath.replace(/^\.\//, '');
      prdPath = path.posix.join(docsRel, 'backlog', `${bugId}.md`);
      taskPlan = { tasks: [buildBugfixTask(bugId, bug, builderRole)] };

      const bugfixSteps = bugfixSequence(config);
      const BUGFIX_MANUAL_GATES = new Set(['merge_to_main']);
      const BUGFIX_PER_STEP_EXTRAS = { task_execution: { completedTasks: [] } };
      steps = {};
      for (const stepKey of bugfixSteps) {
        const base = BUGFIX_MANUAL_GATES.has(stepKey) ? { status: 'pending' } : { status: 'pending', agents: [] };
        steps[stepKey] = { ...base, ...(BUGFIX_PER_STEP_EXTRAS[stepKey] || {}) };
      }
      currentStep = bugfixSteps[0] || 'task_execution';
    } else {
      // Resolve the PRD path. `input` is either a PRD name/description OR a
      // backlog user story / task ID (e.g. EX-001). When it names a backlog
      // item we pull the PRD from that item's `prd:` field and gate on its
      // lifecycle status. Disambiguation is unambiguous: PRDs live in
      // docs/prds/, never docs/backlog/, so a PRD name never resolves to an
      // item file (and vice versa).
      const relDocsPath = config.docs_path || './docs';
      const storyId = input.trim().toUpperCase().replace(/\s+/g, '-');
      let story = null;
      if (isValidId(storyId)) {
        try {
          story = readItem(projectRoot, relDocsPath, storyId);
        } catch (e) {
          return reply(400, { error: `Could not read backlog item ${storyId}: ${e.message}` });
        }
      }

      if (story) {
        // Gate 1 — the story/task must reference a PRD.
        const prdRef = typeof story.prd === 'string' ? story.prd.trim() : '';
        if (!prdRef) {
          return reply(400, { error: `${story.type || 'Item'} ${storyId} has no PRD. Add a "prd:" field linking it to its PRD before running a ${type} workflow.` });
        }
        // readItem normalises `prd:` to a repo-relative docs/prds/<file>.md path
        // when it can resolve it; an unresolved ref stays verbatim and won't exist.
        if (!fs.existsSync(path.join(projectRoot, prdRef))) {
          return reply(404, { error: `${storyId} references a PRD ("${story.prd}") that does not exist on disk.` });
        }
        // Gate 2 — status must match the stage this workflow operates on.
        const requiredStatus = type === 'review' ? 'Drafted' : 'Reviewed';
        if (story.status !== requiredStatus) {
          return reply(409, { error: `${storyId} is "${story.status || 'unset'}", but a ${type} run requires status "${requiredStatus}". Move the item to ${requiredStatus} first.` });
        }
        // Gate 3 — what it depends on must be built. Overridable: the owner
        // may know a dependency is only nominal, or be building both at once.
        if (type !== 'review' && !startOverride) {
          const unbuilt = require('../backlog').unbuiltDependencies(projectRoot, relDocsPath, story);
          if (unbuilt.length > 0) {
            const lines = unbuilt.map((d) => `  - ${d.id}${d.title ? ` — ${d.title}` : ''}: ${d.status ? `"${d.status}"` : 'no backlog item found'}`);
            return reply(409, {
              error: `Cannot start execution: ${storyId} depends on ${unbuilt.length === 1 ? 'an item that is' : 'items that are'} not built yet:\n\n${lines.join('\n')}\n\n`
                + `Build ${unbuilt.length === 1 ? 'it' : 'them'} first (status Implemented or Done), or retry with {"override": true} to build ${storyId} anyway.`,
              unbuiltDependencies: unbuilt,
              canOverride: true,
            });
          }
        }
        prdPath = prdRef;
        itemId = storyId;
      } else {
        const prdsDir = path.join(docsPath, 'prds');
        if (fs.existsSync(prdsDir)) {
          const match = fs.readdirSync(prdsDir).find(f => f.toUpperCase().includes(input.toUpperCase().replace(/\s+/g, '-')));
          if (match) prdPath = `docs/prds/${match}`;
        }
        if (!prdPath) return reply(404, { error: `PRD not found matching "${input}"` });
      }

      const prdExists = fs.existsSync(path.join(projectRoot, prdPath));

      // The PRD names its own track (Part 2). Applied only when the caller did
      // not pick explicitly, so the picker always wins — and only for execution
      // runs, which are the ones that have a builder at all.
      //
      // A hint that does not resolve FAILS the start rather than being ignored.
      // The alternative is starting under a silently different role than the
      // document names, which is the failure this feature exists to remove; a
      // typo in a header line is cheap to fix and the error names the roster.
      if (type === 'execution' && !resolvedBuilderRole && prdExists) {
        let hint = null;
        try {
          hint = suggestBuilderRole({
            prdText: fs.readFileSync(path.join(projectRoot, prdPath), 'utf8'),
            item: story || null,
          });
        } catch (_) { /* unreadable PRD is caught by the gates above */ }
        if (hint) {
          const picked = validateBuilderRole(config, hint.value);
          if (picked.error) {
            return reply(400, {
              error: `The ${hint.source === 'prd' ? 'PRD' : 'backlog item'} names builder role "${hint.value}", which this project does not have. ${picked.error}`,
            });
          }
          resolvedBuilderRole = picked.role.role;
          builderRoleSource = hint.source;
        }
      }

      if (type === 'review') {
        steps = {
          pm_draft: { status: prdExists ? 'completed' : 'pending' },
          reviewing: { status: 'pending', agents: [] },
          pm_fix: { status: 'pending' },
        };
        currentStep = prdExists ? 'reviewing' : 'pm_draft';
      } else {
        // Execution workflow: the qa_tests / task_execution / etc. steps create
        // git worktrees that only contain committed content. An untracked PRD is
        // invisible inside those worktrees, which makes agents report "PRD not
        // found" and waste a full round. Fail fast with a clear message.
        if (prdExists) {
          try {
            const { execFileSync } = require('child_process');
            execFileSync('git', ['ls-files', '--error-unmatch', prdPath], {
              cwd: projectRoot, stdio: ['pipe', 'pipe', 'pipe'],
            });
          } catch (_) {
            return reply(400, {
              error: `PRD exists on disk but is not tracked in git: ${prdPath}. Execution agents run in isolated worktrees that only contain committed content, so an untracked PRD is invisible to them. Commit the PRD first:\n\n  git add ${prdPath} && git commit -m "docs: add ${path.basename(prdPath, '.md')}"\n\nThen re-start the execution workflow.`,
              prdUntracked: true,
              prdPath,
            });
          }
          // Preparation → Execution gate (project conventions: PM owns it —
          // every Required Companion Specs row must have a path and exist on
          // disk before Execution starts). Previously enforced only by QA's
          // own defense-in-depth self-check at qa_tests (a documented /qa
          // skill rule, not an engine check) — nothing stopped an execution
          // workflow from starting at all while a PRD's own table still
          // showed a Required row Pending (launch-studio LS-094/PRD-039,
          // 2026-07-24: ADR-013's amendment never landed; execution started
          // anyway and wasted a full qa_tests round before QA caught it).
          // Enforce it here too, at the actual start gate, with the same
          // {override:true} escape hatch pattern used by every other gate in
          // this file — a deliberate owner call to proceed anyway must stay
          // possible, just not the silent default.
          // The PRD must name the role that builds it, when the project asks
          // for that. Off by default — see config.js DEFAULTS.execution.
          //
          // The gate is about the LINE being there, not about whether it
          // resolves: an unresolvable value already fails above, unconditionally
          // and with a better message. What this adds is "the PM did not say",
          // which is otherwise indistinguishable from "this project has one
          // track" and silently falls through to roles.execution[0].
          //
          // Self-limiting: skipped when the project has fewer than two
          // execution roles. With one role there is nothing to choose,
          // execution[0] is unambiguously right, and demanding the line would
          // block every run in exchange for nothing. A project that later adds
          // a second role starts enforcing automatically — which is exactly
          // when the question becomes real.
          const execRoleNames = ((config.roles && config.roles.execution) || []).map(r => r.role);
          if (!startOverride
              && (config.execution && config.execution.require_builder_role)
              && execRoleNames.length > 1
              && !resolvedBuilderRole) {
            const roleList = execRoleNames;
            return reply(400, {
              error: `Cannot start execution: ${prdPath} does not name the role that should build it, and this project requires it (execution.require_builder_role).\n\n`
                + `Add a header line to the PRD, above the first "##" section:\n\n    **Role:** ${roleList[0] || '<execution role>'}\n\n`
                + `Available: ${roleList.join(', ') || '(none configured)'}. `
                + `You can also pick one for this run only, or retry with {"override": true} to build under ${roleList[0] || 'the default role'}.`,
              needsBuilderRole: true,
              roles: roleList,
              canOverride: true,
            });
          }
          // Refuse to start against a simulator that no longer exists.
          //
          // Preflight already checked this, but only inside the QA suite — the
          // far end of a run. An Xcode update that removes a runtime deletes
          // every device on it, so the pinned UDID silently stops resolving,
          // and the run does not find out until execution is already done.
          // Measured 2026-09-06: three hours of task_execution against a
          // simulator that was not there.
          //
          // Existence only, no boot: this is on the start request, and booting
          // can take minutes. QA still boots it later, by which point the
          // device is known to exist.
          if (!startOverride && config.simulator && config.simulator.destination) {
            let simCheck;
            try {
              simCheck = qaSuite.checkSimulatorAvailable(config.simulator.destination);
            } catch (e) {
              // The check itself failing is not a reason to block a run — that
              // would trade a real outage for a self-inflicted one.
              console.warn('[start] simulator check threw, continuing:', e.message);
              simCheck = { ok: true, action: 'check-failed' };
            }
            if (!simCheck.ok) {
              return reply(400, {
                error: `Cannot start execution: ${simCheck.reason}.\n\n`
                  + `Pinned in .build-studio/config.yaml as:\n    ${config.simulator.destination}\n\n`
                  + 'List what this machine actually has, then update the id:\n'
                  + '    xcrun simctl list devices available\n\n'
                  + 'Retry with {"override": true} to start anyway.',
                simulatorUnavailable: true,
                destination: config.simulator.destination,
                canOverride: true,
              });
            }
          }
          if (!startOverride) {
            const prdContent = fs.readFileSync(path.join(projectRoot, prdPath), 'utf8');
            const incomplete = findIncompleteRequiredSpecs(prdContent);
            if (incomplete.length > 0) {
              return reply(400, {
                error: `Cannot start execution: ${incomplete.length} Required companion spec(s) in ${prdPath}'s Companion Specs table are not Done yet. Deliver them (or correct the table if they're actually complete), then retry. To bypass, retry with {"override": true}.\n\nIncomplete:\n${incomplete.map(s => `  - ${s.spec}: ${s.status}`).join('\n')}`,
                incompleteSpecs: incomplete,
                canOverride: true,
              });
            }
          }
        }
        // Build steps from the resolved preset sequence so preset-specific
        // steps (e.g. mobile-app's device_testing between security_audit and
        // demo_review) actually exist in the workflow state. Previously this
        // dict was hardcoded, so any step the preset added beyond the default
        // web-app sequence was silently dropped — example-ios's PRD-001 surfaced this
        // when device_testing was missing entirely from the workflow.
        const PER_STEP_EXTRAS = {
          task_execution: { completedTasks: [] },
        };
        const MANUAL_GATES = new Set(['merge_for_review', 'demo_review', 'merge_to_main']);
        const executionSequence = runPreset === lean.OWNED_PRESET ? owned.OWNED_EXECUTION_STEPS
          : runPreset === lean.LEAN_PRESET ? lean.LEAN_EXECUTION_STEPS : withOwnerChecks((config.workflow && config.workflow.execution) || [
          'qa_tests', 'planning', 'task_execution', 'merge_for_review',
          'coverage_matrix', 'qa_validation', 'ac_verification', 'security_audit',
          'final_review', 'demo_review', 'merge_to_main', 'capture_learnings',
        ]);
        steps = {};
        for (const stepKey of executionSequence) {
          const base = MANUAL_GATES.has(stepKey) ? { status: 'pending' } : { status: 'pending', agents: [] };
          steps[stepKey] = { ...base, ...(PER_STEP_EXTRAS[stepKey] || {}) };
        }
        currentStep = executionSequence[0] || 'qa_tests';
      }
    }

    // PRD branching strategy (2026-06-03) — guardrail: a review/execution run may
    // only start from a clean default branch. This alone prevents a new run from
    // stacking on a previous run's leftover branch (the PRD-025-on-PRD-024 failure)
    // or sweeping unrelated uncommitted work into the run. Deterministic per-run
    // branch CREATION + merge/delete lifecycle is staged separately — it requires
    // rewiring merge_for_review (which builds its integration branch from main and
    // is entangled with the worktree flow), so it must be validated on both an iOS
    // and a web run before shipping.
    // PRD branching strategy (2026-06-03): every review/execution run works on its
    // OWN branch (review/<id> or exec/<id>), created fresh from the default branch,
    // surfaced in the UI, and merged + deleted + returned-to-default when the run
    // ends. Deterministic — no agent-freelanced branches, and the guardrail blocks
    // a run from stacking on a previous run's leftover branch / a dirty tree.
    let runBranch = null;
    let runDefaultBranch = 'main';
    if (type === 'review' || type === 'execution' || type === 'bugfix' || type === 'reconcile') {
      const { execFileSync } = require('child_process');
      const g = (args) => execFileSync('git', args, { cwd: projectRoot, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
      try { runDefaultBranch = (g(['rev-parse', '--abbrev-ref', 'origin/HEAD']) || '').replace(/^origin\//, '') || 'main'; } catch {}
      let curBranch = '';
      try { curBranch = g(['branch', '--show-current']); } catch {}
      if (curBranch !== runDefaultBranch) {
        return reply(409, { error: `Cannot start a ${type} run: the working tree is on "${curBranch || '(detached HEAD)'}", not ${runDefaultBranch}. Finish, merge, or abort that branch first so the run starts from a clean ${runDefaultBranch}.`, currentBranch: curBranch });
      }
      // Dirty-tree check applies to branch-creating runs (execution + bugfix):
      // both do `checkout -b <run>/<id>`, which carries uncommitted changes onto
      // the run branch and would block the final merge_to_main (which refuses a
      // dirty tree). Review creates no branch and commits to the default branch
      // directly, so working with uncommitted drafts present is fine (and matches
      // how the owner works — parallel PRD drafting).
      if (type === 'execution' || type === 'bugfix' || type === 'reconcile') {
        let dirty = '';
        try { dirty = g(['status', '--porcelain']); } catch {}
        if (dirty) {
          return reply(409, { error: `Cannot start a ${type} run: ${runDefaultBranch} has uncommitted changes — they'd be carried onto the run branch and block the final merge. Commit, stash, or discard them first.` });
        }
      }
      // Branch CREATION is scoped to execution + bugfix (the runs whose code lands
      // on the default branch). The review WF only refines docs and has multiple
      // completion points, so its branch+merge lifecycle is a separate follow-up;
      // for now it commits to the (guardrail-clean) default branch directly.
      if (type === 'execution' || type === 'bugfix') {
        runBranch = type === 'bugfix' ? `fix/${itemId.toLowerCase()}` : `exec/${input.replace(/\s+/g, '-')}`;
        try { g(['rev-parse', '--verify', runBranch]); return reply(409, { error: `Branch ${runBranch} already exists from a previous run. Merge or delete it first.` }); } catch (_) { /* good — does not exist */ }
      }
      // A reconcile run takes over the track's existing branch. It is checked out
      // in the track's worktree, which must be clean before it is given up.
      if (type === 'reconcile') {
        runBranch = reconcileTrack.branch;
        try { g(['rev-parse', '--verify', `refs/heads/${runBranch}`]); } catch (_) {
          return reply(409, { error: `Branch ${runBranch} of reconcile track ${itemId} is missing.` });
        }
        if (reconcileTrack.worktree && fs.existsSync(reconcileTrack.worktree)) {
          let wtDirty = '';
          try { wtDirty = execFileSync('git', ['status', '--porcelain'], { cwd: reconcileTrack.worktree, encoding: 'utf8' }).trim(); } catch {}
          if (wtDirty) return reply(409, { error: `The track's worktree ${reconcileTrack.worktree} has uncommitted changes. Commit or discard them first.` });
        }
      }
    }

    // Every check has passed. A readiness check stops here, before the first
    // side effect (the run branch), so it asks exactly what a start asks.
    if (dryRun) {
      return reply(200, { ready: true, type, prdPath, itemId, branch: runBranch, defaultBranch: runDefaultBranch,
        ...(resolvedBuilderRole ? { builderRole: resolvedBuilderRole, builderRoleSource } : {}),
        ...(runPreset ? { preset: runPreset } : {}) });
    }

    if (runBranch && type === 'reconcile') {
      // The branch moves from the track's worktree to the main checkout, where
      // the slot's agents work. The track hands over to this run.
      const { execFileSync } = require('child_process');
      const tracksLib = require('../reconcile-track');
      try {
        if (reconcileTrack.worktree && fs.existsSync(reconcileTrack.worktree)) {
          execFileSync('git', ['worktree', 'remove', reconcileTrack.worktree], { cwd: projectRoot, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
        }
        execFileSync('git', ['checkout', runBranch], { cwd: projectRoot, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
      } catch (e) {
        return reply(500, { error: `Failed to check out ${runBranch}: ${e.message}` });
      }
      tracksLib.saveTrack(projectRoot, { ...reconcileTrack, status: tracksLib.VERIFYING, worktree: null, workflowId: `${type}-${timestamp}`, handedOverAt: new Date().toISOString() });
    } else if (runBranch) {
      const { execFileSync } = require('child_process');
      try {
        execFileSync('git', ['checkout', '-b', runBranch, runDefaultBranch], { cwd: projectRoot, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
      } catch (e) {
        return reply(500, { error: `Failed to create run branch ${runBranch}: ${e.message}` });
      }
    }

    // Bugfix flips the bug's status to Fixing AFTER the run branch is checked out,
    // so the status write lands on fix/<id> (not the default branch) and gets
    // captured by the pre-merge docs auto-commit. Doing it before the clean-tree
    // guard above would make the tree dirty and abort the run.
    if (type === 'bugfix' && itemId) {
      try { setBugItemStatus(itemId, 'Fixing'); }
      catch (e) { console.warn(`[bugfix] failed to flip ${itemId} → Fixing:`, e.message); }
    }

    const wf = {
      id: `${type}-${timestamp}`,
      type, input: input || '', prdPath, itemId, currentStep, steps,
      // Bugfix synthesizes its single-task plan at start (no planning step). Left
      // undefined for other types, which build taskPlan during their planning step.
      ...(taskPlan ? { taskPlan } : {}),
      round: 1, feedback: [],
      sessionName: `wf-${timestamp}`,
      // The run's working branch (checked out in the main dir). Everything commits
      // here; merge_to_main / review-end merges it to `defaultBranch` then deletes it.
      branch: runBranch,
      defaultBranch: runDefaultBranch,
      reviewBranch: (type === 'execution' || type === 'bugfix' || type === 'reconcile') ? runBranch : null,
      // A reconcile run: which track it verifies, and its risk tier (which
      // decides whether security_audit is in the sequence).
      ...(reconcileTrack ? { reconcileId: reconcileTrack.id, reconcileTier: reconcileTrack.tier } : {}),
      returnTo: null,
      reviewMode: startReviewMode || config.review_mode || 'parallel',
      autoIterateRemaining: startAutoIterate || 0,
      // Legacy per-run CLI knobs: stored ONLY when an explicit value arrives
      // (old hub/API callers). New runs leave them unset so the step group
      // uses the project's per-role selectors (cli.developer_cli/reviewer_cli).
      // Which execution role builds this run. Stored as the canonical role NAME
      // so the launcher re-resolves it the same way a bugfix's `role:` is
      // resolved — one resolution path, not two.
      ...(resolvedBuilderRole ? { builderRole: resolvedBuilderRole, builderRoleSource } : {}),
      // Set only for a lean run; absent means the full chain.
      ...(runPreset ? { preset: runPreset } : {}),
      // Why a run that would have been lean by default runs the full chain.
      ...(presetResolution.fallback ? { presetFallback: presetResolution.fallback } : {}),
      ...(startDeveloperCli ? { developerCli: startDeveloperCli } : {}),
      ...(startReviewerCli
        ? { reviewerCli: resolveReviewerCliAtStart(startReviewerCli, startDeveloperCli || (config.cli && config.cli.default) || 'claude', enabledClis) }
        : {}),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    // Bugfix enters at task_execution with its plan already synthesized — mirror
    // the taskExecution shape the monolithic execution path builds after planning
    // so advancing the pending task_execution step launches the fix task normally.
    if (type === 'bugfix' && wf.taskPlan) initTaskExecution(wf);

    state.saveWorkflow(wf);

    // Shadow-mode second opinion on the PRD header's builder-role line
    // (lib/decision-points.js). Asked for every execution run with a PRD,
    // whoever picked the role, so the log holds headers that name none too.
    if (type === 'execution' && wf.prdPath) {
      try {
        const prdText = fs.readFileSync(path.join(projectRoot, wf.prdPath), 'utf8');
        const raw = parseBuilderRoleHint(prdText);
        const picked = raw ? validateBuilderRole(config, raw) : null;
        decisionPoints.shadowBuilderRole({
          projectConfig: config, wf, prdText,
          executionRoles: (config.roles && config.roles.execution) || [],
          resolvedRole: picked && picked.role ? picked.role.role : null,
        });
      } catch (_) { /* advisory: an unreadable PRD is caught by the gates above */ }
    }

    // Over-limit docs are logged, never refused (lib/doc-budget.js).
    for (const w of docBudget.docBudgetWarnings(projectRoot, path.relative(projectRoot, docsPath) || 'docs')) {
      console.warn(`[workflow] ${docBudget.formatDocBudgetWarning(w)}`);
    }

    // Human gates, reported on the START RESPONSE — not only from the Backlog
    // tab's pre-click scan. That scan covered one of three ways a run begins:
    // the Workflow tab has its own start path, and an automated caller hits this
    // endpoint directly with no UI at all. FAZ-243 was started by an unattended
    // job and then by hand from the Workflow tab, and neither saw the six gates
    // its specs carry — including AC-5's owner decision, which the run then
    // headed straight for (2026-08-09).
    //
    // A run for a queued item takes that queue entry, wherever it was started
    // from: the queue's own start names its entry, any other start links the
    // first pending entry for the item (lib/work-queue.js).
    if (itemId && workQueue.WORKFLOW_ACTION[type]) {
      try {
        workQueue.linkStartedRun(config.statePath, {
          itemId, entryId: body && body.queueEntryId, action: workQueue.WORKFLOW_ACTION[type],
          run: { kind: 'workflow', id: wf.id, type },
        });
      } catch (e) { console.warn(`[work-queue] could not link ${itemId}: ${e.message}`); }
    }

    return reply(200, { workflow: wf });
  }

  router.post('/workflow/start', (req, res) => {
    const r = startWorkflow(req.body);
    res.status(r.status).json(r.json);
  });

  router.post('/workflow/feedback', (req, res) => {
    const { role, feedback, taskIndex, step: claimedStep } = req.body;
    if (!role || !feedback) return res.status(400).json({ error: 'role and feedback required' });
    const wf = state.loadWorkflow();
    if (!wf) return res.status(404).json({ error: 'no active workflow' });

    // Feedback is matched to an agent by ROLE within the CURRENT step, so a
    // report that arrives after the run has moved on lands wherever a
    // same-named agent now sits. Four PRD reviews were recorded as
    // companion-spec deliverables that way, marking that step done without a
    // single spec being written (fazon FAZ-222, 2026-08-03).
    //
    // Agents now stamp the step they were launched for into the curl. A
    // mismatch is refused rather than misfiled: the content is still in the
    // agent's transcript, and the recovery path can deliver it deliberately.
    if (claimedStep && claimedStep !== wf.currentStep) {
      console.warn(`[workflow] feedback from ${role} for step=${claimedStep} rejected — run is now on ${wf.currentStep}`);
      return res.status(409).json({
        error: `This run has moved on to "${wf.currentStep}"; your feedback was for "${claimedStep}" and was NOT recorded. `
          + 'Do not re-post it against the current step — it belongs to a step that has closed.',
        currentStep: wf.currentStep,
        claimedStep,
      });
    }

    // Route per-task feedback during wave-based task_execution.
    // Recovery: if the agent forgot `taskIndex` (common after context
    // compaction — agent reconstructs the curl from memory and drops the
    // field), find the unique running task whose agent matches this role.
    // Without this recovery the request falls through to the step-level
    // branch below, where `step.agents` doesn't hold per-task agents, and
    // the POST is rejected with "agent <role> not found in current step",
    // leaving the workflow stalled.
    if (wf.currentStep === 'task_execution') {
      let idx = taskIndex;
      if (idx === undefined && wf.taskExecution && wf.taskExecution.taskStates) {
        const matches = [];
        for (const [k, ts] of Object.entries(wf.taskExecution.taskStates)) {
          if (ts.status !== 'running') continue;
          const has = (ts.agents || []).some(a => normalizeRole(a.role) === normalizeRole(role));
          if (has) matches.push(Number(k));
        }
        if (matches.length === 1) {
          idx = matches[0];
          console.log(`[workflow] feedback recovery: routed role=${role} → taskIndex=${idx} (POST omitted taskIndex)`);
        }
      }
      if (idx !== undefined) {
        return handleTaskFeedback(wf, idx, role, feedback, res);
      }
    }

    const step = wf.steps[wf.currentStep];
    if (!step || !step.agents) return res.status(400).json({ error: 'current step has no agents' });

    const agent = step.agents.find(a => normalizeRole(a.role) === normalizeRole(role));
    if (!agent) return res.status(404).json({ error: `agent ${role} not found in current step` });

    // Check the step's machine-parsed contract HERE, while the agent is still
    // alive to fix it. Rejecting at approve time (the old behaviour) surfaced
    // hours later as a dead approve button, long after the agent was reaped —
    // see plan-contract.js for the incident.
    const contract = checkFeedbackContract(wf.currentStep, feedback, tryParseJSON);
    if (!contract.ok) {
      const outcome = rejectionOutcome(agent.contractRejections, contract.error);
      agent.contractRejections = outcome.rejections;
      if (outcome.action === 'reject') {
        // Keep the payload. It may be the only copy outside the transcript, and
        // discarding it would trade one silent loss for another.
        agent.rejectedFeedback = feedback;
        state.saveWorkflow(wf);
        console.warn(`[workflow] ${role} feedback rejected (${outcome.rejections}/${MAX_REJECTIONS}) — no parseable plan for step ${wf.currentStep}`);
        return res.status(400).json({ error: outcome.error, rejections: outcome.rejections });
      }
      // At the cap: stop arguing, keep the content, and put it in front of the
      // owner instead of leaving the agent to burn context retrying.
      step.status = 'blocked';
      step.error = outcome.error;
      agent.contractViolation = true;
      console.warn(`[workflow] ${role} feedback accepted after ${outcome.rejections} contract failures — step ${wf.currentStep} blocked for owner review`);
    }

    agent.feedback = feedback;
    agent.status = 'done';
    agent.completedAt = new Date().toISOString();
    // Manual checks the report leaves for the owner, kept for the run's
    // owner_checks step (lib/awaiting-owner.js). Never blocking.
    wf.ownerChecks = awaitingOwner.mergeOwnerChecks(wf.ownerChecks, awaitingOwner.parseOwnerChecks(feedback), wf.currentStep);
    // Shadow only: asks the decision layer the gate-blocked question and logs
    // it beside the regex's answer. Not awaited, never acted on, and a no-op
    // unless decisions are configured (decide.js).
    decisionPoints.shadowGateBlocked({ projectConfig: config, wf, role, feedback });
    // Clear any stale watchdog error (e.g. a false dead-process halt fired while
    // the agent was still finishing) — delivered feedback proves the agent lived.
    agent.error = undefined;
    if (agent.startedAt && agent.agentCwd) {
      agent.tokenUsage = computeTokenUsage(agent.startedAt, agent.completedAt, agent.agentCwd, agent.model, agent.cliSessionId);
    }
    // FU-1: harvest the opencode events stream into tokenUsage + kick actual-model resolution.
    captureOpencodeTelemetry(wf, agent, (f) => (f.steps?.[wf.currentStep]?.agents || []).find(a => normalizeRole(a.role) === normalizeRole(role)));
    // Codex: read the session id out of its own banner, then its rollout.
    // MUST run before reapAgentWindow — the pane log is the only link, and
    // reaping the window is what stops it being written.
    captureCodexTelemetry(wf, agent);
    // Telemetry is harvested from files, not the pane — safe to close it now.
    reapAgentWindow(wf, agent);
    closeAgentBrowsersOf(wf, agent, 'reported');
    const feedbackEntry = { role, feedback, round: wf.round, step: wf.currentStep, at: new Date().toISOString() };
    wf.feedback.push(feedbackEntry);

    state.saveWorkflow(wf);

    // Track whether injected learnings were cited or recurred
    trackLearningsEffectiveness(agent.injectedLearnings, feedback);

    // Append to telemetry log
    appendTelemetryLog(wf, feedbackEntry);

    // Auto-iterate: if all agents done and auto-iterate budget remains, auto-advance
    // A step blocked by a guardrail must not auto-advance: advancing runs the
    // approval path, which is exactly what the block says cannot succeed. It
    // needs the owner, so leave it for needs-attention to surface.
    const allDone = step.status !== 'blocked'
      && step.agents.every(a => a.status === 'done' || a.status === 'error');
    const hasFeedback = step.agents.some(a => a.feedback && a.feedback.trim().length > 0);
    const autoRemaining = wf.autoIterateRemaining || 0;

    if (allDone && hasFeedback && wf.autoAdvance) {
      // Checkbox auto-advance (wf.autoAdvance) is normally driven by the 8s
      // server-side timer, which macOS App Nap throttles/suspends when this
      // project-server isn't the foregrounded tab — so the workflow stalls on
      // an approval step until the owner switches to it (foregrounding wakes
      // the process, the client-side effect then fires the advance). The
      // feedback POST already woke the (possibly napped) server, so kick the
      // tick the instant the last agent finishes — RUN IT SYNCHRONOUSLY in this
      // wake window, NOT via setTimeout: a deferred timer is throttled exactly
      // like the 8s interval (the process naps the moment this response is sent,
      // before the timer fires — the original intermittent-stall bug). The
      // outbound /workflow/advance request the tick issues is active I/O that
      // keeps the process awake through the advance. Respond first so the agent
      // is unblocked promptly, then run the tick.
      // Mutually exclusive with the autoIterate budget path below.
      console.log(`[workflow] Auto-advance (checkbox): agents done, kicking tick synchronously for step=${wf.currentStep}`);
      res.json({ ok: true });
      try { serverSideAutoAdvanceTick(); } catch (e) { console.error('[workflow] Auto-advance tick failed:', e.message); }
      return;
    } else if (allDone && hasFeedback && autoRemaining > 0) {
      wf.autoIterateRemaining = autoRemaining - 1;
      state.saveWorkflow(wf);
      console.log(`[workflow] Auto-iterate: ${autoRemaining - 1} remaining, auto-advancing step=${wf.currentStep}`);
      // Same App-Nap reasoning as above — run synchronously, not on a timer.
      res.json({ ok: true });
      try { autoAdvanceWorkflow(state.loadWorkflow()); } catch (e) { console.error('[workflow] Auto-advance failed:', e.message); }
      return;
    }

    res.json({ ok: true });
  });

  // What a cancel would leave behind: backlog items filed while the repo was on
  // the run's branch (filed-on-branch.js). Cancelling returns the checkout to
  // the default branch, where they don't exist yet; the cancel dialog lists them.
  function cancelImpact(wf) {
    const defaultBranch = wf.defaultBranch || 'main';
    return {
      branch: wf.branch || null,
      defaultBranch,
      filedItems: itemsFiledOnBranch(projectRoot, config.docs_path || './docs', wf.branch, defaultBranch),
    };
  }

  router.get('/workflow/cancel-impact', (req, res) => {
    const wf = state.loadWorkflow();
    if (!wf) return res.status(404).json({ error: 'no active workflow' });
    res.json(cancelImpact(wf));
  });

  router.post('/workflow/cancel', (req, res) => {
    const wf = state.loadWorkflow();
    if (!wf) return res.status(404).json({ error: 'no active workflow' });
    // Cancel moves the checkout and deletes branches; under a running merge
    // that fails on git's index lock or strands the merge half-done.
    if (mergeLock.startedAt(wf.id)) {
      return res.status(409).json({ error: `A merge for this workflow is running (since ${mergeLock.startedAt(wf.id)}). Cancel once it finishes.` });
    }
    const deleteWorktrees = req.body?.deleteWorktrees === true;
    const { filedItems } = cancelImpact(wf);
    // Cancelling a bugfix run releases the bug back to Backlog so it can be
    // re-run later. Do this BEFORE stopWorkflow: if the Fixing flip was still
    // uncommitted, reverting it makes the tree clean again so stopWorkflow can
    // return the checkout to the default branch. Only touch an in-flight Fixing
    // bug — never a bug that already reached Done via a completed merge.
    if (wf.type === 'bugfix' && wf.itemId) {
      try {
        const bug = readItem(projectRoot, config.docs_path || './docs', wf.itemId);
        if (bug && bug.status === 'Fixing') setBugItemStatus(wf.itemId, 'Backlog');
      } catch (e) { console.error('[bugfix] cancel status revert failed:', e.message); }
    }
    stopWorkflow(wf);
    // A reconcile run's branch is the track's work, built over days: cancelling
    // the verification hands it back to the track (ready again), never deletes it.
    if (wf.type === 'reconcile' && wf.reconcileId) {
      try {
        const tracksLib = require('../reconcile-track');
        const t = tracksLib.loadTrack(projectRoot, wf.reconcileId);
        if (t && t.status === tracksLib.VERIFYING) tracksLib.saveTrack(projectRoot, { ...t, status: tracksLib.OPEN, workflowId: null, currentStep: 'ready' });
      } catch (e) { console.error('[reconcile] cancel hand-back failed:', e.message); }
    } else if (deleteWorktrees) {
      try { cleanupBranches(wf); } catch (e) { console.error('[workflow] cancel cleanup error:', e.message); }
    }
    broadcast('worktrees-updated', {});
    res.json({ ok: true, deletedBranches: deleteWorktrees && wf.type !== 'reconcile', filedItems });
  });

  router.post('/workflow/open', (req, res) => {
    const wf = state.loadWorkflow();
    if (!wf) return res.status(404).json({ error: 'no active workflow' });
    tmuxOps.openTerminal(wf.sessionName);
    res.json({ ok: true });
  });

  router.post('/workflow/finish', (req, res) => {
    const wf = state.loadWorkflow();
    if (!wf) return res.status(404).json({ error: 'no active workflow' });
    if (wf.currentStep !== 'completed') return res.status(400).json({ error: 'workflow not completed yet' });
    // Branches already cleaned by merge_to_main — just stop tmux and clear state
    stopWorkflow(wf);
    broadcast('worktrees-updated', {});
    res.json({ ok: true });
  });

  router.post('/workflow/model-override', (req, res) => {
    const wf = state.loadWorkflow();
    if (!wf) return res.status(404).json({ error: 'no active workflow' });
    const { stepModelOverrides, reviewMode, autoIterateRemaining } = req.body;
    if (stepModelOverrides) wf.stepModelOverrides = { ...(wf.stepModelOverrides || {}), ...stepModelOverrides };
    if (reviewMode) wf.reviewMode = reviewMode;
    if (autoIterateRemaining !== undefined) wf.autoIterateRemaining = autoIterateRemaining;
    state.saveWorkflow(wf);
    res.json({ ok: true });
  });

  // Can a run be started right now, and if not, why? Mirrors the guardrails in
  // POST /workflow/start so the Backlog tab's per-item Start button can show the
  // blocked reason UP FRONT instead of letting the owner click into a 409.
  //
  // The two blockers are deliberately distinct: `activeWorkflow` clears on its
  // own when the current run finishes, while `dirty`/`wrongBranch` need the
  // owner to do something. The UI colours them differently for that reason.
  //
  // Read-only — runs the same git reads the start guardrail does, nothing else.
  router.get('/workflow/start-readiness', (req, res) => {
    const { execFileSync } = require('child_process');
    const g = (args) => execFileSync('git', args, { cwd: projectRoot, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
    let defaultBranch = 'main';
    try { defaultBranch = (g(['rev-parse', '--abbrev-ref', 'origin/HEAD']) || '').replace(/^origin\//, '') || 'main'; } catch (_) {}
    let branch = '';
    try { branch = g(['branch', '--show-current']); } catch (_) {}
    // A git read that throws is reported as not-dirty rather than blocking every
    // button — the authoritative check still runs server-side at start.
    let dirty = false;
    try { dirty = g(['status', '--porcelain']).length > 0; } catch (_) {}
    const active = state.loadWorkflow();


    // needsAttention distinguishes "a run is working" from "a run is finished
    // but still holding the slot" — both block a start, but only the second one
    // clears when the owner does something.
    res.json({
      needsAttention: deriveNeedsAttention(active),
      activeWorkflow: active ? { id: active.id, type: active.type, input: active.input || null, currentStep: active.currentStep } : null,
      branch,
      defaultBranch,
      onDefaultBranch: !!branch && branch === defaultBranch,
      dirty,
    });
  });

  // What the documents say this run should build under, so the start view can
  // preselect the picker and show a mismatch before the run rather than after.
  //
  // Best-effort by design: no status gates, no 404s. The authoritative checks
  // run at start; this only answers "what would be preselected", and a caller
  // typing a half-finished id must get a quiet null rather than a red error.
  router.get('/workflow/builder-role', (req, res) => {
    const input = String(req.query.input || '').trim();
    const execution = (config.roles && config.roles.execution) || [];
    const out = { suggested: null, source: null, raw: null, resolves: null, roles: execution.map(r => r.role) };
    if (!input) return res.json(out);

    let prdPath = null;
    let story = null;
    try {
      const { readItem, isValidId } = require('../backlog');
      const relDocsPath = path.relative(projectRoot, docsPath) || 'docs';
      if (isValidId(input)) {
        try { story = readItem(projectRoot, relDocsPath, input); } catch (_) { story = null; }
      }
      if (story && typeof story.prd === 'string' && story.prd.trim()) prdPath = story.prd.trim();
      if (!prdPath) {
        const prdsDir = path.join(docsPath, 'prds');
        if (fs.existsSync(prdsDir)) {
          const match = fs.readdirSync(prdsDir).find(f => f.toUpperCase().includes(input.toUpperCase().replace(/\s+/g, '-')));
          if (match) prdPath = `docs/prds/${match}`;
        }
      }
    } catch (_) { /* best effort */ }

    let prdText = '';
    if (prdPath) {
      try { prdText = fs.readFileSync(path.join(projectRoot, prdPath), 'utf8'); } catch (_) {}
    }
    const hint = suggestBuilderRole({ prdText, item: story });
    if (!hint) return res.json(out);
    const picked = validateBuilderRole(config, hint.value);
    res.json({
      ...out,
      suggested: picked.role ? picked.role.role : null,
      source: hint.source,
      raw: hint.value,
      // false = the document names a role this project does not have. The start
      // request will refuse it; saying so here turns that into a fixable
      // message instead of a surprise at the moment of starting.
      resolves: !picked.error,
    });
  });

  // Per-(role, step) performance for this project. The hub fans this out across
  // the registry — the comparison of one role ACROSS projects is the product,
  // since that is what separates "this model is weak" from "this project's
  // command file is stale".
  //
  // `seed=1` back-fills from surviving snapshots. Offered once, for a project
  // that has not completed a run since this shipped, and explicitly partial:
  // snapshots keep only the last ten files, so what comes back is whatever
  // history happened to survive rather than the project's real record.
  router.get('/workflow/scorecard', (req, res) => {
    const project = config.name || path.basename(projectRoot);
    let records = agentScorecard.readLog(config.statePath);
    let seeded = 0;
    if (String(req.query.seed || '') === '1') {
      // Read the snapshot files directly rather than via state.restoreSnapshot:
      // that helper is built for actually restoring a run and stamps
      // `updatedAt = now`, which would date every seeded record to today and
      // quietly destroy the one thing history is for.
      const snapshotsDir = path.join(config.statePath, 'snapshots');
      const seen = new Set();
      let files = [];
      try { files = fs.readdirSync(snapshotsDir).filter((f) => f.endsWith('.json')); } catch (_) { files = []; }
      for (const file of files) {
        try {
          const wf = JSON.parse(fs.readFileSync(path.join(snapshotsDir, file), 'utf8'));
          if (!wf || !wf.id || seen.has(wf.id)) continue;   // one row per RUN, not per snapshot
          seen.add(wf.id);
          records = records.concat(agentScorecard.agentRecords(wf, project));
          seeded += 1;
        } catch (e) {
          // Named, not swallowed. A silent catch here is what made the first
          // version of this return zero rows with no clue why — it called
          // listSnapshots()' entries `.name` when the field is `.file`, threw
          // on every iteration, and reported an empty scorecard as success.
          console.warn(`[scorecard] skipping snapshot ${file}: ${e.message}`);
        }
      }
    }
    const deduped = agentScorecard.dedupe(records);
    res.json({
      project,
      rows: agentScorecard.aggregate(deduped),
      agents: deduped.length,
      seededFromSnapshots: seeded,
      // Stated so a reader knows why early rows look thin, rather than
      // concluding the agents are cheap.
      usageTrustedFrom: agentScorecard.USAGE_TRUSTED_FROM,
    });
  });

  router.get('/workflow/snapshots', (req, res) => {
    res.json({ snapshots: state.listSnapshots() });
  });

  // PRD-001: commits since an ISO timestamp on the project's HEAD.
  // Powers the monolithic-task commit ribbon UI.
  router.get('/workflow/branch-commits', (req, res) => {
    const since = String(req.query.since || '');
    const max = req.query.max ? parseInt(String(req.query.max)) : 50;
    if (!since) return res.json({ commits: [] });
    const commits = gitOps.commitsSince(since, max);
    res.json({ commits });
  });

  router.get('/workflow/token-stats', (req, res) => {
    // Collect token usage per PRD across all snapshots + current workflow
    const byPrd = {}; // prdId → { tokens, costUSD, snapshots: [] }

    function sumWorkflow(wf) {
      if (!wf) return;
      const prdId = wf.input || wf.id || 'unknown';
      // `unpriced` is reported, not hidden. An agent whose model is not in the
      // rate table now yields costUSD: null, and adding null to a running total
      // gives NaN — which would poison a whole project's figure invisibly.
      // Skipping it silently is barely better: the total then reads LOWER the
      // less of the run is understood. Counting the gap is what makes the
      // number safe to compare across projects.
      if (!byPrd[prdId]) byPrd[prdId] = { prdId, tokens: 0, costUSD: 0, unpricedAgents: 0 };
      const add = (u) => {
        if (!u) return;
        byPrd[prdId].tokens += (Number(u.inputTokens) || 0) + (Number(u.outputTokens) || 0);
        if (Number.isFinite(Number(u.costUSD))) byPrd[prdId].costUSD += Number(u.costUSD);
        else byPrd[prdId].unpricedAgents += 1;
      };
      for (const step of Object.values(wf.steps || {})) {
        add(step.cumulativeTokens);                       // earlier agent cycles
        for (const agent of (step.agents || [])) add(agent.tokenUsage);
      }
      // task_execution agents live under wf.taskExecution.taskStates
      for (const ts of Object.values(wf.taskExecution?.taskStates || {})) {
        add(ts.cumulativeTokens);
        for (const agent of (ts.agents || [])) add(agent.tokenUsage);
      }
    }

    // Scan all snapshots — deduplicate by prdId (only count each workflow run once
    // by using the latest snapshot per workflow id)
    const seenWfIds = new Set();
    for (const snap of state.listSnapshots()) {
      try {
        const wf = state.restoreSnapshot(snap.name);
        if (!wf || seenWfIds.has(wf.id)) continue;
        seenWfIds.add(wf.id);
        sumWorkflow(wf);
      } catch (_) {}
    }

    // Also include current workflow (may not be snapshotted yet)
    const current = state.loadWorkflow();
    if (current && !seenWfIds.has(current.id)) sumWorkflow(current);

    const prds = Object.values(byPrd)
      .filter(p => p.tokens > 0)
      .sort((a, b) => b.tokens - a.tokens);

    const projectTokens  = prds.reduce((s, p) => s + p.tokens,  0);
    const projectCostUSD = prds.reduce((s, p) => s + p.costUSD, 0);

    res.json({ prds, projectTokens, projectCostUSD: Math.round(projectCostUSD * 10000) / 10000 });
  });

  router.post('/workflow/restore', (req, res) => {
    const { snapshotFile } = req.body;
    if (!snapshotFile) return res.status(400).json({ error: 'snapshotFile is required' });
    try {
      const wf = state.restoreSnapshot(snapshotFile);
      res.json({ workflow: wf, restored: snapshotFile });
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });

  router.get('/workflow/log', (req, res) => {
    const { window } = req.query;
    const lines = Math.min(parseInt(req.query.lines || '80', 10), 300);
    const wf = state.loadWorkflow();
    if (!wf || !window) return res.json({ log: '' });
    const target = `${wf.sessionName}:${window}`;
    const live = stripAnsi(tmuxOps.capturePane(target, lines));
    if (live && live.trim()) return res.json({ log: live, source: 'pane' });

    // The pane is gone — reaped after the agent reported, or lost with the
    // session. pipe-pane has been streaming it to disk all along, so the log
    // outlives the window; read the tail of that instead of returning nothing.
    try {
      const file = path.join(logsPath, `${window}-${wf.id}.log`);
      const text = fs.readFileSync(file, 'utf8');
      const tail = renderPipePaneLog(text).split('\n').slice(-lines).join('\n');
      return res.json({ log: tail, source: 'file' });
    } catch (_) {
      return res.json({ log: live || '', source: 'pane' });
    }
  });

  /** Agents on the current step, reading through the task_execution mirror. */
  function agentsOfCurrentStep(wf) {
    const step = (wf.steps || {})[wf.currentStep] || {};
    const mirrored = step.agents || [];
    if (mirrored.length > 0) return mirrored;
    if (wf.currentStep !== 'task_execution') return [];
    const states = (wf.taskExecution && wf.taskExecution.taskStates) || {};
    return Object.values(states).flatMap((ts) => (ts && ts.agents) || []);
  }

  // --- Recovering an agent that finished but never reported ------------------
  //
  // See lib/transcript-recovery.js. An agent can complete its work and end its
  // turn without running the feedback curl; the workflow then waits forever on
  // output that already exists on disk. Nudging the pane is unreliable — under
  // memory pressure the process stops accepting input at all — so read the
  // report out of the CLI transcript instead.

  /**
   * What an agent left in git — the evidence that survives when a CLI writes no
   * transcript. Read-only; every failure degrades to "no evidence" rather than
   * throwing, because this runs inside a listing endpoint.
   */
  function gitWorkFacts(wf, agent) {
    const { execFileSync } = require('child_process');
    const cwd = (agent.agentCwd && fs.existsSync(agent.agentCwd)) ? agent.agentCwd : projectRoot;
    const base = wf.defaultBranch || 'main';
    const git = (args) => execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 10000, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
    try {
      const log = git(['log', '--format=%h\x1f%s', `${base}..HEAD`, '--max-count=20']);
      const commits = log ? log.split('\n').filter(Boolean).map((l) => {
        const [sha, subject] = l.split('\x1f');
        return { sha, subject: subject || '' };
      }) : [];
      if (!commits.length) return { commits: [], dirty: [] };

      let filesChanged; let insertions; let deletions;
      try {
        const stat = git(['diff', '--shortstat', `${base}...HEAD`]);
        const f = /(\d+) files? changed/.exec(stat);
        const i = /(\d+) insertions?/.exec(stat);
        const d = /(\d+) deletions?/.exec(stat);
        if (f) filesChanged = Number(f[1]);
        if (i) insertions = Number(i[1]);
        if (d) deletions = Number(d[1]);
      } catch (_) { /* churn is a nicety */ }

      let dirty = [];
      try {
        dirty = git(['status', '--porcelain']).split('\n').filter(Boolean).map((l) => l.slice(3));
      } catch (_) { /* leave empty */ }

      return { commits, filesChanged, insertions, deletions, dirty, base, cwd };
    } catch (_) {
      return { commits: [], dirty: [] };
    }
  }

  router.get('/workflow/recoverable', (req, res) => {
    const wf = state.loadWorkflow();
    if (!wf) return res.json({ recoverable: [] });
    const recoverable = [];
    for (const agent of agentsOfCurrentStep(wf)) {
      if (agent.feedback) continue;
      // Recovery is for an agent that EXITED without reporting. One that is
      // still running may report yet; filing a reconstruction now would put
      // words in its mouth while it works (phoclub PHO-130, 2026-12-02).
      if (agent.status === 'running') continue;
      // Prefer the agent's OWN words when they survive. The git reconstruction
      // is a weaker substitute — it says what landed, not what the agent
      // concluded — so it is only offered when no transcript exists.
      const found = transcriptRecovery.recoverAgentOutput(agent);
      if (found) {
        recoverable.push({
          role: agent.role,
          window: agent.window,
          status: agent.status,
          source: 'transcript',
          chars: found.chars,
          preview: found.text.slice(0, 400),
        });
        continue;
      }
      const facts = gitWorkFacts(wf, agent);
      if (!exitRecovery.hasRecoverableWork(facts, agent.role, wf.currentStep)) continue;
      const summary = exitRecovery.buildWorkSummary({
        role: agent.role, cli: agent.cli, step: wf.currentStep, ...facts,
      });
      recoverable.push({
        role: agent.role,
        window: agent.window,
        status: agent.status,
        source: 'commits',
        commits: facts.commits.length,
        dirty: facts.dirty.length,
        chars: summary.length,
        preview: summary.slice(0, 400),
      });
    }
    res.json({ recoverable });
  });

  router.post('/workflow/recover', (req, res) => {
    const { role } = req.body || {};
    const wf = state.loadWorkflow();
    if (!wf) return res.status(404).json({ error: 'no active workflow' });
    if (!role) return res.status(400).json({ error: 'role is required' });

    const agent = agentsOfCurrentStep(wf).find(a => normalizeRole(a.role) === normalizeRole(role));
    if (!agent) return res.status(404).json({ error: `agent ${role} not found on ${wf.currentStep}` });
    if (agent.feedback) return res.status(400).json({ error: `${role} has already reported` });
    if (agent.status === 'running') {
      return res.status(409).json({ error: `${role} is still running — it may report yet. Recover only an agent whose process has exited.` });
    }

    // The agent's own words first; the git reconstruction only when no
    // transcript exists (codex and opencode write none).
    const found = transcriptRecovery.recoverAgentOutput(agent);
    let text = found ? found.text : null;
    let origin = found ? found.transcript : null;
    let source = found ? 'transcript' : null;
    if (!text) {
      // A planner leaves nothing in git to reconstruct from, so say that
      // instead of the generic "no commits" message — the branch usually HAS
      // commits, they just belong to earlier rounds' Dev agents.
      if (exitRecovery.isPlanningRole(agent.role)) {
        return res.status(404).json({
          error: `nothing to recover for ${role} — a planner's output is the JSON plan it posts, and that never lands in git, `
            + `so there is nothing to reconstruct from (any commits on this branch are earlier agents' work). `
            + `Relaunch ${wf.currentStep} instead — a planner that produced no report produced nothing to lose.`,
        });
      }
      if (exitRecovery.VERDICT_STEPS.has(wf.currentStep)) {
        return res.status(404).json({
          error: `nothing to recover for ${role} — ${wf.currentStep} delivers a verdict, not commits, so any commits on this branch are the builder's work. `
            + `Relaunch ${wf.currentStep} instead: a review that produced no report produced nothing to lose.`,
        });
      }
      const facts = gitWorkFacts(wf, agent);
      if (!exitRecovery.hasRecoverableWork(facts, agent.role, wf.currentStep)) {
        return res.status(404).json({
          error: `nothing to recover for ${role} — no final report in its transcript and no commits on this branch. `
            + 'There is no evidence it produced anything; relaunch the step instead.',
        });
      }
      text = exitRecovery.buildWorkSummary({
        role: agent.role, cli: agent.cli, step: wf.currentStep, ...facts,
      });
      origin = `${facts.commits.length} commit(s) in ${facts.cwd}`;
      source = 'commits';
    }

    // Deliver it exactly as the agent should have: through the feedback
    // endpoint, so the format gates, telemetry capture, window reaping and
    // auto-advance chain all run unchanged. Recovery must not become a second,
    // weaker way into workflow state — which matters most for the git
    // reconstruction, since that is the weaker evidence of the two.
    console.log(`[recover] delivering ${text.length} chars for ${agent.role} from ${origin} (${source})`);
    const http = require('http');
    const body = JSON.stringify({ role: agent.role, step: wf.currentStep, feedback: text });
    const fwd = http.request({
      hostname: 'localhost',
      port: config.port,
      path: '/api/workflow/feedback',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
    }, (r) => {
      let data = '';
      r.on('data', c => data += c);
      r.on('end', () => {
        let parsed = {};
        try { parsed = JSON.parse(data) || {}; } catch (_) {}
        if (r.statusCode >= 400) {
          return res.status(r.statusCode).json({
            error: parsed.error || `feedback rejected (HTTP ${r.statusCode})`,
            recovered: text.length,
          });
        }
        res.json({ ok: true, role: agent.role, chars: text.length, source, origin });
      });
    });
    fwd.on('error', (e) => res.status(502).json({ error: `could not deliver recovered feedback: ${e.message}` }));
    fwd.write(body);
    fwd.end();
  });

  // --- Server-side auto-advance ---
  // Controlled by wf.autoAdvance flag (set via POST /workflow/auto-advance).
  // Runs on a timer, checking workflow state and advancing when appropriate.
  let _autoAdvanceTimer = null;

  // Track consecutive auto-advance rejections (HTTP 4xx from /workflow/advance). A gate
  // that keeps refusing — e.g. qa_tests with no committed tests, or qa_validation.strict
  // with failing tests — used to loop every 8s with no signal ("approved but stuck"). After
  // a small ceiling we stash the gate error on the step (wf.steps[x].autoAdvanceError) and
  // stop hammering, so it surfaces instead of spinning silently. Reset on success, on a
  // step change, or when auto-advance is re-enabled.
  let _aaReject = { step: null, count: 0, error: null };
  const AUTO_ADVANCE_MAX_REJECTS = 3;

  /**
   * Record an advance the server refused to act on, and pause once it keeps
   * happening. Shared by the two ways a refusal arrives: a 4xx from a gate, and
   * a 200 that declined to do anything (see `declined` below).
   */
  function noteAdvanceRefusal(stepKey, action, errMsg) {
    _aaReject = _aaReject.step === stepKey
      ? { step: stepKey, count: _aaReject.count + 1, error: errMsg }
      : { step: stepKey, count: 1, error: errMsg };
    console.warn(`[auto-advance] ${stepKey} ${action} refused (#${_aaReject.count}): ${errMsg}`);
    if (_aaReject.count < AUTO_ADVANCE_MAX_REJECTS) return;
    try {
      const w = state.loadWorkflow();
      if (w && w.steps && w.steps[stepKey]) {
        w.steps[stepKey].autoAdvanceError = errMsg;
        state.saveWorkflow(w);
      }
    } catch (_) {}
    console.warn(`[auto-advance] paused on step=${stepKey} after ${_aaReject.count} refusals — needs manual attention (fix + re-enable, override, or skip)`);
  }

  function startAutoAdvanceTimer() {
    if (_autoAdvanceTimer) return;
    _autoAdvanceTimer = setInterval(() => {
      try { serverSideAutoAdvanceTick(); } catch (e) { console.error('[auto-advance] tick error:', e.message); }
    }, 8000);
    // Also run immediately
    setTimeout(() => {
      try { serverSideAutoAdvanceTick(); } catch (e) { console.error('[auto-advance] tick error:', e.message); }
    }, 500);
  }

  function stopAutoAdvanceTimer() {
    if (_autoAdvanceTimer) { clearInterval(_autoAdvanceTimer); _autoAdvanceTimer = null; }
  }

  function serverSideAutoAdvanceTick() {
    const wf = state.loadWorkflow();
    if (!wf || !wf.autoAdvance || wf.currentStep === 'completed') {
      stopAutoAdvanceTimer();
      return;
    }

    const step = wf.steps[wf.currentStep];
    if (!step) return;

    // Don't keep hammering a step the gate has repeatedly rejected — it's surfaced via
    // step.autoAdvanceError and needs manual attention (fix + re-enable, override, or skip).
    if (_aaReject.step === wf.currentStep && _aaReject.count >= AUTO_ADVANCE_MAX_REJECTS) return;

    const agents = step.agents || [];
    const allDone = agents.length > 0 && agents.every(a => a.status === 'done' || a.status === 'error');
    const isPending = step.status === 'pending' && agents.length === 0;

    // Steps that always require manual intervention — owner_consultations is
    // the manual gate where the owner reviews PM output and provides notes;
    // demo_review and device_testing need a human in front of the device
    // UNLESS the owner opted into Skip Demo Review (auto-advance then skips
    // demo_review with action=skip).
    const alwaysManual = ['device_testing', 'owner_consultations', 'owner_interview', OWNER_CHECKS_STEP];
    if (!wf.autoAdvanceSkipDemoReview) alwaysManual.push('demo_review');
    if (alwaysManual.includes(wf.currentStep)) return;
    // The scaffold plan launches on its own, but only the owner approves it:
    // approving is what lets devops_init provision.
    if (wf.currentStep === 'scaffold_plan' && !isPending) return;

    // Review steps used below for verdict-based routing (send_to_devs on blocking).
    // coverage_matrix is intentionally NOT here — it is advisory (its findings are
    // surfaced but never auto-route to a fix loop; the spec-derived matrix is now
    // enforced up front at qa_tests). So it always auto-approves when its agent is done.
    const reviewSteps = ['code_review', 'qa_validation', 'ac_verification', 'security_audit', 'final_review'];

    // Don't auto-advance blocked steps
    if (step.status === 'blocked') return;

    // A step where EVERY agent errored without producing feedback has nothing
    // to advance on. Approving it forward walks a dead workflow to 'completed'
    // with zero output (finance-studio kickoff 2026-07-15: all agents stalled
    // at Claude's folder-trust dialog and auto-advance marched all seven steps
    // to a green "completed"). Halt loudly instead — the hub's paused banner
    // surfaces autoAdvanceError; the owner fixes the cause and relaunches.
    // Manual actions (approve/override/skip) stay available.
    const allErrored = agents.length > 0 && agents.every(a => a.status === 'error');
    if (allErrored && agents.every(a => !a.feedback)) {
      if (!step.autoAdvanceError) {
        step.autoAdvanceError = `all ${agents.length} agent(s) errored with no output — halted instead of advancing past a dead step; fix the cause (see agent errors) and relaunch`;
        state.saveWorkflow(wf);
        console.warn(`[auto-advance] halted on step=${wf.currentStep} — all agents errored with no output`);
      }
      return;
    }
    // The halt above no longer holds (an agent was revived, or reported):
    // drop its note, or it keeps describing a live step as dead.
    if (step.autoAdvanceError && /agent\(s\) errored with no output/.test(step.autoAdvanceError)) {
      delete step.autoAdvanceError;
      state.saveWorkflow(wf);
    }

    let action = null;

    // Skip Demo Review: owner opted out of the human gate — fire skip regardless
    // of agent/pending state (demo_review is a manual gate, rarely has agents).
    if (wf.currentStep === 'demo_review' && wf.autoAdvanceSkipDemoReview) {
      action = 'skip';
    } else if (isPending) {
      const manualSteps = ['merge_to_main', 'capture_learnings'];
      action = manualSteps.includes(wf.currentStep) ? 'approve' : 'launch';
    } else if (allDone) {
      // A QA report whose only problem is a check that could not run, with no
      // certified verdict, has no action to take: no defect for the devs, and
      // approving past an unrun check is the owner's call. Hold, and let
      // needs-attention name it. Picking an action here only bounced off a gate:
      // strict mode read the unrun file as `1 failed` and chose send_to_devs,
      // whose refusal then suggested sending nothing to the devs (fazon FAZ-365,
      // 2026-10-01). A certified clean verdict still approves (waitsForOwner).
      if (wf.currentStep === 'qa_validation') {
        const qaFb = agents.map(a => a.feedback || '').join('\n\n');
        if (gateBlocked.waitsForOwner(qaFb)) return;
      }
      // A review whose open findings all wait on the owner (lib/awaiting-owner.js):
      // nothing for a developer, and not approved. Hold rather than approve on
      // `Blocking: 0`, or loop fix rounds that change nothing.
      // The PRD review holds the same way: its open questions to the owner are
      // not the PM's to answer (PRD_REVIEW_OWNER_RULE). Per report, not joined:
      // five approving reviewers must not cancel the sixth's question.
      // So do the steps that prepare the build (blockedOnOwnerRule): approving
      // the companion specs past an open approval is what let a run reach QA
      // with an unapproved design (phoclub PHO-134, 2026-12-03).
      if (reviewSteps.includes(wf.currentStep) || ['reviewing', ...PREPARATION_OWNER_STEPS].includes(wf.currentStep)) {
        const ownerItems = awaitingOwner.roundHoldsForOwner(agents.map(a => a.feedback || ''), gateBlocked.blockingCount);
        if (ownerItems) {
          if (!step.autoAdvanceError) {
            const next = PREPARATION_OWNER_STEPS.includes(wf.currentStep)
              ? 'record your answer where the question says, then ' + (wf.currentStep === 'qa_tests' ? 'relaunch the step.' : 'approve the step.')
              : 'send it back to the devs with notes, relaunch the step, or approve.';
            step.autoAdvanceError = `${wf.currentStep} is waiting on you, not on a developer: ${ownerItems.join('; ')}. Held: once you have acted, ${next}`;
            state.saveWorkflow(wf);
            console.warn(`[auto-advance] held on ${wf.currentStep}: ${ownerItems.length} finding(s) awaiting the owner`);
          }
          return;
        }
      }
      // Detect verdict from agent feedback (server-side detectVerdict)
      const qaStrict = (config.qa_validation && config.qa_validation.strict) !== false;
      const hasBlocking = wf.currentStep === 'qa_tests' ? false : agents.some(a => {
        if (!a.feedback) return false;
        const fb = a.feedback;
        // PRD-002: qa_validation strict mode treats ANY failing test as blocking,
        // overriding the agent's verdict. Only applies to qa_validation step.
        if (wf.currentStep === 'qa_validation' && qaStrict) {
          // Strict mode forces a fix route on any failing test — UNLESS the agent
          // explicitly certified a clean verdict (Approved: yes + Blocking: 0),
          // meaning it triaged every failure as non-blocking (pre-existing / flaky
          // / out of PRD scope). Honour that structured verdict; otherwise a green
          // PRD run with known pre-existing failures spawns a phantom fix round the
          // fix_planner can't satisfy (example-ios PRD-025, 2026-06-03).
          const cleanApproval = /\*\*Approved:\*\*\s*yes\b/i.test(fb)
            && /\*\*Blocking:\*\*\s*0\b/i.test(fb);
          if (!cleanApproval) {
            const failMatch = fb.match(/(\d+)\s+(?:failed|failures)\b/i)
              || fb.match(/\*\*Failures:\*\*\s*(\d+)/i)
              || fb.match(/\((\d+)\s+failed/i);
            if (failMatch && parseInt(failMatch[1]) > 0) return true;
          }
        }
        const approvedMatch = fb.match(/\*\*Approved:\*\*\s*(yes|no)/i);
        if (approvedMatch) {
          if (approvedMatch[1].toLowerCase() === 'yes') return false;
          const blockingMatch = fb.match(/\*\*Blocking:\*\*\s*(\d+)/i);
          const failuresMatch = fb.match(/\*\*Failures:\*\*\s*(\d+)/i);
          return (blockingMatch && parseInt(blockingMatch[1]) > 0) || (failuresMatch && parseInt(failuresMatch[1]) > 0);
        }
        const fixMatch = fb.match(/\*\*All issues addressed:\*\*\s*(yes|no)/i);
        if (fixMatch) return fixMatch[1].toLowerCase() !== 'yes';
        const verdictMatch = fb.match(/\*\*Verdict:\*\*\s*(.*)/i);
        if (verdictMatch) {
          const v = verdictMatch[1].toLowerCase();
          if (/approve/i.test(v)) return false;
          if (/changes requested|blocking/i.test(v)) return true;
        }
        return false;
      });

      const isReviewStep = reviewSteps.includes(wf.currentStep);
      const isReviewFlowStep = ['reviewing', 'team_review'].includes(wf.currentStep);

      // Strict auto-advance (review workflows, opt-in checkbox): ANY reported
      // finding — medium/low included, or a non-approval — sends the round back
      // to PM instead of approving. Default behavior only bounces on blocking.
      // Capped by max_review_rounds so persistent low-severity nitpicks can't
      // loop forever: at the cap it falls back to the default (approve unless
      // blocking). Scoped to the 'reviewing' step — that's where send_to_pm lives.
      let strictEscalate = false;
      if (wf.autoAdvanceStrict && wf.currentStep === 'reviewing' && !hasBlocking) {
        const maxRounds = config.max_review_rounds || DEFAULT_MAX_REVIEW_ROUNDS;
        const anyFindings = agents.some(a => {
          const fb = a.feedback;
          if (!fb) return false;
          if (/\*\*Approved:\*\*\s*no\b/i.test(fb)) return true;
          return [/\*\*Blocking:\*\*\s*(\d+)/i, /\*\*Medium:\*\*\s*(\d+)/i, /\*\*Low:\*\*\s*(\d+)/i]
            .some(re => { const m = fb.match(re); return m && parseInt(m[1]) > 0; });
        });
        strictEscalate = anyFindings && (wf.round || 1) < maxRounds;
        if (anyFindings && !strictEscalate) {
          console.log(`[auto-advance] strict: findings remain but round cap reached (${wf.round}/${maxRounds}) — approving`);
        }
      }

      // An owned QA round may commit fixes to its own acceptance tests, and
      // nothing else (owned-execution.js qaNonTestChanges). Anything else it
      // changed is not reviewed by anyone: hold for the owner.
      if (wf.currentStep === 'qa_validation' && owned.isOwned(wf)) {
        const strayFiles = owned.qaNonTestChanges(projectRoot, wf.qaTestedHead, {
          // The owner's PRD drafts land on the run's branch too; those exact
          // commits are not QA's. The run's own spec is never excused.
          draftCommits: require('../drafting').loadDraftCommits(),
          protectedFiles: [wf.prdPath, wf.itemId && `backlog/${wf.itemId}.md`].filter(Boolean),
        });
        if (strayFiles && strayFiles.length) {
          if (!step.autoAdvanceError) {
            const shown = strayFiles.slice(0, 5).join(', ') + (strayFiles.length > 5 ? `, and ${strayFiles.length - 5} more` : '');
            step.autoAdvanceError = `QA round ${wf.round} changed files that are not tests (${shown}). In an owned run QA may fix only its own tests in validation. Held for you: review those commits, then approve, or send back to the devs with notes.`;
            state.saveWorkflow(wf);
            console.warn(`[auto-advance] held on qa_validation round ${wf.round}: QA changed ${strayFiles.length} non-test file(s)`);
          }
          return;
        }
      }

      // A QA round that followed a fix round which changed nothing, and still
      // blocks: the builder has already decided the finding can't be fixed in
      // code, so another fix round rebuilds the same state. Hold for the owner
      // (approve, force approve, or send back with notes) instead of looping
      // (fazon, 2026-10-10: five rounds on an approval-gated finding).
      if (hasBlocking && wf.currentStep === 'qa_validation' && wf.qaUnchangedRound === wf.round) {
        if (!step.autoAdvanceError) {
          step.autoAdvanceError = `QA round ${wf.round} still blocks, and the fix round before it changed no code — another fix round would rebuild the same state. Held for you: approve, force approve, or send back to the devs with notes on what to change.`;
          state.saveWorkflow(wf);
          console.warn(`[auto-advance] held on qa_validation round ${wf.round}: blocking findings after a fix round with no change`);
        }
        return;
      }

      if (hasBlocking && isReviewStep) {
        action = 'send_to_devs';
      } else if ((hasBlocking || strictEscalate) && isReviewFlowStep) {
        action = 'send_to_pm';
      } else {
        action = 'approve';
      }
    }

    if (!action) return;

    console.log(`[auto-advance] step=${wf.currentStep} action=${action}`);

    const http = require('http');
    const body = JSON.stringify({ action });
    const advReq = http.request({
      hostname: 'localhost',
      port: config.port,
      path: '/api/workflow/advance',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
    }, (advRes) => {
      let data = '';
      advRes.on('data', c => data += c);
      advRes.on('end', () => {
        let result = {};
        try { result = JSON.parse(data) || {}; } catch (_) {}

        // Gate rejected the action (4xx). Don't swallow it silently — count consecutive
        // rejections for this step, and once over the ceiling stash the reason on the step
        // and stop retrying so it stops looping invisibly.
        if (advRes.statusCode >= 400) {
          noteAdvanceRefusal(wf.currentStep, action, result.error || `HTTP ${advRes.statusCode}`);
          return;
        }

        // A 200 that did nothing. The task-execution launch guard answers this
        // when a task is already in flight — correct for a concurrent tick, but
        // it made a no-op indistinguishable from a real launch. A step-level
        // relaunch that hit the guard therefore looked like it worked, while the
        // tick re-fired every 8s forever with nothing to show for it
        // (deskrhythm DR-092, 2026-07-29). Treat it like any other refusal.
        if (result.declined) {
          noteAdvanceRefusal(wf.currentStep, action, result.declined);
          return;
        }

        // Success — clear any rejection state for this step and continue the chain.
        if (_aaReject.step === wf.currentStep) _aaReject = { step: null, count: 0, error: null };
        if (result.needsAdvance) {
          // Fire the follow-up launch IMMEDIATELY, not on a timer. A backgrounded
          // project-server naps the instant this response socket closes, and a
          // setTimeout(1500) would then fire late/never (leaving e.g. qa_tests
          // approved but task_execution unlaunched until foregrounded). Issuing
          // the outbound request now keeps active I/O and completes the chain in
          // the same wake window. The advance already persisted state, so there's
          // nothing to wait for.
          const launchBody = JSON.stringify({ action: 'launch' });
          const launchReq = http.request({
            hostname: 'localhost', port: config.port,
            path: '/api/workflow/advance', method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(launchBody) },
          }, () => {});
          launchReq.on('error', () => {});
          launchReq.write(launchBody);
          launchReq.end();
        }
      });
    });
    advReq.on('error', e => console.error('[auto-advance] HTTP error:', e.message));
    advReq.write(body);
    advReq.end();
  }

  // Toggle auto-advance on/off — persisted in workflow state
  router.post('/workflow/auto-advance', (req, res) => {
    const wf = state.loadWorkflow();
    if (!wf) return res.status(404).json({ error: 'no active workflow' });
    // Only touch what the request carries: a strict-only toggle must not flip
    // the enabled state (enabled used to default to true when omitted).
    if (req.body.enabled !== undefined) wf.autoAdvance = req.body.enabled !== false;
    // Strict mode (review workflows): ANY reported finding — medium/low included —
    // sends the round back to PM instead of approving; capped by max_review_rounds.
    if (req.body.strict !== undefined) wf.autoAdvanceStrict = !!req.body.strict;
    // Skip Demo Review (execution): when auto-advance and this flag are both on,
    // the tick advances past demo_review with action=skip (no human smoke demo).
    if (req.body.skipDemoReview !== undefined) wf.autoAdvanceSkipDemoReview = !!req.body.skipDemoReview;
    // Auto-advance off → clear the skip flag (checkbox is disabled/unchecked in UI).
    if (req.body.enabled === false) wf.autoAdvanceSkipDemoReview = false;
    const enabled = !!wf.autoAdvance;
    if (enabled) {
      // Re-enabling is the owner's "try again" — clear any prior rejection pause + stashed
      // error so a step that previously stalled gets a fresh attempt.
      _aaReject = { step: null, count: 0, error: null };
      const cur = wf.steps && wf.steps[wf.currentStep];
      if (cur && cur.autoAdvanceError) delete cur.autoAdvanceError;
    }
    state.saveWorkflow(wf);
    if (enabled) startAutoAdvanceTimer();
    else stopAutoAdvanceTimer();
    console.log(`[auto-advance] ${enabled ? 'enabled' : 'disabled'}${wf.autoAdvanceStrict ? ' (strict)' : ''}${wf.autoAdvanceSkipDemoReview ? ' (skip-demo)' : ''}`);
    return res.json({
      autoAdvance: enabled,
      autoAdvanceStrict: !!wf.autoAdvanceStrict,
      autoAdvanceSkipDemoReview: !!wf.autoAdvanceSkipDemoReview,
    });
  });

  // Resume auto-advance timer on server start if workflow has it enabled
  {
    const wf = state.loadWorkflow();
    if (wf?.autoAdvance && wf.currentStep !== 'completed') {
      console.log('[auto-advance] Resuming auto-advance timer from saved state');
      startAutoAdvanceTimer();
    }
  }

  // Staged findings proposal for the hub's file-findings review-button flow.
  // { status: 'none'|'running'|'ready'|'filed', proposal?, filed? }
  router.get('/workflow/finding-proposal', (req, res) => {
    const wf = state.loadWorkflow();
    const fp = wf && wf.findingsProposal;
    const proposal = readFindingsProposal();
    if (proposal) return res.json({ status: 'ready', proposal });
    if (fp && fp.status === 'filed') return res.json({ status: 'filed', filed: fp.filed || [] });
    if (fp && fp.status === 'running') return res.json({ status: 'running', sourceStep: fp.sourceStep, agentWindow: fp.agentWindow });
    return res.json({ status: 'none' });
  });

  router.post('/workflow/advance', (req, res) => {
    const { action, notes } = req.body;
    const wf = state.loadWorkflow();
    if (!wf) return res.status(404).json({ error: 'no active workflow' });

    // Follow a PRD renamed mid-run (see prd-path.js) before any step reads it.
    const moved = reconcilePrdPath(wf, { projectRoot, docsPath: config.docsPath });
    if (moved.changed) {
      console.log(`[workflow] PRD moved: ${moved.from} → ${moved.to} (per the backlog item's prd: field)`);
      state.saveWorkflow(wf);
    }

    // --- Relaunch one agent of the current step (lib/agent-relaunch.js) ---
    // The rest of the step is untouched: its finished agents keep their
    // reports, and the step advances as usual once this one reports.
    if (action === 'relaunch_agent') {
      const found = agentRelaunch.findRelaunchable(wf, { role: req.body.role, window: req.body.window });
      if (found.error) return res.status(400).json({ error: found.error });
      const step = wf.steps[wf.currentStep];
      const old = found.agent;
      console.log(`[workflow] Relaunching ${old.role} alone in step=${wf.currentStep} (was ${old.status}${old.error ? `: ${String(old.error).slice(0, 120)}` : ''})`);
      if (old.window) {
        try { tmuxOps.killWindowAndChildren(`${wf.sessionName}:${old.window}`); } catch (_) {}
      }
      // Before the relaunch: the new agent gets the same window, so the same
      // marker, and the sweep would take the old browser for the new agent's.
      closeAgentBrowsersOf(wf, old, 'relaunched');
      if (_aaReject.step === wf.currentStep) _aaReject = { step: null, count: 0, error: null };
      if (step.autoAdvanceError) delete step.autoAdvanceError;
      const [launched] = launchWorkflowAgents(wf, [agentRelaunch.relaunchSpec(old, wf.round || 1)], { useWorktrees: false });
      step.agents[found.index] = launched;
      if (launched.status === 'running') step.status = 'running';
      state.saveWorkflow(wf);
      if (launched.status !== 'running') return res.status(500).json({ workflow: wf, error: launched.error || 'relaunch failed' });
      return res.json({ workflow: wf });
    }

    // --- Relaunch: reset current step and re-enter it ---
    if (action === 'relaunch') {
      const step = wf.steps[wf.currentStep];
      if (!step) return res.status(400).json({ error: 'no step to relaunch' });
      console.log(`[workflow] Relaunching step=${wf.currentStep}`);
      // Notes with a QA relaunch are for the relaunched QA round (qa-owner-notes.js).
      if (wf.currentStep === 'qa_validation') qaOwnerNotes.stash(wf, req.body.qaNotes || notes, { source: 'relaunch' });
      // A relaunch is the owner's "fixed it, try again", the same as re-enabling
      // auto-advance. Without this the refusal pause from the PREVIOUS attempt
      // survives it: the relaunched step finishes, the tick silently skips it
      // ("paused after 3 refusals" is logged only once, back when it happened),
      // and the run sits with a done agent and no error (fazon, 2026-09-24).
      if (_aaReject.step === wf.currentStep) _aaReject = { step: null, count: 0, error: null };
      if (step.autoAdvanceError) delete step.autoAdvanceError;
      // Stop a server-run test suite first.
      //
      // It is OUR child, not an agent, so the tmux window sweep below never
      // touches it. Left alone it keeps running while the relaunched step tries
      // to start its own — and the new run's in-flight guard then declines and
      // falls back to letting the agent run the tests, so a relaunch would
      // quietly downgrade the step AND orphan a 10-minute xcodebuild holding the
      // simulator against every other project.
      if (step.suiteRun && step.suiteRun.status === 'running') {
        console.warn(`[qa-suite] relaunch of ${wf.currentStep} — stopping the running suite (pid ${step.suiteRun.pid})`);
        qaSuite.killGroup(step.suiteRun.pid, 'SIGTERM');
        step.suiteRun.status = 'cancelled';
        step.suiteRun.finishedAt = new Date().toISOString();
      }
      // Kill any running agent windows for this step (including duplicates from failed relaunches)
      if (step.agents) {
        for (const a of step.agents) closeAgentBrowsersOf(wf, a, 'step relaunched');
        const { execFileSync } = require('child_process');
        const windowNames = new Set(step.agents.filter(a => a.window).map(a => a.window));
        // List all windows and kill any matching the agent window names
        try {
          const windowList = execFileSync('tmux', ['list-windows', '-t', wf.sessionName, '-F', '#{window_index} #{window_name}'], { encoding: 'utf8' }).trim();
          const toKill = [];
          for (const line of windowList.split('\n')) {
            const [idx, name] = line.split(' ', 2);
            // Match exact name or name with tmux suffix (design, design-, design~)
            const baseName = name.replace(/[-~*]$/, '');
            if (windowNames.has(name) || windowNames.has(baseName)) {
              toKill.push(idx);
            }
          }
          // Kill in reverse order to avoid index shifting
          for (const idx of toKill.reverse()) {
            killWindowSafely(`${wf.sessionName}:${idx}`); // never destroys a still-grouped session (tmux 3.6a crash)
          }
        } catch {}
      }
      // Reset step to pending so the step-specific handler re-launches it.
      // completedTasks survives — it records which tasks already finished, not
      // per-launch scratch state, and dropping it silently lost that history.
      const priorCompleted = step.completedTasks;
      wf.steps[wf.currentStep] = { status: 'pending', agents: [] };
      if (priorCompleted) wf.steps[wf.currentStep].completedTasks = priorCompleted;

      // task_execution keeps the agent state that matters on wf.taskExecution;
      // wf.steps.task_execution is only a mirror. Resetting the mirror alone
      // left every in-flight task still marked 'running', so the launch guard
      // below declined and the relaunch did nothing — leaving the run
      // step:pending + task:running, inert, with no surviving process
      // (deskrhythm DR-092, 2026-07-29). Return in-flight tasks to pending so
      // the relaunch can actually take; finished tasks stay done.
      if (wf.currentStep === 'task_execution' && wf.taskExecution) {
        for (const ts of Object.values(wf.taskExecution.taskStates || {})) {
          if (!['running', 'reviewing', 'fixing'].includes(ts.status)) continue;
          for (const a of ts.agents || []) {
            if (!a.window) continue;
            try { tmuxOps.killWindowAndChildren(`${wf.sessionName}:${a.window}`); } catch (_) {}
            closeAgentBrowsersOf(wf, a, 'step relaunched');
          }
          ts.agents = [];
          ts.status = 'pending';
          ts.startedAt = null;
          ts.completedAt = null;
        }
      }
      state.saveWorkflow(wf);
      // Re-enter the advance handler with 'launch' action
      req.body.action = 'launch';
      // Fall through to the step-specific handlers below
    }

    // Use the potentially-updated action (relaunch sets req.body.action = 'launch' above)
    const effectiveAction = req.body.action;

    try {
      // --- Kickoff workflow transitions ---
      if (wf.type === 'kickoff') {
        return handleKickoffAdvance(wf, effectiveAction, notes, res);
      }

      if (wf.type === 'scaffold') {
        return handleScaffoldAdvance(wf, effectiveAction, res);
      }

      // --- Review workflow transitions ---
      if (wf.type === 'review') {
        return handleReviewAdvance(wf, effectiveAction, notes, res, req.body || {});
      }

      // --- Execution + bugfix workflow transitions ---
      // Bugfix reuses the execution engine (task_execution → qa_validation →
      // code_review → merge_to_main → capture_learnings); the handler branches on
      // wf.type where the bugfix step sequence diverges from execution's.
      // Reconcile is the verify-and-merge half of a reconcile track: execution's
      // own qa_validation … capture_learnings handlers, by its own sequence.
      if (wf.type === 'execution' || wf.type === 'bugfix' || wf.type === 'reconcile') {
        return handleExecutionAdvance(wf, effectiveAction, notes, res, req.body);
      }

      // --- Onboarding workflow transitions (PRD-001) ---
      if (wf.type === 'onboarding') {
        return handleOnboardingAdvance(wf, effectiveAction, notes, res);
      }

      res.status(400).json({ error: `unknown workflow type: ${wf.type}` });
    } catch (e) {
      console.error('[workflow] advance error:', e);
      if (!res.headersSent) res.status(500).json({ error: e.message || 'Internal error in advance handler' });
    }
  });

  // --- Sequential task execution helpers ---
  const MAX_FIX_CYCLES = 3;

  function initTaskExecution(wf) {
    const tasks = wf.taskPlan.tasks;
    wf.taskExecution = {
      currentTaskIndex: 0,
      taskStates: Object.fromEntries(tasks.map((_, i) => [String(i), {
        status: 'pending',
        startedAt: null,
        completedAt: null,
        tokenUsage: null,
        agentSummary: null,
        agents: [],
        fixCycles: 0,
        fixHistory: [],
      }])),
    };
  }

  function buildTaskContext(wf) {
    const prdPath = wf.prdPath;
    let companionContext = '';
    let penFiles = [];
    try {
      const prdContent = fs.readFileSync(path.join(docsPath, prdPath || ''), 'utf8');
      // Match the Companion Specs section by heading NAME first — PRD formats
      // drifted per project (example-web "## 6. Companion specs", example-ios
      // "## Companion Specs", legacy "## §10 …"); the number-anchored regex
      // silently matched nothing on newer formats, dropping companion-spec
      // pointers AND the .pen design context from builder prompts.
      let m = prdContent.match(/^##\s+[^\n]*\bcompanion\s+specs?\b[^\n]*\n([\s\S]*?)(?=\n## |(?![\s\S]))/im);
      if (!m) m = prdContent.match(/## §?10[.\s].*?\n([\s\S]*?)(?=\n## §?\d|$)/);
      if (m) {
        const doneSpecs = [];
        for (const line of m[1].split('\n')) {
          if (/\|\s*Done\s*\|/i.test(line)) {
            const cells = line.split('|').map(c => c.trim()).filter(c => c);
            if (cells.length >= 3) {
              doneSpecs.push(`- ${cells[0]}: \`${cells[cells.length - 1]}\``);
              if (/\.pen\b|pencil|visual design/i.test(line)) penFiles.push(cells[cells.length - 1]);
            }
          }
        }
        if (doneSpecs.length > 0) companionContext = `\n\n## Companion Specs (read these):\n${doneSpecs.join('\n')}`;
      }
    } catch {}
    return { companionContext, penFiles };
  }

  function launchTaskImpl(wf, taskIdx) {
    const task = wf.taskPlan.tasks[taskIdx];
    const n = wf.taskPlan.tasks.length;
    const prdPath = wf.prdPath;
    const { companionContext, penFiles } = buildTaskContext(wf);
    // Accept both `roles` (plural array) and `role` (singular string) from the planner.
    // The planner prompt's JSON schema isn't strictly documented; observed plans use
    // either shape. Falling back silently to "no roles" caused all PRD-009 tasks to
    // skip with status=done + 0 agents (2026-05-22) — never run, never built.
    const taskRoles = Array.isArray(task.roles) && task.roles.length > 0
      ? task.roles
      : (task.role ? [task.role] : []);
    const taskState = wf.taskExecution.taskStates[String(taskIdx)];

    // Pick only the first matching role
    const firstRoleName = taskRoles[0];
    const role = firstRoleName
      ? (require('../config').findRole(config, firstRoleName) || (config.roles.execution || []).find(r => r.role.toLowerCase() === firstRoleName.toLowerCase()))
      : null;

    if (!role) {
      taskState.status = 'done'; // skip — no matching roles
      taskState.completedAt = new Date().toISOString();
      return [];
    }

    const isFrontend = role.role.toLowerCase().includes('frontend');
    const usePlaywright = config.features && config.features.playwright_cli;

    // Test-impact pre-analysis for regression-smoke tasks. Catches the
    // PRD-008 t39/t40 class: "run all PRD-005 tests to verify nothing broke"
    // is structurally wasteful when only 3 of 46 files were touched. Compute
    // the affected test files once at task-launch time and hand the list to
    // the agent. Falls back to no-op if git diff fails or no test files match.
    let testImpactContext = '';
    try {
      const taskText = `${task.name || ''} ${task.description || ''}`;
      const isRegressionSmoke = /regression\s+smoke|smoke\s+test|verify.*nothing\s+broke|regression\s+(?:check|verification)/i.test(taskText);
      // iOS test-impact analysis is driven entirely by the project's Xcode scheme
      // (config.simulator.scheme); all paths/target names derive from that scheme.
      // Without a scheme configured, the block no-ops.
      const iosScheme = config.simulator && config.simulator.scheme;
      const iosSourceDir = (config.simulator && config.simulator.source_dir) || (iosScheme && `ios/${iosScheme}`);
      if (isRegressionSmoke && iosScheme) {
        const { execFileSync: ex } = require('child_process');
        let base = '';
        try {
          base = ex('git', ['merge-base', 'origin/main', 'HEAD'], { cwd: projectRoot, encoding: 'utf8' }).trim();
        } catch { /* no origin/main — try main */ }
        if (!base) {
          try { base = ex('git', ['merge-base', 'main', 'HEAD'], { cwd: projectRoot, encoding: 'utf8' }).trim(); } catch {}
        }
        if (base) {
          const changed = ex('git', ['diff', '--name-only', `${base}...HEAD`], { cwd: projectRoot, encoding: 'utf8' })
            .split('\n').filter(l => l.trim() && /\.swift$/.test(l));
          // Map source files to candidate test files by naming convention.
          // <Name>.swift → <Name>Tests.swift OR Tests/.../<Name>*Tests.swift
          const sourceBasenames = changed
            .filter(p => p.startsWith(`${iosSourceDir}/`))
            .map(p => p.split('/').pop().replace(/\.swift$/, ''))
            .filter(Boolean);
          const allTestFiles = ex('find', [`ios/${iosScheme}Tests`, `ios/${iosScheme}UITests`, '-name', '*Tests.swift'], { cwd: projectRoot, encoding: 'utf8' })
            .split('\n').filter(Boolean);
          const relevant = new Set();
          for (const src of sourceBasenames) {
            for (const tf of allTestFiles) {
              if (tf.includes(src + 'Tests') || tf.includes(src + 'UITests') || tf.includes(src + 'SnapshotTests')) {
                relevant.add(tf);
              }
            }
          }
          // Foundation file → widen scope (signal to agent to run target instead of cherry-picking)
          const foundationFiles = [`${iosScheme}Schema.swift`, 'Constants.swift', 'Theme.swift', `${iosScheme}App.swift`, 'AppRoot.swift'];
          const touchedFoundation = changed.some(p => foundationFiles.some(f => p.endsWith(f)) || p.startsWith(`${iosSourceDir}/Data/Models/`));
          if (touchedFoundation) {
            testImpactContext = `\n\n## TEST IMPACT — foundation file touched\n\nThe diff (${base.slice(0,7)}…HEAD) touches a foundation file (schema, Constants, Theme, or Data/Models/). Blast radius is unknowable — run the full test target rather than cherry-picking. Changed files (truncated):\n\n${changed.slice(0, 30).map(f => `- ${f}`).join('\n')}\n`;
          } else if (relevant.size > 0) {
            const list = [...relevant].sort();
            testImpactContext = `\n\n## TEST IMPACT — pre-computed for this regression smoke\n\nThe diff (${base.slice(0,7)}…HEAD) touches ${sourceBasenames.length} source file(s). Tests covering those files (by naming convention):\n\n${list.map(f => `- ${f}`).join('\n')}\n\nRun ONLY these via \`-only-testing\`. Do NOT run unrelated tests. If you suspect the convention-based mapping missed a relevant test, name the specific test (not the whole target) and justify in your feedback.\n`;
          } else {
            testImpactContext = `\n\n## TEST IMPACT — no test files match changed sources\n\nThe diff (${base.slice(0,7)}…HEAD) touches ${sourceBasenames.length} source file(s) but none have matching \`*Tests.swift\` files by naming convention. Either: (a) the changed code is genuinely untested (raise this as a finding), or (b) tests use a non-standard naming scheme — locate them manually before running. Do NOT default to running the full target.\n`;
          }
        }
      }
    } catch (e) {
      // Test-impact analysis is best-effort; don't fail the task launch.
      console.log(`[workflow] test-impact analysis skipped: ${e.message}`);
    }

    const pencilMcpCheck = `\n\n### PENCIL MCP — CHECK BEFORE READING .pen FILES\nBefore reading any .pen design file, call \`get_editor_state\` to verify the Pencil MCP is available.\nIf the call fails (tool not found, connection refused, timeout), **STOP IMMEDIATELY**.\nDo NOT skip design verification. Do NOT proceed without reading the design.\nReport in your feedback: "BLOCKED: Pencil MCP unavailable — please start the Pencil app and re-run this step."`;
    // Any role that builds UI checks its own screens when the project can
    // render them without a browser (desktop apps; see screenshot-tool.js).
    const shotCmd = resolveScreenshotCommand(config);
    const screenshotContext = shotCmd && /frontend|fullstack/i.test(role.role) ? builderScreenshotInstructions(shotCmd) : '';
    const designContext = isFrontend && penFiles.length > 0
      ? `\n\n## VISUAL DESIGN — MANDATORY\nFollow the Pencil design: ${penFiles.join(', ')}\nRead the .pen file before coding. Match it pixel-for-pixel.${pencilMcpCheck}${usePlaywright ? `\n\n### Self-verification with playwright-cli (REQUIRED before reporting done)\n1. Export the design: Pencil MCP \`export_nodes\` → PNG at 2x scale → \`/tmp/design.png\`\n2. Screenshot your implementation:\n\`\`\`bash\nplaywright-cli open http://localhost:${config.port || 3000}/<path>\nplaywright-cli resize 1440 900\nplaywright-cli screenshot --filename /tmp/impl.png --full-page\nplaywright-cli close\n\`\`\`\n3. Run the heatmap diff (see docs/wow/web-design-workflow.md)\n4. Fix if < 85% match, report match % in feedback` : ' Run heatmap verification before reporting done.'}`
      : '';

    // builder_strategy: 'goal' arms Claude Code's native /goal harness on the
    // monolithic builder session — the CLI re-checks the objective after every
    // response and keeps the session working until it is met, so a premature
    // "done" declaration doesn't end the run. There is no CLI flag for /goal;
    // launchWorkflowAgents schedules a tmux paste of the goal line shortly
    // after session start. Scoped to monolithic Claude sessions: fine-grained
    // tasks are small enough that the harness adds nothing, and Codex has no
    // /goal equivalent.
    // A maintained repo map (component locations, guardrails, test infra) cuts
    // the builder's initial exploration cost — point at it when it exists, and
    // make keeping it current part of the change.
    // Builders appending a paragraph per PRD is what grew one project's map to
    // 280 KB. The note says revise, not add, and states the size against the
    // limit so the trade-off is visible at the moment of the edit.
    const archNote = fs.existsSync(path.join(projectRoot, 'ARCHITECTURE.md'))
      ? `\nBefore exploring the codebase, read ARCHITECTURE.md at the repo root — the maintained component map, guardrails, and test-infrastructure notes. Don't re-derive what it already tells you. If your changes alter the component map (new module, moved responsibility, new seam), revise ARCHITECTURE.md in the same commit: edit the entry your change affects rather than adding a paragraph, delete entries for code you removed, and write no PRD narrative (that belongs in the PRD). ${docBudget.architectureBudgetLine(projectRoot)}\n`
      : '';

    // The /goal harness is a Claude Code native feature — arm it only when the
    // builder actually runs on claude (codex and opencode have no equivalent).
    const useGoalHarness = (config.builder_strategy || 'role') === 'goal'
      && wf.taskPlan && wf.taskPlan.monolithic
      && resolveStepLaunchSettings('task_execution', wf, config.cli, config.step_groups).cli === 'claude';
    const testRequirement = builderTestRequirement(config, wf.defaultBranch || 'main', suiteScope.deviceSuites(config, projectRoot));
    const goalCondition = useGoalHarness
      ? `Every acceptance criterion of the PRD at ${prdPath} is implemented; ${testRequirement.goalClause}; all work is committed on the current branch; and the feedback POST from the prompt file has been sent successfully, including a per-AC evidence table.`
      : null;
    const goalContext = useGoalHarness
      ? `\n\n## GOAL HARNESS — /goal IS ARMED ON THIS SESSION\nShortly after this session starts, the dashboard sets a native /goal objective on it:\n\n> ${goalCondition}\n\nClaude Code re-checks that objective after every response and keeps the session working until it is met — declaring "done" early will not end the session. Two consequences for how you work:\n${testRequirement.guidance}\n- Your feedback POST must include a per-AC evidence table: \`| AC | Implemented | Tested | Evidence |\`, one row per acceptance criterion, with the test name or commit as evidence.`
      : '';
    const leanContext = owned.isOwned(wf)
      ? owned.ownedBuilderSection({
        prdPath, testClause: testRequirement.goalClause,
        testGuidance: useGoalHarness ? '' : testRequirement.guidance,
        testPlan: owned.testPlanFrom(wf),
      })
      : lean.isLean(wf)
      ? lean.leanBuilderSection({
        prdPath, testClause: testRequirement.goalClause,
        // The goal-harness section already carries the guidance when it is armed.
        testGuidance: useGoalHarness ? '' : testRequirement.guidance,
      })
      : '';

    const devAgents = [{
      goalCondition,
      role: role.role,
      window: `t${taskIdx + 1}-${role.role.toLowerCase().replace(/\s+/g, '-').slice(0, 8)}`,
      status: 'pending',
      reportFeedback: true,
      taskIndex: taskIdx,
      instruction: `${taskState.uncommittedLeftovers ? uncommittedWork.commitNote(taskState.uncommittedLeftovers, wf.branch) : ''}## REQUIRED FEEDBACK POST FORMAT — READ THIS FIRST

The feedback POST at the end of this task is HOW THE WORKFLOW KNOWS YOU ARE DONE. If it fails silently the workflow stalls until a human intervenes.

**Copy the curl VERBATIM from the bottom of this prompt. Do NOT reconstruct it from memory** (especially after a context-compaction event — agents recreate the curl wrong and lose two fields):
- \`role\` MUST be \`"${role.role}"\` exactly — case-sensitive, with spaces. NOT \`"${role.role.toLowerCase().replace(/\s+/g, '_')}"\`, NOT \`"${role.role.toLowerCase().replace(/\s+/g, '')}"\`, NOT any other variation.
- \`taskIndex\` MUST be the integer \`${taskIdx}\` (zero-indexed: this is Task ${taskIdx + 1}, index ${taskIdx}). Required field. Not a string.

If you have been compacted and lost this prompt, the original is in your current working directory as \`prompt-*.txt\` — \`ls prompt-*.txt\` then read it to recover the exact curl line.

---

You are a ${role.role}. Read your role definition at .claude/commands/${role.command} first.
${archNote}
Implement TASK ${taskIdx + 1} of ${n} for this PRD.
${wf.branch ? `\n**Branch discipline:** the workflow has already checked out this run's branch (\`${wf.branch}\`) in your working directory. Commit your work directly on the CURRENT branch — do NOT create, switch, or rename branches, and do NOT open a PR. The workflow merges \`${wf.branch}\` into \`${wf.defaultBranch || 'main'}\` and deletes it when the run ends.\n` : ''}
PRD path: ${prdPath}

## YOUR TASK (${taskIdx + 1}/${n})

**${task.name}**

${task.description}

ACs covered: ${(task.acs_covered || []).join(', ') || 'see task description'}

## CONTEXT
${taskIdx > 0 ? `Tasks 1–${taskIdx} are already implemented and committed. Your task builds on that work.` : 'This is the first task.'}

## SCOPE — CRITICAL
${owned.isOwned(wf)
  ? 'Build this feature and own the code it touches: refactor within reach of the feature as the ownership section below describes. Anything beyond that is a follow-up, not part of this task.'
  : 'Only implement what this task describes. Do NOT implement other tasks.\nDo NOT refactor code outside this task scope.'}

${suiteGuardrail.BUILD_RULE}${companionContext}${designContext}${screenshotContext}${testImpactContext}${goalContext}${leanContext}

Use the /${role.skill} skill. Commit your changes when done. ${COMMIT_ON_CURRENT_BRANCH}`,
    }];

    taskState.status = 'running';
    taskState.startedAt = new Date().toISOString();
    taskState.agents = launchWorkflowAgents(wf, devAgents, { useWorktrees: false, stepKey: 'task_execution' });
    return taskState.agents;
  }

  /**
   * Before task execution hands over: source changes still uncommitted mean
   * the branch QA and the review will judge is missing the work (see
   * lib/uncommitted-work.js). The last task's builder is sent back once, told
   * which files to commit. If they are still uncommitted after that, the task
   * stops as an error naming them; its Relaunch button (or a commit by hand,
   * then Relaunch) resumes the run. Returns true when it held the step.
   */
  function holdForUncommittedWork(wf) {
    const { execFileSync } = require('child_process');
    let raw = '';
    // Untrimmed: trimming drops the first line's leading status space.
    try { raw = execFileSync('git', ['status', '--porcelain'], { cwd: projectRoot, encoding: 'utf8' }); } catch (_) { return false; }
    const leftovers = uncommittedWork.sourceLeftovers(raw);
    if (leftovers.length === 0) return false;

    const states = wf.taskExecution.taskStates;
    const done = Object.keys(states).map(Number).filter((i) => states[String(i)].status === 'done');
    if (done.length === 0) return false;
    const lastIdx = Math.max(...done);
    const ts = states[String(lastIdx)];

    if (!ts.uncommittedLeftovers) {
      console.warn(`[workflow] Task ${lastIdx + 1} finished with ${leftovers.length} uncommitted source file(s); sending the builder back to commit them.`);
      ts.uncommittedLeftovers = leftovers;
      ts.agents = [];
      ts.status = 'pending';
      ts.startedAt = null;
      ts.completedAt = null;
      wf.steps.task_execution.status = 'running';
      launchTaskImpl(wf, lastIdx);
      updateStepAgents(wf);
      state.saveWorkflow(wf);
      return true;
    }

    const error = `Task ${lastIdx + 1} finished twice with source changes still uncommitted, so QA and the review would not see them: `
      + `${leftovers.slice(0, 8).join(', ')}${leftovers.length > 8 ? ` (+${leftovers.length - 8} more)` : ''}. `
      + 'Commit them (or remove what does not belong), then Relaunch the task.';
    console.error(`[workflow] ${error}`);
    ts.uncommittedLeftovers = leftovers;
    ts.status = 'error';
    for (const a of ts.agents || []) { a.status = 'error'; a.error = error; }
    updateStepAgents(wf);
    state.saveWorkflow(wf);
    return true;
  }

  function launchNextTask(wf) {
    const tasks = wf.taskPlan.tasks;
    const tex = wf.taskExecution;
    // Find first pending task
    const idx = tasks.findIndex((_, i) => tex.taskStates[String(i)]?.status === 'pending');
    if (idx === -1 && holdForUncommittedWork(wf)) return;
    if (idx === -1) {
      wf.steps.task_execution.status = 'completed';
      const fakeRes = { json: () => {}, status: () => ({ json: () => {} }) };
      // Bugfix has no merge_for_review step and runs the single fix task directly
      // on wf.branch (no worktree dev branches to integrate). Advance to the next
      // step in ITS sequence (qa_validation) and launch it, rather than the
      // execution-only merge_for_review path below.
      if (wf.type === 'bugfix') {
        const next = nextStepInSequence(wf, config, 'task_execution') || 'qa_validation';
        console.log(`[workflow] Bugfix task complete. Advancing to ${next}.`);
        wf.currentStep = next;
        if (!wf.steps[next]) wf.steps[next] = { status: 'pending', agents: [] };
        state.saveWorkflow(wf);
        try { handleExecutionAdvance(wf, 'launch', null, fakeRes, {}); } catch (e) {
          console.error(`[workflow] bugfix advance to ${next} failed:`, e.message);
        }
        return;
      }
      // All tasks done — merge any worktree branches, then advance to code_review
      console.log('[workflow] All tasks complete. Merging branches for final review.');
      wf.currentStep = 'merge_for_review';
      state.saveWorkflow(wf);
      mergeDevBranches(wf, fakeRes).catch((e) => {
        console.error('[workflow] merge after task execution failed:', e.message);
      });
      return;
    }
    launchTaskImpl(wf, idx);
    state.saveWorkflow(wf);
  }

  function launchTaskReview(wf, taskIdx) {
    const task = wf.taskPlan.tasks[taskIdx];
    const n = wf.taskPlan.tasks.length;
    const prdId = wf.input.replace(/\s+/g, '-');
    const taskState = wf.taskExecution.taskStates[String(taskIdx)];

    // Run reviewer in the task's impl worktree (first branch)
    const implBranch = (taskState.branches || [])[0];
    const reviewCwd = implBranch ? path.join(worktreesPath, implBranch) : projectRoot;

    const crAgent = [{
      role: 'Code Reviewer',
      window: `cr-t${taskIdx + 1}`,
      status: 'pending',
      reportFeedback: true,
      taskIndex: taskIdx,
      instruction: `Quick code review of TASK ${taskIdx + 1} of ${n}: "${task.name}".

PRD path: ${wf.prdPath}

Use the /code_reviewer skill. Review only the changes introduced by this task (git diff main...HEAD). Focused review — not a full audit.`,
    }];

    taskState.status = 'reviewing';
    taskState.agents = launchWorkflowAgents(wf, crAgent, { useWorktrees: false, cwd: reviewCwd, stepKey: 'code_review' });
    return taskState.agents;
  }

  function launchTaskFix(wf, taskIdx, reviewFeedback) {
    const task = wf.taskPlan.tasks[taskIdx];
    const n = wf.taskPlan.tasks.length;
    const prdId = wf.input.replace(/\s+/g, '-');
    const prdPath = wf.prdPath;
    const taskState = wf.taskExecution.taskStates[String(taskIdx)];
    const cycle = taskState.fixCycles;

    // Build prior fix history so agent doesn't repeat failed approaches
    let priorFixContext = '';
    if (cycle > 1 && taskState.fixHistory && taskState.fixHistory.length > 0) {
      priorFixContext = '\n\n## Prior Fix Attempts (did NOT resolve all issues — try a different approach)\n\n' +
        taskState.fixHistory.map((h, i) =>
          `### Attempt ${i + 1}\nReview feedback: ${h.reviewFeedback?.slice(0, 500) || 'n/a'}\nFix agent summary: ${h.fixSummary?.slice(0, 300) || 'n/a'}`
        ).join('\n\n');
    }

    const fixAgents = (task.roles || []).map(roleName => {
      const role = require('../config').findRole(config, roleName) || (config.roles.execution || []).find(r => r.role.toLowerCase() === roleName.toLowerCase());
      if (!role) return null;
      const branch = `${role.branch_prefix}-${prdId}-t${taskIdx + 1}`;
      return {
        role: role.role,
        branch,
        window: `t${taskIdx + 1}-fix${cycle}-${role.role.toLowerCase().replace(/\s+/g, '-').slice(0, 5)}`,
        status: 'pending',
        reportFeedback: true,
        taskIndex: taskIdx,
        instruction: `You are a ${role.role}. Read your role definition at .claude/commands/${role.command} first.

Fix the code review issues for TASK ${taskIdx + 1} of ${n}: "${task.name}".

PRD path: ${prdPath}

## Code Review Feedback (fix cycle ${cycle}/${MAX_FIX_CYCLES}):
${reviewFeedback}
${priorFixContext}
Fix only the issues raised. Commit your changes.`,
      };
    }).filter(Boolean);

    taskState.status = 'fixing';
    taskState.agents = launchWorkflowAgents(wf, fixAgents, { useWorktrees: true, stepKey: 'task_execution' });
    return taskState.agents;
  }

  /**
   * Close a finished agent's tmux window.
   *
   * A CLI agent does not exit when it finishes — it sits at its prompt holding
   * 100-200 MB indefinitely. Across a multi-round run that becomes the dominant
   * memory cost: a 4-round review left 21 windows from rounds 1-3 resident
   * (~4 GB) long after the workflow had stopped referencing them, because each
   * round overwrites `steps[*].agents` and nothing pointed at the old ones any
   * more. On a 16 GB machine that is what pushes the box into swap, and a
   * thrashing agent stops responding to input — which is how two agents ended
   * up unreachable and unnudgeable on 2026-07-30/31.
   *
   * Once feedback is recorded the process has nothing left to contribute, so
   * this is the moment to close it — and it is *before* the next round
   * overwrites the record, which a periodic sweeper could no longer find.
   *
   * The log is not lost: pipePaneToLog has been streaming the pane to
   * `logsPath/<window>-<wf.id>.log` all along, and GET /workflow/log falls back
   * to that file once the window is gone.
   */
  // ── Run cost (lib/run-cost.js) ────────────────────────────────────────────
  // Read once a minute, with running agents read live from their own usage
  // records, for the hub's run-cost line and running-agent line (cost and
  // advisor calls so far). Display only: nothing stops a run on cost.
  const agentLiveKey = (a) => `${a.window || a.role}|${a.startedAt || ''}`;
  let lastLiveUsage = { wfId: null, at: null, byAgent: new Map() };

  /** Usage so far of a running agent, or null when it cannot be read. */
  function liveUsage(wf, a) {
    try {
      if (a.cli === 'codex') {
        if (!a.window) return null;
        const got = codexTelemetry.captureFromLog(path.join(logsPath, `${a.window}-${wf.id}.log`));
        return got ? { costUSD: tokenPricing.costUSD(got.usage.model || a.model, got.usage), source: 'codex-rollout' } : null;
      }
      if (a.cli && a.cli !== 'claude') return null; // OpenCode reports only at the end
      if (!a.startedAt || !a.agentCwd || !a.cliSessionId) return null;
      return computeTokenUsage(a.startedAt, new Date().toISOString(), a.agentCwd, a.model, a.cliSessionId);
    } catch (_) {
      return null;
    }
  }

  /** What the run has cost so far, for GET /workflow and the hub. */
  function costView(wf) {
    const cached = lastLiveUsage.wfId === wf.id ? lastLiveUsage.byAgent : new Map();
    return runCostLib.runCost(wf, (a) => cached.get(agentLiveKey(a)) || null);
  }

  function liveUsageTick() {
    const wf = state.loadWorkflow();
    if (!wf || wf.currentStep === 'completed') return;
    const byAgent = new Map();
    for (const a of runCostLib.currentAgents(wf)) {
      if (a.status !== 'running') continue;
      const u = liveUsage(wf, a);
      if (u) byAgent.set(agentLiveKey(a), u);
    }
    lastLiveUsage = { wfId: wf.id, at: new Date().toISOString(), byAgent };
  }

  /**
   * Running agents' usage as of the last live read, for the hub: cost so far
   * and advisor calls so far. In the response only, never saved: the finished
   * agent's tokenUsage is the record.
   */
  function attachLiveUsage(wf) {
    if (!wf || lastLiveUsage.wfId !== wf.id) return;
    for (const a of agentRecovery.allAgentsOf(wf)) {
      if (!a || a.status !== 'running') continue;
      const u = lastLiveUsage.byAgent.get(agentLiveKey(a));
      if (!u) continue;
      a.live = {
        at: lastLiveUsage.at,
        costUSD: u.costUSD != null ? u.costUSD : null,
        advisorCalls: (u.advisor && u.advisor.calls) || 0,
      };
    }
  }

  const liveUsageTimer = setInterval(() => {
    try { liveUsageTick(); } catch (e) { console.error('[run-cost] tick error:', e.message); }
  }, 60 * 1000);
  if (liveUsageTimer.unref) liveUsageTimer.unref();

  function reapAgentWindow(wf, agent) {
    if (config.reap_finished_agents === false) return;
    if (!wf || !wf.sessionName || !agent || !agent.window || agent.reaped) return;
    try {
      tmuxOps.killWindowAndChildren(`${wf.sessionName}:${agent.window}`);
      agent.reaped = true;
    } catch (e) {
      // Never let cleanup fail a feedback POST — the feedback is the valuable part.
      console.warn(`[reap] could not close ${agent.window}: ${e.message}`);
    }
  }

  function updateStepAgents(wf) {
    const allAgents = [];
    for (const [idx, ts] of Object.entries(wf.taskExecution.taskStates)) {
      if (ts.status === 'running') {
        for (const a of (ts.agents || [])) allAgents.push({ ...a, taskIndex: Number(idx) });
      }
    }
    if (wf.steps.task_execution) wf.steps.task_execution.agents = allAgents;
  }

  // Accumulate token usage from current agents onto ts.cumulativeTokens
  // before the agents array is overwritten by the next phase.
  function captureAgentTokens(ts) {
    if (!ts.cumulativeTokens) {
      ts.cumulativeTokens = { inputTokens: 0, outputTokens: 0, cacheRead: 0, cacheCreate: 0, costUSD: 0 };
    }
    for (const a of (ts.agents || [])) {
      if (a.tokenUsage) {
        ts.cumulativeTokens.inputTokens  += a.tokenUsage.inputTokens  || 0;
        ts.cumulativeTokens.outputTokens += a.tokenUsage.outputTokens || 0;
        ts.cumulativeTokens.cacheRead    += a.tokenUsage.cacheRead    || 0;
        ts.cumulativeTokens.cacheCreate  += a.tokenUsage.cacheCreate  || 0;
        ts.cumulativeTokens.costUSD      += a.tokenUsage.costUSD      || 0;
        addAdvisorTotals(ts.cumulativeTokens, a.tokenUsage.advisor);
      }
    }
  }

  // Same for non-task steps (code_review, qa_validation, etc.)
  function captureStepAgentTokens(step) {
    if (!step.cumulativeTokens) {
      step.cumulativeTokens = { inputTokens: 0, outputTokens: 0, cacheRead: 0, cacheCreate: 0, costUSD: 0 };
    }
    for (const a of (step.agents || [])) {
      if (a.tokenUsage) {
        step.cumulativeTokens.inputTokens  += a.tokenUsage.inputTokens  || 0;
        step.cumulativeTokens.outputTokens += a.tokenUsage.outputTokens || 0;
        step.cumulativeTokens.cacheRead    += a.tokenUsage.cacheRead    || 0;
        step.cumulativeTokens.cacheCreate  += a.tokenUsage.cacheCreate  || 0;
        step.cumulativeTokens.costUSD      += a.tokenUsage.costUSD      || 0;
        addAdvisorTotals(step.cumulativeTokens, a.tokenUsage.advisor);
      }
    }
  }

  // The advisor's calls and cost, rolled up with the rest (costUSD above
  // already includes the advisor's cost; these say how much of it it was).
  function addAdvisorTotals(totals, advisor) {
    if (!advisor) return;
    totals.advisorCalls = (totals.advisorCalls || 0) + (advisor.calls || 0);
    totals.advisorCostUSD = (totals.advisorCostUSD || 0) + (advisor.costUSD || 0);
  }

  function handleTaskFeedback(wf, taskIdx, role, feedback, res) {
    const tex = wf.taskExecution;
    if (!tex) return res.status(400).json({ error: 'task execution not initialized' });
    const taskState = tex.taskStates[String(taskIdx)];
    if (!taskState) return res.status(400).json({ error: `task ${taskIdx} not found` });

    // Record feedback on the matching agent
    const agent = (taskState.agents || []).find(a => normalizeRole(a.role) === normalizeRole(role));
    if (agent) {
      agent.feedback = feedback;
      agent.status = 'done';
      agent.completedAt = new Date().toISOString();
      wf.ownerChecks = awaitingOwner.mergeOwnerChecks(wf.ownerChecks, awaitingOwner.parseOwnerChecks(feedback), 'task_execution');
      // Clear any stale watchdog error — delivered feedback proves the agent lived.
      agent.error = undefined;
      if (agent.startedAt && agent.agentCwd) {
        agent.tokenUsage = computeTokenUsage(agent.startedAt, agent.completedAt, agent.agentCwd, agent.model, agent.cliSessionId);
      }
      // FU-1: harvest the opencode events stream into tokenUsage + kick actual-model resolution.
      captureOpencodeTelemetry(wf, agent, (f) => (f.taskExecution?.taskStates?.[String(taskIdx)]?.agents || []).find(a => normalizeRole(a.role) === normalizeRole(role)));
      // Telemetry is harvested from files, not the pane — safe to close it now.
      reapAgentWindow(wf, agent);
      closeAgentBrowsersOf(wf, agent, 'reported');
    }

    // Evidence sanity-check: agents sometimes claim to have committed files or
    // produced screenshots that don't exist (T18 on example-ios PRD-001 wrote a PR-
    // evidence doc claiming "screenshot confirms all elements match" with no
    // screenshot file in git). Scan for `Committed: <sha>` and "Created `path`"
    // patterns; verify each. Non-blocking — just attach warnings to the task
    // state so the AC verifier / merge gate can see them.
    const evidenceWarnings = [];
    const shaMatches = feedback.match(/\*\*Committed:\*\*\s*`?([0-9a-f]{7,40})`?/gi) || [];
    for (const m of shaMatches) {
      const sha = m.match(/([0-9a-f]{7,40})/i)?.[1];
      if (!sha) continue;
      try {
        const { execFileSync } = require('child_process');
        execFileSync('git', ['rev-parse', '--verify', sha], { cwd: projectRoot, stdio: 'ignore' });
      } catch {
        evidenceWarnings.push(`Claimed commit ${sha} not reachable from ${projectRoot}`);
      }
    }
    // Find Markdown-backticked paths that look like committed artifacts.
    const pathRe = /`((?:docs|src|ios|android|packages|scripts|tests|e2e|tmp|public)\/[A-Za-z0-9_\/.\-]+\.(?:md|png|jpg|jpeg|svg|txt|html|json|swift|ts|tsx|js|jsx|kt|java|py|go|rs|yml|yaml))`/g;
    const claimed = new Set();
    for (const p of feedback.matchAll(pathRe)) claimed.add(p[1]);
    for (const rel of claimed) {
      const abs = path.join(projectRoot, rel);
      if (!fs.existsSync(abs)) evidenceWarnings.push(`Claimed file does not exist: ${rel}`);
    }
    if (evidenceWarnings.length > 0) {
      taskState.evidenceWarnings = (taskState.evidenceWarnings || []).concat(evidenceWarnings);
      console.warn(`[workflow] task ${taskIdx + 1} feedback contains ${evidenceWarnings.length} unverifiable artifact reference(s): ${evidenceWarnings.join('; ')}`);
    }

    // Log to global feedback list
    const feedbackEntry = { role, feedback, taskIndex: taskIdx, step: 'task_execution', round: wf.round, at: new Date().toISOString() };
    wf.feedback.push(feedbackEntry);
    appendTelemetryLog(wf, feedbackEntry);

    // Track learnings effectiveness
    if (agent) trackLearningsEffectiveness(agent.injectedLearnings, feedback);

    state.saveWorkflow(wf);
    res.json({ ok: true });

    // Check if all agents for this task are done
    const allDone = (taskState.agents || []).every(a => a.status === 'done' || a.status === 'error');
    if (!allDone) return;

    // Run the per-task state machine asynchronously (after response returns)
    setTimeout(() => {
      const wf2 = state.loadWorkflow();
      if (!wf2 || wf2.currentStep !== 'task_execution') return;
      const tex2 = wf2.taskExecution;
      if (!tex2) return;
      const ts2 = tex2.taskStates[String(taskIdx)];
      if (!ts2) return;

      if (ts2.status === 'running') {
        // Implementation phase done → capture tokens before transition
        captureAgentTokens(ts2);
        ts2.status = 'done';
        ts2.completedAt = new Date().toISOString();

        // Legacy ts.tokenUsage — keep for backward compat but cumulativeTokens is authoritative
        const agent = (ts2.agents || []).find(a => a.status === 'done');
        if (agent?.startedAt && agent?.agentCwd) {
          // claude: parse session jsonl; opencode: captureOpencodeTelemetry already
          // filled agent.tokenUsage from the events stream — reuse it for the task badge.
          ts2.tokenUsage = computeTokenUsage(agent.startedAt, agent.completedAt, agent.agentCwd, agent.model, agent.cliSessionId) || agent.tokenUsage || null;
        }
        // Agent summary: first non-empty line of feedback
        const rawFeedback = (ts2.agents || []).find(a => a.feedback)?.feedback || '';
        ts2.agentSummary = rawFeedback.replace(/^#+\s*/gm, '').split('\n').find(l => l.trim().length > 10)?.slice(0, 120) || null;

        updateStepAgents(wf2);
        state.saveWorkflow(wf2);
        console.log(`[workflow] Task ${taskIdx + 1} done. Launching next task.`);
        launchNextTask(wf2);
      } else if (ts2.status === 'reviewing') {
        // Code review done → capture tokens before potential fix/done transition
        captureAgentTokens(ts2);
        const reviewFeedback = (ts2.agents || []).filter(a => a.feedback).map(a => a.feedback).join('\n\n');
        const hasBlockingIssues = reviewFeedback && (
          /blocking/i.test(reviewFeedback) &&
          !(/no blocking/i.test(reviewFeedback) || /0 blocking/i.test(reviewFeedback))
        );

        if (hasBlockingIssues && (ts2.fixCycles || 0) < MAX_FIX_CYCLES) {
          // Record fix history for context in next cycle
          if (!ts2.fixHistory) ts2.fixHistory = [];
          ts2.fixHistory.push({
            reviewFeedback: reviewFeedback.slice(0, 800),
            fixSummary: (ts2.agents || []).find(a => a.feedback && a.status === 'done')?.feedback?.slice(0, 400) || null,
          });
          ts2.fixCycles = (ts2.fixCycles || 0) + 1;
          console.log(`[workflow] Task ${taskIdx + 1} has blocking issues. Fix cycle ${ts2.fixCycles}/${MAX_FIX_CYCLES}.`);
          launchTaskFix(wf2, taskIdx, reviewFeedback);
          state.saveWorkflow(wf2);
        } else {
          // No blocking issues or max fix cycles reached → mark task done
          if ((ts2.fixCycles || 0) >= MAX_FIX_CYCLES) {
            console.log(`[workflow] Task ${taskIdx + 1} hit max fix cycles (${MAX_FIX_CYCLES}). Marking done.`);
            ts2.status = 'blocked';
          } else {
            ts2.status = 'done';
          }
          ts2.completedAt = new Date().toISOString();
          updateStepAgents(wf2);
          state.saveWorkflow(wf2);
          launchNextTask(wf2);
        }
      } else if (ts2.status === 'fixing') {
        // Fix done → capture tokens before re-launching review
        captureAgentTokens(ts2);
        const fixSummary = (ts2.agents || []).filter(a => a.feedback).map(a => a.feedback).join('\n');
        // Update fix history with the fix agent's summary
        if (ts2.fixHistory && ts2.fixHistory.length > 0) {
          ts2.fixHistory[ts2.fixHistory.length - 1].fixSummary = fixSummary.slice(0, 400);
        }
        console.log(`[workflow] Task ${taskIdx + 1} fix done. Re-launching review.`);
        launchTaskReview(wf2, taskIdx);
        state.saveWorkflow(wf2);
      }
    }, 1000);
  }

  // --- Auto-iterate ---
  // Cap at 2 rounds: by round 3 agents tend to fight each other (reviewer keeps
  // finding the same issue, fixer keeps applying the wrong fix). Human triage
  // after round 2 is faster than another autonomous cycle.
  const MAX_REVIEW_ROUNDS = config.max_review_rounds || DEFAULT_MAX_REVIEW_ROUNDS;

  // The round cap is a loop GUARD, not a verdict: it stops a loop that might
  // never converge and asks the owner. Continuing past it must lead exactly
  // where the loop would have gone without the guard, and the guard then counts
  // afresh from that point. `capBaseRound` records where the current budget
  // started, so the run's own round number (which agent prompts report as
  // "Round N") is never rewritten.
  function capExceeded(wf) {
    return (wf.round - (wf.capBaseRound || 0)) > MAX_REVIEW_ROUNDS;
  }
  function restartCapBudget(wf) {
    wf.capBaseRound = Math.max(0, (wf.round || 1) - 1);
  }

  function autoAdvanceWorkflow(wf) {
    // Re-load to get latest state
    wf = state.loadWorkflow();
    if (!wf || wf.currentStep === 'completed') return;

    const step = wf.steps[wf.currentStep];
    const allDone = step && step.agents && step.agents.length > 0 && step.agents.every(a => a.status === 'done' || a.status === 'error');
    if (!allDone) return;

    // Hard cap: stop auto-iterating after MAX_REVIEW_ROUNDS. Recorded on the run
    // so needs-attention can say why nothing moves: this stop used to reach
    // only the server log, and the run looked as if it were still iterating.
    if (wf.round >= MAX_REVIEW_ROUNDS) {
      console.log(`[workflow] Auto-iterate: reached max rounds (${MAX_REVIEW_ROUNDS}), stopping. Manual approval required.`);
      wf.autoIterateRemaining = 0;
      wf.autoIterateCapped = { round: wf.round, step: wf.currentStep, maxRounds: MAX_REVIEW_ROUNDS };
      state.saveWorkflow(wf);
      return;
    }

    // Convergence detection for review workflows: if all reviewers approve
    // with zero blocking AND zero medium findings, mark as completed instead of looping.
    // Medium findings indicate actionable issues the PM should address before implementation.
    if (wf.type === 'review' && wf.currentStep === 'reviewing') {
      const agentsWithFeedback = (step.agents || []).filter(a => a.feedback);
      const allCleanApproval = agentsWithFeedback.length > 0 && agentsWithFeedback.every(a => {
        const fb = a.feedback;
        const approvedMatch = fb.match(/\*\*Approved:\*\*\s*(yes|no)/i);
        if (!approvedMatch || approvedMatch[1].toLowerCase() !== 'yes') return false;
        // Check for any actionable findings (blocking or medium)
        const blockingMatch = fb.match(/\*\*Blocking:\*\*\s*(\d+)/i);
        const mediumMatch = fb.match(/\*\*Medium:\*\*\s*(\d+)/i);
        const blockingCount = blockingMatch ? parseInt(blockingMatch[1]) : 0;
        const mediumCount = mediumMatch ? parseInt(mediumMatch[1]) : 0;
        return blockingCount === 0 && mediumCount === 0;
      });
      if (allCleanApproval) {
        // A clean approval ends the REVIEW LOOP, not the workflow. Completing
        // here skipped companion_specs entirely, so a PRD approved in round 1
        // reached 'Reviewed' with its Required specs never written — the item
        // looked ready for execution while its own preparation gate was unmet.
        console.log(`[workflow] Auto-iterate: all reviewers approved with no blocking/medium in round ${wf.round} — moving to companion specs.`);
        wf.steps.reviewing.status = 'completed';
        wf.currentStep = 'companion_specs';
        if (!wf.steps.companion_specs) wf.steps.companion_specs = { status: 'pending', agents: [] };
        wf.autoIterateRemaining = 0;
        state.saveWorkflow(wf);
        return;
      }
    }

    // Determine the auto-advance action based on current step
    let action = null;
    if (wf.type === 'review') {
      if (wf.currentStep === 'reviewing') action = 'send_to_pm';
      else if (wf.currentStep === 'pm_fix') action = 'approve'; // sends back to reviewers
    } else if (wf.type === 'execution') {
      // Post-merge review steps (code_review, qa_validation, ac_verification, security_audit)
      // always require manual approval — auto-iterate only applies to fix loops
      if (wf.currentStep === 'fix_plan') {
        // Hash check: don't auto-approve if fix plan is identical to the previous round's plan
        const plannerFeedback = (step.agents || []).find(a => a.feedback)?.feedback || '';
        const crypto = require('crypto');
        const planHash = crypto.createHash('md5').update(plannerFeedback.trim()).digest('hex');
        if (wf._lastFixPlanHash && wf._lastFixPlanHash === planHash) {
          console.log(`[workflow] Auto-iterate: fix plan identical to previous round (hash=${planHash.slice(0, 8)}). Stopping — manual review required.`);
          wf.autoIterateRemaining = 0;
          state.saveWorkflow(wf);
          return;
        }
        wf._lastFixPlanHash = planHash;
        action = 'approve';
      }
      // fix_execution: auto-launch pending tasks and auto-approve completed ones
      if (wf.currentStep === 'fix_execution') {
        const fixStep = wf.steps.fix_execution;
        const allAgentsDone = (fixStep.agents || []).every(a => a.status === 'done' || a.status === 'error');
        if (fixStep.status === 'running' && allAgentsDone) {
          action = 'approve'; // approve completed task, advance to next
        } else if (fixStep.status === 'pending' || !fixStep.agents?.length) {
          action = 'next_task'; // launch next pending task
        }
      }
    } else if (wf.type === 'kickoff') {
      if (wf.currentStep === 'team_review') action = 'approve'; // sends to pm_revision
      else if (wf.currentStep === 'pm_revision') action = 'request_changes';
    }

    if (!action) {
      console.log(`[workflow] Auto-iterate: no auto-action for step=${wf.currentStep}`);
      return;
    }

    console.log(`[workflow] Auto-iterate: advancing step=${wf.currentStep} action=${action} round=${wf.round}/${MAX_REVIEW_ROUNDS}`);

    // Use internal HTTP call to the advance endpoint
    const http = require('http');
    const body = JSON.stringify({ action });
    const req = http.request({
      hostname: 'localhost',
      port: config.port,
      path: '/api/workflow/advance',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
    }, (res) => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        try {
          const result = JSON.parse(data);
          if (result.needsAdvance) {
            // Some transitions need a second advance (e.g., pm_fix → reviewing needs launch)
            setTimeout(() => autoAdvanceWorkflow(state.loadWorkflow()), 2000);
          }
        } catch (_) {}
      });
    });
    req.on('error', e => console.error('[workflow] Auto-advance HTTP error:', e.message));
    req.write(body);
    req.end();
  }

  /**
   * Move a kickoff or onboarding run to the step after `current` in its own
   * sequence. Both used to walk one fixed chain whatever the preset said.
   * `fallback` is that old chain's next step, used only when the sequence does
   * not list `current` (a custom config), so such configs behave as before.
   */
  // Ends an execution or bugfix run through its owner_checks step (owner,
  // 2026-10-11): the manual checks the run recommended. With checks, the run
  // stops there so the owner sees them, and one click (Done) completes it: the
  // owner runs them or not, and no proof is asked for. With none, it completes.
  function completeWithOwnerChecks(wf) {
    const checks = wf.ownerChecks || [];
    const endsWithChecks = wf.type === 'execution' || wf.type === 'bugfix' || wf.type === 'reconcile';
    if (endsWithChecks && checks.length) {
      wf.steps[OWNER_CHECKS_STEP] = { status: 'pending', agents: [], checks, reachedAt: new Date().toISOString() };
      wf.currentStep = OWNER_CHECKS_STEP;
      return;
    }
    if (endsWithChecks) {
      wf.steps[OWNER_CHECKS_STEP] = { status: 'completed', agents: [], checks, completedAt: new Date().toISOString() };
    }
    wf.currentStep = 'completed';
  }

  // Done, Skip or Save for later at owner_checks: complete the run. No
  // evidence, no condition. `outcome` records which (done | skipped | saved).
  function finishOwnerChecks(wf, outcome) {
    wf.steps[OWNER_CHECKS_STEP] = {
      ...(wf.steps[OWNER_CHECKS_STEP] || {}), status: 'completed', completedAt: new Date().toISOString(),
      ...(outcome ? { outcome } : {}),
    };
    wf.currentStep = 'completed';
  }

  // The saved-checks file is local state. Ignore it before it is first written
  // and commit the rule (scoped to .gitignore), as the work queue does: a
  // modified .gitignore on the default branch would block the next run.
  function ensureSavedChecksIgnored() {
    try {
      if (ensureIgnoreRule(projectRoot, savedOwnerChecks.IGNORE_RULE) && fs.existsSync(path.join(projectRoot, '.git'))) {
        scopedCommit(projectRoot, ['.gitignore'], 'chore: gitignore the saved owner checks')
          .then((r) => { if (!r.committed) console.warn(`[owner-checks] .gitignore not committed: ${r.reason}`); })
          .catch((e) => console.warn(`[owner-checks] .gitignore not committed: ${e.message}`));
      }
    } catch (e) {
      console.warn(`[owner-checks] could not update .gitignore: ${e.message}`);
    }
  }

  function advanceBySequence(wf, res, current, fallback) {
    let next = sequenceNextStep(stepSequence(wf, config), current, fallback);
    if (next === OWNER_CHECKS_STEP) next = 'completed';
    if (next === 'completed') {
      completeWithOwnerChecks(wf);
      if (wf.currentStep === OWNER_CHECKS_STEP) {
        state.saveWorkflow(wf);
        return res.json({ workflow: wf });
      }
      writeWorklog(wf);
      state.saveWorkflow(wf);
      return res.json({ workflow: wf, completed: true });
    }
    wf.currentStep = next;
    wf.steps[next] = { ...(wf.steps[next] || {}), status: 'pending', agents: [] };
    state.saveWorkflow(wf);
    return res.json({ workflow: wf, needsAdvance: true });
  }

  /**
   * owner_interview — the PM interviews the owner in an interactive session
   * (lib/kickoff-interview.js), in a kickoff or an onboarding run. Waits for the
   * owner: auto-advance never acts here and nothing times out, so an interview
   * can span days.
   *   launch       start the session, or resume it after End session
   *   end_session  stop the agent, keep the conversation
   *   approve      Finish interview: commit what it wrote (kickoff), continue
   *   skip         continue without an interview
   *
   * Onboarding does NOT commit on Finish: its owner_signoff makes the single
   * onboarding commit, which picks the interview's files up with the rest.
   */
  function handleOwnerInterview(wf, action, res, { commitOnFinish }) {
    const step = wf.steps[kickoffInterview.STEP] || (wf.steps[kickoffInterview.STEP] = { status: 'pending', agents: [] });
    if (action === 'launch') {
      const { agentRunning } = kickoffInterview.interviewLive(step.session, tmuxOps);
      if (agentRunning) return res.json({ workflow: wf, alreadyRunning: true });
      try {
        step.session = kickoffInterview.launchInterview({ config, tmuxOps, prior: step.session || null, mode: wf.type });
      } catch (e) {
        return res.status(500).json({ error: `could not start the interview: ${e.message}` });
      }
      step.status = 'running';
      state.saveWorkflow(wf);
      return res.json({ workflow: wf });
    }
    if (action === 'end_session') {
      step.session = kickoffInterview.endInterview({ session: step.session, config, tmuxOps });
      state.saveWorkflow(wf);
      return res.json({ workflow: wf });
    }
    if (action === 'approve' || action === 'skip') {
      if (step.session && !step.session.endedAt) {
        step.session = kickoffInterview.endInterview({ session: step.session, config, tmuxOps });
      }
      const advance = () => {
        step.status = action === 'skip' ? 'skipped' : 'completed';
        return advanceBySequence(wf, res, kickoffInterview.STEP, 'team_review');
      };
      if (action === 'skip') return advance();
      if (fs.existsSync(path.join(projectRoot, kickoffInterview.SUMMARY_PATH))) step.notesPath = kickoffInterview.SUMMARY_PATH;
      if (!commitOnFinish) return advance();
      const docsRel = config.docs_path || path.relative(projectRoot, docsPath) || 'docs';
      const paths = kickoffInterview.interviewCommitPaths(projectRoot, docsRel);
      if (!paths.length || !fs.existsSync(path.join(projectRoot, '.git'))) return advance();
      // Committed BEFORE moving on: team_review agents must see the answers.
      // A failed commit is recorded, not fatal: the files are on disk.
      return scopedCommit(projectRoot, paths, 'docs(kickoff): record the owner interview')
        .then((r) => {
          step.commit = { committed: r.committed, sha: r.sha, reason: r.reason };
          if (!r.committed) console.warn(`[workflow] kickoff interview not committed: ${r.reason}`);
        })
        .catch((e) => { step.commit = { committed: false, sha: null, reason: e.message }; })
        .then(advance);
    }
    return res.status(400).json({ error: `owner_interview: unknown action "${action}". Use launch, end_session, approve or skip.` });
  }

  // --- Kickoff workflow ---
  function handleKickoffAdvance(wf, action, notes, res) {
    const { findRole } = require('../config');
    const advanceKickoff = (current, fallback) => advanceBySequence(wf, res, current, fallback);
    // Built at launch, so it describes the inputs as they are now (the
    // interview adds owner-interview.md to the folder mid-kickoff).
    const guide = () => inputsGuide(path.join(docsPath, 'inputs'));

    if (wf.currentStep === 'ceo_synthesis' && wf.steps.ceo_synthesis.status === 'pending') {
      const ceoRole = findRole(config, 'CEO');
      const skill = ceoRole ? ceoRole.skill : 'ceo';
      const agents = [{
        role: 'CEO', window: 'ceo', status: 'pending', reportFeedback: true,
        instruction: kickoffPrompts.ceoSynthesisPrompt({ skill, inputsGuide: guide(), commitRule: COMMIT_ON_CURRENT_BRANCH }),
      }];
      wf.steps.ceo_synthesis = { status: 'running', agents: launchWorkflowAgents(wf, agents, { useWorktrees: false }) };
      state.saveWorkflow(wf);
      return res.json({ workflow: wf });
    }

    if (wf.currentStep === 'ceo_synthesis' && action === 'approve') {
      wf.steps.ceo_synthesis.status = 'completed';
      return advanceKickoff('ceo_synthesis', 'pm_scoping');
    }

    if (wf.currentStep === 'pm_scoping' && wf.steps.pm_scoping.status === 'pending') {
      const pmRole = findRole(config, 'PM');
      const skill = pmRole ? pmRole.skill : 'pm';
      const agents = [{
        role: 'PM', window: 'pm', status: 'pending', reportFeedback: true,
        instruction: kickoffPrompts.pmScopingPrompt({ skill, inputsGuide: guide(), commitRule: COMMIT_ON_CURRENT_BRANCH }),
      }];
      wf.steps.pm_scoping = { status: 'running', agents: launchWorkflowAgents(wf, agents, { useWorktrees: false }) };
      state.saveWorkflow(wf);
      return res.json({ workflow: wf });
    }

    if (wf.currentStep === 'pm_scoping' && action === 'approve') {
      wf.steps.pm_scoping.status = 'completed';
      // Whatever the sequence names next: the interview in the presets, the old
      // consultation gate in a custom sequence that still lists it, or no owner
      // step at all (fast-track goes straight to devops_init).
      return advanceKickoff('pm_scoping', 'owner_consultations');
    }

    if (wf.currentStep === kickoffInterview.STEP) {
      return handleOwnerInterview(wf, action, res, { commitOnFinish: true });
    }

    // owner_consultations — manual gate between pm_scoping and team_review.
    // Owner reviews PM output, optionally provides notes/answers, then approves.
    // Notes (if any) are persisted to docs/inputs/owner-consultation-round-N.md so
    // team_review and pm_revision agents can read them as additional context.
    if (wf.currentStep === 'owner_consultations' && action === 'approve') {
      if (notes && notes.trim()) {
        try {
          const inputsDir = path.join(docsPath, 'inputs');
          fs.mkdirSync(inputsDir, { recursive: true });
          const round = wf.round || 1;
          const filename = `owner-consultation-round-${round}.md`;
          const filepath = path.join(inputsDir, filename);
          const stamp = new Date().toISOString();
          fs.writeFileSync(filepath, `# Owner Consultation — Round ${round}\n\nRecorded: ${stamp}\n\n${notes.trim()}\n`);
          wf.steps.owner_consultations.notes = notes.trim();
          wf.steps.owner_consultations.notesPath = path.relative(projectRoot, filepath);
        } catch (e) {
          console.error('[workflow] failed to persist owner consultation notes:', e);
        }
      }
      wf.steps.owner_consultations.status = 'completed';
      return advanceKickoff('owner_consultations', 'team_review');
    }

    if (wf.currentStep === 'team_review' && (wf.steps.team_review.status === 'pending' || action === 'rerun_team_review')) {
      const reviewRoles = (config.roles.review || []);
      const mode = wf.reviewMode || config.review_mode || 'parallel';
      const ownerNotesPath = (wf.steps.owner_interview && wf.steps.owner_interview.notesPath) || (wf.steps.owner_consultations && wf.steps.owner_consultations.notesPath);
      const ownerNotesHint = ownerNotesPath
        ? `\n\nThe owner answered questions at kickoff (owner interview or consultation) — read \`${ownerNotesPath}\` before reviewing and let it inform your feedback.`
        : '';
      let launchedAgents;
      try {
        if (mode === 'parallel') {
          const agents = reviewRoles.map(r => ({
            role: r.role, window: r.role.toLowerCase().slice(0, 15), status: 'pending',
            feedback: null, reportFeedback: true,
            instruction: `You are a ${r.role} reviewer. Review docs/vision.md and the PRD in docs/prds/. Provide structured feedback from a ${r.role} perspective. Use your /${r.skill} skill.${ownerNotesHint}\n\n## REVIEW SCOPE RULES\n\n1. **Only review what the document covers.** Do not raise issues about systems or features outside the document's scope.\n2. **Companion specs are OUT OF SCOPE for this review.** Companion-spec files (UX-XXX, ADRs, copy specs, anything in docs/ux/, docs/brand/, docs/adrs/, etc.) are written and refined in the dedicated \`companion_specs\` step that runs AFTER this review approves. Do NOT raise BLOCKING findings about missing or incomplete content inside companion-spec files. Surface those gaps as NON-BLOCKING action items for the \`companion_specs\` step.\n3. **Do not introduce new features or expand scope.** Verify the proposed scope is correct, not expand it.\n4. **After round 2, only raise genuinely new issues.** Confirm prior fixes are resolved — do not re-raise or follow up tangentially.\n5. **Classify findings** as BLOCKING or NON-BLOCKING. Be conservative with BLOCKING.\n6. ${kickoffPrompts.DEFERRED_DECISIONS_REVIEW_RULE}\n7. **If you have no issues, say "APPROVE — no issues found."**\n\nThis is round ${wf.round}.`,
          }));
          launchedAgents = launchWorkflowAgents(wf, agents, { useWorktrees: false });
        } else {
          const feedbackDir = path.join(config.tmpPath, 'reviews');
          launchedAgents = launchOrchestratorReview(wf, reviewRoles, null, feedbackDir);
        }
        wf.steps.team_review = { status: 'running', agents: launchedAgents };
      } catch (e) {
        wf.steps.team_review = { status: 'error', error: e.message };
        state.saveWorkflow(wf);
        return res.status(500).json({ workflow: wf, error: e.message });
      }
      wf.currentStep = 'team_review';
      state.saveWorkflow(wf);
      return res.json({ workflow: wf });
    }

    if (wf.currentStep === 'team_review' && action === 'approve') {
      wf.steps.team_review.status = 'completed';
      return advanceKickoff('team_review', 'pm_revision');
    }

    if (wf.currentStep === 'pm_revision' && wf.steps.pm_revision.status === 'pending') {
      const roundFeedback = (wf.steps.team_review.agents || [])
        .filter(a => a.feedback)
        .map(a => `### ${a.role}\n${a.feedback}`)
        .join('\n\n');
      const pmRole = findRole(config, 'PM');
      const skill = pmRole ? pmRole.skill : 'pm';
      const ownerNotesPath = (wf.steps.owner_interview && wf.steps.owner_interview.notesPath) || (wf.steps.owner_consultations && wf.steps.owner_consultations.notesPath);
      const ownerNotesHint = ownerNotesPath
        ? `\n\n## Owner Decisions from Kickoff\nThe owner answered questions at kickoff (owner interview or consultation). Read \`${ownerNotesPath}\` and incorporate it into the revision.`
        : '';
      const agents = [{
        role: 'PM', window: 'pm-rev', status: 'pending', reportFeedback: true,
        instruction: `You are the Product Manager. Revise the vision and PRD based on reviewer feedback.\n\nUse the /${skill} skill.${ownerNotesHint}\n\n## Reviewer Feedback (Round ${wf.round})\n\n${roundFeedback}${notes ? `\n\n## Additional Notes from User\n\n${notes}` : ''}\n\nUpdate docs/vision.md, docs/project-state.md, and the PRD as needed.\n\n${kickoffPrompts.DEFERRED_DECISIONS_RULE}\n\nA reviewer may ask you to settle a decision the inputs defer. Keep it open, and say in your feedback which requests you declined for that reason.\n\nCommit your changes. ${COMMIT_ON_CURRENT_BRANCH}`,
      }];
      wf.steps.pm_revision ={ status: 'running', agents: launchWorkflowAgents(wf, agents, { useWorktrees: false }) };
      state.saveWorkflow(wf);
      return res.json({ workflow: wf });
    }

    // User gate — advance to companion specs
    if (wf.currentStep === 'pm_revision' && action === 'approve') {
      wf.steps.pm_revision.status = 'completed';
      return advanceKickoff('pm_revision', 'companion_specs');
    }

    // --- Companion specs step ---
    // Idempotency guard: same double-launch race as 'reviewing'/the review-flow
    // companion_specs step above — the hub's client-side auto-advance fires
    // 'launch' for any non-manual step, and a server-side auto-launch tick can
    // fire in the same ~1.5s window after a needsAdvance:true response. Without
    // this, the losing request falls through to "no valid transition for
    // step=companion_specs action=launch".
    if (wf.currentStep === 'companion_specs' && action === 'launch' && wf.steps.companion_specs && wf.steps.companion_specs.status === 'running') {
      return res.json({ workflow: wf });
    }
    if (wf.currentStep === 'companion_specs' && wf.steps.companion_specs && wf.steps.companion_specs.status === 'pending') {
      const agents = kickoffPrompts.companionSpecAgents({ findRole, config, inputsGuide: guide(), commitRule: COMMIT_ON_CURRENT_BRANCH });
      if (agents.length === 0) {
        wf.steps.companion_specs.status = 'skipped';
        return advanceKickoff('companion_specs', 'devops_init');
      }
      wf.steps.companion_specs = { status: 'running', agents: launchWorkflowAgents(wf, agents, { useWorktrees: false }) };
      state.saveWorkflow(wf);
      return res.json({ workflow: wf });
    }

    if (wf.currentStep === 'companion_specs' && action === 'approve') {
      wf.steps.companion_specs.status = 'completed';
      return advanceKickoff('companion_specs', 'devops_init');
    }

    // --- DevOps Init step ---
    // Scaffolds and provisions from the ADRs. Not while ADR-001 says the stack
    // is still Pending: the inputs deferred that choice to an investigation,
    // and a scaffold would make it. The step then records why it did not run,
    // and a Scaffold run (type 'scaffold') does the work once ADR-001 is
    // decided. The check reads the file; no agent judges it.
    if (wf.currentStep === 'devops_init' && wf.steps.devops_init.status === 'pending') {
      const devopsRole = findRole(config, 'DevOps');
      if (!devopsRole) {
        wf.steps.devops_init.status = 'skipped';
        return advanceKickoff('devops_init', 'completed');
      }
      const stack = stackDecision(docsPath);
      if (stack.exists && stack.pending) {
        console.log(`[workflow] devops_init deferred: ${stack.file} is Pending`);
        wf.steps.devops_init = {
          status: 'skipped', agents: [],
          deferred: { reason: 'stack_pending', adr: stack.file },
          note: `${stack.file} is Pending, so nothing was scaffolded or provisioned. Once it is decided, start a Scaffold run under Project.`,
        };
        return advanceKickoff('devops_init', 'completed');
      }
      const agents = [{
        role: 'DevOps', window: 'devops-init', status: 'pending', reportFeedback: true,
        instruction: kickoffPrompts.devopsInitPrompt({ skill: devopsRole.skill, config, commitRule: COMMIT_ON_CURRENT_BRANCH }),
      }];
      wf.steps.devops_init = { status: 'running', agents: launchWorkflowAgents(wf, agents, { useWorktrees: false }) };
      state.saveWorkflow(wf);
      return res.json({ workflow: wf });
    }

    if (wf.currentStep === 'devops_init' && (action === 'approve' || action === 'skip')) {
      wf.steps.devops_init.status = action === 'skip' ? 'skipped' : 'completed';
      return advanceKickoff('devops_init', 'completed');
    }

    // Not sent by the hub or either auto-advance (both approve pm_revision),
    // so only an API caller reaches it. At the round cap it used to jump to
    // devops_init, skipping companion_specs and asking no one; it now stops
    // and says what the owner can do instead.
    if (wf.currentStep === 'pm_revision' && action === 'request_changes') {
      if (capExceeded({ ...wf, round: (wf.round || 1) + 1 })) {
        return res.status(409).json({
          workflow: wf,
          error: `The kickoff review reached its cap of ${MAX_REVIEW_ROUNDS} rounds. Approve PM Revision to move on to the next step, or raise max_review_rounds in .build-studio/config.yaml for another round.`,
        });
      }
      wf.steps.pm_revision.status = 'completed';
      wf.round++;

      wf.currentStep = 'team_review';
      wf.steps.team_review = { status: 'pending', agents: [] };
      wf.steps.pm_revision = { status: 'pending', agents: [] };
      state.saveWorkflow(wf);
      return res.json({ workflow: wf, needsAdvance: true });
    }

    return res.status(400).json({ error: `no valid transition for step=${wf.currentStep} action=${action}` });
  }

  // --- Scaffold workflow ---
  // scaffold_plan: DevOps reports what it would build and provision, and
  // changes nothing. The owner approves the plan (or skips, which ends the run
  // with nothing done). devops_init then carries out that plan and nothing
  // beyond it. Neither auto-advance approves the plan: it is the owner's.
  function handleScaffoldAdvance(wf, action, res) {
    const { findRole } = require('../config');
    const devopsRole = findRole(config, 'DevOps');
    const skill = devopsRole ? devopsRole.skill : 'devops';
    const launch = (stepKey, window, instruction) => {
      const agents = [{ role: 'DevOps', window, status: 'pending', reportFeedback: true, instruction }];
      wf.steps[stepKey] = { status: 'running', agents: launchWorkflowAgents(wf, agents, { useWorktrees: false }) };
      state.saveWorkflow(wf);
      return res.json({ workflow: wf });
    };

    if (wf.currentStep === 'scaffold_plan') {
      const step = wf.steps.scaffold_plan || (wf.steps.scaffold_plan = { status: 'pending', agents: [] });
      if (action === 'skip') {
        step.status = 'skipped';
        wf.steps.devops_init = { ...(wf.steps.devops_init || {}), status: 'skipped', agents: [] };
        return advanceBySequence(wf, res, 'devops_init', 'completed');
      }
      if (step.status === 'running' && action === 'launch') return res.json({ workflow: wf });
      if (step.status === 'pending') {
        // ADR-001 could have been reopened since the run started.
        const stack = stackDecision(docsPath);
        if (!stack.exists || stack.pending) {
          return res.status(409).json({ workflow: wf, error: `${stack.file || 'ADR-001'} is ${stack.exists ? 'Pending again' : 'missing'}, so there is nothing decided to scaffold. Cancel this run.` });
        }
        return launch('scaffold_plan', 'scaffold-plan', kickoffPrompts.scaffoldPlanPrompt({ skill, adrFile: stack.file }));
      }
      if (action === 'approve') {
        const plan = (step.agents || []).map((a) => a.feedback).filter(Boolean).join('\n\n').trim();
        if (!plan) {
          return res.status(409).json({ workflow: wf, error: 'DevOps has not reported the scaffold plan yet. Wait for its report, or relaunch the step.' });
        }
        step.status = 'completed';
        wf.approvedScaffoldPlan = plan;
        return advanceBySequence(wf, res, 'scaffold_plan', 'devops_init');
      }
    }

    if (wf.currentStep === 'devops_init') {
      const step = wf.steps.devops_init || (wf.steps.devops_init = { status: 'pending', agents: [] });
      if (action === 'approve' || action === 'skip') {
        step.status = action === 'skip' ? 'skipped' : 'completed';
        return advanceBySequence(wf, res, 'devops_init', 'completed');
      }
      if (step.status === 'running' && action === 'launch') return res.json({ workflow: wf });
      if (step.status === 'pending') {
        return launch('devops_init', 'devops-init', kickoffPrompts.devopsInitPrompt({
          skill, config, commitRule: COMMIT_ON_CURRENT_BRANCH, approvedPlan: wf.approvedScaffoldPlan || null,
        }));
      }
    }

    return res.status(400).json({ error: `no valid transition for step=${wf.currentStep} action=${action}` });
  }

  // --- Onboarding workflow (PRD-001) ---
  // Mirrors kickoff but reads existing project files instead of docs/inputs/.
  // Discovery is the only step allowed to commit before owner_signoff
  // (writes docs/onboarding/survey.md so downstream agents can read it).
  function handleOnboardingAdvance(wf, action, notes, res) {
    const { findRole } = require('../config');
    const role = (name, fallbackSkill) => {
      const r = findRole(config, name);
      return r ? r.skill : fallbackSkill;
    };

    // The owner interview, as in the kickoff, but Finish does not commit:
    // owner_signoff makes the single onboarding commit (`git add -A`), which
    // includes everything the interview wrote.
    if (wf.currentStep === kickoffInterview.STEP) {
      return handleOwnerInterview(wf, action, res, { commitOnFinish: false });
    }

    // ─── 1. discovery ────────────────────────────────────────────────────────
    if (wf.currentStep === 'discovery' && wf.steps.discovery.status === 'pending') {
      const skill = role('Architect', 'architect');
      const agents = [{
        role: 'Surveyor', window: 'survey', status: 'pending', reportFeedback: true,
        instruction:
          `You are the Surveyor for project onboarding (PRD-001).\n\n` +
          `Read docs/onboarding/inventory.json (the bootstrap-time inventory written by the Onboard button). ` +
          `For each entry in existingDocs[], OPEN the file and write a one-paragraph summary of its content.\n\n` +
          `Identify the project shape: 'single-prd-mvp', 'spec-folder', 'monorepo', or 'unstructured'.\n\n` +
          `**v1 only supports single-prd-mvp.** If the shape is anything else, halt with a BLOCKING ` +
          `structured-feedback finding so the operator can revert. Do not try to scaffold a vision/ADR/PRD ` +
          `for an unsupported shape.\n\n` +
          `Produce docs/onboarding/survey.md containing:\n` +
          `  - Detected shape (with reasoning)\n` +
          `  - Doc summaries (one per existingDocs[] entry)\n` +
          `  - Candidate-vision sources (which files contain vision-like content)\n` +
          `  - Candidate-PRD sources\n` +
          `  - Candidate-ADR sources\n` +
          `  - Owner-input gaps (anything missing that the workflow can't synthesize)\n\n` +
          `Use the /${skill} skill. Commit with: chore: onboarding survey. ${COMMIT_ON_CURRENT_BRANCH}\n\n` +
          `**This is the ONLY onboarding step allowed to commit before owner sign-off.** ` +
          `Subsequent steps stage their files only — owner_signoff makes the single onboarding commit.`,
      }];
      wf.steps.discovery = { status: 'running', agents: launchWorkflowAgents(wf, agents, { useWorktrees: false }) };
      state.saveWorkflow(wf);
      return res.json({ workflow: wf });
    }
    if (wf.currentStep === 'discovery' && action === 'approve') {
      wf.steps.discovery.status = 'completed';
      return advanceBySequence(wf, res, 'discovery', 'ceo_synthesis');
    }

    // ─── 2. ceo_synthesis (different prompt vs kickoff) ─────────────────────
    if (wf.currentStep === 'ceo_synthesis' && wf.steps.ceo_synthesis.status === 'pending') {
      const skill = role('CEO', 'ceo');
      const agents = [{
        role: 'CEO', window: 'ceo', status: 'pending', reportFeedback: true,
        instruction:
          `You are the CEO/Strategist. This is an ONBOARDING flow, not a fresh kickoff.\n\n` +
          `Read docs/onboarding/survey.md (just written by the Surveyor) and the candidate-vision ` +
          `sources it lists. Do NOT read docs/inputs/ — for an onboarded project there are no inputs; ` +
          `the project itself is the input.\n\n` +
          `Distill the existing vision from those files into docs/vision.md. ` +
          `If a clear vision already exists, restate it in the dashboard's vision template; ` +
          `do NOT invent new direction.\n\n` +
          `If a vision-template section has no source material, leave it as ` +
          `"[Owner input needed: <what's missing>]" rather than guessing.\n\n` +
          `Use the /${skill} skill. STAGE the file (git add) but DO NOT COMMIT — ` +
          `owner_signoff makes the single onboarding commit.`,
      }];
      wf.steps.ceo_synthesis = { status: 'running', agents: launchWorkflowAgents(wf, agents, { useWorktrees: false }) };
      state.saveWorkflow(wf);
      return res.json({ workflow: wf });
    }
    if (wf.currentStep === 'ceo_synthesis' && action === 'approve') {
      wf.steps.ceo_synthesis.status = 'completed';
      return advanceBySequence(wf, res, 'ceo_synthesis', 'architect_backfill');
    }

    // ─── 3. architect_backfill ──────────────────────────────────────────────
    if (wf.currentStep === 'architect_backfill' && wf.steps.architect_backfill.status === 'pending') {
      const skill = role('Architect', 'architect');
      const agents = [{
        role: 'Architect', window: 'arch-bf', status: 'pending', reportFeedback: true,
        instruction:
          `You are the Architect. This is an ONBOARDING backfill — describe what the stack ` +
          `ALREADY is, do not propose a new one.\n\n` +
          `Read docs/onboarding/inventory.json (the "stack" field) and the relevant config files ` +
          `(package.json, tsconfig.json, vite.config.ts, wrangler.jsonc, next.config.ts, etc.).\n\n` +
          `Produce docs/adrs/ADR-001-tech-stack.md with:\n` +
          `  - Status: Accepted (backfill)\n` +
          `  - Context: this project was onboarded; ADR-001 records existing decisions, not new ones\n` +
          `  - Decision: name the framework, language, runtime, deployment target, key patterns\n` +
          `  - Consequences: implications going forward\n\n` +
          `If multiple ADR-worthy patterns are visible (state mgmt, persistence, auth, etc.), write ` +
          `only ADR-001 in v1 and list the others in docs/onboarding/survey.md as candidates.\n\n` +
          `ALSO author ARCHITECTURE.md at the repo root — the maintained repo map every agent ` +
          `reads before exploring. Keep it under ~2 pages, factual, with real paths. Sections: ` +
          `a maintenance header ("whoever changes the component map updates this file in the same ` +
          `commit; status lives in docs/project-state.md, decision rationale in docs/adrs/ — never ` +
          `duplicate either"), System overview, Components (dir | responsibility | stack/entry ` +
          `point), Data flow & contracts, Test seams & env toggles, Test infrastructure (exact run ` +
          `commands + external deps), Guardrails (must-not-break, each with its source), Where ` +
          `things are documented. Describe what EXISTS — no aspirations.\n\n` +
          `Use the /${skill} skill. STAGE files but DO NOT COMMIT.`,
      }];
      wf.steps.architect_backfill = { status: 'running', agents: launchWorkflowAgents(wf, agents, { useWorktrees: false }) };
      state.saveWorkflow(wf);
      return res.json({ workflow: wf });
    }
    if (wf.currentStep === 'architect_backfill' && action === 'approve') {
      wf.steps.architect_backfill.status = 'completed';
      return advanceBySequence(wf, res, 'architect_backfill', 'pm_synthesis');
    }

    // ─── 4. pm_synthesis (different from kickoff's pm_scoping) ─────────────
    if (wf.currentStep === 'pm_synthesis' && wf.steps.pm_synthesis.status === 'pending') {
      const skill = role('PM', 'pm');
      const agents = [{
        role: 'PM', window: 'pm-syn', status: 'pending', reportFeedback: true,
        instruction:
          `You are the Product Manager. This is an ONBOARDING flow.\n\n` +
          `Read docs/vision.md, docs/adrs/ADR-001-tech-stack.md, docs/onboarding/survey.md, ` +
          `and the candidate-PRD sources from the survey.\n\n` +
          `Produce three artifacts:\n\n` +
          `1. docs/project-state.md — fill in all template sections.\n` +
          `   - Completed PRDs table populated from git log + README "Released"/"Live" sections\n` +
          `   - Owner and role decisions you find go in docs/decisions.md (the Key Decisions Log), not here\n` +
          `   - Backlog — use the PRD-004 per-item format, NOT a markdown table: one file ` +
          `docs/backlog/<PREFIX>-NNN.md per item (frontmatter: id, title, type, status, release, ` +
          `created: null, prd, depends_on: [], cost_actual_usd: null) AND a matching line ` +
          `"- <PREFIX>-NNN — Title  [Type · Status]" under a "### <Release>" heading between the ` +
          `<!-- BACKLOG-START -->/<!-- BACKLOG-END --> markers in docs/backlog-index.md (every item file MUST ` +
          `have a matching marker line). <PREFIX> = a 2–4 letter uppercase code from the project name ` +
          `(e.g. example-web → EW), numbered 001+. Populate items from any "Next steps" / "Roadmap" / ` +
          `IMPLEMENTATION_PLAN-equivalent files; default status Backlog. See the /${skill} skill's backlog rules.\n\n` +
          `2. docs/prds/PRD-001-onboarding-baseline.md — a CLOSED PRD that records ` +
          `   the project's pre-onboarding state. Status = Closed, Implementation = "shipped pre-onboarding". ` +
          `   This anchors the PRD numbering and gives docs/prds/ its first row.\n\n` +
          `3. docs/prds/PRD-002-<owner-stated-next-bet>.md — the next iteration PRD. ` +
          `   If the owner hasn't stated a next bet, leave a placeholder titled ` +
          `   "PRD-002 — pending: owner to choose first iteration" rather than inventing one.\n\n` +
          `Use the /${skill} skill. STAGE files but DO NOT COMMIT.`,
      }];
      wf.steps.pm_synthesis = { status: 'running', agents: launchWorkflowAgents(wf, agents, { useWorktrees: false }) };
      state.saveWorkflow(wf);
      return res.json({ workflow: wf });
    }
    if (wf.currentStep === 'pm_synthesis' && action === 'approve') {
      wf.steps.pm_synthesis.status = 'completed';
      return advanceBySequence(wf, res, 'pm_synthesis', 'devops_detect');
    }

    // ─── 5. devops_detect ──────────────────────────────────────────────────
    if (wf.currentStep === 'devops_detect' && wf.steps.devops_detect.status === 'pending') {
      const skill = role('DevOps', 'devops');
      const agents = [{
        role: 'DevOps', window: 'devops', status: 'pending', reportFeedback: true,
        instruction:
          `You are DevOps. Read .build-studio/config.yaml (button-detected) and the project's ` +
          `.github/workflows/ + any vercel.json / wrangler.jsonc / railway.json.\n\n` +
          `Confirm the deployment block is correct or propose corrections. If deploys happen on ` +
          `push (no manual workflow_dispatch), confirm ci_workflow is unset (Deploy button hidden).\n\n` +
          `Produce docs/runbooks/deployment.md summarizing the deploy mechanism.\n\n` +
          `Onboarding copied scripts/check-docs-budget.mjs into the repo. Run it once ` +
          `(\`node scripts/check-docs-budget.mjs\`); if it names a missing path in ARCHITECTURE.md, ` +
          `fix the reference. Then add it to the project's CI workflow as a step right after ` +
          `dependency install, run from the repo root: ` +
          `\`node scripts/check-docs-budget.mjs --self-test && node scripts/check-docs-budget.mjs\`. ` +
          `If project-state.md or ARCHITECTURE.md is already over its limit, don't add the step: ` +
          `report it as an action item for team_review instead.\n\n` +
          `If you find that .build-studio/config.yaml needs corrections, surface them as structured ` +
          `feedback action items for team_review — do NOT modify config.yaml directly.\n\n` +
          `Use the /${skill} skill. STAGE the runbook and the CI change but DO NOT COMMIT.`,
      }];
      wf.steps.devops_detect = { status: 'running', agents: launchWorkflowAgents(wf, agents, { useWorktrees: false }) };
      state.saveWorkflow(wf);
      return res.json({ workflow: wf });
    }
    if (wf.currentStep === 'devops_detect' && action === 'approve') {
      wf.steps.devops_detect.status = 'completed';
      return advanceBySequence(wf, res, 'devops_detect', 'team_review');
    }

    // ─── 6. team_review (reuses kickoff machinery, override prompt framing) ─
    if (wf.currentStep === 'team_review' && (wf.steps.team_review.status === 'pending' || action === 'rerun_team_review')) {
      const reviewRoles = (config.roles.review || []);
      const mode = wf.reviewMode || config.review_mode || 'parallel';
      let launchedAgents;
      try {
        if (mode === 'parallel') {
          const agents = reviewRoles.map(r => ({
            role: r.role, window: r.role.toLowerCase().slice(0, 15), status: 'pending',
            feedback: null, reportFeedback: true,
            // Same scoping as the PRD review: a reviewer re-checking its own
            // prior findings does not need the other five roles' verdicts, and
            // reading them first invites anchoring.
            historyOverride: require('../review-rereview').roleHistory(wf, r.role),
            instruction:
              `You are a ${r.role} reviewer for an ONBOARDING workflow. ` +
              `You are reviewing BACKFILLED artifacts (vision, ADR-001, project-state) — not fresh decisions.\n\n` +
              `## REVIEW SCOPE FOR ONBOARDING\n\n` +
              `1. **Flag findings only when the artifact contradicts the actual project state.** ` +
              `Open files, check the codebase, verify claims.\n` +
              `2. **Do NOT raise findings about scope expansion or missing strategic depth** — those are ` +
              `owner decisions, not review findings, and inventing them now would steer an existing ` +
              `project away from its actual direction.\n` +
              `3. **Classify findings** as BLOCKING (artifact is wrong) or NON-BLOCKING (artifact could be richer).\n` +
              `4. **If you have no issues, say "APPROVE — no issues found."**\n\n` +
              (wf.steps.owner_interview && wf.steps.owner_interview.notesPath
                ? `The owner answered questions in the onboarding interview — read \`${wf.steps.owner_interview.notesPath}\` first. ` +
                  `An artifact that contradicts a recorded owner decision is a BLOCKING finding.\n\n`
                : '') +
              `Use your /${r.skill} skill. This is round ${wf.round}.`,
          }));
          launchedAgents = launchWorkflowAgents(wf, agents, { useWorktrees: false });
        } else {
          const feedbackDir = path.join(config.tmpPath, 'reviews');
          launchedAgents = launchOrchestratorReview(wf, reviewRoles, null, feedbackDir);
        }
        wf.steps.team_review = { status: 'running', agents: launchedAgents };
      } catch (e) {
        wf.steps.team_review = { status: 'error', error: e.message };
        state.saveWorkflow(wf);
        return res.status(500).json({ workflow: wf, error: e.message });
      }
      wf.currentStep = 'team_review';
      state.saveWorkflow(wf);
      return res.json({ workflow: wf });
    }
    // team_review approve: advance to pm_revision IF reviewers raised BLOCKING
    // findings; otherwise jump straight to owner_signoff (no revision needed).
    // Mirrors kickoff's flow: review approve → next step, not always back to PM.
    if (wf.currentStep === 'team_review' && action === 'approve') {
      const hasBlocking = (wf.steps.team_review.agents || []).some((a) => {
        if (!a.feedback) return false;
        const fb = a.feedback;
        // Detect either explicit "Blocking: N" with N>0, or per-finding [BLOCKING] tags.
        const m = fb.match(/\*\*Blocking:\*\*\s*(\d+)/i);
        if (m && parseInt(m[1], 10) > 0) return true;
        if (m && parseInt(m[1], 10) === 0) return false;
        return /\[BLOCKING\]/i.test(fb);
      });
      wf.steps.team_review.status = 'completed';
      // A clean review skips pm_revision: nothing to revise. Decided by the
      // sequence like every other move, so a custom order is still respected.
      const seq = stepSequence(wf, config);
      if (!hasBlocking && sequenceNextStep(seq, 'team_review', 'pm_revision') === 'pm_revision') {
        wf.steps.pm_revision.status = 'completed';
        return advanceBySequence(wf, res, 'pm_revision', 'owner_signoff');
      }
      return advanceBySequence(wf, res, 'team_review', 'pm_revision');
    }
    // Force-skip variant for the rare case where the operator wants to bypass
    // pm_revision even with a blocking finding (e.g. they fixed it inline).
    if (wf.currentStep === 'team_review' && action === 'skip_to_signoff') {
      wf.steps.team_review.status = 'completed';
      wf.steps.pm_revision.status = 'completed';
      wf.currentStep = 'owner_signoff';
      state.saveWorkflow(wf);
      return res.json({ workflow: wf, needsAdvance: true });
    }

    // ─── 7. pm_revision (reuses kickoff pattern, NO commit) ────────────────
    if (wf.currentStep === 'pm_revision' && wf.steps.pm_revision.status === 'pending') {
      const roundFeedback = (wf.steps.team_review.agents || [])
        .filter(a => a.feedback)
        .map(a => `### ${a.role}\n${a.feedback}`)
        .join('\n\n');
      const skill = role('PM', 'pm');
      const agents = [{
        role: 'PM', window: 'pm-rev', status: 'pending', reportFeedback: true,
        instruction:
          `You are the Product Manager. Revise the onboarding artifacts (vision, ADR-001, ` +
          `project-state, PRD-001/002) based on reviewer feedback.\n\n` +
          `Use the /${skill} skill.\n\n## Reviewer Feedback (Round ${wf.round})\n\n${roundFeedback}` +
          (notes ? `\n\n## Additional Notes from User\n\n${notes}` : '') +
          (wf.steps.owner_interview && wf.steps.owner_interview.notesPath
            ? `\n\n## Owner Decisions from the Interview\n\nRead \`${wf.steps.owner_interview.notesPath}\`. Its decisions win over a reviewer's suggestion.`
            : '') +
          `\n\nUpdate the relevant files. STAGE them but DO NOT COMMIT — owner_signoff makes ` +
          `the single onboarding commit.`,
      }];
      wf.steps.pm_revision = { status: 'running', agents: launchWorkflowAgents(wf, agents, { useWorktrees: false }) };
      state.saveWorkflow(wf);
      return res.json({ workflow: wf });
    }
    // pm_revision approve: matches kickoff — advance to the NEXT step
    // (owner_signoff for onboarding), do not loop back to team_review.
    // Re-validation is achieved via owner_signoff's send_back action, which
    // re-enters pm_revision with the owner's note as additional feedback.
    if (wf.currentStep === 'pm_revision' && action === 'approve') {
      wf.steps.pm_revision.status = 'completed';
      return advanceBySequence(wf, res, 'pm_revision', 'owner_signoff');
    }
    // Explicit re-validation path: if the operator wants to re-run team_review
    // after PM revision (rather than going to signoff), they can opt in.
    if (wf.currentStep === 'pm_revision' && action === 'rerun_team_review') {
      wf.steps.pm_revision.status = 'completed';
      wf.round = (wf.round || 1) + 1;
      wf.currentStep = 'team_review';
      wf.steps.team_review = { status: 'pending', agents: [] };
      wf.steps.pm_revision = { status: 'pending', agents: [] };
      state.saveWorkflow(wf);
      return res.json({ workflow: wf, needsAdvance: true });
    }

    // ─── 8. owner_signoff — manual gate, no agent ──────────────────────────
    if (wf.currentStep === 'owner_signoff' && action === 'approve') {
      // Owner approved → make the single onboarding commit covering all staged work.
      const { execFileSync } = require('child_process');
      try {
        execFileSync('git', ['add', '-A'], { cwd: projectRoot, stdio: ['pipe', 'pipe', 'pipe'] });
        execFileSync('git', ['commit', '-m', 'chore: onboard to build-studio via PRD-001'], {
          cwd: projectRoot, stdio: ['pipe', 'pipe', 'pipe'],
        });
      } catch (e) {
        const msg = (e.stderr && e.stderr.toString()) || e.message;
        wf.steps.owner_signoff = { status: 'error', error: `Commit failed: ${msg}` };
        state.saveWorkflow(wf);
        return res.status(500).json({ workflow: wf, error: msg });
      }
      wf.steps.owner_signoff.status = 'completed';
      wf.currentStep = 'completed';
      state.saveWorkflow(wf);
      return res.json({ workflow: wf });
    }
    if (wf.currentStep === 'owner_signoff' && action === 'send_back') {
      // Owner rejected — return to pm_revision with their notes as feedback for the next round.
      wf.round = (wf.round || 1) + 1;
      wf.currentStep = 'pm_revision';
      wf.steps.pm_revision = { status: 'pending', agents: [] };
      // Stash the owner's notes inside the team_review feedback list so pm_revision picks them up.
      if (notes && wf.steps.team_review && wf.steps.team_review.agents) {
        wf.steps.team_review.agents.push({ role: 'Owner', feedback: notes, status: 'done' });
      }
      state.saveWorkflow(wf);
      return res.json({ workflow: wf, needsAdvance: true });
    }

    return res.status(400).json({ error: `no valid transition for onboarding step=${wf.currentStep} action=${action}` });
  }

  // --- Review workflow ---
  function handleReviewAdvance(wf, action, notes, res, body = {}) {
    const reviewStep = wf.steps.reviewing;
    const reviewStuck = reviewStep && reviewStep.status === 'running' &&
      reviewStep.agents && reviewStep.agents.length > 0 &&
      reviewStep.agents.every(a => a.status === 'pending');

    // Idempotency guard: a `launch` fired against a `reviewing` step that is
    // already running is a benign duplicate. The server's auto-advance fires
    // a launch ~1.5s after a `needsAdvance: true` response (e.g. pm_fix →
    // reviewing transition); the client-side auto-advance polls the workflow
    // and may also fire a launch in the same window. Whichever request wins
    // launches the agents; the loser used to hit the fall-through and
    // surface as "no valid transition for step=reviewing action=launch".
    // Returning the current state instead avoids the false warning.
    if (wf.currentStep === 'reviewing' && action === 'launch' && reviewStep.status === 'running') {
      return res.json({ workflow: wf });
    }

    if (wf.currentStep === 'pm_draft' || (wf.currentStep === 'reviewing' && (reviewStep.status === 'pending' || reviewStuck))) {
      wf.currentStep = 'reviewing';
      const reviewRoles = (config.roles.review || []);
      const mode = wf.reviewMode || config.review_mode || 'parallel';
      // Closure mode: after the fresh-lens rounds, the finding CONTRACT changes
      // so the loop can converge without an owner adjudicating six transcripts.
      // Fresh-lens discoveries become filed follow-up proposals; regressions,
      // incomplete fixes and critical defects still block. Without this, a PRD
      // review that keeps surfacing NEW material each round is genuinely
      // progressing yet can never approve — the same unbounded-lens failure
      // review-wrapup.js was written for, which until now only reached
      // final_review and only past the cap (unreachable in practice).
      const { wrapupActive, buildWrapupBlock, freshLensRounds } = require('../review-wrapup');
      const { roleHistory, buildRereviewInstruction, prdHeadSha } = require('../review-rereview');
      // Round 1 sweeps the whole PRD; rounds 2+ verify that the fixes closed
      // THIS role's findings. Without the split, every round re-read the entire
      // document under an instruction to produce only NEW material — which is a
      // finding generator, and the reason a review could never converge.
      const rvRereview = (wf.round || 1) > 1;
      // The exact delta this round has to verify. Re-reviewers were told not to
      // re-read untouched sections but given no way to see what changed, so they
      // opened the whole PRD anyway: measured on a fazon run, 5 of 6 round-2
      // reviewers read the full 394-line document, and round 2 cost 27% MORE in
      // cache reads and 20% more turns than round 1 (2026-08-22). Recording the
      // sha each round turns "don't re-read everything" into a command they can
      // actually run.
      const rvDiffBase = wf.reviewBaseSha || null;
      const rvHeadSha = prdHeadSha(projectRoot, wf.prdPath);
      if (rvHeadSha) {
        wf.reviewBaseSha = rvHeadSha;      // the base the NEXT round diffs against
      } else if (wf.prdPath) {
        // Say so. The previous version swallowed every failure here, including
        // the ReferenceError that made this dead code for a week — a silent
        // catch around a lookup nobody checks is how that survives.
        console.warn(`[review] no commit found for ${wf.prdPath} — round ${(wf.round || 1) + 1} will re-review without a diff`);
      }
      const rvThreshold = freshLensRounds(config, MAX_REVIEW_ROUNDS, 'reviewing');
      const rvClosure = wrapupActive(wf.round || 1, rvThreshold, config, 'reviewing')
        ? buildWrapupBlock(wf.round || 1, rvThreshold, 'reviewing')
        : '';
      let launchedAgents;
      try {
        if (mode === 'parallel') {
          const agents = reviewRoles.map(r => ({
            role: r.role, window: r.role.toLowerCase().slice(0, 15), status: 'pending',
            feedback: null, reportFeedback: true,
            ...(rvRereview ? { historyOverride: roleHistory(wf, r.role) } : {}),
            instruction: rvRereview
              ? buildRereviewInstruction(r.role, r.skill, wf.prdPath, wf.round, rvDiffBase) + rvClosure + awaitingOwner.PRD_REVIEW_OWNER_RULE
              : `You are a ${r.role} reviewer. Review this PRD and provide structured feedback from a ${r.role} perspective. Use your /${r.skill} skill.\n\nPRD path: ${wf.prdPath}\n\nRead the PRD file, then analyze it.\n\n## REVIEW FORMAT — MANDATORY\n\nUse this exact format (it is machine-parsed by the dashboard):\n\n## Review: ${r.role}\n\n**Approved:** yes | no\n**Blocking:** N  |  **Medium:** N  |  **Low:** N\n\n### Summary\n[1-3 sentences — overall assessment]\n\n### Findings\n[Details grouped by topic. Mark each: BLOCKING, MEDIUM, or LOW.]\n\n### Action Items\n- [ ] [assignee_role] — description\n\n## REVIEW SCOPE RULES\n\n1. **Only review what the PRD covers.** If the PRD is about landing page polish, do not raise issues about backend storage architecture, payment flows, or other systems outside scope.\n2. **Check the "Out of scope" section** — anything listed there is explicitly excluded. Do not raise issues about excluded items.\n3. **Companion specs are OUT OF SCOPE for this review.** Companion-spec files (UX-XXX, ADRs, copy specs, and anything in docs/ux/, docs/brand/, docs/adrs/, etc.) are written and refined in the dedicated \`companion_specs\` step that runs AFTER this PRD review approves. Do NOT raise BLOCKING findings about missing or incomplete content inside companion-spec files — those gaps will be closed by the spec owner in the next step. If the PRD itself fails to anchor a decision that the companion spec needs, raise it as a NON-BLOCKING action item for the \`companion_specs\` step instead of blocking PRD approval.\n4. **Do not introduce new features.** Your job is to verify the proposed scope is correct and complete, not to expand it.\n5. **After round 2, only raise genuinely new issues.** If your concern was addressed in a previous round, confirm it is resolved — do not re-raise it or raise tangential follow-ups.\n6. **Classify each finding** as BLOCKING (must fix before implementation) or NON-BLOCKING (observation, can fix later). Be conservative with BLOCKING — most issues are non-blocking.\n7. **If you have no issues, set Approved: yes and all counts to 0.** Do not invent concerns to justify your review.\n8. ${suiteGuardrail.PRD_REVIEW_RULE}\n\nThis is round ${wf.round}.${rvClosure}${awaitingOwner.PRD_REVIEW_OWNER_RULE}`,
          }));
          launchedAgents = launchWorkflowAgents(wf, agents, { useWorktrees: false });
        } else {
          const feedbackDir = path.join(config.tmpPath, 'reviews');
          launchedAgents = launchOrchestratorReview(wf, reviewRoles, wf.prdPath, feedbackDir, rvClosure + awaitingOwner.PRD_REVIEW_OWNER_RULE);
        }
        wf.steps.reviewing = { status: 'running', agents: launchedAgents };
      } catch (e) {
        wf.steps.reviewing = { status: 'error', error: e.message };
        state.saveWorkflow(wf);
        return res.status(500).json({ workflow: wf, error: e.message });
      }
      state.saveWorkflow(wf);
      return res.json({ workflow: wf });
    }

    if (wf.currentStep === 'reviewing' && (action === 'approve' || action === 'send_to_pm')) {
      // Guard: never approve/route a reviewing round that hasn't actually run.
      // The strict re-review round (pm_fix → reviewing) relaunches reviewers with
      // an empty agents array; an `approve` arriving before they finish (a racing
      // tick, or a manual click while they're still running) used to fall through
      // to companion_specs and silently DISCARD the re-review — because needsPmFix
      // finds nothing to bounce on running/empty agents. Require ≥1 agent and all
      // completed before this step can advance.
      const rvAgents = wf.steps.reviewing.agents || [];
      const rvRunning = rvAgents.filter(a => a.status !== 'done' && a.status !== 'error');
      // An agent that errored WITHOUT reporting has not said "no objection" —
      // it has said nothing, and we do not know what it would have said.
      // Counting `error` as a terminal state let one returning reviewer carry
      // the whole round forward on its own verdict while five others were
      // silent, and the run completed as approved (fazon FAZ-222, 2026-08-03).
      // Silence is not consent; require an explicit override to proceed past it.
      const rvSilent = rvAgents.filter(a => a.status === 'error' && !a.feedback);
      if (rvAgents.length === 0 || rvRunning.length > 0) {
        return res.status(409).json({
          workflow: wf,
          error: rvAgents.length === 0
            ? 'Reviewing round has not been launched yet — launch reviewers before approving.'
            : `Reviewing round still running (${rvRunning.length}/${rvAgents.length} reviewers not finished) — wait for them before approving, so the re-review isn't skipped.`,
        });
      }
      if (rvSilent.length > 0 && body.override !== true) {
        return res.status(409).json({
          workflow: wf,
          error: `${rvSilent.length} of ${rvAgents.length} reviewers failed without reporting (${rvSilent.map(a => a.role).join(', ')}). `
            + 'Their verdict is unknown, so the round cannot be approved on the remaining reviews alone. '
            + 'Recover or relaunch them, or advance with an explicit override.',
          silentReviewers: rvSilent.map(a => a.role),
        });
      }
      // Safety: only redirect approve → send_to_pm if a reviewer explicitly said
      // "Approved: no" or raised a Blocking finding. Medium findings are
      // non-blocking by convention — reviewers route those to downstream steps
      // (companion_specs, implementation) via Action Items, so trust the explicit
      // "Approved: yes" signal and don't bounce back to PM for revisions PM can't act on.
      const needsPmFix = (wf.steps.reviewing.agents || []).some(a => {
        if (!a.feedback) return false;
        const approvedMatch = a.feedback.match(/\*\*Approved:\*\*\s*(yes|no)/i);
        const blockingMatch = a.feedback.match(/\*\*Blocking:\*\*\s*(\d+)/i);
        const notApproved = approvedMatch && approvedMatch[1].toLowerCase() === 'no';
        const hasBlocking = blockingMatch && parseInt(blockingMatch[1]) > 0;
        return notApproved || hasBlocking;
      });
      const effectiveAction = needsPmFix ? 'send_to_pm' : action;

      if (effectiveAction === 'approve') {
        wf.steps.reviewing.status = 'completed';
        // Check if the PRD has pending companion specs (§10) — if so, launch them before completing
        wf.currentStep = 'companion_specs';
        if (!wf.steps.companion_specs) wf.steps.companion_specs = { status: 'pending', agents: [] };
        state.saveWorkflow(wf);
        return res.json({ workflow: wf, needsAdvance: true });
      }

      // send_to_pm — route feedback to PM for fixes
      wf.steps.reviewing.status = 'completed';
      wf.currentStep = 'pm_fix';
      const rvOwnerItems = awaitingOwner.roundOwnerItems((wf.steps.reviewing.agents || []).map(a => a.feedback || ''));
      const roundFeedback = (wf.steps.reviewing.agents || [])
        .filter(a => a.feedback).map(a => `### ${a.role}\n${a.feedback}`).join('\n\n')
        + (rvOwnerItems.length ? awaitingOwner.pmNoteForOwnerItems(rvOwnerItems) : '');
      const pmRole = require('../config').findRole(config, 'PM');
      const skill = pmRole ? pmRole.skill : 'pm';
      const pmInstruction = `You are a Product Manager. Revise the PRD based on reviewer feedback.\n\nPRD path: ${wf.prdPath}\nRead the PRD, apply the feedback below, and save the updated file. Use the /${skill} skill.\n\n## REVISION DISCIPLINE — the PRD must not grow a copy of each fix\n\nThe PRD is the builder's spec; every duplicated statement dilutes it and risks the copies drifting apart across rounds. When applying feedback:\n1. **Rewrite the one section that owns the topic** (Solution subsection, the AC, the risk row). Do NOT restate the same requirement in other sections — if another section needs to point at it, reference it ("per §2.1"), don't copy it.\n2. **Revision log: at most ONE line per round**, e.g. "Round ${wf.round}: 2 MEDIUM + 1 LOW folded into §2.1/AC-2/§5." Do NOT write a per-item narrative of what changed — the workflow's feedback history already records it. If the PRD has a detailed review-history section from earlier rounds, collapse it to the one-line-per-round form now.\n3. **Companion Specs table cells stay to one line** (spec name + short scope, owner, path, status). Detailed requirements belong in the Solution section the spec serves — never in table cells.\n4. **Replace text, don't append.** A revision that only adds sentences is usually wrong — prefer editing the sentence that was inaccurate or incomplete.\n\n## Reviewer Feedback (Round ${wf.round})\n\n${roundFeedback}${notes ? `\n\n## Additional Notes from User\n\n${notes}` : ''}\n\nAfter updating the PRD, commit your changes. ${COMMIT_ON_CURRENT_BRANCH}`;
      const pmAgent = [{ role: 'PM', window: 'pm-fix', status: 'pending', instruction: pmInstruction, reportFeedback: true }];
      try {
        wf.steps.pm_fix = { status: 'running', agents: launchWorkflowAgents(wf, pmAgent, { useWorktrees: false }) };
      } catch (e) {
        wf.steps.pm_fix = { status: 'error', error: e.message, agents: pmAgent };
        state.saveWorkflow(wf);
        return res.status(500).json({ workflow: wf, error: e.message });
      }
      state.saveWorkflow(wf);
      return res.json({ workflow: wf });
    }

    // Relaunch pm_fix: re-launch the PM agent using existing reviewer feedback
    if (wf.currentStep === 'pm_fix' && action === 'launch') {
      const rvOwnerItems = awaitingOwner.roundOwnerItems((wf.steps.reviewing?.agents || []).map(a => a.feedback || ''));
      const roundFeedback = (wf.steps.reviewing?.agents || [])
        .filter(a => a.feedback).map(a => `### ${a.role}\n${a.feedback}`).join('\n\n')
        + (rvOwnerItems.length ? awaitingOwner.pmNoteForOwnerItems(rvOwnerItems) : '');
      const pmRole = require('../config').findRole(config, 'PM');
      const skill = pmRole ? pmRole.skill : 'pm';
      const pmInstruction = `You are a Product Manager. Revise the PRD based on reviewer feedback.\n\nPRD path: ${wf.prdPath}\nRead the PRD, apply the feedback below, and save the updated file. Use the /${skill} skill.\n\n## REVISION DISCIPLINE — the PRD must not grow a copy of each fix\n\nThe PRD is the builder's spec; every duplicated statement dilutes it and risks the copies drifting apart across rounds. When applying feedback:\n1. **Rewrite the one section that owns the topic** (Solution subsection, the AC, the risk row). Do NOT restate the same requirement in other sections — if another section needs to point at it, reference it ("per §2.1"), don't copy it.\n2. **Revision log: at most ONE line per round**, e.g. "Round ${wf.round}: 2 MEDIUM + 1 LOW folded into §2.1/AC-2/§5." Do NOT write a per-item narrative of what changed — the workflow's feedback history already records it. If the PRD has a detailed review-history section from earlier rounds, collapse it to the one-line-per-round form now.\n3. **Companion Specs table cells stay to one line** (spec name + short scope, owner, path, status). Detailed requirements belong in the Solution section the spec serves — never in table cells.\n4. **Replace text, don't append.** A revision that only adds sentences is usually wrong — prefer editing the sentence that was inaccurate or incomplete.\n\n## Reviewer Feedback (Round ${wf.round})\n\n${roundFeedback}${notes ? `\n\n## Additional Notes from User\n\n${notes}` : ''}\n\nAfter updating the PRD, commit your changes. ${COMMIT_ON_CURRENT_BRANCH}`;
      const pmAgent = [{ role: 'PM', window: 'pm-fix', status: 'pending', instruction: pmInstruction, reportFeedback: true }];
      try {
        wf.steps.pm_fix = { status: 'running', agents: launchWorkflowAgents(wf, pmAgent, { useWorktrees: false }) };
      } catch (e) {
        wf.steps.pm_fix = { status: 'error', error: e.message, agents: pmAgent };
        state.saveWorkflow(wf);
        return res.status(500).json({ workflow: wf, error: e.message });
      }
      state.saveWorkflow(wf);
      return res.json({ workflow: wf });
    }

    if (wf.currentStep === 'pm_fix' && action === 'approve') {
      wf.steps.pm_fix.status = 'completed';
      wf.round++;

      // Hard cap: STOP and wait for a decision. Hitting the cap is not a
      // verdict on the PRD — it only says the loop has run as long as the owner
      // allowed — so the engine must not pick an outcome on its own. Two ways
      // out, both the owner's call: one more round, or stop reviewing and move
      // to companion specs.
      //
      // It used to jump straight to 'completed', which skipped companion_specs
      // and (because the backlog transition lived inside that step's handler)
      // left the item at Drafted — a run that reported success having silently
      // dropped two phases (fazon FAZ-218, 2026-08-01: capped at round 5, item
      // stayed Drafted, two of three Required specs never written).
      //
      // `status: 'blocked'` is load-bearing: the auto-advance tick refuses to
      // act on a blocked step, so the halt survives auto-advance, and
      // deriveNeedsAttention surfaces it as `review_cap_reached`.
      if (capExceeded(wf)) {
        console.log(`[workflow] Review capped at ${MAX_REVIEW_ROUNDS} rounds — halting for a decision (another round, or move on to companion specs).`);
        wf.currentStep = 'review_cap_reached';
        wf.steps.review_cap_reached = { status: 'blocked', cap: 'review', rounds: wf.round };
        state.saveWorkflow(wf);
        return res.json({
          workflow: wf,
          warning: `Review reached its ${MAX_REVIEW_ROUNDS}-round cap. Choose another round, or move on to companion specs.`,
        });
      }

      wf.currentStep = 'reviewing';
      wf.steps.reviewing = { status: 'pending', agents: [] };
      state.saveWorkflow(wf);
      return res.json({ workflow: wf, needsAdvance: true });
    }

    // --- Review cap reached (review flow): the loop stopped, owner decides ---
    //
    // Deliberately has no default: the engine will not pick between "review it
    // again" and "stop reviewing" on the owner's behalf, and it will not finish
    // the run from here. Either choice leads somewhere real — another round, or
    // companion specs — and both eventually reach the one completion path.
    if (wf.currentStep === 'review_cap_reached') {
      const rounds = (wf.steps.review_cap_reached && wf.steps.review_cap_reached.rounds) || wf.round;
      // Continue = exactly where the loop was going: pm_fix just finished, so
      // the next step is another review. `another_round` is the older name.
      if (action === 'approve' || action === 'another_round') {
        wf.steps.review_cap_reached.status = 'skipped';
        restartCapBudget(wf);
        wf.currentStep = 'reviewing';
        wf.steps.reviewing = { status: 'pending', agents: [] };
        state.saveWorkflow(wf);
        return res.json({ workflow: wf, needsAdvance: true });
      }
      // Stopping the review is a separate, explicit choice.
      if (action === 'skip') {
        wf.steps.review_cap_reached.status = 'skipped';
        wf.currentStep = 'companion_specs';
        if (!wf.steps.companion_specs) wf.steps.companion_specs = { status: 'pending', agents: [] };
        state.saveWorkflow(wf);
        return res.json({ workflow: wf, needsAdvance: true });
      }
      return res.status(400).json({
        error: `Review reached its round cap at round ${rounds}. Continue (approve) to review again, or skip to stop reviewing and write companion specs.`,
      });
    }

    // --- Companion specs step (review flow) ---
    // Idempotency guard: same double-launch race documented above for
    // 'reviewing' — the hub's client-side auto-advance fires 'launch' for any
    // non-manual step, and a server-side auto-launch tick can fire in the same
    // ~1.5s window after a needsAdvance:true response (e.g. reviewing →
    // companion_specs). Without this, the losing request falls through to
    // "no valid transition for step=companion_specs action=launch".
    if (wf.currentStep === 'companion_specs' && action === 'launch' && wf.steps.companion_specs && wf.steps.companion_specs.status === 'running') {
      return res.json({ workflow: wf });
    }

    // After reviewers approve, launch roles to write pending specs and review existing ones.
    // On re-runs (PRD revised), all §10 specs are re-verified against the updated PRD scope.
    if (wf.currentStep === 'companion_specs' && (!wf.steps.companion_specs || wf.steps.companion_specs.status === 'pending')) {
      // Read the PRD and collect ALL companion spec rows from the
      // Companion Specs section. Section numbering varies per project
      // (example-web uses §10, example-site uses §6, others may differ), so locate
      // the section by HEADING TEXT — match any "## …Companion Spec(s)…"
      // heading. Fall back to the legacy §10 heuristic only if no named
      // heading is found.
      const prdPath = path.join(projectRoot, wf.prdPath || '');
      let allSpecs = [];
      // §10 present with no table and an explicit "None required": the
      // template tells the PM to write exactly that when a PRD needs no
      // companion specs. It used to block like a missing §10.
      let declaredNone = false;
      try {
        const prdContent = fs.readFileSync(prdPath, 'utf8');
        // Primary: find any "## … Companion Spec[s] …" heading regardless of
        // section number. Captures common variants:
        //   "## Companion Specs"
        //   "## 6. Companion specs required"
        //   "## §10. Companion Specs — delivery table"
        //   "## 11. Companion specs required before implementation"
        let csMatch = prdContent.match(/^##\s+[^\n]*\bcompanion\s+specs?\b[^\n]*\n([\s\S]*?)(?=\n## |(?![\s\S]))/im);
        // Fallback: legacy §10 anchor (only if no Companion-Specs-named heading exists).
        if (!csMatch) csMatch = prdContent.match(/^## §?10[.\s].*?\n([\s\S]*?)(?=\n## §?\d|$)/m);
        if (csMatch) {
          const section = csMatch[1];
          declaredNone = companionSpecsDeclaredNone(section);
          // Markdown table rows always start AND end with `|`. Filtering on
          // `.includes('|')` alone catches prose lines whose inline-code
          // contains pipe characters (e.g. `LOW | ELEVATED | MEDIUM | HIGH`),
          // which can spawn ghost-role agents like "Medium".
          const lines = section.split('\n').filter(l => {
            const t = l.trim();
            return t.startsWith('|') && t.endsWith('|');
          });
          // Detect table format from header row
          const headerLine = lines.find(l => !/^\|[-\s|]+\|$/.test(l));
          const headerCells = headerLine ? headerLine.split('|').map(c => c.trim().toLowerCase()).filter(c => c) : [];
          // Look up columns by header name instead of hardcoded positions
          const colSpec = 0;
          const colOwner = headerCells.findIndex(h => /owner|role|assigned/i.test(h));
          const colFile = headerCells.findIndex(h => /file|path/i.test(h));
          const colStatus = headerCells.findIndex(h => /status/i.test(h));

          for (const line of lines) {
            // Skip header and separator rows
            if (/^\|[-\s|]+\|$/.test(line)) continue;
            const cells = line.split('|').map(c => c.trim().replace(/\*+/g, '').replace(/`/g, '')).filter(c => c);
            if (cells.length < 2) continue;
            const specDesc = cells[colSpec];
            if (/^[-\s]+$/.test(specDesc) || /^spec$/i.test(specDesc)) continue; // header row
            const fileCell = colFile >= 0 && cells.length > colFile ? cells[colFile] : '';
            const statusCell = colStatus >= 0 && cells.length > colStatus ? cells[colStatus] : '';

            let roles = [];
            if (colOwner >= 0 && cells.length > colOwner) {
              // Strip parenthetical commentary BEFORE extracting roles. Owners are
              // mentioned outside parens; reviewers / references / qualifiers go
              // inside parens and must NOT be treated as authoring roles. Examples:
              //   "/ux (reviewers: /brand, /marketing)"  →  /ux only
              //   "/brand (via UX-008)"                  →  /brand only
              //   "/brand + /marketing"  (no parens)     →  /brand AND /marketing
              const ownerCell = cells[colOwner].replace(/\([^)]*\)/g, '').trim();
              roles = (ownerCell.match(/\/(\w+)/g) || []).map(r => r.slice(1));
              if (roles.length === 0) {
                roles = ownerCell.split(/[,+&]|\band\b/i).map(s => s.trim()).filter(Boolean);
              }
            }
            if (roles.length === 0) {
              // No Owner column or empty — extract role from spec ID prefix (e.g. "UX-002" → UX)
              const prefixMatch = specDesc.match(/^([A-Za-z]+)-\d/);
              if (prefixMatch) roles = [prefixMatch[1]];
            }
            if (roles.length === 0) {
              // Fallback 1: infer role from file path directory (docs/<dir>/...)
              const dirRoleMap = { adrs: 'Architect', architecture: 'Architect', brand: 'Brand', ux: 'UX', marketing: 'Marketing', qa: 'QA', security: 'Security', pm: 'PM', devops: 'DevOps' };
              const dirMatch = fileCell.match(/^docs\/([a-z]+)\//i);
              if (dirMatch && dirRoleMap[dirMatch[1].toLowerCase()]) {
                roles = [dirRoleMap[dirMatch[1].toLowerCase()]];
              }
            }
            if (roles.length === 0) {
              // Fallback 2: keyword match in spec description (e.g. "ADR", "UX spec", "Copy spec")
              const descRoleMap = [
                [/\badr\b|\barchitect/i, 'Architect'],
                [/\bux\b/i, 'UX'],
                [/\bbrand\b|\bcopy\b/i, 'Brand'],
                [/\bmarketing\b/i, 'Marketing'],
                [/\bqa\b|\bquality\b/i, 'QA'],
                [/\bsecurity\b/i, 'Security'],
                [/\bpm\b|product\s*manager/i, 'PM'],
                [/\bdevops\b/i, 'DevOps'],
              ];
              for (const [re, role] of descRoleMap) {
                if (re.test(specDesc)) { roles = [role]; break; }
              }
            }
            // Filter out non-role values (dashes, empty, pure numbers)
            roles = roles.filter(r => r.length > 0 && !/^[-—–]+$/.test(r) && !/^\d+$/.test(r));
            if (roles.length === 0) continue;

            const isPending = /pending|required/i.test(statusCell) || (colStatus < 0 && /pending|required/i.test(fileCell));
            const fileExists = fileCell && !/^[-—–]+$/.test(fileCell) ? fs.existsSync(path.join(projectRoot, fileCell)) : false;
            allSpecs.push({ desc: specDesc, roles, fileCell: /^[-—–]+$/.test(fileCell) ? '' : fileCell, isPending, fileExists });
          }
        }
      } catch (e) {
        console.log(`[workflow] Could not read PRD for companion specs: ${e.message}`);
      }

      // Exclude .pen (Pencil design) specs — these are created interactively
      // via the designer role between the review and execution workflows.
      allSpecs = allSpecs.filter(s => !(/\.pen\b/i.test(s.fileCell) || /\.pen\b/i.test(s.desc)));

      if (allSpecs.length === 0 && wf.prdPath && !fs.existsSync(path.join(projectRoot, wf.prdPath))) {
        // Not "the PM forgot §10": the file is not there to read. Say so, or the
        // owner goes looking for a missing table in a PRD that has one.
        wf.steps.companion_specs = {
          status: 'blocked',
          error: `The PRD file ${wf.prdPath} does not exist, so its §10 Companion Specs could not be read. `
            + `If the PRD was renamed, set the backlog item's prd: field to the new path and relaunch this step.`,
        };
        state.saveWorkflow(wf);
        broadcast('workflow-updated', {});
        return res.json({ workflow: wf });
      }
      if (allSpecs.length === 0 && declaredNone) {
        console.log('[workflow] §10 says "None required" — companion_specs complete');
        wf.steps.companion_specs = { status: 'completed', note: 'PRD §10: none required' };
        completeReviewWorkflow(wf);
        state.saveWorkflow(wf);
        broadcast('workflow-updated', {});
        return res.json({ workflow: wf, completed: true });
      }
      if (allSpecs.length === 0) {
        // No §10 companion specs found. This was historically a silent
        // skip-to-completed path, but that masks a PM authoring oversight:
        // the PM is supposed to always produce a §10 Companion Specs table
        // when drafting a PRD (see docs/agents/pm.md). A PRD without §10
        // either truly needs no companion specs (rare — most PRDs touch UX
        // or brand or ADRs) or the PM forgot it (common). Block on a manual
        // decision rather than complete the workflow silently.
        console.log('[workflow] No companion specs found in §10 — blocking for manual decision');
        wf.steps.companion_specs = {
          status: 'blocked',
          error: 'No §10 Companion Specs section found in the PRD. The PM should always include a Companion Specs delivery table when drafting (see docs/agents/pm.md "Own the Preparation → Execution gate"). Choose: (a) approve to skip companion_specs and complete the workflow if this PRD truly needs no companion specs; (b) send_back to PM to add the §10 table; or (c) edit the PRD manually to add §10, then relaunch this step.',
        };
        state.saveWorkflow(wf);
        return res.json({ workflow: wf });
      }

      // Build per-role task map — each spec entry includes whether it needs writing or review
      // Normalize role names case-insensitively to avoid duplicates (e.g. "UX" vs "ux")
      const roleMap = {};
      for (const spec of allSpecs) {
        for (const roleName of spec.roles) {
          const normalized = roleName.charAt(0).toUpperCase() + roleName.slice(1).toLowerCase();
          if (!roleMap[normalized]) roleMap[normalized] = [];
          roleMap[normalized].push(spec);
        }
      }

      // Safety net: drop any role that doesn't resolve to a known project role.
      // Catches spurious roles produced by a misparsed table cell (e.g. "Medium"
      // landing in the Owner column when a prose line gets misread as a table row).
      // Without this, the dashboard spawns ghost agents that have no command file
      // and waste a tmux window + an API call.
      const { findRole } = require('../config');
      for (const roleName of Object.keys(roleMap)) {
        const resolved = findRole(config, roleName) || findRole(config, roleName.replace(/_/g, ' '));
        // Allow PM (we filter it out separately below) and any role that resolves
        // in config. Drop everything else with a warning.
        const isPMRole = /^pm$/i.test(roleName) || /^product.manager$/i.test(roleName);
        if (!resolved && !isPMRole) {
          console.warn(`[workflow] companion_specs: dropping unknown role "${roleName}" — not in project config. Likely a misparsed Companion Specs table row.`);
          delete roleMap[roleName];
        }
      }

      // Skip PM in companion_specs — PM already reviewed the PRD and would race with
      // domain experts writing concurrently. The user approval gate serves as the review.
      const isPMRole = (name) => /^pm$/i.test(name) || /^product.manager$/i.test(name);

      const specAgents = Object.entries(roleMap)
        .filter(([roleName]) => !isPMRole(roleName))
        .map(([roleName, specs]) => {
        // Prefer the standalone variant when a role name exists in more than one
        // category. This step AUTHORS specs, but findRole's default order is
        // review→execution→standalone, so a project shipping both review:QA
        // (skill qa_review) and standalone:QA (skill qa) handed the spec author
        // the REVIEWER skill — whose mandated output is a PRD-review verdict
        // (`**Approved:** yes | no`). A fully delivered spec then rendered as
        // "Changes requested" in the dashboard (2026-08-23). qa_validation
        // already passes 'standalone' for the same reason.
        //
        // Roles with no standalone entry (UX, Brand, Architect, Marketing,
        // Security) fall through to the previous resolution order unchanged —
        // findRole treats preferredCategory as a preference, not a filter.
        const resolveSpecRole = (name) => require('../config').findRole(config, name, 'standalone');
        const role = resolveSpecRole(roleName) || resolveSpecRole(roleName.replace(/_/g, ' '));
        const displayName = role ? role.role : roleName;
        const skill = role ? role.skill : roleName;

        const toWrite = specs.filter(s => s.isPending && !s.fileExists);
        const toReview = specs.filter(s => !s.isPending || s.fileExists);

        let instruction = `You are ${displayName}. The PRD at ${wf.prdPath} has been reviewed and approved (possibly revised). Your job is to ensure all companion specs assigned to your role in §10 are accurate and aligned with the current PRD scope.\n\n`;

        if (toWrite.length > 0) {
          instruction += `**Write these new specs** (file does not exist yet):\n${toWrite.map((s, i) => `${i + 1}. ${s.desc}${s.fileCell ? ` → save to: ${s.fileCell}` : ''}`).join('\n')}\n\nRead the PRD carefully, then write each spec. Save to the file path shown (or the standard directory for your role if no path is listed). After writing, update the PRD's Companion Specs table to change your row's "Pending"/"Required" to "Done" and add the file path — in the SAME commit as the spec file itself. A spec is not delivered until its table row says Done.\n\n`;
        }

        if (toReview.length > 0) {
          instruction += `**Review and update these existing specs** for alignment with the revised PRD:\n${toReview.map((s, i) => `${i + 1}. ${s.desc}${s.fileCell ? ` → file: ${s.fileCell}` : ''}`).join('\n')}\n\nFor each: read the current spec file and the revised PRD. Identify any gaps or misalignments caused by scope changes. Update the spec file to match the current PRD. If no changes are needed, confirm alignment in your feedback. Either way, if your spec's row in the PRD's Companion Specs table still says "Pending"/"Required", flip it to "Done" in the same commit as your spec changes (or in its own commit if the spec needed none) — amendment rows point at files that existed before you started, so the file's existence proves nothing; the flipped row is the delivery evidence.\n\n`;
        }

        // The reporting block is not decoration: a spec author whose role doubles
        // as a PRD reviewer will otherwise fall back to its skill's mandated
        // review format, and the dashboard's verdict parser reads that literally.
        instruction += `Use the /${skill} skill. Commit any changes you make. ${COMMIT_ON_CURRENT_BRANCH}\n\n## REPORTING — THIS IS A DELIVERY, NOT A REVIEW VERDICT\n\nThis step delivers companion specs. It is not a PRD review round. Do NOT report in the PRD-review format (\`**Approved:** yes | no\`) even if your role's skill prescribes that format — the dashboard parses it as a review verdict and shows a fully delivered spec as "Changes requested".\n\nStart your feedback with this line:\n\n**All issues addressed:** yes | no\n\n\`yes\` means every spec assigned to you above is written or updated and its §10 row says Done. Answer for YOUR OWN deliverable only — not for the state of the PRD.\n\nIf you found a problem in the PRD that you cannot fix yourself, still deliver your spec, then (a) say so in the first line of \`### Summary\`, and (b) list it under \`### Action Items\` addressed to the role that owns it.`;
        instruction += awaitingOwner.blockedOnOwnerRule({ specRow: true });

        return {
          role: displayName,
          window: `spec-${roleName.slice(0, 10)}`,
          status: 'pending',
          reportFeedback: true,
          instruction,
        };
      });

      const newCount = allSpecs.filter(s => s.isPending && !s.fileExists).length;
      const reviewCount = allSpecs.length - newCount;
      console.log(`[workflow] Launching ${specAgents.length} agent(s) for companion specs: ${newCount} to write, ${reviewCount} to review`);
      wf.steps.companion_specs = { status: 'running', agents: launchWorkflowAgents(wf, specAgents, { useWorktrees: false }) };
      state.saveWorkflow(wf);
      return res.json({ workflow: wf });
    }

    if (wf.currentStep === 'companion_specs' && (action === 'approve' || action === 'skip')) {
      wf.steps.companion_specs.status = action === 'skip' ? 'skipped' : 'completed';

      // On approve: mark all spec files that now exist as Done in §10
      if (action === 'approve' && wf.prdPath) {
        updateCompanionSpecsInPrd(path.join(projectRoot, wf.prdPath));
      }

      completeReviewWorkflow(wf);
      state.saveWorkflow(wf);
      return res.json({ workflow: wf, completed: true });
    }

    return res.status(400).json({ error: `no valid transition for step=${wf.currentStep} action=${action}` });
  }

  /**
   * merge_to_main: land the run on the default branch. Async because the merge
   * runs the project's pre-merge-commit hook (see the note at mergeLock). The
   * lock holds for the whole step, so a second request gets a 409 instead of
   * racing this one's checkout, merge and cleanup.
   */
  async function mergeToMain(wf, res) {
    if (!mergeLock.acquire(wf.id)) {
      return res.status(409).json({ workflow: wf, error: `merge_to_main is already running for this workflow (since ${mergeLock.startedAt(wf.id)}). Wait for it to finish.` });
    }
    try {
      return await mergeToMainLocked(wf, res);
    } catch (e) {
      console.error('[workflow] merge_to_main error:', e);
      if (!res.headersSent) res.status(500).json({ error: e.message || 'Internal error in merge_to_main' });
    } finally {
      mergeLock.release(wf.id);
    }
  }

  /**
   * The automatic review of a merge the gate refused (gate-auto-review.js).
   * Runs after the refusal has been answered. On approval it writes the
   * acknowledgement the gate asked for, as the owner's button does, and retries
   * the merge; on a hold the merge keeps waiting, with the reviewer's reason on
   * the step. Its verdict is dropped if the owner acted on the merge meanwhile.
   */
  const gateReviewsRunning = new Set();
  async function runGateAutoReview(wfId, request, base, settings) {
    if (gateReviewsRunning.has(request.digest)) return;
    gateReviewsRunning.add(request.digest);
    let verdict;
    try {
      const current = state.loadWorkflow();
      if (!current || current.id !== wfId) return;
      console.log(`[merge-gate] ${current.input}: reviewing ${request.items.length} flagged item(s) (digest ${request.digest.slice(0, 12)}…)`);
      verdict = await gateAutoReview.review({
        projectRoot, settings, request, wf: current, base,
        unsetApiKey: !!(config.agent_defaults && config.agent_defaults.unset_api_key === true),
      });
    } finally {
      gateReviewsRunning.delete(request.digest);
    }
    if (!verdict) return;

    const wf = state.loadWorkflow();
    const step = wf && wf.steps && wf.steps.merge_to_main;
    if (!wf || wf.id !== wfId || wf.currentStep !== 'merge_to_main' || !step || step.status !== 'error'
        || !step.ackRequest || step.ackRequest.digest !== request.digest) {
      console.log(`[merge-gate] verdict for digest ${request.digest.slice(0, 12)}… dropped: the merge moved on before it came (${verdict.decision})`);
      return;
    }
    const record = {
      digest: request.digest, items: request.items, decision: verdict.decision, reason: verdict.reason,
      model: verdict.model, ...(verdict.protected ? { protected: verdict.protected } : {}), at: new Date().toISOString(),
    };
    wf.gateAutoReviews = [...(wf.gateAutoReviews || []), record];

    if (verdict.decision === 'approve') {
      const approvedBy = `automatic review (${verdict.model}): ${verdict.reason}`;
      try {
        gateAck.writeAck({ projectRoot, request: step.ackRequest, digest: request.digest, approvedBy });
      } catch (e) {
        record.decision = 'hold';
        record.reason = `The review approved, but the acknowledgement could not be written (${e.message}).`;
        step.autoReview = { status: 'held', ...record };
        state.saveWorkflow(wf);
        return;
      }
      wf.gateAcks = wf.gateAcks || [];
      wf.gateAcks.push({ digest: request.digest, items: request.items, approvedBy, auto: true, at: record.at });
      step.autoReview = { status: 'approved', ...record };
      state.saveWorkflow(wf);
      console.log(`[merge-gate] ${wf.input}: approved automatically, retrying the merge — ${verdict.reason}`);
      const quietRes = { json: () => {}, status: () => ({ json: () => {} }), headersSent: false };
      await mergeToMain(wf, quietRes);
      return;
    }
    step.autoReview = { status: 'held', ...record };
    state.saveWorkflow(wf);
    console.warn(`[merge-gate] ${wf.input}: held for the owner — ${verdict.reason}`);
  }

  // Persisted before the awaited merge: the hub shows the step as running, and
  // both auto-advance loops act only on a `pending` step, so neither fires a
  // second merge while this one runs.
  function markMergeRunning(wf, stepKey = 'merge_to_main') {
    wf.steps[stepKey] = { ...(wf.steps[stepKey] || {}), status: 'running', startedAt: new Date().toISOString() };
    delete wf.steps[stepKey].error;
    state.saveWorkflow(wf);
  }

  // The workflow was cancelled or replaced while git ran. Saving now would
  // bring it back, so report what the merge did and leave the state alone.
  function mergeOutlivedWorkflow(wf, res, mergeErr) {
    const outcome = mergeErr ? `the merge failed: ${mergeErr.message}` : 'the merge completed, but the rest of the step (status updates, branch cleanup, tagging) did not run';
    console.warn(`[workflow] ${wf.id}: workflow cancelled or replaced during its merge; ${outcome}`);
    return res.status(409).json({ error: `Workflow ${wf.id} was cancelled or replaced while its merge ran; ${outcome}.` });
  }

  async function mergeToMainLocked(wf, res) {
    // New branching strategy: the run owns wf.branch (checked out in the main dir).
    // Land it on the default branch, delete it (local + remote if pushed), remove
    // any fix worktrees, and return the checkout to the default branch so the next
    // run starts clean. Legacy runs (no wf.branch) fall through to the old logic.
    if (wf.branch) {
      const { execFileSync } = require('child_process');
      const run = (args) => execFileSync('git', args, { cwd: projectRoot, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
      const def = wf.defaultBranch || 'main';
      const runBranchExists = (() => { try { run(['rev-parse', '--verify', wf.branch]); return true; } catch { return false; } })();
      // A retry after a failed merge starts on the default branch: the failed
      // attempt aborted and checked it out. Everything below up to the merge
      // (the scans, the status flip, the docs auto-commit) belongs on the run
      // branch, as on a first attempt. Run on the default branch, the docs
      // commit became one the run branch then conflicted with (phoclub PHO-049,
      // 2026-11-16). Uncommitted changes come along, as they would have on the
      // run branch; a switch git refuses is reported instead of merging.
      if (runBranchExists && wf.branch !== def) {
        let current = '';
        try { current = run(['branch', '--show-current']); } catch {}
        if (current !== wf.branch) {
          try {
            run(['checkout', wf.branch]);
          } catch (e) {
            wf.steps.merge_to_main = { status: 'error', error: `Could not check out the run branch ${wf.branch} (you are on ${current || 'a detached HEAD'}): ${e.stderr ? String(e.stderr).trim() : e.message}. Commit or stash what is in the way, then retry the merge.` };
            state.saveWorkflow(wf);
            return res.status(500).json({ workflow: wf, error: `merge_to_main: cannot return to ${wf.branch}` });
          }
        }
      }
      // Bugfix pre-merge gates. Execution runs the LLM-URL + hygiene scans at its
      // merge_for_review step (mergeDevBranches); a bugfix run has no such step, so
      // run them here — against the fix branch's diff vs the default branch — before
      // anything mutates. The bug-fix discipline mandates a new regression test on
      // every run, exactly the file class these scans protect (a test URL hitting a
      // real LLM API already billed tokens on life-graph). Failure blocks the merge
      // with the scan's error surfaced, same as execution — operator fixes or waives
      // (@llm-url-fixture / config.hygiene.allow) and retries. Guarded to bugfix so
      // execution's path is byte-identical. A reconcile run has no
      // merge_for_review either, so it gets the same gates.
      if (wf.type === 'bugfix' || wf.type === 'reconcile') {
        const llmScan = scanTestFilesForLlmViolations(projectRoot, def);
        if (llmScan.violations.length > 0) {
          wf.steps.merge_to_main = { status: 'error', error: `${llmScan.violations.length} test file(s) on ${wf.branch} would call real LLM APIs. Fix them (or, for a file that never requests the URL, tag it @llm-url-fixture), commit, and retry the merge.\n\n${llmScan.violations.join('\n')}`, violations: llmScan.violations };
          state.saveWorkflow(wf);
          return res.status(400).json({ workflow: wf, error: `bugfix merge blocked: ${llmScan.violations.length} LLM test violation(s)`, violations: llmScan.violations });
        }
        const hygieneScan = scanSourceForTestScaffolding(projectRoot, def, config.hygiene || {});
        if (hygieneScan.violations.length > 0) {
          wf.steps.merge_to_main = { status: 'error', error: `${hygieneScan.violations.length} production source file(s) on ${wf.branch} contain test scaffolding that must not ship (env failure hooks / test seams). Remove it (or exempt via config.hygiene.allow), commit, and retry the merge.\n\n${hygieneScan.violations.join('\n')}`, violations: hygieneScan.violations, advisories: hygieneScan.advisories || [] };
          state.saveWorkflow(wf);
          return res.status(400).json({ workflow: wf, error: `bugfix merge blocked: ${hygieneScan.violations.length} hygiene violation(s)`, violations: hygieneScan.violations, advisories: hygieneScan.advisories || [] });
        }
      }
      // Apply the backlog status transition BEFORE the merge so these doc edits are
      // captured by the pre-merge docs auto-commit below and land inside the merge
      // commit — instead of being written to main post-merge and left uncommitted.
      // A reconcile run's input is its record, not a PRD, and the track's
      // document pass already rewrote project-state.md for the merge.
      if (wf.type !== 'reconcile') {
        markPrdDone(wf.input);
        advanceLinkedFeatures(wf.prdPath, 'Implemented');
      }
      // Read RAW (untrimmed) porcelain output. The `run()` helper trims the whole
      // string, which strips the leading status-column space of the FIRST line only
      // (" M path" → "M path"), shifting it one char so slice(3) drops the path's
      // first character ("docs/…" → "ocs/…") and a docs/ file is then misclassified
      // as non-docs — falsely blocking the merge on auto-committable evidence.
      let dirty = '';
      try { dirty = execFileSync('git', ['status', '--porcelain'], { cwd: projectRoot, encoding: 'utf8' }); } catch {}
      if (dirty.trim()) {
        // QA's visual-smoke regenerates evidence under docs/ on every run and often
        // leaves it uncommitted. Auto-commit docs/-only changes onto the run branch
        // (they're part of the PRD and land as a reviewable merge commit). But BLOCK
        // if anything OUTSIDE docs/ is uncommitted — that's un-reviewed source the
        // agent should have committed; silently merging it would bypass QA/review.
        // Porcelain v1: cols 0-1 = XY status, col 2 = space, col 3+ = path.
        const entries = dirty.split('\n').filter(Boolean).map(l => {
          const status = l.slice(0, 2);
          let p = l.slice(3).replace(/^"|"$/g, '');
          if (p.includes(' -> ')) p = p.split(' -> ').pop();
          return { status, path: p };
        });
        const nonDocs = entries.filter(e => !e.path.startsWith('docs/')).map(e => e.path);
        if (nonDocs.length > 0) {
          wf.steps.merge_to_main = { status: 'error', error: `Working tree (${wf.branch}) has uncommitted non-docs changes that must be committed/reviewed first: ${nonDocs.slice(0, 8).join(', ')}${nonDocs.length > 8 ? ` (+${nonDocs.length - 8} more)` : ''}. Commit or stash, then retry the merge.` };
          state.saveWorkflow(wf);
          return res.status(500).json({ workflow: wf, error: `merge_to_main: uncommitted non-docs changes on ${wf.branch}`, uncommitted: nonDocs });
        }
        // Cross-PRD evidence churn: QA's visual smoke re-renders evidence for OTHER PRDs
        // (PDFs/PNGs drift byte-wise even when visually identical). That evidence belongs
        // to the other PRD, not this run — revert tracked drift rather than sweeping it
        // into this merge. Only the CURRENT PRD's pr-evidence dir is auto-committed below.
        // (Untracked foreign evidence is left alone — deleting it is too aggressive; it is
        // rare and falls through to the commit.)
        const prdBase = (wf.prdPath || '').replace(/^.*\//, '').replace(/\.md$/, '');
        const currentEvidenceDir = prdBase ? `docs/pr-evidence/${prdBase}/` : null;
        const foreignTracked = entries.filter(e =>
          e.path.startsWith('docs/pr-evidence/') &&
          (!currentEvidenceDir || !e.path.startsWith(currentEvidenceDir)) &&
          !e.status.includes('?')).map(e => e.path);
        if (foreignTracked.length > 0) {
          try {
            run(['checkout', '--', ...foreignTracked]);
            console.log(`[workflow] merge_to_main: reverted ${foreignTracked.length} cross-PRD evidence drift file(s) not under ${currentEvidenceDir}`);
          } catch (e) {
            console.error(`[workflow] merge_to_main: failed to revert cross-PRD evidence drift: ${e.message}`);
          }
        }
        // Whatever is still dirty under docs/ is this PRD's own work — auto-commit it.
        let remaining = '';
        try { remaining = execFileSync('git', ['status', '--porcelain'], { cwd: projectRoot, encoding: 'utf8' }); } catch {}
        if (remaining.trim()) {
          try {
            run(['add', '-A', '--', 'docs']);
            run(['commit', '-m', `chore(${wf.input}): commit workflow docs/evidence before merge`]);
            console.log(`[workflow] merge_to_main: auto-committed docs/evidence on ${wf.branch}`);
          } catch (e) {
            wf.steps.merge_to_main = { status: 'error', error: `Failed to auto-commit docs/evidence on ${wf.branch}: ${e.message}` };
            state.saveWorkflow(wf);
            return res.status(500).json({ workflow: wf, error: `merge_to_main: docs auto-commit failed: ${e.message}` });
          }
        }
      }
      markMergeRunning(wf);
      let mergeErr = null;
      try {
        run(['checkout', def]);
        if (runBranchExists && wf.branch !== def) {
          await gitMergeNoFf(projectRoot, wf.branch, `Merge ${wf.branch}: ${wf.input}`);
        }
      } catch (e) {
        mergeErr = e;
        try { run(['merge', '--abort']); } catch {}
        try { run(['checkout', def]); } catch {}
      }
      const fresh = reloadAfterMerge(wf);
      if (!fresh) return mergeOutlivedWorkflow(wf, res, mergeErr);
      wf = fresh;
      if (mergeErr) {
        const failed = `Failed to merge ${wf.branch} into ${def}: ${mergeErr.message}.`;
        // A gate refusal the run branch can fix goes to a fix round, and the
        // merge is retried when it reports (lib/merge-gate-fix.js).
        let decision = mergeGateFix.mergeFixDecision(wf, mergeErr.message, { lean: lean.isLean(wf) });
        if (decision.fix) {
          try { run(['checkout', wf.branch]); } catch (e) {
            decision = { fix: false, reason: `could not check out ${wf.branch} for a fix round: ${e.stderr ? String(e.stderr).trim() : e.message}` };
          }
        }
        if (decision.fix) {
          const max = mergeGateFix.MAX_MERGE_FIX_ROUNDS;
          wf.mergeFixRounds = decision.round;
          wf.steps.merge_to_main = { status: 'error', error: `${failed} Fix round ${decision.round} of ${max} started on ${wf.branch}; the merge is retried when it reports.`, mergeFixRound: decision.round };
          wf.fixSource = 'merge_to_main';
          wf.returnTo = null; // fixReturnStep would prefer it over fixSource
          wf.mergeGateOutput = mergeGateFix.gateOutputTail(mergeErr.message);
          // These rounds have their own cap; they do not spend the review loop's.
          restartCapBudget(wf);
          console.warn(`[workflow] merge_to_main: the gate refused ${wf.branch}; fix round ${decision.round} of ${max}`);
          launchLeanFix(wf, wf.mergeGateOutput, null, { name: 'Fix what the merge gate refused' });
          return res.json({ workflow: state.loadWorkflow() || wf, mergeFixRound: decision.round });
        }
        // A refusal that waits on the owner's acknowledgement keeps what it asks
        // for, so the hub, or an agent relaying the owner's approval, can give
        // it through acknowledge_gate (lib/gate-ack.js).
        const ackRequest = gateAck.parseAckRequest(mergeErr.message);
        wf.steps.merge_to_main = {
          status: 'error',
          error: `${failed} Resolve manually (you are on ${def}; the run branch ${wf.branch} is intact). No automatic fix round: ${decision.reason}.`,
          ...(ackRequest ? { ackRequest } : {}),
        };
        // An automatic review may acknowledge it for the owner (gate-auto-review.js).
        // A digest it already reviewed keeps that verdict: retrying a held merge
        // does not ask again until the change, and so the digest, changes.
        const autoSettings = ackRequest && gateAutoReview.resolveConfig(config);
        if (autoSettings) {
          const prior = (wf.gateAutoReviews || []).find((r) => r.digest === ackRequest.digest);
          if (prior) {
            wf.steps.merge_to_main.autoReview = { status: prior.decision === 'approve' ? 'approved' : 'held', ...prior };
          } else {
            wf.steps.merge_to_main.autoReview = { status: 'running', digest: ackRequest.digest, startedAt: new Date().toISOString() };
            setImmediate(() => {
              runGateAutoReview(wf.id, ackRequest, def, autoSettings).catch((e) => console.error('[merge-gate] auto-review failed:', e));
            });
          }
        }
        state.saveWorkflow(wf);
        return res.status(500).json({ workflow: wf, error: `merge_to_main failed: ${mergeErr.message}` });
      }
      wf.steps.merge_to_main = { status: 'completed' };
      // markPrdDone + advanceLinkedFeatures already ran pre-merge → included in the merge commit.
      // Bugfix: the fixed Bug is still 'Fixing' (a bug has no PRD link, so the
      // markPrdDone/advanceLinkedFeatures item-lifecycle above are no-ops for it).
      // Flip it Fixing → Done and stamp the merge commit sha into `fixed_in`, then
      // commit that doc change on the default branch so the tree stays clean.
      if (wf.type === 'bugfix' && wf.itemId) {
        try {
          const mergeSha = run(['rev-parse', 'HEAD']);
          setBugItemStatus(wf.itemId, 'Done', { fixed_in: mergeSha });
          commitWorkflowDocs(`docs(${wf.itemId}): mark Done (fixed_in ${mergeSha.slice(0, 7)})`);
        } catch (e) { console.error(`[bugfix] finalize ${wf.itemId} → Done failed:`, e.message); }
      }
      // Reconcile: the record is Done and the track is merged, which lifts its
      // id floor. The incoming (renumbered) branch has served its purpose; the
      // pin and the source checkout stay (owner decision: never clean the source).
      if (wf.type === 'reconcile' && wf.itemId) {
        try {
          const mergeSha = run(['rev-parse', 'HEAD']);
          setBugItemStatus(wf.itemId, 'Done');
          commitWorkflowDocs(`docs(${wf.itemId}): reconcile merged (${mergeSha.slice(0, 7)})`);
          const tracksLib = require('../reconcile-track');
          const t = tracksLib.loadTrack(projectRoot, wf.reconcileId || wf.itemId);
          if (t) {
            tracksLib.saveTrack(projectRoot, {
              ...t, status: tracksLib.MERGED, mergedAt: new Date().toISOString(), mergeCommit: mergeSha,
              currentStep: 'ready', steps: { ...t.steps, ready: { ...(t.steps.ready || {}), status: 'done', completedAt: new Date().toISOString(), workflowId: wf.id } },
            });
          }
          try { run(['branch', '-D', `${wf.branch}-incoming`]); } catch { /* none */ }
        } catch (e) { console.error(`[reconcile] finalize ${wf.itemId} failed:`, e.message); }
      }
      // cleanupBranches removes fix worktrees + deletes wf.reviewBranch (= wf.branch) locally.
      try { cleanupBranches(wf); } catch (e) { console.error('[workflow] cleanupBranches:', e.message); }
      // Delete the remote copy too, if the run branch was ever pushed.
      if (runBranchExists && wf.branch !== def) {
        try { run(['push', 'origin', '--delete', wf.branch]); } catch (_) { /* not pushed / no remote — fine */ }
      }
      tagAndPush(wf);
      wf.currentStep = 'capture_learnings';
      state.saveWorkflow(wf);
      broadcast('worktrees-updated', {});
      return res.json({ workflow: wf, needsAdvance: true });
    }

    const reviewBranch = wf.reviewBranch;
    // Check if review branch actually exists — it may not if tasks ran without worktrees
    let branchExists = false;
    if (reviewBranch) {
      try {
        const { execFileSync } = require('child_process');
        execFileSync('git', ['rev-parse', '--verify', reviewBranch], { cwd: projectRoot, stdio: ['pipe', 'pipe', 'pipe'] });
        branchExists = true;
      } catch {} // branch doesn't exist
    }
    if (!reviewBranch || !branchExists) {
      // No review branch — execution didn't use the worktree+review-branch flow
      // (monolithic / iOS runs commit directly in the main checkout). This used
      // to ASSUME "code already on main" and skip. But if execution committed
      // onto a feature branch in the main checkout (e.g. feat/faz-NNN) and left
      // it checked out, the work was stranded off main and never pushed — the
      // CI/CD tab then showed nothing to deploy. Verify the actual checkout and,
      // if it's on a non-default branch, land that branch onto the default
      // branch before tagging/pushing.
      const { execFileSync } = require('child_process');
      const run = (args) => execFileSync('git', args, { cwd: projectRoot, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
      let defaultBranch = 'main';
      try { defaultBranch = (run(['rev-parse', '--abbrev-ref', 'origin/HEAD']) || '').replace(/^origin\//, '') || 'main'; } catch {}
      let current = '';
      try { current = run(['branch', '--show-current']); } catch {}

      if (current && current !== defaultBranch) {
        // Refuse on a dirty tree — never carry or drop uncommitted work.
        let dirty = '';
        try { dirty = run(['status', '--porcelain']); } catch {}
        if (dirty) {
          wf.steps.merge_to_main = { status: 'error', error: `Working tree on ${current} has uncommitted changes; cannot land it on ${defaultBranch}. Commit or stash, then retry.` };
          state.saveWorkflow(wf);
          return res.status(500).json({ workflow: wf, error: `merge_to_main: uncommitted changes on ${current}` });
        }
        markMergeRunning(wf);
        let mergeErr = null;
        try {
          run(['checkout', defaultBranch]);
          await gitMergeNoFf(projectRoot, current, `Merge ${current}: ${wf.input}`);
          try { run(['branch', '-d', current]); } catch {}
          console.log(`[workflow] merge_to_main: landed ${current} onto ${defaultBranch}`);
        } catch (e) {
          mergeErr = e;
          try { run(['merge', '--abort']); } catch {}
        }
        const fresh = reloadAfterMerge(wf);
        if (!fresh) return mergeOutlivedWorkflow(wf, res, mergeErr);
        wf = fresh;
        if (mergeErr) {
          wf.steps.merge_to_main = { status: 'error', error: `Failed to merge ${current} into ${defaultBranch}: ${mergeErr.message}. Resolve manually.` };
          state.saveWorkflow(wf);
          return res.status(500).json({ workflow: wf, error: `merge_to_main failed: ${mergeErr.message}` });
        }
      } else {
        console.log(`[workflow] merge_to_main: on ${defaultBranch}, code already in place`);
      }

      wf.steps.merge_to_main = { status: 'completed' };
      markPrdDone(wf.input);
      advanceLinkedFeatures(wf.prdPath, 'Implemented');
      commitWorkflowDocs(`docs(${wf.input.replace(/\s+/g, '-')}): mark Implemented in backlog`);
      tagAndPush(wf);
      wf.currentStep = 'capture_learnings';
      state.saveWorkflow(wf);
      return res.json({ workflow: wf, needsAdvance: true });
    }
    markMergeRunning(wf);
    let mergeErr = null;
    try {
      await gitMergeNoFf(projectRoot, reviewBranch, `Merge ${reviewBranch}: ${wf.input}`);
    } catch (e) { mergeErr = e; }
    const fresh = reloadAfterMerge(wf);
    if (!fresh) return mergeOutlivedWorkflow(wf, res, mergeErr);
    wf = fresh;
    try {
      // Legacy path: a failed merge is left in place for manual resolution.
      if (mergeErr) throw mergeErr;
      wf.steps.merge_to_main = { status: 'completed' };
      markPrdDone(wf.input);
      advanceLinkedFeatures(wf.prdPath, 'Implemented');
      commitWorkflowDocs(`docs(${wf.input.replace(/\s+/g, '-')}): mark Implemented in backlog`);
      // Safe to clean up branches now — they're merged
      cleanupBranches(wf);
      tagAndPush(wf);
      wf.currentStep = 'capture_learnings';
      state.saveWorkflow(wf);
      broadcast('worktrees-updated', {});
      return res.json({ workflow: wf, needsAdvance: true });
    } catch (e) {
      wf.steps.merge_to_main = { status: 'error', error: e.message };
      state.saveWorkflow(wf);
      return res.status(500).json({ workflow: wf, error: `Merge to main failed: ${e.message}. Resolve manually.` });
    }
  }

  // --- Execution workflow ---
  function handleExecutionAdvance(wf, action, notes, res, body = {}) {
    const prdId = wf.input.replace(/\s+/g, '-');

    // ── File review findings as backlog items (step-agnostic side action) ──
    // Runs alongside any review step without advancing the workflow — the owner
    // still separately approves / sends back the step. See launchFindingsProposal.
    if (action === 'propose_findings') {
      const sourceStep = body.sourceStep || wf.currentStep;
      launchFindingsProposal(wf, sourceStep, body.note || notes || null);
      return res.json({ workflow: wf });
    }
    // ── Leaving the fix-loop round cap ────────────────────────────────────────
    // The execution flow PARKS a run here (two sites in the fix_execution
    // handler) but had no transition out of it: only handleReviewAdvance
    // implemented one, and it routes to `reviewing`/`companion_specs`, steps
    // that do not exist in an execution run. So an execution workflow that hit
    // the cap was stuck — every action answered "no valid transition for
    // step=review_cap_reached" (fazon PRD-105, 2026-08-09: eight rounds against
    // a blocking finding no agent could ever clear, then no way forward).
    //
    // `approve` re-enters the source review step's own approve path rather than
    // duplicating its routing, so wherever an approved code_review goes
    // (coverage_matrix, or qa_validation) it goes from here too, and keeps going
    // there if that routing changes.
    if (wf.currentStep === 'review_cap_reached') {
      const rounds = (wf.steps.review_cap_reached && wf.steps.review_cap_reached.rounds) || wf.round;
      const source = wf.fixSource || wf.returnTo || 'code_review';
      // Continue = exactly where the fix loop was going: a fix round just
      // finished, so the next step is the review that raised the findings, on
      // the new code. Approving used to skip that review and continue past the
      // source step — merging a fix round nobody had reviewed, with the
      // source's open findings silently accepted (launch-studio LS-166,
      // 2026-09-29: an open BLOCKING final_review finding went to merge).
      // `another_round` is the older name for the same thing.
      if (action === 'approve' || action === 'another_round') {
        wf.steps.review_cap_reached.status = 'skipped';
        restartCapBudget(wf);
        // Past the cap the next agent is QA itself: notes are for that round.
        if (source === 'qa_validation') qaOwnerNotes.stash(wf, body.qaNotes || notes, { source: 'review cap' });
        wf.currentStep = source;
        wf.steps[source] = { status: 'pending', agents: [] };
        state.saveWorkflow(wf);
        return res.json({ workflow: wf, needsAdvance: true });
      }
      // Accepting the open findings without another review is a separate,
      // explicit choice — never what a plain approve does.
      if (action === 'skip') {
        wf.steps.review_cap_reached.status = 'skipped';
        // Accepting closes this loop. The reviews after it (ac_verification,
        // security, final review) get a budget of their own: without this the
        // next one to find anything had a single fix round before the cap
        // fired again, on a loop the owner had just accepted (launch-studio
        // LS-277, 2026-11-23: accepted at round 6, back at the cap at round 7).
        restartCapBudget(wf);
        wf.capOverrides = wf.capOverrides || [];
        wf.capOverrides.push({
          step: source, rounds, at: new Date().toISOString(),
          reason: body.overrideReason || notes || null,
        });
        wf.currentStep = source;
        state.saveWorkflow(wf);
        // Approving the cap IS the operator's decision to accept what the source
        // step still flags. Say so to the delegated approve: qa_validation's
        // strict gate otherwise re-reads the round's failing counts, refuses,
        // and leaves the workflow parked on a completed qa_validation step —
        // which the auto-advance tick then evaluates from that same stale
        // report and routes back into fix_plan. The planner receives findings
        // it has already seen fixed and either invents "prove it" tasks or,
        // honestly, returns none (fazon, 2026-09-22: two rounds burnt this way
        // before the 0-task gate stopped it).
        const capBody = {
          ...body, override: true,
          note: body.note || body.overrideReason || notes || `accepted the outstanding ${source} findings at the round cap (round ${rounds})`,
        };
        return handleExecutionAdvance(wf, 'approve', notes, res, capBody);
      }
      return res.status(400).json({
        error: `The ${source} fix loop reached its round cap at round ${rounds}. `
          + `Continue (approve) to review the latest fixes and keep going, or skip to accept the outstanding findings and move on `
          + `(the override is recorded on wf.capOverrides).`,
      });
    }

    if (action === 'discard_findings') {
      try { fs.rmSync(FINDINGS_PROPOSAL_DIR, { recursive: true, force: true }); } catch (_) {}
      delete wf.findingsProposal;
      state.saveWorkflow(wf);
      return res.json({ workflow: wf });
    }
    if (action === 'commit_findings') {
      const proposal = readFindingsProposal();
      if (!proposal) return res.status(400).json({ error: 'No staged findings proposal to commit (the file-findings agent has not produced a manifest yet).' });
      // body.items is the owner's approved/edited selection: [{ tempId, title?, type?, release? }].
      // Absent → file the proposal as-is. Each entry maps to a staged item by tempId; owner
      // edits to title/type/release override the manifest; unlisted tempIds are dropped.
      const byTemp = Object.fromEntries(proposal.items.map(it => [it.tempId, it]));
      const selection = Array.isArray(body.items) && body.items.length
        ? body.items.map(sel => {
            const base = byTemp[sel.tempId];
            if (!base) return null;
            return { ...base, prefix: proposal.prefix, title: sel.title || base.title, type: sel.type || base.type, release: sel.release || base.release, body: sel.body || base.body };
          }).filter(Boolean)
        : proposal.items.map(it => ({ ...it, prefix: proposal.prefix }));
      const result = commitFindingsItems(selection);
      if (result.error && result.filed.length === 0) return res.status(500).json({ error: result.error });
      try { fs.rmSync(FINDINGS_PROPOSAL_DIR, { recursive: true, force: true }); } catch (_) {}
      if (wf.findingsProposal) { wf.findingsProposal.status = 'filed'; wf.findingsProposal.filed = result.filed; }
      state.saveWorkflow(wf);
      return res.json({ workflow: wf, filed: result.filed, warning: result.error || undefined });
    }

    if (wf.currentStep === 'qa_tests' && wf.steps.qa_tests.status === 'pending') {
      // qa_tests WRITES + commits pre-implementation tests (the approve gate below hard-
      // requires committed test files). So resolve the test-WRITING QA (skill: qa) — NOT the
      // `qa_review` reviewer, which only emits a verdict and commits nothing. Dual-QA presets
      // ship both `qa` and `qa_review` under role "QA"; findRole('QA','review') used to pick
      // the reviewer, which left the gate with no tests and stalled the run (example-app PRD-028,
      // 2026-06-07). Prefer a role whose skill is exactly `qa`; fall back to the `qa` skill.
      const qaRole = require('../config').getAllRoles(config).find(r => (r.skill || '').toLowerCase() === 'qa');
      const skill = qaRole ? qaRole.skill : 'qa';

      // Scan project's existing test infrastructure to give QA context
      let testInventory = '';
      try {
        const { execFileSync } = require('child_process');
        // Find existing test files. Not inside worktrees under the project
        // (Claude Code's .claude/worktrees, the engine's own .worktrees): they
        // are other checkouts of the same tests, and a stale one filled the
        // whole sample QA was shown (phoclub, 2026-12-03).
        const existingTests = execFileSync('find', ['.', '-type', 'f', '(', '-name', '*.test.*', '-o', '-name', '*.spec.*', ')', '-not', '-path', '*/node_modules/*', '-not', '-path', '*/.next/*', '-not', '-path', '*/.claude/worktrees/*', '-not', '-path', '*/.worktrees/*'], {
          cwd: projectRoot, encoding: 'utf8', timeout: 10000,
        }).trim();
        const testFileList = existingTests ? existingTests.split('\n').filter(f => f.trim()) : [];

        if (testFileList.length > 0) {
          // Detect test frameworks
          const pkgJsonPath = path.join(projectRoot, 'package.json');
          let frameworks = [];
          try {
            const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
            const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };
            if (allDeps.vitest) frameworks.push('vitest');
            if (allDeps.jest) frameworks.push('jest');
            if (allDeps['@playwright/test']) frameworks.push('playwright (E2E)');
            if (allDeps.supertest) frameworks.push('supertest');
          } catch (_) {}

          // Categorize existing tests
          const unitTests = testFileList.filter(f => /\.test\.(ts|js|tsx|jsx|mjs|cjs|mts|cts)$/.test(f));
          const specTests = testFileList.filter(f => /\.spec\.(ts|js|tsx|jsx)$/.test(f));

          testInventory = `\n\n## EXISTING TEST INFRASTRUCTURE — READ THIS FIRST

This project already has ${testFileList.length} test files. Follow the established patterns.

**Frameworks:** ${frameworks.join(', ') || 'unknown — check package.json'}
**Unit tests (*.test.*):** ${unitTests.length} files
**Spec tests (*.spec.*):** ${specTests.length} files

**Existing test files:**
${testFileList.slice(0, 30).map(f => `- ${f}`).join('\n')}${testFileList.length > 30 ? `\n... and ${testFileList.length - 30} more` : ''}

**RULES based on existing infrastructure:**
- Write new unit tests using the SAME framework and conventions as existing *.test.* files
- Write E2E tests as *.spec.* files using Playwright, following existing .spec.* conventions
- Do NOT duplicate coverage — if an AC is already tested in an existing file, skip it
- Place new test files next to the code they test, following the existing directory structure`;
        }
      } catch (e) {
        console.log(`[workflow] test inventory scan failed: ${e.message}`);
      }

      const prdId = wf.input.replace(/\s+/g, '-');
      const qaBranch = `qa-tests-${prdId}`;
      // iOS QA runtime is dominated by simulator time (a cold boot is the expensive
      // part). With the test-count cap removed, keep cost down by test DESIGN:
      // unit-first + batch UI scenarios. Only injected for iOS/simulator projects.
      const qaIosGuidance = (config.simulator && config.simulator.destination)
        ? `\n\n## iOS TEST DESIGN — KEEP SIMULATOR COST DOWN\n\nSimulator time dominates iOS QA runtime, and a **cold-simulator boot is the expensive part**. Design the tests you write to minimize it:\n- **Prefer unit tests (XCTest, no UI).** Logic, rules, math, formatting, validation, integrity checks, and string/golden assertions all run in the test bundle with no app launch or simulator interaction. Route every cell you can to unit level — most variant cells qualify.\n- **Reserve XCUITests for genuine end-to-end UI flows.** When you must write one, BATCH related scenarios into a single test that launches the app once and asserts multiple cells — do NOT write one cold app-launch per assertion, and do NOT reset or re-boot the simulator per test. Fewer, fatter UI tests amortize the boot cost.`
        : '';
      // A maintained repo map cuts the exploration fan-out agents otherwise
      // spend re-deriving the same component/test-infrastructure facts each run.
      const qaArchNote = fs.existsSync(path.join(projectRoot, 'ARCHITECTURE.md'))
        ? `\nBefore exploring the codebase, read ARCHITECTURE.md at the repo root — the maintained component map, guardrails, and test-infrastructure notes. Don't re-derive what it already tells you.\n`
        : '';
      // An owned run: QA writes the acceptance tests into the suite it owns
      // (owned-execution.js), with the same paid-endpoint rule as below.
      const ownedQaInstruction = owned.isOwned(wf)
        ? owned.ownedQaTestsInstruction({
          prdPath: wf.prdPath, skill, archNote: qaArchNote, testInventory, iosGuidance: qaIosGuidance,
          paidEndpointNote: `\n- **A test file that names a paid endpoint (${PAID_LLM_ENDPOINTS.source.split('|').map(h => h.replace(/\\\./g, '.')).join(', ')}) without requesting it** (asserted on a stubbed fetch's call args, asserted as rejected by a guard, or used as a source-scan pattern) needs an \`@llm-url-fixture\` comment at the top saying which. Without it the approve gate refuses the whole step.`,
        })
        : null;
      const qaAgent = [{
        role: 'QA', window: 'qa-tests', status: 'pending', reportFeedback: true,
        branch: qaBranch,
        instruction: ownedQaInstruction || `You are QA. Write test cases for the PRD. This runs BEFORE implementation — do NOT run the tests.

PRD path: ${wf.prdPath}
Use the /${skill} skill.
${qaArchNote}${testInventory}

## YOUR TASK — ENUMERATE THE MATRIX, THEN COVER EVERY CELL

This is test-DRIVEN development: the tests you write here define the coverage contract the implementation must satisfy. **Enumerate the full acceptance-criteria × variant matrix from the SPEC first, then write a test for every relevant cell** — do not just cover the happy path of each AC.

1. Read the PRD completely, plus its data model / companion specs (ADRs, API contracts, copy specs). Extract every acceptance criterion (AC-N / US-N.M).
2. For each AC, enumerate the VARIANT AXES the spec makes relevant:
   - **Entity / type variants** — every entity class or type the AC applies to, not just the common one.
   - **State variants** — each state an entity can be in when the AC fires.
   - **Direction / toggle variants** — BOTH directions of every toggle/transition, plus re-entrancy.
   - **Payload shapes** — empty / single-field / multi-field / **invalid**.
3. Check existing test files — skip cells already covered; do NOT duplicate.
4. Write a test for EVERY uncovered relevant cell. **Negative / rejection cells must assert rejection** (error thrown, non-2xx, field absent from output) — a test that only asserts the happy path does NOT cover the invalid cell (a handler that silently drops bad input and returns success would pass it).
5. Commit your test files.
6. Report the coverage matrix (format below).

Do NOT run the tests. The feature is not implemented yet — running them would waste time, and red/failing tests are expected (that's TDD). Just write and commit.

## NO TEST-COUNT CAP — THE MATRIX IS THE BOUND, KEEP TESTS CHEAP

There is **no cap** on the number of tests — write exactly as many as the matrix requires: one per relevant cell, and no more. Only enumerate cells the spec makes real — skip anything in the PRD's "Out of scope" section and variants the data model doesn't allow. Control total COST by picking the cheapest level that covers each cell (below), not by writing fewer tests.

## TEST LEVEL — USE THE SIMPLEST LEVEL THAT WORKS

Unit test is the DEFAULT. Only escalate to integration when unit testing is impossible.

- **Unit test** — test a function/module directly. Import it, call it, assert the result. Use this for: validation logic, data transforms, state machines, parsing, formatting, business rules, utility functions. If the AC says "validate X returns error for Y" — that's a unit test of the validation function, NOT an HTTP test.
- **Integration test** — test multiple modules working together through an API endpoint. Use ONLY when the AC specifically requires verifying the HTTP layer (status codes, headers, auth middleware, request routing). If you can test the same logic by importing the handler/function directly, use a unit test instead.

DO NOT write integration/HTTP tests for:
- Input validation (test the validator function directly)
- Business logic (test the service/module directly)
- Data formatting (test the formatter directly)
- Error messages (test the function that generates them)${qaIosGuidance}

## WHAT NOT TO TEST — CRITICAL

- **No LLM/AI API tests** — no real calls (costs money), no mocked calls (proves nothing). Mark LLM-dependent cells as MANUAL.
- **A test file that names a paid endpoint (${PAID_LLM_ENDPOINTS.source.split('|').map(h => h.replace(/\\\./g, '.')).join(', ')}) without requesting it** — asserted on a stubbed fetch's call args, asserted as REJECTED by a guard, or used as a source-scan pattern — needs an \`@llm-url-fixture\` comment at the top saying which. Without it the approve gate refuses the whole step.
- **No E2E / browser tests** — the CI gate will reject them (this is web/Playwright; iOS XCUITests are covered by the iOS guidance above where present).
- **No trivial tests** — "renders without error", "exports exist", etc.
- ${suiteGuardrail.BUILD_RULE}

## FEEDBACK FORMAT

**Approved:** yes
**Test files:** list of files created

### Coverage Matrix
| AC | Variant (axis: value) | Level | Test (file:name) or status |
|----|-----------------------|-------|----------------------------|
| AC-1 | entity: template-page | unit | pages.test:reprocesses_template |
| AC-1 | payload: invalid | unit | pages.test:rejects_invalid_field |
| AC-2 | (single) | integration | api.test:delete_requires_owner |
| AC-3 | (LLM output quality) | MANUAL | requires real LLM output |
| AC-4 | (single) | EXISTING | already covered by foo.test.ts |

### Summary
[N tests across M cells; N MANUAL, N already covered. Call out any relevant cell you could NOT cover and why.]

Report **Approved: yes** once every relevant cell has a test (or a justified MANUAL / EXISTING / out-of-scope). Note remaining gaps explicitly — the advisory coverage_matrix check after implementation will surface anything missed.`,
      }];
      // QA can be the first to find that the build waits on the owner (an
      // unapproved design, an open choice): ask, rather than report a bare
      // `Approved: no` the hub shows as "Changes requested".
      qaAgent[0].instruction += awaitingOwner.blockedOnOwnerRule();
      // In an owned run QA writes the acceptance tests on the review group's
      // agent, the same one that validates: the tests and the review come from
      // the suite's owner, not from the builder's model.
      wf.steps.qa_tests = { status: 'running', agents: launchWorkflowAgents(wf, qaAgent, { useWorktrees: true, ...(owned.isOwned(wf) ? { settingsStep: 'qa_validation' } : {}) }) };
      state.saveWorkflow(wf);
      return res.json({ workflow: wf });
    }

    // qa_tests SKIP — owner escape hatch for a PRD that genuinely needs no pre-implementation
    // tests (e.g. pure config / docs / infra). Bypasses the committed-tests gate and goes
    // straight to planning; best-effort cleanup of the QA worktree (any uncommitted scaffold
    // is discarded — that's the point of skipping). Never reached by auto-advance (manual only).
    if (wf.currentStep === 'qa_tests' && action === 'skip') {
      const qaBranchName = ((wf.steps.qa_tests.agents || [])[0] || {}).branch;
      if (qaBranchName) { try { gitOps.removeWorktree(qaBranchName); } catch (_) {} }
      wf.steps.qa_tests.status = 'skipped';
      wf.currentStep = 'planning';
      if (!wf.steps.planning) wf.steps.planning = { status: 'pending', agents: [] };
      state.saveWorkflow(wf);
      return res.json({ workflow: wf, needsAdvance: true });
    }

    if (wf.currentStep === 'qa_tests' && action === 'approve') {
      // GATE: validate test case quality by scanning committed files
      const qaAgents = wf.steps.qa_tests.agents || [];
      const qaFeedback = qaAgents.map(a => a.feedback || '').join('\n');
      const qaTestsOverride = body.override === true;

      if (!qaFeedback.trim()) {
        return res.status(400).json({
          error: 'Cannot approve: QA agent has not reported feedback yet.',
        });
      }

      // --- Mechanical file scan: find new/modified test files and check for violations ---
      const violations = [];
      const warnings = [];
      // Scan in QA worktree if it exists, otherwise main
      const qaAgent0ForScan = (wf.steps.qa_tests.agents || [])[0];
      const qaScanBranch = qaAgent0ForScan?.branch;
      const qaScanCwd = qaScanBranch ? path.join(worktreesPath, qaScanBranch) : projectRoot;
      const scanCwd = fs.existsSync(qaScanCwd) ? qaScanCwd : projectRoot;
      try {
        // Get files changed since workflow started (new test files by QA)
        const { execFileSync } = require('child_process');
        const diffOutput = execFileSync('git', ['diff', '--name-only', 'main...HEAD'], {
          cwd: scanCwd, encoding: 'utf8', timeout: 10000,
        }).trim();
        // Also check unstaged new files
        const untrackedOutput = execFileSync('git', ['ls-files', '--others', '--exclude-standard'], {
          cwd: scanCwd, encoding: 'utf8', timeout: 10000,
        }).trim();

        const allFiles = [...new Set([...diffOutput.split('\n'), ...untrackedOutput.split('\n')])].filter(f => f.trim());
        // Recognize test files across the languages we run agent workflows in.
        // The scan exists to prove QA actually committed tests before approval —
        // restricting to JS/TS broke iOS / Android / native projects that legitimately
        // commit Swift / Kotlin / Java / Python / Go / Rust tests.
        const testFiles = allFiles.filter(f =>
          /\.(test|spec)\.(ts|js|tsx|jsx|mjs|cjs|mts|cts)$/.test(f) ||  // JS/TS — .test.ts, .spec.tsx, etc.
          /Tests?\.swift$/.test(f) ||                                    // Swift — FooTests.swift (Apple)
          /Tests?\.(kt|kts|java)$/.test(f) ||                            // Kotlin / Java — FooTest.kt
          /(?:^|\/)test_[^/]+\.py$/.test(f) ||                           // Python pytest — test_foo.py
          /_test\.py$/.test(f) ||                                        // Python unittest — foo_test.py
          /_test\.go$/.test(f) ||                                        // Go — foo_test.go
          /(?:^|\/)tests\/.+\.rs$/.test(f)                               // Rust — tests/*.rs
        );

        if (testFiles.length === 0 && !qaTestsOverride) {
          return res.status(400).json({
            error: 'Cannot approve: no test files found in recent commits or working tree. QA must commit test files before approval. If this PRD is legitimately test-free (pure infra/ops/config with an all-MANUAL coverage matrix, e.g. R2 bucket versioning), the QA agent should say so in its feedback and you can bypass this specific approval with {"action":"approve","override":true}.',
          });
        }
        if (testFiles.length === 0 && qaTestsOverride) {
          console.log(`[workflow] qa_tests operator override: approving with no committed test files (round=${wf.round})`);
          wf.steps.qa_tests.overrides = (wf.steps.qa_tests.overrides || []).concat({
            at: new Date().toISOString(), reason: body.note || 'operator override: legitimately test-free PRD (all-MANUAL matrix)',
          });
        }

        // Reuse the shared LLM violation scan (same helper the merge_for_review
        // gate uses, so both checkpoints enforce identical rules).
        const llmScan = scanTestFilesForLlmViolations(scanCwd, 'main');
        for (const v of llmScan.violations) violations.push(v);

        // Scan each test file for qa_tests-specific warnings
        for (const relPath of testFiles) {
          const fullPath = path.join(scanCwd, relPath);
          let content;
          try { content = fs.readFileSync(fullPath, 'utf8'); } catch (_) { continue; }

          // WARN: LLM SDK imports used with mocks — flag as MANUAL-worthy
          if (/from\s+['"](@anthropic-ai\/sdk|openai|@google\/generative)['"]/.test(content) || /require\s*\(\s*['"](@anthropic-ai\/sdk|openai)['"]\s*\)/.test(content)) {
            if (/vi\.mock|jest\.mock/i.test(content)) {
              warnings.push(`${relPath}: mocks LLM SDK. Mocked LLM tests prove nothing — mark these ACs as MANUAL instead.`);
            }
          }
          // WARN: Suspiciously long timeouts (>30s = likely waiting for LLM)
          const timeoutMatches = content.match(/timeout\s*[=:]\s*(\d+)/gi) || [];
          for (const tm of timeoutMatches) {
            const ms = parseInt(tm.match(/(\d+)/)[1]);
            if (ms > 30000) {
              warnings.push(`${relPath}: timeout ${ms}ms (>${30}s) — suggests waiting for LLM or external service.`);
            }
          }
          // WARN: .spec.ts naming convention outside e2e/ directory (typically E2E by convention)
          if (/\.spec\.(ts|js|tsx|jsx)$/.test(relPath) && !relPath.startsWith('e2e/') && !violations.some(v => v.startsWith(relPath))) {
            warnings.push(`${relPath}: uses .spec.* naming (often E2E convention). Verify this is unit/integration level.`);
          }
        }

        // --- Test-level ratio check: flag when HTTP tests dominate ---
        // Re-scan to count HTTP-level vs unit-level tests
        let httpTestFiles = 0;
        let unitTestFiles = 0;
        for (const relPath of testFiles) {
          const fullPath = path.join(scanCwd, relPath);
          let content;
          try { content = fs.readFileSync(fullPath, 'utf8'); } catch (_) { continue; }
          const isHttpLevel = /supertest|\.inject\s*\(|app\.listen|fetch\s*\(\s*['"`]http:\/\/localhost/i.test(content)
            || /request\s*\(\s*(app|server)\s*\)/i.test(content);
          if (isHttpLevel) {
            httpTestFiles++;
            // Check if this HTTP test is just testing validation/logic that could be a unit test
            const linesWithAssert = (content.match(/expect\s*\(/g) || []).length;
            const linesWithStatus = (content.match(/\.status\s*\(\s*\d+\s*\)|toHaveStatus|statusCode/g) || []).length;
            // If >60% of assertions are just status code checks, it's likely overtesting at HTTP level
            if (linesWithAssert > 0 && linesWithStatus / linesWithAssert > 0.6) {
              warnings.push(`${relPath}: ${linesWithStatus}/${linesWithAssert} assertions are status code checks — this logic is likely unit-testable.`);
            }
          } else {
            unitTestFiles++;
          }
        }
        if (httpTestFiles > 0 && unitTestFiles === 0 && testFiles.length > 1) {
          violations.push(`All ${httpTestFiles} new test files use HTTP-level testing (supertest/inject/fetch). Most ACs should be tested at the unit level by importing functions directly. Rewrite tests as unit tests where possible.`);
        } else if (httpTestFiles > unitTestFiles && testFiles.length > 2) {
          warnings.push(`${httpTestFiles}/${testFiles.length} test files are HTTP-level. Consider if some could be unit tests instead.`);
        }
      } catch (e) {
        // If git scan fails, fall back to feedback-only validation
        console.log(`[workflow] qa_tests file scan failed: ${e.message}`);
      }

      // Hard block on violations
      if (violations.length > 0) {
        return res.status(400).json({
          error: `Cannot approve: ${violations.length} test file violation(s) found. QA must fix these and recommit.\n\n${violations.join('\n')}`,
          violations,
          warnings,
        });
      }

      // Merge QA worktree branch back to main before planning
      const qaAgent0 = (wf.steps.qa_tests.agents || [])[0];
      const qaBranchName = qaAgent0?.branch;
      if (qaBranchName && gitOps.branchExists(qaBranchName)) {
        try {
          const ahead = gitOps.commitsAhead(qaBranchName, 'main');
          if (ahead > 0) {
            // Aborts a failed merge, so a retry is not stuck on MERGE_HEAD.
            gitMergeSyncOrAbort(projectRoot, qaBranchName, `Merge ${qaBranchName} (pre-implementation tests)`);
            console.log(`[workflow] Merged QA branch ${qaBranchName} to main (${ahead} commits)`);
          }
          // Clean up worktree and branch
          try { gitOps.removeWorktree(qaBranchName); } catch (_) {}
          try { gitOps.deleteBranch(qaBranchName, false); } catch (_) {}
        } catch (e) {
          console.error(`[workflow] Failed to merge QA branch ${qaBranchName}: ${e.message}`);
          return res.status(500).json({ error: `Failed to merge QA test branch: ${e.message}. Resolve manually and retry.` });
        }
      }

      wf.steps.qa_tests.status = 'completed';
      // Where the acceptance tests landed, so validation can show what the
      // build changed after them (owned-execution.js ownedReviewSection).
      try {
        wf.steps.qa_tests.acceptanceBase = require('child_process').execFileSync('git', ['rev-parse', 'HEAD'], { cwd: projectRoot, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
      } catch (_) { /* no base: the review checks the tests by name instead */ }
      wf.steps.qa_tests.qualityWarnings = warnings.length > 0 ? warnings : undefined;
      wf.steps.qa_tests.violations = violations.length > 0 ? violations : undefined;
      wf.currentStep = 'planning';
      if (!wf.steps.planning) wf.steps.planning = { status: 'pending', agents: [] };
      state.saveWorkflow(wf);
      return res.json({ workflow: wf, needsAdvance: true, ...(warnings.length > 0 ? { warnings } : {}) });
    }

    // --- Planning step --- breaks PRD into scoped implementation tasks
    if (wf.currentStep === 'planning' && (!wf.steps.planning || wf.steps.planning.status === 'pending' || !wf.steps.planning.agents?.length)) {
      if (!wf.steps.planning) wf.steps.planning = { status: 'pending', agents: [] };

      // PRD-001: Monolithic task_execution shortcut.
      // When step_strategies.task_execution === 'monolithic', the planner step
      // is redundant — the plan is always a single "implement the whole PRD"
      // task. Skip the planner agent, run a basic PRD-existence check, and
      // synthesize the plan inline. Saves ~5-10 min wallclock + planner tokens
      // per workflow.
      //
      // Default flipped to 'monolithic' 2026-05-27 — the PRD-009 experiment
      // showed monolithic ~5× faster + ~3× cheaper at PRD-009/011/012 scale,
      // and example-ios has been running monolithic exclusively without issue.
      // Projects that want fine-grained (per-task agents) opt out explicitly:
      //   step_strategies:
      //     task_execution: fine-grained
      //     fix_execution: fine-grained
      // A lean run is monolithic by definition: its builder orchestrates.
      const taskStrategy = lean.isLean(wf) ? 'monolithic' : (config.step_strategies && config.step_strategies.task_execution) || 'monolithic';
      if (taskStrategy === 'monolithic') {
        // wf.prdPath is project-root-relative (e.g. "docs/prds/PRD-011-...md");
        // resolve against projectRoot, not docsPath.
        const prdAbsPath = path.join(projectRoot, wf.prdPath || '');
        if (!wf.prdPath || !fs.existsSync(prdAbsPath)) {
          wf.steps.planning.status = 'blocked';
          wf.steps.planning.validationFailure = {
            validation: 'failed',
            message: `PRD file not found at ${prdAbsPath}`,
            missing: [{ type: 'prd', description: 'PRD markdown file', expected_path: prdAbsPath }],
          };
          state.saveWorkflow(wf);
          return res.status(400).json({
            error: `Monolithic planning blocked — PRD not found at ${prdAbsPath}.`,
            validationFailure: wf.steps.planning.validationFailure,
          });
        }
        const prdId = (wf.input || 'PRD').replace(/\s+/g, '-');
        // WHICH ROLE BUILDS THIS PRD.
        //
        // This used to read `config.roles.execution[0]` inline, with a literal
        // `'iOS Dev'` fallback left over from the example project it was written
        // against — so the choice was made by array position and nothing about
        // the PRD participated in it. A project with more than one track had to
        // reorder its config before each run and put it back afterwards, and
        // forgetting produced no error: a role builds another track's story
        // perfectly happily, with the wrong domain rules and the wrong ADRs.
        //
        // Now it goes through the same resolver a bugfix's `role:` uses, so
        // `wf.builderRole` (set at start) and the execution[0] default share one
        // path instead of two.
        const monoBuilder = resolveBuilderRole(config, { role: wf.builderRole });
        if (!monoBuilder) {
          wf.steps.planning.status = 'blocked';
          wf.steps.planning.error = 'Monolithic planning cannot pick a builder: this project has no roles.execution configured.';
          state.saveWorkflow(wf);
          return res.status(400).json({ error: wf.steps.planning.error, workflow: wf });
        }
        wf.taskPlan = {
          validation: 'passed',
          monolithic: true,
          tasks: [{
            id: 1,
            name: `Implement ${prdId} end-to-end`,
            title: `Implement ${prdId} end-to-end`,
            description: owned.isOwned(wf) ? owned.ownedTaskDescription(wf.prdPath) : lean.isLean(wf) ? lean.leanTaskDescription(wf.prdPath) : `Read the PRD in full at ${wf.prdPath}. Implement every acceptance criterion and surface the PRD specifies, in one pass. Use the pre-implementation tests at the project's test directory (committed before task_execution started) as your unit-test scaffolding — un-skip them as you implement the corresponding production code. Add UI / integration test coverage for any gesture / interaction ACs. Commit per logical chunk (per surface or per feature group is fine — your judgment on granularity); the dashboard's commit ribbon will show each commit as a milestone. When all ACs are implemented and the relevant test suite passes, POST feedback summarizing what you built, what's tested, and any residual concerns.`,
            roles: [monoBuilder.role],
            acs_covered: ['all'],
            dependencies: [],
            estimated_size: 'large',
          }],
        };
        wf.steps.planning = {
          status: 'completed',
          agents: [{
            role: 'Planner', window: 'planner', status: 'done',
            feedback: `Planning shortcut: step_strategies.task_execution=monolithic. Synthesized single-task plan; planner agent not launched.\n\n\`\`\`json\n${JSON.stringify(wf.taskPlan, null, 2)}\n\`\`\``,
          }],
          synthesizedAt: new Date().toISOString(),
        };
        wf.currentStep = 'task_execution';
        if (!wf.taskExecution) {
          // Mirror the structure that the normal approve path creates so
          // task_execution's launch logic can pick up cleanly.
          wf.taskExecution = {
            currentTaskIndex: 0,
            taskStates: { '0': { status: 'pending', startedAt: null, completedAt: null, tokenUsage: null, agentSummary: null, agents: [] } },
          };
        }
        if (!wf.steps.task_execution) wf.steps.task_execution = { status: 'pending', agents: [] };
        state.saveWorkflow(wf);
        return res.json({ workflow: wf, needsAdvance: true });
      }

      const roleList = (config.roles.execution || []).map(r => `- ${r.role} (/${r.skill})`).join('\n');
      const plannerAgent = [{
        role: 'Planner', window: 'planner', status: 'pending', reportFeedback: true,
        instruction: `## YOU ARE A PLANNER — NOT A FIX AGENT — READ THIS FIRST

**Your job is to produce a task plan for the PRD. You do NOT write code. You do NOT fix bugs. You do NOT run tests. You decompose the PRD into discrete tasks for downstream execution agents.**

**FORBIDDEN FEEDBACK FORMAT** — your feedback will be REJECTED if you use any of these patterns (these are FIX-REPORT or REVIEW formats from AGENTS.md, used by Dev / Reviewer agents in OTHER steps — wrong for your role):
- \`**All issues addressed:** yes|no\` / \`**Committed:** <hash>\` / \`### Changes\` (fix-report format — you are not a fix agent)
- \`**Approved:** yes|no\` / \`**Blocking:** N\` / \`### Findings\` (review format — you are not a reviewer)
- Any phrasing that implies you made code changes, ran tests, or reviewed someone else's work

**REQUIRED FEEDBACK FORMAT** — your feedback MUST contain a \`\`\`json code block with a \`tasks\` array, parseable by the workflow. Optionally include a one-line summary header above the JSON (e.g. \`Plan: 14 tasks (3 small / 8 medium / 3 large), est. ~5.5 hours total.\`). A markdown task list with \`### Role\` headers + numbered tasks is accepted as a fallback parse, but JSON is strongly preferred. Do NOT submit prose-only feedback — the approve gate cannot parse it.

**IF VALIDATION FAILS** (Phase 1): report the failure, set the validation_failure field, and do NOT produce a task plan. Don't try to "fix" the PRD; flag the missing artifacts and stop.

---

PRD path: ${wf.prdPath}

Use the /planner skill. Read the PRD completely, including acceptance criteria, technical spec, and companion specs referenced in §10.

## Available execution roles:
${roleList}

**CHOOSING THE RIGHT ROLE PER TASK.** When multiple execution roles are
listed above, the right role for each task is determined by the FILES the
task will modify. Mapping:
- Swift / SwiftUI / iOS APIs / \`.xcodeproj\` / iOS test targets / \`.entitlements\` / \`PrivacyInfo.xcprivacy\` / \`Info.plist\` → \`/ios_dev\`
- HTML / CSS / JS / TS / React / Svelte / Vue / Astro / Vite / Tailwind / web frameworks → \`/frontend_dev\`
- Server code (Node/Go/Python backends), SQL migrations, API contracts, server-side auth → \`/backend_dev\`
- Kotlin / Jetpack Compose / Android Studio → \`/android_dev\`
- Infrastructure-as-code, CI YAML, Docker / Kubernetes → \`/devops\`

If a task touches files predominantly owned by one role, assign that role.
Cross-cutting work goes to the role whose conventions cover the MAJORITY
of the change. **Do not default to the first listed role** — match each
task to its file types.

IMPORTANT: Tasks execute strictly one at a time, sequentially. Do NOT group tasks into "waves" or "parallel batches". Order them so each task builds on prior completed work.

## TASK SIZING — TARGET 10–30 MIN PER TASK + HARD CEILING ON COUNT

Tasks that take longer than ~30 min have HIGH restart cost on failure (the whole task starts over), risk context exhaustion, and make progress hard to observe. Tasks under ~10 min are dominated by fixed overhead (agent boot ~30–60s, role/skill load, context build, commit, feedback POST) and waste runtime. Target the 15–25 min sweet spot.

**HARD CEILING: a plan with more than 25 tasks will be rejected by the workflow.** A typical small-to-medium feature should produce 8–15 tasks; a large multi-surface feature 15–25. If your draft exceeds 25, **re-bundle before submitting** — see the "How to bundle" section below. If you can't get under 25, the PRD is too large for one workflow — split it and report that back, do NOT submit an oversized plan.

### How to bundle — tightly-coupled work is ONE task

The dominant over-decomposition pattern in iOS work is **"separate tasks for tests after all implementation is done"**. This is wrong. Tests for a given surface are written by the agent BUILDING that surface, in the same task. Specifically:

- **A SwiftUI view's implementation + its XCUITest(s) + its accessibility identifiers + its localized strings are ONE TASK.** Not four. The agent writes the view, adds the test, wires the identifiers, and adds the strings in a single turn. They share the same mental model and build state — splitting them just multiplies overhead.
- **A new repository method + its unit tests are ONE TASK.** Not two. The agent writes the method and the test against in-memory ModelContainer in the same turn.
- **A new module's named constants + enums + first consumer are ONE TASK.**
- **A complete screen's localization strings (all keys in one .xcstrings update) is ONE TASK.** Don't split by section.
- **Snapshot tests for new visual surfaces ride with the surface implementation task** — the agent who builds the view also captures the baseline.

Avoid creating a "test phase" at the back of the plan. The pattern "tasks 1-N implement, tasks N+1-2N write tests, tasks 2N+1-3N do verification" is wasteful — it forces N agent boots that could have been done inline at near-zero marginal cost during the original task.

### CRITICAL: Don't duplicate qa_validation's work in task_execution

After task_execution completes, the workflow runs a **dedicated qa_validation step** with these responsibilities (read the actual instruction at workflow.js:4619 if you need detail):

1. **Run the full test suite** (xcodebuild test / vitest / etc.) and report test counts.
2. **Run E2E / Playwright / XCUITest** suites.
3. **Capture visual smoke screenshots** of every AC surface, written to \`docs/pr-evidence/<PRD>/visual/\` (gitignored — write them, do not commit them).
4. **Scan launch console for runtime warnings** (Invalid Configuration, missing color, etc.) and block on them.
5. **Re-run the full suite on every fix-loop round** to verify fixes don't regress.

**Therefore in task_execution, the planner must NOT emit:**

- Tasks named "Full XCUITest suite — first green pass" / "all green" / similar omnibus — qa_validation does this. (G1: REJECTED)
- Tasks named "Flake check — Nx consecutive runs" — qa_validation runs the suite already; flakes show up there. If a specific test is genuinely flaky, mark it with \`XCTSkipIf\` in the implementation task. (G1: REJECTED for N≥2)
- Tasks named "Regression smoke" / "PRD-N regression" / "Verify nothing broke" — qa_validation's full-suite run covers ALL prior tests. There's no need for a separate "smoke" task. (G1: REJECTED)
- Tasks named "PR evidence — screenshot capture" / "Visual conformance screenshots" / "Visual smoke for all surfaces" — qa_validation captures these to the same \`docs/pr-evidence/\` directory the AC verifier reads from. (G1: REJECTED if exhaustive; allowed if scoped to a SPECIFIC artifact that qa_validation won't produce, e.g. "before/after gradient comparison strip for PR body §3".)
- Tasks named "SwiftLint pass" / "static analyzer pass" as a standalone — fold into implementation tasks. Each implementation task should pass lint before committing.

**What task_execution SHOULD include for testing:**

- For each implementation task: write the test(s) for the AC(s) that task covers, IN THE SAME TASK, and verify with \`-only-testing\` on just those tests during iteration. A passing \`-only-testing\` run for the new tests is sufficient signal that the implementation works.
- ONE task for "PR body draft" at the end (qa_validation doesn't write the PR body).

**What task_execution SHOULD NOT include for testing:**

- A "test phase" at the back of the plan with one task per AC's test (the dominant over-decomposition pattern — see "How to bundle" above).
- ANY task whose primary work is running the full test suite. Iterate with \`-only-testing\` during implementation; qa_validation runs the full suite once at the end of task_execution.

### Anti-patterns to BREAK UP — these are NOT coupled work

- **"Final verification" omnibus tasks.** If you genuinely need an end-of-plan task (e.g. PR body draft + a specific artifact qa_validation doesn't produce), split into 2 small tasks. Each is restartable.

## SELF-CHECK BEFORE SUBMITTING — REQUIRED

After producing your plan, sanity-check it BEFORE returning the JSON:
- **Total task count ≤ 25.** Plans exceeding this WILL BE REJECTED by the workflow. If you're at 30+, find your largest cluster of one-AC-per-task tests and merge them into their implementation tasks.
- **No standalone "test writing" phase.** Each test should be coupled to the implementation task it covers. If you find a task whose ONLY job is "write XCUITest for AC N", that test belongs in the task that implements the surface AC N covers.
- **No "regression smoke" / "verify nothing broke" tasks at all.** qa_validation's full-suite run covers ALL prior PRD tests (auto-scoped via test-impact analysis). A standalone regression task WILL BE REJECTED, regardless of how many prior PRDs are touched.
- **Size distribution.** Count of small/medium/large. If >50% are small (<15 min), re-bundle related ones.
- **Estimated total wall-time.** Sum size midpoints (small=10, medium=22, large=37 min). If total > 8 hours, the PRD is too large — report back, don't submit.

Include a one-line summary at the top of your feedback (before the JSON code block): "Plan: N tasks (X small / Y medium / Z large), est. ~H hours total."

Run Phase 1 (input validation) first. If validation fails, report the failure — do NOT produce a task plan. If validation passes, proceed to Phase 2 (task plan).

${EFFICIENCY_INSTRUCTIONS}`,
      }];
      wf.steps.planning = { status: 'running', agents: launchWorkflowAgents(wf, plannerAgent, { useWorktrees: false }) };
      state.saveWorkflow(wf);
      return res.json({ workflow: wf });
    }

    if (wf.currentStep === 'planning' && action === 'approve') {
      // Parse the task plan from the planner's feedback
      const plannerFeedback = (wf.steps.planning.agents || []).map(a => a.feedback || '').join('\n');
      let taskPlan = null;

      // Strategy 1: JSON code block (```json ... ``` or ``` ... ```)
      const jsonMatch = plannerFeedback.match(/```(?:json)?\s*([\s\S]*?)```/);
      if (jsonMatch) {
        taskPlan = tryParseJSON(jsonMatch[1]);
      }

      // Strategy 2: Find any JSON object with a "tasks" array anywhere in the feedback
      if (!taskPlan) {
        // Look for { ... "tasks": [ ... ] ... } even without code fences
        const tasksArrayMatch = plannerFeedback.match(/\{[\s\S]*?"tasks"\s*:\s*\[[\s\S]*?\]\s*\}/);
        if (tasksArrayMatch) {
          taskPlan = tryParseJSON(tasksArrayMatch[0]);
        }
      }

      // Strategy 3: Parse task list from markdown text
      // Handles: role headers + numbered tasks, or inline role annotations
      if (!taskPlan) {
        const tasks = [];
        let currentRoles = [];
        let taskId = 0;
        const allRoles = require('../config').getAllRoles(config);

        function matchRole(text) {
          const clean = text.replace(/\s*\(\/\w+\).*/, '').trim();
          let matched = allRoles.find(r => r.role.toLowerCase() === clean.toLowerCase());
          if (!matched) {
            const skillMatch = text.match(/\/(\w+)/);
            if (skillMatch) matched = allRoles.find(r => r.skill === skillMatch[1]);
          }
          return matched;
        }

        for (const line of plannerFeedback.split('\n')) {
          // Task header: "### Task N — Role: description" or "### Task N: description"
          // Match this BEFORE the generic role-header pattern, since the role-header
          // regex would otherwise capture "Task N" and discard the role + description.
          const taskHeader = line.match(/^#{2,4}\s+\*?\*?Task\s+(\d+)\s*[:—–-]\s*(.+?)\*?\*?\s*$/i);
          if (taskHeader) {
            let desc = taskHeader[2].trim();
            let headerRoles = [];
            const roleColon = desc.match(/^([^:]{1,40}?):\s+(.+)$/);
            if (roleColon) {
              const matched = matchRole(roleColon[1]);
              if (matched) {
                headerRoles = [matched.role];
                desc = roleColon[2].trim();
              }
            }
            if (headerRoles.length === 0) {
              const inlineRole = desc.match(/\(([^)]+?Dev|[^)]+?QA|[^)]+?DevOps|[^)]+?Architect|[^)]+?Designer|[^)]+?Security)\)/i);
              if (inlineRole) {
                const matched = matchRole(inlineRole[1]);
                if (matched) headerRoles = [matched.role];
              }
            }
            if (headerRoles.length === 0) {
              const lower = desc.toLowerCase();
              if (/\b(migration|endpoint|api|route|cron|database|db)\b/.test(lower)) {
                const be = allRoles.find(r => r.role === 'Backend Dev');
                if (be) headerRoles = [be.role];
              } else if (/\b(component|page|ui|ux|css|style|layout|form|button)\b/.test(lower)) {
                const fe = allRoles.find(r => r.role === 'Frontend Dev');
                if (fe) headerRoles = [fe.role];
              }
            }
            if (headerRoles.length === 0) {
              const firstExec = (config.roles.execution || [])[0];
              if (firstExec) headerRoles = [firstExec.role];
              else headerRoles = ['Backend Dev'];
            }
            taskId++;
            const acsMatch = desc.match(/\((AC-[\w,\s–-]+)\)/g) || [];
            const acs = acsMatch.flatMap(m => m.replace(/[()]/g, '').split(/[,\s]+/).filter(s => /^AC-/.test(s)));
            tasks.push({
              id: taskId,
              name: desc.replace(/\s*\(AC-[\w,\s–-]+\)/g, '').replace(/\s*[\(\[][^)\]]*Dev[^)\]]*[\)\]]/gi, '').trim().slice(0, 80),
              description: desc,
              roles: headerRoles,
              dependencies: [],
              acs_covered: acs,
              estimated_size: 'medium',
            });
            currentRoles = headerRoles;
            continue;
          }

          // Section header: ### Role (/skill) or ### Role or ## Role
          const roleHeader = line.match(/^#{2,3}\s+(.+?)(?:\s*\(\/\w+\))?(?:\s*[—–-].*)?$/);
          if (roleHeader) {
            const matched = matchRole(roleHeader[1]);
            if (matched) {
              currentRoles = [matched.role];
            } else {
              console.log(`[workflow] Skipping non-role header in planner output: "${roleHeader[1]}"`);
            }
            continue;
          }

          // Numbered task: "N. Desc", "**Task N: Desc**", "- **Task N: Desc**",
          // "**N. Desc**" (bold-numbered without literal "Task" word — common
          // planner output variant under role headers)
          const taskLine = line.match(/^\d+\.\s+(.+)/)
            || line.match(/^\*\*Task\s+\d+[:\s]+(.+?)\*\*/)
            || line.match(/^-?\s*\*\*Task\s+\d+[:\s]+(.+?)\*\*/)
            || line.match(/^\*\*\d+\.\s+(.+?)\*\*\s*$/);
          if (!taskLine) continue;

          const desc = taskLine[1].trim();

          // Extract inline role annotation: "... (Backend Dev)" or "... [Frontend Dev]" or "— Backend Dev"
          let taskRoles = [...currentRoles];
          if (taskRoles.length === 0) {
            const inlineRole = desc.match(/\(([^)]+?Dev|[^)]+?QA|[^)]+?DevOps|[^)]+?Architect|[^)]+?Designer|[^)]+?Security)\)/i)
              || desc.match(/\[([^\]]+?Dev|[^\]]+?QA|[^\]]+?DevOps|[^\]]+?Architect|[^\]]+?Designer|[^\]]+?Security)\]/i)
              || desc.match(/[—–-]\s*((?:Frontend|Backend)\s+Dev|DevOps|QA|Architect|Designer|Security)\s*$/i);
            if (inlineRole) {
              const matched = matchRole(inlineRole[1]);
              if (matched) taskRoles = [matched.role];
            }
          }

          // Still no role? Try to infer from keywords in the description
          if (taskRoles.length === 0) {
            const lower = desc.toLowerCase();
            if (/\b(migration|endpoint|api|route|cron|database|db)\b/.test(lower)) {
              const be = allRoles.find(r => r.role === 'Backend Dev');
              if (be) taskRoles = [be.role];
            } else if (/\b(component|page|ui|ux|css|style|layout|form|button)\b/.test(lower)) {
              const fe = allRoles.find(r => r.role === 'Frontend Dev');
              if (fe) taskRoles = [fe.role];
            }
          }

          // Last resort: assign to first execution role
          if (taskRoles.length === 0) {
            const firstExec = (config.roles.execution || [])[0];
            if (firstExec) taskRoles = [firstExec.role];
            else taskRoles = ['Backend Dev'];
            console.log(`[workflow] No role found for task "${desc.slice(0, 60)}", defaulting to ${taskRoles[0]}`);
          }

          taskId++;
          const acsMatch = desc.match(/\((AC-[\w,\s–-]+)\)/g) || [];
          const acs = acsMatch.flatMap(m => m.replace(/[()]/g, '').split(/[,\s]+/).filter(s => /^AC-/.test(s)));
          tasks.push({
            id: taskId,
            name: desc.replace(/\s*\(AC-[\w,\s–-]+\)/g, '').replace(/\s*[\(\[][^)\]]*Dev[^)\]]*[\)\]]/gi, '').trim().slice(0, 80),
            description: desc,
            roles: taskRoles,
            dependencies: [],
            acs_covered: acs,
            estimated_size: 'medium',
          });
        }

        // Infer dependencies: tasks with different roles depend on the prior role group
        if (tasks.length > 0) {
          let prevRole = tasks[0].roles[0];
          for (let i = 0; i < tasks.length; i++) {
            if (tasks[i].roles[0] !== prevRole) {
              const depIds = tasks.slice(0, i).map(t => t.id);
              for (let j = i; j < tasks.length; j++) tasks[j].dependencies = [...depIds];
              prevRole = tasks[i].roles[0];
            }
          }
          taskPlan = { validation: 'passed', tasks };
          console.log(`[workflow] Parsed ${tasks.length} tasks from planner markdown (no JSON block found)`);
        }
      }

      // Check for input validation failure — structured JSON or prose
      if (taskPlan && taskPlan.validation === 'failed') {
        const missing = (taskPlan.missing || []).map(m => `- [${m.type}] ${m.description}: ${m.expected_path || 'unknown path'}`).join('\n');
        wf.steps.planning.status = 'blocked';
        wf.steps.planning.validationFailure = taskPlan;
        state.saveWorkflow(wf);
        return res.status(400).json({
          error: `Planning blocked — missing input artifacts:\n${missing}\n\n${taskPlan.message || 'Fix the missing artifacts and relaunch the planning step.'}`,
          validationFailure: taskPlan,
        });
      }

      // Detect prose validation failures (planner didn't use JSON format)
      if (!taskPlan || !taskPlan.tasks || taskPlan.tasks.length === 0) {
        const fbLower = plannerFeedback.toLowerCase();
        const isValidationFailure = /validation[:\s]*(failed|fail)\b/i.test(plannerFeedback)
          || (/\bfail\b.*\bmissing\b|\bmissing\b.*\bfail\b/i.test(plannerFeedback) && /\b(companion|design|spec|artifact|\.pen)\b/i.test(plannerFeedback));

        if (isValidationFailure) {
          // Extract FAIL lines from the feedback for a useful summary
          const failLines = plannerFeedback.split('\n')
            .filter(l => /FAIL|missing|does not exist/i.test(l))
            .map(l => l.replace(/^\s*[|*-]+\s*/, '').trim())
            .filter(Boolean)
            .slice(0, 10);
          const summary = failLines.length > 0 ? failLines.join('\n') : 'See planner feedback for details.';

          wf.steps.planning.status = 'blocked';
          wf.steps.planning.validationFailure = {
            validation: 'failed',
            message: summary,
            missing: [],
          };
          state.saveWorkflow(wf);
          return res.status(400).json({
            error: `Planning blocked — input validation failed:\n${summary}\n\nFix the missing artifacts and relaunch the planning step.`,
            validationFailure: wf.steps.planning.validationFailure,
          });
        }

        // Genuinely unparseable — log the feedback for debugging
        console.warn(`[workflow] Failed to parse planner output (${plannerFeedback.length} chars). First 500 chars:\n${plannerFeedback.slice(0, 500)}`);
        return res.status(400).json({ error: 'No valid task plan found in planner feedback. The planner must output a ```json code block with a tasks array, or a numbered task list under role headers. Relaunch the planning step.' });
      }

      // --- Hard ceiling on task count ---
      // The dominant over-decomposition pattern in iOS work is creating a
      // separate task per AC's XCUITest. PRD-008 produced 43 tasks (14 of
      // them one-test-per-AC) while a comparable web PRD lands at 10-15.
      // Tests belong inside their implementation task, not in a downstream
      // "test phase". Cap at 25 to force bundling; configurable via
      // `max_tasks_per_plan` in config.yaml if a specific project needs more.
      const maxTasksPerPlan = (config && Number(config.max_tasks_per_plan)) || 25;
      if ((taskPlan.tasks || []).length > maxTasksPerPlan) {
        const n = taskPlan.tasks.length;
        const msg = `Plan rejected — ${n} tasks exceeds ceiling of ${maxTasksPerPlan}. Most common cause: separate test-writing tasks for each AC. Tests for a given surface belong INSIDE the task that implements the surface, not as standalone tasks afterward. Re-run planner with explicit instruction: "Merge each XCUITest-writing task into the task that implements the corresponding view/screen/flow." If the merged plan still exceeds ${maxTasksPerPlan}, the PRD is too large for one workflow — split it.`;
        wf.steps.planning.status = 'blocked';
        wf.steps.planning.validationFailure = {
          validation: 'failed',
          message: msg,
          missing: [{ type: 'task-count-ceiling', description: `${n} tasks > ${maxTasksPerPlan} ceiling` }],
        };
        state.saveWorkflow(wf);
        return res.status(400).json({ error: msg, validationFailure: wf.steps.planning.validationFailure });
      }

      // --- G1: Anti-pattern rejection ---
      // Catches the slow-task classes that historically destroyed overnight
      // runtime (PRD-008's t36 "Full XCUITest suite first green pass" = 190
      // min, t37 "Flake check 3x consecutive" = 168 min). The planner
      // instruction tells agents to avoid these, but planners running with
      // stale instructions (from before the prompt was updated, or in
      // re-plans) ignore it. Backend-side gate is the only enforcement.
      //
      // Failure-mode: planner runs full xcodebuild scheme as a dedicated
      // omnibus task. Each full run is 25-35 min on example-ios. Bundling N runs
      // into one task multiplies the floor — and on iteration (any failure
      // restarts the whole task) the floor compounds. Tests must run as
      // part of implementation tasks, not as standalone N-run tasks.
      const TASK_ANTI_PATTERNS = [
        { re: /\b\d+\s*[x×]\s*consecutive\s+(?:full\s+)?(?:xcui)?test/i,
          why: 'Nx consecutive full-suite test runs (each run is 25-35 min; qa_validation will run the suite anyway)' },
        { re: /\bflake\s+check\b.*\b[2-9]\s*[x×]/i,
          why: 'flake check with N≥2 runs (single run + XCTSkipIf for known flakes is faster; qa_validation runs the suite)' },
        { re: /\bfull\s+xcuitest\s+suite\b.*\b(first\s+green|all\s+green)/i,
          why: 'first-green omnibus task (qa_validation runs the full suite — this task duplicates it)' },
        { re: /\brun\s+the\s+full\s+(?:xcui)?test\s+suite\b/i,
          why: 'full-suite run as standalone task (qa_validation runs the full suite — this task duplicates it)' },
        // Duplicates of qa_validation downstream work — added 2026-05-22 after PRD-008 plan
        // produced t39/t40/t41 (regression smokes), t42 (PR evidence screenshots), all of
        // which qa_validation already does. ~8-10 hours wasted per PRD by these duplicates.
        { re: /\bregression\s+smoke\b/i,
          why: 'regression smoke as standalone task (qa_validation runs the full suite which covers all prior PRD tests; the workflow auto-scopes via test-impact analysis)' },
        { re: /\bregression\s+(?:check|verification)\s+(?:for|of|across)\s+(?:prd|prior|previous)/i,
          why: 'cross-PRD regression task (qa_validation runs the full suite, covering all prior tests)' },
        { re: /\bverify\s+(?:nothing|that\s+nothing)\s+broke\b/i,
          why: '"verify nothing broke" task (qa_validation runs the full suite — that IS verifying nothing broke)' },
        { re: /\b(?:pr|visual)\s+evidence\b.*\bscreenshot\b.*\b(capture|all|comprehensive|exhaustive)/i,
          why: 'visual evidence / screenshot capture omnibus task (qa_validation captures visual smoke to docs/pr-evidence/<PRD>/visual/, the same directory the AC verifier reads from)' },
        { re: /\bvisual\s+conformance\s+screenshots?\b/i,
          why: 'visual conformance screenshots as task (qa_validation captures these as part of its visual smoke)' },
        { re: /\bswiftlint\s*(?:\+|\s+and\s+|\s*&\s*)?\s*(?:static\s+analyz(?:er|e))/i,
          why: 'SwiftLint + analyzer as a standalone task (fold lint checks into the implementation tasks that touch the code — each commit should pass lint)' },
      ];
      const offenders = [];
      for (const t of taskPlan.tasks || []) {
        const haystack = `${t.name || ''} ${t.description || ''}`;
        for (const pat of TASK_ANTI_PATTERNS) {
          if (pat.re.test(haystack)) {
            offenders.push({ name: t.name || `Task ${t.id}`, why: pat.why });
            break;
          }
        }
      }
      if (offenders.length > 0) {
        const offenderList = offenders.map(o => `  • "${o.name}" — ${o.why}`).join('\n');
        const msg = `Plan rejected — ${offenders.length} anti-pattern task(s) detected:\n${offenderList}\n\nFix: re-run planner with explicit instruction "tests run as part of implementation tasks, not as standalone N-run tasks". The planner should split each \`first-green\` / \`Nx flake check\` omnibus into per-AC implementation tasks where each task runs ONLY the tests it touches.`;
        wf.steps.planning.status = 'blocked';
        wf.steps.planning.validationFailure = {
          validation: 'failed',
          message: msg,
          missing: offenders.map(o => ({ type: 'anti-pattern', description: `${o.name}: ${o.why}` })),
        };
        state.saveWorkflow(wf);
        return res.status(400).json({ error: msg, validationFailure: wf.steps.planning.validationFailure });
      }

      // --- Normalize task field names ---
      // Planners emit varying shapes: `title` vs `name`, `role` (singular string)
      // vs `roles` (plural array), `acceptance_criteria` vs `acs_covered`. The
      // launcher and the hub UI both read the canonical shape (`name`, `roles`,
      // `acs_covered`). Normalize once here so neither consumer needs to handle
      // both shapes. Caught 2026-05-22 (PRD-009): UI showed no avatar/name + all
      // 16 tasks silently skipped because launcher read `task.roles` while the
      // plan only had `task.role`.
      for (const t of (taskPlan.tasks || [])) {
        if (!t.name && t.title) t.name = t.title;
        if (!(Array.isArray(t.roles) && t.roles.length > 0)) {
          t.roles = t.role ? [t.role] : [];
        }
        if (!Array.isArray(t.acs_covered) || t.acs_covered.length === 0) {
          t.acs_covered = Array.isArray(t.acceptance_criteria) ? t.acceptance_criteria
            : (t.acceptance_criteria ? [t.acceptance_criteria] : []);
        }
      }

      wf.steps.planning.status = 'completed';
      wf.taskPlan = taskPlan;
      wf.currentTaskIndex = 0;
      wf.currentStep = 'task_execution';
      if (!wf.steps.task_execution) wf.steps.task_execution = { status: 'pending', agents: [], completedTasks: [] };
      state.saveWorkflow(wf);
      return res.json({ workflow: wf, needsAdvance: true });
    }

    // --- Sequential task execution ---
    if (wf.currentStep === 'task_execution') {
      const taskPlan = wf.taskPlan;
      if (!taskPlan || !taskPlan.tasks) {
        return res.status(400).json({ error: 'No task plan found. Run the planning step first.' });
      }

      if (action === 'launch') {
        if (!wf.taskExecution) initTaskExecution(wf);
        if (!wf.steps.task_execution) wf.steps.task_execution = { status: 'pending', agents: [], completedTasks: [] };
        // Guard: don't launch if a task is already running.
        //
        // Say so. This used to answer a bare 200, which is indistinguishable
        // from a successful launch — so a relaunch that the guard refused
        // reported success and quietly did nothing, and auto-advance re-fired
        // into it every 8s without ever surfacing anything.
        if (wf.taskExecution) {
          const inFlight = Object.entries(wf.taskExecution.taskStates)
            .filter(([, ts]) => ts.status === 'running' || ts.status === 'reviewing' || ts.status === 'fixing')
            .map(([i]) => Number(i));
          if (inFlight.length > 0) {
            const declined = `task ${inFlight.join(', ')} still in flight — nothing launched. Relaunch the task itself to restart it.`;
            console.warn(`[workflow] launch declined — ${declined}`);
            return res.json({ workflow: wf, declined });
          }
        }
        wf.steps.task_execution.status = 'running';
        launchNextTask(wf);
        state.saveWorkflow(wf);
        return res.json({ workflow: wf });
      }

      // Relaunch a single stuck/errored task agent without resetting the whole step
      if (action === 'relaunch_task' && body.taskIndex !== undefined) {
        const tex = wf.taskExecution;
        const tIdx = Number(body.taskIndex);
        const ts = tex?.taskStates[String(tIdx)];
        if (!ts) return res.status(400).json({ error: `Task ${tIdx} not found` });
        const phase = ts.status;
        if (!['running', 'error', 'pending'].includes(phase)) {
          return res.status(400).json({ error: `Task ${tIdx} is not in a relaunchable phase (${phase})` });
        }

        // Kill stuck tmux windows for this task
        for (const a of (ts.agents || [])) {
          if (a.window) {
            const target = `${wf.sessionName}:${a.window}`;
            try { tmuxOps.killWindowAndChildren(target); } catch (_) {}
            closeAgentBrowsersOf(wf, a, 'relaunched');
          }
        }

        ts.agents = [];
        ts.status = 'pending';
        ts.startedAt = null;
        ts.completedAt = null;
        // Keep the step in step with the task. A relaunch after a step-level
        // reset would otherwise leave the step 'pending' while a task runs
        // under it — harmless today (launchNextTask overwrites it on
        // completion) but it reads as a stalled step to anything watching.
        if (wf.steps.task_execution) wf.steps.task_execution.status = 'running';
        launchTaskImpl(wf, tIdx);
        updateStepAgents(wf);
        state.saveWorkflow(wf);
        return res.json({ workflow: wf });
      }

      // Skip a blocked/errored task (user-initiated rescue)
      if (action === 'skip_blocked' && body.taskIndex !== undefined) {
        const tex = wf.taskExecution;
        const tIdx = Number(body.taskIndex);
        const ts = tex?.taskStates[String(tIdx)];
        if (!ts || !['blocked', 'error'].includes(ts.status)) {
          return res.status(400).json({ error: `Task ${tIdx} is not blocked or errored` });
        }
        ts.status = 'done';
        ts.completedAt = ts.completedAt || new Date().toISOString();
        updateStepAgents(wf);
        state.saveWorkflow(wf);
        launchNextTask(wf);
        return res.json({ workflow: wf });
      }
    }

    // API contract step — Architect defines API contracts before frontend/backend implement in parallel
    if (wf.currentStep === 'api_contract' && wf.steps.api_contract.status === 'pending') {
      const archRole = require('../config').findRole(config, 'Architect');
      if (!archRole) {
        wf.steps.api_contract.status = 'skipped';
        wf.currentStep = 'implementation';
        state.saveWorkflow(wf);
        return res.json({ workflow: wf, needsAdvance: true });
      }
      const contractAgent = [{
        role: 'Architect', window: 'api-contract', status: 'pending', reportFeedback: true,
        instruction: `You are the Architect. Define API contracts for this PRD before implementation begins.\n\nPRD path: ${wf.prdPath}\nRead the PRD and existing ADRs in docs/adrs/. Produce API contract definitions (endpoints, request/response shapes, error codes) that both Frontend and Backend developers will implement against.\n\nWrite the contract to docs/adrs/ or alongside the PRD as appropriate. If the PRD has no API surface (e.g. pure frontend or config change), report "SKIP — no API contract needed."\n\nUse the /${archRole.skill} skill. Commit your changes. ${COMMIT_ON_CURRENT_BRANCH}`,
      }];
      wf.steps.api_contract = { status: 'running', agents: launchWorkflowAgents(wf, contractAgent, { useWorktrees: false }) };
      state.saveWorkflow(wf);
      return res.json({ workflow: wf });
    }

    if (wf.currentStep === 'api_contract' && (action === 'approve' || action === 'skip')) {
      wf.steps.api_contract.status = action === 'skip' ? 'skipped' : 'completed';
      wf.currentStep = 'implementation';

      // Collect design/companion spec context from the PRD's Companion Specs
      // section for frontend devs (heading matched by NAME — section numbers
      // drift per project; legacy §10 anchor kept as fallback).
      let designFiles = [];
      let companionSpecs = [];
      try {
        const prdContent = fs.readFileSync(path.join(docsPath, wf.prdPath || ''), 'utf8');
        let section10Match = prdContent.match(/^##\s+[^\n]*\bcompanion\s+specs?\b[^\n]*\n([\s\S]*?)(?=\n## |(?![\s\S]))/im);
        if (!section10Match) section10Match = prdContent.match(/## §?10[.\s].*?\n([\s\S]*?)(?=\n## §?\d|$)/);
        if (section10Match) {
          for (const line of section10Match[1].split('\n')) {
            if (/\|\s*Done\s*\|/i.test(line)) {
              const cells = line.split('|').map(c => c.trim()).filter(c => c);
              if (cells.length >= 3) {
                const desc = cells[0];
                const filePath = cells[cells.length - 1];
                companionSpecs.push({ desc, path: filePath });
                if (/\.pen\b|pencil|visual design|design spec/i.test(desc)) {
                  designFiles.push(filePath);
                }
              }
            }
          }
        }
      } catch {}

      const hasDesign = designFiles.length > 0;
      const companionList = companionSpecs.map(s => `- ${s.desc}: \`${s.path}\``).join('\n');

      const devAgents = (config.roles.execution || []).map(r => {
        const isFrontend = r.role.toLowerCase().includes('frontend');
        let designContext = '';
        const shotCmdR = resolveScreenshotCommand(config);
        if (shotCmdR && /frontend|fullstack/i.test(r.role)) designContext += builderScreenshotInstructions(shotCmdR);

        if (isFrontend) {
          // Always include companion specs reference
          if (companionSpecs.length > 0) {
            designContext += `\n\n## COMPANION SPECS — READ BEFORE IMPLEMENTING\n\nThe following companion specs were written during the review flow. Read them all:\n${companionList}`;
          }

          // If Pencil design files exist, add design enforcement
          if (hasDesign) {
            const pwCli = config.features && config.features.playwright_cli;
            const screenshotInstr = pwCli
              ? `\n2. **Screenshot your implementation** with playwright-cli:\n\`\`\`bash\nplaywright-cli open http://localhost:${config.port || 3000}/<path>\nplaywright-cli resize 1440 900\nplaywright-cli screenshot --filename /tmp/impl.png --full-page\nplaywright-cli close\n\`\`\``
              : `\n2. **Screenshot your implementation**: Use Playwright at the same viewport:\n\`\`\`bash\nnpx playwright screenshot --viewport-size=1440,900 http://localhost:<port>/<path> /tmp/impl.png\n\`\`\``;
            designContext += `\n\n## VISUAL DESIGN — MANDATORY\n\nA Pencil visual design was created and approved by the project owner. You MUST follow it exactly.\n\nDesign files:\n${designFiles.map(f => '- `' + f + '`').join('\n')}\n\n### PENCIL MCP — CHECK BEFORE READING .pen FILES\nBefore reading any .pen design file, call \`get_editor_state\` to verify the Pencil MCP is available.\nIf the call fails (tool not found, connection refused, timeout), **STOP IMMEDIATELY**.\nDo NOT skip design verification. Do NOT proceed without reading the design.\nReport in your feedback: "BLOCKED: Pencil MCP unavailable — please start the Pencil app and re-run this step."\n\n### Rules:\n1. **Open and read the .pen design file** using the Pencil MCP tools (get_editor_state, batch_get) BEFORE writing any code\n2. **Match the design pixel-for-pixel** — colors, spacing, typography, layout, component structure\n3. **Do not invent your own visual style** — the Pencil design is the approved visual spec\n4. **If the design conflicts with the PRD**, follow the design (it was approved after the PRD)\n\n## SELF-VERIFICATION WITH HEATMAP — REQUIRED BEFORE REPORTING DONE\n\nYou MUST verify your implementation against the design before committing.\n\n1. **Export the design**: Use Pencil MCP \`export_nodes\` to export the design frame as PNG at 2x scale to \`/tmp/design.png\`${screenshotInstr}\n3. **Run the heatmap diff** (see docs/wow/web-design-workflow.md for the script)\n4. **If match < 85%**: Fix the top discrepancies and re-run\n5. **If match >= 85%**: Commit and report the match percentage in your feedback`;
          }
        }

        return {
          role: r.role, branch: `${r.branch_prefix}-${prdId}`, window: r.role.toLowerCase().replace(/\s+/g, '-').slice(0, 15),
          status: 'pending', reportFeedback: true,
          instruction: `You are a ${r.role}. Read your role definition at .claude/commands/${r.command} first.\n\nImplement the changes for this PRD.\n\nPRD path: ${wf.prdPath}\nUse the /${r.skill} skill. Read the PRD and implement. Commit your changes.${designContext}`,
        };
      });
      wf.steps.implementation = { status: 'running', agents: launchWorkflowAgents(wf, devAgents, { useWorktrees: true }) };
      state.saveWorkflow(wf);
      return res.json({ workflow: wf });
    }

    if (wf.currentStep === 'implementation' && action === 'approve') {
      wf.steps.implementation.status = 'completed';
      wf.currentStep = 'merge_for_review';
      state.saveWorkflow(wf);
      return mergeDevBranches(wf, res);
    }

    if (wf.currentStep === 'merge_for_review' && action === 'retry') {
      return mergeDevBranches(wf, res);
    }

    if (wf.currentStep === 'code_review' && (action === 'launch' || (!action && wf.steps.code_review.status === 'pending'))) {
      const crAgent = [{
        role: 'Code Reviewer', window: 'code-review', status: 'pending', reportFeedback: true,
        instruction: (() => {
          // Build context about what triggered this review round
          const prevFixStep = wf.steps.fix_execution || wf.steps.fix_review || wf.steps.fix_qa || wf.steps.fix_security;
          const prevQA = wf.steps.qa_validation;
          const prevSecurity = wf.steps.security_audit;
          let reviewContext = '';
          if (wf.round > 1 && prevFixStep) {
            // Sequential fix execution stores completed task feedback in completedTasks[].agentFeedback,
            // not in .agents (which is cleared after each task). Read from both sources to be safe.
            const completedTaskFeedback = (prevFixStep.completedTasks || [])
              .flatMap(t => t.agentFeedback || [])
              .filter(a => a.feedback)
              .map(a => `${a.role}: ${a.feedback}`)
              .join('\n\n');
            const agentFeedback = (prevFixStep.agents || []).filter(a => a.feedback).map(a => `${a.role}: ${a.feedback}`).join('\n\n');
            const fixFeedback = completedTaskFeedback || agentFeedback;
            reviewContext = `\n\n## THIS IS A RE-REVIEW (Round ${wf.round})\nFocus on verifying the fixes from the previous round. Do not re-raise issues that were already fixed.\n\n### Previous fix reports:\n${fixFeedback}`;
            if (prevQA && prevQA.agents) {
              const qaFb = prevQA.agents.filter(a => a.feedback).map(a => a.feedback).join('\n');
              if (qaFb) reviewContext += `\n\n### QA issues that prompted the fixes:\n${qaFb}`;
            }
            if (prevSecurity && prevSecurity.agents) {
              const secFb = prevSecurity.agents.filter(a => a.feedback).map(a => a.feedback).join('\n');
              if (secFb) reviewContext += `\n\n### Security issues that prompted the fixes:\n${secFb}`;
            }
          }
          // Add design conformance check if a Pencil design file exists in the
          // Companion Specs section (heading matched by NAME; legacy §10 fallback)
          let designCheck = '';
          try {
            const prdContent = fs.readFileSync(path.join(docsPath, wf.prdPath || ''), 'utf8');
            let section10Match = prdContent.match(/^##\s+[^\n]*\bcompanion\s+specs?\b[^\n]*\n([\s\S]*?)(?=\n## |(?![\s\S]))/im);
            if (!section10Match) section10Match = prdContent.match(/## §?10[.\s].*?\n([\s\S]*?)(?=\n## §?\d|$)/);
            if (section10Match) {
              const penFiles = [];
              for (const line of section10Match[1].split('\n')) {
                if (/\|\s*Done\s*\|/i.test(line) && /\.pen\b|pencil|visual design/i.test(line)) {
                  const cells = line.split('|').map(c => c.trim()).filter(c => c);
                  if (cells.length >= 3) penFiles.push(cells[cells.length - 1]);
                }
              }
              if (penFiles.length > 0) {
                designCheck = `\n6. **DESIGN CONFORMANCE** — A Pencil visual design was approved for this PRD (${penFiles.join(', ')}). Verify that frontend code matches the approved design. Check: colors, spacing, typography, layout, component structure. If the implementation deviates from the design without justification, mark it BLOCKING.`;
              }
            }
          } catch {}

          if (wf.round > 1 && reviewContext) {
            // Re-review: targeted single-pass, no parallel sub-agents
            return `## YOU ARE A CODE REVIEWER — NOT A FIX AGENT — READ THIS FIRST\n\n**Your job is to review code changes and report findings. You do NOT write code. You do NOT fix bugs. You do NOT modify files. You read the diff, identify issues, and submit a structured review.**\n\n**FORBIDDEN FEEDBACK FORMAT** — your feedback will be REJECTED if you use any of these patterns (FIX-REPORT format used by Dev agents — wrong for reviewers):\n- \`**All issues addressed:** yes|no\` / \`**Committed:** <hash>\` / \`### Changes\` listing files you modified\n- Any phrasing that implies you made code changes\n\n**REQUIRED FEEDBACK FORMAT** — your feedback MUST contain:\n- \`**Approved:** yes | no\`\n- \`**Blocking:** N  |  **Medium:** N  |  **Low:** N\`\n- \`### Summary\`, \`### Findings\`, \`### Action Items\` sections\n\n**IF YOU SEE A BUG:** REPORT it as a finding with severity (BLOCKING / MEDIUM / LOW) and an Action Item naming the role responsible. DO NOT fix it yourself.\n\n---\n\nYou are a Code Reviewer doing a targeted re-review.\n\nDo NOT use the /code-review skill and do NOT launch parallel sub-agents. Do a single-pass focused review.\n\nPRD path: ${wf.prdPath}\n${reviewContext}\n\n## YOUR TASK\nVerify that each fix listed above actually resolves the issue it claims to fix. Read the relevant changed files directly. Check for regressions introduced by the fixes. Do not re-audit code that was already approved in round 1.\n\n## OUTPUT FORMAT (machine-parsed — use exactly)\n\n## Review: Code Reviewer\n\n**Approved:** yes | no\n**Blocking:** N  |  **Medium:** N  |  **Low:** N\n\n### Summary\n[1-3 sentences]\n\n### Findings\n[Only issues with the fixes. If fixes are clean, say "All blocking issues from round 1 are resolved."]\n\n### Action Items\n- [ ] [role] — description`;
          }
          // Bugfix round 1: a bug fix is a small, targeted diff — the heavy
          // /code-review skill fan-out (parallel sub-agents + full AC-mapping +
          // 7-angle recall, sized for feature PRDs) makes code_review outrun the
          // fix and QA steps for no added signal. Use a single-pass, diff-scoped
          // focused review instead (mirrors what the round-2 re-review already
          // does). Escape hatch: set code_review.bugfix_full_review: true to
          // force the full skill review for a project that wants it. Round 2+
          // bugfix already takes the re-review branch above.
          if (wf.type === 'bugfix' && !(config.code_review && config.code_review.bugfix_full_review === true)) {
            return `## YOU ARE A CODE REVIEWER — NOT A FIX AGENT — READ THIS FIRST\n\n**Your job is to review the bug fix in this branch and report findings. You do NOT write code. You do NOT fix bugs. You do NOT modify files. You read the diff, identify issues, and submit a structured review.**\n\n**FORBIDDEN FEEDBACK FORMAT** — your feedback will be REJECTED if you use any of these patterns (FIX-REPORT format used by Dev agents — wrong for reviewers):\n- \`**All issues addressed:** yes|no\` / \`**Committed:** <hash>\` / \`### Changes\` listing files you modified\n- Any phrasing that implies you made code changes\n\n**REQUIRED FEEDBACK FORMAT** — your feedback MUST contain:\n- \`**Approved:** yes | no\`\n- \`**Blocking:** N  |  **Medium:** N  |  **Low:** N\`\n- \`### Summary\`, \`### Findings\`, \`### Action Items\` sections\n\n**IF YOU SEE A BUG:** REPORT it as a finding with severity (BLOCKING / MEDIUM / LOW) and an Action Item naming the role responsible. DO NOT fix it yourself.\n\n---\n\nYou are a Code Reviewer reviewing a BUG FIX — a small, targeted change. Do a SINGLE-PASS focused review. Do NOT use the /code-review skill and do NOT launch parallel sub-agents; that fan-out is reserved for feature PRDs.\n\nBug item: ${wf.prdPath}\n\n## SCOPE — the fix diff only\nReview ONLY the changes this fix introduced: \`git diff ${wf.defaultBranch || 'main'}...HEAD\`. Do not audit pre-existing code or suggest out-of-scope refactors.\n\n## WHAT TO CHECK (focused — not an exhaustive audit)\n1. **The fix is correct** — it resolves the bug described in the item, across the inputs the bug covers (not just the one path demoed).\n2. **A regression test was added** — the bug-fix discipline requires a test that FAILS without the fix and PASSES with it. Verify such a test exists in the diff and genuinely exercises the bug's trigger; if it is missing or doesn't cover the reported failure, mark it BLOCKING.\n3. **No collateral breakage** — the change doesn't weaken/remove adjacent behavior, drift a shared contract, or leak test scaffolding into production.\n4. **Acceptance** — the fix meets the item's Acceptance criteria (read ${wf.prdPath}).\nBe conservative with BLOCKING. If the fix is correct and tested, say APPROVE.\n\n## OUTPUT FORMAT (machine-parsed — use exactly)\n\n## Review: Code Reviewer\n\n**Approved:** yes | no\n**Blocking:** N  |  **Medium:** N  |  **Low:** N\n\n### Summary\n[1-3 sentences]\n\n### Findings\n[Issues with the fix or its regression test. If clean, say so.]\n\n### Action Items\n- [ ] [role] — description\n\nThis is round ${wf.round}.${reviewContext}`;
          }
          return `## YOU ARE A CODE REVIEWER — NOT A FIX AGENT — READ THIS FIRST\n\n**Your job is to review code changes and report findings. You do NOT write code. You do NOT fix bugs. You do NOT modify files. You read the diff, identify issues, and submit a structured review.**\n\n**FORBIDDEN FEEDBACK FORMAT** — your feedback will be REJECTED if you use any of these patterns (FIX-REPORT format used by Dev agents — wrong for reviewers):\n- \`**All issues addressed:** yes|no\` / \`**Committed:** <hash>\` / \`### Changes\` listing files you modified\n- Any phrasing that implies you made code changes\n\n**REQUIRED FEEDBACK FORMAT** — your feedback MUST contain:\n- \`**Approved:** yes | no\`\n- \`**Blocking:** N  |  **Medium:** N  |  **Low:** N\`\n- \`### Summary\`, \`### Findings\`, \`### Action Items\` sections\n\n**IF YOU SEE A BUG:** REPORT it as a finding with severity (BLOCKING / MEDIUM / LOW) and an Action Item naming the role responsible. DO NOT fix it yourself. The fix happens in a separate fix_execution step by Dev agents.\n\n---\n\nYou are a Code Reviewer. Review the code changes in this branch.\n\nPRD path: ${wf.prdPath}\nUse the /code-review skill at ${(config.code_review && config.code_review.effort) || 'high'} effort — a multi-angle, recall-biased pass: surface every plausible issue then verify, don't stop at the first few. Review all changes, check for quality, correctness, and adherence to project standards.\n\n## REVIEW SCOPE RULES\n1. **Only review code changes in this branch** — do not review pre-existing code or suggest refactors outside the PRD scope.\n2. **Check the PRD's "Out of scope" section** — do not raise issues about excluded items.\n3. **Classify findings** as BLOCKING or NON-BLOCKING. Be conservative with BLOCKING.\n4. **If code is correct, say "APPROVE."** Do not invent concerns.\n5. **Use the structured review format** from AGENTS.md.${designCheck}\n7. **ACCEPTANCE CRITERIA COVERAGE** — Read the PRD and verify that EVERY acceptance criterion has corresponding code changes. If an AC has no implementation at all, mark it BLOCKING. Include an "AC Coverage" section in your review listing each AC and whether it's covered by the code changes.\n8. **MOCK-ONLY COVERAGE** — Check if any acceptance criteria that depend on external services (LLM calls, third-party APIs, hardware) are only tested with mocked responses. Flag these as "MOCK-ONLY — real integration unverified" in your review so they are flagged for manual testing during demo review. Not all projects use mocks — only flag this when the project's tests actually mock external dependencies.\n9. **MULTI-ANGLE RECALL** — cover these angles explicitly (each has shipped real merged defects): (a) correctness across ALL entity/type variants the spec covers and BOTH directions of every toggle — not just the path the implementation took; (b) silent fail-safe drops (returns 200 while quietly discarding an invalid field); (c) removed or weakened prior behavior; (d) cross-file / contract drift; (e) altitude — a third copy of logic that will drift; (f) dead / unused error contracts; (g) test scaffolding leaked into production (env hooks, ungated test seams).\n10. ${suiteGuardrail.REVIEW_RULE}\n\nThis is round ${wf.round}.${reviewContext}`;
        })(),
      }];
      wf.steps.code_review = { status: 'running', agents: launchWorkflowAgents(wf, crAgent, { useWorktrees: false, cwd: projectRoot }) };
      state.saveWorkflow(wf);
      return res.json({ workflow: wf });
    }

    if (wf.currentStep === 'code_review' && action === 'approve') {
      wf.steps.code_review.status = 'completed';
      // Bugfix runs code_review AFTER qa_validation, as the last gate before the
      // merge — advance FORWARD in its own sequence (→ merge_to_main), never back
      // into the execution review→qa fix loop below. When config.bugfix.auto_merge
      // is true, proceed straight into the merge via the same code path the manual
      // merge action runs (on any gate failure it surfaces the error identically);
      // default false stops at the manual merge_to_main gate, exactly like execution.
      if (wf.type === 'bugfix') {
        const next = nextStepInSequence(wf, config, 'code_review') || 'merge_to_main';
        wf.currentStep = next;
        if (!wf.steps[next]) wf.steps[next] = { status: 'pending' };
        if (next === 'merge_to_main' && config.bugfix && config.bugfix.auto_merge === true) {
          state.saveWorkflow(wf);
          return handleExecutionAdvance(wf, action, notes, res, body);
        }
        state.saveWorkflow(wf);
        return res.json({ workflow: wf, needsAdvance: true });
      }
      // Route to the coverage_matrix critic when the project's flow includes it
      // (web-app / api-only / mobile-app); otherwise fall straight through to QA.
      const crExecSteps = (config.workflow && config.workflow.execution) || [];
      if (crExecSteps.includes('coverage_matrix')) {
        wf.currentStep = 'coverage_matrix';
        wf.steps.coverage_matrix = { status: 'pending', agents: [] }; // reset for re-run after fix loop
        state.saveWorkflow(wf);
        return res.json({ workflow: wf, needsAdvance: true });
      }
      wf.currentStep = 'qa_validation';
      wf.steps.qa_validation = { status: 'pending', agents: [] }; // reset for re-run after fix loop
      // Fall through to launch QA
    }

    // ─── Coverage-matrix critic (ADVISORY — post-implementation backstop) ─────
    // The full spec-derived AC×variant matrix is now enumerated and tested up
    // front at qa_tests (no cap), so this step is advisory: it re-checks coverage
    // against the REAL implementation and surfaces residual gaps (variants the
    // impl introduced, silent-drop paths) as NON-BLOCKING notes. It is not in
    // reviewSteps/REVIEW_SOURCE_STEPS, so it always auto-approves and never spawns
    // a fix loop — that grind is what moved the enumeration up front to qa_tests.
    if (wf.currentStep === 'coverage_matrix' && (action === 'launch' || (!action && wf.steps.coverage_matrix.status === 'pending'))) {
      const cmVariants = config.coverage_matrix && config.coverage_matrix.variants;
      const variantSection = cmVariants
        ? `\n\n## PROJECT VARIANT TAXONOMY (authoritative — enumerate these axes for every AC they touch)\n${typeof cmVariants === 'string' ? cmVariants : JSON.stringify(cmVariants, null, 2)}`
        : '';
      const cmAgent = [{
        role: 'Coverage Critic', window: 'coverage', status: 'pending', reportFeedback: true,
        instruction: `## YOU ARE A COVERAGE CRITIC — ADVISORY POST-IMPLEMENTATION CHECK — READ THIS FIRST

**Your findings are ADVISORY: they are surfaced for the operator and later steps, but they do NOT block the merge or trigger a fix loop.** The full spec-derived acceptance-criteria × variant matrix was already enumerated and tested BEFORE implementation, at the qa_tests step (read its coverage matrix in the qa_tests feedback — those cells are covered by definition; do not re-flag them). Your job now is the residual pass against the REAL implementation — catch what a pre-implementation, spec-only enumeration cannot:

1. **Implementation-introduced variants** — a branch, type, state, or error path the CODE added that the spec did not name, and that therefore has no test.
2. **Silent fail-safe drops** — a code path that returns success (200 / no error) while quietly discarding an invalid field or skipping work, where the only covering test asserts the happy path.

You do NOT write code, write tests, run tests, or fix bugs. Read the qa_tests coverage matrix + the implementation diff + the test files, and report residual gaps.

PRD path: ${wf.prdPath}${variantSection}

## PROCESS

1. Read the qa_tests coverage matrix (in the qa_tests step feedback) — that is the already-covered cell set. Do NOT re-flag those cells.
2. Read the implementation diff. For each new branch / type / state / error path it introduces, check that a test exercises it.
3. Check every input-accepting path for silent drops (success returned while input is discarded) and confirm a negative/rejection test exists.
4. Report residual gaps only — anything already in the qa_tests matrix is covered.

## FEEDBACK FORMAT — MANDATORY (machine-parsed; ADVISORY, non-blocking)

**Approved:** yes | no
**Blocking:** N  |  **Medium:** N  |  **Low:** N

### Residual Coverage Gaps
| Source | Cell | Covered? | Note |
|--------|------|----------|------|
| impl-introduced | <branch/type/state> | NO | no test for the code path added at <file:line> |
| silent-drop | <input field> | NO | handler returns success while dropping it; no rejection test |

### Summary
[Residual gaps beyond the qa_tests matrix, or "none — implementation matches the pre-enumerated matrix." Advisory; name the highest-risk one for the operator.]

### Action Items
- [ ] [QA] — add test: <cell> asserting <expected behavior / rejection>

Report honestly. Note: this step does NOT block — even Approved: no advances the workflow. The counts are recorded so the operator and final_review can weigh them.`,
      }];
      wf.steps.coverage_matrix = { status: 'running', agents: launchWorkflowAgents(wf, cmAgent, { useWorktrees: false, cwd: projectRoot }) };
      state.saveWorkflow(wf);
      return res.json({ workflow: wf });
    }

    // owner_checks: the owner's Done (approve), Skip, or Save for later
    // completes the run. Save for later keeps the checks on the Queue tab
    // (lib/saved-owner-checks.js). Anything else leaves it showing the list.
    if (wf.currentStep === OWNER_CHECKS_STEP) {
      if (action !== 'approve' && action !== 'skip' && action !== 'save_for_later') return res.json({ workflow: wf });
      if (action === 'save_for_later') {
        ensureSavedChecksIgnored();
        savedOwnerChecks.saveForLater(config.statePath, wf, (wf.steps[OWNER_CHECKS_STEP] || {}).checks || wf.ownerChecks);
      }
      finishOwnerChecks(wf, { approve: 'done', skip: 'skipped', save_for_later: 'saved' }[action]);
      writeWorklog(wf);
      state.saveWorkflow(wf);
      return res.json({ workflow: wf, completed: true });
    }

    if (wf.currentStep === 'coverage_matrix' && action === 'approve') {
      wf.steps.coverage_matrix.status = 'completed';
      wf.currentStep = 'qa_validation';
      wf.steps.qa_validation = { status: 'pending', agents: [] }; // reset for re-run after fix loop
      // Fall through to launch QA
    }

    if (wf.currentStep === 'coverage_matrix' && action === 'send_to_devs') {
      const cmFeedback = (wf.steps.coverage_matrix.agents || []).filter(a => a.feedback).map(a => a.feedback).join('\n\n');
      launchFixPlan(wf, 'coverage_matrix', cmFeedback, notes, prdId);
      return res.json({ workflow: wf });
    }

    if (wf.currentStep === 'qa_validation' && (action === 'launch' || action === 'approve' && wf.steps.qa_validation.status === 'pending')) {
      startDevServers(wf, projectRoot);
      // Post-implementation test execution — use the standalone-category QA
      // (skill: qa) which loads the test-runner identity, NOT the
      // review-category one (skill: qa_review) which loads the testability-
      // review identity and pulls the agent into methodology critique mode.
      // Mobile-app preset defines both; without category preference we'd hit
      // the review one first and the agent would do spec review instead of
      // running xcodebuild — the root cause of the recurring "QA stalled
      // doing methodology review" failure on example-ios.
      const qaRole = require('../config').findRole(config, 'QA', 'standalone');
      const skill = qaRole ? qaRole.skill : 'qa';
      // Dev server URLs for QA — stated ONLY when the workflow actually started
      // one. `wf.devServerPorts` is populated by startDevServers, which runs for
      // worktree-based execution runs with `dev_commands` configured. A bugfix
      // run works in the project root and starts nothing, and a project with no
      // `dev_commands` has nothing to start either way.
      //
      // This section used to assert "Worktree dev servers are already running on
      // offset ports" unconditionally and fall back to a hardcoded 5173/4000.
      // On hello-world (HW-003, 2026-08-09) that produced a QA agent pointing
      // playwright-cli at an invented http://localhost:5173, getting
      // ERR_CONNECTION_REFUSED, and reporting it as a blocking finding — while
      // the project actually serves on 4173 via Playwright's own `webServer`.
      // The fix planner then correctly spotted the mismatch and aimed a fix task
      // at the PROJECT, i.e. at changing a working repo to match a prompt that
      // was wrong. Third instance of one pattern: a prompt asserting a
      // capability that is not there. Say what is true, or say nothing.
      const ports = wf.devServerPorts || {};
      const hasDevServers = Object.keys(ports).length > 0;
      // The same roles the agents' E2E_BASE_URL / BACKEND_URL come from, so the
      // prompt and the environment name the same servers.
      const { frontend: frontendUrl, backend: backendUrl } = devPorts.devServerUrls(ports, config.dev_commands);
      const devServerSection = hasDevServers
        ? `\n\n## DEV SERVER PORTS\n\nThe workflow started these dev servers for this run:\n`
          + Object.entries(ports).map(([name, port]) => `- ${name}: http://localhost:${port}`).join('\n')
          + `${frontendUrl ? `\n\nFrontend: ${frontendUrl}` : ''}${backendUrl ? `\nBackend:  ${backendUrl}` : ''}`
        : `\n\n## DEV SERVERS — NONE STARTED\n\n`
          + `The workflow did **not** start a dev server for this run, and there is no URL to assume. `
          + `Do NOT guess a port: a connection refused on a port nobody is serving is not a defect, `
          + `and reporting it as one blocks the run on something no developer can fix.\n\n`
          + `If a step genuinely needs the app served (a browser visual smoke), start it yourself from `
          + `the project's own configuration rather than inventing one — check \`package.json\` scripts `
          + `(e.g. a \`serve\`/\`dev\`/\`preview\` script) and the E2E runner's config (Playwright's `
          + `\`webServer\` block names both the command and the port it expects). Use that port. `
          + `Many E2E suites start the server themselves, in which case running the suite is enough.\n\n`
          + `If you cannot serve it from the project's own configuration, say so and skip the browser `
          + `check — that is an environment characteristic of this run, NOT a finding.`;
      const playwrightConfigs = findPlaywrightConfigs(projectRoot);
      const preTestCmd = config.pre_test_command || '';
      const preTestSection = preTestCmd ? `\n\n## PRE-TEST SETUP\n\nRun this command FIRST before any tests:\n\`\`\`\n${preTestCmd}\n\`\`\`\nThis ensures test dependencies (browsers, tools) are available in the worktree.` : playwrightConfigs.length ? '\n\n## PRE-TEST SETUP\n\nBefore running E2E tests, ensure Playwright browsers are installed in the worktree:\n```\nnpx playwright install chromium\n```' : '';
      // Extract test file list from qa_tests feedback to focus validation
      const qaTestFeedback2 = (wf.steps.qa_tests?.agents || []).map(a => a.feedback || '').join('\n');
      const testFileMatches2 = qaTestFeedback2.match(/`([^`]+\.test\.[^`]+)`/g) || [];
      const testFiles2 = testFileMatches2.map(m => m.replace(/`/g, ''));

      // Check if E2E tests were already run during task execution (e.g. a "verify E2E" task)
      const taskStates = wf.taskExecution?.taskStates || {};
      const taskE2EFeedback = Object.values(taskStates)
        .flatMap(ts => (ts.agents || []).filter(a => a.feedback))
        .filter(a => /e2e|playwright|\.spec\./i.test(a.instruction || '') || /e2e|playwright|\.spec\./i.test(a.feedback || ''))
        .map(a => a.feedback).join('\n');
      const e2eAlreadyRan = taskE2EFeedback.length > 200; // substantial E2E feedback exists

      // A broken change can make most of an E2E suite fail, each test only after its full timeout: one
      // run spent over an hour that way on a one-worker suite. Every E2E run QA starts stops at a cap.
      const e2eFailFast = `\n\n${e2eScopeLib.failFastRule()}`;
      // The full E2E suite runs nightly, not here (lib/e2e-scope.js): step 3
      // below says which specs, so this pointer only sends the agent there.
      const e2eChanged = e2eScopeLib.e2eScope(config) === 'changed';
      const e2eInstruction = e2eAlreadyRan
        ? `\n\n**E2E tests were already run during task execution — do NOT re-run them.** The results are included below for reference. Only re-run E2E if the task execution report indicates they were NOT completed.\n\n### E2E results from task execution:\n${taskE2EFeedback.slice(0, 3000)}${e2eFailFast}`
        : e2eChanged
          ? '\nThen run the E2E specs as step 3 below says: only those this branch adds or modifies.'
          : (playwrightConfigs.length
            ? '\nThen run any E2E/Playwright .spec.* files written for this PRD.'
            : '\nThen run any browser or E2E tests written for this PRD, through the project\'s own test scripts.') + e2eFailFast;

      // qa_validation.js_scope=changed: the JS tests the branch can affect, not
      // the whole suite, which the project's CI runs (lib/js-test-scope.js).
      let jsScopeChanged = null;
      if (config.qa_validation && config.qa_validation.js_scope === 'changed') {
        try {
          jsScopeChanged = require('child_process').execFileSync('git', ['diff', '--name-only', '--diff-filter=AM', `${wf.defaultBranch || 'main'}...${wf.branch || 'HEAD'}`], { cwd: projectRoot, encoding: 'utf8' })
            .split('\n').map((l) => l.trim()).filter(Boolean);
        } catch (_) { jsScopeChanged = null; }
      }
      const jsScopeSection = jsTestScope.jsScopeSection(config, { projectRoot, changedFiles: jsScopeChanged, baseBranch: wf.defaultBranch || 'main' });

      // qa_validation.path_suites: a device suite (the Android gate) runs only
      // when the branch touches its paths, as for the builder (suite-scope.js).
      // The iOS suite is not listed here: QA already decides that one itself
      // (nativeSuiteRelevance, below), by the same rule.
      const pathSuites = suiteScope.deviceSuites({ qa_validation: config.qa_validation }, projectRoot);
      let deviceSuitesSection = '';
      if (pathSuites.length) {
        let suiteChanged = null;
        try {
          suiteChanged = require('child_process').execFileSync('git', ['diff', '--name-only', `${wf.defaultBranch || 'main'}...${wf.branch || 'HEAD'}`], { cwd: projectRoot, encoding: 'utf8' })
            .split('\n').map((l) => l.trim()).filter(Boolean);
        } catch (_) { suiteChanged = null; }
        const results = suiteScope.classifySuites(pathSuites, suiteChanged);
        for (const r of results) console.log(`[qa-suite] ${suiteScope.formatLine(r)}`);
        deviceSuitesSection = suiteScope.qaSection(results);
      }

      const testFileList2 = testFiles2.length > 0
        ? `\n\n## TEST FILES TO RUN\nThese unit test files were written by the QA step for this PRD:\n${testFiles2.map(f => `- ${f}`).join('\n')}\n\nRun these FIRST. ${jsScopeSection ? 'Then run the scoped JS tests in QA SCOPE — CHANGED JS TESTS ONLY below, not the whole suite.' : 'If they all pass, run the broader unit test suite (vitest/jest) to check for regressions.'}${e2eAlreadyRan ? '' : e2eInstruction}`
        : '';

      let qaRoundContext2 = '';
      // A round after a fix that changed nothing re-runs only the checks behind
      // the open findings (lib/qa-unchanged.js). Checked before this round
      // records its own commit.
      const qaUnchanged = wf.round > 1 ? qaUnchangedLib.unchangedSinceLastQa(projectRoot, wf.lastQaReport) : null;
      wf.qaTestedHead = qaUnchangedLib.headOf(projectRoot);
      // Auto-advance holds this round rather than send it back to the devs.
      if (qaUnchanged) wf.qaUnchangedRound = wf.round;
      else delete wf.qaUnchangedRound;
      if (wf.round > 1) {
        const prevFix = wf.steps.fix_execution || wf.steps.fix_plan;
        const fixFeedback = prevFix ? (prevFix.agents || []).filter(a => a.feedback).map(a => a.feedback).join('\n') : '';
        if (qaUnchanged) {
          console.log(`[workflow] qa_validation round ${wf.round}: no change since round ${qaUnchanged.round} (${String(qaUnchanged.head).slice(0, 8)}) — targeted re-check, not the full suite`);
          qaRoundContext2 = qaUnchangedLib.unchangedRoundSection({ round: wf.round, last: qaUnchanged, fixFeedback });
        } else if (fixFeedback) qaRoundContext2 =`\n\n## THIS IS RE-VALIDATION (Round ${wf.round}) — RE-RUN, DO NOT RE-ANALYSE\n\n**You MUST re-execute the full test suite from scratch.** Do not cite round-${wf.round - 1} test results, do not "verify the fix reports against the spec", do not produce a methodology review. The fix-execution step claims the failures are resolved; your job is to PROVE that by re-running the tests and capturing fresh \`N passed / N failed\` output, plus re-doing the visual smoke and confirming the round-${wf.round - 1} runtime warnings (e.g. \`[Invalid Configuration]\`) are GONE on this round's launch.\n\nThe approval gate will reject feedback without fresh test-count output. The visual smoke from round ${wf.round - 1} is invalid — capture new screenshots and inspect for the same issues you flagged before.\n\n### Round ${wf.round - 1} fix reports (context only — do NOT trust them; verify by running tests):\n${fixFeedback}`;
        // In a lean run the same agent also re-reviews the fix; this section is
        // only about the test run, and Part 2 says how to review.
        if (fixFeedback && !qaUnchanged && jsScopeSection) qaRoundContext2 += '\n\n(For JS tests, "the full test suite" here means the scope in QA SCOPE — CHANGED JS TESTS ONLY below, recomputed for this round; not `npm test`.)';
        if (fixFeedback && lean.isLean(wf)) qaRoundContext2 += '\n\n(This section covers the test run. Reviewing the fixes themselves is Part 2, at the end of this prompt.)';
      }

      // Owner notes for this round (lib/qa-owner-notes.js): taken once, shown
      // at the top of the prompt, and kept on the step for the record.
      const qaOwnerTaken = qaOwnerNotes.take(wf);
      if (qaOwnerTaken.record) console.log(`[workflow] qa_validation round ${wf.round || 1}: carries owner notes (${qaOwnerTaken.record.text.length} chars)`);

      // Check if PRD has visual designs and playwright-cli is enabled
      let qaVisualSection2 = '';
      const hasBrowserTesting2 = config.features && config.features.playwright_cli;
      if (hasBrowserTesting2) {
        try {
          const qaPrdContent2 = fs.readFileSync(path.join(docsPath, wf.prdPath || ''), 'utf8');
          const qaS10_2 = qaPrdContent2.match(/## 10[.\s].*?\n([\s\S]*?)(?=\n## \d|$)/);
          if (qaS10_2 && /\.pen\b|pencil|visual design/i.test(qaS10_2[1])) {
            qaVisualSection2 = `\n\n## VISUAL VERIFICATION — REQUIRED\nThis PRD has an approved Pencil design. After running tests, use the \`qa-browser-testing\` skill to screenshot key pages and verify visual correctness.\nUse \`playwright-cli\` to screenshot at desktop (1440×900) and mobile (390×844) viewports. Verify all key states: default, error, empty, loading.\nInclude screenshot paths in your feedback as evidence.\n\n### PENCIL MCP — CHECK FIRST\nIf you need to export or read .pen design files for heatmap comparison, first call \`get_editor_state\` to verify the Pencil MCP is available. If it fails, **STOP IMMEDIATELY** and report: "BLOCKED: Pencil MCP unavailable — please start the Pencil app and re-run this step." Do NOT skip visual verification.`;
          }
        } catch {}
      }
      const browserSkillRef2 = hasBrowserTesting2 ? ' Use the `qa-browser-testing` skill for any browser-based verification.' : '';

      // Visual smoke / launch-console check — gated on an actual launchable target
      // (browser via playwright_cli, or an iOS simulator). Without this gate the
      // instruction below is unconditional, so on a project with NEITHER (e.g. an
      // Electron desktop app with playwright_cli:false and no simulator config —
      // launch-studio, 2026-07-21) the QA agent tries to launch a browser anyway,
      // gets "No browser is available", and reports it as a BLOCKING finding per
      // the "Runtime warnings are BLOCKING" language. That finding is never
      // code-fixable (it's an environment characteristic, not a defect), so
      // fix_plan correctly returns 0 tasks every round and the workflow loops
      // qa_validation → fix_plan → override → qa_validation forever. Desktop apps
      // that need launch/console verification should wire it through their E2E
      // suite (e.g. Playwright `_electron`, run in step 3) instead of this step
      // trying to launch something ad hoc.
      // A desktop app has neither a browser nor a simulator; it can bring its
      // own capture instead (see screenshot-tool.js).
      const shotCmd2 = resolveScreenshotCommand(config);
      const hasVisualSmokeTarget2 = !!(hasBrowserTesting2 || (config.simulator && config.simulator.destination) || shotCmd2);
      // Name the tool, do not just say "capture screenshots". An agent given a
      // requirement with no runnable command attached picks its own way to
      // satisfy it, and the one it picks is whatever its CLI advertises: the
      // hello-world HW-003 QA agent (codex) reached for its built-in
      // `agent.browsers` runtime — which its own bundled skill tells it to try
      // "before falling back to standalone Playwright" — got "No browser is
      // available" in a headless tmux pane, and filed that as a BLOCKING defect.
      // playwright-cli was installed the whole time and never invoked once.
      const visualSmokeTool = hasBrowserTesting2
        ? `\n   - **Use \`playwright-cli\` for this** (it is installed and is the only browser this environment has). Point it at the app's URL — the dev-server section above says whether one is running and, if not, how to serve it from the project's own configuration: \`playwright-cli open <url>\`, \`playwright-cli resize 1440 900\` / \`resize 390 844\`, \`playwright-cli screenshot --filename <path>\`. Do NOT use a CLI-native or in-app browser tool (\`agent.browsers\`, Computer Use, an "in-app browser" skill) — there is no such browser in this session and it will fail with "No browser is available". That failure is an environment characteristic, NOT a defect: if you hit it, you used the wrong tool — switch to \`playwright-cli\` rather than reporting a finding.`
        : shotCmd2
          ? qaScreenshotInstructions(shotCmd2, path.basename(wf.prdPath || '', '.md'))
          : '';
      const visualSmokeSection2 = hasVisualSmokeTarget2
        ? `\n4. **Visual smoke — REQUIRED for visual PRDs** (see your /${skill} role's "Visual smoke" section for the full protocol).${visualSmokeTool}\n   - If this PRD ships any visible UI surface, capture screenshots (simulator, browser, or the project's screenshot command — whichever is named above) of every AC surface and inspect for: fallback colors (e.g. system-blue tab tint, system-gray text), missing UI elements (gear icons rendering as blurred backgrounds, empty MetricRow cards, missing empty-state copy), letterbox / safe-area breaks, layout regressions vs the design bundle reference at \`design-system/project/<screen>.html\` if the project has one.\n   - Visual regressions are **BLOCKING** even if the XCUITest / Playwright suite is green. Accessibility queries return matches for invisible text — the visual smoke is the only check that catches "tests pass but the user sees a blank screen".\n   - Write screenshots to \`docs/pr-evidence/<PRD-basename>/visual/\` — that directory is gitignored and must NOT be committed; the files are a run artifact that only needs to exist on disk. The AC verification gate resolves cited paths against the working tree, so a missing directory still blocks it from marking visual ACs as MET.\n   - **Scope evidence to THIS PRD only.** Capture or regenerate evidence ONLY under \`docs/pr-evidence/<PRD-basename>/\`. Do NOT run other PRDs' screenshot/evidence-capture tests. If a test run leaves OTHER PRDs' committed evidence modified (PDFs/PNGs drift byte-wise even when visually identical), \`git checkout --\` those files before finishing — never commit cross-PRD evidence churn into this run.\n   - **Brand-token check (mechanical)**: for each visible color in your screenshots, confirm it appears in \`docs/brand/brand-guidelines.md\` or the project's locked palette. Any color NOT in the locked palette is a fallback render — BLOCKING (even if the asset catalog has the right hex values committed; namespace mismatches mean the production code reaches nil at runtime and tests don't catch it).\n5. **Runtime warnings are BLOCKING.** Scan the launch console output for warnings like \`[Invalid Configuration]\`, \`No color named\`, \`Could not load nib\`, asset-not-found patterns. Any such warning that fires on every app launch means the implementation has a structural bug that the test suite doesn't catch. Report as **Approved: no**, **Blocking: <n>**, NOT as a Medium finding.`
        : `\n4. **Visual smoke / launch-console check — NOT APPLICABLE to this project.** No browser (\`features.playwright_cli\` is false/unset) or iOS simulator target is configured, so there is no way to launch a browser or device here — do NOT attempt to (e.g. via a generic browser tool); it will fail with something like "No browser is available". That failure is an environment characteristic of this project, NOT a defect — do NOT report it as a blocking (or any) finding. If this project has its own launch/console verification (e.g. an Electron E2E suite using Playwright \`_electron\`), that already ran as part of step 3 — rely on its output instead. Any console/runtime warnings surfaced by the test suite itself in steps 1-3 are still BLOCKING; only the ad hoc "launch it and look" check is skipped.`;

      // iOS-specific QA guidance — injected only when the project has a pinned
      // simulator destination (i.e. config.simulator.destination is set).
      // Captures the lessons from the example-ios PRD-009 QA stall (2026-05-23):
      // (a) agent spawned 3 duplicate xcodebuild processes because grep-piped
      //     output looked frozen; (b) name-based -destination lookup was brittle;
      //     (c) no parallel testing flag = 2x runtime; (d) Bash Monitors
      //     waiting on xcodebuild created the "no output, must be stuck" loop.
      // PRD-001 backlog: qa_validation.scope='new-uitests' narrows XCUITest to
      // only new/modified test files in this branch (full unit-test target still
      // runs, unless the branch changes only test code). Regression XCUITests are run manually via Operations → UITests
      // tab before merge. Saves 20-40 min per QA round on iOS-sized projects.
      const qaScope = (config.qa_validation && config.qa_validation.scope) || 'full';
      // Resolve the .xcodeproj and scheme ONCE, here, before anything derives a
      // target name from them.
      //
      // This used to happen further down, after the scope section had already
      // built its own scheme with `|| '<Scheme>'` — a placeholder that reads
      // fine in a prompt ("substitute your project's scheme") and is fatal in an
      // argv. fazon sets no `simulator.scheme`, so the server spawned
      // `-only-testing:<Scheme>Tests`, xcodebuild aborted during target
      // resolution in 683ms, and zero tests ran (2026-08-29). Two resolutions of
      // one fact is the bug; there is now one.
      let suiteTarget = null;
      if (config.simulator && config.simulator.destination
          && (config.qa_validation && config.qa_validation.server_runs_suite) !== false) {
        suiteTarget = qaSuite.discoverProjectAndScheme({ projectRoot, simulator: config.simulator });
        if (suiteTarget.error) {
          console.warn(`[qa-suite] not running the suite server-side: ${suiteTarget.error}`);
          suiteTarget = null;
        }
      }
      // A branch that changes nothing the app builds from (a web-only story)
      // doesn't need the native suite at all: skip it, and tell the agent so,
      // instead of spending the one simulator for ~7 minutes on unchanged code.
      let nativeSkip = null;
      if (suiteTarget) {
        let changedFiles = null;
        try {
          const base = wf.defaultBranch || 'main';
          const head = wf.branch || 'HEAD';
          changedFiles = require('child_process').execFileSync('git', ['diff', '--name-only', `${base}...${head}`], { cwd: projectRoot, encoding: 'utf8' })
            .split('\n').map((l) => l.trim()).filter(Boolean);
        } catch (_) { changedFiles = null; }
        const rel = qaSuite.nativeSuiteRelevance({
          projectRoot, projectPath: suiteTarget.project, changedFiles,
          extraPaths: (config.qa_validation && config.qa_validation.native_suite_paths) || [],
        });
        if (!rel.relevant) {
          nativeSkip = rel;
          console.log(`[qa-suite] skipping the native suite: ${rel.reason}`);
        }
      }
      const hoistSuite = !!suiteTarget && !nativeSkip;
      // Parallel XCUITest cloning halves wallclock but, on some iOS-26 simulator
      // cohorts, the clones crash on boot (FBSOpenApplicationServiceError cascade),
      // making tests flaky and tripping the QA gate run after run. Let a project
      // dial it down: config.simulator.parallel_testing = false → serial (no clones,
      // no cascade); a number → capped worker count; unset/true → full parallel.
      const _pt = config.simulator && config.simulator.parallel_testing;
      // One source of truth for the flags: qa-suite-run builds the argv the
      // server actually spawns, and the prompt's display string is derived from
      // it rather than hand-written a second time.
      const parallelFlag = qaSuite.parallelArgs(_pt).join(' ');
      // Collected while composing the scope section so the server can run the
      // same scoped invocation the prompt used to describe.
      let qaScopeTargets = null;
      let qaScopeSection = '';
      if (qaScope === 'new-uitests' && config.simulator && config.simulator.destination) {
        try {
          const { execFileSync } = require('child_process');
          // The tests the branch adds, and in the test files it modifies only
          // the tests that reach the changed code (uitest-scope.js). The
          // builder ran the same list from the same code.
          const uiScope = uitestScope.computeUiTestScope({ cwd: projectRoot, base: 'main' });
          for (const f of uiScope.files) {
            console.log(`[qa-suite] XCUITest scope: ${f.file} — ${f.mode === 'methods' ? `${f.ids.length} test(s)` : f.mode === 'classes' ? 'whole class' : 'nothing'} (${f.reason})`);
          }
          const testClasses = uiScope.ids;
          // Identify the unit-test target from project config; fall back to the
          // <Scheme>Tests convention derived from config.simulator.scheme.
          // Prefer the resolved target. `<Scheme>` survives only as prompt text
          // for the agent-run path, where a human-readable "substitute this"
          // placeholder is the point — it must never reach an argv.
          const iosScheme = (suiteTarget && suiteTarget.scheme)
            || (config.simulator && config.simulator.scheme) || '<Scheme>';
          const iosProject = (suiteTarget && suiteTarget.project)
            || (config.simulator && config.simulator.project) || `ios/${iosScheme}.xcodeproj`;
          const unitTarget = (config.qa_validation && config.qa_validation.unit_test_target) || `${iosScheme}Tests`;
          // A branch that changes only test code runs only the test classes it
          // adds or modifies, not the whole unit target (qa-suite-run.js).
          let testOnly = null;
          try {
            const changes = execFileSync('git', ['diff', '--name-status', '--no-renames', 'main...HEAD'], { cwd: projectRoot, encoding: 'utf8' })
              .split('\n').map(l => l.trim()).filter(Boolean)
              .map(l => { const [status, file] = l.split('\t'); return { status: status[0], file }; });
            const { watched } = qaSuite.nativeSuiteRelevance({
              projectRoot, projectPath: iosProject, changedFiles: changes.map(c => c.file),
              extraPaths: (config.qa_validation && config.qa_validation.native_suite_paths) || [],
            });
            let pbxprojDiff = null;
            try {
              pbxprojDiff = execFileSync('git', ['diff', 'main...HEAD', '--', `${iosProject}/project.pbxproj`], { cwd: projectRoot, encoding: 'utf8' });
            } catch (_) { pbxprojDiff = null; }
            testOnly = qaSuite.testOnlyBranchScope({
              changes, watched, projectPath: iosProject, pbxprojDiff,
              readFile: (f) => fs.readFileSync(path.join(projectRoot, f), 'utf8'),
            });
            console.log(`[qa-suite] test-only branch: ${testOnly.testOnly ? `yes, running ${testOnly.classes.length} test class(es)` : `no, ${testOnly.reason}`}`);
          } catch (e) {
            testOnly = null;
          }
          // testOnly lists every changed test CLASS, UI ones included. Its UI
          // entries are replaced by the narrower list above, or a modified UI
          // class would run whole again.
          const isUiTarget = (id) => /UITests$/.test(String(id).split('/')[0]);
          const scopeTargets = testOnly && testOnly.testOnly
            ? [...new Set([...testOnly.classes.filter(c => !isUiTarget(c)), ...testClasses])]
            : [unitTarget, ...testClasses];
          const onlyTestingFlags = scopeTargets
            .map(c => `  -only-testing:${c}`)
            .join(' \\\n');
          qaScopeTargets = scopeTargets;
          const testOnlySection = testOnly && testOnly.testOnly
            ? `**This branch changes only test code** (no app source; its project.pbxproj changes only add or remove those test files), so the full unit target (\`${unitTarget}\`) does not run either: unchanged app code cannot make an unchanged test give a different result. Only the test classes this branch adds or modifies run:\n${scopeTargets.map(c => '- `' + c + '`').join('\n')}\n\nxcodebuild still builds every test target, so a test that no longer compiles still fails the run. Do not run the rest of the unit target yourself.`
            : '';
          qaScopeSection = `\n\n## QA SCOPE — NEW UITests ONLY (qa_validation.scope=new-uitests)

Regression XCUITests take 20-40 min and aren't validating *this PRD's* surface — they're re-running unrelated tests that haven't changed. Skip them this round; the operator runs full regression manually via the **Operations → UITests** tab before pushing to remote.

This branch adds or modifies these XCUITests (vs \`main\`): new test files in full, and in modified ones only the tests that reach the changed code:
${testClasses.length > 0 ? testClasses.map(c => '- `' + c + '`').join('\n') : '- _(none — only unit tests will run this round)_'}

**Use this scoped invocation INSTEAD of the broad command in §5:**

\`\`\`
xcodebuild test \\
  -project ${iosProject} \\
  -scheme ${iosScheme} \\
  -destination "$BUILD_STUDIO_SIMULATOR_DESTINATION" \\
  ${parallelFlag} \\
${onlyTestingFlags} \\
  2>&1 | tee /tmp/qa-test-output.log
\`\`\`

${testOnlySection || `The first \`-only-testing:${unitTarget}\` flag scopes to all unit tests in the unit-test target; subsequent \`-only-testing:Target/Class[/test]\` flags scope XCUITest to just the new and changed tests.`} Any pre-existing XCUITest unchanged in this branch is intentionally excluded — that coverage runs in the manual regression step.`;
        } catch (e) {
          console.warn('[workflow] qa_validation.scope=new-uitests: could not compute scoped tests:', e.message);
        }
      }

      // Can the SERVER run the suite instead of the agent? When it can, every
      // instruction below about launching, tailing and polling xcodebuild is
      // not just unnecessary, it is the thing that cost 10.8M cache-read tokens
      // on one FAZ-286 run (see qa-suite-run.js). Those points stay in the
      // prompt only for the fallback path, where the agent really does run it.
      // Opt out per project with qa_validation.server_runs_suite: false.
      // (suiteTarget / hoistSuite are resolved above, before the scope section
      //  derives any target name from the scheme.)
      const iosTestingSection = hoistSuite
        ? `\n\n## iOS TESTING — THE WORKFLOW RUNS THE SUITE, NOT YOU

This is an iOS project, and the workflow runs \`xcodebuild test\` itself before starting you. Its
result is in the section below.

1. **Do NOT launch xcodebuild.** The simulator handles one test session at a time; a second run
   queues behind the first, doubles wallclock and orphans simulator clones.
2. **Do NOT poll, tail or watch anything.** There is nothing in flight to watch. The run is over by
   the time you read this.
3. **Read the counts from the section below** and put them in your report. Open the log file only
   for a specific failure you need detail on.
4. If the suite genuinely needs re-running (you believe the result is stale or wrong), say so in
   your feedback and stop — do not re-run it yourself.`
        : (config.simulator && config.simulator.destination)
        ? `\n\n## iOS-SPECIFIC PROTECTIONS — READ THIS BEFORE RUNNING xcodebuild

This is an iOS project. xcodebuild has gotchas that have stalled QA on this project before. Follow these:

1. **One xcodebuild at a time.** Before launching xcodebuild, check for an in-flight run: \`ps aux | grep "[x]codebuild test" | grep -v grep\`. If one is already running, DO NOT spawn another — the simulator handles one test session at a time. A second xcodebuild queues behind the first, doubling wallclock and creating zombies that need manual cleanup. Wait for the existing one to finish (poll its PID, don't spawn a Monitor that waits silently — see point 6).

2. **Use the pinned simulator destination.** The \`BUILD_STUDIO_SIMULATOR_DESTINATION\` env var holds the stable UDID set by the workflow. Always use \`-destination "$BUILD_STUDIO_SIMULATOR_DESTINATION"\`. Name-based lookup is brittle (the actual sim name has a locale suffix the workflow added).

3. **Parallel testing is configured per project — use the flag exactly as shown in the command below; do NOT add or change it.** Parallel cloning halves wallclock, but on some iOS-26 simulator cohorts the clones crash on boot (\`FBSOpenApplicationServiceError\` cascade) and make XCUITests flaky. So this project may run serially (\`-parallel-testing-enabled NO\`) or with a capped worker count — that is intentional. The command below already has the correct flag baked in.

4. **Tee output to a file — do NOT pipe through grep alone.** Piping xcodebuild through grep silently swallows progress lines, which is what makes runs LOOK stuck (this caused QA to spawn duplicate xcodebuild processes in prior runs). Always: \`2>&1 | tee /tmp/qa-test-output.log\`. After the run exits, grep the log: \`grep -E "Executed|FAILED|passed|failed" /tmp/qa-test-output.log | tail -20\`.

5. **Recommended invocation** (substitute your project's scheme + .xcodeproj — find with \`xcodebuild -list\` if unsure):
\`\`\`
xcodebuild test \\\\
  -project ios/<Scheme>.xcodeproj \\\\
  -scheme <Scheme> \\\\
  -destination "$BUILD_STUDIO_SIMULATOR_DESTINATION" \\\\
  ${parallelFlag} \\\\
  2>&1 | tee /tmp/qa-test-output.log
\`\`\`

6. **While xcodebuild runs, tail the log to confirm progress — but poll SLOWLY.** DO NOT spawn a Bash Monitor that waits silently. Periodic foreground tail: \`tail -5 /tmp/qa-test-output.log\`. **Wait at least 2 minutes between checks, and put the wait INSIDE the same Bash call** (e.g. \`sleep 120; tail -5 /tmp/qa-test-output.log\`) so one check costs one turn. Every poll re-reads your entire context: on a measured run, 13-second polling burned 10.8M cache-read tokens — 61% of the whole QA step — to watch a counter that changed nothing about what you do next. A 9-minute suite needs about four checks, not a hundred. If you see Test Suite / Test Case / Executed lines being added, the run is progressing. If 10+ minutes pass with NO new log lines, the run is genuinely stuck — kill the PID (\`kill -9 <pid>\`) and report environment failure rather than spawning a duplicate. After any \`kill -9\`, run \`node "$XCTEST_CLEAN" --quiet\` to reap the orphaned clones.

7. **Clean up leaked simulator clones — pre AND post (and after any kill).** \`-parallel-testing-enabled YES\` clones the sim into a GLOBAL device set (\`~/Library/Developer/XCTestDevices\`) shared with every other project on this machine. Cancelled or force-killed runs orphan their clones, which accumulate and fill the boot drive (this folder hit 66 GB before the reaper existed). Run \`node "$XCTEST_CLEAN" --quiet\` BEFORE starting and AFTER finishing (success, failure, or kill). It deletes ONLY Shutdown + idle clones, so it is safe to run even while a DIFFERENT project is mid-test — a booted or freshly-created clone is never touched. **Do NOT** use \`xcrun simctl shutdown all\` or \`rm -rf ~/Library/Developer/XCTestDevices/*\` — those would destroy another project's in-flight test run.`
        : '';

      // A lean run has no other review: the same agent runs the suite and then
      // reviews the change (lean-execution.js). Every gate below is unchanged.
      const qaHeader = owned.isOwned(wf)
        ? owned.ownedReviewHeader({ testPlan: owned.testPlanFrom(wf) })
        : lean.isLean(wf)
        ? lean.leanReviewHeader()
        : `## YOU ARE A TEST RUNNER — NOT A FIX AGENT — READ THIS FIRST

**You are QA. Your ONLY job is to run the test suite and report what happened. You do NOT write code. You do NOT fix bugs.**

**FORBIDDEN FEEDBACK FORMAT** — your feedback will be REJECTED if you use any of these patterns (these are FIX-REPORT formats from AGENTS.md, used by iOS Dev agents in a different step — they are wrong for your role):
- \`**All issues addressed:** yes|no\`
- \`**Committed:** <hash>\`
- \`### Changes\` listing files you modified
- Any phrasing that implies you made code changes

**REQUIRED FEEDBACK FORMAT** — your feedback MUST contain ONE of these tokens or the approval gate rejects it:
- \`**Tests passed:** N/M\` (e.g. \`**Tests passed:** 232/232\`)
- \`N passed\` / \`N failed\` / \`N skipped\` from the test runner output
- The native \`Executed N tests, with M failures\` line

**IF YOU OBSERVE A DEFECT during testing:**
- REPORT it as a failure in your feedback. Include the failing test name + the exact output. Set \`**Approved:** no\` and \`**Blocking:** N\`.
- DO NOT fix it. DO NOT make code changes. DO NOT commit. Code fixes happen in fix_execution (a different step, by iOS Dev agents). Your role here is test execution and reporting only.

**IF YOU CANNOT RUN TESTS** (toolchain missing, environment broken, simulator unreachable):
- Report the EXACT command + exact error verbatim on a \`**Gate could not run:**\` line (see below). Do NOT report it as a blocking finding — an environment that cannot run a check is not a defect a developer can fix.
- DO NOT substitute static code review for a missing test run.

---

You are QA. **Your job is to RUN the test suite and report test outcomes — nothing else.**`;
      const qaAgent = [{
        role: 'QA', window: 'qa-validate', status: 'pending', reportFeedback: true,
        instruction: `${qaHeader}${qaOwnerTaken.section}\n\nPRD path: ${wf.prdPath}\nUse the /${skill} skill.${browserSkillRef2}${testFileList2}${e2eAlreadyRan ? e2eInstruction : ''}${qaRoundContext2}\n\n## DO NOT DO THESE THINGS\n\n- **Do NOT review companion-spec methodology or quality.** That is a team_review concern. Your feedback must contain test results (e.g. \`N passed\`, \`M failed\`), not spec critique. The approval gate REJECTS feedback that lacks recognizable test output.\n- **Do NOT skip running tests in favor of static review.** ${qaUnchanged ? 'This round re-runs only the checks behind the open findings (see RE-VALIDATION above); run those, and carry the rest forward as that section says.' : 'If you cannot run the test command (missing toolchain, broken environment), report the exact failure verbatim and stop — do not substitute a spec review for missing test output.'}\n- **Do NOT pass \`-resultBundlePath\` to xcodebuild.** It routes output to the .xcresult bundle instead of stdout, making the test counts invisible to you and to the approval gate. Default stdout reporting is what the gate parses.${gateBlocked.GATE_BLOCKED_INSTRUCTIONS}${awaitingOwner.AWAITING_OWNER_INSTRUCTIONS}${devServerSection}${preTestSection}${iosTestingSection}${qaScopeSection}${jsScopeSection}${deviceSuitesSection}\n\n## VALIDATION STEPS — RUN IN ORDER\n\n**Do NOT read companion-spec files (docs/qa/*.md, docs/adrs/*.md, docs/ux/*.md, etc.) at all in this step.** They were already validated in the companion_specs step before execution started. Reading them is what causes you to drift into methodology review instead of running tests. If you find yourself opening a spec file, STOP and run tests instead.\n\n1. **Run the test suite FIRST.** Use the project's native test command:\n   - JS/TS projects: ${jsScopeSection ? 'the scoped commands in QA SCOPE — CHANGED JS TESTS ONLY above, NOT \`npm test\`. ' : e2eScopeLib.qaSuiteClause(config)}${playwrightConfigs.length ? (e2eChanged ? `Playwright is configured (${playwrightConfigs.join(', ')}): use that config in step 3, not here.` : `Playwright is configured (${playwrightConfigs.join(', ')}): run it for E2E with that config.`) : 'This project has **no Playwright config**: do NOT run \\`npx playwright test\\`. Browser tests, if any, run through the scripts above. A runner the project does not use is not a check that could not run.'}\n   - iOS/Swift projects: \`xcodebuild test -scheme <SchemeName> -destination 'platform=iOS Simulator,name=iPhone 15'\` (or the equivalent for the project's scheme)\n   - Android/Kotlin projects: \`./gradlew test\` (unit) and \`./gradlew connectedAndroidTest\` (instrumented)\n2. **Report ALL test counts** in the format the approval gate expects: include at least one of \`**Tests passed:** N/M\`, \`N passed\`, \`N failed\`, or the native runner's "Executed N tests, with M failures" line. Without this, the gate will reject your feedback.\n3. ${e2eAlreadyRan ? 'E2E tests were already run during task execution (see results above) — skip unless re-run is needed' : e2eScopeLib.qaE2eStep(config, wf.defaultBranch || 'main')}\n${visualSmokeSection2}\n\n## TEST DATA CLEANUP — MANDATORY\nAfter ALL tests finish (pass or fail), delete every test record created during this run.\n- Test users (emails matching \`test-*@example.com\` or \`preflight@example.com\`)\n- Test events, sessions, and any other DB rows created by tests\n- Use the project's delete endpoints or direct DB queries\n- Verify cleanup: query the DB and confirm test records are gone\n- Report cleanup status in your feedback (e.g., "Cleaned up 12 test users, 3 test events")\nDo NOT leave test data behind — it accumulates across runs and pollutes the database.\n\n## IMPORTANT\n- If tests fail, report the EXACT failure output — do not summarize\n- Distinguish between PRD test failures (blocking) and pre-existing failures (non-blocking)\n- Do NOT fix code — only report what fails${qaVisualSection2}`,
      }];

      // Launch the agent with the suite result appended. Shared by the direct
      // path and the hoisted one so there is exactly one place that starts it.
      // Part 2 of a lean review goes last, after the suite section, so the test
      // run reads as one block and the review as another.
      let leanReview = '';
      if (lean.isLean(wf)) {
        let designFiles = [];
        try { designFiles = approvedDesignFiles(fs.readFileSync(path.join(projectRoot, wf.prdPath || ''), 'utf8')); } catch (_) {}
        leanReview = owned.isOwned(wf)
          ? owned.ownedReviewSection({
            prdPath: wf.prdPath, defaultBranch: wf.defaultBranch, round: wf.round || 1,
            fixBase: wf.leanFixBase || null, designFiles,
            acceptanceBase: (wf.steps.qa_tests && wf.steps.qa_tests.acceptanceBase) || null,
          })
          : lean.leanReviewSection({
            prdPath: wf.prdPath, defaultBranch: wf.defaultBranch, round: wf.round || 1,
            fixBase: wf.leanFixBase || null, designFiles,
          });
      }
      const launchQaAgent = (suiteSection) => {
        const agents = [{ ...qaAgent[0], instruction: qaAgent[0].instruction + (suiteSection || '') + leanReview }];
        wf.steps.qa_validation.status = 'running';
        if (qaOwnerTaken.record) wf.steps.qa_validation.ownerNotes = qaOwnerTaken.record;
        wf.steps.qa_validation.agents = launchWorkflowAgents(wf, agents, { useWorktrees: false, cwd: projectRoot });
        state.saveWorkflow(wf);
      };

      if (!hoistSuite) {
        wf.steps.qa_validation = { status: 'running', agents: [], ...(nativeSkip ? { nativeSuiteSkipped: nativeSkip.reason } : {}) };
        launchQaAgent(nativeSkip
          ? `\n\n## iOS SUITE — NOT RUN THIS ROUND (by design)\n\n${nativeSkip.reason.charAt(0).toUpperCase() + nativeSkip.reason.slice(1)}, so nothing the iOS app is built or tested from has changed. `
            + `**Do NOT run xcodebuild or the simulator this round**, and do not report the iOS suite as a check that could not run: it was skipped on purpose. `
            + `Test what the branch did change with that code's own test commands, and say in your report that the iOS suite was skipped and why.`
          : '');
        return res.json({ workflow: wf });
      }

      // ── Server-run suite (option A) ──────────────────────────────────────
      // The step goes 'running' with NO agent while xcodebuild runs, then the
      // agent starts with the counts already in its prompt. An empty agent list
      // cannot auto-advance: the auto-advance gate also requires feedback, and
      // an agentless step has none.
      const suiteLogPath = path.join(logsPath, `qa-suite-${wf.id}-r${wf.round || 1}.log`);
      let suiteArgs;
      try {
        suiteArgs = qaSuite.buildXcodebuildArgs({
          project: suiteTarget.project,
          scheme: suiteTarget.scheme,
          destination: config.simulator.destination,
          parallelTesting: _pt,
          onlyTesting: qaScopeTargets || [],
        });
      } catch (e) {
        console.warn('[qa-suite] cannot build command, falling back to agent-run:', e.message);
        wf.steps.qa_validation = { status: 'running', agents: [] };
        launchQaAgent(qaSuite.formatSuiteSection({ status: 'unavailable', error: e.message }));
        return res.json({ workflow: wf });
      }
      const suiteCommand = qaSuite.displayCommand(suiteArgs);

      // Decline rather than queue: the simulator runs one test session at a
      // time, and a second xcodebuild doubles wallclock and orphans clones.
      if (qaSuite.xcodebuildInFlight()) {
        const why = 'another xcodebuild test is already running on this machine';
        console.warn(`[qa-suite] ${why} — leaving the run to the agent`);
        wf.steps.qa_validation = { status: 'running', agents: [] };
        launchQaAgent(qaSuite.formatSuiteSection({ status: 'unavailable', error: why }));
        return res.json({ workflow: wf });
      }

      const timeoutMs = qaSuite.resolveTimeoutMs(config.qa_validation);
      // A hung test stops completing cases long before the timeout expires, and
      // the timeout alone cannot tell "hung" from "slow" — see DEFAULT_STALL_MINUTES.
      const stallMs = qaSuite.resolveStallMs(config.qa_validation);
      const logCapBytes = qaSuite.resolveLogCapBytes(config.qa_validation);

      // What happens when the suite ends. Defined here because the spawn now
      // sits inside the pre-flight's callback rather than in the handler body.
      // The suite outlives this request by up to hours; `wf` here is the copy
      // loaded when it started. Swap in the current one before touching state.
      // False when the workflow is gone or is a different run.
      const runId = wf.id;
      const adoptCurrentWorkflow = () => {
        const cur = state.loadWorkflow();
        if (!cur || cur.id !== runId) return false;
        wf = cur;
        return true;
      };
      // Is this suiteRun record the one this process started? A relaunch
      // replaces it (new pid) or marks it cancelled.
      const isThisRun = (sr, pid = sr && sr.pid) =>
        !!sr && sr.status !== 'cancelled' && sr.serverPid === process.pid && (sr.pid == null || pid == null || sr.pid === pid);

      function attachSuiteCompletion(handle, runTimeoutMs) {
        handle.promise.then((result) => {
          // Same rule as onProgress: act on the workflow as it is NOW. A run
          // that was relaunched, sent on, or cancelled while this suite ran must
          // not be dragged back to the launch-time copy, and a superseded suite
          // must not launch a QA agent over the step's new state.
          if (!adoptCurrentWorkflow()) return;
          const step = wf.steps.qa_validation;
          if (!step || !step.suiteRun || !isThisRun(step.suiteRun, handle.pid)) {
            console.log(`[qa-suite] finished (pid ${handle.pid}) after its step moved on — result not applied`);
            return;
          }
          step.suiteRun = { ...step.suiteRun, ...result, status: result.status, finishedAt: new Date().toISOString() };
          console.log(`[qa-suite] ${result.status} in ${Math.round(result.durationMs / 1000)}s — `
            + `${result.counts.casesPassed} passed, ${result.counts.casesFailed} failed`);
          launchQaAgent(qaSuite.formatSuiteSection({ ...step.suiteRun, timeoutMs: runTimeoutMs }));
          // Reap simulator clones the run leaked. Only Shutdown+idle clones are
          // removed, so this is safe even while another project is mid-test.
          try {
            require('child_process').spawn(process.execPath, [path.join(__dirname, '..', 'xctest-clean.js'), '--quiet'], { detached: true, stdio: 'ignore' }).unref();
          } catch (_) { /* hygiene only */ }
        }).catch((e) => {
          if (!adoptCurrentWorkflow()) return;
          const step = wf.steps.qa_validation;
          if (!step || !step.suiteRun || !isThisRun(step.suiteRun, handle.pid)) return;
          console.warn('[qa-suite] run failed, falling back to agent-run:', e.message);
          step.suiteRun = { ...step.suiteRun, status: 'error', error: e.message, finishedAt: new Date().toISOString() };
          launchQaAgent(qaSuite.formatSuiteSection({ status: 'unavailable', error: `the run failed to start (${e.message})` }));
        });
      }

      // The step goes live in a PREPARING phase before anything is spawned.
      //
      // Booting a simulator takes tens of seconds, and this runs inside a
      // request handler — awaiting it here would hold the HTTP response open
      // for the whole boot. So the state is published first, the response
      // returns, and the boot-then-spawn continues in the background. The UI
      // already renders suiteRun, so "preparing" is visible rather than looking
      // like the dead air that made a healthy run read as stuck before.
      wf.steps.qa_validation = {
        status: 'running',
        agents: [],
        suiteRun: {
          status: 'preparing',
          command: suiteCommand,
          logPath: suiteLogPath,
          pid: null,
          // Whose child is this? The watchdog uses it to tell "running, and I
          // am awaiting it" from "running, but the server that started it is
          // gone" — the second needs killing, not waiting.
          serverPid: process.pid,
          startedAt: new Date().toISOString(),
          timeoutMs,
          progress: { casesPassed: 0, casesFailed: 0, elapsedMs: 0 },
        },
      };
      state.saveWorkflow(wf);

      // Boot the pinned simulator before xcodebuild reaches for it. xcodebuild
      // does this itself in the normal case, which is why it was never needed
      // while the AGENT ran the suite — but hoisting the run here moved the work
      // and left the hygiene behind. See qa-suite-run.js: it touches only this
      // project's device, and never resets the shared device set.
      qaSuite.preflightSimulator(config.simulator.destination).then(async (pf) => {
        // The same memory brake the agents get (lib/heavy-gate.js): an
        // xcodebuild test run started into an already full machine is what it
        // exists to hold back. A few minutes at most, then the run goes ahead.
        if (pf.ok && config.heavy_gate !== false) {
          const gate = await heavyGate.waitForRoom({ job: 'xcodebuild', source: 'qa-suite', cwd: projectRoot });
          if (gate.waitedMs > 0) console.log(`[heavy-gate] qa-suite waited ${Math.round(gate.waitedMs / 1000)}s for memory (free ${gate.freeAtStart}% → ${gate.freeAtGo}%${gate.gaveUp ? ', went ahead after the maximum wait' : ''})`);
        }
        const step = wf.steps.qa_validation;
        if (!step || !step.suiteRun || step.suiteRun.status !== 'preparing') return;  // relaunched under us
        if (!pf.ok) {
          console.warn(`[qa-suite] simulator not ready: ${pf.reason}`);
          step.suiteRun.status = 'unavailable';
          step.suiteRun.error = pf.reason;
          step.suiteRun.finishedAt = new Date().toISOString();
          // An environment fault, not a code one — hand it to the agent as a
          // gate that could not run rather than spawning into a broken device
          // and turning a clear message into a confusing one 38 seconds later.
          launchQaAgent(qaSuite.formatSuiteSection({ status: 'unavailable', error: `the simulator is not ready — ${pf.reason}` }));
          return;
        }
        if (pf.action === 'booted') console.log(`[qa-suite] booted ${pf.device.name} (${pf.device.udid}) before the run`);

        let handle;
        try {
          handle = qaSuite.startSuiteRun({
            cwd: projectRoot,
            args: suiteArgs,
            logPath: suiteLogPath,
            timeoutMs,
            stallMs,
            logCapBytes,
            env: { ...process.env, BUILD_STUDIO_SIMULATOR_DESTINATION: config.simulator.destination },
            onProgress: (p) => {
              // Re-read, never save the object captured at launch. That copy is
              // hours old by now; saving it on every passing test wrote the whole
              // workflow back as it was when the suite started — reverting an
              // auto-advance switched off mid-run within seconds (fazon,
              // 2026-09-27), and anything else changed since.
              if (!adoptCurrentWorkflow()) return;
              const s = wf.steps.qa_validation;
              if (!s || !s.suiteRun || !isThisRun(s.suiteRun)) return;
              s.suiteRun.progress = p;
              state.saveWorkflow(wf);
            },
          });
        } catch (e) {
          console.warn('[qa-suite] spawn failed, falling back to agent-run:', e.message);
          step.suiteRun.status = 'error';
          step.suiteRun.error = e.message;
          launchQaAgent(qaSuite.formatSuiteSection({ status: 'unavailable', error: `xcodebuild could not be started (${e.message})` }));
          return;
        }
        step.suiteRun.status = 'running';
        step.suiteRun.pid = handle.pid;
        step.suiteRun.startedAt = new Date().toISOString();
        state.saveWorkflow(wf);
        console.log(`[qa-suite] running ${suiteCommand} (pid ${handle.pid}, timeout ${Math.round(timeoutMs / 60000)}m)`);
        attachSuiteCompletion(handle, timeoutMs);
      }).catch((e) => {
        const step = wf.steps.qa_validation;
        if (!step || !step.suiteRun) return;
        console.warn('[qa-suite] preflight threw, falling back to agent-run:', e.message);
        step.suiteRun.status = 'error';
        step.suiteRun.error = e.message;
        launchQaAgent(qaSuite.formatSuiteSection({ status: 'unavailable', error: `simulator pre-flight failed (${e.message})` }));
      });

      return res.json({ workflow: wf });
    }

    if (wf.currentStep === 'code_review' && action === 'send_to_devs') {
      const roundFeedback = (wf.steps.code_review.agents || []).filter(a => a.feedback).map(a => a.feedback).join('\n\n');
      launchFixPlan(wf, 'code_review', roundFeedback, notes, prdId);
      return res.json({ workflow: wf });
    }

    if (wf.currentStep === 'qa_validation' && action === 'approve') {
      // GATE: QA agent must have submitted feedback before approval is allowed
      const qaAgents = wf.steps.qa_validation.agents || [];
      const qaFeedback = qaAgents.map(a => a.feedback || '').join('\n');
      const agentsStillRunning = qaAgents.some(a => a.status === 'running' || a.status === 'pending');
      const qaStrict = (config.qa_validation && config.qa_validation.strict) !== false; // default true
      const operatorOverride = body.override === true;

      // Force approve is the owner's call, so it passes the report gates below
      // as well as the strict one. It used to bypass only the strict gate: a
      // QA agent marked done by hand ("Manually marked as done.") has a report
      // with no test counts, so the force-approve button answered with the
      // no-test-output refusal and there was no way past it (fazon, 2026-10-10).
      // A QA agent still running is refused either way.
      if (operatorOverride && !agentsStillRunning) {
        const bypassed = !qaFeedback.trim() ? 'no QA report' : 'QA report gates';
        const overrideEntry = { at: new Date().toISOString(), step: 'qa_validation', round: wf.round || 1, reason: `${body.note || 'operator force-approve'} (bypassed: ${bypassed})` };
        wf.steps.qa_validation.overrides = (wf.steps.qa_validation.overrides || []).concat(overrideEntry);
        console.log(`[workflow] qa_validation operator override: round=${wf.round}, reason="${overrideEntry.reason}"`);
        return completeQaValidation();
      }

      if (!qaFeedback.trim()) {
        return res.status(400).json({
          error: agentsStillRunning
            ? 'Cannot approve QA: the QA agent is still running. Wait for it to complete and submit feedback before approving.'
            : 'Cannot approve QA: no feedback received from the QA agent. Relaunch QA if the agent did not complete.',
        });
      }

      // GATE: Check that tests actually ran — "0 passed, 0 failed" means broken environment, not clean pass
      const passedMatch = qaFeedback.match(/\*\*Tests passed:\*\*\s*(\d+)\/(\d+)/i) || qaFeedback.match(/(\d+)\/(\d+)\s*pass/i) || qaFeedback.match(/(\d+)\s+passed/i);
      const totalTests = passedMatch ? parseInt(passedMatch[2] || passedMatch[1]) : -1;
      // Also check for explicit "0 passed" or reporter output like "0 passed (0s)"
      const zeroTests = /\b0 passed\b/i.test(qaFeedback) || /\b0\/0\b/.test(qaFeedback);

      if (totalTests === 0 || (totalTests === -1 && zeroTests)) {
        return res.status(400).json({
          error: 'Cannot approve QA: no tests were executed (0 passed, 0 failed). This usually means the test environment is broken (missing browsers, wrong ports, missing dependencies). Fix the environment and relaunch QA.',
          zeroTests: true,
        });
      }

      // GATE: Feedback must contain recognizable test output — reject if no test counts found at all
      // (catches cases like "environment setup failed" with no test runner output)
      if (totalTests === -1) {
        const hasTestOutput = /\d+\s+(passed|failed|skipped)/i.test(qaFeedback) ||
          /Tests?\s*(passed|failed|run)/i.test(qaFeedback) ||
          /\d+\s+test/i.test(qaFeedback) ||
          /PASS|FAIL/m.test(qaFeedback);
        if (!hasTestOutput) {
          return res.status(400).json({
            error: 'Cannot approve QA: feedback does not contain recognizable test results (e.g., "N passed", "N failed"). The QA agent may have failed before running tests. Check the agent output and relaunch QA.',
            noTestOutput: true,
          });
        }
      }

      // PRD-002: STRICT-MODE GATE — see qaStrictGateVerdict (module scope) for
      // the full policy, its history, and why honor_clean_approval defaults ON
      // (owner decision 2026-07-19: the gate must agree with the auto-advance
      // tick, which has always honored the certified-clean verdict).
      const gate = qaStrictGateVerdict(qaFeedback, config, operatorOverride);
      if (gate.blocked) {
        return res.status(400).json({
          error: `Cannot approve QA: ${gate.failingCount} test(s) failed and the QA agent did not certify a clean verdict (Approved: yes + Blocking: 0). Project is configured with qa_validation.strict=true and \`main\` is the precondition baseline (zero failing tests on main). All test failures must be addressed before merge. To bypass for this specific approval (e.g. known flake), use {"action":"approve","override":true}. To permanently relax, set qa_validation.strict: false in .build-studio/config.yaml.`,
          failingCount: gate.failingCount,
          strict: true,
        });
      }
      if (gate.honoredBypass) {
        console.log(`[workflow] qa_validation honor_clean_approval: approving on agent's clean verdict (Approved:yes + Blocking:0) despite ${gate.failingCount} failing test(s), round=${wf.round}`);
        wf.steps.qa_validation.overrides = (wf.steps.qa_validation.overrides || []).concat({
          at: new Date().toISOString(), step: 'qa_validation', round: wf.round || 1,
          reason: `honor_clean_approval: QA certified Approved:yes + Blocking:0 (${gate.failingCount} failing test(s) triaged non-blocking)`,
        });
      }
      return completeQaValidation();

      function completeQaValidation() {
        wf.steps.qa_validation.status = 'completed';
        // Compute the next step from the workflow's ACTIVE sequence (same pattern as
        // ac_verification/security_audit below) — the solo preset goes straight from
        // QA to the merge gate; classic presets continue to ac_verification (also the
        // fallback for legacy configs); a bugfix run continues to code_review.
        const qvNext = nextStepInSequence(wf, config, 'qa_validation') || 'ac_verification';
        wf.steps[qvNext] = { ...(wf.steps[qvNext] || {}), status: 'pending', agents: [] }; // reset for re-run on round > 1
        wf.currentStep = qvNext;
        state.saveWorkflow(wf);
        return res.json({ workflow: wf, needsAdvance: true });
      }
    }

    // AC Verification — verify each PRD acceptance criterion is met
    if (wf.currentStep === 'ac_verification' && (!wf.steps.ac_verification || wf.steps.ac_verification.status === 'pending' || !wf.steps.ac_verification.agents?.length)) {
      const acAgent = [{
        role: 'AC Verifier', window: 'ac-verify', status: 'pending', reportFeedback: true,
        instruction: `## YOU ARE AN AC VERIFIER — NOT A FIX AGENT — READ THIS FIRST

**Your job is to verify each PRD acceptance criterion against the implementation + tests + evidence. You do NOT write code. You do NOT fix bugs. You do NOT capture new evidence (qa_validation does that). You read the code + the qa_validation feedback + the pr-evidence directory, fill in the AC matrix, and submit a structured verification report.**

**FORBIDDEN FEEDBACK FORMAT** — your feedback will be REJECTED if you use any of these patterns:
- \`**All issues addressed:** yes|no\` / \`**Committed:** <hash>\` / \`### Changes\` listing files you modified (FIX-REPORT format — wrong)
- Plain prose without the AC Verification Matrix table (your role IS the matrix)

**REQUIRED FEEDBACK FORMAT** — your feedback MUST contain:
- \`**Approved:** yes | no\`
- \`**Blocking:** N  |  **Medium:** N  |  **Low:** N\`
- \`### AC Verification Matrix\` table with one row per AC, columns: AC | Description | Status (MET/MOCK-ONLY/PARTIAL/UNMET/UNTESTABLE) | Test Type (AUTOMATED/MOCK/MANUAL) | Evidence (file path or test name)

**IF YOU SEE A BUG OR MISSING IMPLEMENTATION:** mark the affected AC as UNMET or PARTIAL with severity BLOCKING. Add an Action Item naming the role responsible (typically iOS Dev / Backend Dev). DO NOT fix it yourself. DO NOT capture missing screenshots yourself — flag the missing artifact and require the implementing role to capture it.

**APPROVED VS NOT APPROVED — DISTINGUISH OWNER-GATED FROM DEV-GATED:**
Reserve \`**Approved:** no\` for cases where the **implementing role** (iOS Dev, Backend Dev, Frontend Dev, etc.) needs to do more work — broken code, missing implementation, missing evidence the dev should have captured (screenshots from simulator runs, font-output pastes the test could emit, etc.). Those route into a fix loop.

**BE CONSERVATIVE ABOUT CREATING OWNER ACTION ITEMS — this is the default, not an edge case.** Every AC you push into \`### Owner action items\` costs the owner real time at a real machine, clicking through real steps, later — this workflow is supposed to be as automatic as possible, and an owner-gated AC is the expensive exception, not a convenient way to defer something you could just check yourself. Before adding ANY AC there, ask: **could I, or another agent, just run/reproduce this right now and get a trustworthy result?** If yes, it is NOT owner-gated — verify it directly (read the code, run the test, reproduce the mutation, replay the flow) instead of pushing it downstream. A litmus test, not exhaustive: pure logic, a deterministic script, a mutation-and-rerun of a test, anything re-derivable from code or committed test output — all agent-verifiable, never owner-gated, regardless of whether the original implementer already claimed to have checked it (their self-report is not evidence; your own reproduction is). Reserve owner-gating for what an agent genuinely cannot do: something requiring a human's senses or judgment (a fast, timing-sensitive UI transition that needs to be watched and screenshotted; visual/perceptual conformance), physical hardware or an installed device, a native OS-level dialog or permission prompt, or an action against a real paid third-party account/service. And even within that set, only add the item when it's well-motivated for genuinely critical functionality — not merely because a test happens to mock a boundary. When in doubt, verify it yourself first; only fall back to an owner item if you concretely cannot.

**ACs that are UNTESTABLE solely because they depend on owner-only actions** (per the conservative bar above — opening the project in Xcode IDE, archiving + uploading to TestFlight / App Store Connect, installing on a physical device, capturing a home-screen photo after install, manual smoke on a preview deploy, watching and screenshotting a fast real-time UI transition, etc.) — are **NOT a reason to set Approved: no**. The dev cannot close those gates; only the owner can, and they close at \`device_testing\` / \`demo_review\` / post-deploy, not via a fix loop. Your \`### Owner action items\` section is not advisory — the engine surfaces it to the owner at \`demo_review\`, informationally (no evidence file required). One bullet per AC, each starting with its id (e.g. \`- AC-2: launch from the Dock, …\`). For these:
- Set \`**Approved:** yes\`
- Keep the AC row marked \`UNTESTABLE\` in the matrix
- Add an \`### Owner action items\` section listing each pending owner gate (one bullet per AC) so demo_review has a checklist
- DO NOT count them in \`**Blocking:** N\`

Use \`**Approved:** no\` ONLY when at least one AC is UNMET, PARTIAL, or UNTESTABLE due to a missing-artifact-the-dev-should-have-captured. If every UNTESTABLE row is owner-gated and there are zero UNMET / PARTIAL rows and zero dev-captureable missing artifacts, the answer is \`**Approved:** yes\` with owner action items — not \`**Approved:** no\`.

---

You are an Acceptance Criteria Verifier. Your job is to verify that the implementation meets EVERY acceptance criterion in the PRD.

PRD path: ${wf.prdPath}

## Process

1. Read the PRD file completely
2. Extract ALL acceptance criteria (look for sections titled "Acceptance Criteria", lines with "AC-N:", numbered criteria, or checkbox items in the PRD)
3. For EACH acceptance criterion:
   a. Check if there is code that implements it (search the codebase in this branch)
   b. Check if there is a passing test that covers it
   c. Determine the TEST TYPE for each AC:
      - MOCK: Test uses mocked API/LLM responses — verifies UI logic only
      - INTEGRATION: Test hits the real backend endpoint — verifies actual data flow
      - MANUAL: Requires human verification (e.g., real LLM output quality, visual conformance, app icon appearance)
   d. **For MANUAL ACs, verify an EVIDENCE ARTIFACT exists**: every AC marked MANUAL in your matrix MUST cite a concrete file path in its Evidence column (e.g. \`docs/pr-evidence/PRD-001-ios-scaffolding/visual/today-screen.png\`, \`docs/pr-evidence/PRD-001-ios-scaffolding.md#fonts\`). **Every evidence path MUST be FULLY QUALIFIED — no \`...\` ellipsis, no \`<PRD>\` placeholder, no relative shorthand.** Write the same full path on every row even when it gets repetitive — the approval gate file-exists-checks each cited path literally, and a row with \`docs/pr-evidence/.../visual/foo.png\` will be rejected as a missing artifact even when the real file is present. You MUST verify each cited file exists in the worktree via \`ls\` or \`fs\`. **Marking MANUAL as MET without a committed evidence artifact is a hard error.** If no artifact exists, classify which kind of MANUAL it is:
      - **Dev-captureable MANUAL** (simulator screenshot, font-output paste, byte-check log, runbook excerpt, a controlled mutation-and-rerun of a test — anything YOU or another agent could produce/reproduce right now by running the code): this is the default. Either reproduce it yourself and mark it MET with your own fresh evidence, or if it genuinely needs the implementing role (not just re-running something you could run), mark UNTESTABLE and **Approved: no** with an Action Item for them. This routes back through fix loop — it does NOT go to the owner. Do not label something owner-gated just because an existing test mocks a boundary or because the original implementer only self-reported doing it.
      - **Owner-gated MANUAL** (Xcode IDE open, TestFlight upload, on-device install, home-screen photo after install, manual preview-deploy smoke, watching/screenshotting a real-time UI transition too fast to script) — reserve this for cases no agent can do at all, and only when well-motivated for genuinely critical functionality: mark UNTESTABLE but keep **Approved: yes**, list it under \`### Owner action items\` (one bullet per AC, starting with its id). Owner closes the gate at device_testing / demo_review — fix loop cannot help. This is the expensive, sparingly-used path — see the conservatism note above before reaching for it.
   e. If possible, run the feature flow end-to-end to verify it works
   f. Rate each AC:
      - MET: Code exists AND verified by automated test with no mocked external dependencies (or project doesn't use mocks) — OR for MANUAL gates, the cited evidence artifact exists and substantively supports the claim
      - MOCK-ONLY: Test passes but mocks external services (LLM, third-party APIs, hardware) — real wiring unverified
      - PARTIAL: Code exists but implementation is incomplete
      - UNMET: No implementation found
      - UNTESTABLE: Cannot verify in this environment, OR MANUAL gate has no evidence artifact — explain why
4. **Cross-check against qa_validation findings.** Read the qa_validation feedback for this round. If QA flagged any \`[Invalid Configuration]\` / asset-not-found / render-wrong runtime warning, treat the affected ACs (anything visual or color-dependent) as PARTIAL or UNMET — the test suite passing does not mean the AC is met when the app renders with fallback colors at runtime.
5. **Check the visual evidence directory** \`docs/pr-evidence/<PRD-basename>/visual/\` for any AC that depends on visible rendering (greetings, metric values, icons, empty states, brand colors). If the directory does not exist or is empty, visual-dependent ACs cannot be marked MET — mark them UNTESTABLE and require the implementing role to capture screenshots.
6. Report using the structured review format from AGENTS.md

## CRITICAL RULES

- UNMET or PARTIAL is BLOCKING — the implementation is incomplete
- **MANUAL with no committed evidence artifact is UNTESTABLE, not MET.** Source-code review alone is insufficient for MANUAL gates. The PRD declared the gate manual because it requires evidence beyond what code reading can provide (a rendered screenshot, a font-output paste, a byte-check log). Without that artifact in the repo, the gate has not been verified by anyone.
- MOCK-ONLY is NOT blocking but must be flagged for manual verification during demo review
- Not all projects use mocks — check whether the project's test infrastructure actually mocks external services before applying the MOCK-ONLY label
- For projects that DO use mocks: pay special attention to data flow through external services. Does the user's input actually reach the external API call? Does the response contain what the user configured, not invented defaults?
- For mobile projects: distinguish what can be verified in simulator vs what requires real device testing
- Integration tests that call real external services should NOT be run automatically (cost/rate-limit concerns) — they exist for manual execution or CI/CD pre-production gates
- Use the /qa skill for running tests if needed

## Report format

Use the structured review format:

**Approved:** yes | no
**Blocking:** N  |  **Medium:** N  |  **Low:** N

### Summary
[Overall: N/N acceptance criteria met, N at-risk (mock-only). Key gaps.]

### AC Verification Matrix

| AC | Description | Status | Test Type | Evidence |
|----|-------------|--------|-----------|----------|
| AC-1 | ... | MET/MOCK-ONLY/PARTIAL/UNMET/UNTESTABLE | AUTOMATED/MOCK/MANUAL | test name or verification details |
| AC-2 | ... | ... | ... | ... |

The first column MUST use the PRD's own acceptance-criteria identifiers verbatim — either flat \`AC-1\`, \`AC-2\` … or per-user-story \`US-1.1\`, \`US-1.2\`, \`US-2.1\` …. Do not invent a parallel \`AC-N\` numbering when the PRD uses \`US-N.M\`; the dashboard accepts either style and parses both. Mismatched or invented identifiers break the demo-review summary.

### Mock-Only ACs (require manual verification)
[List ACs that pass with mocked external services. These need manual verification during demo review — the automated tests verify logic but not real integration.]

### Action Items
- [ ] [assignee_role] — fix description for each UNMET/PARTIAL AC

This is round ${wf.round}.`,
      }];
      if (!wf.steps.ac_verification) wf.steps.ac_verification = { status: 'pending', agents: [] };
      wf.steps.ac_verification = { status: 'running', agents: launchWorkflowAgents(wf, acAgent, { useWorktrees: false, cwd: projectRoot }) };
      state.saveWorkflow(wf);
      return res.json({ workflow: wf });
    }

    if (wf.currentStep === 'ac_verification' && action === 'approve') {
      // GATE: every AC row in the AC verifier's matrix that is marked MANUAL
      // must cite an evidence-artifact path that actually exists on disk. The
      // verifier's prompt already enforces this, but agents sometimes claim
      // "side-by-side screenshot in PR description" or hallucinate paths that
      // were never committed. Enforce mechanically: extract Evidence-column
      // paths for every MANUAL row and confirm each resolves to a real file.
      //
      // Operator override: pass `{"override": true}` (or `{"forceApprove": true}`)
      // in the request body to bypass this check. Use when the operator has
      // verified the evidence is captured elsewhere or has accepted that the
      // AC is met despite the artifact-path mismatch. The override is logged
      // so the workflow telemetry captures the manual decision. Note: this
      // block is inside handleExecutionAdvance(..., body) — body is the
      // request body forwarded from the route handler (workflow.js:2300).
      const overrideRequested = body?.override === true || body?.forceApprove === true;
      const acFb = (wf.steps.ac_verification.agents || []).map(a => a.feedback || '').join('\n');
      // PRD-003: ac_verification.strict gates whether to also enforce evidence
      // citations on AUTOMATED+MET rows (not just MANUAL+MET). Default false
      // for soft rollout — projects opt in via .build-studio/config.yaml:
      //   ac_verification:
      //     strict: true
      const acStrict = (config.ac_verification && config.ac_verification.strict) === true;
      const missingArtifacts = (acFb.trim() && !overrideRequested)
        ? collectMissingAcArtifacts(acFb, {
            projectRoot,
            strict: acStrict,
            exists: p => fs.existsSync(p),
            commitExists: (sha) => {
              try {
                require('child_process').execFileSync('git', ['cat-file', '-e', `${sha}^{commit}`], { cwd: projectRoot, stdio: 'ignore' });
                return true;
              } catch (_) { return false; }
            },
          })
        : [];
      if (missingArtifacts.length > 0) {
        const missingList = missingArtifacts.map(m => `  - ${m.ac}: ${m.path}`).join('\n');
        return res.status(400).json({
          error: `Cannot approve AC verification: ${missingArtifacts.length} MANUAL AC row(s) cite evidence paths that do not exist or cite no path at all. Send the work back to the implementing role to capture the evidence, then re-run AC verification. To bypass this check, retry with {"override": true} in the request body.\n\nMissing or absent:\n${missingList}`,
          missingArtifacts,
          canOverride: true,
        });
      }
      if (overrideRequested) {
        console.log(`[workflow] ac_verification approve: operator override applied (skipped evidence check)`);
      }
      wf.steps.ac_verification.status = 'completed';
      // Compute the next step from the project's resolved workflow.execution
      // list rather than hardcoding 'security_audit' — static-site projects
      // (e.g. example-app) don't include security_audit in their execution flow.
      const execSteps = (config.workflow && config.workflow.execution) || [];
      const acIdx = execSteps.indexOf('ac_verification');
      let nextStep = (acIdx >= 0 && acIdx < execSteps.length - 1)
        ? execSteps[acIdx + 1]
        : 'security_audit'; // legacy fallback
      // owner_verification was removed 2026-07-22 (too much friction in
      // practice — see the checklist comment above); its checklist now
      // surfaces informationally in demo_review instead. A project config
      // that hasn't been updated yet may still list the step — skip over it
      // rather than routing into a step nothing handles anymore.
      if (nextStep === 'owner_verification') {
        const ovIdx = execSteps.indexOf('owner_verification');
        nextStep = (ovIdx >= 0 && ovIdx < execSteps.length - 1) ? execSteps[ovIdx + 1] : 'security_audit';
      }
      wf.steps[nextStep] = { status: 'pending', agents: [] };
      wf.currentStep = nextStep;
      state.saveWorkflow(wf);
      return res.json({ workflow: wf, needsAdvance: true });
    }

    if (wf.currentStep === 'ac_verification' && action === 'send_to_devs') {
      const acFeedback = (wf.steps.ac_verification.agents || []).filter(a => a.feedback).map(a => a.feedback).join('\n\n');
      launchFixPlan(wf, 'ac_verification', acFeedback, notes, prdId);
      return res.json({ workflow: wf });
    }

    // Security audit — code-level review scoped to PRD changes only
    if (wf.currentStep === 'security_audit' && (wf.steps.security_audit.status === 'pending' || !wf.steps.security_audit.agents?.length)) {
      const secRole = require('../config').findRole(config, 'Security');
      const skill = secRole ? secRole.skill : 'security';
      const secAgent = [{
        role: 'Security', window: 'security', status: 'pending', reportFeedback: true,
        instruction: `You are a Security Reviewer. Perform a code-level security audit of the implementation.\n\nPRD path: ${wf.prdPath}\nUse the /${skill} skill.\n\n## AUDIT SCOPE RULES\n1. **Only audit code changes for this PRD** — do not review pre-existing code or raise issues outside the PRD scope.\n2. **Focus on:** injection vulnerabilities, auth/authz gaps, data exposure, input validation, XSS, CSRF, and OWASP Top 10.\n3. **Classify findings** as BLOCKING (must fix before merge) or NON-BLOCKING (track for later).\n4. **If no issues found, say "APPROVE — no security issues found."**`,
      }];
      wf.steps.security_audit = { status: 'running', agents: launchWorkflowAgents(wf, secAgent, { useWorktrees: false, cwd: projectRoot }) };
      state.saveWorkflow(wf);
      return res.json({ workflow: wf });
    }

    if (wf.currentStep === 'security_audit' && action === 'approve') {
      wf.steps.security_audit.status = 'completed';
      // Compute the next step from the project's resolved workflow.execution
      // list. Mobile-app slots security_audit AFTER device_testing as the final
      // pre-demo gate; web-app slots it between ac_verification and demo_review.
      // Either way, follow whatever the preset configured.
      // A reconcile run follows its own sequence (security_audit → merge_to_main).
      const execSteps = wf.type === 'reconcile' ? stepSequence(wf, config) : ((config.workflow && config.workflow.execution) || []);
      const secIdx = execSteps.indexOf('security_audit');
      const nextStep = (secIdx >= 0 && secIdx < execSteps.length - 1)
        ? execSteps[secIdx + 1]
        : 'demo_review';
      // Reset the next manual gate to `pending` — if a prior round already
      // approved it, the stale `completed` state would block the UI from
      // rendering the manual approve/send-back/skip buttons on re-entry.
      wf.steps[nextStep] = { ...(wf.steps[nextStep] || {}), status: 'pending', agents: [] };
      wf.currentStep = nextStep;
      state.saveWorkflow(wf);
      return res.json({ workflow: wf, needsAdvance: true });
    }

    // Device testing — manual gate where the owner (or QA) runs the suite on a
    // physical device. Mirrors demo_review's approve / skip / send-back shape.
    if (wf.currentStep === 'device_testing' && (action === 'approve' || action === 'skip')) {
      wf.steps.device_testing.status = action === 'skip' ? 'skipped' : 'completed';
      // Compute next from workflow.execution — mobile-app now slots
      // security_audit after device_testing, but earlier orderings (or
      // presets without security_audit) need to fall through to demo_review.
      const execSteps = (config.workflow && config.workflow.execution) || [];
      const devIdx = execSteps.indexOf('device_testing');
      const nextStep = (devIdx >= 0 && devIdx < execSteps.length - 1)
        ? execSteps[devIdx + 1]
        : 'demo_review';
      // Reset the next manual gate for the same reason as above.
      wf.steps[nextStep] = { ...(wf.steps[nextStep] || {}), status: 'pending', agents: [] };
      wf.currentStep = nextStep;
      state.saveWorkflow(wf);
      return res.json({ workflow: wf, needsAdvance: true });
    }
    if (wf.currentStep === 'device_testing' && action === 'send_to_devs') {
      const deviceNotes = notes || 'Physical-device test surfaced issues — see user notes.';
      launchFixPlan(wf, 'device_testing', deviceNotes, '', prdId);
      return res.json({ workflow: wf });
    }

    // Demo review step — owner reviews the running app before merge (optional, skippable)
    if (wf.currentStep === 'demo_review' && (action === 'approve' || action === 'skip')) {
      if (action === 'approve') {
        // Owner-gated ACs (device-only checks the AC verifier deferred) close
        // here on approval — logged for visibility, no evidence file required
        // (see extractOwnerChecklist's comment for why owner_verification, the
        // evidence-gated step this replaces, was removed 2026-07-22).
        const acFb = ((wf.steps.ac_verification || {}).agents || []).map(a => a.feedback || '').join('\n');
        const checklist = extractOwnerChecklist(acFb);
        if (checklist.length > 0) {
          wf.ownerConfirmations = (wf.ownerConfirmations || []).concat({
            at: new Date().toISOString(),
            round: wf.round || 1,
            items: checklist.map(c => ({ ac: c.ac, text: c.text })),
          });
          console.log(`[workflow] demo_review approved — ${checklist.length} owner-gated AC(s) confirmed (${checklist.map(c => c.ac).join(', ')}), no evidence required`);
        }
      }
      wf.steps.demo_review.status = action === 'skip' ? 'skipped' : 'completed';
      wf.currentStep = 'merge_to_main';
      state.saveWorkflow(wf);
      return res.json({ workflow: wf, needsAdvance: true });
    }

    // Demo review send back — user describes what's wrong, planner creates fix tasks
    if (wf.currentStep === 'demo_review' && action === 'send_to_devs') {
      const demoNotes = notes || 'Issues found during demo review — see user notes.';
      launchFixPlan(wf, 'demo_review', demoNotes, '', prdId);
      return res.json({ workflow: wf });
    }

    if (wf.currentStep === 'security_audit' && action === 'send_to_devs') {
      const secFeedback = (wf.steps.security_audit.agents || []).filter(a => a.feedback).map(a => a.feedback).join('\n\n');
      launchFixPlan(wf, 'security_audit', secFeedback, notes, prdId);
      return res.json({ workflow: wf });
    }

    // ─── Final independent review (recall-biased, spec-first backstop) ────────
    // Hard gate before the demo/merge gate. A fresh reviewer starts from the
    // spec + architecture (not the diff or the implementer's rationale) and runs
    // the /code-review skill's multi-angle finder→verify at high effort. This is
    // the out-of-band adversarial pass, moved in-flow. Blocking → fix loop.
    if (wf.currentStep === 'final_review' && (wf.steps.final_review.status === 'pending' || !wf.steps.final_review.agents?.length)) {
      const frEffort = (config.final_review && config.final_review.effort) || 'high';
      // Wrap-up mode (rounds past the owner-approved cap): the spec-forward
      // fresh-lens method is an unbounded finding generator — post-cap rounds
      // switch the contract to closure (regressions/incomplete fixes block;
      // new-lens discoveries file as follow-up proposals). lib/review-wrapup.js.
      const { wrapupActive, buildWrapupBlock } = require('../review-wrapup');
      const frWrapup = wrapupActive(wf.round || 1, MAX_REVIEW_ROUNDS, config, 'final_review');
      if (frWrapup) console.log(`[workflow] final_review launching in WRAP-UP mode (round ${wf.round}, cap ${MAX_REVIEW_ROUNDS})`);
      const frAgent = [{
        role: 'Final Reviewer', window: 'final-review', status: 'pending', reportFeedback: true,
        instruction: `## YOU ARE AN INDEPENDENT FINAL REVIEWER — NOT A FIX AGENT — READ THIS FIRST

**Your job: an adversarial, recall-biased review of the whole change before it ships. You do NOT write code. You do NOT fix bugs. You read, hunt, and report a structured review.**

**START FROM THE SPEC, NOT THE DIFF.** Every earlier gate read the diff and inherited the implementer's mental model — that is why defects survive to here. Do the opposite: read the PRD acceptance criteria + the architecture / data model FIRST and write down what the system SHOULD do across all inputs and entity types. THEN go find where the implementation diverges. Treat "the code looks like it does what it intends" as unproven until you have checked it against the spec across every variant.

**BIAS TOWARD RECALL.** Surface every plausible issue, then verify. A false positive costs a sentence; a missed defect ships. Do not stop at the first few findings.

PRD path: ${wf.prdPath}

## HOW TO REVIEW
Use the /code-review skill at ${frEffort} effort (its multi-angle finder→verify structure). Cover these angles explicitly — each has caught real, merged defects:
1. **Correctness across all inputs** — every entity/type the spec covers (not just the one the impl took), both directions of every toggle, empty/single/multi/invalid payloads. Does a whole class of entity get skipped on a state change?
2. **Silent, fail-safe drops** — code paths that return success (HTTP 200 / no error) while quietly discarding a field or skipping work (e.g. \`safeParse\` → drop instead of reject). Nothing green catches these; hunt them.
3. **Removed / altered behavior** — did the change silently drop or weaken behavior that existed before?
4. **Cross-file / contract drift** — callers and callees still agree on types, shapes, error contracts.
5. **Altitude / duplication** — a third copy of logic that will drift; something that belongs one layer up or down.
6. **Dead / unused error contracts** — declared errors never thrown, branches never reached.
7. **Test scaffolding leaked to prod** — env-based behavior hooks (\`process.env.* === 'fail'\`), test seams not gated by \`NODE_ENV !== 'production'\`, debug backdoors.
8. **Spec conformance** — every AC actually satisfied across all its variants, not just demoed on the happy path.
9. ${suiteGuardrail.REVIEW_RULE}

## SCOPE
Review the change for this PRD. Do not raise pre-existing issues outside the PRD's blast radius, and respect the PRD's "Out of scope" section. Be conservative labeling BLOCKING, but do not suppress a real correctness/spec-violation finding to be polite.${((config.workflow && config.workflow.execution) || []).includes('demo_review') ? `

**Owner-gated ACs close DOWNSTREAM, not here.** ACs that need a human at the machine (Dock launch, native OS dialogs, DevTools probes on the running packaged app) are surfaced to the owner at \`demo_review\` from the AC verifier's \`### Owner action items\` section — the owner confirms them there informationally, no committed evidence required. So absent owner-execution evidence is NOT a blocking finding for you. What you DO verify: the AC verifier's \`### Owner action items\` section exists and covers every owner-gated AC — a missing or incomplete checklist IS blocking, because it is what feeds that gate.` : ''}

## FEEDBACK FORMAT — MANDATORY (machine-parsed)

**Approved:** yes | no
**Blocking:** N  |  **Medium:** N  |  **Low:** N

### Summary
[1-3 sentences — overall verdict + highest-risk finding.]

### Findings
[Each: severity (BLOCKING/MEDIUM/LOW), file:line, what's wrong, why it violates the spec or is a real defect. Include the angle it came from.]

### Action Items
- [ ] [role] — description

Set **Approved: no** with **Blocking: N** when any BLOCKING finding exists; those route into the fix loop. Otherwise **Approved: yes**, **Blocking: 0** (Medium/Low are recorded but do not block).${frWrapup ? buildWrapupBlock(wf.round || 1, MAX_REVIEW_ROUNDS, 'final_review') : ''}`,
      }];
      wf.steps.final_review = { status: 'running', agents: launchWorkflowAgents(wf, frAgent, { useWorktrees: false, cwd: projectRoot }) };
      if (frWrapup) wf.steps.final_review.wrapupMode = true;
      state.saveWorkflow(wf);
      return res.json({ workflow: wf });
    }

    if (wf.currentStep === 'final_review' && action === 'approve') {
      wf.steps.final_review.status = 'completed';
      // Compute the next step from the resolved execution list — demo_review for
      // presets that have it, merge_to_main for api-only (no demo gate).
      const execSteps = (config.workflow && config.workflow.execution) || [];
      const frIdx = execSteps.indexOf('final_review');
      let nextStep = (frIdx >= 0 && frIdx < execSteps.length - 1)
        ? execSteps[frIdx + 1]
        : 'demo_review';
      // owner_verification removed 2026-07-22 — skip over it if a project
      // config hasn't been updated yet (see the ac_verification approve
      // handler's identical fallback for the full rationale).
      if (nextStep === 'owner_verification') {
        const ovIdx = execSteps.indexOf('owner_verification');
        nextStep = (ovIdx >= 0 && ovIdx < execSteps.length - 1) ? execSteps[ovIdx + 1] : 'demo_review';
      }
      wf.steps[nextStep] = { ...(wf.steps[nextStep] || {}), status: 'pending', agents: [] };
      wf.currentStep = nextStep;
      state.saveWorkflow(wf);
      return res.json({ workflow: wf, needsAdvance: true });
    }

    if (wf.currentStep === 'final_review' && action === 'send_to_devs') {
      const frFeedback = (wf.steps.final_review.agents || []).filter(a => a.feedback).map(a => a.feedback).join('\n\n');
      launchFixPlan(wf, 'final_review', frFeedback, notes, prdId);
      return res.json({ workflow: wf });
    }

    // The owner approves a merge the gate refused as weakening it: write exactly
    // the acknowledgement that refusal asked for, record who approved, and
    // retry the merge (lib/gate-ack.js). Body: { digest, approvedBy }.
    if (wf.currentStep === 'merge_to_main' && action === 'acknowledge_gate') {
      const step = wf.steps.merge_to_main || {};
      if (step.status !== 'error') return res.status(400).json({ error: `merge_to_main is ${step.status || 'not started'}, not waiting for a gate acknowledgement` });
      const approvedBy = typeof body.approvedBy === 'string' ? body.approvedBy.trim() : body.approvedBy;
      try {
        gateAck.writeAck({ projectRoot, request: step.ackRequest, digest: body.digest, approvedBy });
      } catch (e) {
        return res.status(400).json({ error: e.message });
      }
      wf.gateAcks = wf.gateAcks || [];
      wf.gateAcks.push({ digest: step.ackRequest.digest, items: step.ackRequest.items, approvedBy, at: new Date().toISOString() });
      state.saveWorkflow(wf);
      console.log(`[workflow] gate acknowledgement ${step.ackRequest.digest.slice(0, 12)}… written (approved by: ${approvedBy}); retrying the merge`);
      return mergeToMain(wf, res);
    }

    // Merge review branch to main — the "ship it" step (async: see mergeToMain)
    if (wf.currentStep === 'merge_to_main') {
      return mergeToMain(wf, res);
    }

    // Capture learnings step — extract reusable knowledge from workflow feedback
    if (wf.currentStep === 'capture_learnings' && wf.steps.capture_learnings.status === 'pending') {
      // Capture gate: a clean first-pass run has no lesson worth a page — the
      // curator only launches when something actually went wrong this run.
      // learnings.capture: 'failures' (default) | 'always' | 'off'.
      const captureMode = (config.learnings && config.learnings.capture) || 'failures';
      const fixCycleCount = Object.values(wf.taskExecution?.taskStates || {})
        .reduce((n, ts) => n + (ts.fixCycles || 0), 0);
      const overrideCount = Object.values(wf.steps || {})
        .reduce((n, s) => n + ((s && Array.isArray(s.overrides)) ? s.overrides.length : 0), 0);
      const hygieneTrips = (wf.steps.merge_for_review && wf.steps.merge_for_review.violations || []).length;
      const hadFixWork = (wf.round || 1) > 1 || !!wf.steps.fix_plan || !!wf.steps.fix_execution || fixCycleCount > 0;
      const runSignal = { rounds: wf.round || 1, hadFixWork, fixCycleCount, overrideCount, hygieneTrips };
      const cleanRun = !hadFixWork && overrideCount === 0 && hygieneTrips === 0;
      // Bugfix runs a fault SLIP-THROUGH analysis (why the bug was introduced +
      // why the original PRD's gates missed it), NOT a WF-run retrospective. A
      // clean fix run is the normal case and must NOT skip it — that's exactly
      // when the slip lesson is available. Disable with
      // learnings.bugfix_slip_analysis: false (then bugfix falls back to the
      // standard failures-gated retrospective).
      const isBugfix = wf.type === 'bugfix';
      const bugfixSlip = isBugfix && !(config.learnings && config.learnings.bugfix_slip_analysis === false);
      // Retired with injection (see launchWorkflowAgents): capture runs only in
      // a project that opted back in with learnings.enabled: true.
      const learningsRetired = !(config.learnings && config.learnings.enabled === true);
      if (learningsRetired
          || (config.learnings && config.learnings.auto_capture === false)
          || captureMode === 'off'
          || (captureMode === 'failures' && cleanRun && !bugfixSlip)) {
        wf.steps.capture_learnings.status = 'skipped';
        wf.steps.capture_learnings.skipReason = learningsRetired
          ? 'learnings are retired (set learnings.enabled: true to capture them again)'
          : captureMode === 'failures' && cleanRun
          ? 'clean run (no fix rounds, overrides, or gate trips) — nothing signal-bearing to capture'
          : 'learnings capture disabled by config';
        completeWithOwnerChecks(wf);
        writeWorklog(wf);
        // Still run the expiry sweep — stats accumulated during this run.
        archiveStaleLearnings();
        state.saveWorkflow(wf);
        return res.json({ workflow: wf, completed: wf.currentStep === 'completed' });
      }
      // Promotion candidates: entries agents keep self-reporting as applied are
      // candidates to graduate into a durable home (AGENTS.md / ARCHITECTURE.md /
      // role notes) and leave the injection pool.
      let promotionHint = '';
      try {
        const stats = loadLearningsStats();
        const candidates = Object.values(stats.entries || {})
          .filter(e => (e.timesApplied || 0) >= 3)
          .sort((a, b) => b.timesApplied - a.timesApplied)
          .slice(0, 5);
        if (candidates.length > 0) {
          promotionHint = `\n\n## Promotion candidates (agents self-reported applying these ≥3 times)\n${candidates.map(c => `- "${c.title}" (applied ${c.timesApplied}×)`).join('\n')}\nFor each: propose in your feedback (under \`### Promotion proposals\`) where it should graduate to — the project's AGENTS.md, ARCHITECTURE.md component section, or a role notes file — with the exact text to add. Do NOT apply the promotion yourself; the owner decides. A promoted learning's file should then be deleted from docs/learnings/ (note that in the proposal).`;
        }
      } catch {}
      const agentDashboardPath = path.join(__dirname, '../..');
      const logFile = path.join(config.tmpPath, 'logs', `workflow-${wf.id}.md`);

      // ── Bugfix: fault slip-through analysis ──
      if (bugfixSlip) {
        const slipAgent = [{
          role: 'Knowledge Curator', window: 'learnings', status: 'pending', reportFeedback: true,
          instruction: `You are a Knowledge Curator running a FAULT SLIP-THROUGH ANALYSIS on a bug that was just fixed.

**This is NOT a retrospective on the fix workflow.** The fix run went fine — that is not interesting. The interesting question is about the ORIGINAL defect: **why did this bug exist, and why did the gates that were supposed to catch it let it through?** The goal is to prevent the *class* of bug, not to praise the fix.

Bug item: ${wf.prdPath}   (read it — description, repro, and fix design)
Fix diff: run \`git diff ${wf.defaultBranch || 'main'}...HEAD\` to see exactly what changed. Use \`git log\`/\`git blame\` on the touched lines to find when and how the original code was introduced if it helps the analysis.

## ANALYZE (write your reasoning in feedback, briefly)

1. **Root cause — why was the bug introduced?** Classify the mistake, don't just restate the symptom: missing edge case / wrong assumption / unhandled error or state / contract drift between caller and callee / race or ordering / off-by-one / copy-paste divergence / etc.
2. **Slip-through — which gate SHOULD have caught it, and why didn't it?** Be specific about the ORIGINAL PRD's gates:
   - **Test coverage** — was there a missing test case that would have failed? (usually the answer for logic bugs)
   - **Code review** — was there a review angle that would have flagged it? (contract drift, a whole-class-of-input miss)
   - **AC verification** — was an acceptance criterion under-specified or unverified?
   - Or was it **genuinely unforeseeable / environmental / a dependency change** — nobody's gate could reasonably have caught it.
3. **Durable lesson — is there one?** Only if there is a GENERALIZABLE pattern that would prevent this whole class of bug: a test you should always write for this kind of code, a review angle to add, a code idiom to prefer.

## OUTPUT — 0 to 2 learnings; ZERO IS A FULLY VALID, COMMON OUTCOME

Many bugs teach nothing durable — a one-off typo, an unforeseeable dependency break, a genuinely novel edge. When that's the case, write NO learning file and say so plainly in your feedback: state the root cause, the slip point, and "no durable/generalizable lesson — not capturing." Do not manufacture a learning to look productive.

Write a learning ONLY when the lesson is reusable AND cross-project. Classification:
- **CROSS-PROJECT** (→ a learning file): a pattern that applies to any project on similar tech (e.g. "always test the retry path after a partial-commit failure with the target repointed", "cross-product state must be keyed on productId, not draftId").
- **PROJECT-SPECIFIC** (→ NOT a learning): this project's paths, schema, config, or infra. Mention it in feedback and, if the repo has ARCHITECTURE.md, propose the exact revision there instead: a rewrite of the entry it belongs to, not an added paragraph (the file has a 20 KB limit).

## FILE FORMAT (only if you are writing a learning)

\`docs/learnings/<category>/<slug>.md\` — categories: architecture, backend, frontend, devops, qa, security, workflow.
\`\`\`
---
title: "<the reusable lesson, phrased as guidance — not 'we had a bug'>"
date: <YYYY-MM-DD>
severity: high | medium | low
tags: [3-8 lowercase keywords]
component: <testing | api | rendering | auth | database | general | ...>
evidence: "${wf.input} — <the slip point, e.g. 'no test for repointed-target retry; original code_review missed the contract drift'>"
---

1-3 sentences: the root cause, the slip point (which gate should catch it next time), and the concrete prevention (the test/pattern/angle).
\`\`\`
Slug from the title (lowercase, hyphens, ≤60 chars). Write BOTH copies: \`docs/learnings/<category>/<slug>.md\` (project) AND \`${agentDashboardPath}/docs/learnings/<category>/<slug>.md\` (global, so other projects benefit).

## RULES
- Merge before create: scan existing docs/learnings/ first; UPDATE an overlapping entry (sharpen it, add this evidence) instead of duplicating.
- The lesson must be about PREVENTING THE CLASS, not this one instance.
- Commit your changes (even a zero-learning run: nothing to commit is fine — just report the analysis). ${COMMIT_ON_CURRENT_BRANCH}${promotionHint}`,
        }];
        wf.steps.capture_learnings = { status: 'running', agents: launchWorkflowAgents(wf, slipAgent, { useWorktrees: false }) };
        state.saveWorkflow(wf);
        return res.json({ workflow: wf });
      }

      const captureAgent = [{
        role: 'Knowledge Curator', window: 'learnings', status: 'pending', reportFeedback: true,
        instruction: `You are a Knowledge Curator. Review the completed workflow and extract reusable learnings.

Workflow log: ${logFile}
Read the workflow log for the full feedback history from all agents across all rounds.

## THIS RUN'S SIGNAL — capture only what the failures taught

This run: ${runSignal.rounds} round(s), fix work: ${runSignal.hadFixWork ? `yes (${runSignal.fixCycleCount} fix cycle(s))` : 'no'}, operator overrides: ${runSignal.overrideCount}, hygiene-gate trips: ${runSignal.hygieneTrips}.

**Hard limits — the learnings pool must stay small to stay useful:**
1. **At most 3 new learnings from this run. Zero is a good outcome** — write learnings only for lessons the fix rounds / overrides / gate trips actually taught. Do not write "we did X and it worked" entries.
2. **Every learning must cite its evidence**: the round + finding (or override/gate trip) it came from, in a \`evidence:\` frontmatter field (e.g. \`evidence: "r2 code_review BLOCKING-1"\`). No evidence, no learning.
3. **Merge before create**: search existing docs/learnings/ files first. If a lesson overlaps an existing entry, UPDATE that file (sharpen the title/content, add the new evidence) instead of creating a near-duplicate.
${promotionHint}

## Classification — THIS IS CRITICAL

Every learning must be classified as either:

**CROSS-PROJECT** — A pattern that applies to ANY project using similar technology. Examples:
- "Escape </ in JSON embedded in <script> blocks" ← applies everywhere
- "Date-only strings parse as UTC midnight" ← universal JS/Node pitfall
- "XSS test assertions must account for structural script tags" ← general testing pattern

**PROJECT-SPECIFIC** — Something unique to THIS project's setup, config, or codebase. These should NOT go in learnings files. Examples:
- "Need to copy backend/.env to worktrees" ← this is a project config fix (worktree_env_files in config.yaml)
- "Port 4000 conflicts with Build Studio" ← infrastructure issue, not a code pattern
- "This project uses Fastify not Express" ← project fact, not a learning
- Anything about this project's specific file paths, database schema, or deployment setup

DO NOT write project-specific items as learnings. Instead, mention them in your feedback so the team can fix the config or docs directly — and if the repo has an ARCHITECTURE.md at its root, propose the exact revision of its relevant entry (component facts, guardrails, and test-infrastructure notes belong THERE, not in the learnings pool). Revise the entry in place rather than adding a paragraph: the file is the map of the code as it is now and stays under 20 KB.

## File Format — ONE FILE PER LEARNING

Each learning is a separate markdown file with YAML frontmatter:

\`\`\`
docs/learnings/<category>/<slug>.md
\`\`\`

Categories: architecture, backend, frontend, devops, qa, security, workflow

Example file \`docs/learnings/security/escape-script-closing-tags-in-embedded-json.md\`:

\`\`\`markdown
---
title: "Escape </ in JSON embedded in <script> blocks"
date: 2026-03-22
severity: high
tags: [xss, json, script, escape, html]
component: rendering
---

JSON.stringify does not escape </script> sequences. Any <script> element ends when the HTML parser sees </, so host-controlled content can break out of a JSON config block. Fix: .replace(/<\\//g, '<\\\\/') on the stringified output before embedding.
\`\`\`

### Frontmatter fields:
- **title**: Clear, actionable title (the learning itself, not a description of what happened)
- **date**: YYYY-MM-DD when discovered
- **severity**: high (build/deploy failure), medium (bug), low (style/preference)
- **tags**: Lowercase keywords for search — technical terms, APIs, tools involved. 3-8 tags.
- **component**: What area — testing, build, rendering, api, auth, database, general
- **evidence**: The round + finding / override / gate trip this lesson came from (e.g. "r2 code_review BLOCKING-1") — required

### File naming:
- Slug from the title, lowercase, hyphens, max 60 chars
- Example: \`escape-script-closing-tags-in-embedded-json.md\`

### Where to write:
1. Write to \`docs/learnings/<category>/<slug>.md\` (project copy)
2. ALSO write the same file to \`${agentDashboardPath}/docs/learnings/<category>/<slug>.md\` (global copy, so other projects benefit)

## Housekeeping

Before adding new entries, scan existing files in docs/learnings/:
- If a new learning overlaps with an existing file, update the existing file instead of creating a duplicate
- If an existing learning is no longer relevant (e.g., fixed in a dependency update), delete the file
- The system uses tags and content for relevance search — good tags make learnings discoverable

## Rules
- Do NOT duplicate learnings that already exist — check existing files first (merge-before-create, see Hard limits above)
- Only capture genuinely reusable patterns, not one-off fixes
- **0–3 new learnings per workflow.** Zero is a good outcome on a run whose failures taught nothing new.
- The body should be 1-3 sentences: what the problem is, why it happens, and how to fix/prevent it
- Commit your changes. ${COMMIT_ON_CURRENT_BRANCH}`,
      }];
      wf.steps.capture_learnings = { status: 'running', agents: launchWorkflowAgents(wf, captureAgent, { useWorktrees: false }) };
      state.saveWorkflow(wf);
      return res.json({ workflow: wf });
    }

    if (wf.currentStep === 'capture_learnings' && (action === 'approve' || action === 'skip')) {
      // Don't finalize the run while the Knowledge Curator is still working.
      // `approve` marks this step completed and sets currentStep='completed',
      // which clears the workflow and (via stopWorkflow) kills the curator's
      // tmux window — if it hadn't committed yet, its learnings are lost and no
      // docs/learnings commit lands. Observed on example-ios ex-108/110/111 (round-3
      // fix-loop runs): capture_learnings showed `completed` with the curator
      // still `running` and no feedback, and no learnings were captured. Round-N
      // curators review a longer feedback history, widening the window for a
      // premature approve. Mirror the fix_execution allDone guard. (`skip` is
      // exempt — it explicitly means "don't capture", so ending the agent is
      // the intended behaviour.)
      if (action === 'approve') {
        const clAgents = wf.steps.capture_learnings.agents || [];
        const stillRunning = clAgents.length > 0 && clAgents.some(a => a.status !== 'done' && a.status !== 'error');
        if (stillRunning) {
          return res.status(400).json({ error: 'capture_learnings is still running — wait for the Knowledge Curator to finish committing its docs/learnings files before approving. Approving now would kill it mid-write and lose the learnings. Use action "skip" only if you intend to discard learnings for this run.' });
        }
      }
      wf.steps.capture_learnings.status = action === 'skip' ? 'skipped' : 'completed';

      // Propagate new learnings to the cross-project shared store at ~/.build-studio/learnings/
      // so other projects benefit from insights discovered here.
      if (action === 'approve') {
        try {
          const { LEARNINGS_DIR } = require('@build-studio/shared/constants');
          const projectLearningsDir = path.join(projectRoot, 'docs/learnings');
          if (fs.existsSync(projectLearningsDir)) {
            const copyDir = (src, dst) => {
              fs.mkdirSync(dst, { recursive: true });
              for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
                if (entry.name === '_archive') continue; // archived entries stay archived — don't resurrect via propagation
                const srcPath = path.join(src, entry.name);
                const dstPath = path.join(dst, entry.name);
                if (entry.isDirectory()) {
                  copyDir(srcPath, dstPath);
                } else if (entry.name.endsWith('.md') && !fs.existsSync(dstPath)) {
                  // Only copy new files — don't overwrite edits made to existing entries
                  fs.copyFileSync(srcPath, dstPath);
                }
              }
            };
            copyDir(projectLearningsDir, LEARNINGS_DIR);
            console.log(`[workflow] Propagated learnings from ${projectLearningsDir} → ${LEARNINGS_DIR}`);
          }
        } catch (e) {
          console.warn(`[workflow] Failed to propagate learnings: ${e.message}`);
        }
      }

      // End-of-run expiry sweep: entries injected ≥30 times since their last
      // self-reported "applied" move to _archive (see archiveStaleLearnings).
      archiveStaleLearnings();

      completeWithOwnerChecks(wf);
      writeWorklog(wf);
      state.saveWorkflow(wf);
      return res.json({ workflow: wf, completed: wf.currentStep === 'completed' });
    }

    if (wf.currentStep === 'qa_validation' && action === 'send_to_devs') {
      const qaFeedback = (wf.steps.qa_validation.agents || []).filter(a => a.feedback).map(a => a.feedback).join('\n\n');
      // `notes` go to the devs; `qaNotes` wait for the QA round after the fix.
      // Kept only once the fix round is actually launched (see below).
      const stashQaNotes = () => qaOwnerNotes.stash(wf, body.qaNotes, { source: 'send to devs' });
      // Refuse to launch fix_plan with empty source feedback. Usually means the
      // qa_validation agent stalled or errored before submitting structured
      // feedback (mirrors the relaunch guard below). Without findings to triage,
      // the planner produces 0 tasks and the step ends up blocked anyway —
      // block early so the user re-runs qa_validation against the live pane
      // content (or submits feedback manually) before fix_plan even spins up.
      // One exception: an owner-directed round. The owner has stopped QA on
      // purpose (a suite made moot by a change they want first) and says what
      // to fix in `notes`. Requiring a QA report there meant re-running the very
      // suite they stopped (fazon, 2026-09-27). Explicit override + non-empty
      // notes only; the notes become the source the planner works from.
      const ownerDirected = !qaFeedback.trim() && body.override === true && typeof notes === 'string' && notes.trim();
      if (ownerDirected) {
        console.log('[workflow] qa_validation → fix_plan: owner-directed round, no QA report');
        wf.steps.qa_validation.status = 'completed';
        if (wf.steps.qa_validation.error) delete wf.steps.qa_validation.error;
        wf.steps.qa_validation.overrides = (wf.steps.qa_validation.overrides || []).concat({
          at: new Date().toISOString(), step: 'qa_validation', round: wf.round || 1,
          reason: body.overrideReason || 'owner-directed fix round without a QA report',
        });
        stashQaNotes();
        launchFixPlan(wf, 'qa_validation',
          '## QA\n\nNo QA report this round: the owner stopped the suite and directs this fix round. Work from the owner notes. The next qa_validation round re-tests.',
          notes, prdId);
        return res.json({ workflow: wf });
      }
      if (!qaFeedback.trim()) {
        const errored = (wf.steps.qa_validation.agents || []).some(a => a.status === 'error');
        return res.status(400).json({
          error: `Cannot send to devs: qa_validation has no feedback${errored ? ' (an agent errored — likely stalled by the watchdog)' : ''}. Re-run qa_validation so it produces structured findings, or submit feedback manually, before send_to_devs. `
            + 'To direct a fix round yourself instead, POST {"action":"send_to_devs","override":true,"notes":"<what to fix>"}.',
        });
      }
      // A gate that could not EXECUTE is an environment problem, not a defect.
      // Routing it into the fix loop produces a task no developer can complete —
      // which is exactly what happened when QA could not reach a browser, and
      // again when it was pointed at a dev-server port nobody was serving. The
      // fix planner then correctly diagnosed the mismatch and aimed a task at
      // the project. Stop here instead and name what needs fixing.
      // Unless QA also reported blocking defects from checks that DID run: those
      // go to the devs, and the planner is told the blocked check is not a task.
      // Findings only the owner can close (lib/awaiting-owner.js) are not fix
      // work either. With no code defect beside them, a fix round changes
      // nothing, so refuse unless the owner sends it on purpose: with notes
      // (they have acted and say what to do next) or an override. With code
      // defects, the devs get those, told the owner items are not tasks.
      const ownerItems = awaitingOwner.parseAwaitingOwner(qaFeedback);
      const ownerDirects = body.override === true || (typeof notes === 'string' && notes.trim());
      if (ownerItems.length && gateBlocked.blockingCount(qaFeedback) === 0 && !ownerDirects) {
        return res.status(400).json({
          error: `Cannot send to devs: every open finding waits on you, not on a developer — ${ownerItems.join('; ')}. `
            + 'A fix round would change nothing. Act on them, then send it back with notes saying what to do next, or relaunch qa_validation. '
            + 'To approve as it stands, use {"action":"approve","override":true}.',
          awaitingOwner: ownerItems,
        });
      }
      const ownerNote = ownerItems.length && !ownerDirects ? awaitingOwner.fixNoteForOwnerItems(ownerItems) : '';
      const qaBlocked = gateBlocked.parseGateBlocked(qaFeedback);
      const defectsToo = qaBlocked && gateBlocked.blockingCount(qaFeedback) > 0;
      if (defectsToo) {
        stashQaNotes();
        launchFixPlan(wf, 'qa_validation', qaFeedback + gateBlocked.plannerNoteForBlockedGate(qaBlocked.reason) + ownerNote, notes, prdId);
        return res.json({ workflow: wf });
      }
      if (qaBlocked && body.override !== true) {
        return res.status(400).json({
          error: `Cannot send to devs: qa_validation reported that a check could not run — "${qaBlocked.reason}". `
            + 'That is an environment problem, not a defect, and a fix task for it cannot be completed by a developer. '
            + 'Fix the environment and re-run qa_validation. If the check is not needed for this change, approve with {"action":"approve","override":true}. '
            + 'To route it to the devs anyway (e.g. a test whose own setup is too slow), POST {"action":"send_to_devs","override":true}.',
          gateBlocked: qaBlocked,
        });
      }
      stashQaNotes();
      launchFixPlan(wf, 'qa_validation', qaFeedback + ownerNote, notes, prdId);
      return res.json({ workflow: wf });
    }

    // --- Fix plan: relaunch (re-run the planner with the same source feedback) ---
    if (wf.currentStep === 'fix_plan' && action === 'launch') {
      const sourceStep = wf.fixSource;
      if (!sourceStep) return res.status(400).json({ error: 'Cannot relaunch fix_plan: wf.fixSource is missing' });
      const sourceFeedback = (wf.steps[sourceStep]?.agents || []).filter(a => a.feedback).map(a => a.feedback).join('\n\n');
      // Refuse to relaunch with empty source feedback — usually means the source
      // step (e.g. qa_validation) hit an error and never produced findings. Running
      // the planner with no input yields a 0-tasks plan that used to silently
      // shortcut to demo_review. Block early so the user re-runs the source step.
      if (!sourceFeedback.trim()) {
        const errored = (wf.steps[sourceStep]?.agents || []).some(a => a.status === 'error');
        return res.status(400).json({
          error: `Cannot relaunch fix_plan: source step "${sourceStep}" has no feedback${errored ? ' (an agent errored, possibly hit usage limits)' : ''}. Re-run ${sourceStep} so it produces findings, then relaunch fix_plan.`,
        });
      }
      launchFixPlan(wf, sourceStep, sourceFeedback, notes, prdId);
      return res.json({ workflow: wf });
    }

    // --- Fix plan: planner creates targeted fix tasks from review feedback ---
    if (wf.currentStep === 'fix_plan' && action === 'approve') {
      const plannerFeedback = (wf.steps.fix_plan.agents || []).map(a => a.feedback || '').join('\n');
      // Extraction lives in plan-contract.js because the POST-time check must
      // accept exactly what this path accepts — two implementations would move
      // the stall rather than remove it. Handles: closed json fence, unclosed
      // fence, unfenced object anchored on {"tasks" (example-ios EX-107,
      // 2026-06-18: pretty-printed unfenced JSON → "No valid fix plan"), and
      // plainly-stated empty plans.
      let fixPlan = extractFixPlan(plannerFeedback, tryParseJSON);
      if (fixPlan && fixPlan.tasks) {
        // Normalize task fields. Planner output schema varies (observed shapes
        // use title/scope, name/description, or summary). Without these
        // fallbacks, the fix_execution launcher dereferences `currentTask.name`
        // and `currentTask.description` as undefined and the agent ends up
        // with "**undefined**\nundefined" as its task description — observed
        // on example-ios PRD-009 fix-3 (2026-05-23) where the agent guessed from
        // git history and worked on the wrong task. Same fix as the
        // task_execution plan-approval normalization added 2026-05-22.
        fixPlan.tasks = fixPlan.tasks
          .filter(t => t.severity !== 'SKIP' && t.role !== null)
          .map(t => ({
            ...t,
            roles: t.roles?.length ? t.roles : (t.role ? [t.role] : (t.assignee ? [t.assignee] : [])),
            name: t.name || t.title || `Fix task ${t.id || ''}`.trim(),
            description: t.description || t.scope || t.summary || t.problem
              || (Array.isArray(t.instructions) ? t.instructions.join('\n') : t.instructions) || '',
          }));
      }

      if (!fixPlan || !Array.isArray(fixPlan.tasks)) {
        return res.status(400).json({ error: 'No valid fix plan found in planner feedback. The fix planner must output a ```json code block with a tasks array. Relaunch the fix plan step.' });
      }

      // 0 tasks is ambiguous: either everything is clean (legit shortcut) or the
      // planner had no input feedback to plan against. Distinguish by checking
      // whether the source step actually produced findings — if not, block here
      // instead of marching to demo_review.
      if (fixPlan.tasks.length === 0) {
        const sourceStep = wf.fixSource;
        const sourceFeedback = sourceStep
          ? (wf.steps[sourceStep]?.agents || []).filter(a => a.feedback).map(a => a.feedback).join('\n\n')
          : '';
        if (sourceStep && !sourceFeedback.trim()) {
          wf.steps.fix_plan.status = 'blocked';
          wf.steps.fix_plan.error = `Fix planner produced 0 tasks because source step "${sourceStep}" had no feedback. Re-run ${sourceStep} to produce findings, then relaunch fix_plan.`;
          state.saveWorkflow(wf);
          return res.status(400).json({ error: wf.steps.fix_plan.error });
        }

        // Generalised strict-mode guard: refuse 0-task fix plans whenever the
        // source step is a review step that actually reported blocking
        // findings. Closes the rationalisation escape hatch where fix_planner
        // marks legitimate findings as "out of scope" / "pre-existing" and
        // returns {tasks:[]} — observed across multiple sources:
        //   - qa_validation (example-ios PRD-012, 2026-05-25): 48 failed tests
        //     dismissed as baseline drift
        //   - ac_verification (2026-05-27): blocking findings dismissed,
        //     workflow jumped from fix_plan → device_testing
        //
        // Override path: POST {action:approve, override:true, overrideReason:"..."}.
        // Override is logged on wf.fixPlanOverrides for visibility.
        const REVIEW_SOURCE_STEPS = new Set([
          'qa_validation', 'ac_verification', 'code_review', 'security_audit',
          'final_review',
        ]);
        const qaStrict = (config.qa_validation && config.qa_validation.strict) !== false;
        // Only enforce on qa_validation when its strict mode is explicitly on;
        // other review sources enforce unconditionally — the very fact that
        // fix_plan was reached means send_to_devs fired, which means the
        // source reported blocking findings.
        const shouldEnforce =
          (sourceStep === 'qa_validation' && qaStrict) ||
          (sourceStep !== 'qa_validation' && REVIEW_SOURCE_STEPS.has(sourceStep));

        if (shouldEnforce) {
          // Detect findings in the source feedback. Any of these signals
          // means "the source step explicitly flagged something":
          const failMatch = sourceFeedback.match(/(\d+)\s+(?:failed|failures)\b/i)
            || sourceFeedback.match(/\*\*Failures:\*\*\s*(\d+)/i)
            || sourceFeedback.match(/\((\d+)\s+failed/i);
          const failureCount = failMatch ? parseInt(failMatch[1]) : 0;
          const blockingMatch = sourceFeedback.match(/\*\*Blocking:\*\*\s*(\d+)/i);
          const blockingCount = blockingMatch ? parseInt(blockingMatch[1]) : 0;
          const approvedNo = /\*\*Approved:\*\*\s*no\b/i.test(sourceFeedback);
          // An explicit clean approval means the source step triaged every
          // failing test as non-blocking (pre-existing / flaky / out of scope).
          // Combined with the fix_planner independently returning 0 tasks, an
          // empty fix plan is correct — not rationalisation (example-ios PRD-025,
          // 2026-06-03: QA "Approved: yes, Blocking: 0, 8 pre-existing iOS-26
          // failures" was miscounted as 8 blocking findings and dead-ended the
          // run). Don't conflate raw test-failure counts with blocking findings
          // when the source explicitly certified zero blockers.
          //
          // The reviewer OWNS the triage: a literal `**Approved:** yes` with
          // zero blocking findings is authoritative on its own. We previously
          // also required an explicit `**Blocking:** 0` line; QA reports that
          // wrote `Approved: yes` + `Failures: N (pre-existing)` WITHOUT that
          // line had their N failures miscounted as blocking findings and the
          // run dead-ended on EVERY PRD with a pre-existing-failure baseline
          // (example-ios PRD-051, example-web EX-104, example-app — 2026-06-18/19, each
          // needing a manual operator override). Trust the approval: drop the
          // blocking-line requirement (blockingCount defaults to 0 when the
          // line is absent). An explicit `Approved: no`, or `Approved: yes`
          // paired with `Blocking: N>0`, still counts as findings.
          const approvedYes = /\*\*Approved:\*\*\s*yes\b/i.test(sourceFeedback);
          const cleanApproval = approvedYes && !approvedNo && blockingCount === 0;
          // A QA report that says `Blocking: 7` and `Executed 647 tests, with 9
          // failures` has 7 findings, not 16: the failing tests ARE the
          // findings, already triaged. Only fall back to the raw failure count
          // when the report carries no blocking line at all.
          const totalFindings = cleanApproval ? 0 : (blockingMatch ? blockingCount : failureCount);
          // `Approved: no` alone is NOT a fix-required signal. A review step
          // can disapprove because items are UNTESTABLE (pending owner action,
          // external upload, manual device install) — those produce zero
          // blockers and zero failing tests, and 0 fix tasks is the correct
          // verdict. Only treat actual counts as "needs fixing". Observed
          // on example-app PRD-007 (2026-05-27): AC verifier emitted
          // `Approved: no | Blocking: 0` because 4 ACs were UNTESTABLE
          // pending owner-side TestFlight upload; fix_planner correctly
          // returned 0 tasks but the old guard blocked it as rationalisation.
          const hasFindings = totalFindings > 0;

          // The planner may have found that a finding can only be cleared by
          // the owner (a device check, an account, a decision) and said so
          // under `### Owner action required`. That is not a dodged finding:
          // it is the run waiting on a person, and the card says what to do.
          const ownerAction = hasFindings && !body.override ? extractOwnerAction(plannerFeedback) : null;
          if (ownerAction) {
            const summary = `${totalFindings} blocking finding(s)`;
            wf.steps.fix_plan.status = 'blocked';
            wf.steps.fix_plan.ownerAction = { text: ownerAction.slice(0, 4000), sourceStep, at: new Date().toISOString() };
            wf.steps.fix_plan.error = `Waiting on you: owner action required. The fix planner found that ${summary} from "${sourceStep}" can only be cleared by you, so it planned no agent tasks. `
              + `Done them? Relaunch the fix plan: the planner sees your change and plans the agent work it was waiting for. `
              + `Deferring them? Approve with an override reason saying where to; the run then continues without fixing them.`;
            state.saveWorkflow(wf);
            return res.status(400).json({
              error: wf.steps.fix_plan.error,
              needsOverride: true,
              ownerAction: wf.steps.fix_plan.ownerAction,
              sourceStep,
              failureCount,
              blockingCount,
              approvedNo,
            });
          }

          if (hasFindings && !body.override) {
            const summary = totalFindings > 0
              ? `${totalFindings} blocking finding(s)`
              : `Approved: no`;
            wf.steps.fix_plan.status = 'blocked';
            wf.steps.fix_plan.error = `Fix planner returned 0 tasks but source step "${sourceStep}" reported ${summary}. Empty fix plans against a review step that flagged blockers are usually rationalisation — every flagged finding should produce a fix task. To bypass, POST {"action":"approve","override":true,"overrideReason":"<short reason>"} to /api/workflow/advance. The override is logged on wf.fixPlanOverrides.`;
            state.saveWorkflow(wf);
            return res.status(400).json({
              error: wf.steps.fix_plan.error,
              needsOverride: true,
              sourceStep,
              failureCount,
              blockingCount,
              approvedNo,
            });
          }
          if (hasFindings && body.override) {
            wf.fixPlanOverrides = wf.fixPlanOverrides || [];
            wf.fixPlanOverrides.push({
              at: new Date().toISOString(),
              round: wf.round || 1,
              sourceStep,
              failureCount,
              blockingCount,
              reason: (body.overrideReason || '').toString().slice(0, 500) || '(no reason provided)',
            });
            console.log(`[workflow] fix_plan 0-task override accepted (source=${sourceStep}, failures=${failureCount}, blocking=${blockingCount}): ${body.overrideReason || '(no reason)'}`);
            if (wf.steps.fix_plan.ownerAction) {
              wf.fixPlanOverrides[wf.fixPlanOverrides.length - 1].ownerAction = wf.steps.fix_plan.ownerAction.text.slice(0, 1000);
              delete wf.steps.fix_plan.ownerAction;
            }
          }
        }
        // Advance to the step AFTER the source step in the workflow's OWN active
        // sequence — NOT hard-coded to the execution preset. Previously this skipped
        // any intermediate gates (ac_verification, device_testing, security_audit)
        // whenever fix_plan resolved with 0 tasks. Observed on example-ios PRD-012
        // (2026-05-25): qa_validation → fix_plan (0 tasks) → demo_review, with
        // ac_verification + device_testing + security_audit all silently skipped.
        // A SEPARATE bug (fazon FAZ-187, 2026-07-18): this used to read
        // `config.workflow.execution` unconditionally, so a bugfix run whose
        // qa_validation reported pre-existing-only failures (0 fix tasks, correctly)
        // advanced into `ac_verification` — a step that exists in the execution
        // preset but NOT in the bugfix sequence, wedging the workflow on a step no
        // launch handler recognizes. `stepSequence()` is type-aware (bugfix vs
        // execution) and already exists for exactly this; use it here too.
        const seq = stepSequence(wf, config);
        const srcIdx = sourceStep ? seq.indexOf(sourceStep) : -1;
        // Manual human gates (device_testing, demo_review) must be RE-RUN after a
        // send-back, not advanced past — the owner re-tests on the device / re-reviews
        // the demo. For a REVIEW source step, advancing to srcIdx+1 is correct (re-running
        // the review would just re-approve the now-fixed code). But for a re-test gate,
        // srcIdx+1 silently SKIPS the re-test — e.g. on example-app device_testing is
        // immediately followed by demo_review, so a 0-task fix_plan jumped straight to
        // demo_review and the owner never got to re-test. Route back to the gate instead.
        // (Both gates are execution-only concepts; RERUN_GATES.has(sourceStep) is
        // simply false for every bugfix sourceStep, so this is inert there.)
        const RERUN_GATES = new Set(['device_testing', 'demo_review']);
        // Terminal fallback (source step not found, or already last in sequence):
        // 'demo_review' is a reasonable default for an execution run (everything
        // funnels toward it) but doesn't exist in the bugfix sequence at all —
        // fall back to re-running the source step instead, same treatment as a
        // RERUN_GATES hit.
        const advanceTo = RERUN_GATES.has(sourceStep)
          ? sourceStep
          : (srcIdx >= 0 && srcIdx < seq.length - 1)
            ? seq[srcIdx + 1]
            : (wf.type === 'bugfix' ? (sourceStep || seq[0]) : 'demo_review');
        console.log(`[workflow] Fix plan has 0 tasks — advancing ${sourceStep || '?'} → ${advanceTo}${RERUN_GATES.has(sourceStep) ? ' (re-run manual gate)' : ''}`);
        wf.steps.fix_plan.status = 'completed';
        wf.fixPlan = fixPlan;
        wf.currentStep = advanceTo;
        wf.steps[advanceTo] = { ...(wf.steps[advanceTo] || {}), status: 'pending', agents: [] };
        state.saveWorkflow(wf);
        return res.json({ workflow: wf, needsAdvance: true });
      }

      wf.steps.fix_plan.status = 'completed';
      wf.fixPlan = fixPlan;

      wf.fixExecutionRound = (wf.fixExecutionRound || 0) + 1;
      wf.currentStep = 'fix_execution';
      wf.steps.fix_execution = { status: 'pending', agents: [], completedTasks: [] };
      state.saveWorkflow(wf);
      return res.json({ workflow: wf, needsAdvance: true });
    }

    // --- Fix execution: iterate through fix tasks, one at a time ---
    if (wf.currentStep === 'fix_execution') {
      const fixPlan = wf.fixPlan;
      if (!fixPlan || !fixPlan.tasks) {
        return res.status(400).json({ error: 'No fix plan found. Run the fix plan step first.' });
      }

      const fixStep = wf.steps.fix_execution;

      // Round-based reset: each time fix_plan approves a new plan it increments fixExecutionRound.
      // Reset fixTaskIndex to 0 exactly once per round, regardless of how fix_execution is entered.
      if ((wf.fixExecutionRound || 0) > (wf._lastFixExecutionRound || 0)) {
        wf.fixTaskIndex = 0;
        wf._lastFixExecutionRound = wf.fixExecutionRound;
        console.log(`[workflow] fixTaskIndex reset to 0 for fix round ${wf.fixExecutionRound}`);
      }

      const currentIdx = wf.fixTaskIndex || 0;

      // ── PRD-001: Monolithic fix_execution ──────────────────────────────────
      // Launches ONE agent that handles all fix tasks in a single pass. Saves
      // the per-task context-acquisition overhead (~7× tokens in the PRD-009
      // experiment) and lets the agent address cross-cutting issues in one go.
      //
      // Default flipped to 'monolithic' 2026-05-27 (matches task_execution
      // default). Projects opt out via:
      //   step_strategies:
      //     fix_execution: fine-grained
      // A lean fix round is one task for the builder, so always monolithic.
      const fixStrategy = lean.isLean(wf) ? 'monolithic' : (config.step_strategies && config.step_strategies.fix_execution) || 'monolithic';

      if (fixStrategy === 'monolithic' && currentIdx === 0) {
        // Monolithic launch: pick a single role (the most common in the plan; tie-break by appearance order)
        const roleCounts = new Map();
        for (const t of fixPlan.tasks) {
          for (const r of (t.roles || [])) {
            roleCounts.set(r, (roleCounts.get(r) || 0) + 1);
          }
        }
        const primaryRole = [...roleCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
        const findRole = require('../config').findRole;
        const resolvedRole = primaryRole ? (findRole(config, primaryRole) || findRole(config, primaryRole.replace(/_/g, ' ')) || (config.roles.execution || []).find(r => r.role.toLowerCase() === primaryRole.toLowerCase())) : null;

        if (!resolvedRole) {
          fixStep.status = 'blocked';
          fixStep.error = `Monolithic fix_execution: cannot resolve role from fix plan. Tasks reference: ${[...roleCounts.keys()].join(', ')}. Known: ${(config.roles.execution || []).map(r => r.role).join(', ')}.`;
          state.saveWorkflow(wf);
          return res.status(400).json({ error: fixStep.error, workflow: wf });
        }

        if (action === 'launch' || action === 'next_task' || (fixStep.status === 'pending' && !fixStep.agents?.length)) {
          // Build the fix-task list as a structured block in the prompt
          const taskBlock = fixPlan.tasks.map((t, i) => {
            const issues = (t.issues_addressed || []).join(', ');
            return `### Fix ${i + 1}/${fixPlan.tasks.length} · ${t.id || ''} — ${t.name || t.title || ''}\n\n${t.description || ''}\n\nIssues: ${issues || '(see description)'}`;
          }).join('\n\n---\n\n');

          const leanTask = lean.isLean(wf) ? fixPlan.tasks[0] : null;
          const agent = {
            role: resolvedRole.role,
            window: `fix-mono-${resolvedRole.role.toLowerCase().replace(/\s+/g, '-').slice(0, 10)}`,
            status: 'pending',
            reportFeedback: true,
            instruction: leanTask ? `You are a ${resolvedRole.role}. Read your role definition at .claude/commands/${resolvedRole.command} first.

PRD path: ${wf.prdPath}
${wf.fixSource === 'merge_to_main'
  ? lean.leanMergeFixSection({ prdPath: wf.prdPath, gateOutput: leanTask.description, defaultBranch: wf.defaultBranch, round: wf.mergeFixRounds || 1, maxRounds: mergeGateFix.MAX_MERGE_FIX_ROUNDS })
  : owned.isOwned(wf)
    ? owned.ownedFixSection({ prdPath: wf.prdPath, findings: leanTask.description, notes: leanTask.notes })
    : lean.leanFixSection({ prdPath: wf.prdPath, findings: leanTask.description, notes: leanTask.notes })}

${COMMIT_ON_CURRENT_BRANCH}

Use the /${resolvedRole.skill} skill.
${FIX_EXECUTION_EFFICIENCY_INSTRUCTIONS}${STRUCTURED_FEEDBACK_INSTRUCTIONS}` : `You are a ${resolvedRole.role}. Read your role definition at .claude/commands/${resolvedRole.command} first.

You are running in MONOLITHIC FIX MODE — one agent, ${fixPlan.tasks.length} fix tasks, single context.

PRD path: ${wf.prdPath}

## YOUR FIX TASKS (${fixPlan.tasks.length} total)

${taskBlock}

## EXECUTION GUIDANCE

- Work through the tasks in order. They are listed in the order the fix planner emitted them.
- **Commit per task** (one git commit per fix), so each commit message references the fix id (e.g. \`fix(prd-XXX): ... (${fixPlan.tasks[0]?.id || 'task-id'})\`). The dashboard's findings checklist auto-checks items by matching commit messages to finding IDs — accurate commits keep the operator's progress view accurate. ${COMMIT_ON_CURRENT_BRANCH}
- Stay within scope. Do NOT refactor unrelated code or fix pre-existing issues outside these tasks.
- If a task uncovers an issue that's clearly out of scope, note it in your final feedback under "## Out of scope (defer)" but do not address it now.
- After all tasks: rebuild + run the relevant test suite to confirm no regressions, then POST your structured feedback.

Use the /${resolvedRole.skill} skill.
${FIX_EXECUTION_EFFICIENCY_INSTRUCTIONS}${STRUCTURED_FEEDBACK_INSTRUCTIONS}`,
          };

          captureStepAgentTokens(fixStep);
          fixStep.status = 'running';
          fixStep.currentTask = { id: 'monolithic-fix-batch', name: `${fixPlan.tasks.length} fixes in one pass`, roles: [resolvedRole.role] };
          fixStep.agents = launchWorkflowAgents(wf, [agent], { useWorktrees: false });
          fixStep.strategy = 'monolithic';
          state.saveWorkflow(wf);
          return res.json({ workflow: wf });
        }

        if (action === 'approve') {
          const allDone = (fixStep.agents || []).every(a => a.status === 'done' || a.status === 'error');
          if (!allDone) return res.status(400).json({ error: 'Monolithic fix agent has not finished yet.' });

          // Mark all fix tasks completed at once. Findings status (in_progress/done)
          // is inferred separately by extractFindings via commit-message matching.
          if (!fixStep.completedTasks) fixStep.completedTasks = [];
          for (const t of fixPlan.tasks) {
            fixStep.completedTasks.push({
              ...t,
              status: 'completed',
              agentFeedback: (fixStep.agents || []).map(a => ({ role: a.role, feedback: a.feedback })),
            });
          }
          captureStepAgentTokens(fixStep);
          fixStep.status = 'completed';
          wf.fixTaskIndex = fixPlan.tasks.length; // mark all done so the existing "all tasks done" path picks up
          wf.round++;

          if (capExceeded(wf)) {
            wf.currentStep = 'review_cap_reached';
            wf.steps.review_cap_reached = { status: 'blocked', cap: wf.fixSource || 'fix', rounds: wf.round };
            state.saveWorkflow(wf);
            broadcast('workflow-updated', {});
            return res.json({ workflow: wf, warning: `Fix loop reached ${MAX_REVIEW_ROUNDS} rounds.` });
          }
          const returnTo = fixReturnStep(wf);
          wf.currentStep = returnTo;
          wf.steps[returnTo] = { status: 'pending', agents: [] };
          state.saveWorkflow(wf);
          broadcast('workflow-updated', {});
          return res.json({ workflow: wf });
        }
      }

      // All fix tasks done → merge and go to code_review
      if (currentIdx >= fixPlan.tasks.length) {
        fixStep.status = 'completed';
        wf.round++;

        if (capExceeded(wf)) {
          console.log(`[workflow] Fix loop capped at ${MAX_REVIEW_ROUNDS} rounds (source: ${wf.fixSource}). Blocking — requires user decision.`);
          wf.currentStep = 'review_cap_reached';
          wf.steps.review_cap_reached = { status: 'blocked', cap: wf.fixSource || 'fix', rounds: wf.round };
          state.saveWorkflow(wf);
          broadcast('workflow-updated', {});
          return res.json({ workflow: wf, warning: `Fix loop reached ${MAX_REVIEW_ROUNDS} rounds. Choose: advance anyway or cancel.` });
        }

        const returnTo = fixReturnStep(wf);
        wf.currentStep = returnTo;
        wf.steps[returnTo] = { status: 'pending', agents: [] };
        state.saveWorkflow(wf);
        broadcast('workflow-updated', {});
        return res.json({ workflow: wf });
      }

      const currentTask = fixPlan.tasks[currentIdx];

      // Launch fix task — sequential execution: no branches, work directly in project root
      if (action === 'launch' || (fixStep.status === 'pending' && !fixStep.agents?.length) || action === 'next_task') {
        const taskRoles = currentTask.roles || [];
        const devAgents = taskRoles.map(roleName => {
          const normalized = roleName.replace(/_/g, ' ');
          const role = require('../config').findRole(config, roleName) || require('../config').findRole(config, normalized) || (config.roles.execution || []).find(r => r.role.toLowerCase() === normalized.toLowerCase());
          if (!role) return null;
          return {
            role: role.role,
            window: `fix${currentIdx + 1}-${role.role.toLowerCase().replace(/\s+/g, '-').slice(0, 8)}`,
            status: 'pending',
            reportFeedback: true,
            instruction: `You are a ${role.role}. Read your role definition at .claude/commands/${role.command} first.

Fix TASK ${currentIdx + 1} of ${fixPlan.tasks.length}.

PRD path: ${wf.prdPath}

## YOUR FIX TASK (${currentIdx + 1}/${fixPlan.tasks.length})

**${currentTask.name}**

${currentTask.description}

Issues addressed: ${(currentTask.issues_addressed || []).join(', ') || 'see task description'}

## SCOPE — CRITICAL

Only fix what this task describes. Do NOT refactor unrelated code.
Do NOT fix pre-existing issues outside this task's scope.

Use the /${role.skill} skill. Commit your changes when done. ${COMMIT_ON_CURRENT_BRANCH}
${FIX_EXECUTION_EFFICIENCY_INSTRUCTIONS}${STRUCTURED_FEEDBACK_INSTRUCTIONS}`,
          };
        }).filter(Boolean);

        if (devAgents.length === 0) {
          // No role resolved for this fix task — this almost always means the
          // fix planner emitted a role name the lookup doesn't recognise (e.g.
          // "/backend_dev" before findRole tolerated the slash form). Silently
          // skipping every task lets fix_execution "complete" with zero work
          // done, so block instead and surface the issue.
          const requested = (currentTask.roles || currentTask.role || []);
          const requestedStr = Array.isArray(requested) ? requested.join(', ') : String(requested);
          const knownRoles = (config.roles.execution || []).map(r => `${r.role} (/${r.skill})`).join(', ');
          fixStep.status = 'blocked';
          fixStep.error = `Fix task ${currentIdx + 1} ("${currentTask.name || currentTask.id || 'unnamed'}") requested role(s) [${requestedStr}] that don't match any execution role. Known: ${knownRoles}. Relaunch fix_plan and ensure roles match the available execution roles.`;
          state.saveWorkflow(wf);
          return res.status(400).json({ error: fixStep.error, workflow: wf });
        }

        captureStepAgentTokens(fixStep);
        fixStep.status = 'running';
        fixStep.currentTask = currentTask;
        fixStep.agents = launchWorkflowAgents(wf, devAgents, { useWorktrees: false });
        state.saveWorkflow(wf);
        return res.json({ workflow: wf });
      }

      // Approve current fix task → advance to next
      if (action === 'approve') {
        const allDone = (fixStep.agents || []).every(a => a.status === 'done' || a.status === 'error');
        if (!allDone) {
          return res.status(400).json({ error: 'Not all agents have finished this fix task yet.' });
        }

        if (!fixStep.completedTasks) fixStep.completedTasks = [];
        fixStep.completedTasks.push({
          ...currentTask,
          status: 'completed',
          agentFeedback: (fixStep.agents || []).map(a => ({ role: a.role, feedback: a.feedback })),
        });

        captureStepAgentTokens(fixStep);
        wf.fixTaskIndex = currentIdx + 1;
        fixStep.status = 'pending';
        fixStep.agents = [];
        state.saveWorkflow(wf);

        if (wf.fixTaskIndex >= fixPlan.tasks.length) {
          // All fix tasks done — merge and go to code_review
          fixStep.status = 'completed';
          wf.round++;

          if (capExceeded(wf)) {
            console.log(`[workflow] Fix loop capped at ${MAX_REVIEW_ROUNDS} rounds (source: ${wf.fixSource}). Blocking.`);
            wf.currentStep = 'review_cap_reached';
            wf.steps.review_cap_reached = { status: 'blocked', cap: wf.fixSource || 'fix', rounds: wf.round };
            state.saveWorkflow(wf);
            broadcast('workflow-updated', {});
            return res.json({ workflow: wf, warning: `Fix loop reached ${MAX_REVIEW_ROUNDS} rounds.` });
          }

          const returnTo2 = fixReturnStep(wf);
          wf.currentStep = returnTo2;
          wf.steps[returnTo2] = { status: 'pending', agents: [] };
          state.saveWorkflow(wf);
          broadcast('workflow-updated', {});
          return res.json({ workflow: wf });
        }

        return res.json({ workflow: wf, needsAdvance: true });
      }
    }

    // Review cap reached — user must explicitly choose to advance or cancel
    if (wf.currentStep === 'review_cap_reached') {
      const capInfo = wf.steps.review_cap_reached;
      // Continue = back to the review, as the loop would have gone; the guard
      // then counts afresh (see capExceeded).
      if (action === 'approve' || action === 'skip' || action === 'another_round') {
        wf.steps.review_cap_reached.status = 'skipped';
        restartCapBudget(wf);
        const capReturnTo = fixReturnStep(wf);
        // Past the cap the next agent is QA itself: notes are for that round.
        if (capReturnTo === 'qa_validation') qaOwnerNotes.stash(wf, body.qaNotes || notes, { source: 'review cap' });
        wf.currentStep = capReturnTo;
        wf.steps[capReturnTo] = { status: 'pending', agents: [] };
        state.saveWorkflow(wf);
        broadcast('workflow-updated', {});
        return res.json({ workflow: wf });
      }
      return res.status(400).json({ error: 'Review cap reached. Choose "Advance anyway" to skip remaining fixes, or cancel the workflow.' });
    }

    return res.status(400).json({ error: `no valid transition for step=${wf.currentStep} action=${action}` });
  }

  // For the work queue (lib/api/work-queue.js): the same start, and the same
  // checks without starting, as POST /workflow/start.
  router.startWorkflow = startWorkflow;
  router.workflowReadiness = (body) => startWorkflow(body, { dryRun: true });
  // For reconcile tracks (lib/api/reconcile.js), which run their agents beside
  // the workflow slot: the same launcher, reporting to the track's endpoint.
  router.launchAgents = launchWorkflowAgents;
  // The minute's live usage read, run on demand (tests; lib/run-cost.js).
  router.liveUsageTick = liveUsageTick;

  return router;
}

/**
 * True when a PRD's Companion Specs section declares there are none: no
 * table row, and the "None required" note the PRD template prescribes.
 * Pure; exported for tests.
 */
function companionSpecsDeclaredNone(section) {
  const text = String(section || '');
  const tableRow = text.split('\n').some((l) => { const t = l.trim(); return t.startsWith('|') && t.endsWith('|'); });
  return !tableRow && /\bnone\s+(?:are\s+)?required\b/i.test(text);
}

// Pure project-state.md rewrite for a completed PRD (no I/O — exported for
// unit tests; markPrdDone wraps it with read/write/commit).
// Returns { content, backlogRowChanged }.
function markPrdDoneContent(original, prdId, today) {
  let content = original;

  // ---- Backlog table row update ----
  // The previous regex assumed a specific column order (PRD column immediately
  // followed by status column with one of `**Active**` / `**In Progress**` /
  // `**PRD Ready**` / `Pending`). Real projects vary: Status usually comes
  // BEFORE the PRD column, and some projects (e.g. example-ios) use narrative
  // status text like `**Active — Preparation.** PRD-002 drafted ...`.
  //
  // New approach: walk rows under `## Backlog`, find any row containing the
  // PRD ID with word-boundary, then locate its status cell by scanning for
  // an "active-status" keyword regardless of column position. Replace that
  // cell with a compact "Done" line.
  const ACTIVE_PATTERNS = [
    /\*\*Active\b/i,            // **Active**, **Active — Preparation**, etc.
    /\*\*In Progress\*\*/i,
    /\*\*PRD Ready\*\*/i,
    /\*\*Preparation\b/i,
    /\bPending\b/,
  ];
  const lines = content.split('\n');
  const prdIdRe = new RegExp(`\\b${prdId}\\b`, 'i');
  let inBacklog = false;
  let backlogRowChanged = false;
  for (let i = 0; i < lines.length; i++) {
    if (/^##\s+Backlog\b/i.test(lines[i])) { inBacklog = true; continue; }
    if (inBacklog && /^##\s+/.test(lines[i]) && !/^##\s+Backlog\b/i.test(lines[i])) {
      inBacklog = false;
    }
    if (!inBacklog) continue;
    if (!lines[i].startsWith('|')) continue;
    // Skip header + separator lines
    if (/^\|\s*[-:|\s]+\s*$/.test(lines[i])) continue;
    if (!prdIdRe.test(lines[i])) continue;

    // Split into cells. A line like `| a | b | c |` yields ['', ' a ', ' b ', ' c ', ''].
    const cells = lines[i].split('|');
    let statusIdx = -1;
    for (let c = 1; c < cells.length - 1; c++) {
      if (ACTIVE_PATTERNS.some(p => p.test(cells[c]))) { statusIdx = c; break; }
    }
    if (statusIdx === -1) continue;
    cells[statusIdx] = ` **Done.** ${prdId} shipped ${today}. `;
    lines[i] = cells.join('|');
    backlogRowChanged = true;
  }
  if (backlogRowChanged) content = lines.join('\n');

  // ---- Active PRD section update ----
  // Replace everything under `## Active PRD` up to the next heading, not just
  // the first paragraph. Replacing one paragraph left the rest in place, so
  // each run stacked another "None — X complete" above the last one and the
  // descriptions of long-finished PRDs stayed: one project carried eleven such
  // lines over ~60 KB of history, in the file every agent reads first.
  // Subsections (`### Completed prep work`) still stay.
  {
    const ls = content.split('\n');
    const head = ls.findIndex((l) => /^## Active PRD\s*$/.test(l));
    if (head >= 0) {
      let start = head + 1;
      while (start < ls.length && ls[start].trim() === '') start++;
      let end = start;
      while (end < ls.length && !/^#/.test(ls[end])) end++;
      while (end > start && ls[end - 1].trim() === '') end--;
      ls.splice(start, end - start, `None — ${prdId} complete. Next: scope next PRD.`);
      content = ls.join('\n');
    }
  }

  // ---- Phase line + Last updated ----
  content = content.replace(
    /- \*\*Phase:\*\* Phase (\d+) — Iteration (\d+) complete\..*/,
    (match, phase, iter) => `- **Phase:** Phase ${phase} — Iteration ${parseInt(iter, 10) + 1} complete. ${prdId} done.`
  );
  // The whole line: agents appended a summary of each PRD after the date, and
  // replacing only the date kept them (one line had reached 69,500 characters).
  content = content.replace(/^- \*\*Last updated:\*\* \d{4}-\d{2}-\d{2}.*$/m, `- **Last updated:** ${today}`);

  return { content, backlogRowChanged };
}

module.exports = {
  createWorkflowRouter,
  // Exported for unit tests (pure helpers — no I/O).
  iosDerivedDataGuidance,
  builderTestRequirement,
  resolveReviewerCliAtStart,
  DEFAULT_BUGFIX_STEPS,
  bugfixDisciplineBlock,
  bugfixSequence,
  DEFAULT_RECONCILE_STEPS,
  reconcileSequence,
  fixReturnStep,
  stepSequence,
  nextStepInSequence,
  sequenceNextStep,
  validateBugfixStart,
  resolveBuilderRole,
  validateBuilderRole,
  buildBugfixTask,
  markPrdDoneContent,
  companionSpecsDeclaredNone,
  collectMissingAcArtifacts, findPlaywrightConfigs,
  qaStrictGateVerdict,
  extractOwnerChecklist,
  findIncompleteRequiredSpecs,
};
