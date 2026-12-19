'use strict';

/**
 * The `owned` execution chain: QA owns the test suite, the builder owns the code.
 * See docs/plans/owned-execution.md for why it exists and how it is compared.
 *
 * An owned run is a lean-family run (lean-execution.js isLean is true for it):
 * the same routing, one builder task, fix rounds without a fix planner, and
 * qa_validation as the one review. It changes four things:
 *
 * - QA writes the acceptance tests FIRST, in a qa_tests step before the build,
 *   into the existing tests of the areas the feature touches. It also updates
 *   the existing tests the feature changes, and reports a test plan: the
 *   acceptance tests, the regression scope validation runs, and the tests it
 *   changed.
 * - The builder works alone, with no subagents, so it can run on Codex as well
 *   as Claude. It owns the code it changes: it integrates and refactors within
 *   reach of the feature, and treats QA's acceptance tests as the contract.
 * - QA validates with the planned suite (the test plan), not the whole suite,
 *   and reviews the change for ownership as well as correctness.
 * - Both roles carry the ownership contract (ownership-contract.md), the one
 *   copy of that text.
 *
 * Everything here is pure apart from reading the contract file once.
 */

const fs = require('fs');
const path = require('path');

const OWNED_PRESET = 'owned';

const OWNED_EXECUTION_STEPS = [
  'qa_tests', 'planning', 'task_execution', 'merge_for_review', 'qa_validation', 'merge_to_main',
  'capture_learnings', 'owner_checks',
];

function isOwned(wf) {
  return !!wf && wf.type === 'execution' && wf.preset === OWNED_PRESET;
}

let contractCache = null;

