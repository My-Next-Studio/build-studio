'use strict';

// Which E2E tests a workflow step runs.
//
// The full E2E suite does not belong in a workflow (owner decision,
// 2026-11-23). It is the slowest thing a project has: phoclub's 395 Playwright
// tests take 30–90 minutes on one worker, and QA ran all of them in each round
// of PHO-035 because its prompt said to run the project's `test:e2e` script,
// while the builder's "COMPLETE test suite" requirement read the same way. A
// regression that only the full suite would catch is caught by the nightly run,
// which exists for exactly that.
//
// So by default every step runs only the E2E specs its branch adds or
// modifies. A project without a nightly run that wants the old behaviour sets
// `qa_validation.e2e_scope: full`.

/** Failures after which an E2E run stops (Playwright --max-failures). */
const E2E_MAX_FAILURES = 5;

/** 'changed' (default) or 'full'. */
function e2eScope(config) {
  return config && config.qa_validation && config.qa_validation.e2e_scope === 'full' ? 'full' : 'changed';
}

/**
 * Lists the E2E spec files a branch adds or modifies. Git pathspec wildcards
 * match across directories, so `*.spec.*` finds `apps/web/e2e/x.spec.ts`.
 */
function changedSpecsCommand(baseBranch = 'main') {
  return `git diff --name-only --diff-filter=AM ${baseBranch}...HEAD -- '*.spec.*' '*.e2e.*'`;
}

/** The fail-fast rule, for any E2E command a step runs. */
function failFastRule() {
  return `**Stop an E2E run early.** Whatever E2E command you run, cap its failures: `
    + `Playwright \`--max-failures=${E2E_MAX_FAILURES}\`, or the runner's own equivalent (Cypress/Jest \`--bail\`). `
    + `When the cap is reached, do not re-run: report the failures you have, with the first failure's cause, as your findings.`;
}

/** What a changed-scope step does about E2E, as instruction text. */
function changedScopeRule(baseBranch) {
  return `Run ONLY the E2E specs this branch adds or modifies, never the whole E2E suite (\`test:e2e\`, \`e2e\`, a bare \`playwright test\`): `
    + `the full suite runs nightly, outside the workflow. List them with\n`
    + `  \`${changedSpecsCommand(baseBranch)}\`\n`
    + `and pass them to the runner by path (Playwright: \`npx playwright test <files> --max-failures=${E2E_MAX_FAILURES}\`, with the project's config). `
    + `If the branch changes shared E2E code (fixtures, helpers, the runner config) but no spec, run the specs that import what changed, still not the whole suite. `
    + `If the list is empty, no E2E run is needed: say so.`;
}

/**
 * QA step 1's JS clause: which package scripts make up "the test suite".
 * @param {object} config
 * @param {string[]} playwrightConfigs  Playwright configs found in the project
 */
function qaSuiteClause(config, playwrightConfigs = []) {
  const pw = playwrightConfigs.length;
  if (e2eScope(config) === 'full') {
    return "the project's own scripts in `package.json` (`npm test`, and any `test:e2e`/`e2e` script), in the package that has them. "
      + (pw ? `Playwright is configured (${playwrightConfigs.join(', ')}): run it for E2E with that config.` : '');
  }
  return "the project's own scripts in `package.json` (`npm test`), in the package that has them, but NOT the E2E suite (`test:e2e`, `e2e`, a bare `playwright test`): E2E is step 3, scoped to this branch. "
    + (pw ? `Playwright is configured (${playwrightConfigs.join(', ')}): use that config in step 3.` : '');
}

/** QA step 3: the E2E run. */
function qaE2eStep(config, baseBranch) {
  if (e2eScope(config) === 'full') return `Run any E2E/Playwright .spec.* files written for this PRD. ${failFastRule()}`;
  return `${changedScopeRule(baseBranch)} ${failFastRule()}`;
}

/**
 * The builder's E2E exception to "the COMPLETE test suite".
 * @returns {{ goalClause: string, guidance: string }}  both empty for scope full
 */
function builderE2eClause(config, baseBranch) {
  if (e2eScope(config) === 'full') return { goalClause: '', guidance: '' };
  return {
    goalClause: ', except the E2E suite: only the E2E specs this branch adds or modifies are run (the full E2E suite runs nightly, outside the workflow)',
    guidance: `\n- E2E is the exception to the full suite. ${changedScopeRule(baseBranch)} ${failFastRule()}`,
  };
}

module.exports = {
  E2E_MAX_FAILURES, e2eScope, changedSpecsCommand, failFastRule, qaSuiteClause, qaE2eStep, builderE2eClause,
};
