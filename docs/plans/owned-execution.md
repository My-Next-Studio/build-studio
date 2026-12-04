# Plan: the owned execution chain — QA owns the tests, the builder owns the code

> **Status: implemented 2026-12-02, on trial next to the lean and full chains.**
>
> Owner request: change what the agents are responsible for, not only what
> they do. QA owns the product's test suite, the builder owns the code it
> changes. Neither should treat a run as "add this feature's tests" or
> "implement this feature" alone.

## The problem

Every step of an execution run is scoped to one PRD. The builder was told
"do NOT refactor code outside this task scope", and the tests a run wrote
were the feature's own. Two things followed:

- **The suite only grows.** Each PRD adds its own tests, usually in a file of
  their own, and nobody updates, merges or removes the tests around them. The
  test-suite drift plan (`test-suite-drift.md`) measures the result and runs a
  maintenance pass when CI time grows. That treats the symptom.
- **Features are bolted on.** A builder that may not refactor works around
  awkward code instead of fixing it, and leaves duplication behind.

That plan rejected making every run consider the whole suite, because a run
would have to read the whole suite each time. A suite map, kept by QA, makes it
affordable: QA reads the index and the areas the feature touches.

## The chain

A third execution preset, `owned`, next to `lean` (the default) and `full`.
It is a lean-family run: one builder task, fix rounds without a fix planner,
and qa_validation as the one review. Steps:

1. **qa_tests — acceptance tests first, by QA.** From the PRD and its
   companion specs, QA writes the acceptance tests into the existing tests of
   the areas the feature touches, updates the existing tests whose behaviour
   the PRD changes, merges overlapping tests, and keeps a suite map at
   `docs/qa/suite-map.md`. It reports a **test plan**: the acceptance tests,
   the regression scope validation must run, and the tests it changed. It
   runs on the Review group's agent, the one that validates, so the tests do
   not come from the builder's model.
2. **planning** — the single task, synthesised as in lean.
3. **task_execution — one builder, no subagents.** It owns the code it
   changes: it integrates the feature, refactors within reach of it (the
   modules it changes and their direct seams) in commits of their own before
   the feature, and files anything bigger as a follow-up. QA's tests are its
   contract: it may not edit them, only dispute them. It writes its own unit
   and integration tests.
4. **merge_for_review**, then **qa_validation — QA runs the planned suite and
   reviews.** The planned suite is the test plan's acceptance tests and
   regression scope, not the whole suite; CI and the nightly run cover the
   rest. The review covers what lean's does, plus that the contract held (no
   acceptance test changed after it landed) and ownership: integration,
   duplication, refactoring in its own commits, the builder's tests not
   repeating QA's.
5. **merge_to_main**, **owner_checks**, as in lean.

### Why QA writes the acceptance tests

Lean kept tests-first as a subagent the builder starts, given the PRD and not
the code. That subagent shares the builder's model and works for the builder,
so the builder orchestrates the tests that judge it, and it knows nothing
about the suite, so it adds tests per story. QA in a step of its own is
independent of the builder's model and owns the suite the tests go into.

UI acceptance tests written before the UI exists select by the roles, labels
and copy the specs define. Criteria only the owner can judge go to owner
checks.

### Codex as builder

Lean is Claude-only because its builder orchestrates subagents with Claude
Code's Agent tool. The owned builder has nothing to orchestrate, so it runs on
whatever the Build group resolves to, Codex included. Keep QA on the other
model: a Codex builder reviewed by Codex QA checks its own thinking.

## The ownership contract

`packages/project-server/lib/ownership-contract.md`, one section for the
builder and one for QA. Build Studio puts them into the prompts of an owned
run, so they reach every agent CLI the same way. Options considered:

- **Every project's role files.** Rejected as the source: five builder roles
  and QA, in every project, drifting apart.
- **The cross-project conventions file.** Rejected: neither Codex nor Claude
  reads it unless a role file points there, and most do not.

The role files carry one line on ownership for interactive use; how far a
refactor may reach is left to the run's prompt, so the line never contradicts
a lean or full run's scope rule.

## Learnings retired

The learnings feature (relevance-ranked injection plus a capture step) was
evaluated as part of this work. Two months of data: about 141,000 injections,
5.5% self-reported as applied, 760 of 1,092 entries never applied. "Applied"
is the agent's own claim, and nothing showed runs getting better. The planned
on/off comparison (`learnings-effectiveness-trial.md`) was never run, and a new
chain changing the prompts would confound it again.

- **Injection and capture are off by default.** A project can opt back in
  with `learnings.enabled: true`. The library stays in each project's docs.
- **The most-applied entries became permanent text.** The ten or so general
  rules applied hundreds of times each (gates that pass while enforcing
  nothing, three states of an async view, fixtures that mirror production,
  mirrored flows inheriting safety fixes, one canonical source for a derived
  value) are in the contract's "Rules that have caught real defects". Owned
  runs carry them in the contract; builders and reviewers of lean, full,
  bugfix and reconcile runs get the same block where the learnings used to go.

## How the trial is read

Owned runs and lean runs in the same project, compared on the scorecard:

- blocking findings at first validation, fix rounds, runs that hit the cap;
- cost and wall time, the QA step included;
- test files added against test files extended, and acceptance tests the
  builder disputed;
- CI runtime on the default branch (the drift monitor), over weeks.

Owned replaces lean as the default only if it holds quality at a cost the
project accepts and the suite stops growing per story.

### First read (2026-12-04)

Six owned runs across two projects, against the fifteen lean runs of the
larger project over the preceding ten days. Too few for a verdict, enough to
choose the next step:

- **The suite grew far less per story.** Median new test files per run 2
  against 15 (files extended about the same, 12 against 12); test lines added
  about a third; test lines per line of product code about 0.9 against 1.4.
  QA kept the suite map in every run, and builders made one to three refactor
  commits per run, where lean runs made almost none.
- **Quality held, no better.** Blocking findings at the first validation 2.8
  against 2.9 on average, validation rounds 2.8 against 2.9. The blockers that
  remained were outside the acceptance tests: integration with another
  system, a dialog losing the app's design scope. Validation still catches
  those.
- **Cheaper per run, not per unit of work.** Priced cost per run about $18
  against $50, mostly because the owned builder runs no subagents, but the
  owned stories were smaller; per line of product code the two are close.
- **No acceptance test was disputed.** One builder still used a subagent.
- **Not yet readable:** CI runtime on the default branch, which needs weeks.

Decision (owner request, 2026-12-04): owned becomes the default in the project
with the most runs, set with the new `execution.default_chain` key, and is
read again after about ten more runs, with CI runtime. Lean stays the
installation default.

## Open

- Whether QA should run in validation with permission to fold the builder's
  duplicate tests itself, instead of raising them as findings.
- A code-maintenance counterpart to the suite map, once the trial shows what
  builders file as follow-ups.