/** A `## <name>` section of ownership-contract.md, without its heading. */
function contractSection(name) {
  if (!contractCache) {
    const text = fs.readFileSync(path.join(__dirname, 'ownership-contract.md'), 'utf8')
      .replace(/<!--[\s\S]*?-->/g, '');
    contractCache = {};
    for (const part of text.split(/^## /m).slice(1)) {
      const nl = part.indexOf('\n');
      contractCache[part.slice(0, nl).trim()] = part.slice(nl + 1).trim();
    }
  }
  const section = contractCache[name];
  if (!section) throw new Error(`ownership-contract.md has no "## ${name}" section`);
  return section;
}

/**
 * The "Rules that have caught real defects" block for an agent of the lean or
 * full chain, which took the place of injected learnings (retired 2026-12-02).
 * Builders get the Builder rules, QA and reviewers the QA rules, other roles
 * none. An owned run carries them in the contract already.
 */
function defectRulesFor(role) {
  const name = String(role || '');
  const section = /dev|engineer|builder/i.test(name) ? 'Builder'
    : /qa|review|security|verif|audit/i.test(name) ? 'QA' : null;
  if (!section) return '';
  const text = contractSection(section);
  const i = text.indexOf('### Rules that have caught real defects');
  return i < 0 ? '' : `\n\n${text.slice(i).replace('### ', '## ')}`;
}

/**
 * The test plan QA reported in qa_tests: its `### Test plan` section, or the
 * whole report when QA did not use the heading. Null when there is none.
 */
function testPlanFrom(wf) {
  const agents = (wf && wf.steps && wf.steps.qa_tests && wf.steps.qa_tests.agents) || [];
  const feedback = agents.map((a) => a && a.feedback).filter(Boolean).join('\n\n').trim();
  if (!feedback) return null;
  // The plan's own subsections are `####`, so it ends at the next `###` or `##`.
  const lines = feedback.split('\n');
  const start = lines.findIndex((l) => /^###\s+Test plan\s*$/i.test(l));
  if (start < 0) return feedback;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^#{2,3}\s/.test(l));
  return (end < 0 ? rest : rest.slice(0, end)).join('\n').trim() || null;
}

/** The qa_tests instruction for an owned run. */
function ownedQaTestsInstruction({ prdPath, skill, archNote = '', testInventory = '', iosGuidance = '', paidEndpointNote = '' }) {
  return `You are QA, and you own this project's test suite. This step runs BEFORE the feature is built: you write the acceptance tests the builder must make pass.

PRD path: ${prdPath}
Use the /${skill} skill.
${archNote}${testInventory}

## YOUR RESPONSIBILITY

${contractSection('QA')}

## WHAT TO DO IN THIS STEP

1. **Read the PRD in full, and its companion specs** (ADRs, API contracts, UX and copy specs). List every acceptance criterion.
2. **Read the suite map** (\`docs/qa/suite-map.md\`). Create it from the existing tests if it is missing. Find the areas this feature touches and read their tests.
3. **Write the acceptance tests.** For each criterion, the cases the spec makes real: the variants it covers, both directions of every toggle, and the rejections (an invalid input must be asserted as rejected, not only the happy path). Put them in the existing tests of the area. A criterion an existing test already proves needs no new test: name the test.
4. **Update the existing tests the feature changes.** Where the PRD changes behaviour an existing test asserts, change that test to the new behaviour now. It fails until the builder delivers, like the new tests.
5. **Keep the area healthy.** Merge tests in the touched area that overlap the new ones. Remove a test only when another covers the same criterion, and name it. Update the suite map.
6. **Check the tests fail for the right reason.** Run the new and changed tests that run without the feature (unit and integration level), once: they must fail on an assertion, not on a syntax, import or setup error. Do not run end-to-end or UI suites: the feature does not exist yet.
7. **Commit** the tests and the suite map.

## WHAT NOT TO TEST

- **No real calls to paid AI or LLM services, and no mocked ones either** (a mock proves nothing about the model). Mark those criteria MANUAL.${paidEndpointNote}
- **Nothing only the owner can judge** (look and feel, visual polish). List it under \`### Owner checks\`; it never blocks.
- **No trivial tests** ("renders without error", "the module exports something").${iosGuidance}

## FEEDBACK FORMAT

**Approved:** yes
**Test files:** the files you created or changed

### Test plan

#### Acceptance tests
| AC | Case | Level | Test (file: name), EXISTING (file: name), or MANUAL with the reason |
|----|------|-------|-------------------------------------------------------------------|

#### Regression scope
The exact commands or test files validation must run for this change: the acceptance tests above plus the existing tests of the areas the feature touches. Not the whole suite.

#### Changed tests
Each existing test you changed, merged or removed: the file and test, what changed, and why. For a removed test, the test that still covers its criterion.

### Owner checks
- (only what the owner alone can verify; omit the section if there is none)

### Summary
[What the suite covers for this feature, and anything you could not cover, with the reason.]

Report **Approved: yes** once every criterion has a test, an existing test, or a justified MANUAL.`;
}

/** The single task an owned run builds. */
function ownedTaskDescription(prdPath) {
  return `Read the PRD in full at ${prdPath}. Integrate every acceptance criterion and surface it specifies into the code base. `
    + 'QA has already committed the acceptance tests and updated the existing tests the feature changes; they fail until you deliver (see the test plan below). '
    + 'Commit per logical chunk, refactoring first; the dashboard shows each commit as a milestone. When the acceptance tests and the regression scope pass, POST feedback summarising what you built, what you refactored, and any follow-ups.';
}

/**
 * The builder section of an owned run. `testClause` and `testGuidance` are
 * builderTestRequirement(...)'s, as for the other chains.
 */
function ownedBuilderSection({ prdPath, testClause, testGuidance, testPlan }) {
  return `

## OWNED RUN — YOU OWN THE CODE YOU CHANGE

QA wrote the acceptance tests before you started, and owns the suite. You build the feature into the code base and own the result. One independent review follows, by QA.

${contractSection('Builder')}

## QA'S TEST PLAN — YOUR CONTRACT
${testPlan ? `\n${testPlan}\n` : `\nQA reported no test plan. Find QA's committed tests with \`git log --oneline -5\` and the commits before the build started, and treat them as the contract.\n`}
The acceptance tests and the changed tests above fail until you deliver. Any other test that fails is something you broke.

## HOW TO WORK

1. **Plan.** Read the PRD, its companion specs and ADRs, and the code the feature touches. Write a short plan: the integration and refactoring the feature needs, then the feature itself.
2. **Refactor first** where the plan needs it: its own commits, behaviour unchanged, the affected tests green after each.
3. **Build the feature** into the refactored code, with your own unit and integration tests.
4. **Review your own diff** (\`git diff\` against the default branch) before you report: duplication you added, dead code you left, a seam you bent instead of fixing.
5. **Done means:** every AC implemented, the acceptance tests and the regression scope passing, ${testClause}, everything committed on the current branch, and the feedback POST sent. In the feedback, add \`### Refactoring\` (one line per refactor commit and why), \`### Follow-ups\` (or "none"), and \`### Disputed acceptance tests\` (or "none").${testGuidance ? `

### Which tests to run
${testGuidance}` : ''}`;
}

/** The fix-round section of an owned run. */
function ownedFixSection({ prdPath, findings, notes }) {
  return `

## OWNED FIX ROUND — YOU OWN THE FIX

The review below found problems. You get the findings and the PRD (${prdPath}); you decide how to fix them, as the owner of the code.

### Findings from the review
${findings}
${notes ? `\n### Owner notes\n${notes}\n` : ''}
### How to work
- **Read the PRD for each finding**, not just the finding: a fix that satisfies the reviewer and breaks the spec is not a fix.
- **Fix the cause where it lives**, even when that is a shared helper or a caller, within reach of the feature. A finding that asks for a redesign beyond that goes under \`### Follow-ups\`.
- **A test for each defect** that fails without the fix and passes with it, where the defect can be tested. If one cannot be, say why.
- **A finding about a test, not the product, is QA's.** That is any of QA's acceptance tests, and any existing test the PRD has made stale (it asserts behaviour the PRD replaces). Leave the test as it is and answer the finding with the cause you found: QA fixes tests in the next validation round. Owner notes above may make an exception for this round.
- **Commit per finding**, naming it in the message.
- **Do not run the UI suites or any full end-to-end suite.** The review re-runs the planned suite straight after this round.

### Done means
Every finding fixed, or answered with a reason it is not a defect; the tests for each fix, and the tests covering the code you changed, pass; everything committed on the current branch; and the feedback POST sent, listing each finding with its fix commit or the reason.`;
}

/**
 * The qa_validation header of an owned run, with the planned suite. The QA
 * sections that follow it (suite commands, gates, visual smoke, cleanup) apply,
 * limited to the planned suite.
 */
function ownedReviewHeader({ testPlan } = {}) {
  return `## YOU ARE QA, THE OWNER OF THIS PROJECT'S TEST SUITE — VALIDATION AND REVIEW IN ONE STEP — NOT A FIX AGENT

**This is an owned run: you wrote the acceptance tests before the build, and you are its only independent review.** You run the planned suite and report what happened, then review the change against the PRD and for ownership of the code. You do NOT write production code or fix bugs. The one thing you may change and commit is test code, as the next section says.

## THE SUITE'S TESTS — A DEFECT IN ONE IS YOURS TO FIX, HERE

You own the whole test suite, not only the tests you wrote in qa_tests. The builder may not edit your acceptance tests, and a test-side failure is not its to fix either, so sending one to a fix round only loops. Fix it in this step when it is one of these:

- **One of your acceptance tests is at fault**, not the product: the product does what the PRD says, and the test sets up, waits, selects or localises wrongly. Or the builder disputed it under \`### Disputed acceptance tests\` and is right.
- **An existing test is stale**: it was written for an earlier PRD and asserts behaviour this PRD replaces. Whoever wrote it, it is yours now. Update it to what this PRD says, quoting the PRD section in the commit message. Only where the PRD is explicit: if it is unclear whether the old behaviour was meant to go, that is a finding.
- **A test file fails a lint or format gate** (ktlint, eslint, swiftformat and the like) that stops a suite from running. Format the test files named in the gate's output, not the whole tree.

For each:
1. Change test code only: test and spec files, their fixtures and helpers, and \`docs/qa/suite-map.md\`. Never production code, and never loosen what a test asserts about the current PRD.
2. Commit it on its own, with a message starting \`test(qa):\` that names the test.
3. Rerun that test (or the gate) and include the result in your counts.
4. Report it under \`### Acceptance tests fixed\`: the test, the cause, the commit and the rerun result. It is not a finding.

If the fix needs production code, or would change what a test asserts about the current PRD, it is a finding as usual. Build Studio holds the run for the owner if this step changes any file that is not a test.

**FORBIDDEN FEEDBACK FORMAT** — your feedback will be REJECTED if you use any of these patterns (fix-report formats, used by developers in another step):
- \`**All issues addressed:** yes|no\` / \`**Committed:** <hash>\` / \`### Changes\` listing files you modified
- Any phrasing that implies you changed production code

**REQUIRED FEEDBACK FORMAT** — your feedback MUST contain:
- \`**Approved:** yes | no\`
- \`**Blocking:** N  |  **Medium:** N  |  **Low:** N\`
- test counts the approval gate can parse: \`**Tests passed:** N/M\`, or the runner's \`N passed\` / \`N failed\` lines, or \`Executed N tests, with M failures\`
- \`### Summary\`, \`### Findings\`, \`### AC Coverage\`, \`### Action Items\` sections

**IF YOU CANNOT RUN TESTS** (toolchain missing, environment broken, simulator unreachable): report the exact command and error on a \`**Gate could not run:**\` line (see below), not as a finding. Do the code review regardless, and say the tests did not run.

## THE PLANNED SUITE — RUN THIS, NOT THE WHOLE SUITE

Run the acceptance tests and the regression scope from your test plan, below. Where the sections further down describe the project's suites, apply them to this scope. The project's CI and nightly runs cover the rest of the suite.
${testPlan ? `\n${testPlan}\n` : '\nThe test plan from the qa_tests step is missing: run the tests QA committed in that step and the tests of the areas the diff touches, and say so in your feedback.\n'}
---

**Part 1 is the test run, as described below. Part 2, the review, is at the end of this prompt.**`;
}

/**
 * The review half of the owned validation. Round 1 reviews the whole change;
 * later rounds only the fix round's diff (`fixBase..HEAD`), while the planned
 * suite still runs in full.
 */
function ownedReviewSection({ prdPath, defaultBranch, round, fixBase, designFiles, acceptanceBase }) {
  const base = defaultBranch || 'main';
  const design = designFiles && designFiles.length
    ? `\n- **Design conformance.** An approved Pencil design exists (${designFiles.join(', ')}). Check colours, spacing, typography, layout and component structure against it; an unjustified deviation is BLOCKING.`
    : '';
  const contractCheck = acceptanceBase
    ? `\`git diff ${acceptanceBase}..HEAD --stat\` shows what the build changed after your tests landed; any change to a test you wrote or changed in qa_tests is BLOCKING unless the builder listed it under \`### Disputed acceptance tests\` and is right.`
    : 'Check that the build did not change, skip or weaken the tests you wrote or changed in qa_tests; any such change is BLOCKING unless the builder listed it under `### Disputed acceptance tests` and is right.';
  const severity = 'Severity: BLOCKING for a defect, an unmet AC, or a changed acceptance test (an AC only the owner can verify, such as a visual check, goes under `### Owner checks` instead and never blocks; only an open product decision goes on an `**Awaiting owner:**` line; see Part 1), MEDIUM for a real problem that should be fixed before merge, LOW for the rest. Be conservative with BLOCKING and do not invent concerns.';
  if (round > 1 && fixBase) {
    return `

## PART 2 — RE-REVIEW OF THE FIX (round ${round})

Review ONLY what the fix round changed: \`git diff ${fixBase}..HEAD\`. For each finding from the previous round, confirm it is resolved and say how. New findings can only come from the fix diff itself.

The test run in Part 1 still covers the planned suite in full, not only the fix diff: a fix can break something outside its own diff.

${severity} Approve when the findings are resolved and the planned suite is green.`;
  }
  return `

## PART 2 — REVIEW

Review the change in this branch: \`git diff ${base}...HEAD\`, against the PRD at ${prdPath}. Respect the PRD's "Out of scope" section. This one review stands in for the separate review steps of the full chain, so cover each of these once:

- **Acceptance criteria.** Every AC has an implementation and a test. List each AC under \`### AC Coverage\` with where it is implemented and tested. An AC with no implementation is BLOCKING.
- **The contract held.** ${contractCheck}
- **Correctness across variants.** Every entity or type variant the spec covers, both directions of every toggle, not only the path the implementation took.
- **Silent failure.** A call that returns success while quietly dropping an invalid input; removed or weakened prior behaviour; contract drift between files.
- **Ownership of the code.** The feature is integrated, not bolted on: no logic duplicated where an existing helper or a refactor would serve, no dead code left behind, the ADRs followed. Refactoring sits in its own commits and changes no behaviour. A refactor outside the feature's reach is MEDIUM: it belongs under \`### Follow-ups\`.
- **Ownership of the suite.** The builder's own tests do not repeat what your acceptance tests prove, and no new test file was started for an area that has one. Either is MEDIUM, naming the test or file to fold it into.
- **Security.** Secrets or tokens in code, logs or tests; injection; missing authorisation on a new surface; tests that would call a real paid API.
- **Hygiene.** Test scaffolding in production code (environment failure hooks, ungated test seams); dead error paths.${design}

List the builder's \`### Follow-ups\` under your own \`### Follow-ups\` so the owner sees them.

${severity} If the change is correct, integrated and tested, approve.`;
}

/**
 * A file the owned QA may change in validation: tests, their fixtures and
 * helpers, and the suite map. The same test-path rule as the hygiene gate in
 * workflow.js, plus the suite map.
 */
function isTestPath(f) {
  return /\.(test|spec)\.(ts|js|tsx|jsx|mjs|cjs|mts|cts|swift|kt)$/.test(f)
    || /Tests\.(swift|kt)$/.test(f)
    // JVM and Swift naming: FooTest.kt, FooSpec.scala (deskrhythm DR-188: an
    // Android QA fix to its own instrumented tests was held as production code).
    || /[A-Za-z0-9](Test|Tests|Spec)\.(kt|kts|java|scala|swift)$/.test(f)
    // Gradle source sets: src/test/, src/androidTest/, src/testFixtures/, src/integrationTest/
    || /(^|\/)src\/[A-Za-z]*(test|Test)[A-Za-z]*\//.test(f)
    || /(^|\/)(__tests__|__mocks__|__fixtures__|tests?|e2e|fixtures|mocks|test-fixtures|test-utils|test-helpers|test-data|testdata)\//.test(f)
    || /(^|\/)[^/]*Tests\//.test(f)
    || f === 'docs/qa/suite-map.md';
}

/**
 * Files other than tests that changed since a QA validation round started
 * (`fromHead`, the commit it was launched on). QA may commit fixes to its own
 * acceptance tests in that step, nothing else (phoclub PHO-146, 2026-12-04: a
 * defect in QA's own test went to the builder, who may not edit it, four fix
 * rounds in a row). Null when it cannot tell.
 *
 * A file every commit of which in the range is a recorded Build Studio PRD
 * draft (`draftCommits`, SHAs from lib/drafting.js loadDraftCommits) is not
 * QA's change and is left out (phoclub PHO-169, 2026-12-18: a draft of another
 * item committed to the run's branch during QA, and the round was held as if
 * QA had edited a PRD and the backlog). `protectedFiles` (repo-relative, or a
 * path suffix: the run's own PRD and backlog item) are never excused.
 */
function qaNonTestChanges(cwd, fromHead, { draftCommits = [], protectedFiles = [] } = {}) {
  if (!fromHead) return null;
  const git = (args) => require('child_process').execFileSync('git', args, {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 16 * 1024 * 1024,
  });
  let changed;
  try {
    const out = git(['diff', '--no-renames', '--name-only', fromHead, 'HEAD']).trim();
    changed = out ? out.split('\n').filter((f) => f && !isTestPath(f)) : [];
  } catch (_) {
    return null;
  }
  const drafts = new Set(draftCommits);
  if (!changed.length || !drafts.size) return changed;

  const isProtected = (f) => protectedFiles.some((pf) => pf && (f === pf || f.endsWith(`/${pf}`)));
  // Only the kinds of file drafting writes (draftCommitPaths): a PRD, a backlog
  // item, the backlog index, project-state.md, vision.md. Whatever else a
  // recorded draft commit touched is still counted.
  const draftable = (f) => /(^|\/)(prds|backlog)\/[^/]+\.md$/.test(f)
    || /(^|\/)(backlog-index|project-state|vision)\.md$/.test(f);
  // A file is excused only if every commit in the range that touched it is a
  // recorded draft commit. If the log cannot be read, or the range holds a
  // merge (whose changes no single commit owns), nothing is excused.
  const byFile = new Map();
  try {
    if (git(['rev-list', '--merges', `${fromHead}..HEAD`]).trim()) return changed;
    const log = git(['log', '--no-renames', '--name-only', '--format=%x1e%H', `${fromHead}..HEAD`]);
    for (const rec of log.split('\x1e').slice(1)) {
      const [sha, ...rest] = rec.split('\n');
      const draft = drafts.has(sha.trim());
      for (const f of rest.map((l) => l.trim()).filter(Boolean)) {
        const prev = byFile.get(f);
        byFile.set(f, prev === undefined ? draft : prev && draft);
      }
    }
  } catch (_) {
    return changed;
  }
  return changed.filter((f) => isProtected(f) || !draftable(f) || byFile.get(f) !== true);
}

module.exports = {
  OWNED_PRESET,
  isTestPath,
  qaNonTestChanges,
  OWNED_EXECUTION_STEPS,
  isOwned,
  contractSection,
  defectRulesFor,
  testPlanFrom,
  ownedQaTestsInstruction,
  ownedTaskDescription,
  ownedBuilderSection,
  ownedFixSection,
  ownedReviewHeader,
  ownedReviewSection,
};
