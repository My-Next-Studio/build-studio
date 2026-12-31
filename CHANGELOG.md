# Changelog

All notable changes to Build Studio.

Build Studio ships from `main` — there are no tagged releases — so entries are
grouped by date, newest first. Format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

**Read `Upgrade steps` first.** It lists what you must *do* after pulling, split
by where the work happens:

- **In Build Studio** — done once, in this repo (rebuild, inject, restart).
- **In each managed project** — done per project, in repos that are *not* this
  one. Build Studio writes into the projects it manages, so an update here can
  require a change there. This is the step most easily missed.
- **Nothing to do** — stated explicitly when that is the answer, so silence is
  never ambiguous.

Then read `Changed` — behaviour that shifts on an unmodified config, i.e. things
that move underneath you without your having edited anything.

---

## 2026-12-31 — Security updates for the terminal connection, YAML reading and packaging

### Fixed

- **A malformed or oversized message could crash or freeze a project-server**
  through the WebSocket library behind the terminals (`ws`, now 8.23.4). The
  servers listen on this machine only by default and refuse connections from
  other web pages, so the exposure was small unless you set
  `BUILD_STUDIO_LISTEN_HOST`.
- **A crafted YAML file could make a project-server hang** while reading config,
  presets or backlog items (`js-yaml`, now 4.3.3).
- **Unpacking a malicious archive while packaging the app could write outside
  the target folder** (`tar`, now 8.2.3). This is build tooling only and is not
  part of the installed app.

### Changed

- **Packaging the desktop app now needs a newer Node.** `tar` 8 and `node-gyp` 13
  ask for Node 22.22.2+, 24.15+ or 26+. Other versions print `EBADENGINE`
  warnings during `npm install`; they are warnings, not errors.

### Upgrade steps

**In Build Studio** — run `npm install`, rebuild the hub (`npx next build` in
`packages/hub`), run the full inject (`node inject-resources.js` in
`packages/desktop`) and restart. `--sync-only` is **not** enough this time: it
does not replace libraries that are already in the app.

**In each managed project** — nothing to do.

### Known issues

- Two medium `minimatch` alerts remain (GHSA-g3hv-75wg-m249 and
  GHSA-c859-jr93-m5j4), as does one for `semver` (GHSA-rfgr-cjwv-66j6). They come
  from `electron-builder` 26, are used only when packaging, and are fixed in
  version 27, which is still an alpha.

### Notes for forks

- Keep the `tar` and `node-gyp` entries in the root `overrides` together.
  `node-gyp` 12 fails with "extract needs input or file" on `tar` 8. Drop
  them only when `electron-builder` and `@electron/rebuild` ask for those versions
  themselves.

## 2026-12-28 — Publishing no longer fails when the local branch is behind

### Fixed

- **A scheduled or manual publish ended in `push-failed` when origin had commits
  the local clone lacked.** The post was committed locally and marked published,
  but never reached the site. Publishing now updates the default branch from
  origin first, and once more if something lands while the publish command runs.

### Changed

- **With `content_publishing` enabled, a publish now fetches and updates the
  local default branch.** It fast-forwards, or rebases unpushed local commits on
  top of origin. Uncommitted files are kept. If there is a conflict, or origin
  changed a file you have uncommitted edits in, nothing is published, the working
  tree is left as it was and the reason is shown on the post.
- A post that turns out to be published, removed or rescheduled on origin is not
  published from the older local copy.

### Upgrade steps

**In Build Studio** — sync project-server into the app
(`cd packages/desktop && node inject-resources.js --sync-only`) and restart.

**In each managed project** — nothing to do.

## 2026-12-24 — Backlog contract: an item needs a release or a position

### Fixed

- **`docs/backlog-api-contract.md` said `release` was optional** on
  `POST /api/backlog/items`. The server answers 400 when `release`,
  `after` and `before` are all missing, and the contract now says so. No behaviour
  changed.

### Upgrade steps

Nothing to do.

## 2026-12-23 — Other applications can hand in support reports from a product's users

### Added

- **Support API contract v1** (`docs/support-api-contract.md`). An application on
  the same machine can hand in a problem report with its own id for it, start
  triage, read the report's state and delete it. Sending the same report twice
  gives one report. `GET /api/health` announces it as `contracts.support: 1`.
- **Support tab: reports from a product's users are marked as such** and always
  wait for your decision, clear bugs included. You see the whole report and the
  text that would be filed, and can accept, ask for another triage, or close it
  without filing anything. Images the sending application marked as private are
  shown to you but not given to the triage agent.
- **Triage of those reports runs with read and search tools only**, inside the
  project folder: no shell, network, MCP servers or file writes. It needs a Claude
  CLI with `--restricted`. With an older one triage does not run, and the tab
  says so. The agent sees attachments under neutral names, so a file called
  `CLAUDE.md` is not read as instructions, and characters you could not see are
  removed from what it proposes.
- **`DELETE /api/support/reports/:id`** removes a report's text, attachments and
  proposal. A filed backlog item stays.

Reports you write yourself in the Support tab work as before.

### Upgrade steps

**In Build Studio** — rebuild the hub and inject, then restart the app:
`cd packages/hub && npx next build`, then
`cd packages/desktop && node inject-resources.js`.

**In each managed project** — nothing to do.

### Notes for forks

- The text of a report with a `source` was written by a stranger. Never pass it to
  an agent launched any other way than `lib/support-sourced-triage.js`.

## 2026-12-19 — A PRD draft committed during QA no longer holds an owned run

### Fixed

- **Owned execution runs: a PRD draft held QA validation.** In an `owned` run QA
  may change only tests during validation, and a round that touched anything
  else is held for the owner ("QA round N changed files that are not tests").
  Build Studio's own drafting commits PRDs to whatever branch is checked out,
  which is the run's branch while one executes. A draft made while QA was
  validating therefore looked like QA editing the PRD and the backlog, and the
  round was held even though QA had changed only tests. Drafting now records
  the SHA of every commit it makes in `~/.build-studio/draft-commits.json`,
  outside the project, and the guard leaves out exactly those commits, and in
  them only PRD and backlog files. A commit message or file path is not
  trusted, since an agent can write either. The run's own PRD and backlog item
  are never excused. A file QA also edited after the draft is still flagged,
  and a round whose commits include a merge excuses nothing. Drafts committed
  before this update are not recorded and still hold the round.

### Upgrade steps

**In Build Studio** — `node packages/desktop/inject-resources.js --sync-only`
from the repo root, then restart the app.

**In each managed project** — nothing to do.

## 2026-12-18 — Build Studio's own advisories no longer claim a fix that does nothing

### Fixed

- **Monitor: Build Studio's own advisories said "run one command" when the
  command fixed nothing.** With `self_monitor` configured, every advisory on
  Build Studio's repository showed the green "run one command" badge with
  `npm audit fix`. Running it changes nothing: the fixes are all blocked until
  `electron-builder` releases a version that allows them. The monitor for Build
  Studio's own repo runs inside the hub, which runs with
  `NODE_ENV=production`, and under that setting npm plans a different
  dependency tree (it wanted to change ten `semver` copies). The checks behind
  the badge now run npm without the hub's environment variables, wherever they
  are hosted. The rows show "blocked upstream" again and name the package to
  wait for. Managed projects were not affected, because their project-servers
  already strip these variables.

### Upgrade steps

**In Build Studio**: sync the project-server code
(`cd packages/desktop && node inject-resources.js --sync-only`) and restart the
app. The hub loads the monitor code at startup, so restarting only the
project-servers is not enough.

**In each managed project**: nothing to do.

---

## 2026-12-11 — Advisories blocked upstream fold into one line per package; Monitor can watch Build Studio's own repo

### Added

- **Monitor can watch Build Studio's own repository.** Managed projects get
  their Dependabot advisories and failing scheduled jobs into the Monitor tab
  through their project-server, but Build Studio has none, so its own
  advisories showed only on GitHub. With `self_monitor` set in
  `~/.build-studio/config.json` (see Upgrade steps), the hub runs the same
  monitor against your Build Studio checkout. Its rows appear under the project
  name `build-studio`, with the same labels and fix commands. This is off
  unless configured.

### Changed

- **Monitor: advisories that are "blocked upstream" no longer sit in the
  severity groups.** They are folded into one line per project and package in a
  new *Waiting on upstream* section at the bottom of the tab, which names the
  package that has to release first (for example `tar · 25 advisories · worst
  critical — waiting on @railway/cli to allow a patched tar`). **Show** expands
  the individual advisories. Before this, one dependency stuck on an old major
  could put dozens of rows under Critical and High that nobody could act on.
  The "open" count in the tab header no longer includes these rows. It shows
  them separately as "N waiting upstream", and the empty-state text no longer
  says "no open advisories" while some are waiting. The day the parent ships a
  release that allows the fix, the rows are classified again and leave the
  section by themselves.

### Upgrade steps

**In Build Studio**: rebuild the hub and run the full inject
(`cd packages/hub && npx next build`, then
`cd packages/desktop && node inject-resources.js`), then restart the app and
its project-servers. The package name in the folded line comes from the
project-server, so a project-server that has not restarted shows the line
without it.

To have Monitor watch Build Studio's own repository (optional), add this to
`~/.build-studio/config.json`, with your fork's `owner/name` and the absolute
path of your checkout:

```json
"self_monitor": { "repo": "owner/build-studio", "path": "/absolute/path/to/build-studio" }
```

The `gh` login must be able to read that repo's Dependabot alerts, which needs
admin or security access. On a clone of a repo you don't administer, leave it
off. The setting is read on every poll, so changing it needs no restart.

**In each managed project**: nothing to do.

### Notes for forks

- `self_monitor` deliberately has no default. It is not derived from the
  running app (the installed bundle is not a checkout), and turning it on for
  every clone would give anyone without admin rights on the upstream repo a
  permanent error row.
- Upstream rows only name dependents whose installed copy is actually inside
  the advisory's vulnerable range. Advisory rows now carry `vulnerableRange`
  (GitHub's `vulnerable_version_range`) for that purpose.
- `/api/monitor/alerts` rows with `fix: 'upstream'` on npm may now carry
  `heldBy: string[]`, the packages whose declared range excludes the patched
  version (or every package that brings the vulnerable one in, when none
  visibly does). The field is additive and absent when the lockfile says
  nothing.

---

## 2026-12-07 — A flagged merge can be approved by an automatic review; a held run stays held; a Codex agent that does nothing is started again

### Added

- **An automatic review of a merge the project's gate refuses.** A gate that
  refuses a merge as weakening it (deleted or skipped tests, a lowered plan, an
  edit to its own files) used to stop the run for your approval every time,
  including overnight, and nearly always for a routine change. With
  `merge_gate.auto_review` on, an independent reviewer that can only read files
  (`claude -p` with Read, Grep and Glob, permission mode `default`, no commands)
  weighs the flagged items, the run's diff and commits, the story and the run's
  latest review reports, all fenced as data rather than instructions. It
  either approves, in which case Build Studio writes the acknowledgement the
  gate asked for and retries the merge, or holds. A held merge waits for you as
  before, with the reviewer's reason at the top of the merge panel. An error, a
  timeout or an unclear answer is a hold, and so is a flagged list shorter than
  the count the gate states, or a flagged file name with characters a real
  path does not need (quotes, braces, backticks, angle brackets). Files listed under `never` (the gate's own,
  matched on normalized paths and on both sides of a rename) are never reviewed
  and always wait for you. Every verdict is kept on the
  run (`gateAutoReviews`; approvals also in `gateAcks`, marked `auto`). A
  digest is reviewed once: retrying a held merge does not ask again until the
  change does. Off unless a project turns it on.

### Changed

- **A Codex agent that ends its turn without doing anything is started again,
  once, by itself.** `gpt-6.2-sol` sometimes answers an execution prompt in a
  second, with no reasoning and no command ("I did not implement …"), and
  exits. That used to leave the run on *An agent ended without reporting*
  until you relaunched the task, which then ran normally. Now, once the agent
  has exited without a report and its Codex session shows a finished turn with
  no tool call at all, Build Studio runs the agent's own start script again in
  the same terminal (log line `[codex-empty-turn]`). Such an agent changed
  nothing, so this is the same as relaunching the task. If the restarted agent
  does the same, the run stops for you as before, and the notice says it was
  already restarted once. An agent that ran any command and then exited is not
  restarted.

### Fixed

- **Auto-advance no longer runs past a hold while the project's tab is
  open.** When auto-advance holds a step for you (a QA round still blocking
  after a fix round that changed nothing, an owned QA round that touched
  product code), the hub's own copy of auto-advance ignored the hold and sent
  the round back to the devs anyway. A run looped QA → fix with no code
  changing until the review cap, even though each held round said *Held for
  you*. The hub now stops wherever the server holds. Relaunching the step or
  turning auto-advance off and on again still clears the hold.

### Upgrade steps

**In Build Studio** — `cd packages/hub && npx next build`, then
`node packages/desktop/inject-resources.js` (the full inject, not
`--sync-only`), then restart the app.

**In each managed project** — nothing to do, unless you want the automatic
merge review. It is off by default. To turn it on, add this to the project's
`.build-studio/config.yaml`, listing the files that implement its gate under
`never`:

```yaml
merge_gate:
  auto_review:
    enabled: true
    never:              # a file, or a folder and everything under it
      - scripts/ci-check.mjs
      - .githooks/
```

### Known issues

- **The empty first session's tokens are not in the run's usage.** Usage is
  read from the agent's latest Codex session, so after an automatic restart the
  few tokens of the empty one (about 30 000 input, 30 output) are not counted.

### Notes for forks

- **Keep the automatic restart narrow.** It is safe only because an empty turn
  ran no command and so changed nothing. Do not widen it to agents that ran
  commands before exiting: restarting those discards their context and can
  repeat side effects.

- **The auto-review must fail closed.** Anything other than a parsed
  `{"decision": "approve", "reason": …}` is a hold, and the reviewer stays
  read-only. A verdict is applied only while the merge step still waits on the
  same digest; if the owner acted first, it is dropped.

---

## 2026-12-06 — QA loops stop at the hold, owner notes reach QA, the memory brake reaches Codex agents

### Added

- **The memory brake covers Codex agents.** Before a Codex agent starts a
  heavy command (a lint, a test suite, an emulator boot) on a Mac short of
  memory, it now waits for room, as Claude agents already did. Codex reads its
  hooks from your own `~/.codex/hooks.json` rather than from a per-agent file,
  so Build Studio adds one entry there the first time it launches a Codex agent,
  and leaves the rest of that file as it is. The entry acts only inside Build
  Studio's agents. In your own Codex sessions it exits at once. Codex runs a
  hook only after you have trusted it, once (see *Upgrade steps*); until then
  it skips it, and nothing else changes. `heavy_gate: false` in a project's
  config still switches the brake off for that project.

- **Notes for the next QA round.** Notes given when you relaunch
  `qa_validation`, or when you continue past the review cap into another QA
  round, now reach that QA agent: they open its prompt under *Owner notes for
  this round*, and the step keeps them for the record. Before, they were
  dropped, and the only way to tell QA something (permission to reset a local
  database to run its E2E specs, say) was to type into its terminal after it
  started. When sending a QA round back to the devs, `notes` still go to the
  devs; the API's new `qaNotes` field holds a note for the QA round after the
  fix. The hub's notes box needs no change.

### Changed

- **Device boots count as heavy jobs.** The memory brake that delays an
  agent's heavy commands when the Mac is short of memory now also delays
  booting an Android emulator (`emulator -avd`), an iOS simulator
  (`simctl boot`) or a project test runner named `run-*tests.sh`, and counts
  a running emulator as a heavy job. An emulator, a simulator and other
  projects' stacks together ran a 16 GB Mac out of memory and it restarted.
  The brake still only delays, for at most 3 minutes.
- **A message sent to an agent is confirmed.** `POST
  /api/terminal/workflow/:role/message` pasted the text and pressed Enter at
  once; the Enter could land while the CLI was still taking the paste in, and
  the message sat unsent in the agent's input box with nothing saying so. It
  now waits for the paste to show, presses Enter, checks the input box
  emptied, and presses Enter once more if not. The response carries
  `submitted` (`false`: still in the box, `null`: the pane has no input box to
  check) and `ok` is false when it did not go through.

- **A run in the project's main checkout starts no dev server of its own.**
  If the project's own dev server is running, the run still uses it. If it is
  not, the run used to start one on the configured port + 100 in the same
  folder; Next allows one `next dev` per app, so the E2E runner could not
  start its own and QA reported the E2E specs as *could not run*, round after
  round. Now QA's prompt says no server was started, and QA serves the app from
  the project's own configuration (Playwright's `webServer`, a `dev` script).
  Runs in a worktree are unchanged.

### Fixed

- **A QA round that loops on its own tests now stops at the hold.** When a
  fix round changes nothing and QA still blocks, auto-advance holds the run for
  you instead of sending it back to the devs again. In an owned run that hold
  never fired: QA commits fixes to its own tests during validation, and those
  commits counted as the fix round's change, so the run went round to the
  review cap with no code changing in between. The QA round's record is now
  taken when it reports, including its own commits.

### Known issues

- **The memory brake does not cover OpenCode agents.** OpenCode has no hook
  to carry it.
- **An untrusted Codex hook is skipped without a word in the run.** `codex
  exec` gives no warning, so a Codex agent runs unbraked until the hook is
  trusted. Build Studio logs the install, not the trust.
- **Moving Build Studio puts the hook up for review again.** Codex trusts a
  hook by its exact text, which names the script's path. Build Studio leaves a
  working entry alone, but if the app moves and the old script is gone, it
  repoints the entry, and Codex asks for trust once more.

### Upgrade steps

**In Build Studio** — `node packages/desktop/inject-resources.js --sync-only`,
then restart the app. Then trust the Codex hook once: the first Codex agent
launch writes it to `~/.codex/hooks.json` (or run
`node -e "require('<project-server>/lib/heavy-gate').ensureCodexHook()"`
to write it now), then start `codex`, open `/hooks` and trust the
`heavy-gate-hook.js` entry. Skip this if you never run Codex agents.

**In each managed project** — nothing to do.

---

## 2026-12-05 — An exited codex agent is no longer "waiting on the model"

### Changed

- **In an owned run, QA fixes every test-side failure in validation, not only
  its own tests.** That now includes an older test that asserts behaviour the
  new PRD explicitly replaces, and test files failing a lint or format gate
  (ktlint, eslint, swiftformat). Before, QA reported these as "not my test",
  and the builder, who may not edit tests, could only answer them, so the run
  looped or held. Test code only, as before; a change to anything else still
  holds the run for you. The QA base role and the ownership contract say the
  same.

### Fixed

- **A codex or opencode agent that exits without reporting is now reported as
  exited.** Its terminal sat at a shell prompt while the dashboard said *An
  agent is waiting on the model* and suggested waiting longer. It now says *An
  agent ended without reporting*, two minutes after the exit, and points you
  to its log and a relaunch. An agent whose report survives in its transcript
  still gets *finished but never reported* and Recover.
- **An owned run no longer holds an Android or JVM QA fix as production
  code.** QA may fix its own tests in validation, but the check that it
  changed only tests did not know `src/androidTest/`, `src/test/` or
  `FooTest.kt`, so a two-line fix to an instrumented test held the run for you.
  Gradle test source sets and `*Test`/`*Spec` files in Kotlin, Java, Scala and
  Swift now count as tests.

### Known issues

- **Codex `gpt-6.2-sol` at effort `medium` can end its first turn at once**,
  with no reasoning and no command, on a long execution prompt run without a
  sandbox (as Build Studio runs workflow agents). Seen twice in a row on one
  run; every run at `high` this week worked. If you hit it, set the group's
  effort to `high` on the Model page. (It was later seen at `high` too, less
  often; since 2026-12-07 such an agent is started again once by itself.)

### Upgrade steps

**In Build Studio** — `node packages/desktop/inject-resources.js --sync-only`,
then restart the app.

**In each managed project** — nothing to do.

---

## 2026-12-04 — Dependency security updates; a default chain per project; agents' browsers are closed

### Added

- **A project can choose its default execution chain.** Set
  `execution: { default_chain: owned }` (or `lean`, `full`) in
  `.build-studio/config.yaml`. A run started without naming a chain (the
  backlog's start buttons, the API) uses it, and the Workflow tab's *Chain*
  picker starts on it. Unset, nothing changes: lean stays the default.

### Changed

- **Next.js 16.4.3 → 16.5.0 (hub) and `ws` 8.21.1 → 8.23.1 (project-server)**,
  for published advisories (Next's `use cache` and image-optimization issues;
  a `ws` memory-exhaustion DoS through pong replies). The hub uses none of the
  affected cache features and the project-server listens on 127.0.0.1, so
  neither was reachable from outside the machine; this closes them anyway.
  Build-time tools moved too: `cross-spawn` 7.1.2, `tar` 7.5.24,
  `typescript-eslint` 8.74.0.
- **Every agent Build Studio starts carries `BUILD_STUDIO_AGENT` in its
  environment** (workflow agents, drafts, interviews, Execution-tab runs,
  one-shot runs). It names the project, the run and the agent, and is how the
  browser cleanup below tells an agent's browser from yours. The
  `qa-browser-testing` skill now says this cleanup is a safety net, that
  agents still close their own session, and not to use `close-all`, which
  reaches sessions that are not the agent's, the owner's included.
- **The developer and QA base roles now state the owned chain's ownership**
  (`docs/agents/*_dev.md`, `docs/agents/qa.md`, and the same roles in
  `templates/default`). A developer owns the code it changes, not only the
  feature, and never edits QA's acceptance tests; QA owns the product's test
  suite and fixes its own tests in validation. A run's prompt still wins when it
  scopes an agent more narrowly, so lean and full runs behave as before.
  Projects whose role files read the base role pick this up with no action.

### Fixed

- **Browsers an agent opened with `playwright-cli` no longer run on for days
  after it.** Each `playwright-cli` session is a detached daemon with a
  headless Chrome below it; when an agent forgot `playwright-cli close`, or was
  killed first, both stayed, and `playwright-cli list`/`close-all` run from
  another folder could not see them (one project had three, alive for two and
  a half days). Build Studio now closes the sessions an agent opened when the
  agent reports, is relaunched, or its run completes or is stopped; when a
  draft, interview or Execution-tab run ends; and, every two minutes, any
  whose agent is no longer running. It sends `playwright-cli close` first (only
  when the session registry provably points at that agent's daemon), then
  SIGTERM, then SIGKILL, including leftover browser processes. Only processes
  carrying the project's `BUILD_STUDIO_AGENT` marker are touched: your own
  sessions and the Claude in Chrome browser are not. What was closed is written
  to the run's log (`tmp/logs/workflow-<id>.md`) and the project-server log.
- **An owned run no longer loops on a defect in QA's own acceptance test.**
  The builder may not edit QA's tests, so a broken one went to fix round after
  fix round, each answered "QA's test, not mine", until the run was held. QA
  now fixes its own tests in validation: test code only, in a commit of its
  own, reported under `### Acceptance tests fixed`. If a validation round
  changes any file that is not a test, the run is held for you.

### Known issues

- `npm audit` still lists `tar` (≤ 8.0.1) and `minimatch` inside
  `electron-builder`. Both run only while packaging the app, on archives and
  globs of our own; the only fix npm offers is a downgrade to
  `electron-builder` 25. Left until `electron-builder` moves.

### Upgrade steps

**In Build Studio** — run `npm install`, then rebuild the hub and run the full
inject, then restart the app. (The browser cleanup is project-server code
only; on its own it would need just `node inject-resources.js --sync-only` and
a restart. Agents launched before the restart carry no marker, so their
browsers are not closed.)

**In each managed project** — nothing required. To make owned runs the
default, add `execution: { default_chain: owned }` to that project's
`.build-studio/config.yaml`. Optional, for the new skill wording (init is the
only step that writes Build Studio's skills into a project):
`cp <build-studio>/templates/default/.claude/skills/qa-browser-testing/SKILL.md <project>/.claude/skills/qa-browser-testing/SKILL.md`
A project whose `.claude/commands/*_dev.md` and `qa.md` carry the whole role
instead of pointing at the base role gets the new ownership line only if you
copy it in: it is the line after `- **You own**:` in the template's role files.

### Notes for forks

- **Launch an agent with the `BUILD_STUDIO_AGENT` marker** if you add a new
  way to start one (`lib/agent-browsers.js`: `envLine` in a start script,
  `envPrefix` before a command typed into a pane, or the env of a direct
  spawn). An unmarked agent's browsers are never closed.

## 2026-12-03 — Approvals the build waits on are asked for before it starts

### Changed

- **A companion spec that needs your approval stops the PRD run and asks.**
  Spec authors who cannot call their spec done without the owner (a design
  awaiting approval, a choice the PRD leaves to you) now write an
  `**Awaiting owner:**` line, and the companion-specs step holds with the
  violet *Waiting on you* panel instead of auto-approving. Before, the step
  marked the spec Done in §10 because the file existed, and the run went on to
  execution with the approval still missing. Record your answer where the
  question says, then approve the step; approving marks the specs Done.
- **The acceptance-test step asks the same way.** When QA cannot write the
  tests until you decide or approve something, the step holds with your
  question instead of showing *Changes requested* with nothing to act on.
  Answer, then relaunch the step.

### Fixed

- **Choosing "Chat about this" on an agent's question no longer lets the run
  move on without you.** The agent's turn ended while it waited for your reply,
  and the overseer took that for a finished agent that forgot to report: it
  typed the report reminder into the conversation, the agent reported, and the
  run advanced with your question unanswered. Build Studio now reads the
  agent's transcript: when its last question went to you and it has used no
  tool since, it is not nudged, and the hub shows it as waiting for your
  answer.
- **QA's list of existing test files no longer includes worktrees inside the
  project** (`.claude/worktrees/`, `.worktrees/`). A stale worktree's copies
  filled the whole sample QA was shown, so it read old files instead of the
  project's own.

### Upgrade steps

**In Build Studio** — sync the project-server into the app
(`node packages/desktop/inject-resources.js --sync-only`) and restart.

**In each managed project** — nothing to do.

## 2026-12-02 — The owned chain; learnings retired

### Added

- **A third execution chain, Owned**, next to Lean and Full, chosen per run
  under *Chain* on the Workflow tab (or `preset: "owned"` on a start). QA owns
  the test suite: it writes the acceptance tests first, into the existing
  tests of the areas the feature touches, keeps a suite map at
  `docs/qa/suite-map.md`, and validates with the planned suite rather than the
  whole one. The builder owns the code it changes: it integrates the feature,
  refactors within its reach in commits of their own, and may not edit QA's
  tests. Both carry an ownership contract Build Studio puts into their prompts.
  See `docs/plans/owned-execution.md`.
- **Owned runs can build on Codex.** The builder orchestrates no subagents, so
  the Lean chain's Claude-only rule does not apply. QA's acceptance-test step
  runs on the Review group's agent; put the Review and Build groups on
  different models.

### Changed

- **Learnings are no longer injected or captured.** Two months of data could
  not show they made runs better. The *Known Learnings* block is gone from
  prompts, and `capture_learnings` is skipped, saying why, and no longer
  shown in the run's timeline. In their place,
  builders and reviewers get a short fixed block of the rules that were
  applied most. The library stays in each project's `docs/learnings/`.
- **Lean and Full are unchanged otherwise.** Lean stays the default.

### Fixed

- **A live agent in a long test run was reported as dead and offered for
  recovery.** An agent that writes nothing while it waits on a long suite hit
  the 15-minute idle timeout; the watchdog revived it, but the step kept saying
  "cannot advance", and the hub offered to file a report reconstructed from the
  branch's commits. Now the dead-step notice clears when an agent runs again,
  a running agent is never offered for recovery (and recovering one is
  refused), and review and QA-validation steps are never reconstructed from
  git: they deliver a verdict, so the branch's commits are the builder's.

### Upgrade steps

**In Build Studio** — rebuild the hub and run the full inject, then restart
the app (see 2026-11-30).

**In each managed project** — nothing required. To keep learnings, set
`learnings: { enabled: true }` in `.build-studio/config.yaml`. To try the owned
chain, optionally add one line on ownership to the builder and QA role files in
`.claude/commands/` (the prompt carries the full contract either way).

### Notes for forks

- `lib/owned-execution.js` holds the chain's prompts; `lib/ownership-contract.md`
  is the one copy of the contract, looked up by `## Builder` and `## QA`.
  `lean.isLean(wf)` is now true for owned runs too (the lean family); use
  `owned.isOwned(wf)` where the chains differ.
- `launchWorkflowAgents` takes `settingsStep`: the step whose CLI, model and
  effort the agents launch with, when it is not the step they report to.
- The `learnings.enabled` default is now `false`.

## 2026-12-01 — No more cost cap on a run

### Changed

- **A run no longer stops at a cost cap.** Since 2026-11-26 a run stopped at
  $100 of estimated cost: running agents were killed mid-task, auto-advance
  paused, and nothing launched until you chose to continue. On a subscription
  that figure is an API-equivalent estimate, not money spent, and execution
  runs with fix rounds reached it in normal work. The cap, its stop and the
  *Continue on the fallback agent* choice are gone. The run-cost line stays,
  with advisor calls and their share.
- **`run_budget` in `.build-studio/config.yaml` is ignored.** Leaving it in
  does nothing.

### Upgrade steps

**In Build Studio** — rebuild the hub and run the full inject, then restart
the app (see 2026-11-30). A run that was stopped at its cap before the update
stays stopped: relaunch its step from the Workflow tab and turn auto-advance
back on.

**In each managed project** — nothing to do. Optionally delete a `run_budget`
block from `.build-studio/config.yaml`.

### Notes for forks

- `lib/run-budget.js` is now `lib/run-cost.js` and exports only `runCost` and
  `currentAgents`. `GET /api/workflow` returns `runCost` in place of `budget`,
  the `budget_continue` and `budget_fallback` actions are gone, and
  `resolveStepLaunchSettings` no longer reads `wf.fallbackLaunch`.

## 2026-11-30 — A PRD review stops and asks you when only your answer can close it

### Changed

- **A PRD review no longer loops on a question only you can answer.** PRD
  reviewers now mark a decision the PRD leaves to the project owner (an open
  question, a choice between options) as `**Awaiting owner:**` instead of
  counting it as blocking. A round whose only open items are such questions
  stops and waits for you; it used to send them to the PM, who cannot decide
  them, round after round until the cap. One review ran eight extra rounds of
  six reviewers on a single owner question.
- **The PM's revision round is told about your questions.** It applies your
  answer when your notes give one, and otherwise leaves the question open
  instead of rewording it as progress.

### Added

- **Questions for you are highlighted.** The Workflow tab shows them in a
  violet "Waiting on you" panel listing each question, separate from the orange
  warnings for failures, and the project's tab in the top bar carries a `?`.
  Answer in the notes and click **Send to PM**.

### Fixed

- **A held review step read as "cannot advance".** When auto-advance held a
  review for the owner, the banner described it as a dead step. It now names
  the questions. Holds are also judged per reviewer, so one approving reviewer
  no longer hides another's question.

### Upgrade steps

**In Build Studio** — rebuild the hub and run the full inject, then restart
the app (project-servers restart with it):

```bash
cd packages/hub && npx next build
cd packages/desktop && node inject-resources.js
```

**In each managed project** — nothing to do. A review already running picks up
the new reviewer instruction at its next round.

### Notes for forks

- `needsAttention` has a new reason, `awaiting_owner`, with a `questions`
  array. It is derived ahead of the dead-step rule because the auto-advance
  hold writes `autoAdvanceError`.
- The hold for a multi-reviewer round must be judged per report
  (`roundHoldsForOwner`); joining the reports lets any `**Approved:** yes`
  cancel the hold.

## 2026-11-28 — The advisor counts toward the plan; the scorecard writes each run once

### Fixed

- **Advisor billing was described wrongly.** The 2026-11-26 entry and the hub's
  tooltips said a Fable advisor bills to usage credits on a subscription. It
  does not: on a plan that includes Fable, 52 advisor calls over two days
  counted toward the plan's limits and drew nothing from usage credits. Credits
  pay only for work past the plan's limits, the advisor's included. Each call
  reads the agent's whole conversation without a cache, so an advisor uses
  quota quickly. The tooltips and the 2026-11-26 entry now say so.
- **The scorecard held every run twice.** A run is written to
  `.build-studio/scorecard.jsonl` when it reaches owner checks and again when
  it completes, and both writes were appended. The Scorecard tab dedupes and
  was right; anything summing the file directly counted each run twice. A
  second write now appends only the agents that are new or changed.

### Added

- **Scorecard rows say how the agent was launched:** `effort`, `advisor`,
  `advisorBlocked` (the setting that made Claude Code drop it), `advisorCalls`,
  `advisorCostUSD`, and `cliSessionId`, so a row can be checked against its
  transcript and two setups (say, Sonnet with an advisor and Opus without)
  compared. Older rows have none of these.

### Upgrade steps

**In Build Studio** — rebuild the hub (`npx next build` in `packages/hub`), run
`node inject-resources.js` without `--sync-only`, and restart the app.

**In each managed project** — nothing required. Existing scorecards keep their
duplicate rows, which the Scorecard tab ignores. Their Claude costs from before
2026-11-26 are about twice the real figure (the counter fixed that day); read
them as such, or recount them from the transcripts.

### Notes for forks

- `appendRun` compares against what the log already holds for the run,
  ignoring `at`. A reader must still `dedupe`: rows written before this change
  are doubled, and a changed agent is appended again rather than replaced.

## 2026-11-26 — Advisor per step group, a cost cap per run, usage credits, Claude costs halved

### Added

- **An advisor per step group (Claude Code only).** Agents → Agent CLIs has a
  fourth column, Advisor, on each group row that runs Claude: pick `fable`,
  `opus`, `sonnet` or a full model id, and that group's agents start with
  `claude --advisor <model>`. Claude Code then consults the stronger model
  before committing to an approach and before reporting done. The advisor must
  rank at or above the agent's model, or Claude Code runs without it. On a
  subscription the advisor counts toward the plan's limits, like the agent;
  only work past them draws on usage credits. Codex and OpenCode rows show no
  advisor.
  Draft sessions on Claude get the advisor too.
- **Advisor use per agent and per run.** Each agent's card shows `advisor ×N`
  with the advisor's model and cost, counted from the transcript, and the run's
  cost line sums the calls and cost for the run.
- **A cost cap per workflow run.** Once a minute the run's cost is computed: an
  API-equivalent estimate (tokens × API prices) for every agent it launched,
  including replaced ones and running ones read live. At the cap (default
  $100) the run stops: running agents are stopped, nothing new launches, and
  auto-advance pauses. The run's page then offers **Continue with the same
  agents** (after topping up usage credits, say) or **Continue on** the
  fallback agent (default Opus 5.5 at medium effort, no advisor), each raising
  the cap by another step and relaunching the stopped step. Set in
  `.build-studio/config.yaml`:
  ```yaml
  run_budget:
    max_usd: 100          # 0 turns the cap off
    fallback: { cli: claude, model: claude-opus-5-5, effort: medium }
  ```
- **Which agent is running, on the Workflow tab.** The "Monolithic agent
  running" header and each running task row now say what the agent runs on,
  e.g. `Claude · Sonnet 5.5 1M · high · advisor Fable` or
  `Codex · gpt-6.2-sol · medium`. With an advisor, the line counts its calls
  as they happen ("2 advisor calls so far"), read from the agent's transcript
  once a minute, so it can lag by up to a minute. The card's `advisor ×N`
  badge counts live the same way. Runs started before this update show the
  CLI and model only, since effort and the Codex model were not recorded.
- **Usage credits in Account usage.** The Claude card shows whether usage
  credits are on (and why not, e.g. "out of credits"), what has been used
  against the cap, and the balance when the account reports one.

### Changed

- **Agents with an advisor are told when to use it.** Their prompt gains one
  line: consult the advisor before settling on an approach and before
  reporting done. Claude Code's own tool description says this too; the line
  makes sure a long, prescriptive prompt doesn't crowd it out. Agents without
  an advisor, or whose project settings disable it (see Fixed), are unaffected.
- **Claude agent costs are about half what they showed.** Claude Code writes a
  response's usage on every content-block record of the transcript, and Build
  Studio summed every record, so a response counted once per block: measured
  at 1.8–2.9× the real output tokens and 1.6–2.3× the cache reads. Each
  response now counts once. Costs recorded before this update keep their old,
  inflated values; compare runs from before and after with that in mind.
- **Model ids are checked before they reach an agent's command line.** A model
  in the Agents tab, the project config or the cost cap's fallback agent must
  be a plain model id (letters, digits, `. _ : - /` and a `[1m]` suffix);
  anything else is dropped at launch, and `PUT /api/config/cli` refuses it.
  Ids were put on the command line unquoted and only checked for being text.
- **Prices:** Claude Fable 5.2 ($8/$40) and Claude Haiku 5.5 ($0.10/$0.50) are
  priced; Claude Sonnet 5.5 cache reads are $0.10 per million (were $0.20).

### Fixed

- **An advisor that could never run is no longer promised.** With
  `DISABLE_TELEMETRY` or `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` set (in the
  environment, `~/.claude/settings.json`, or the project's
  `.claude/settings.json` / `settings.local.json`), Claude Code silently drops
  `--advisor`. Agents were still told they had one; a builder that found no
  advisor tool started Fable subagents to stand in for it instead, which cost
  several dollars a run. Such an agent now launches without the advisor and
  without that prompt line, and the Workflow tab says
  "advisor off: DISABLE_TELEMETRY set" (the tooltip names the file).

### Upgrade steps

**In Build Studio** — hub and project-server: rebuild the hub (`npx next build`
in `packages/hub`), run `node inject-resources.js` without `--sync-only`, and
restart the app.

**In each managed project** — nothing required: the cost cap applies at $100
by default. To change it or the fallback agent, add the `run_budget` block
above to the project's config. A project that runs long, expensive runs on
purpose should raise `max_usd` (or set it to 0) before its next run.
A project with an advisor set in a step group needs telemetry on for it to
work. To find the ones that turn it off:
`grep -lE 'DISABLE_TELEMETRY|DISABLE_NONESSENTIAL_TRAFFIC' .claude/settings*.json`.
Remove the variable to get the advisor, or leave it and the agents run without one.

### Notes for forks

- Token usage from a Claude transcript goes through `lib/claude-usage.js`
  `sumTranscript`, which counts a response once by `message.id`. Summing
  records directly double-counts; route any new reader through it.
- `wf.fallbackLaunch` overrides every group's CLI, model and effort in
  `resolveStepLaunchSettings` and drops the advisor. It is set only by
  `budget_fallback`.
- `claude-settings.js` `advisorBlocker(dir)` decides, at launch, whether
  Claude Code will drop the advisor. A launch path that adds `--advisor` or
  the ADVISOR prompt line must check it first, or the agent is promised a tool
  it does not have.

## 2026-11-24 — Approve a gate-flagged merge from the hub or a remote assistant

### Added

- **A merge the gate refuses as weakening it can be approved without a
  terminal.** When a project's merge gate refuses a change that skips, deletes
  or loosens a test or edits the gate, and waits for the owner's
  acknowledgement, the merge step now lists the flagged items and offers
  **Approve & retry merge**. It writes exactly the acknowledgement that refusal
  asked for and retries the merge. A remote assistant running the queue for
  the owner can do the same through the API once the owner approves in its
  conversation: `POST /api/workflow/advance` with `{ "action":
  "acknowledge_gate", "digest": …, "approvedBy": … }`, described in
  `docs/remote-assistant.md`. The call must carry the digest the refusal
  printed and say who approved and how; both are kept on the run as
  `gateAcks`. It writes only inside the repository's git directory.

### Upgrade steps

**In Build Studio** — hub and project-server: rebuild the hub (`npx next build`
in `packages/hub`), run `node inject-resources.js` without `--sync-only`, and
restart the app.

**In each managed project** — nothing to do. A project's gate gets the button
when it prints its flagged items as indented `<path> — <detail>` lines under a
line containing `BLOCKED`, and its acknowledgement as `printf '%s\n' <64-hex
digest> > '<file in the git directory>'`, as phoclub's does.

### Notes for forks

- `acknowledge_gate` is an owner action. Agents in a workflow are never told
  about it, and `docs/remote-assistant.md` allows it only on the owner's
  approval in that conversation. The project-server API has no
  authentication, so that rule and the digest check are what keep it the
  owner's decision: keep both if you extend it.

## 2026-11-23 — A merge the gate refuses gets a fix round; no full E2E suite in workflows; Codex sees project skills

### Changed

- **A lean run whose merge is refused by the project's merge gate no longer
  stops there.** When a `pre-merge-commit` hook refuses the merge to the default
  branch (an unformatted file, a lint error, a failing test, a secret-scan hit),
  the run goes back to its branch and starts a fix round: the builder's role
  gets the gate's output, with instructions to make the gate pass without
  weakening it. When the round reports, the merge is retried, with no further
  review, since the gate re-runs every check. Up to 2 such rounds per run; after
  that, or for anything else, the merge step stops with its error as before and
  says why no fix round ran. This applies with auto-advance off too: the fix
  agent starts, and the retried merge then waits for your approval as any
  merge does.
- **Not sent to an agent:** a merge conflict, a git failure outside the hook,
  a full-chain (non-lean) run, and a gate line containing `PREFLIGHT FAILED` or
  `BLOCKED` (the machine is not ready, or the change needs the owner's
  decision).
- **Codex now lists a project's Build Studio skills itself.** Codex reads a
  project's skills from `.agents/skills/`, not `.claude/skills/`, so in a Codex
  Draft session `draft_prd` was not among its skills: it knew the skill only
  from the copy pasted into the opening prompt, and `/draft_prd` gave
  "Unrecognized command". Each project-server now links every skill in
  `.claude/skills/` from `.agents/skills/<name>` when it starts and before it
  launches a non-Claude agent or Draft session. In Codex, invoke one with
  `$draft_prd` or pick it from `/skills`; Codex has no slash command for a
  skill. The links are per machine: each is listed in the repository's
  `.git/info/exclude`, so `git status` stays clean and nothing is committed. A
  skill the project keeps in `.agents/skills/` itself is left alone.
- **QA stops an E2E run after 5 failures.** The `qa_validation` instruction and
  the QA role now tell the agent to cap every E2E run's failures (Playwright
  `--max-failures=5`, Cypress or Jest `--bail`) and, once the cap is reached,
  to report the failures it has instead of re-running. A change that broke
  sign-in made a one-worker suite fail test after test, each only at its
  90-second timeout, and QA ran for over an hour before anyone stopped it.
- **Workflows no longer run the full E2E suite.** QA validation and the builder
  now run only the E2E specs the branch adds or modifies (listed with `git diff
  --diff-filter=AM <default branch>...HEAD`), still with the 5-failure cap. QA's
  first step used to send it to the project's `test:e2e` script, and the
  builder's "complete test suite" requirement read the same way, so a project
  with a large Playwright suite spent 30–90 minutes on it in every QA round. The
  full E2E suite belongs to the nightly run. Unit, integration and every other
  suite still run as before.

### Fixed

- **"Accept open findings & move on" at the fix-loop cap no longer lands you
  back at the cap.** In a full-chain run, accepting at the cap moved on to the
  next review (AC verification, security, final review), but that review
  inherited the spent round budget: the first time it sent work back, the cap
  fired again after a single fix round. Accepting now closes the loop and the
  reviews after it get a budget of their own.

### Known issues

- A merge conflict still stops the run. Merging the default branch into the
  run branch and resolving it is agent work too, but is not automated yet.

### Upgrade steps

**In Build Studio** — the change is in the project-server:

```bash
cd packages/desktop && node inject-resources.js --sync-only
```

then stop and start each project-server from the hub (or restart the app).

**In each managed project** — nothing to do for the skill links: they appear
when the project-server restarts, and stay out of git. To remove them:
`find .agents/skills -type l -lname '../../.claude/skills/*' -delete`.

For the E2E scope, nothing required. A project with **no nightly E2E run**
loses its only full E2E pass: either schedule one (Operations → Nightly, with a
`nightly:` block in `.build-studio/config.yaml`) or keep the old behaviour with

```yaml
qa_validation:
  e2e_scope: full
```

A project whose own copy of `.claude/commands/qa.md` predates this still says
"run the full suite"; the step prompt wins, but replace the file from
`templates/default/.claude/commands/qa.md` to keep them consistent.

For the merge gate, nothing required either. A project whose gate can stop
for reasons an agent cannot fix (a service down, a missing tool, an owner
acknowledgement) should print `PREFLIGHT FAILED` or `BLOCKED` on that line, so
the run stops for the owner instead of starting a fix round that cannot
succeed.

### Notes for forks

- `lib/merge-gate-fix.js` decides from git's error text. Git's own `Not
  committing merge` line marks a hook refusal; keep it in the message you pass
  if you wrap `git merge`.
- A skill link is recognised as Build Studio's by its exact target,
  `../../.claude/skills/<name>`; only those are ever removed. Keep the target
  form if you change `lib/agent-skill-links.js`.

## 2026-11-21 — A memory brake on heavy jobs

### Added

- **Heavy jobs wait briefly when the machine is short of memory.** Before a
  Claude agent runs a memory-heavy command (eslint, tsc, vitest, jest,
  `playwright test`, a production build, xcodebuild, gradle, or an
  `npm run lint/test/build/typecheck`-style script), and before Build Studio
  starts a server-run xcodebuild suite, it checks free memory with
  `memory_pressure`. Under 20 % free it waits; between 20 and 30 % it waits
  only if two heavy jobs are already running. It re-checks every 10 seconds
  and never waits longer than 3 minutes before letting the job run anyway. It
  never refuses a command. Prompted by a type-aware eslint run that peaked at
  3.4 GB while other projects' stacks and e2e runs were up, and ran the
  machine out of memory.
- **Every wait is logged** to `~/.build-studio/heavy-gate.jsonl` with the job
  name, how long it waited and free memory before and after, so the cost of
  the brake can be checked. Command lines are not logged.

### Fixed

- **The nightly-run panel on the Tests tab is readable again.** Under a tall
  Suite health section it was squeezed into a thin strip at the bottom with a
  scrollbar of its own. It now takes its full height and scrolls with the rest
  of the tab.

### Changed

- **Claude agents start with an extra `--settings` file**
  (`<logs>/agent-heavy-gate.settings.json`) that installs the brake as a
  `PreToolUse` hook on Bash. It applies to Build Studio's agents only, not to
  your own Claude sessions in the same checkout. Every Bash call an agent makes
  now costs about 0.1 s more; a heavy one with plenty of free memory about
  0.3 s. Set `heavy_gate: false` in a project's `.build-studio/config.yaml` to
  switch it off for that project.

### Known issues

- **Codex and OpenCode agents are not braked.** Neither CLI has a hook that
  runs before a shell command. Most Codex agents are reviewers and light, but a
  Codex QA agent running a suite is not covered.

### Upgrade steps

**In Build Studio** — sync and restart the project-servers (the same restart
as the 2026-11-20 environment fix):

```bash
cd packages/desktop && node inject-resources.js --sync-only
```

then stop and start each project-server from the hub. Agents already running
keep running without the brake; it applies from their next launch. The Tests
tab fix is in the hub: rebuild it (`npx next build` in `packages/hub`, then
`node inject-resources.js` without `--sync-only`) and restart the app.

**In each managed project** — nothing. The brake is on by default.

---

## 2026-11-20 — QA preflight no longer assumes auth routes; the hub's environment stays out of projects

### Changed

- **Agent shells, dev servers and test runs no longer start with
  `NODE_ENV=production`.** It was the hub's own value, passed down through the
  project-server into tmux. With it unset, `npm install` or `npm ci` run by an
  agent now installs devDependencies, and a project backend started by hand in
  an agent shell runs in development mode, as it would in your own terminal.
  Dev servers started by a workflow already forced `NODE_ENV=development` and
  are unchanged.

### Fixed

- **A managed Next.js app started from a workflow no longer crashes with
  "distDirRoot must stay inside the project root".** The packaged hub is itself
  a Next.js server, and its internal variables, including
  `__NEXT_PRIVATE_STANDALONE_CONFIG` with the hub's whole `next.config` and
  `TURBOPACK=1`, reached every tmux window. Next reads that variable in place
  of the project's own config, so the project's dev server or `next build`
  ran with Build Studio's settings and died at start-up. QA then found nothing
  on its port, ran 0 tests, and the step could not advance. It hit only when
  the tmux server was started by a project-server, for example after
  project-servers were restarted with no workflow sessions open. The
  project-server now drops these variables at start-up and clears them from a
  tmux server that is already running.

- **QA no longer withholds the E2E suite from a healthy app over routes it
  does not have.** The QA role in the project template told QA to probe
  `/api/auth/me` and `POST /api/auth/register` before any E2E run, and to stop
  if either failed. A project that signs in through a hosted provider, or has
  no sign-in at all, has neither route. Both answer 404, and QA reported a
  setup failure ("qa_validation could not run a check") on an app that was
  running fine. The preflight now uses the project's own health route (or its
  home page), checks that pages render, and probes sign-in only when the E2E
  suite signs in through the project's own API, with the route and account
  the suite itself uses.

### Upgrade steps

**In Build Studio** — sync and restart the project-servers for the
environment fix:

```bash
cd packages/desktop && node inject-resources.js --sync-only
```

then stop and start each project-server from the hub. A tmux window that was
already open keeps the old environment until it is closed. The QA template
change needs nothing here: the template is read when a project is set up.

**In each managed project** — the template is copied into a project when it
is set up, so an existing project keeps the old preflight. Check whether a
project's QA role still names the auth routes:

```bash
grep -n "api/auth/me\|api/auth/register" .claude/commands/qa.md
```

If it does and the project has no such routes, replace its
`## Preflight` section with the one in
`templates/default/.claude/commands/qa.md`, adjusted to the project's real
health route.

---

## 2026-11-19 — Nightly test runs and test-suite health

### Added

- **Operations → Tests: test-suite health measured on this machine.** The CI
  runtime watch only sees GitHub CI, which says little for a project that
  merges locally and pushes rarely. Now each suite's **time, test count and
  lines of test code** are judged against the suite's own recent median, by
  the same 10% rule and the same Keep watching / Accept new size actions. The
  sources are:
  - the merge gate's history (one JSON line per run, written by the project's
    gate);
  - the nightly run;
  - a count of test code on the default branch.

  Optional **caps** per suite raise a moderate alert when crossed. The tab also
  lists **tests that keep flaking** in the nightly run (flaky at least once,
  and flaky or red in at least 3 of the last 7 runs), which raises a Monitor
  alert.
- **A test-suite review comes due every 10 stories** (configurable). **Start
  review** runs one agent that reads the suite for overlap: tests a later story
  made redundant, copied helpers, every-combination matrices, copy-deck
  assertions, fixed waits and vacuous checks. Its proposals are filed as a
  backlog Task at the top of the backlog, as the CI maintenance pass does. When
  that item is implemented, every suite gets a new baseline and the count
  restarts. A growth notice can start a review too. Design:
  `docs/plans/local-suite-watch.md`.

- **Operations → Nightly: a scheduled run of a slow test suite.** A suite too
  slow for the merge gate (a full end-to-end suite of half an hour, say) can now
  run once a night on this machine. The project declares how to run it in
  `.build-studio/config.yaml`; you turn it on, and choose the time, in the new
  Nightly tab. The tab shows the latest run (result, counts, duration, commit,
  and whether the working tree was dirty), its failed and flaky tests, the log,
  the history of kept runs as a trend, and the tests that keep coming back.
  **Run now** starts a full run in the background.
- **A scheduled run is skipped when there is nothing new to test.** When the
  branch is where the last completed run left it, that day's run is skipped and
  the tab says why. It also waits, rather than starts, while a workflow in the
  project has an agent or a merge at work, and while the checkout is on another
  branch. The suite shares the checkout, its database and its dev server.
- **A failed nightly run is flagged like a failed CI run:** a red dot on the
  Nightly tab and on Operations, and an alert in Monitor (raised to *high* after
  two failures in a row). It clears itself when a run comes back green.
- **Investigate** on a failed or flaky run starts an agent that reads the run's
  report, log and traces, and classifies each failure as a product bug, a test
  bug, flaky or environment, with its evidence. Its diagnosis appears in the tab.
  The agent changes no files.

### Changed

- **The Nightly tab is now Tests**, with the suite health above the nightly run.
  It shows where `nightly:` or `suite_watch:` is declared. Alerts link to it.

The nightly runner contract, for anyone adding it to a project (full detail in
`packages/project-server/lib/nightly.js`):

```yaml
nightly:
  cmd: npm run e2e:nightly      # required: one full pass
  status_dir: tmp/nightly-e2e   # required: where the runner writes
  branch: main                  # optional, default main
  label: E2E                    # optional, the tab's name for it
  at: "03:30"                   # optional, the time offered when turned on
```

The runner writes `<status_dir>/runs/<ISO time>/summary.json` per run, with
`startedAt, finishedAt, head, branch, dirtyWorkingTree, passed, failed, flaky,
skipped, durationSec, failures[], flakes[]`, or `error` when it could not run.
While it runs, it writes its pid to `<status_dir>/run.lock`.

The suite watch (full detail in `packages/project-server/lib/suite-watch.js`):

```yaml
suite_watch:
  gate_history: tmp/ci-check/history.jsonl  # the gate appends one line per run
  test_paths: [test, e2e]                   # git pathspecs counted as test code
  review_every: 10                          # stories between reviews; 0 turns it off
  caps:                                     # optional, per suite
    nightly: { minutes: 35 }
    "gate:unit": { tests: 5000 }
    code: { lines: 60000 }
```

A gate history line is
`{"at": ISO, "head": sha, "mode": "...", "ok": true, "steps": [{"name": "unit", "seconds": 10.2, "tests": 4277}]}`.
Only `ok: true` runs are measured.

### Fixed

- **QA's dev server no longer fails to start in a run without a worktree.** A
  lean execution or bugfix run works in the project's main checkout, and QA
  started its own dev server there on the configured port + 100. That
  directory is the one the project's own dev server already serves. Next 16
  allows one `next dev` per directory, so the second server exited at once,
  and QA reported connection refused on the URL its prompt named. QA now uses
  the project's own dev server when one is running from that checkout. It
  serves the same files, hot reloaded. The run never stops a server it
  borrowed: when the run ends or is cancelled, the project's server keeps
  running. Runs in a worktree are unchanged.
- **A re-run Codex agent is no longer shown as "waiting on the model" while it
  works.** A pane log is per workflow and window, and a QA re-run appends to
  the same file. Build Studio read the Codex session id from the head of that
  log, which is the first session. It then timed that session's finished
  rollout and reported a working agent as silent for an hour. The same stale
  id was used for the automatic relaunch after a usage limit (which would
  resume the old session) and for the scorecard's token count. The latest
  session in the log is now used. A rollout recorded before the agent started
  is looked up again.
- **A usage-limit banner no longer outlives its agent.** Claude Code waits out
  a usage limit and continues by itself. The agent then finished and reported,
  but the banner "hit a Claude usage limit and stopped" stayed up. Its Nudge
  did nothing, because the agent's tmux session was already gone. A banner
  that names one agent (usage limit, or a task running past 45 minutes) now
  comes down once that agent has reported, failed or been relaunched. Nudge on
  such a banner clears it instead of typing into a closed pane.
- **A Codex agent that exits because the model is at capacity is resumed
  automatically.** Codex exits on "Selected model is at capacity". Build
  Studio showed that agent as "waiting on the model", and after 15 minutes as
  stalled, although its process had exited. It is now handled like a 429 rate
  limit. The card says the agent is waiting on a rate limit because the model
  was at capacity. The same conversation is resumed after 5, 15 and 30
  minutes, then hourly.

### Known issues

- **It runs only while Build Studio is running.** A night missed because the
  app was closed, or the Mac was asleep, runs later the same day, once the app
  is back. That catch-up run can therefore start while you are working.

### Upgrade steps

**In Build Studio** — hub and project-server both changed: rebuild the hub and
run the full inject (`cd packages/hub && npx next build`, then
`cd packages/desktop && node inject-resources.js`), then restart the app.

**In each managed project** — nothing, unless you want these. For a nightly
run, add a `nightly:` block like the one above to the project's
`.build-studio/config.yaml`, then turn it on in Operations → Tests. A project
that already schedules the same suite another way (cron, launchd) should remove
that schedule first, or the suite runs twice. For the suite health, add a
`suite_watch:` block. To measure the merge gate's steps as well, make the gate
append the history line above after each successful run.

## 2026-11-17 — Recover works for Codex agents

### Fixed

- **A Codex agent that finished but never reported can now be recovered.**
  Codex agents sometimes write their complete report and exit without posting
  it. The report is in the Codex session log, but Recover only read Claude
  transcripts, so the hub offered nothing: the agent was shown as *waiting on
  the model* and then failed, and the only way forward was to relaunch and redo
  the work. Recover now reads the Codex session log too. Such an agent is shown
  as *finished but never reported*, and once its process has exited the error
  says to use Recover instead of telling you to check its commits.

### Upgrade steps

**In Build Studio** — sync the project-server into the app
(`cd packages/desktop && node inject-resources.js --sync-only`) and restart
the project-servers.

**In each managed project** — nothing to do.

## 2026-11-16 — Owner-action fix plans re-plan; merge retries stay off main; review status commits

### Fixed

- **A failed merge of the pre-implementation QA tests no longer locks the
  run.** Approving `qa_tests` merges the QA branch into the run branch. When
  that merge failed (typically a project's `pre-merge-commit` gate, which
  fails on tests written before the code they test), the half-done merge was
  left in the checkout and every retry failed with *You have not concluded
  your merge (MERGE_HEAD exists)* until someone ran `git merge --abort` by
  hand. The failed merge is now aborted, so the run branch is left as it was
  and *Retry* works once the cause is fixed. A project whose merge gate runs on
  every merge should limit it to merges into the default branch, or every
  test-first run stops at `qa_tests`.

- **A finished review now commits the item's new status.** Completing a
  review run sets the backlog item to *Reviewed* and commits it, but the
  commit ran right after the scorecard commit had started in the background.
  When the two git processes collided on the index lock, the status commit
  gave up with only a warning in the server log, and *Reviewed* was left as an
  uncommitted change in `docs/backlog-index.md` and the item file. The status
  is now committed first, and a status commit that meets a held index lock
  waits and tries again, as the scorecard commit already did. The retry also
  covers the other status commits (Implemented, Done) when an agent or another
  git process holds the lock.

- **Finishing an owner action no longer sends the run to merge with its
  blocking findings unfixed.** When the fix planner found a review finding
  only the owner can clear (a device check, a render approval), its card had
  one button, *Done or deferred — continue*. Pressing it after doing the step
  approved the empty plan, so the run skipped the fix agents and went on to
  merge with every blocking finding still open. The card now has two
  buttons: **Done — plan again** relaunches the fix planner, which sees your
  change and plans the agent work it was waiting for (your note is passed to
  it), and **Deferred — continue without fixing** keeps the old behaviour for
  a real deferral and still requires a note.
- **Retrying Merge to Main after a failed merge no longer causes a conflict of
  its own.** A failed merge (a red merge gate, a stopped Docker) leaves the
  checkout on the default branch. The retry then wrote the item's status flip
  and committed workflow docs *on the default branch* before merging, so the
  run branch, which carried its own edits to the same files, conflicted with
  them, typically in `docs/backlog-index.md`. The retry now returns to the run
  branch first, so those commits land where a first attempt puts them. If git
  cannot switch back (an uncommitted change in the way), the step says so
  instead of merging.

### Changed

- **Merge to Main checks out the run branch before it starts** when the
  checkout is elsewhere. Uncommitted changes in the working tree come along
  to the run branch, as on a first attempt; non-docs changes still block the
  merge as before.

### Upgrade steps

**In Build Studio** — rebuild the hub and inject (both packages changed), then
restart the app:

```bash
cd packages/hub && npx next build
cd packages/desktop && node inject-resources.js
```

**In each managed project** — check for a status change an earlier review
left uncommitted, and commit it if it is there:

```bash
git status --short -- docs/backlog docs/backlog-index.md docs/project-state.md
```

A run already sitting at an owner-action card picks up the two buttons after
the restart. A run whose retry already put status commits on the default
branch is not repaired: check `git log --first-parent <default>` for `commit
workflow docs/evidence before merge` commits made between a failed merge and
its retry.

---

## 2026-11-14 — Merges no longer freeze a project while its merge hook runs

### Fixed

- **A project with a `pre-merge-commit` hook no longer freezes its dashboard
  while a run merges.** Git runs that hook inside every merge Build Studio
  makes (Merge to Main, the review-branch merge after task execution, and the
  Execution tab's per-worker merge). The project-server ran those merges
  synchronously, so a hook that runs a full check (one takes about 35 s) froze
  every API call, poll and live update for that project until it finished. The
  merges now run in the background and the project stays responsive.

### Changed

- **Merge to Main shows as running while it runs, and refuses a second
  request.** A second merge, retry or cancel for the same workflow while one
  is in progress gets a 409 ("already running") instead of racing it; before,
  the second request's failure path could abort the first merge. Auto-advance
  waits for the running merge rather than firing another one.
- **A merge now times out after 30 minutes.** Git is killed, the merge is
  aborted as for any other failure, and the step error says the hook may be
  hanging. Before, a hung hook hung the project-server.
- **If the project-server stops mid-merge, the step comes back as a merge
  error** naming the interruption, with the usual Retry Merge button, instead
  of an un-actionable "running" step.
- Failure handling is otherwise unchanged: the merge is aborted, the checkout
  returns to the default branch, and the step error includes the hook's output
  (git prints a hook's output on stderr, which the error carries).

### Upgrade steps

**In Build Studio** — sync the project-server into the app and restart it:

```bash
cd packages/desktop && node inject-resources.js --sync-only
```

Then restart the Electron app (or stop/start each project-server from the hub).

**In each managed project** — nothing to do.

### Known issues

- Other git calls in the merge step still run synchronously: the docs
  auto-commit before the merge (a `pre-commit` hook runs there), and the
  release tag and push after it (a `pre-push` hook runs there). A project with
  a slow hook on either still stalls its project-server for that hook's run.

### Notes for forks

- `gitOps.mergeBranch()` now returns a Promise, and so does `mergeDevBranches`.
  Await them; a caller that does not will carry on before the merge happens.

---

## 2026-11-13 — Runs stop their emulators, and test only the platforms they touch

### Added

- **`qa_validation.path_suites`: device test suites routed by path, like CI.**
  Each entry is `{ name, paths, command }`. A suite runs only when the branch
  changes a file under one of its `paths`; otherwise the builder and QA skip
  it. For example, an Android gate that only Android changes should trigger:

  ```yaml
  qa_validation:
    path_suites:
      - name: Android tier-1
        paths: [android/]
        command: android/scripts/run-tests.sh
  ```

  Builders get a command, `node "$BUILD_STUDIO_SUITE_SCOPE" main`, that prints
  RUN or SKIP per suite for their branch, including uncommitted and untracked
  files. QA's prompt lists the same verdicts.

### Changed

- **On an iOS project, a builder no longer has to run the iOS unit tests for a
  branch that changes nothing the iOS app is built from.** Before, the builder's
  goal said "every unit test" without exception, so on a project with several
  apps an Android-only or web-only story ran the whole iOS unit target too. QA
  already skipped it in that case; the builder now follows the same rule, using
  the same watched paths (the Xcode project's folder, the folders its project
  file reaches into, and `qa_validation.native_suite_paths`). A branch that
  touches any of them still runs the full unit target.
- **Builders on a project with device suites are told to run them one at a
  time.** An agent ran the iOS suite and an Android emulator gate in parallel,
  and the simulator plus emulator pushed a 16 GB Mac into 10 GB of swap with
  a load average of 158.
- **When a run ends, the Android emulators its agents started are stopped.**
  An agent boots an emulator in the background, and it used to outlive the run:
  when the run's terminals closed, the emulator kept running with nothing left
  to stop it. Each one holds about 6 GB of memory. Two left over from earlier
  runs pushed a 16 GB Mac into 12 GB of swap, which filled the boot disk and
  slowed the next run's QA to a crawl. Now, when a run completes, finishes or is
  cancelled, its emulators are shut down, and any still running after 20
  seconds are killed.

  Only emulators started by that run are touched: each agent's processes carry
  a `BUILD_STUDIO_RUN_ID` variable, and only emulators carrying the ending
  run's value are stopped. One you booted yourself, or one started by another
  project or another run, is left running even if it uses the same virtual
  device. The next run boots its own emulator, so its first device test takes
  the emulator's cold-boot time.

### Known issues

- **Emulators started before this update carry no run id and are never
  stopped.** Shut any leftovers down by hand. `adb devices` lists them, and
  `adb -s emulator-<port> emu kill` stops one; an `offline` one may need
  `kill <pid>` on its `qemu-system-*` process instead.

### Upgrade steps

**In Build Studio** — project-server only:

```bash
cd packages/desktop && node inject-resources.js --sync-only
```

Then restart the app, or stop and start each project from the hub. A run
already in progress keeps its old start scripts, so its emulators are not
stopped when it ends and its builder keeps the old test goal; runs started
after the restart are covered.

**In each managed project** — nothing required. A project with a device suite
that only some paths should trigger (an Android gate beside an iOS app) can add
it under `qa_validation.path_suites` in `.build-studio/config.yaml`; until it
does, that suite keeps running for every branch.

---

## 2026-11-12 — Two ways a project-server could stop answering mid-run

### Fixed

- **Stopping a QA dev server could stop the project-server too.** To free a
  dev server's port, the server sent SIGTERM to every process `lsof` listed on
  that port, and `lsof` lists processes *connected* to a port as well as the
  one listening on it. The project-server is one of those whenever it has
  talked to the dev server, so stopping the dev server between QA rounds, or
  when a run was cancelled or finished, could stop the project-server as well.
  It exits on SIGTERM without logging anything, so the symptom is a project
  whose agents suddenly show as not connected, with nothing in
  `tmp/.logs/server-*.log` to say why. Only the process listening on the port
  is stopped now, and never the server itself.

- **A project-server could freeze for hours when a run finished.** At the end
  of a run, and after a release is tagged, the server appends a note to the
  owner's Obsidian daily note through the `obsidian` CLI. That call blocked the
  server, and its 5-second timeout only sent SIGTERM, which the CLI can ignore
  while it waits for an Obsidian app that is not running (after a reboot, say).
  The server then answered nothing: the hub showed the run stuck at its last
  agent step, such as Capture Learnings with no output, and no button reached
  it. The note is now written in the background and the CLI is killed outright
  at the timeout; a failure is logged and the run carries on.

  To free a server stuck this way without restarting it, kill its `obsidian`
  child (`pgrep -P <server pid> -l` shows it); the run resumes where it was.

### Upgrade steps

**In Build Studio** — project-server only:

```bash
cd packages/desktop && node inject-resources.js --sync-only
```

Then restart the app, or stop and start each project from the hub.

**In each managed project** — nothing to do.

---

## 2026-11-10 — Kickoff respects decisions the inputs defer; init no longer overwrites an existing folder

### Changed

- **Kickoff no longer settles decisions your inputs leave open.** Every kickoff
  step now follows the timing the inputs give an open decision:
  - kickoff decisions are settled, or asked in the owner interview;
  - a feature's decisions are written onto its backlog item, as
    `Open question from the kickoff inputs (<date>) → owner: … Ask when drafting this story.`;
  - later-phase decisions go into the vision's Open Questions, with their phase;
  - hypotheses stay hypotheses.

  The CEO used to be told to fill in every section of the vision and to "make
  decisions, don't defer everything". Reviewers now treat a deferred decision
  as correct, not as a gap. The owner interview no longer spends its questions
  on deferred decisions. Inputs that give no timing are handled as before.
- **The Architect no longer picks a stack the inputs say must wait.** When the
  inputs make the stack depend on an investigation or spike, ADR-001 is written
  with `Status: Pending`, listing the candidates, evaluation criteria,
  investigation and decision gate. DevOps writes only the stack-independent
  parts of ADR-002.
- **Kickoff does not scaffold or provision while ADR-001 is Pending.**
  `devops_init` is skipped with a note, and the kickoff ends. With an Accepted
  ADR-001, or none, `devops_init` runs as before.
- **Kickoff agents read the inputs by a guide, not "Read all files".** The
  guide is built from `docs/inputs/` at launch:
  - an index file (`00 - Read First.md`, `README.md`, `index.md`) is named and
    read first;
  - long files are read in chunks, to the last line;
  - binary files such as `.docx` are listed as unreadable, for agents to report
    instead of guessing at.
- **The owner interview may ask up to twenty questions, up from about eight.**
  At a project's start an owner's answer beats an agent's guess, so the
  interview no longer stops short of a real project-level question to stay
  brief. Twenty is a ceiling, not a target: the skill still asks only what
  shapes the whole product, and most projects need fewer. This applies to
  onboarding's interview too.
- **Kickoff needs no input.** The Input field is gone for kickoff, as it was
  for onboarding. The API no longer requires `input` for `kickoff`.

### Added

- **Scaffold run** (Project → Workflow → `scaffold`): builds the scaffold once
  ADR-001 is decided, for a project whose kickoff deferred it. DevOps first
  reports a plan (what it would scaffold, provision, and what it needs from
  you) and changes nothing. Neither auto-advance approves the plan. Approving
  it lets `devops_init` carry it out, and nothing beyond it. Starting the run
  is refused while ADR-001 is missing or Pending.
- **"Auto-iterate stopped at the round cap"** now shows on the Workflow tab.
  Auto-iterate used to stop at `max_review_rounds` silently, with only a line
  in the server log.

### Fixed

- **Init on a folder with files no longer overwrites them.** In a repository
  where the brief was committed to `docs/inputs/` first, init replaced
  `.gitignore`, `AGENTS.md`, `CLAUDE.md` and the docs templates without
  checking. It then committed with `git add -A`, which could commit a file the
  project's own `.gitignore` had excluded, such as an `.env`, and it renamed
  the checked-out branch to `main`. Now:
  - a repository with uncommitted changes is refused;
  - init lists any existing file it would change and asks first (the dialog's
    **Initialize anyway**, or `build-studio init --yes`);
  - the vision, project state, decisions, `AGENTS.md` and `ARCHITECTURE.md`
    are written only when absent;
  - `.gitignore` gains the missing lines;
  - a symbolic link on the way to any file init writes (a linked
    `.gitignore` or `.claude/commands`, say, in a cloned repository) is
    refused, so init cannot append to or overwrite a file outside the folder;
  - a populated `CLAUDE.md` is moved verbatim into `AGENTS.md` behind a stub;
  - in an existing repository, init commits only the paths it wrote and leaves
    the branch alone, warning when it is not `main`.
- **The kickoff review cap no longer skips companion specs.** An API
  `request_changes` at the cap jumped straight to `devops_init`. It now refuses,
  and asks you to approve PM Revision. The hub and both auto-advance paths never
  sent that action, so the 2026-09-30 known issue ("moves on to DevOps init by
  itself") could not happen from the app.
- **`devops_init` follows the kickoff's step sequence** instead of ending the
  run itself, so a custom sequence with a step after it reaches that step.

### Upgrade steps

**In Build Studio** — hub, project-server and templates changed. Rebuild,
inject and restart:

```bash
cd packages/hub && npx next build
cd packages/desktop && node inject-resources.js
```

**In each managed project** — nothing required. Role files and skills are
copied at init, so existing projects keep their copies of `ceo.md`,
`architect.md`, `devops.md`, `owner_interview` and `draft_prd`. To pick up the
new wording in a project that will run kickoff again, copy them from
`templates/default/.claude/`:

```bash
cp -R templates/default/.claude/skills/owner_interview templates/default/.claude/skills/draft_prd <project>/.claude/skills/
```

```bash
cp templates/default/.claude/commands/{ceo,architect,devops}.md <project>/.claude/commands/
```

### Notes for forks

- A step that builds on the stack must check `stackDecision()`
  (`lib/adr-status.js`), not an agent's reading of ADR-001.
- Kickoff prompts live in `lib/kickoff-prompts.js`. Any new kickoff prompt that
  reads `docs/inputs/` should carry `inputsGuide()` and
  `DEFERRED_DECISIONS_RULE`.

---

## 2026-11-08 — An agent with a background monitor is no longer reported as waiting

### Fixed

- **An agent working in the background was reported as waiting for input.** The
  stall check recognised background work only when Claude Code's status line
  listed shells alone. When it listed a monitor too, as in
  "1 shell, 1 monitor still running", or a monitor alone, the check missed it and
  flagged an agent at its prompt as waiting. Monitors now count the same as
  shells. A question the agent asks while background work runs is still flagged.

### Upgrade steps

**In Build Studio** — run `node inject-resources.js --sync-only` in
`packages/desktop`, then restart the Electron app.

**In each managed project** — nothing to do.

---

## 2026-11-07 — Ending a session that ignores /exit no longer leaves Draft blocked

### Fixed

- **A drafting session could not be ended, and Draft stayed blocked.** End sent
  the CLI's `/exit` and stopped there. A CLI can sit on a screen where `/exit` is
  just text. In the case that prompted this, Codex showed "This conversation is
  open in another app — press R", which answers only esc, ctrl+c or q, because
  the same conversation was open in the Codex app. The agent outlived End, so
  the project looked as if a draft were still running, and Draft could not be
  clicked. Ending now escalates until the agent is gone:
  1. `/exit` first, so the CLI saves its session;
  2. then Escape and two ctrl+c, if it is still running after 8 seconds;
  3. then the window closes, 4 seconds later.

  The same applies to the kickoff and onboarding interview and the reconcile
  sessions.

### Upgrade steps

**In Build Studio** — sync the project-server and restart the app:

```bash
cd packages/desktop && node inject-resources.js --sync-only
```

**In each managed project** — nothing to do.

---

## 2026-11-03 — Owner sessions on Codex no longer point at a question card that is not there

### Fixed

- **On Codex or OpenCode, the owner sessions referred to a "question card".**
  The sessions are the kickoff and onboarding interview, drafting, Create story,
  and the reconcile interview and decisions. They ended a question with
  "Options are in the question card", but only Claude Code has a question tool.
  The options were in the terminal above, as plain text, and nothing said how
  to answer. Without a question tool the skills now:
  - number the options in the same message, the recommended one first;
  - end with "Reply with a number, or in your own words";
  - never mention a card.
- **A reconcile left its document branch behind.** After the merge,
  `reconcile/<id>-docs` was kept, because the delete checked against the
  project checkout instead of the integration branch it had been merged into.
  It is now deleted once merged.
- **A merged reconcile track still showed "Verify and merge" as pending.** The
  step is now marked done when the merge lands.

The first reconcile ran end to end on a real branch: App Store panels, icon and
preview built in Codex. It went through intake, interview, integration, align,
a Light-tier review, decisions, apply, and verification in the slot. The source's
history stayed out, the kept-out drafts are absent, and the videos are in LFS.
These two defects and the question-card wording were all it turned up.

### Upgrade steps

**In Build Studio** — the skills need nothing. The two reconcile fixes are
project-server code. Sync them and restart the app when convenient:

```bash
cd packages/desktop && node inject-resources.js --sync-only
```

**In each managed project** — optional. Projects keep their own copies of the
skills. To take the fix, copy over a project's copies:

```bash
cp -R templates/default/.claude/skills/{owner_interview,draft_prd,create_story,reconcile_interview,reconcile_decisions} <project>/.claude/skills/
```

---

## 2026-11-02 — Reconcile: bring work built outside Build Studio home

### Added

- **Project → Reconcile, a workflow for work built outside Build Studio**
  (plan: `docs/plans/reconciliation-workflow.md`). Use it for a branch iterated
  freely in Codex, Claude or a chat app, for example a new UI. It is reviewed
  and integrated like any other change, not merged as it is. Point the new
  Reconcile tab at the clone or worktree and its branch. The track runs beside
  the project's workflow slot, so ordinary runs continue while it waits on you;
  only its final verification and merge take the slot. The steps:
  1. intake;
  2. your intent interview;
  3. the integration branch;
  4. align;
  5. role review;
  6. your decisions;
  7. apply;
  8. verify and merge.

  The pieces:
  - `POST /api/reconcile/start` takes a clone or worktree (or a ref in the
    project). It runs the intake, files the reconcile record at the top of the
    backlog, and keeps the track's state, its intake report and later its reviews
    in `tmp/reconcile/<record-id>/`, which every project already ignores.
  - `GET /api/reconcile`, `GET /api/reconcile/:id` and
    `POST /api/reconcile/:id/cancel`.
  - **The two interactive steps,** the intent interview and the owner's review
    decisions (`POST /api/reconcile/:id/session/:step`, with launch, end or
    finish). Each runs as a resumable session in its own tmux window, as the
    kickoff interview does, and the embedded terminal can attach to it. Finish
    commits what the session wrote and moves the track on.
  - **A new template skill, `reconcile_decisions`.** The PM verifies each
    blocking finding against the code before presenting it, asks the owner one
    question at a time, bundles the clear fixes into one approval, and records
    every decision in the record.
  - **`reconcile_interview`** now writes what stays out into a machine-readable
    `reconcile-keep-out` block in the record, which the integration reads.
  - **`POST /api/reconcile/:id/items`** files a backlog item on the track's
    integration branch, with an id that clears both the branch's and the
    project's.
  - **The integration step** (`POST /api/reconcile/:id/integrate`, with run,
    continue or abort) builds `reconcile/<record-id>` in its own worktree. The
    project checkout is never switched. The steps:
    - Ids that both sides allocated are renumbered on the incoming side, as a
      commit of their own.
    - The source comes in as one import commit, without its history.
    - What the record keeps out is restored to the target's version.
    - Design sources go through LFS.
    - A conflict stops the step with the conflicting paths until they are
      resolved.
  - **The agent steps** (`POST /api/reconcile/:id/step/:step`, with launch or
    complete) launch through the workflow engine's own agent launcher and report
    to `POST /api/reconcile/:id/feedback`:
    - **align:** the builder makes the imported code meet the approved criteria,
      and the PM copies the criteria verbatim into the PRDs.
    - **team_review:** the review roster follows the risk tier. Each reviewer
      writes a review file, checks removals first, and QA compares a failure
      against the commit before.
    - **apply:** the owner's decided fixes, and the document updates.

    Document agents work on a parallel branch, which is merged back when every
    agent has reported, so two writers never share a worktree.
  - **A new workflow type, `reconcile`, verifies and merges a ready track** in
    the project's workflow slot. `POST /api/workflow/start` with
    `type: reconcile` and the record id as `input` takes over the track's branch
    in the main checkout. It then runs execution's own steps:
    1. `qa_validation`;
    2. `security_audit`, in the Sensitive tier only;
    3. `merge_to_main`, with the hygiene and LLM-test gates;
    4. `capture_learnings`;
    5. `owner_checks`.

    Fix rounds return to the step that sent them. After the merge, the record is
    Done and the track's id floor is lifted. Cancelling the run hands the branch
    back to the track instead of deleting it.
  - **The Reconcile tab** under Project lists the tracks. It has a start form
    (source path and branch, or a ref, plus an optional brief) that shows the
    list of uncommitted files when the source is not committed. For each step
    it shows:
    - the embedded terminal for the two sessions;
    - the conflict list with Continue and Abort for the integration;
    - each agent with its terminal and report;
    - the role reviews with their verdicts;
    - **Start verification** once the track is ready.
  - A project onboarded before these skills existed gets `reconcile_interview`
    and `reconcile_decisions` when its first track starts, committed with the
    record. A project's own edited copy is left alone.

### Changed

- **The `draft_prd`, `owner_interview` and `reconcile_interview` skills no longer
  ask the owner to approve text the owner cannot see.** A question card covers the
  messages above it, so "approve O1–O5 as written above" asked about text that was
  out of sight, named only by ids. Now each question stands on its own:
  - no "as above" and no bare ids;
  - drafted criteria or copy go in full into the approve option's preview, or
    into the same message when there is no question tool;
  - more than about six items become two questions.

  In `reconcile_interview`, a draft is also written into the reconcile record
  first, marked "not yet approved", and the question says where.
- **New backlog ids skip the ids an open reconcile's branch allocated.** While a
  reconcile track is open, the next id for an item filed in the project (by the
  backlog API, a workflow or the support inbox) is above the highest id the
  incoming branch gave its own items. Before, the next item filed collided with
  the first item that came home. With no open track, nothing changes.

### Known issues

- **A reconcile track's agents are not watched by the overseer.** The overseer
  watches the workflow slot only, so a track agent that dies or stalls is not
  noticed or nudged automatically. The Reconcile tab shows each agent's status
  and terminal. From there, Relaunch agents, or Close step by hand when the work
  is done but the report never came.
- **The workflow has not run end to end yet.** Each step is tested on its own,
  over real git repositories with the agent launcher faked. The first real run
  is the next externally built branch.

### Upgrade steps

**In Build Studio** — rebuild the hub and run the full inject, then restart the
app. The project-servers pick up the new API on restart. `main.js` is
unchanged, so no repackage is needed:

```bash
cd packages/hub && npx next build
```

```bash
cd packages/desktop && node inject-resources.js
```

**In each managed project** — nothing required. The reconcile skills are copied
in when a project's first track starts. The changed `draft_prd` and
`owner_interview` are optional: projects keep their own copies, which may have
been edited. To take them, copy over a project's copies:

```bash
cp -R templates/default/.claude/skills/draft_prd templates/default/.claude/skills/owner_interview <project>/.claude/skills/
```

---

## 2026-11-01 — A build that leaves its work uncommitted is sent back before QA, projects start after a crash, Electron 45, and an intake for work built elsewhere

### Added

- **An intake for work built outside Build Studio**, the first part of a planned
  reconcile workflow (`docs/plans/reconciliation-workflow.md`). The plan covers
  a branch iterated freely in another tool, such as a new UI built in a chat
  app, then brought home and reviewed like any other change.
  - `packages/project-server/lib/reconcile-intake.js` takes a branch or commit,
    from the project's repo or from another clone or worktree. It runs by hand
    for now.
    - It refuses a source with uncommitted or untracked files and lists them.
    - Otherwise it pins the source commit in the project's repo on
      `refs/build-studio/reconcile/<id>/source` and reports the merge-base and
      a dry-run merge.
    - It also reports every changed file with its class, a suggested risk tier
      (Light, Standard or Sensitive) with what triggered it, binaries and large
      files, and the backlog and PRD ids the branch allocated that the project
      has also used since.
    - It writes nothing but the pin and the fetched commits, never in the source
      checkout.
  - A template skill, `reconcile_interview`. The PM agrees with the owner what
    the outside work was meant to do, keeping the branch's own documents apart
    as claims. It records what comes home and the approved acceptance criteria
    in a reconcile backlog item. The criteria come from the owner's answers,
    never from the code.

### Fixed

- **A project could stay stopped after a crash or reboot, and Stop could
  signal an unrelated process.** Build Studio keeps each project-server's PID
  in `~/.build-studio/pids/`. After a reboot macOS can hand that number to
  another process, and Build Studio took the project for running: its server
  never started, the hub showed "Failed to fetch", and Stop would have sent
  SIGTERM to whatever now held the PID (once, the Photos library service). A
  PID now counts only when its process is running `project-server/index.js`.
- **The CI runtime notice reported renamed jobs' steps as new.** After a CI
  job was renamed, every step in it showed as growing from nothing, e.g.
  "+7 min Run npm run test:e2e (0s → 7 min)" when the step had grown by two
  minutes. A step whose job is missing from the older runs is now compared
  with the same step name in the jobs that no longer exist.
- **The desktop app logged a React error on every load.** The hub's renderer
  console showed "Minified React error #418" each time a page opened in the
  desktop app. Nothing on screen was wrong, and a plain browser logged nothing.
  The REC button in the status bar was drawn differently by the server and by
  the first render in the app. Now it appears only after the page has loaded.

### Security

- **Next.js 16.2 → 16.4.3 and a lockfile refresh**, clearing the critical
  Dependabot alerts. Next.js 16.2 had unauthenticated remote code execution
  bugs in its image optimisation endpoint, which every Next server exposes.
  The hub only listens on `127.0.0.1`, but any web page open in a browser can
  send requests to localhost. The refresh also brings Express 4.22.3 (with
  `proxy-addr` 2.0.8 and `qs` 6.16.2) and patched transitive packages:
  `fast-uri`, `undici`, `@xmldom/xmldom`, `js-yaml`, `nanoid` and others.
  No `package.json` range changed.

### Known issues

- `http-cache-semantics` has no fixed release. It reaches the repo only
  through electron-builder's Electron downloader at build time and is not in
  the installed app. (`extract-zip`, the other one, left with Electron 39.)
- `npm audit` also reports `minimatch` in the build and lint tooling
  (electron-builder, ESLint). Fixing it needs major-version bumps of those
  tools.

### Changed

- **The desktop app now runs on Electron 45.2.1 (was 39.8.10).** Electron 39
  gets no more fixes, and its open advisories (popups escaping the sandbox,
  `<webview>` workers getting Node, cross-origin reads through `file:`/HTTP
  protocol handlers, permission requests attributed to the wrong origin,
  SameSite cookies on windows opened from links) are fixed only in 41.10.6+
  and 42.11.9+. `npm audit` no longer lists Electron. The window, the
  Demos recorder bridge, project start, external links and notifications work
  as before.
  - **macOS 13 (Ventura) or later is now required.** Electron 44 dropped
    macOS 12.
  - **Notifications need a code-signed app.** macOS notifications now go
    through `UNNotification`, which refuses unsigned apps. The packaging step
    already signs the bundle (with an Apple Development identity from your
    keychain if there is one, ad-hoc otherwise). Verified with an Apple
    Development identity; with only an ad-hoc signature, CI failure
    notifications may not appear.
  - **`npm install` no longer downloads the Electron binary.** `npm start` /
    `npm run dev` in `packages/desktop` fetch it on first run, so the first
    run needs network access. `npm run build` is unaffected: electron-builder
    downloads its own copy.
- **Task execution now checks for uncommitted source changes before handing
  over to QA** (bug-fix runs) or the merge for review (execution runs). QA's
  test scoping and the review read the run branch's commits, so a fix left in
  the working tree looked like no change at all. In one bug-fix run QA was told
  to skip the iOS suite, ran it anyway on the uncommitted files for two hours,
  and the review then failed the run for an uncommitted fix.
  - The last task's builder is relaunched once, with the list of uncommitted
    files and an instruction to commit them rather than redo the task.
  - If files are still uncommitted after that, the task stops as an error that
    names them. Commit them, or remove what does not belong, then click
    Relaunch on the task.
  - Changes under `docs/` don't count: workflow docs and QA evidence change in
    every run, and the merge commits them itself.

### Upgrade steps

**In Build Studio** — install the refreshed dependencies, then a full
repackage and reinstall. The Electron upgrade replaces the app's runtime, and
the PID fix is in `@build-studio/shared`, whose copy the app's main process
loads from `app.asar`. Inject reaches neither. The build also rebuilds the hub
and runs the full inject, which ships the React error fix:

```bash
npm install
```

```bash
cd packages/desktop && npm run build
```

Then quit the app and replace it:

```bash
rm -rf "/Applications/Build Studio.app"
cp -R "packages/desktop/dist/mac-arm64/Build Studio.app" /Applications/
```

**In each managed project** — nothing required. The `reconcile_interview`
skill reaches projects at onboarding. To use it by hand in a project onboarded
earlier, copy it in:

```bash
cp -R templates/default/.claude/skills/reconcile_interview <project>/.claude/skills/
```

---

## 2026-10-31 — Keep watching a CI runtime notice

### Added

- **Keep watching**, a third button on the CI runtime notice in the CI/CD tab,
  between Start a maintenance pass and Accept the new size. It is for growth
  you have seen and don't want to act on yet. The notice and its Monitor row
  go quiet, but the baseline stays where it was, unlike Accept. The table
  under the notice still shows the workflow as over budget, marked
  "watching".
  - The notice comes back when a run grows another 10%, and at least 2
    minutes, past the size you saw. It then says how much it grew since you
    chose to keep watching.
  - If CI comes back within budget, the watch ends. A later breach is announced
    as new.
  - Accept, or a maintenance pass reaching Implemented, ends the watch along
    with the old baseline.
  - The choice is kept on this machine, in
    `~/.build-studio/ci-runtime/<repo>.json`, like Accept.

### Upgrade steps

**In Build Studio** — rebuild the hub, run the full inject, and restart the
app:

```bash
cd packages/hub && npx next build
cd packages/desktop && node inject-resources.js
```

**In each managed project** — nothing to do.

### Notes for forks

- A watch is tied to the over-budget episode it was made in (the flag's
  `since.id`), and is applied after the replay, in `applyWatch()`. Keep it out
  of `evaluateBudget()`: the replay stays a pure function of the runs and the
  marker, and a watch only decides whether the notice shows.

---

## 2026-10-30 — The CI runtime Monitor row opens the CI/CD tab, and a maintenance pass can file its item

### Fixed

- **A CI maintenance pass could not file its backlog item.** The analysis ran
  to the end and then failed with *"could not file the backlog item: a
  release, or an item to place it after or before, is required"*. The item now
  goes to the top of the backlog, before the first item of the first release
  (or into a new "Maintenance" release when the backlog is empty). Drag it
  elsewhere if you like.
- **Retrying a pass whose filing failed no longer reruns the analysis.** If the
  agent's result is still on disk, Start a maintenance pass files that result
  straight away instead of starting another agent run of up to 40 minutes.

### Changed

- **The Monitor row for a CI runtime notice now opens the project's CI/CD
  tab**, where the notice's two actions (Start a maintenance pass, Accept the
  new size) are. It used to open the latest run on GitHub, which shows the
  numbers but offers nothing to act on. Other Monitor rows still link to
  GitHub as before.

### Upgrade steps

**In Build Studio** — rebuild the hub, run the full inject, and restart the
app:

```bash
cd packages/hub && npx next build
cd packages/desktop && node inject-resources.js
```

**In each managed project** — nothing to do.

### Notes for forks

- A Monitor row can carry `open: { fn, tab, label }`, which the row renders as
  a link to `/projects/<name>?fn=<fn>&tab=<tab>`. The project dashboard applies
  those two query parameters once on arrival and then removes them from the
  URL, so the remembered per-project view is not overridden on a reload.

---

## 2026-10-27 — Agents' E2E runs follow the ports the workflow's dev servers really use, and CI runtime drift gets a notice

### Added

- **A notice when a CI workflow's runtime drifts.** For projects with
  `deployment.repo` set, Build Studio now records the runner time of every
  successful push to the default branch, per CI workflow. Runner time is the
  sum of the jobs' own durations, so time spent queued is not counted. When a
  run takes more than 10% longer than the median of the up to ten runs before
  it, and at least two minutes longer, the CI/CD tab shows a notice under the
  CI light. The notice gives the old and new runner time, the push it started
  with, and the steps that grew most. The Monitor tab shows it as a
  low-severity row. A table under the notice lists each workflow's median and
  latest runner time.
  - The history is seeded from GitHub (the last 12 successful runs per
    workflow), so a suite that has already grown can be flagged on the first
    day.
  - The notice stays while runs are still over the baseline they were
    measured against, even after the rolling median catches up. It clears
    itself when a run is back within budget.
  - **Accept the new size** on the notice starts a new baseline from the
    flagged run, for growth that was intended.
  - **Start a maintenance pass** on the notice runs one analysis agent. It
    reads the CI timings, the workflow file, and the gates and tests the
    expensive steps run, along with where they came from. It changes nothing
    in the project. Its proposals (what to merge, cut, scope down or move to
    a scheduled run, each naming the test that still covers the acceptance
    criterion) are filed as a backlog **Task** and committed. Click **Draft**
    on it, and the PM writes the PRD with you. It then runs the normal
    review, build and QA. When the item reaches Implemented, the runtime
    baseline restarts for every workflow. One pass runs at a time, and the
    notice shows its progress. The analysis may run up to 40 minutes and
    uses the project's one-shot agent slot, so a CI investigation cannot run
    at the same time. Design: `docs/plans/test-suite-drift.md`.
  - Thresholds are set per project under `deployment.ci_runtime_budget`
    (`threshold`, `window`, `min_runs`, `min_excess_seconds`), and
    `ci_runtime_budget: false` turns the check off. Timings and baselines
    are kept in `~/.build-studio/ci-runtime/<owner>__<repo>.json`, not in the
    project. Cost: one `gh run list` per active workflow every 30 minutes,
    and one `gh run view` per new run.

### Changed

- **Agents are told to extend suite-wide checks instead of adding new
  ones.** Builders and the test writer must look for an existing gate,
  performance, Lighthouse/accessibility audit or snapshot sweep that covers
  the surface before adding one, and must explain in their report when they
  add one anyway. Code reviewers, the final reviewer and PRD reviewers now
  raise a duplicate suite-wide check or CI step as a **MEDIUM** finding
  naming the check to extend. Under strict review, a MEDIUM sends the round
  back like any other. This came from a site whose CI had grown to two to
  three hours because each PRD added its own gate.

- **Agents get the dev-server URLs in their shell.** When a workflow run has
  started dev servers (from `dev_commands`), every agent it launches after that
  has `E2E_BASE_URL=http://localhost:<frontend port>` and
  `BACKEND_URL=http://127.0.0.1:<backend port>` exported, and keeps them when
  it is resumed after a crash, a lost session or a usage limit. An E2E suite
  that reads them follows the run's own ports instead of hitting whatever
  holds the project's default port. Before, another project's dev server on the
  default port could make a whole suite fail with phantom 404s. When the
  workflow started no dev server, nothing is exported and the project's own
  defaults apply.
  - Dev servers are started when QA validation begins, so QA and the fix
    rounds after it get these variables. The builder in task execution runs
    before any dev server exists and does not: its E2E runs still use the
    project's own defaults.
  - Which server is the frontend: one named `frontend`, or one marked
    `role: frontend` in `dev_commands`. A project with a single dev server
    under another name (`web`, say) gets it as the frontend. With several
    servers and none named or marked, nothing is guessed: add `role`. The
    backend is the one named `backend` or marked `role: backend`. The QA
    prompt's port list uses the same rule.
  - `BACKEND_URL` replaces any value the agent's shell would have inherited
    from the environment Build Studio runs in.
  - The backend URL uses `127.0.0.1` rather than `localhost`, because
    Playwright's request API resolves `localhost` to `::1` and a server bound
    to `127.0.0.1` refuses that. The QA prompt now gives the same address.
- **Workflows in different projects no longer take each other's dev-server
  ports.** Every project's dev servers used to run on the configured port
  plus 100, so two projects with the same default (Vite's 5173) shared 5273.
  When the second reached QA it killed whatever held 5273, which was the first
  project's server, and the first project's tests then ran against the other
  app. Now a run uses its configured port + 100 when that is free, otherwise
  the next free port, and keeps the same ports through its later QA rounds.
  It kills only the ports it started itself. Runs started in the same few
  seconds are kept apart by `~/.build-studio/dev-port-claims.json`; a claim
  lapses after ten minutes unless its port is still in use, so nothing needs
  cleaning up after a crash. The server log says when a port was taken and
  which one the run used instead.
- **Vite dev servers started by a workflow fail instead of drifting.** They now
  get `--strictPort`. If the assigned worktree port is taken, the server exits
  with `EADDRINUSE` instead of quietly binding the next free port, which would
  have left `E2E_BASE_URL` pointing at a port nothing of yours serves.
- **PRD re-reviews (round 2 and later) show only what still needs fixing.**
  Each reviewer used to list every earlier finding of its own with its
  verdict, for example "MEDIUM: keyboard users cannot scroll the table —
  CLOSED", so a clean round looked like it still had open mediums. Reviewers
  still check each earlier finding, but the report now gives only a count,
  `**Prior findings:** 5 checked, 5 closed`. **Findings** lists only what is
  not closed, has regressed, or is wrong in the changed text. The Blocking /
  Medium / Low counts, which strict auto-advance reads, mean the same as
  before.

### Upgrade steps

**In Build Studio** — the CI/CD tab changed, so a hub rebuild and full inject:
`cd packages/hub && npx next build`, then
`cd packages/desktop && node inject-resources.js`, then restart the app and
any running project-servers.

**In each managed project** — nothing required for the runtime notice: it
reads GitHub with the `gh` credential the CI light already uses. To turn it
off for a project, set `ci_runtime_budget: false` under `deployment`. To
benefit from the dev-server URLs, read
`E2E_BASE_URL` for the E2E runner's `baseURL` and `BACKEND_URL` for direct
backend calls in tests, with your usual defaults as the fallback. A project
with two or more dev servers, none of them named `frontend`, should mark the
one the browser tests open with `role: frontend` in `dev_commands`.

### Notes for forks

- Pick dev-server ports with `allocateDevPorts` (`lib/dev-ports.js`) and kill
  only ports recorded in `wf.devServerPorts`. Killing by "configured port +
  offset" is what took down other projects' servers.
- The QA prompt and the agents' exported variables both come from
  `devServerUrls`; keep a single source so they name the same servers.
- The runtime budget is derived by replaying the runs since the last
  baseline marker (`evaluateBudget` in `lib/ci-runtime.js`), not stored as a
  flag. Keep it that way, so a notice can never outlive its cause. A flag
  keeps the baseline it opened with: judging later runs against the rolling
  median would quietly drop a suite that grew and stayed grown.
- The suite-growth rule's wording lives in `lib/suite-guardrail.js`, one
  variant per kind of agent. Add new prompts through it, not with a copy.
- The maintenance pass's agent only writes a result file, and the server
  files the backlog item (`lib/ci-maintenance.js`). The pass's state sits
  beside the runtime store, in `<owner>__<repo>.maintenance.json`, and is
  what restarts the baseline when the item is implemented. An item filed by
  hand does not restart it.

---

## 2026-10-25 — The decision layer's shadow mode reaches every judgement about agent text

### Added

- **Three more decision points in shadow mode**, beside the existing
  `gate_blocked` one (see `docs/plans/calibrated-decisions-over-agent-text.md`).
  Each asks the decision model the question a pattern already answers, logs
  both answers to `~/.build-studio/decisions/shadow.jsonl` with a new `point`
  value, and acts on nothing:
  - `agent_pane`: what an agent's terminal shows (working, waiting at a
    question, usage limit, login expired, idle at its prompt, exited to a
    shell), beside the usage-limit, dead-process and stalled-agent patterns.
    Asked when a limit is first seen, when the stalled verdict changes, when
    the idle timeout fires and when a process is found dead.
  - `report_final`: whether what an agent said last is its final report or a
    progress note, beside the check that decides whether Recover is offered.
  - `builder_role`: which execution role a PRD's header names, once per
    execution run.
- **Relaunch a single agent of a step.** A failed or stuck agent in a step
  such as the PRD review now has its own **↺ Relaunch** button on its card. It
  starts that agent again from the instruction it was launched with, and the
  step's other agents keep their reports. Until now the only way was
  **Relaunch step**, which redid every agent, including reviewers that had
  already reported. It is also `POST /api/workflow/advance` with
  `{"action":"relaunch_agent","role":"QA"}` (add `"window"` when two agents
  share a role). Task-execution agents keep their per-task Relaunch. An
  agent whose report Build Studio reconstructed from git (after **Recover** on
  an agent that exited without reporting) can be relaunched too: that report
  is not the agent's verdict, and QA's gate refuses one with no test results.
  Relaunching QA this way keeps the finished server-run suite and its results,
  where **Relaunch step** would run the suite again.

### Changed

- **With decisions enabled, more agent text goes to the decision provider.**
  Until now only verification reports were sent. Now also the last 40 rows of
  an agent's terminal at the events above, an agent's last message when it is
  found finished-but-unreported or times out, and a PRD's header block when an
  execution run starts. All of it goes to the same recipient (OpenRouter), and
  each is also stored in the local shadow log, as reports already were. Nothing
  changes with decisions off (the default), and a project still opts out with
  `decisions: { enabled: false }`.
- **A run interrupted by a machine restart or power loss now carries on by
  itself.** When a workflow's tmux session is gone, each Claude agent that was
  running is resumed in a new window with its conversation intact
  (`claude --resume`), told to check what it was doing when it was cut off,
  and continues the task. Until now every such agent halted with "Session
  lost … Relaunch the step", and a relaunch started it over from its first
  prompt. This shares the two-attempt cap of the existing dead-process resume,
  so an agent that keeps dying still halts. Codex and OpenCode agents, and
  agents whose worktree is gone, halt as before. It happens when the
  project-server starts and on its 30-second watchdog tick, so an agent
  already marked "Session lost" before this update is not resumed: relaunch
  it as before.
- **A Codex agent that gives up on a rate limit is retried, not halted.** When
  the provider answers 429 and Codex exits with `exceeded retry limit, last
  status: 429 Too Many Requests`, the agent now waits on the limit like on a
  usage limit and is relaunched into the same conversation after 5, 15 and 30
  minutes, then hourly until it gets through. The run's banner says "waiting
  on a rate limit" and when the next try is. Until now the agent was reported
  as "Process exited … cannot be continued in place" after 15 minutes and
  needed a relaunch by hand. A Codex retry still in progress does not count;
  only its final give-up line does.
- **`qa_validation.scope: new-uitests` now narrows a modified UI test file to
  the tests that reach the change.** It used to run every UI test class the
  branch added or modified, a whole class at a time, so a small edit in a large
  class ran all of it. On one iOS project a one-string copy change in a helper
  of a 24-test help-flow class, used by only two of its tests, cost 44 minutes
  in the builder and 44 again in QA. Now a test file the branch adds still
  runs in full. In a file it modifies, the changed lines are traced through
  that file's functions to the tests that call them, and only those run, for
  example `-only-testing:AppUITests/HelpFlowUITests/testF01_SettingUp_EN`.
  The whole class still runs when a change cannot be traced: one outside any
  function (a stored property, the class declaration), one in `setUp`,
  `tearDown`, an `init`, an override or a static function, or one no test in
  the file calls. QA's server-run suite and the builder use the same code, so
  they cover the same tests. The builder gets it as a command,
  `node "$BUILD_STUDIO_UITEST_SCOPE" main`, which prints the `-only-testing`
  flags and, on stderr, why each file runs what it runs.

### Fixed

- **A resumed agent is no longer told its work "looks complete" the moment it
  wakes.** `claude --resume` reprints the earlier conversation, and the
  forgot-feedback reminder read an old turn's "✻ Worked for …" line as the
  agent having stopped without reporting. Now only a turn with nothing after
  it counts, and an agent is left alone for three minutes after a resume. This
  affected the dead-process resume too, not only the new session resume.
- **Draft works again after its Claude conversation was deleted.** Deleting a
  session in the Claude desktop app deletes its file on disk, and so does
  Claude's own retention (`cleanupPeriodDays`). Draft and Create story kept
  resuming the deleted conversation: the terminal showed "No conversation
  found with session ID …" and returned to the shell, every time. Now a
  drafting session whose conversation is gone starts a fresh one. The context
  of the old conversation is lost either way.

### Upgrade steps

**In Build Studio** — the hub changed too (the per-agent Relaunch button and
the rate-limit banner), so rebuild it and do a full inject:

```bash
cd packages/hub && npx next build
cd packages/desktop && node inject-resources.js
```

Then restart the Build Studio app. A builder already running keeps the
whole-class instructions it was launched with; the narrower scope reaches
builders started after the restart, and QA runs started after it.

**In each managed project** — nothing to do.

### Notes for forks

- The UI test selection lives in `lib/uitest-scope.js`, and both the QA suite
  and the builder's `BUILD_STUDIO_UITEST_SCOPE` command
  (`lib/uitest-scope-cli.js`) call `computeUiTestScope`. Keep it that way: a
  builder and QA that pick their tests separately end up covering different
  tests. When in doubt the selection must widen to the class, never narrow to
  nothing.

---

## 2026-10-23 — tmux can no longer crash when Build Studio closes a window

### Fixed

- **tmux still crashed now and then, taking every agent, drafting session and
  Build Studio terminal with it.** The 2026-09-28 fix made this rarer, not
  impossible: the same tmux 3.6a segfault came back four times (10-16, -19,
  -20, -23), each time killing every run in progress on every project. The
  trigger is now pinned down and reproduced. tmux crashes when `kill-window`
  removes the last window of a session that a `view-*` terminal session is
  grouped with, because tmux visits sessions by name and `view-` sorts before
  `wf-`. (Earlier attempts to reproduce it used a base name that sorts first,
  which is why they did not crash.) The 09-28 fix removed those views first,
  but its listing of them never saw a group in the project-server (see the
  locale entry below), and a listing tmux was slow to answer (each call has a
  5-second limit) was also read as "nothing grouped", so the kill went ahead.
  Build Studio now never uses `kill-window` on a session's last window:
  it closes the session with `kill-session`, which cannot crash. When tmux
  does not answer at all, nothing is killed and the project-server log says
  `[tmux] not killing …`. Leftover views are cleaned up even after their
  session has gone.
- **Build Studio could not see its own tmux session groups, and from this
  release could not close windows either.** The project-server is started by
  the desktop app with no locale, and a tmux client outside UTF-8 prints the
  tab in a listing format as `_`. The listings that find a session's grouped
  views and a session's windows split on tabs, so they found nothing: since
  09-28 no view was released before a kill, and with this release's first
  fixes a window to close was never found. Draft then failed with "the earlier
  "draft" window … could not be closed", agents' windows were left open after
  their step, and a second window of the same name could open beside the old
  one. Those listings now run tmux with `-u`. The tests passed throughout
  because they ran in a UTF-8 shell; they now run tmux without a locale.
- **A window could be closed by a near-miss of its name.** tmux matches
  window names by prefix as a fallback, so once `qa-validate` had gone,
  closing it could close `qa-validate-r2`. Windows are now matched exactly.
- **After a tmux crash, an agent's live terminal showed a bare shell instead of
  the agent, even after a relaunch.** Opening the terminal while the agent's
  session was gone made tmux start a new group holding a shell (and a new tmux
  server, if none was running), and the project-server kept reusing that
  terminal after the run was relaunched under the same session name. Opening a
  terminal for a session that no longer exists now says so instead, and a
  relaunched session gets a fresh terminal.
- **Starting a draft could leave the finished draft's window open beside the
  new one, and the hub then showed the old one.** If closing the old window
  failed (it happened under load, and the failure went unlogged), the old
  window and the hub's view of it stayed. tmux reuses a session group by name,
  so the next terminal joined that old group and showed the finished draft's
  bare shell, while the new draft ran unseen in a second window of the same
  name. Leftover views are now removed before a session of that name is created
  and before a terminal is attached, so the old window cannot come back.
- **"Could not be closed" pointed at a log line that did not exist.** When
  every kill came back as "already gone" while the window was plainly still
  there (seen under load, during a review run), nothing was logged, so the
  error's "the [tmux] warning in the server log says why" led nowhere. The
  error now carries tmux's answers itself, and logs them.
- **Opening a terminal again could close the one just opened.** When a cached
  terminal was replaced, the old one's exit closed whichever terminal was then
  on file under that agent, which was the new one.

### Changed

- **A window that cannot be closed now stops the launch, instead of a second
  window opening beside it.** This applies to every agent launch and draft
  start that reuses a window name. Before, the duplicate opened silently: two
  agents ran, and the hub and the Log button picked one of them. Now the launch
  fails with "the earlier … window … could not be closed (tmux answered: …)",
  naming each tmux call that failed and what tmux said. The same line goes to
  the project-server log as a `[tmux]` warning. Other failures on the close
  path are logged too, except "already gone", which is the normal answer when
  a window closed on its own.

### Upgrade steps

**In Build Studio** — project-server only:

```bash
cd packages/desktop && node inject-resources.js --sync-only
```

Then restart the project-servers.

Optionally, upgrade tmux to 3.8 (`brew upgrade tmux`), which carries the
upstream fix for the crash itself (issue 5620; not yet run under Build
Studio). The running tmux server keeps the old version until it next starts,
which only happens once every tmux session has ended or after a reboot.
Ending them all ends every running agent.

**In each managed project** — nothing to do.

---

## 2026-10-17 — Owner checks can wait for later; test-only branches run only their tests

### Added

- **Save a run's owner checks for later.** The owner checks step at the end of
  an execution or bugfix run now has three buttons: **Done** (you ran them),
  **Save for later**, and **Skip**. All three complete the run as Done did.
  Save for later also keeps the checks on the **Queue** tab, in a new
  "Manual checks for later" list at the bottom: one row per story or task,
  expanding to the same checks the run showed, with **Done** and **Skip** to
  take a row off the list. The end of a run is often the wrong moment for a
  manual check; this lets them pile up until a good one, such as before a
  release. A second run for the same item adds its new checks to that item's
  row. Nothing is gated on the list: moving an item to Done in the backlog
  works whatever it holds. The list lives in
  `.build-studio/saved-owner-checks.json`, local and gitignored (the rule is
  added and committed the first time something is saved). The project
  overview carries it as `queue.savedChecks`.

### Fixed

- **A "Ready to launch" button showed at the owner checks step.** The step
  launches nothing and the button did nothing; it is gone.
- **Running the test suite wrote into your real Build Studio and Claude Code
  files.** Tests that drive a workflow to completion ran learnings
  maintenance against `~/.build-studio/learnings`; tests that deliver a QA
  report made a real decision-layer call with your OpenRouter key and logged
  the fixture run to `~/.build-studio/decisions/shadow.jsonl`; and every
  fixture repo a test created was added to `~/.claude.json` as a trusted
  folder (one machine had 4,700 such entries). A test process now gets an
  empty home of its own, removed when it exits, so none of this reaches your
  files and no test reads your hub config or spends on your key. The new
  `BUILD_STUDIO_HOME` environment variable points Build Studio at another
  home folder; normal use is unchanged.

### Changed

- **With `qa_validation.scope: new-uitests`, a branch that changes only test
  code no longer runs the whole unit-test target.** A story that only added
  tests (evidence captures, a parity test) still sat through every unit test
  in QA: on one project, 8 of the step's 11 minutes, re-running thousands of
  tests against app code nobody had touched. QA now runs just the test classes
  the branch adds or modifies, unit and UI alike. xcodebuild still builds every
  test target, so a test that no longer compiles still fails. "Test-only" is
  strict: every changed file under the app folder must be a Swift file in a
  test target that declares a test class (or is deleted), and every line the
  branch changes in `project.pbxproj` must name one of those files. Any app
  source, shared test helper, test resource, scheme or build-setting change
  runs the full unit target as before. Projects on `scope: full` are
  unchanged.

### Upgrade steps

**In Build Studio:** rebuild the hub, run the full inject, restart the app.

**On a machine where you ran the tests before this change (optional):** the
old runs may have left fixture entries behind. In `~/.claude.json`, project
entries whose path is a temp folder (`/var/folders/…/T/…`, `/tmp/…`) are test
leftovers; remove them only while no Claude Code session is open, since it
rewrites that file. In `~/.build-studio/decisions/shadow.jsonl`, lines whose
`project` is a fixture name such as `lean-fixture` are not real runs.

**In each managed project:** nothing to do. The first Save for later adds
`.build-studio/saved-owner-checks.json` to the project's `.gitignore` and
commits that one line.

## 2026-10-12 — An agent's question no longer disappears when you open its terminal

### Added

- **QA can run only the JS tests a branch can affect:**
  `qa_validation.js_scope: changed`. QA used to run a project's whole JS suite
  (`npm test`) on every story, so a one-file web change could sit in QA for 40
  minutes repeating what CI runs on the pull request anyway. With the setting,
  QA runs the test files the branch adds or modifies, plus
  `vitest related --run` (or `jest --findRelatedTests`) on the source files it
  changes. A change to the package manifest, the lockfile, the test or bundler
  config, or a tsconfig still runs that package's suite in full. It applies
  to execution and bugfix runs alike, including fix-round re-checks and the
  older QA prompt non-lean runs use. The builder agent follows the same scope. Typecheck, lint, build and gates are
  unchanged. Off by default; mirrors `qa_validation.scope: new-uitests` for
  XCUITests.

### Fixed

- **Opening an agent's live terminal could hide the question it was asking.**
  The "waiting for your decision" banner shows the whole question and stayed
  above the terminal, which got only what was left: two rows on a normal
  window. tmux sizes the agent's window to the viewer, so the agent's screen
  shrank to one line. Its question then fell off its own screen, and the
  banner lost it on the next check. Closing the terminal did not help,
  because the viewer stays attached and kept the agent at that size. Now, with
  a log or terminal open, the banners take at most a third of the column and
  scroll themselves. The viewer goes back to its full size when the last
  viewer closes. A pane too short to show a dialog is no longer read, so the
  last reading (and the question) stays.
- **No scrollbar in the workflow view after opening an agent's log or
  terminal.** The same tall banner pushed content past the bottom of a column
  that does not scroll while a log is open; leaving the page and coming back
  was the only way out. Covered by the banner cap above.

### Upgrade steps

**In Build Studio:** rebuild the hub, run the full inject, restart the app.

**In each managed project:** nothing required. To scope QA's JS tests in a
project whose CI runs the full suite, add under `qa_validation:` in
`.build-studio/config.yaml`:

```yaml
  js_scope: changed
```

## 2026-10-11 — A finding only the owner can close stops the fix loop

### Added

- **A backlog read that writes nothing:** `GET /api/backlog?readonly=true`.
  A normal read moves a Feature whose PRD exists from Backlog to Drafted and
  refreshes the index, both of which write files; that is wrong for a monitor
  that only looks. The read-only form skips both, and combines with the lean
  `fields=status`. The default read is unchanged. First step of the work queue
  (`docs/plans/work-queue-and-remote-overview.md`), whose overview reads
  through it.
- **A work queue per project (API; the hub UI comes later).** Queue backlog
  items in the order you want them done, mixing stories in any status and
  bugs; each entry takes its item one phase further when you start it (no PRD
  → draft, Drafted → review, Reviewed → execute, a bug → bugfix, or the phase
  you name). `GET /api/work-queue` returns the current entry with what its run
  is doing (running, waiting for you, ready to merge, finished, stopped), the
  pending entries, and whether the next one would start, with the start's own
  reason when not. `POST /api/work-queue` adds, `PATCH /api/work-queue/:id`
  moves or edits, `DELETE` removes (never cancelling work), and
  `POST /api/work-queue/:id/start` starts through the normal start, so every
  check runs again; a repeated start returns the run already made. A run
  started anywhere else for a queued item takes its entry. Nothing starts the
  next entry by itself. The queue is local state in
  `.build-studio/work-queue.json`; its ignore rule is added and committed on
  first use.
- **One overview across projects, for a remote assistant:** the hub's
  `GET /api/overview`. For each project it gives what is running (item,
  phase, current task and its agents), evidence of recent progress (last
  activity, last commit), what needs you (the same reasons the workflow view
  uses), and the queue's current entry, the next one with whether it would
  start, and the few after it. It only reads. Each project's own block is
  `GET /api/overview` on its server. A project whose server does not answer
  is read from its state files and marked `persisted`, or `unavailable` with
  no files, and never shown as idle.
- **The queue in the hub:** a Queue tab under Project (the current entry
  and its state, the next entry with Start, or its reason when not ready and
  Start anyway when the reason can be overridden, and the list with move,
  phase, start and remove), a "+" on every backlog row to queue it, and a
  line on each home-page project card with what runs, what needs you and the
  queue's next job.
- **A guide for a remote assistant:** `docs/remote-assistant.md` tells an
  assistant on this computer (Codex, Claude Code) which call answers which
  question, what each state means, and which calls change something and need
  the owner's say-so.

### Changed

- **Owner checks never block, and every run ends by listing them.** A check
  only you can do (look at screens, try the packaged app, run a manual script,
  read generated text) used to become a blocking finding or a "manual gate"
  asking you to attach logs and sign off, and it held the run. Reviewers now
  list such checks under `### Owner checks`, outside the verdict, and the
  workflow gathers them from every report. A new last step, **Owner checks**,
  after Capture Learnings, shows the list: you run them or not and click
  Done, with no proof asked for. A run with none completes by itself.
  Auto-advance never clicks Done for you. Holding a run for you is now only for
  a product decision the spec left open; the conventions doc and the PM and
  QA role templates say so, so new specs stop writing manual gates.
- **The old instruction queue is removed:** `POST /api/instructions`, `GET`/`DELETE
  /api/queue` and `/api/execution-plan`, and their hub tabs, which no hub
  page showed any more. The legacy agent run still takes its title from
  `docs/execution-plan.md`. A project's leftover `docs/instructions-queue.md`
  is no longer read and can be deleted.
- **Findings that wait on the owner no longer go to the developers.** A review
  counted an unmet acceptance criterion as blocking even when only the owner
  could close it, for example a decision on whether to spend money on a paid
  run. Each one bought a fix round that changed
  nothing, until the round cap stopped the run: one run went five rounds on
  two such findings. QA now reports each one on an `**Awaiting owner:**` line
  and leaves it out of the blocking count. When a report's only open findings
  wait on the owner, auto-advance holds the step and says what it waits on in
  the hub, instead of approving on `Blocking: 0` or starting a fix round.
  (Narrowed the same day to open product decisions only; a check you would
  only verify is an owner check, below, and never holds the run.)
  Sending it back to the devs is refused unless you add notes saying what to
  do next (you have acted) or an override. When a report has code defects as
  well, those go to the devs, who are told the owner items are not tasks. The
  lean review's "an unmet AC is BLOCKING" rule now makes the same exception.

### Fixed

- **The status bar showed a busy run as idle.** During task execution it
  counted the step's own agent list, which stays empty while the task agents
  work, so a run with a builder at work read as 0 of 0 agents and "waiting".
  It now counts the task agents, and also shows a run as waiting when the
  workflow's own needs-attention check says so (held for you, a check that
  could not run, a stalled agent).

### Upgrade steps

**In Build Studio**: `npx next build` in `packages/hub`, then
`node inject-resources.js` in `packages/desktop`, then restart the app and the
project servers. Nothing to do in the managed projects: the work queue adds
its own ignore rule on first use.

---

## 2026-10-10 — A new app icon; the backlog API becomes a declared contract

### Added

- **A lean backlog read for other apps:** `GET /api/backlog?fields=status`
  returns the backlog's order and each item's status only. The full read
  carries every item's body and had grown past a megabyte on a large backlog
  (1.98 MB in one project), over the 1 MB cap Launch Studio puts on responses,
  so filing from Launch Studio failed for that project. The lean form came to
  16 KB for the same backlog. Any other `fields` value is refused with a 400.
  The full read is unchanged.
- **`GET /api/health` advertises the contract version:** `"contracts":
  { "backlog": 1 }`. Another app that files items through the backlog API can
  check it before calling anything else, and refuse cleanly when a future Build
  Studio speaks a version it doesn't know. The number goes up only for a
  breaking change to `docs/backlog-api-contract.md`.
- **Cancelling a run lists the backlog items filed on its branch.** Filing a
  story, a draft or an item from Launch Studio commits it on whatever branch the
  repo is on, which during a run is the run's branch; it reaches the default
  branch when the run merges. Cancelling switches back to the default branch,
  where such items don't exist yet, so the cancel dialog now names them before
  you confirm, and says they stay on the run's branch unless you delete it.

### Changed

- **A project server runs on its `config.yaml` port, and only there.** Build
  Studio started each server on the port stored in its own registry
  (`~/.build-studio/registry.json`) and, if that port was taken, moved up to
  the next free one. Other apps find a project's server from the `port:` key in
  its `.build-studio/config.yaml`, so when the two disagreed, or a server had
  moved, they could not reach it: one project's config said 3000 while its server
  ran on 3002. Now that key is the port: the hub, the process manager and the
  server all use it, the registry's port is only the fallback for a project
  without the key, and a taken port stops the server from starting with a
  message naming the port and the key, instead of moving it.
- **The app icon is now a crane** in Build Studio's amber, replacing the robot
  at a laptop. It is one of a family drawn together for the studio apps (Build
  Studio's crane, a rocket for launching, a control room for running), on one
  frame and stroke. The sources are SVG files in `packages/desktop/icon/`, with
  hand-tuned 16, 32 and 64 px drawings, and `packages/desktop/render-icon.sh`
  builds `icon.icns` from them; `package.json` now names that file instead of
  relying on electron-builder finding `icon.png`. `generate-icon.py`, which drew
  the robot, is removed.
- **A QA round after a fix round that changed nothing no longer re-runs
  everything.** Each re-validation round re-ran the full suite, the build, the
  gates and the visual smoke. When the builder decides an open finding can't be
  fixed in code (it waits on an owner approval, say) and commits nothing, every
  one of those checks gives the same answer again: one run was starting a fifth
  40-minute suite that way. Build Studio now records the commit each QA round
  tested, and when the next round finds no commit and no change to a tracked
  file since, its prompt says so. QA then carries the last round's test counts
  forward, re-runs only the checks behind the open findings, and names on an
  `**Awaiting owner:**` line any finding that waits on something outside the
  repository. Any change at all, or a run without the record (one that started
  before this update), still gets the full re-validation.
- **Auto-advance stops when such a round still blocks.** It used to send every
  blocking QA round back to the devs, with no round limit, so a finding the
  builder had already judged not fixable in code went round the loop
  indefinitely. When the fix round before it changed nothing, auto-advance now
  holds the step and says why in the hub. You approve, force approve, or send
  it back with notes on what to change.

### Upgrade steps

**In Build Studio**: the next full build (`npm run build` in `packages/desktop`)
picks the icon up. To get it without a rebuild, copy it into the installed app;
the Dock shows it from the next launch:

```bash
cp packages/desktop/icon.icns "/Applications/Build Studio.app/Contents/Resources/icon.icns"
touch "/Applications/Build Studio.app"
```

**In each managed project**: check that `.build-studio/config.yaml`'s `port:`
is the port its server runs on today (the registry's), because that key now
decides it. This lists any project where they differ; fix the key, or remove it
to keep the registry's port:

```bash
node -e "const r=require('./packages/shared/registry');const l=r.load().projects;for(const[n,i]of Object.entries(l)){const c=r.configPort(i.path);if(c!=null&&c!==i.port)console.log(n,'config.yaml',c,'registry',i.port)}"
```

Two projects with the same `port:` now fail to start side by side instead of
one silently moving, so the check also catches a collision. The backlog API
contract below changes no behaviour, and the lean read is additive.

**In Build Studio**, for the port change: `node inject-resources.js --sync-only`
in `packages/desktop`, then restart the app. The desktop app's own auto-start
reads the registry file directly until the next full repackage, so keep the
registry's ports equal to the `config.yaml` ones in the meantime (the command
above shows any that differ).

**In Build Studio**, for the lean read: it is project-server code, so it reaches
a running server after `node inject-resources.js --sync-only` in
`packages/desktop` and that project's server is restarted.

**In Build Studio**, for the QA changes (force approve, the unchanged round):
`npx next build` in `packages/hub`, then `node inject-resources.js` in
`packages/desktop`, then restart the app and the project servers. Nothing to do
in the managed projects.

### Fixed

- **Force approve on QA did nothing for an agent marked done by hand.** Marking
  the QA agent done leaves "Manually marked as done." as its report, which has
  no test counts. Approve refused it, correctly, and Force approve refused it
  with the same "does not contain recognizable test results" error, because
  the override only reached the failing-tests gate. Force approve now passes
  every QA approval gate, and records on the step which one it bypassed. It
  still waits for a QA agent that is running.

- **An agent waiting on a long background command was reported as failed.**
  Claude Code goes quiet between turns while a background shell runs, for
  example a full test suite or a Lighthouse pass, and the 15-minute idle
  timeout then marked the agent "Stalled" and the step as unable to advance,
  while the agent was healthy and would carry on by itself. When the pane shows
  background work pending, the limit is now 60 minutes, so an agent that
  finished and left a server running still surfaces, with a message saying a
  background shell is what it is waiting on. An agent the short limit already
  marked stalled goes back to running once it is seen waiting on that work.

### Notes for forks

- **The backlog API is a contract other apps rely on.** Launch Studio files
  backlog items into a managed project from its launch plan, through the project
  server's `GET /api/health` (`projectRoot`), `GET /api/backlog` (`groups`,
  `items[id].status`), `POST /api/backlog/items` (201 with `id`, `release`,
  `commit`), and the `status` in `docs/backlog/<id>.md`.
  `docs/backlog-api-contract.md` states the shapes, status codes and two known
  gaps, and `lib/api/backlog-contract.test.js` pins them. Keep both if you fork:
  a change there breaks a consumer you can't see from this repo.

---

## 2026-10-08 — Lean execution is the default; `project-state.md` stops growing: the decisions log and backlog index get their own files, a size warning, mark-done replaces instead of piling up

### Added

- **New and onboarded projects get a docs-budget check for their CI.**
  `scripts/check-docs-budget.mjs` comes from the template and fails when
  `docs/project-state.md` passes 40 KB or `ARCHITECTURE.md` 20 KB (the same
  limits as the hub's notice), or when `ARCHITECTURE.md` names a path that no
  longer exists. Nothing runs it until CI does: the DevOps agent adds the step
  during kickoff (`devops_init`) and onboarding (`devops_detect`). Onboarding
  never replaces a copy the project already has. New projects also get
  `docs/adrs/` and `docs/backlog/` from the start, so the template
  `ARCHITECTURE.md`'s references to them resolve on the first CI run.

### Changed

- **Execution runs use the lean chain by default.** One Claude builder
  orchestrates the run (a spec-only test-writer subagent, optional implementer
  subagents) and one review runs the suite and reviews the code, with the same
  merge and QA gates. Until now lean was a trial you picked in the Workflow
  tab's Chain picker, and every other start ran the full chain. Now every
  execution start without a preset is lean: the Workflow tab, the backlog's
  per-item Start button and API callers. To run the full chain (QA tests first,
  the review panel), pick **Full** in the Chain picker, or send
  `preset: "full"`. A run you asked to be lean is still refused when a build
  step would not run on Claude. A run that is lean only by default falls back
  to the full chain instead, and the Workflow tab says why. Runs already in
  progress keep their chain.
- **Drafting a PRD no longer edits `docs/project-state.md`.** The PM role
  and the `draft_prd` skill told the agent to update the backlog row and the
  "Active PRD" section. In practice each draft added an entry ("Also drafted
  …") that nothing ever removed, and `project-state.md`, which every agent
  reads first, grew by a paragraph per PRD. Now the agent sets the status in
  the item file only. Build Studio refreshes the index line's
  `[Type · Status]` from the file when a draft ends and whenever the backlog
  is read. Before, it only did so after changing a status itself.
- **The Key Decisions Log and the backlog index move out of
  `project-state.md`,** into `docs/decisions.md` and `docs/backlog-index.md`.
  `project-state.md` is the file every agent reads first, and both sections
  only grow: in one project they were 191 KB and 73 KB of a 459 KB file.
  - **Decisions:** only the drafting and interview skills use the log, to
    avoid re-asking settled questions, and they now open `docs/decisions.md`.
  - **Backlog index:** the backlog markers (`<!-- BACKLOG-START -->` …
    `<!-- BACKLOG-END -->`) now live in `docs/backlog-index.md`. Build Studio
    reads and writes whichever file holds them: the new file when it has the
    markers, otherwise `project-state.md`. The Backlog tab, filing from
    support or review findings, Create story, drafting and the run's status
    updates all follow it, and so do the commits they make. Backlog order is
    unchanged by the move.

  New projects, scaffolded or onboarded, get both files. Existing projects
  keep working unchanged until you run the migration (below). Each heading
  stays in `project-state.md` with a one-line pointer, so a project's older
  copy of a skill that still looks there is sent to the new file.
- **A warning when `project-state.md` or `ARCHITECTURE.md` gets too big.**
  Every agent reads both first, and agents kept appending to them. The limits
  are 40 KB for `project-state.md` and 20 KB for `ARCHITECTURE.md`. Over
  either, a run logs a warning when it starts, and the start form in the
  Workflow tab shows a notice. Nothing is blocked. The template, the builder
  prompt and the cross-project doc now say what belongs in each file: the
  present state only, and for `ARCHITECTURE.md` no per-PRD write-ups. Existing
  projects are likely over the limit and will see the notice until trimmed.
- **Agents revise `ARCHITECTURE.md` instead of adding to it.** The growth came
  from build and fix commits: the builder prompt and AGENTS.md said "update
  ARCHITECTURE.md in the same commit", and the easy way to comply was a new
  paragraph per PRD. Now the builder is told to edit the entry its change
  affects, and is given the file's current size against the 20 KB limit. If an
  edit would cross the limit, it condenses or removes something stale in the
  same edit. The AGENTS.md template and the capture-learnings step, whose
  proposals for this file must now be revisions, say the same. A project's own
  AGENTS.md keeps its old wording until edited.

### Fixed

- **Marking a PRD done piled up text in `project-state.md` instead of
  replacing it.** It replaced only the first paragraph under "Active PRD", so
  each run stacked another "None — X complete" line above the last one, while
  descriptions of PRDs finished months earlier stayed below. It also replaced
  only the date at the start of "Last updated", so summaries agents had appended
  to that line stayed; one had reached 69,500 characters. Both are now replaced
  whole, and `###` subsections under "Active PRD" are kept. The next PRD to
  finish in an existing project removes that text, which stays in git history.
- **A review blocked at Companion Specs on a PRD that said "None required".**
  The PRD template tells the PM to keep the §10 section with "None required"
  when a PRD needs no companion specs. The gate didn't read that note, and
  blocked as if §10 were missing, so every such review stopped and waited for
  an approve. Now a §10 with no table and "None required" completes the step.

### Upgrade steps

**In Build Studio**: the hub changed. Rebuild it and run the full inject
(`npx next build` in `packages/hub`, then `node inject-resources.js` in
`packages/desktop`), and restart.

**In each managed project**: the lean default needs nothing. A project with its own copy of the
`draft_prd` skill keeps the old instruction to edit `project-state.md`,
because onboarding never overwrites a project's skills. Remove that line:

```bash
sed -i '' '/Update the backlog row in `docs\/project-state.md`/d' .claude/skills/draft_prd/SKILL.md
```

To move a project's decisions log and backlog index out of `project-state.md`,
run this from the Build Studio checkout, when no run is active in that project.
It is a dry run until you pass `--apply`. It writes `docs/decisions.md` and
`docs/backlog-index.md`, leaves a pointer under each old heading, and does not
commit. A section whose target file already exists is reported and left for
you to merge by hand:

```bash
node bin/cli.js migrate-project-state /path/to/project --apply
```

Then commit the three files in the project:

```bash
git add docs/project-state.md docs/decisions.md docs/backlog-index.md
git commit -m "docs: move the decisions log and backlog index out of project-state.md"
```

If the Workflow tab still shows the size notice after that, what is left is the
project's own history. Cut it back by hand or as a backlog item: move old
Active PRD entries and similar logs to `docs/history/`, rewrite
`ARCHITECTURE.md` as a map of the code as it is now, and add the check that
keeps both within the limits: copy it in, run it once, and add it to the
project's CI as a step after dependency install, run from the repo root:

```bash
mkdir -p scripts && cp /path/to/build-studio/templates/default/scripts/check-docs-budget.mjs scripts/
node scripts/check-docs-budget.mjs
# CI step: node scripts/check-docs-budget.mjs --self-test && node scripts/check-docs-budget.mjs
```

A project's own `AGENTS.md` also keeps its old "update
`ARCHITECTURE.md` in the same commit" line, which is what grew the file. Replace
it with the revise rule from `templates/default/AGENTS.md`:

```bash
grep -n 'update `ARCHITECTURE.md` in the same commit' AGENTS.md
```

---

## 2026-10-07 — A lean execution chain to trial; Codex agents resume after a usage limit; terminals fit the window

### Added

- **A lean execution chain, as a trial.** The Start form on the Workflow tab has
  a new **Chain** picker. **Full** is the default and unchanged. **Lean
  (trial)** runs:
  - **one orchestrating builder.** It must start a subagent that writes tests
    from the PRD without seeing the implementation; this replaces the QA-tests
    step. It may delegate the rest to subagents, each with its own files.
  - **one review.** The QA step runs the suite with all its gates, then
    reviews the code, covering what the separate review steps checked. The
    timeline calls it "Review (tests + code)".
  - **fix rounds without a fix planner.** The findings go straight to the
    builder, and the re-review reads only what the fix changed. The full suite
    still runs.
  - **the same merge gates and bookkeeping.**

  Lean needs Claude on the Build group, because the builder uses Claude Code's
  Agent tool. A lean start is refused with the reason otherwise. The backlog's
  Execute button still starts the full chain. The API takes
  `"preset": "lean"` on `POST /api/workflow/start` for execution runs. See
  `docs/plans/lean-execution-trial.md` for the trial design.

### Changed

- **An agent's tokens and cost now include its subagents.** Claude Code
  keeps a subagent's transcript apart from its parent's, and only the parent's
  was read. Any agent that delegates, such as a code review with parallel
  subagents, was under-counted, sometimes by a lot: one QA-tests agent's
  subagent used 19.9M cache-read tokens that were never counted. Each
  subagent is priced at its own model, and the agent's usage keeps a
  per-subagent breakdown. Expect higher token and cost figures than before, on
  both the scorecard and the per-step totals, for steps that delegate. Earlier
  rows keep the old numbers.
- **Scorecard rows have two new fields.** `preset` (`full` or `lean`) is set
  on execution rows, so the trial can be split by chain. `subagents` gives the
  subagent count, models and cost, which are already included in the row's
  totals.

### Fixed

- **Agents on the newest Claude models showed no cost.** The price table had
  no entry for `claude-opus-5-5`, `claude-sonnet-5-5` or `claude-fable-5-1`, so
  their cost was null. They are now priced from Anthropic's published rates.
  Opus 5.5 and Fable 5.1 bill cache reads below the usual tenth of the input
  price, which this workload is dominated by.
- **Two Claude prices were wrong.** Sonnet 5 was priced at $3/$15 per million
  tokens; its $2/$10 launch price became the standard price. Fable 5 was
  priced at $3/$15; the published price is $10/$50. Costs already recorded keep
  the old figures; new runs use the correct ones.

- **The scorecard recorded only the last round of each step.** When a step ran
  again, its new agents replaced the earlier round's. The scorecard was written
  at the end from the agents the run still held, so the round whose findings
  sent the work back was lost, along with its tokens, cost and time. Most runs
  with fix rounds showed no findings at all. Replaced agents are now kept in
  the workflow's `agentHistory`, and every round gets its own row, with a new
  `window` field. Rows written before this are unchanged and keep the gap.
- **A Codex agent that hit its usage limit never continued.**
  - **Typing into a shell:** `codex exec` exits on the limit. The watchdog
    still typed its "the limit has reset, continue" message into the pane, which
    was now a bare shell ("command not found: The"). After three tries it gave
    up, and the run sat until someone relaunched it.
  - **The fix:** a Codex agent now gets a resume script at launch. Once the limit
    lifts, the watchdog runs it in the pane, only when the agent has exited.
    That continues the same Codex conversation with the same model and effort.
  - **Probing:** Codex's reset time ("try again at Oct 10th, 2026 6:26 AM") is now
    understood. Because the limit can lift long before that time, and a refused
    attempt costs nothing, the watchdog tries hourly until then.
  - **OpenCode:** agents have no resume path yet. They are reported as "cannot
    be relaunched automatically" instead of being typed at.
  - **Agents already running:** they were launched without the script and get
    the same message.
- **The project terminal and the agent's live terminal could open partly off
  screen, with the last line unreachable.** There were two causes:
  - **The project terminal** measured its rows before its font had loaded, so
    it counted too many. Its panel could also grow taller than the window.
  - **An agent's log and live terminal** took the full height of a column that
    also held the status banners, so it overflowed by their height.

  Both now fit the space they have and re-measure once the font arrives.
  Scrolling can't reach the bottom of an overflowing terminal, because the
  terminal passes the wheel to tmux. So the fit had to be right.

### Upgrade steps

**In Build Studio**: the hub changed. Rebuild it and run the full inject
(`npx next build` in `packages/hub`, then `node inject-resources.js` in
`packages/desktop`), and restart.

**In each managed project**: nothing to do. Codex agents get their resume script
the next time they are launched.

---

## 2026-10-06 — Create story; the builder no longer runs the full UI suite when QA doesn't

### Added

- **Create story, at the top of the backlog.** It opens the drafting session —
  the same conversation the Draft buttons use, resumed if it has ended — and
  runs a new `create_story` skill. The PM:
  - reads the backlog and what the conversation has already covered;
  - interviews you about the story, one question at a time;
  - checks for an existing item that already covers it;
  - suggests where it belongs, after what it depends on, and asks you to
    confirm or choose another position;
  - files it.

  While a draft is running the button is disabled. Ask for a story in that
  terminal instead ("create a story"), which runs the same skill.

  The story is filed through a new endpoint, `POST /api/backlog/items`. It
  assigns the next id, writes the item file and its line in
  `docs/project-state.md` at the chosen position, and commits exactly those two
  files.

- **Run CI locally, in Operations → CI/CD.** For a project whose CI is slow
  and whose failures used to show up only on GitHub, a project that has a local
  runner can declare it:

  ```yaml
  deployment:
    local_ci:
      cmd: npm run ci:local      # run in cwd
      cwd: web
      status: web/.ci-local/status.json
  ```

  A **Run CI locally** button then appears above Push.
  - **The run:** it starts `cmd` as a background process that keeps running if
    you close the tab or restart Build Studio. Output goes to
    `tmp/.logs/local-ci.log`. One run at a time per project.
  - **Cancel:** stops the process group Build Studio started, and nothing else.
  - **The panel:** shows the current step, every step with its result and time,
    and the elapsed time, read from the runner's status file. A failure shows
    the failing step and the end of the log.
  - **The badge beside Push:** "Local CI ✔ for <sha>" only when a full run
    passed on a clean tree at the current HEAD. Otherwise it says why not ("not
    run for HEAD", "ran on a dirty tree", "partial run", "failed at <step>").
  - **Interrupted runs:** a run that was still `running` when its process died
    shows as interrupted.

  It is information only: Push is never blocked by it. Projects without the
  block see nothing new.

### Fixed

- **Any web page open in your browser could start or end a drafting session.**
  The project-server's CORS policy stops a foreign page from reading its
  responses or sending JSON. It does not stop a plain-text form post, which
  arrives with an empty body. A route that needs no input then ran on it.
  `POST /api/draft/create-story` started an agent session in the project, and
  `/api/draft/end` ended one. Requests that can change state (anything but
  GET and HEAD) are now refused with 403 from any origin that is not the hub.
  Requests with no `Origin` header, such as curl, agents and the app itself,
  are unaffected. To allow another origin, set `BUILD_STUDIO_ALLOWED_ORIGINS`,
  as before.
- **A web page could read everything a project-server serves, through DNS
  rebinding.** A page re-points its own domain at 127.0.0.1, and its requests
  then reach the project-server as same-origin. A same-origin read sends no
  `Origin` header, so it passed as a non-browser client. Every request is now
  refused with 403 unless its `Host` is localhost, 127.0.0.1 or [::1] (any
  port), or the host of an origin you allowed in
  `BUILD_STUDIO_ALLOWED_ORIGINS`, or a specific `BUILD_STUDIO_LISTEN_HOST`.
  The hub, agents and curl all address the servers as localhost and are
  unaffected. If you reach Build Studio by another name, such as a LAN
  address, add that origin to `BUILD_STUDIO_ALLOWED_ORIGINS`.
- **QA test steps kept failing approval over `@llm-url-fixture`.** The QA
  agent learned that a test naming a paid LLM endpoint needs the tag only from
  the refusal, which comes at approve time, after it has finished. So the
  owner's Approve was refused and the files had to be tagged by hand. The
  qa_tests prompt now states the rule, with the gate's own list of hosts.
- **Errors from End draft were never shown.** A failure to commit a draft's
  files ("Draft ended, but its files were not committed…") was set but had
  nowhere to appear. It now shows at the top of the backlog, with errors from
  Create story.

### Changed

- **On projects with `qa_validation.scope: new-uitests`, the goal-mode builder
  no longer runs the full XCUITest regression suite before reporting.** That
  setting already told QA validation to run all unit tests but only the UI test
  classes the branch adds or changes. The full regression was left for an
  occasional manual run before release (Operations → UITests). The builder
  (`builder_strategy: goal`, one task per PRD) ignored it: its goal required
  "the COMPLETE test suite". So on an iOS change it ran every UI test serially
  before reporting. On one project that was ~700 tests at ~16 s each: a single
  task took over three hours, and QA then tested the same branch again.

  The builder now follows the same scope as QA. Unit tests and every other
  suite still run in full; XCUITests narrow to the classes the branch adds or
  modifies versus the default branch. Projects without the setting, or with
  `scope: full`, still require the complete suite.

### Upgrade steps

**In Build Studio**: Create story changes the hub, so rebuild it and run the
full inject (`npx next build` in `packages/hub`, then
`node inject-resources.js` in `packages/desktop`), and restart.

**In each managed project**: nothing is required. To get Run CI locally, add
a `deployment.local_ci` block (above) to the project's
`.build-studio/config.yaml`. It takes effect without a restart. The first
drafting session in a
project installs `.claude/skills/create_story/` and commits it. A project that
already has a skill of that name keeps its own. A project that wants its
builder to keep running the full UI suite must set `qa_validation.scope: full`
(which also makes QA run it).

---

## 2026-10-05 — Fewer false "stalled agent" alarms

### Fixed

- **A quiet Codex or OpenCode agent was reported as "sitting at an input
  prompt… answer it in the live terminal".** Workflow agents on these CLIs run
  non-interactively, so they never show a prompt or a dialog. The watchdog
  judged them the way it judges Claude Code: no "esc to interrupt" on screen
  meant waiting for input. So any Codex agent that went quiet for a couple of
  minutes got advice that couldn't apply.

  These agents are now judged on silence alone. For Codex, the watchdog reads
  Codex's own session record, which updates as the model streams. A Codex
  agent whose record hasn't changed for 10 minutes is reported as **waiting on
  the model**, with the time of its last activity. The advice is to wait or to
  relaunch the step, not to answer in the terminal. A long model turn under 10
  minutes is no longer flagged at all. Claude agents are unchanged.

- **A Claude agent waiting on its own background work was reported as
  "finished but never reported", offered for Recover, and nudged to post its
  feedback.** An agent that starts a long test suite in a background shell, or
  runs in goal mode, sits at a bare prompt between turns until the work reports
  back. The watchdog read that as finished. It then offered the agent's last
  message for Recover as the step's report, even when that message was a
  one-line status like "Still running; waiting for the notification." Recovering
  it would have closed the task on that line.

  The CLI shows background work on screen ("2 shells still running",
  "/goal active"). An agent showing it is now treated as working. It is neither
  flagged nor nudged, unless it is showing a question dialog, which is still
  surfaced. Recover now offers only text shaped like a report: the step's
  markers (`**Approved:**`, `**Committed:**`, `**Tests passed:**`, …), a
  report heading, a task list, or at least 800 characters of prose.

  Trade-off: an agent that finished but left a dev server running in a
  background shell is no longer flagged early. The idle timeout still catches
  it.

- **The paid-API test gate's hint only covered one of the cases it allows.**
  When a test file names a real LLM endpoint, the gate refuses QA approval (and
  the bugfix merge) unless the file is tagged `@llm-url-fixture`. The hint said
  the tag was for URLs "asserted as REJECTED". So QA agents didn't tag the other
  files that make no request: tests asserting the URL a stubbed `fetch` was
  called with, and source-scan tests whose search pattern is the endpoint. The
  owner's Approve was then refused for tests that cost nothing. The hint now
  names all three cases. What the gate allows is unchanged.

### Changed

- **Shadow decisions (only if `decisions` is enabled): the `environment_cause`
  question no longer counts a test timeout as an environment problem.** A test
  that ran and failed, timed out, or passed on a rerun now counts as a result.
  This affects the shadow log only; nothing acts on these answers. Each record
  in `~/.build-studio/decisions/shadow.jsonl` now carries `questionsVersion: 3`.
  Older records have no tag: they are v1 if they lack `environment_cause`,
  otherwise v2. Filter on it when comparing answers across the change.

### Upgrade steps

**In Build Studio**: sync the project-server into the app and restart it.

**In each managed project**: nothing to do.

---

## 2026-10-04 — Archiving a learning no longer breaks links

### Fixed

- **Archiving a stale learning broke links, and a link-checking pre-commit
  hook then blocked every commit after it.** A learning that is injected about
  30 times without ever being applied moves to
  `docs/learnings/_archive/<domain>/`. That move was a plain rename. Links to
  the file from other learnings, from the `MEMORY.md` index and from elsewhere
  in `docs/` kept pointing at the old path. The moved file's own relative
  links, now one folder deeper, broke too. In a project whose pre-commit hook
  link-checks `docs/`, the archive commit failed, and every automatic commit
  after it stayed blocked until someone fixed the links by hand.

  The move now rewrites every relative link under `docs/` that pointed at the
  old path, rewrites the moved file's own links for its new folder, and
  commits all of that together with the move. Anchors on links are kept. It
  then checks that no link that worked before is broken. If one would be, the
  move is undone and the entry stays where it is, with the reason logged. An
  entry with no inbound links moves without editing anything else.

### Upgrade steps

**In Build Studio**: sync the project-server into the app and restart it.

**In each managed project**: nothing required. If a project has a pre-commit
workaround that repoints `MEMORY.md` after a learnings rename, it can be
removed; Build Studio now handles that and the links between learnings.

---

## 2026-10-03 — Drafts commit the vision; removing a project closes its sessions

### Fixed

- **End draft left `docs/vision.md` uncommitted.** When you settle a
  project-level open question while drafting, the agent updates the vision
  (for example, moving "public repo?" from "not decided" to decided). End
  draft committed the PRD, the backlog item and `project-state.md`, but not
  the vision, so the next execution run refused to start on a dirty tree. The
  vision is now included when it has changed; an unchanged vision is never
  part of the commit.
- **Removing a project left its drafting and interview sessions running.**
  They run in tmux sessions of their own, so stopping the project's server
  didn't close them, and their agents kept going. Removing a project now
  closes them too. Each is matched by its exact name, so removing
  `hello-world` never touches `hello-world-kickoff`'s sessions.
- **A Draft click could skip committing the previous draft.** Draft committed
  the `.gitignore` rule and the leftover draft at the same moment, in the same
  repo. When git was busy, the draft commit could run out of retries. They now
  run one after the other.
- **Inject left deleted or renamed files in the installed app.** A skill
  renamed in `templates/` stayed in the app next to its new name, so new
  projects got both. Inject now mirrors `templates/`, `project-server` and
  `shared` into the app, removing what the repo no longer has.

### Upgrade steps

**In Build Studio**: rebuild the hub, run the full inject, and restart the
app. The first inject after this update removes any stale files earlier
injects left behind.

**In each managed project**: nothing to do. If an earlier draft left
`docs/vision.md` modified in a project, commit it by hand:
`git commit -m "docs: record a drafting decision" -- docs/vision.md`.

### Notes for forks

- Inject now uses `rsync --delete` for everything it syncs into the app. If a
  fork writes its own files into those app folders at runtime, those files
  will be removed on the next inject.

---

## 2026-10-03 — The interview skill is `owner_interview`

### Changed

- **The `kickoff_interview` skill is now `owner_interview`, and its summary is
  `docs/inputs/owner-interview.md`** (was `kickoff-interview.md`). Onboarding
  uses the interview too, and the old name showed on screen there: the agent's
  session took its title from the skill, so an onboarding interview was
  labelled "Kickoff interview". Questions deferred to a story are now written
  as `Open question from the owner interview … → owner`, and `draft_prd`
  looks for that wording.

### Fixed

- **The banner above an interview told you to "approve or skip the gate".**
  The interview's buttons are **Finish interview** and **Skip interview**, and
  the banner now says so.

### Upgrade steps

**In Build Studio**: rebuild the hub, run the full inject, and restart the
app.

**In each managed project**: nothing to do, unless you copied the skill into
a project by hand after yesterday's entry. If you did, replace it:

```bash
rm -rf .claude/skills/kickoff_interview
cp -R <build-studio>/templates/default/.claude/skills/owner_interview .claude/skills/
```

---

## 2026-10-03 — Onboarding starts again

### Fixed

- **Starting an onboarding run showed "Cannot read properties of undefined
  (reading 'trim')", and the Workflow tab stopped working.** Onboarding is the
  only workflow with no input (the project itself is the input). A helper
  added to the Workflow tab for execution runs read the input without checking
  that it exists. The run itself was created fine; only the dashboard crashed.

### Upgrade steps

**In Build Studio**: rebuild the hub, run the full inject, and restart the
app.

**In each managed project**: nothing to do. An onboarding run that hit this
error is still there, waiting at its first step. After the restart, open the
Workflow tab and it continues.

---

## 2026-10-02 — Project tabs scroll; idle projects stay off

### Added

- **The project tab row scrolls when it doesn't fit.** With many projects, the
  last tabs used to run off the window, out of reach. A ‹ or › arrow now
  appears on whichever side has hidden tabs, and only then. It updates as the
  window resizes or a tab changes width (for example when a run's status
  appears on it). The mouse wheel and trackpad scroll the row too, the cut-off
  edge fades out, and switching project scrolls its tab into view.

### Changed

- **Only some projects start with the app.** Every registered project used to
  start at launch, including ones untouched for weeks. Each runs as its own
  process, about 50–65 MB of memory with its own background timers. Now a
  project starts at launch only if it has a workflow under way or was running
  when you last quit. Opening any other project's tab starts it. On the first
  launch after updating, only projects with a workflow under way start.
- **Quitting the app stops idle projects but keeps runs going.** A project with
  a workflow under way keeps its server running after you quit, so the run
  carries on and its agents can still report back. Before this, quitting
  *tried* to stop every project server, but the app exited before the stops
  finished, so most of them kept running anyway.
- **The home button moved to the left edge** and no longer wraps onto two
  lines when the row is full.

### Upgrade steps

**In Build Studio**: this changes the desktop app itself (`main.js`), which
the usual inject does not update. Rebuild and repackage the app, then replace
the installed one while it is quit:

```bash
cd packages/desktop && npm run build
# quit Build Studio, then:
rm -rf "/Applications/Build Studio.app"
cp -R "dist/mac-arm64/Build Studio.app" /Applications/
```

**In each managed project**: nothing to do.

### Notes for forks

- `inject-resources.js` never updates `app.asar`. Changes to
  `packages/desktop/main.js`, or to anything it loads from
  `@build-studio/shared` (it uses the copy packed into `app.asar`), only reach
  an installed app through `npm run build` and a reinstall. Inject alone leaves
  the old main process running and doesn't tell you.

---

## 2026-10-02 — Onboarding interviews you too, and brings its skills along

### Changed

- **Onboarding now includes the owner interview.** When you onboard an
  existing project, the CEO, Architect and PM reconstruct a vision, ADRs and a
  backlog from your files. Where the files are silent they infer the answer,
  and before this you saw the result only at sign-off. Now an **Owner
  Interview** step comes before the team review. The PM asks you about what
  was inferred that shapes the whole product, in the same kind of card as the
  kickoff interview. Onboarding still makes a single commit at sign-off, and
  that commit includes the interview's files. Finish doesn't commit.
- **Onboarding follows its preset's sequence**, as the kickoff now does. The
  shipped presets' order is unchanged, apart from the interview. A custom
  onboarding sequence is now respected. A clean team review still skips the
  PM revision.

### Fixed

- **Onboarding a project that already had Claude Code skills gave it none of
  Build Studio's.** Template skills were copied only when the project had no
  `.claude/skills/` folder at all. A project with even one skill of its own
  got no `draft_prd`, so the Draft button had no method to follow. Onboarding
  now adds each template skill the project is missing, and never overwrites
  one it already has.

### Upgrade steps

**In Build Studio**: rebuild the hub, run the full inject, and restart the
app.

**In each managed project**: nothing to do for new onboardings. If you
onboarded a project that already had its own `.claude/skills/`, it may be
missing Build Studio's skills. Copy the missing ones in (this never
overwrites one you have):

```bash
for s in <build-studio>/templates/default/.claude/skills/*/; do
  [ -e ".claude/skills/$(basename "$s")" ] || cp -R "$s" .claude/skills/
done
```

---

## 2026-10-02 — The kickoff follows its preset

### Fixed

- **The kickoff ran the same steps whatever your preset said.** It always
  started with CEO synthesis and went through a fixed chain. So `fast-track`
  ran CEO synthesis, an owner gate and companion specs, all of which its
  preset leaves out. `api-only` and `static-site` stopped at an owner gate
  their timeline didn't show, so the kickoff looked stuck with nothing to
  click. The kickoff now starts at the first step its preset lists and runs
  exactly those steps, in order. If your project's config defines its own
  kickoff sequence, a step missing from it still goes where it always did.

### Changed

- **`api-only` and `static-site` kickoffs now include the owner interview**,
  between scoping and the team review. `fast-track` still has no owner step.

### Upgrade steps

**In Build Studio**: sync the project-server into the app and restart it.

**In each managed project**: nothing to do.

---

## 2026-10-02 — The kickoff interviews you

### Changed

- **The kickoff's owner step is now an interview.** On the `web-app`,
  `mobile-app` and `solo` presets, the "Owner Consultations" gate used to be a
  free-text box. You had to read everything the CEO and PM wrote and spot what
  they had assumed. It is replaced by **Owner Interview**: a live PM session on
  the Workflow tab that asks you about the decisions that shape the whole
  product, one at a time, with options and a recommendation. These cover who
  the product is for, pricing, platforms, what the first release must contain,
  hard constraints and how success is measured. Questions about a single story
  are written into that backlog item, and you're asked them when you draft it.
  Answers go into the Key Decisions Log, `docs/vision.md` and
  `docs/inputs/kickoff-interview.md`, which the review and revision steps read.

  The card has **Start / Resume interview**, **End session** (stops the agent
  and keeps the conversation), **Finish interview** (commits what the
  interview wrote, then continues) and **Skip interview**. Auto-advance never
  acts on it and nothing times out, so an interview can span days.

  A kickoff already waiting at Owner Consultations keeps the old gate. So does
  a project whose own config still lists `owner_consultations`.

### Added

- **The `kickoff_interview` skill**, in the project template. It can also be
  run by hand.
- **`draft_prd` now asks questions deferred from the kickoff.** It reads them
  from the backlog item.

### Notes for forks

- The interview is deliberately not a workflow agent. Its session lives on the
  step (`step.session`), not in `step.agents`, so the agent watchdogs don't
  treat a person thinking as a stalled agent. Keep it out of `step.agents`.

### Upgrade steps

**In Build Studio**: rebuild the hub, run the full inject, and restart the
app.

**In each managed project**: nothing to do. A kickoff runs once, in new
projects, and those get the new skill from the template. To run
`/kickoff_interview` by hand in an existing project, copy the skill first:

```bash
cp -R <build-studio>/templates/default/.claude/skills/kickoff_interview .claude/skills/
```

---

## 2026-10-02 — The "waiting on you" panel has its own note box

### Fixed

- **"Done or deferred — continue" asked for a note but gave you nowhere to
  write it.** When a fix plan stops on something only you can do, its panel
  needs a note saying what you did or where the item is deferred to. The
  button read that note from the step's general notes box. That box sits
  further down the page and is labelled "optional", so clicking the button
  only showed a popup: "Add a note first". The panel now has its own note box
  (it shares its text with the general box), and the button stays disabled
  until there is a note.

### Upgrade steps

**In Build Studio**: rebuild the hub, run the full inject, and restart the
app.

**In each managed project**: nothing to do.

---

## 2026-10-02 — Drafting continues its conversation on Codex and OpenCode too

### Changed

- **Draft now continues the same conversation on Codex and OpenCode,** as it
  already did on Claude. Before, every Draft on those CLIs started a new
  conversation and had to be told the project's context again. Build Studio
  now finds the conversation's id in the CLI's own session records, at End
  draft or at the next Draft, and resumes it. If it can't find the id, the
  draft starts fresh, as before. Switching the drafting CLI between drafts
  always starts fresh, because one CLI can't continue another's conversation.

### Fixed

- **A draft on OpenCode could not ask you anything.** It was launched with
  `opencode run`, which answers one message and exits, so the conversation
  ended before you could reply. It now opens OpenCode's interactive screen.
  The effort setting isn't passed to OpenCode drafts, because that screen has
  no effort option.

### Upgrade steps

**In Build Studio**: sync the project-server into the app and restart it.

**In each managed project**: nothing to do.

---

## 2026-10-01 — Optional shadow decisions with Jev

### Added

- **An optional decision layer that runs in shadow mode** (see
  `docs/plans/calibrated-decisions-over-agent-text.md`). When enabled, each
  report from a verification step is also sent to a calibrated decision model,
  TypeSafe's Jev through OpenRouter. The model answers whether a check could
  not run. Its answer is logged next to the engine's own regex-based answer in
  `~/.build-studio/decisions/shadow.jsonl`, together with the model version,
  latency, cost and detected language. **It never changes what a run does.**
  It is a dataset for measuring whether the model's probabilities can be
  trusted.

  It is **off unless you turn it on**. Build Studio needs neither Jev nor an
  OpenRouter key to run. To enable it, add this to
  `~/.build-studio/config.json`:

  ```json
  "decisions": { "enabled": true, "provider": "openrouter", "model": "typesafe/jev-1.13" }
  ```

  A project can opt out in its `.build-studio/config.yaml` with
  `decisions: { enabled: false }`. The key comes from `OPENROUTER_API_KEY`,
  or from opencode's `auth.json` if you have used OpenRouter there.

### Notes for forks

- Text from your managed projects (verification reports) is sent to
  OpenRouter and TypeSafe when this is enabled. Keep it off for projects whose
  agent output must not leave the machine.
- A decision point must stay shadow-only, and must be called once per
  delivered report, never from code that runs on every poll. If the provider
  is down, the engine must behave exactly as it does without it.

### Upgrade steps

**In Build Studio**: sync the project-server into the app and restart it.
Nothing changes until you enable it.

**In each managed project**: nothing to do.

---

## 2026-10-01 — End draft commits the PRD

### Changed

- **Clicking End draft now commits the draft.** The commit contains exactly
  three things: the PRD, the backlog item (now `Drafted`, with its `prd:`
  set), and `project-state.md`. Before this, nothing committed them. They
  stayed uncommitted on the default branch until the next execution run
  refused to start on a dirty tree. Nothing else you have changed goes into
  the commit. The commit goes to whatever branch is checked out. While an
  execution run is under way that is the run's branch, and the PRD merges
  with the run. If a drafting agent exits without End draft, the next Draft
  click commits what it left first. If a commit fails, the backlog tab says
  so.

### Fixed

- **Draft never recognised Bugs or items that already have a PRD.** The
  drafting routes looked for backlog items in the wrong place, so every lookup
  came back empty. As a result, Draft would open a session for a Bug, or over
  an existing PRD, instead of refusing. The opening prompt also never included
  the item's title.

### Upgrade steps

**In Build Studio**: rebuild the hub, run the full inject, and restart the
app.

**In each managed project**: nothing to do. Uncommitted files from the
current drafting session's items are committed the next time you click End
draft or Draft. Drafts from earlier sessions are not picked up, so commit any
of those by hand. `git status docs/` shows them.

---

## 2026-10-01 — A QA run with only an unrun check waits for you instead of bouncing

### Fixed

- **When the only problem in a QA report was a check that could not run,
  auto-advance tried the wrong action and then gave the wrong advice.** For
  example, QA reported no blocking findings, but one test file's setup timed
  out. Strict mode counted that file as a failing test and tried **send to
  devs**. The environment guard refused, because there was no defect to
  send. After three tries auto-advance paused, and its message suggested
  sending the run to the devs anyway, which would start a fix round with
  nothing to fix. The client-side auto-advance would have tried **approve**
  instead and been refused by the strict gate. Now both hold straight away,
  and the Workflow tab says which check could not run. It offers two ways
  forward: fix the environment and relaunch, or use **Force approve
  (override)** if the check is not needed for this change.

  A report that QA certified clean (`**Approved:** yes` + `**Blocking:** 0`)
  still approves on its own, even when it also names a check that could not
  run. In that case QA has judged the unrun check non-blocking. The first
  version of this fix held those too, and stalled a clean run.

### Upgrade steps

**In Build Studio**: rebuild the hub, run the full inject, and restart the
app.

**In each managed project**: nothing to do.

---

## 2026-10-01 — The fix-loop cap lists the findings you would be accepting

### Added

- **The cap pause now shows the open findings before you accept them.** When
  a fix loop reaches its round cap, the Workflow tab lists each finding from
  the last fix plan with its priority and role. Click a row to see the full
  description and acceptance criteria. Below the list are two collapsible
  sections: the fix agent's report and the full report from the review step
  that raised the findings. These findings have been worked on but not
  re-checked, so the panel shows what **Accept open findings & move on**
  would take on. PRD review caps are unchanged.

### Upgrade steps

**In Build Studio**: rebuild the hub, run the full inject, and restart the
app.

**In each managed project**: nothing to do.

---

## 2026-09-30 — QA defects reach the devs even when another check could not run

### Fixed

- **A QA report with a real blocking defect stalled if any other check could
  not run.** QA can report both at once. It lists defects from the checks that
  ran, and names a check that could not execute (a missing tool or module, an
  unreachable service) on a `**Gate could not run:**` line. Auto-advance saw
  that line and refused to send anything to the devs. The run then waited with
  the message "a check could not run", and the dashboard said the code was not
  implicated, even though QA had just reported a regression. Now, if QA reports
  any blocking findings, they go to the fix loop. The fix planner is told the
  unrunnable check is an environment problem, not a task. If the environment is
  still broken when QA re-runs, and that is the only thing left, the run stops
  and asks you to fix it, as before.

### Upgrade steps

**In Build Studio**: sync the project-server into the app, restart the app,
and restart running project-servers:

```bash
cd packages/desktop && node inject-resources.js --sync-only
```

**In each managed project**: nothing to do. A run stopped on this now
continues on its next auto-advance tick once its project-server restarts. You
can also send it to the devs from the Workflow tab.

---

## 2026-09-30 — Accepting a support proposal twice no longer files it twice

### Fixed

- **Clicking Accept on a support proposal a second time filed a second,
  identical backlog item.** Filing waits for the auto-commit, and in a project
  with a pre-commit hook that can take several seconds. During that time the
  button looked like nothing had happened. A second click was accepted,
  because the report was still marked as awaiting a decision. Now the report
  is saved as filed before the commit starts, so a repeat request is refused.
  The button also disables itself and shows **Filing…** until the request
  finishes.

### Upgrade steps

**In Build Studio** — rebuild the hub, run the full inject, and restart the
app.

**In each managed project** — nothing to do. To check for duplicates filed
earlier, look for backlog items with the same `reported_via:` report id.

---

## 2026-09-30 — An agent waiting for your answer says so; execution checks dependencies

### Changed

- **An execution run won't start if the story depends on work that isn't built
  yet.** If a backlog item's `depends_on` lists an item whose status is not
  Implemented or Done, the start is refused. The error names each such item
  and its status. A `depends_on` id with no backlog item counts too. Before
  this, the run started anyway, and the builder found the gap an hour later
  and stopped to ask. To build it anyway, use the start dialog's override (or
  `{"override": true}`). Review runs are not affected.

### Fixed

- **An agent waiting for your answer was shown as failed.** When an agent
  stops at a question dialog, it produces no output, and after 15 minutes the
  idle timeout marked it `error`. For task-execution agents it got worse.
  The "waiting for your decision" check never looked at them, so the banner
  said "task_execution cannot advance — All 1 agent(s) failed" and suggested
  a relaunch. A relaunch would have thrown away the agent's context. Now:
  - the idle timeout leaves a waiting agent running, and an agent already
    marked `error` this way goes back to running;
  - the banner says the agent is waiting for your decision, shows the question
    and its options, and has an **Open terminal to answer** button;
  - the agent card and the task row show **⏸ Waiting for your answer**, with
    the question, instead of Error/Relaunch.

### Upgrade steps

**In Build Studio** — rebuild the hub, run the full inject, and restart the
app (`cd packages/hub && npx next build`, then
`cd packages/desktop && node inject-resources.js`).

**In each managed project** — nothing to do. `depends_on` is already part of
the backlog item format. Check that it names only prerequisites that must be
built first, since it is now enforced.

---

## 2026-09-30 — Support-filed items pass a project's docs lint

### Fixed

- **A bug filed through Support was left uncommitted, and then blocked your
  next commit, in a project that lints docs on commit.** The triage agent
  returns the item's body as markdown, and Build Studio writes the file and
  auto-commits it. Agents often put a list straight under a bold lead-in
  (`**Observed:**` then `- …`), which markdownlint rejects (MD032). The
  project's pre-commit hook refused the auto-commit. The item stayed in the
  working tree with a note on the support report, and the next commit of
  anything tripped over it. Build Studio now tidies the body before writing
  it:
  - a blank line before a list;
  - blank lines around headings and code fences;
  - runs of blank lines collapsed to one.

  Code blocks are left untouched. The triage prompt also asks for linter-clean
  markdown.

### Upgrade steps

**In Build Studio** — project-server only:

```bash
cd packages/desktop && node inject-resources.js --sync-only
```

Then restart the project-servers.

**In each managed project** — nothing to do. An item filed before this, still
uncommitted, can be fixed with the project's own linter, e.g.
`npx --yes markdownlint-cli2 --fix docs/backlog/<ID>.md`.

---

## 2026-09-30 — A blocker only you can clear says so

### Changed

- **When a blocking finding can only be cleared by you, the run now says
  "Waiting on you: owner action required" and lists what to do.** Some
  review findings aren't development work: a check that needs your own
  device or accounts, a store-console action, a product decision. The fix
  planner correctly plans no agent task for them. But a gate that catches
  planners dodging findings then blocked the run with "0 tasks against a
  blocker is usually rationalisation", while the planner's explanation of
  what you had to do sat unread in its report.
  - The fix planner is now told to put such steps under `### Owner action
    required` instead of inventing a task (whose evidence an agent could only
    fake).
  - When an empty plan has that section, the step records it as
    `ownerAction`. The workflow view shows it as its own card with the steps
    rendered, and **Done or deferred — continue** records your note as the
    reason. The needs-attention banner (reason `owner_action`) shows the steps
    too.
  - An empty plan *without* that section still gets the old gate and error.
  - Planners that wrote the older `**Owner action …:**` lead-in are recognised
    as well.

### Upgrade steps

**In Build Studio** — hub and project-server changed:

```bash
cd packages/hub && npx next build
cd packages/desktop && node inject-resources.js
```

Then restart the app and the project-servers.

**In each managed project** — nothing to do.

---

## 2026-09-30 — Continuing past a round cap no longer skips the review

### Changed

- **Continuing at a round cap now does exactly what the loop would have done
  without the cap.** The cap is a guard against a loop that never converges,
  not a verdict, so continuing must not change the outcome. Before, it did:
  - **Execution runs:** the cap fires right after a fix round. "Force
    Continue", whose text promised "re-merge and re-review", ran the source
    step's *approve* instead. The last fix round went unreviewed, and the
    review's open findings were accepted without being shown. In one real run
    a BLOCKING final-review finding went to merge that way. **Continue** now
    sends the latest fixes back to the review that raised the findings. If it's
    clean, the run moves on; if not, the fix loop carries on.
  - **PRD review runs:** the cap fires after the PM's revision. The primary
    button moved on to companion specs. **Continue reviewing** now runs the
    next review round.
  - **The guard counts afresh** after you continue, so it pauses again after the
    same number of rounds. The run's own round number is no longer reset to 1
    (execution runs used to do that, which made the next re-validation read as
    a first run to its agents).
- **Leaving the loop early is a separate, explicitly named button:** **Accept
  open findings & move on** (execution) or **Stop reviewing → companion
  specs** (PRD review), sent as `skip`. Accepting is still recorded on
  `wf.capOverrides`. Bug-fix runs have no accept path, and their cap only
  continues, as before.
- API: at `review_cap_reached`, `approve` (and the older `another_round`) means
  continue; `skip` means accept or stop. Scripts that sent `approve` to accept
  findings must send `skip`.

### Known issues

- The project-kickoff review still moves on to DevOps init by itself when it
  reaches the cap, without asking. It runs once per project and was left as is.

### Upgrade steps

**In Build Studio** — hub and project-server changed:

```bash
cd packages/hub && npx next build
cd packages/desktop && node inject-resources.js
```

Then restart the app and the project-servers.

**In each managed project** — nothing to do.

---

## 2026-09-29 — QA skips the iOS suite when a branch doesn't touch the app

### Changed

- **The server-run native test suite now runs only when the branch touches
  what the app is built from.** In a project with a simulator configured,
  every QA round ran the iOS unit suite first, about 7 minutes of the one
  simulator, even for a story that only changed the web app. QA now compares
  the branch with the default branch and runs the suite when any of these
  changed:
  - the folder holding the `.xcodeproj`, e.g. `ios/`;
  - any file the Xcode project references outside that folder, read from
    `project.pbxproj`. This is how shared contracts such as
    `contracts/nutrient-fields-v1.json` reach the app and its tests;
  - anything listed in the new `qa_validation.native_suite_paths`.

  Otherwise the suite is skipped, the QA agent is told it was skipped on
  purpose and why (and not to run xcodebuild or report it as a check that
  could not run), and the step records `nativeSuiteSkipped`. If the diff
  can't be read, the suite runs.

```yaml
qa_validation:
  native_suite_paths:      # optional: more paths that should trigger the native suite
    - shared/rules/
```

### Upgrade steps

**In Build Studio** — project-server only:

```bash
cd packages/desktop && node inject-resources.js --sync-only
```

Then restart the project-servers.

**In each managed project** — nothing, unless the app depends on files outside
its project folder that the Xcode project does not reference directly (a
build script that copies them, say). List those in
`qa_validation.native_suite_paths`.

---

## 2026-09-29 — QA runs a project's own test runner, not Playwright by default

### Fixed

- **QA reported "a check could not run" after running `npx playwright test`
  in a project that doesn't use Playwright.** The QA prompt told every JS/TS
  project to run Playwright for E2E and to install its browsers. A project
  whose browser tests run inside Vitest got "No tests found", which QA filed
  as a gate that could not run, blocking a run whose tests had all passed.
  Build Studio now looks for a `playwright.config.*` (at the root, one level
  down, and in `packages/*`). With one, QA runs Playwright with that config.
  Without one, QA runs the project's own `package.json` test scripts, is told
  not to run Playwright, and is told that a runner the project doesn't use is
  not a check that could not run. The default "install Playwright browsers"
  setup step appears only when a config exists.

### Upgrade steps

**In Build Studio** — project-server only:

```bash
cd packages/desktop && node inject-resources.js --sync-only
```

Then restart the project-servers.

**In each managed project** — nothing to do.

---

## 2026-09-28 — QA no longer mistakes an agent's prompt for a running test suite

### Fixed

- **QA refused to run with "another xcodebuild test is already running on
  this machine" when none was.** The check searched every process's command
  line for `xcodebuild … test`. A Codex agent receives its whole prompt as a
  command-line argument, and a QA prompt names the xcodebuild command, so any
  QA agent running in any project counted as a test suite in flight. The check
  now looks only at processes actually named `xcodebuild`, and counts one only
  when its action is `test` or `test-without-building`. A scheme or
  `-only-testing:` value containing "test" does not count.

### Upgrade steps

**In Build Studio** — project-server only:

```bash
cd packages/desktop && node inject-resources.js --sync-only
```

Then restart the project-servers.

**In each managed project** — nothing to do.

---

## 2026-09-28 — Stop tmux from crashing and taking every session with it

### Fixed

- **Every agent, drafting session and Build Studio terminal vanished at once,
  and steps reported "Session lost — the tmux session is gone".** The tmux
  server itself crashed: a segfault in tmux 3.6a, three times in four days,
  with the same stack each time (`server_kill_window` →
  `server_destroy_session_group` → `session_destroy` → `notify_session` →
  `cmd_find_from_nothing`). It happens when a session that is still in a
  session group is destroyed by killing its last window. Build Studio creates
  that shape: the hub's terminal attaches through a `view-*` session grouped
  with the agent's session, and that view lives as long as the agent window.
  Build Studio now removes the grouped view sessions before anything that can
  destroy a session (killing its last window, or the session itself), so a
  session is never destroyed while grouped. Upgrading tmux does not help yet.
  Upstream lists the matching fix ("grouped sessions sometimes being left as
  unusable command targets while they are being killed", issue 5180) for 3.8,
  not 3.7c.

### Upgrade steps

**In Build Studio** — project-server only:

```bash
cd packages/desktop && node inject-resources.js --sync-only
```

Then restart the project-servers. If tmux crashes before then, check
`~/Library/Logs/DiagnosticReports/tmux-*.ips`. The fix is for this exact
stack.

**In each managed project** — nothing to do.

### Known issues

- The crash did not reproduce on a scratch server with a detached or attached
  view, so its exact trigger is not pinned down. The fix does not depend on
  it: the crashing function is only reached when the session being destroyed
  is still grouped, and it no longer is.

---

## 2026-09-28 — No "task overrun" escalation on a monolithic build

### Fixed

- **A monolithic build was flagged after 45 minutes as "task 1 has been
  running without POSTing feedback. Likely an oversized task", with
  Force-complete and Kill-and-skip offered.** That rule is for fine-grained
  runs, where one task running 45 minutes is a warning sign. In a monolithic
  run the single task is the whole PRD build, which normally takes hours, and
  Kill-and-skip would discard it. The rule now skips monolithic runs. Their
  health is already tracked by the run's own signals: minutes since the last
  commit, pane activity, and compaction.

### Upgrade steps

**In Build Studio** — project-server only:

```bash
cd packages/desktop && node inject-resources.js --sync-only
```

Then restart the project-servers. An escalation already raised stays until
dismissed.

**In each managed project** — nothing to do.

---

## 2026-09-28 — The drafting panel's minimised state is per project

### Fixed

- **Minimising the drafting panel in one project minimised it in every
  project.** The state was saved under one browser-storage key shared by all
  projects. It is now saved per project, so each project's panel stays the
  way you left it. Existing saved state is not carried over: each project's
  panel starts expanded once.

### Upgrade steps

**In Build Studio** — hub changed:

```bash
cd packages/hub && npx next build
cd packages/desktop && node inject-resources.js
```

Then restart the app.

**In each managed project** — nothing to do.

---

## 2026-09-28 — AC verification accepts a commit as evidence

### Fixed

- **AC verification blocked with "(no path cited)" on a MANUAL criterion
  that is about a commit.** A criterion such as "the commit message lists
  each change not taken, and why" is evidenced by the commit itself, and the
  verifier checked it with `git log`. The evidence gate only accepted file
  paths, so it treated the row as having no evidence. A MANUAL row may now
  cite `commit <hash>`. The gate accepts it when that commit exists in the
  project's repository, and reports it by hash when it doesn't. Only a hash
  introduced by the word "commit" counts, so a stray hex string such as a
  colour value is never mistaken for one.

### Upgrade steps

**In Build Studio** — project-server only:

```bash
cd packages/desktop && node inject-resources.js --sync-only
```

Then restart the project-servers.

**In each managed project** — nothing to do.

---

## 2026-09-27 — Desktop apps can show QA their screens: `features.screenshot_command`

### Added

- **`features.screenshot_command`: the project renders its own screens for
  QA and for the builder.** Visual smoke needs a rendered screen, and Build
  Studio could only get one from a browser (`playwright_cli`) or an iOS
  simulator. A desktop app has neither, so QA declared visual smoke "not
  applicable" and no agent ever looked at a screen it had built. For an
  Electron project that meant layout defects surfaced only when the owner saw
  them. A project can now name a command, with this protocol, run from the
  project root:

  ```
  <command> list                  # one view id per line ("id<TAB>description" allowed)
  <command> <view-id> <out.png>   # render that view to a PNG, exit 0
  ```

  With it set, QA captures every view the PRD adds or changes into
  `docs/pr-evidence/<PRD>/visual/`, opens each PNG, and reports layout defects
  as findings. A command that fails is reported as a gate that could not run,
  not as a defect. Roles that build UI (frontend, fullstack) are told to
  render and inspect their screens before reporting done, and to add a view id
  for any changed screen the harness lacks.

### Upgrade steps

**In Build Studio** — project-server only:

```bash
cd packages/desktop && node inject-resources.js --sync-only
```

Then restart the project-servers.

**In each managed project** — nothing, unless it is a desktop app without a
browser or simulator. Such a project writes a capture harness (for Electron,
on Playwright's `_electron`) and sets `features.screenshot_command` in
`.build-studio/config.yaml`.

---

## 2026-09-27 — A QA suite run no longer undoes changes made during it; owner-directed fix rounds

### Fixed

- **Switching auto-advance off while QA's test suite ran turned it back on by
  itself, and any other change made during the run could be reverted too.**
  The server-run suite kept the copy of the workflow it loaded when it started
  and saved that copy on every progress update, which on an iOS suite means
  every few seconds for up to hours. Anything changed in between went back to
  how it was at the start: the auto-advance switch, a relaunch, or a step the
  run had since moved on to. Progress and completion now re-read the current
  workflow before writing. A suite whose step was relaunched or moved on is
  recorded as finished without applying its result or starting a QA agent.

### Added

- **An owner-directed fix round from QA without a QA report.** If you stop a QA
  run on purpose (for example, the suite is moot until a change you want is
  made), `send_to_devs` used to refuse for lack of a QA report, and the only
  way on was to run the suite you had just stopped. It now accepts
  `{"action":"send_to_devs","override":true,"notes":"<what to fix>"}`. The notes
  become what the fix planner works from, the override is logged on the step,
  and the next QA round re-tests as normal. Without both the override and
  non-empty notes, the old refusal stands.

### Upgrade steps

**In Build Studio** — project-server only:

```bash
cd packages/desktop && node inject-resources.js --sync-only
```

Then restart the project-servers. A project-server restart stops a suite
that is running at that moment.

**In each managed project** — nothing to do.

---

## 2026-09-26 — A PRD referenced without the docs/ prefix is found

### Fixed

- **"VK-… references a PRD ("prds/PRD-….md") that does not exist on disk" when
  the file was there.** The `prd:` field is resolved from the repository root.
  An agent writing it from inside `docs/` tends to drop the `docs/` prefix, and
  the review then refused to start. When the path as written names nothing,
  Build Studio now also tries it relative to the docs directory, then by file
  name in `docs/prds/`, and takes the first one that exists. A path that
  matches nothing is still reported as missing. The `draft_prd` skill template
  now spells out the expected form (`docs/prds/PRD-042-short-name.md`).

### Upgrade steps

**In Build Studio** — project-server only:

```bash
cd packages/desktop && node inject-resources.js --sync-only
```

Then restart the project-servers.

**In each managed project** — nothing required: the resolver accepts both
forms. To give the skill the clearer wording anyway (per project, then commit):

```bash
sed -i '' 's|and its `prd:` field to the new file\.$|and its `prd:` field to the new file'"'"'s path from the repository root, e.g. `docs/prds/PRD-042-short-name.md`.|' .claude/skills/draft_prd/SKILL.md
```

---

## 2026-09-26 — The Publishing tab shows the queue before publishing is switched on

### Added

- **`content_publishing.after_push_command`: start a deploy after a publish.**
  For a project whose push does not deploy (production behind a manual
  `workflow_dispatch`), a scheduled post used to be pushed on time and then wait
  for someone to press Deploy, while the live check raised an alert. The new
  command runs from the project root after a successful push, for example
  `gh workflow run ci.yml --ref main`. It cannot go in `command`: that runs
  before the commit, so a deploy started there would ship the previous commit.
  It receives `BUILD_STUDIO_PUBLISH_ID`, `_SHA` (the pushed commit), `_BRANCH`
  and `_URLS`, and has its own timeout, `after_push_timeout_minutes` (default
  5). If it fails, the post stays published, since it is committed and pushed.
  The tab shows "deploy failed" with the log, and Monitor raises a
  `deploy-failed` alert that says to start the deploy by hand rather than
  publish again.

### Changed

- **Operations → Publishing now appears as soon as `content_publishing` is
  configured, whether it is on or off.** It used to need `enabled: true`, so the
  first time you saw the queue was after flipping the switch, and anything due
  was published within the minute. While off, the tab lists the staged posts
  with the state each would have and an "off" banner. Nothing is published,
  and `Publish now` is disabled. Projects with no `content_publishing` block
  still see no tab.

### Fixed

- **Resuming a paused draft of the same item told the agent to start a new
  one.** A draft ended before its PRD was written, then resumed from the same
  item, opened with "Next: draft a PRD for …". It now says to continue where the
  conversation left off and to re-check any file it had started.

### Upgrade steps

**In Build Studio** — hub and project-server changed:

```bash
cd packages/hub && npx next build
cd packages/desktop && node inject-resources.js
```

Then restart the app and the project-servers.

**In each managed project** — nothing to do.

---

## 2026-09-26 — A PRD renamed mid-run no longer blocks companion specs

### Fixed

- **A review run blocked on "No §10 Companion Specs section found in the PRD"
  when the PRD had one.** The run records its PRD path when it starts. If the
  PRD is renamed while the run is in flight (renumbered after colliding with
  another PRD, say) and the backlog item's `prd:` field is updated, the run
  kept reading the old path, found no file, and reported it as a missing
  section. Every workflow action now follows the backlog item's `prd:` field
  when the recorded file is gone. When there is nothing to follow, the step
  says the file does not exist instead of blaming the PM for a missing table.

### Upgrade steps

**In Build Studio** — project-server only:

```bash
cd packages/desktop && node inject-resources.js --sync-only
```

Then restart the project-servers.

**In each managed project** — nothing to do.

---

## 2026-09-26 — A resumed draft is told what changed since the last one

### Added

- **Drafting re-grounds a resumed session on what changed in the project.**
  The drafting conversation is kept across items and cleared by hand, so it can
  be weeks old, and everything it read is a snapshot. When Draft resumes it, the
  opening prompt now lists what changed since that session's previous draft:
  - new entries in the decisions log (`docs/project-state.md` → Key Decisions
    Log);
  - ADRs, PRDs and backlog items that are new or whose status changed, with the
    old status next to the new one, so "Superseded by ADR-…" stands out.

  Edits that leave a document's status unchanged are counted rather than
  listed. The session's own earlier drafts are included but tagged. Only
  committed history counts. A fresh session gets no delta, since it reads
  everything anyway. The delta currently applies only to Claude, the one CLI
  whose drafting sessions resume.

### Upgrade steps

**In Build Studio** — project-server only:

```bash
cd packages/desktop && node inject-resources.js --sync-only
```

Then restart the project-servers.

**In each managed project** — nothing to do. Projects that keep ADRs in
`docs/adrs/`, PRDs in `docs/prds/`, backlog items in `docs/backlog/` and a
"Key Decisions Log" table in `docs/project-state.md` get the full delta. Other
layouts get whatever parts match, and nothing breaks.

### Notes for forks

- `lib/draft-delta.js` reads the committed record only (`git log --since`, and
  the tree at the last commit before that time). Keep it that way: uncommitted
  edits are the owner's work in progress, not a change the project has made.

---

## 2026-09-26 — A CI-fix PR carries the fix, not your unpushed commits

### Fixed

- **Accepting a CI fix in PR mode opened a PR containing every unpushed local
  commit, and the fix never reached your local branch.** The fix branch was cut
  from the local HEAD. When local `main` ran ahead of `origin` (the normal state
  if you push rarely), the "fix(ci)" PR carried all of that in-flight work too:
  one real case was 24 commits and 78 files under a one-line title. After the
  PR was squash-merged, local `main` still lacked the fix, and the next rebase
  replayed the local history against a squash of its own early snapshot and
  conflicted. Now the fix is applied on the remote default branch in a
  throwaway worktree and pushed from there, so the PR holds exactly the agent's
  change. The same change is also committed on the local branch, so when the
  squash-merged PR is pulled back a rebase drops it as already applied. A fix
  that only works on top of unpushed commits is refused with a message saying
  so. The working tree is left as it was, and you push first or switch to the
  push strategy.
- **The CI-fix PR title was the agent's whole summary paragraph.** The title is
  now its first sentence, capped at 72 characters. The full summary goes in
  the PR body and commit body.

### Changed

- PR-mode accept runs `git fetch origin` first and opens the PR against the
  remote's default branch (`origin/HEAD`) explicitly.

### Upgrade steps

**In Build Studio** — project-server only:

```bash
cd packages/desktop && node inject-resources.js --sync-only
```

Then restart the project-servers.

**In each managed project** — nothing to do. If a project already has a
squash-merged CI-fix PR that swept in local commits, its local branch and
`origin` have diverged. Compare them before rebasing: files identical on both
sides can keep the local version.

---

## 2026-09-24 — Scoped QA runs the right UITest classes, finishes promptly, and moves on after a relaunch

### Fixed

- **A QA run with one failing test sat for up to ten minutes after the last
  test, looking hung.** On any failure xcodebuild collects a simulator
  sysdiagnose (`simctl diagnose`, 600 s timeout) before exiting, at 0% CPU,
  with the results already in the log. The server-run suite now passes
  `-collect-test-diagnostics never`.
- **A relaunched step finished but the run did not move on, with no error.**
  After three refused auto-advances on a step, auto-advance pauses that step.
  Relaunching the step did not lift the pause, so the fresh result was skipped
  silently. Relaunch now clears it, as re-enabling auto-advance already did.
- **QA halted with "the scoped XCUITest step ran 0 tests" when a changed UITest
  file declared classes not named after the file.** QA scoped the run to
  `<UITestTarget>/<file name>`, so a file such as `BasisUITests.swift` holding
  four classes (`TargetsStepUITests`, `EditorUITests`, …) produced a filter
  that matched nothing. xcodebuild reports that as a pass ("Executed 0
  tests"), and the new tests never ran. The class names are now read from the
  file: every class subclassing `XCTestCase`, or a project base class named
  `…TestCase`, is scoped. Base classes themselves are left out, and a file with
  no test class (shared support code) adds nothing.

### Upgrade steps

**In Build Studio** — project-server only:

```bash
cd packages/desktop && node inject-resources.js --sync-only
```

Then restart the project-servers.

**In each managed project** — nothing to do.

---

## 2026-09-22 — Approving a QA round cap no longer loops back into fix planning

### Fixed

- **Approving the fix-loop cap after `qa_validation` sent the run back into
  `fix_plan` with the same findings, instead of moving on.** The cap's approve
  delegated to QA's own approve, whose strict gate re-read the round's failing
  test counts and refused. That left the run on a completed `qa_validation`
  step, which auto-advance evaluated from the same stale report and routed to
  `fix_plan` again — no fresh QA run, and a fix planner handed findings it had
  already seen fixed. It either invented "prove it" tasks or, honestly,
  returned none and tripped the 0-task gate. Approving the cap now passes the
  operator override the strict gate expects, and is logged on the step's
  `overrides` as well as `wf.capOverrides`.
- **The 0-task fix-plan gate over-counted findings.** A QA report with
  `Blocking: 7` and `9 failures` was reported as 16 blocking findings. The
  blocking line is the triaged count; the raw failure count is only used when
  there is no blocking line.

### Upgrade steps

**In Build Studio** — project-server only:

```bash
cd packages/desktop && node inject-resources.js --sync-only
```

Then restart the project-servers.

**In each managed project** — nothing to do.

### Known issues

- "Another round" at a `qa_validation` cap re-runs QA against HEAD, which is
  the right choice when the last fix round claims green. Approving the cap
  accepts the outstanding findings and does NOT re-run the suite: the branch
  merges on the last fix round's own scoped verification. Pick "Another
  round" when what is missing is proof, not fixes.

---

## 2026-09-21 — Agents no longer leave feedback payload files in the project

### Fixed

- **Untracked files such as `.qa-review-feedback.json` or
  `.tmp-qa-feedback-<prd>.json` appeared in a project's root after a review.**
  An agent whose feedback is long writes the JSON body to a file and posts that
  file — sensible, since inline shell quoting mangles long payloads. Nothing
  told it where to put the file, so it used the project directory and left it
  there. On the default branch that is an untracked file, which blocks the next
  execution run and gets swept into a careless commit. Every agent that reports
  feedback is now told to create the file in the system temp directory and
  delete it after a successful POST. The fix planner's file instruction names
  the same location.

### Upgrade steps

**In Build Studio** — project-server only:

```bash
cd packages/desktop && node inject-resources.js --sync-only
```

Then restart the project-servers.

**In each managed project** — delete any leftovers once; they are copies of
feedback the server already recorded:

```bash
git status --short | grep -E '^\?\? \.?[^/]*(feedback|qa-review)[^/]*\.json$'
```

---

## 2026-09-20 — The drafting panel's Close button is now "End draft"

### Changed

- **`Close` on the drafting panel is relabelled `End draft`.** It does what it
  did: exits the drafting agent, keeps the conversation for the next draft to
  resume, and releases the one-draft-at-a-time lock. "Close" read as closing the
  panel, which left it unclear how to get the Draft buttons back. The
  server's refusal message no longer points at the removed `Start fresh` button.

### Upgrade steps

**In Build Studio** — hub and project-server changed:

```bash
cd packages/hub && npx next build
cd packages/desktop && node inject-resources.js
```

Then restart the app and the project-servers.

**In each managed project** — nothing to do.

---

## 2026-09-20 — Scoped QA no longer aborts when a new UITest sits in a subfolder

### Fixed

- **QA halted with "no tests were executed (0 passed, 0 failed)" after a run
  that lasted under a second.** When a change adds or edits XCUITest files, QA
  scopes the run to the unit-test target plus those classes. The class
  identifier was built from the file's parent directory, so a test filed in a
  subfolder of the UITest target (`ios/AppUITests/Onboarding/FooUITests.swift`)
  became `-only-testing:Onboarding/FooUITests`. xcodebuild rejects an unknown
  target while loading the project, so nothing ran — not even the unit tests.
  The target is now the path segment that names the UITest target. Changed
  files in a UITest target that declare no `XCTestCase` (shared support code)
  are no longer passed as test classes.

### Upgrade steps

**In Build Studio** — project-server only:

```bash
cd packages/desktop && node inject-resources.js --sync-only
```

Then restart the project-servers. A workflow already halted on this needs its
QA step relaunched after the restart.

**In each managed project** — nothing to do.

---

## 2026-09-20 — Scheduled content publishing, per project

### Added

- **A scheduled job that publishes staged blog posts when their date arrives.**
  Off by default; a project opts in with `content_publishing.enabled: true`.
  While the project is running, Build Studio checks its staged directory and
  publishes every draft whose `publish_date` has been reached. A date that
  passed while Build Studio was closed is published at the next start. A draft
  with no `publish_date` is never published by the timer.
- **Operations → Publishing**, shown only in projects that enabled it: what is
  scheduled, drafts waiting for a click (`Publish now` — also for publishing a
  dated post early), failures with their reason and log, and a history of every
  attempt.
- **Failures are loud and logged.** A failed publish is never retried by the
  timer — it raises a Monitor alert naming the log file, which holds the full
  command output, so an agent can be pointed at it. `Retry` in the tab is the
  only way it runs again.
- **A background check that the post is actually live.** "Published" means the
  push succeeded. Afterwards the live URL is polled for up to
  `verify_timeout_minutes`; if it never answers, a Monitor alert says so.

### How publishing works

Build Studio knows nothing about your site. It runs **your** command with the
staged files of one post as arguments, and expects one line per file on stdout:

```
PUBLISHED<TAB><staged path as given><TAB><live url>
```

and exit code 0. Anything else is a failure. On success Build Studio stamps the
staged files (`status: published`, `posted_to`, `publishedAt` — no other key is
touched, the file is line-edited, never re-serialised), commits exactly the
paths the publish changed, and pushes the default branch. `<slug>.md` and
`<slug>.<lang>.md` are one post and are published together.

It publishes only while the project's checkout is on its default branch. During
an execution run on a feature branch the publish is deferred to the next check,
and the tab says why.

```yaml
content_publishing:
  enabled: true
  command: node scripts/publish-blog-post.mjs   # required
  staged_dir: docs/marketing/content/staged     # default
  publish_time: "08:00"                         # local time on the publish date
  check_interval_minutes: 15
  command_timeout_minutes: 10
  verify_url: true
  verify_timeout_minutes: 20
```

The config is re-read on every check; changing it needs no restart.

### Upgrade steps

**In Build Studio** — hub and project-server changed:

```bash
cd packages/hub && npx next build
cd packages/desktop && node inject-resources.js
```

Then restart the app and the project-servers.

**In each managed project** — nothing, unless you want the feature. To use it:
write a publish command that follows the protocol above, put staged posts in
`docs/marketing/content/staged/`, and add the config block. The history file
`.build-studio/publish-history.jsonl` is ignored automatically on first use.

### Known issues

- A publish command that fails halfway can leave uncommitted files behind.
  Build Studio reports them (tab and alert) but does not delete them — it cannot
  know they are safe to remove — and a dirty default branch blocks the next
  execution run until they are dealt with. Write the command so it cleans up
  after itself on failure.
- The job runs inside the project-server, so nothing is published while the
  project is stopped. The catch-up at start covers this.

### Notes for forks

- `lib/content-publish.js` must never throw out of `publishPost`, and must keep
  committing a pathspec of only the paths the publish itself changed. It runs on
  a checkout the owner may be working in.
- A deferred publish is deliberately not written to history; only real attempts
  are.
- `lib/ignore-rule.js` is now the single place that adds a `.gitignore` line for
  a runtime state file. New state files should use it before their first write
  and commit the change on its own.
- Monitor accepts `deps.extraAlerts()` — a feature contributes derived alerts
  without the monitor knowing about it.

---

## 2026-09-20 — Drafting ignores its own state file in projects that predate it

### Fixed

- **`.build-studio/draft-state.json` showed up as an untracked file, and got
  committed.** Onboarding writes the ignore rule, but only when a project is
  onboarded, so a project that predates the drafting feature never received it.
  Its first drafting session left an untracked state file, and the next
  sweep-all commit picked it up. Drafting now adds that one line to the
  project's `.gitignore` before it first writes state, and commits the change
  immediately with a pathspec-scoped commit — a modified `.gitignore` on the
  default branch would otherwise block the next execution run.

### Upgrade steps

**In Build Studio** — project-server only:

    cd packages/desktop && node inject-resources.js --sync-only --restart-projects

**In each managed project** — nothing to do for a project that has never
drafted; the rule is added on first use. A project where the file is **already
tracked** needs it untracked once, and note the form — a pathspec commit takes
the working-tree state and silently ignores a staged deletion:

    git rm --cached .build-studio/draft-state.json
    git commit -m "chore: stop tracking drafting state"     # no path argument

## 2026-09-19 — A tmux call can no longer freeze a project-server

### Fixed

- **The project-server could deadlock against its own tmux command and stop
  answering entirely.** Every tmux call is synchronous, and the same process is
  the reader of the ptys attached tmux clients write to. So: a sync call blocks
  the event loop, tmux tries to redraw an attached client, the pty's reader is
  the blocked process, the pty fills, tmux blocks on the write, and the call
  never returns. Observed with a drafting terminal attached — `tmux send-keys`
  hung for minutes and HTTP stopped responding altogether.

  Tmux calls now carry a 5-second timeout. The real remedy is asynchronous tmux
  calls, which is a larger change than this warrants today; the timeout turns a
  permanent freeze into a brief hiccup and a visible error, and lets the pty
  drain so the deadlock clears itself.

- **Close did nothing on a session whose agent had already exited.** It sent
  `/exit` in both cases, but a pane with no agent is a bare shell, which does
  not understand it — the shell printed `command not found` and the window
  stayed open. A running CLI is still asked to exit itself, so it can finish
  writing; a shell has its window closed instead.

### Known issues

- Tmux operations remain synchronous. The timeout bounds the damage but the
  deadlock is still reachable, briefly, whenever a terminal is attached.

## 2026-09-19 — The drafting session is a terminal you keep open

### Changed

- **The drafting panel sits above the filter bar and minimises rather than
  hides.** It is a fixture of the backlog view — a terminal you keep open while
  you work — not something that appears under the row that started it. Minimised
  it collapses to one line naming the ticket, whether the session is running or
  idle, and how long it has been open. Clicking Draft always maximises it.

  It renders only when a session exists, so an empty box never pushes the list
  down, and the minimised state is remembered: a panel that un-minimises itself
  on every reload is worse than no memory at all.

- **End session is now Close.** The old name suggested discarding. It closes a
  terminal: the conversation is kept and the next draft resumes it. Its two real
  effects are releasing the one-at-a-time lock and freeing the agent's
  ~300–450 MB and its pty.

- **Start fresh is gone.** `/clear` in the terminal is the canonical way to drop
  context, and a button duplicating a CLI's own command is a button that can
  disagree with it.

### Fixed

- **The terminal stayed attached to a pane that had been replaced.** The window
  is called `draft` for the life of the project, but launching kills and
  recreates it, and the terminal only watched the name — so after moving to the
  next story it showed a dead pane. Sessions now carry a launch stamp the
  terminal keys on.

## 2026-09-19 — Hiding the drafting panel sticks, and says so

### Fixed

- **Hide did not hold.** It cleared the session from the page, and the status
  poll — seeing a live window — put the panel straight back, so hiding lasted
  under ten seconds and read as the button being ignored. Hiding is now an
  intent tracked apart from whether a session exists.

- **The drafting terminal could not attach after the move to one session per
  project.** The window is named `draft` now, but the terminal's lookup still
  searched only the older per-item map, so every attach answered
  `No agent "draft" found in the active workflow or run`. Both shapes resolve;
  the older one is kept because a state file written before the change still
  carries it.

### Added

- **A hidden session shows as one line, with a Show button.** Without it a
  hidden session was invisible: the panel gone, the Draft buttons disabled
  because an agent held the lock, and nothing on screen saying why or offering a
  way back. The line reports whether the session is running or idle.

## 2026-09-18 — Drafting keeps one conversation per project

### Added

- **Drafting sessions persist and resume.** A project has ONE drafting session.
  When the previous draft has finished, the next Draft click resumes that same
  conversation with the CLI's resume flag rather than starting over — context
  kept across drafts, which is what the feature was asked for, since related
  stories touch related areas.

- **One draft at a time.** While a drafting agent is running, every Draft button
  is disabled and says which item is in the way; the API refuses a second start
  with a 409. Previously a second click replaced the running conversation, and
  briefly afterwards it typed the new item into it — fine mid-answer, wrong when
  the agent was sitting on a menu, where the text would have been read as the
  menu choice. There is no need for two drafts at once in one project, so the
  case is removed rather than made careful. The buttons re-enable on their own
  once the agent finishes.

- **An End session button.** Three controls, three different things: **Hide**
  closes the view and leaves the session running; **End session** stops the
  agent but keeps the conversation, so the next draft resumes it; **Start
  fresh** abandons the conversation entirely.

  End exists because Hide made finishing ambiguous. A completed draft whose
  agent was still sitting at its prompt looked identical to one in progress, so
  it held the one-at-a-time lock and disabled every Draft button — and typing
  `/exit` into the pane was the only way out, which is not something a button
  should require you to know. Ending sends the CLI's own exit rather than
  killing the window, so a CLI part-way through writing a file can finish.

- **The panel shows the session's age and how many items it has covered**, and
  carries a **Start fresh** button. The boundary is per project, cut by hand
  when the subject changes; nothing expires a session on its own, so that button
  is the scissors. It confirms first, because the old conversation cannot be
  resumed afterwards.

### Changed

- **The drafting window is named per project, not per item.** A window per item
  gave every draft a fresh conversation that had to be told the same things
  again — the opposite of what drafting is for.

### Known issues

- **Only claude can be resumed.** codex has no session-pinning equivalent, and
  OpenCode can continue a session but cannot be told which id to use when
  starting one. Both therefore start fresh every time; `sessionPinFlag` and
  `sessionResumeFlag` in `shared/cli.js` are empty for them rather than
  pretending. Resumable is reported per session so the UI can say so.

### Upgrade steps

**In Build Studio** — hub and project-server both change: `npx next build`, then
the full inject, then restart.

**In each managed project** — nothing to do. An existing `draft-state.json` from
before this change is replaced on the next Draft click; it is gitignored and
regenerated, so nothing needs cleaning up by hand.

## 2026-09-18 — A running drafting session can be found again

### Added

- **The drafting panel is restored when you open the backlog.** The session
  lives in tmux, not in the page, so it survives a reload — but the panel only
  appeared straight after a successful Draft click, which meant a reload, or the
  terminal failing to attach once, left a live session with no route back to it
  from the hub at all. Found the hard way: a session sat waiting for an answer
  while the only way to reach it was `tmux attach`.

- **`GET /draft` reports liveness and prunes what is gone.** Whether a window
  still exists is read from tmux rather than tracked, because the window is the
  truth and anything the state file believed could only be out of date. Entries
  whose window has gone are dropped as they are found, which also stops the file
  growing a row per draft ever started.

  Sessions are also marked `agentRunning`: a pane whose agent has exited is a
  shell at a prompt, which is worth telling apart from one still in conversation.

### Known issues

- **Clicking Draft on an item that already has a live session kills it.** Window
  creation deduplicates by name, so a second draft of the same item replaces the
  first and its conversation is gone — there is no resume yet. The restored panel
  makes the live session reachable, which is most of the need, but the button
  itself is still destructive. Resume is increment 2.

## 2026-09-18 — Agent terminals no longer leak pty descriptors

### Fixed

- **Opening agent terminals eventually exhausted the machine's pty pool.** macOS
  caps ptys system-wide (`kern.tty.ptmx_max`, 511 by default). One
  project-server was found holding **466** of them with zero child processes —
  every attach it had ever served, still allocated. Past that ceiling nothing on
  the machine can open a pty: terminals fail with `posix_spawn failed`, and so
  does anything else that needs one, including `tmux` and the test suite.

  Two defects, both needed to produce it:

  1. **node-pty leaks one descriptor per pty, and no call we can make releases
     it.** Each pty opens *two* handles on the same fd (a `tty.ReadStream` and a
     write stream). Measured on node-pty 1.1.0: `kill()` frees one, `destroy()`
     frees one, both together free one, and destroying the streams by hand frees
     one. The second is never released. The server now calls `destroy()` rather
     than `kill()` because it is the more correct call, **but that is not a fix**
     — it moves nothing. Long-standing, and invisible while terminals were opened
     by hand and one at a time.
  2. **The drafting terminal reconnected on a timer.** It rendered inside
     `SortableItemRow`, which is defined inside `BacklogTab` and therefore gets a
     new identity on every render, so React remounted every row. The backlog
     polls every 30s, so the terminal reattached twice a minute — roughly 120
     leaked descriptors an hour. It now renders at the tab's top level, where its
     position in the tree is stable.

  Defect 1 makes every attach cost one descriptor for the life of the server;
  defect 2 made attaches happen 120 times an hour. Either alone is survivable,
  which is why this surfaced only after drafting shipped.

  **The leak is now bounded.** Agent terminals share one pty per WINDOW, kept
  alive between viewers, so opening the same terminal ten times costs one
  descriptor rather than ten. The pty is released when it exits — when its window
  or session goes away — so a finished run reaps its own. What remains is one
  descriptor per window ever viewed, against a ceiling of 511, instead of one per
  attach. Measured: eight attach/detach cycles cost one pty where they used to
  cost eight.

  Viewers of the same window now share a view, including input. Joining replays
  the recent buffer, so a late viewer sees the pane instead of a blank screen.

### Known issues

- node-pty 1.1.0 leaks one descriptor per pty regardless of how it is closed, so
  a server still accumulates one per agent window ever viewed, against a ceiling
  of 511 (`sysctl kern.tty.ptmx_max`). Restarting the project-server releases
  them. To check one: `lsof -p <pid> | grep -c ptmx`. Closing it entirely needs
  node-pty 1.2, which is beta-only today — deliberately not taken, since it is a
  native module underneath every terminal in the app.

### Upgrade steps

**In Build Studio** — the usual inject and restart. A server already holding
leaked descriptors keeps them until it restarts, which the deploy does anyway.

**In each managed project** — nothing to do.

## 2026-09-17 — Drafting state is no longer committed into managed projects

### Fixed

- **`.build-studio/draft-state.json` was not gitignored.** It is machine-local
  runtime state — tmux session and window names, timestamps — exactly like
  `workflow-state.json` and `run-state.json`, which are both ignored already.
  The drafting feature added the file without the matching ignore rule, so the
  first session committed it and every later one showed as a diff. Added to the
  scaffolded pattern list.

### Upgrade steps

**In each managed project** — a project that has already run a drafting session
has the file tracked. Untrack it once:

    git rm --cached .build-studio/draft-state.json
    echo '.build-studio/draft-state.json' >> .gitignore

Onboarding writes the pattern for projects that have not run one yet. Prompt
files were already covered by the existing `prompt-*.txt` rule.

**In Build Studio** — nothing beyond the usual inject; the change is in the
onboarding scaffold, which runs per project.

## 2026-09-17 — The Draft button shows the session it starts, and logs it

### Added

- **A drafting session now appears inline under the backlog item**, as a live
  terminal you can type into, instead of starting silently in the background.
  Launching it invisibly is what made the button read as broken on first use:
  the window opened and the agent ran, and nothing on screen said so. Hiding the
  view closes the view, not the session.

- **The drafting pane is piped to a log**, as workflow agent panes already are,
  at `tmp/.logs/draft-<item>.log`. Without it the pane was the only record, and
  a launch that failed before the CLI started left nothing to read — diagnosing
  the first real failure meant digging through tmux scrollback, which lives only
  as long as the window.

## 2026-09-17 — Bugs no longer offer a Draft button

### Fixed

- **The Draft button did nothing on a project using a `[1m]` model.** The launch
  line is typed into the pane's interactive shell, which is zsh, and zsh globs
  unquoted arguments — so `--model claude-opus-5[1m]` failed with
  `zsh: no matches found` before the CLI started. The tmux window opened, the
  session was recorded, and the pane sat at a bare prompt, so the button looked
  inert. Flag values are now quoted. (The workflow launcher never hit this: it
  writes a script and runs it under bash, which passes an unmatched glob through
  literally.)

- **Bug items in `Backlog` showed a Draft button**, though bugs have no PRD:
  their lifecycle goes straight from `Backlog` to a bugfix run. Clicking it
  would have opened a session to write a document nothing reads. The button is
  now shown only on Features and Tasks, which share the PRD lifecycle, and
  `POST /draft/start` refuses a Bug with a 409 before opening any window.

### Upgrade steps

**In Build Studio** — hub and project-server both change:

    cd packages/hub && npx next build
    cd packages/desktop && node inject-resources.js

Then restart the Electron app and Start each project.

**In each managed project** — nothing to do.

## 2026-09-14 — A Draft button opens a drafting session in the dashboard

### Added

- **Backlog items in `Backlog` with no PRD get a Draft button**, beside Review
  and Execute. It opens an interactive session you talk to, in the dashboard's
  own terminal panel, instead of a terminal you opened yourself in a session the
  engine knew nothing about. Drafting is where the product gets shaped, and it
  was the only step of the cycle living outside the dashboard.

  **It does not consume the workflow slot.** A project allows one active
  workflow, and the established practice is to draft with review and execution
  rounds in between — a drafting session holding the slot would forbid exactly
  the interleaving it exists to support. It runs in its own tmux session
  (`draft-<project>`), touches no workflow state, and cannot make
  `POST /workflow/start` answer 409.

  The CLI, model and effort come from the `plan` step group through the shared
  CLI switch, so a project that moves planning to another model moves drafting
  with it. Nothing is hard-coded to `claude`.

- **A skill whose name contains an underscore is now recognised as a skill.**
  The skill-reference pattern allowed only letters, digits and hyphens, so
  `draft_prd` — scaffolded into every project — could never match it. Written
  backticked it failed the skill pattern; written `/draft_prd` it matched the
  *command* pattern and resolved against `.claude/commands/`, where a skill does
  not live. Either way the reference inlined nothing, silently, and a codex or
  opencode agent invented its own substitute. That is the precise failure the
  inlining exists to prevent, and it affected any prompt referencing that skill,
  not only drafting.

### Known issues

- **Increment 1 of four.** There is no continuity between drafts yet: each
  Draft opens a fresh conversation. Session persistence, skill distribution to
  the other CLIs, and delta re-grounding on resume are the remaining increments.

- **An item that already has a PRD is refused** (409, naming the existing PRD).
  Re-drafting is legitimate when a story's scope changed, but it silently
  replaces a reviewed document, and two drafting affordances on one story is an
  unresolved UI question. Deferred rather than guessed at.

### Upgrade steps

**In Build Studio** — hub and project-server both change:

    cd packages/hub && npx next build
    cd packages/desktop && node inject-resources.js

Then restart the Electron app and Start each project.

**In each managed project** — nothing to do. Drafting state lives in a new
`.build-studio/draft-state.json`, created on first use. Projects wanting
drafting on a different model can regroup `draft_prd` in `step_groups`.

### Notes for forks

`draft_prd` is a pseudo-step: it appears in `step_groups` so it resolves a CLI
through the same switch as every real step, but it has no workflow stage, no
gate and no feedback contract. Keep it that way — the plan's central argument is
that drafting has no intermediate states worth gating, and modelling it as a
workflow would mean inventing a step sequence for something that has none.

## 2026-09-14 — The scorecard measures rounds to converge, not the round cap

### Changed

- **The scorecard's `max round` column is replaced by `rounds`** — the mean,
  across runs, of how many rounds a role needed to settle. The old column was
  `max(round)` taken across *all* runs, which is a property of the run rather
  than of the role: it saturated at the review-round cap and read 4–6 on nearly
  every row, so it could not tell two roles apart. It looked like the metric the
  evaluation plan asked for and was not it.

  On existing data the new column separates immediately where the old one did
  not: the same role and step reading 3.75 in one project against 1.52 in
  another, on rows whose old column said 5 and 6. That difference is a
  configuration difference, and the project's command file is where it lives.

  No new instrumentation — this is a different aggregation of records already
  written. History therefore gains the metric retroactively.

  Read it beside `runs`: a mean over three runs moves a long way on one bad run.
  And for a step where several roles run together in one round — a review round —
  every role necessarily shares the round number, so there the figure separates
  projects rather than roles. The column's tooltip says both.

- `roundsToConverge` is **null**, not 0, when no run recorded a round.
  "Not measured" and "converged in zero rounds" are different claims, and
  reporting 0 would rank an unmeasured role as the best in the table.

### Upgrade steps

**In Build Studio** — hub and project-server both change:

    cd packages/hub && npx next build
    cd packages/desktop && node inject-resources.js

Then restart the Electron app and Start each project.

**In each managed project** — nothing to do. The metric is computed from
`scorecard.jsonl` records already on disk, so existing history is included.

### Notes for forks

The `maxRound` field is **gone** from the `/api/scorecard` payload, replaced by
`roundsToConverge`. A fork rendering the old field will show nothing; switch to
the new one rather than reinstating the max, which measured the round cap.

## 2026-09-13 — "Gate could not run: N/A" no longer blocks a healthy run

### Fixed

- **A verification step could not advance when the agent wrote a negative into
  the `**Gate could not run:**` line.** Agents treat the marker as a field to
  fill in rather than a line to omit, and any non-empty text counted as a
  blocker. Seen in a real run: the suite executed fully, 664/665 passed, one
  genuine blocking finding — exactly what the fix loop is for — alongside
  `**Gate could not run:** N/A — suite executed fully; no environment blockers.`
  The run stalled, and the message told the owner to fix an environment the
  agent had just certified as fine.

  An explicit negative (`N/A`, `none`, `nothing`, `no`, `-`, or one of those
  followed by a separator) now reads as the absent line it was meant to be. The
  matching is tight on purpose: a reason that merely *starts* with such a word —
  `no browser is available`, `nothing was listening on port 4000` — still
  blocks, because silently swallowing a real environment failure is the worse
  error of the two.

### Changed

- The instructions handed to gate agents now say explicitly to **omit** the line
  when every check ran, and not to write `N/A` into it. The line's presence is
  the signal.

### Upgrade steps

**In Build Studio** — project-server only:

    cd packages/desktop && node inject-resources.js --sync-only --restart-projects

Then Start each project in the hub. A run already stalled on this unblocks
without re-running the step: the stored feedback is re-parsed when you retry
`send_to_devs`.

**In each managed project** — nothing to do.

## 2026-09-12 — The scorecard scrolls, and shows which model a row ran on

### Fixed

- **The scorecard tab could not be scrolled.** The app shell is
  `h-screen … overflow-hidden` down to `<main>`, so the page never scrolls on its
  own and each tab supplies its own scroll container. This one set `padding`
  only, so everything below the fold was unreachable — invisible until enough
  runs accumulated for the table to outgrow the viewport, i.e. exactly when it
  became worth reading. It now matches `monitor-tab` and `model-tab`.

### Added

- **A `model` column.** The field was collected but never rendered, leaving the
  most common explanation for a cost difference between two otherwise-matching
  rows invisible. A row listing more than one model is shown slightly brighter
  with a tooltip saying so: its averages span different models, which is worth
  knowing before drawing a conclusion from them.

### Known issues

- `max round` is `max(round)` — the highest round the role appeared in, which is
  a property of the *run*, not of the role. It therefore reads 4–6 on nearly
  every row and cannot discriminate between roles. The metric worth having is
  convergence (rounds needed to settle), which is not what this measures.
  Unchanged for now; renaming or replacing it is a design decision, not a fix.

- Costs already recorded against a bare model alias stay unpriced. Rows carrying
  one show `(N gaps)` next to the cost, and with the model column those rows are
  now self-explanatory: every row with a gap contains a bare alias, every row
  without runs a fully-qualified id.

### Upgrade steps

**In Build Studio** — hub change, so `--sync-only` is not enough:

    cd packages/hub && npx next build
    cd packages/desktop && node inject-resources.js

Then restart the Electron app.

**In each managed project** — nothing to do.

## 2026-09-11 — An unpriced agent no longer takes down the project page

### Fixed

- **"Failed to load project" when opening a project.** The workflow view
  rendered each agent's `costUSD` without a guard, but that field is
  deliberately nullable — pricing returns null for an unpriced model rather than
  lying with 0. One unpriced agent threw `Cannot read properties of null
  (reading 'toFixed')` during render, and because it sits inside the project
  route, the error boundary swallowed the **whole page**. A missing cost now
  shows "not priced". The two sibling token fields in the same badge, and the
  project-level cost badge, were the same latent crash and are guarded too.

- **Agents running on a bare model alias were priced as unmeasured.** Pricing
  never consulted the alias table the launcher already resolves `--model`
  through, so `sonnet` and `opus` found no rate. This was not an edge case: a
  step with no explicit model falls back to `agent_defaults.model`, which
  defaults to the literal `opus` — so the most ordinary configuration on the
  platform recorded real token counts with a null cost. Measured on one run:
  eleven agents, every one unpriced. Pricing and launching now share one table.

  An unknown model is still reported as unpriced rather than guessed — that
  property is unchanged and pinned by a test.

### Upgrade steps

**In Build Studio** — this touches hub code, so `--sync-only` is NOT enough:

    cd packages/hub && npx next build
    cd packages/desktop && node inject-resources.js

Then restart the Electron app and Start each project.

**In each managed project** — nothing to do. Costs already recorded as null stay
null; they are historical records, not recomputed. New runs price correctly.

### Notes for forks

`token-pricing.js` now imports `MODEL_IDS` from `@build-studio/shared/cli` — the
same table `buildCliFlags` resolves `--model` through. Keep it that way: two
hand-maintained lists is how the aliases came to be unpriced. And treat every
`costUSD` render as nullable; the null is the honest answer, not a bug to
paper over.

## 2026-09-11 — A hung test suite is caught in minutes, and names the test

### Added

- **QA suite runs are now killed when they stop completing tests, not when they
  run out of time.** A hung test stops producing case transitions long before
  the 45-minute suite timeout, but the timeout could not tell "hung" from
  "slow" — so a hang cost the full 45 minutes and reported only "no verdict".
  Measured on 2026-09-08: a test hung 90 seconds into a run, and the 178 cases
  that had already passed were reported as progress right up to the kill, so
  nothing looked wrong for 44 minutes.

  After 5 minutes with no test case starting or finishing, the run is killed and
  reported as `stalled` — **naming the case that was running when transitions
  stopped**, which is the test that hung. That is the difference between "no
  verdict after 45 minutes" and one actionable line.

- **A runaway log is capped at 500 MB.** The same run wrote a 557 MB log that
  was 99.95% one repeated line. This is a disk backstop only — the stall check
  is what catches a hang, including a silent one that writes nothing.

### Changed

- A stalled or oversized run reports its own status rather than `timeout`, and
  both route to `**Gate could not run:**` — an environment outcome, not a defect
  a developer can fix. Sending one into the fix loop produces a task no
  developer can complete.

### Upgrade steps

**In Build Studio** — rebuild and restart so running servers pick it up:

    cd packages/desktop && node inject-resources.js --sync-only --restart-projects

Then click Start for each project in the hub.

**In each managed project** — nothing to do. The 5-minute stall window and
500 MB cap apply with no config change. Tune or disable per project in
`.build-studio/config.yaml` if a suite legitimately goes quiet for longer:

    qa_validation:
      suite_stall_minutes: 8     # 0 disables the stall check
      suite_log_cap_mb: 1000     # 0 disables the cap

### Notes for forks

The stall trigger is `caseActivity()` in `lib/qa-suite-run.js`, extracted so it
can be tested against real xcodebuild output. Its false-NEGATIVE direction is the
dangerous one — failing to see activity would kill a healthy suite — so a case
that merely *started* counts as activity, and the tests pin that alongside a
chunk of the real runaway log reading as no activity. Add new activity shapes
there, not to the watchdog.

## 2026-09-08 — A finished run commits its own scorecard row

### Changed

- **Completing a workflow now commits `.build-studio/scorecard.jsonl` itself.**
  Every finished run appends a row to that tracked file, which left the working
  tree dirty and blocked the next run until someone committed it by hand from
  the Operations tab — a manual step between every pair of runs, for a file no
  human writes or reviews. The run now commits it as
  `chore(scorecard): record <type> run`.

  The commit is **pathspec-scoped**: it records only `scorecard.jsonl` and
  leaves anything an agent has staged in parallel staged and uncommitted. It is
  also **advisory** — if git refuses (merge in progress, lock contention, no
  repo), the run logs the reason and finishes normally, leaving the row in the
  working tree exactly as before. Nothing about workflow completion can now fail
  on a git error.

  Opt out per project with `scorecard.auto_commit: false` in
  `.build-studio/config.yaml`.

### Upgrade steps

**In Build Studio** — rebuild and restart so the running servers pick it up:

    cd packages/desktop && node inject-resources.js --sync-only --restart-projects

Then click Start for each project in the hub.

**In each managed project** — nothing to do. Projects that already track
`scorecard.jsonl` get the automatic commit with no config change. If a project
has an uncommitted scorecard row right now, the next completed run commits it
along with its own.

**Note** — this only fires for projects where `scorecard.jsonl` is tracked and
inside the repo. A project whose `statePath` resolves outside the project root
is skipped with a logged reason rather than committed.

### Notes for forks

`lib/scorecard-commit.js` holds the decision and its guards; the workflow router
only logs the outcome. Keep it that way — the guards are unit-tested without
booting a workflow, which is why they are not inline in `writeWorklog`. It
shares `lib/scoped-commit.js` with support filing; that helper owns the
concurrency contract (pathspec limiting, lock retries, merge detection), so
new auto-commits should go through it rather than shelling out to git.

## 2026-09-06 — A run refuses to start against a simulator that isn't there

### Changed

- **Execution runs now check the pinned simulator before starting, not after.**
  Projects that set `simulator.destination` get a fast existence check on the
  start request; a destination that no longer resolves is refused with a 400
  naming the dead id and the `xcrun simctl list devices available` command to
  repin it. Retry with `{"override": true}` to start anyway. Projects with no
  `simulator.destination` are unaffected.

  This closes a real gap rather than a theoretical one. The same check already
  existed, but only inside the QA suite — the far end of a run. An Xcode update
  removes a simulator runtime, which deletes every device on it, so a pinned
  UDID silently stops resolving; the run then spends the whole implementation
  phase against a simulator that does not exist before anything notices.
  Measured here: three hours of `task_execution` lost this way.

  The check deliberately does **not** boot the device — it is one `simctl list`
  parse (~1s), because it runs synchronously on an HTTP start request where a
  three-minute boot would not be acceptable. Booting stays where it was, in the
  QA suite's preflight, by which point the device is known to exist.

### Upgrade steps

**In Build Studio** — project-server only:

    cd packages/desktop && node inject-resources.js --sync-only

Then restart the Electron app and any running project-servers.

**In each managed project** — nothing required, but worth checking once. If a
project pins `simulator.destination` by UDID, confirm the device still exists:

    xcrun simctl list devices available | grep "$(grep -o 'id=[0-9A-F-]*' .build-studio/config.yaml | cut -d= -f2)"

No output means the pin is stale and the next run will now be refused at start
(previously it would fail deep into QA instead). Repin it to a live device.

### Notes for forks

`checkSimulatorAvailable` is the cheap half of `preflightSimulator`, split out
of it and exported from `qa-suite-run.js`. Both are kept in one file on purpose:
they must agree about what "this device is usable" means, and preflight now
calls the check rather than repeating its guards. If you add a condition to one,
add it to the check, not to the boot path — the start gate is the half that
sees it first.

---

## 2026-09-05 — Codex agents report their cost, and unpriced models say so

### Added

- **A per-(role, step) scorecard, and a durable log behind it.** Every completed
  run now appends one record per agent to `.build-studio/scorecard.jsonl`, and
  `GET /api/workflow/scorecard` aggregates it: agents, runs, findings by
  severity, tokens, cost, median duration, CLIs and models per row.

  The question it exists to answer is comparative. A role's per-project command
  file is the thing that adapts it, and that file is hand-written and never
  evaluated — so a role needing 2.5 rounds to converge in one project and 1.1 in
  another is a configuration problem, and until now nothing could see it.

  **Its own log, not the snapshots.** Snapshots were the obvious source and the
  wrong one: they are capped at ten *files* per project and written per step
  transition, so one multi-step run fills the cap and evicts every earlier run.
  Measured here, 90 snapshot files held **12 distinct workflows**. A metric whose
  history depends on how many steps recent runs happened to have is not a
  metric. `?seed=1` back-fills from whatever snapshots survive, and says how many
  it found so thin history is not mistaken for a thin project.

  **No composite score.** Weighing cache reads against finding counts against
  duration would invent a precision the inputs do not have. Rows carry raw
  signals; comparing one role across projects is the analysis.

  Three states a single "cost" column would have flattened are counted
  separately — **priced**, **measured but unpriced**, and **unmeasured** (usage
  recorded before the 2026-08-22 attribution fix, which overstated one round by
  4.3x and, for Codex agents, was derived from Claude transcripts entirely).
  Those older numbers are treated as absent rather than averaged in.

### Fixed

- **Codex agents recorded no token usage at all.** Usage is read from an agent's
  own session transcript, keyed on a session id — and only Claude agents get one
  at launch, so every Codex agent reported nothing. The blind spot followed role
  assignment rather than being spread evenly: where a project runs its
  monolithic builder on Codex, the most expensive step in the run was the one
  with no cost attached.

  `codex exec` cannot be given a session id, but it prints the one it chose, and
  the launcher already pipes the pane to a log. That id now locates the rollout
  file, whose running totals give real input, output, reasoning, cache-read and
  cache-write counts. Measured on one historical code-review agent: **508,160
  cache-read tokens** that had been invisible.

  Deliberately *not* matched by time window. That is the attribution bug this
  repo already paid for — it charged each of six concurrent reviewers for all
  six plus the owner's own terminal session, overstating a round by 4.3x. When
  the id or the rollout cannot be found, the agent reports no usage rather than
  a plausible number.

- **Every agent, on every CLI, was priced as Sonnet 4.x.** The rate table had
  two keys, `opus` and `sonnet`, holding Opus 4.x prices, and resolved with
  `TOKEN_COSTS[model] || TOKEN_COSTS.sonnet`. No model id in actual use —
  `claude-opus-5[1m]`, `gpt-5.6-sol`, `openrouter/…` — matched either key, so
  everything silently fell through to the cheapest row, naming a model that was
  not being used. On one execution run that understated the true figure by about
  1.7x.

  Pricing now lives in `lib/token-pricing.js` with per-model rates including a
  **cache-read column**, which matters more than the rest combined: a measured
  run showed 28.4M cache-read tokens against 173K of output, a ratio near 200:1.

### Changed

- **An unpriced model now yields `costUSD: null`, not a guessed number.** There
  is no fallback rate. Project totals count those agents in a new
  `unpricedAgents` field instead of adding them as zero — a total that reads
  lower the less of a run is understood is the same failure as pricing it
  wrongly, only quieter.

- **Codex usage is priced on the model its rollout reports**, not on
  `agent.model` — the latter stores the literal string `codex` for these agents,
  which prices to nothing. This also gives the honest answer when the serving
  model differs from the configured one.

### Known issues

- Historical `tokenUsage` recorded before 2026-08-22 came from the old
  time-window attribution and is unreliable — Codex agents from that era carry
  numbers derived from *Claude* transcripts in the same directory. Any
  aggregation over old snapshots should exclude it; the `source` field on newly
  captured usage distinguishes what was measured properly.

### Upgrade steps

**In Build Studio** — project-server change only:

```bash
cd packages/desktop && node inject-resources.js --sync-only
```

Then restart the Electron app and any running project-servers.

**In each managed project** — nothing to do. Capture is automatic for Codex
agents from the next run. If a project uses a model not in the rate table, its
agents report tokens with `costUSD: null` and are counted in `unpricedAgents`;
add the model to `RATES` in `lib/token-pricing.js` to price it.

---

## 2026-08-29 — Pick the builder role per run, instead of by config-file order

### Added

- **A PRD can name its own implementation track.** Add a `**Role:**` line to the
  PRD's header block and every execution run of it builds under that role — from
  the workflow view, the backlog tab, or a raw API call:

  ```markdown
  **Status:** Draft
  **Owner:** PM
  **Role:** Android Dev
  ```

  The value accepts a role name, its skill, or the slash form (`Android Dev`,
  `android_dev`, `/android_dev`) — the same matching a backlog item's `role:`
  already gets. A backlog item's `role:` is used when the PRD says nothing.

  The start view reads it as you type the input and **preselects** the picker,
  so the choice is confirmed at a gate you already attend rather than being an
  extra step to remember. An explicit pick always wins, and the view says so
  when the two disagree instead of quietly overriding.

  **Only the PRD's header is read** — everything before the first `##`. PRD
  bodies routinely discuss roles, and letting a sentence set the builder would
  reintroduce the same silent misrouting through a different door.

- **A Builder role picker on the execution start view.** A monolithic run
  implements the whole PRD under one execution role, and until now *which* role
  was decided by array position: the planning shortcut read
  `roles.execution[0]`, with a hardcoded role-name fallback left over from the
  example project it was written against. Nothing about the PRD participated.

  A project with more than one implementation track therefore had to reorder its
  `roles.execution` before each run and put it back afterwards. Forgetting
  produced no error — a role will build another track's story perfectly happily,
  with the wrong domain rules and the wrong ADRs, and it surfaces only as
  diffuse quality loss.

  That is not hypothetical: it happened while this was still a proposal. A
  native mobile foundation story — build system, UI toolkit, platform sources —
  was built under a *different* platform's role, because that role was
  `execution[0]` and the right role was not in the roster at all. The agent
  carried 239 lines of the wrong platform's guidance while writing the other
  platform's code, and the run passed code review. A human reading the dashboard
  noticed; no check did.

  The picker appears only when a project has more than one execution role, and
  defaults to `roles.execution[0]` — so a run started without touching it
  behaves exactly as before.

- **The run header now reports which role implemented what, per step.** "Which
  lens produced this code?" was previously answerable only from tmux logs, and
  it is the first question worth asking when a story comes out wrong.

  It is deliberately not a single answer. `task_execution` builds under the
  builder role, but `fix_execution` derives its own from the **fix planner**,
  which is explicitly instructed *not* to inherit the builder's — it routes by
  the files a fix will touch. A cross-cutting fix genuinely belongs to the role
  that owns those files, so a run having two lenses is correct behaviour rather
  than drift. Reporting only the builder would have named the first lens and
  silently implied the fixes shared it; the header now lists each step's roles
  and says so when they differ.

  Derived from the agents that actually ran, never stored — a second copy is one
  more thing that can disagree with reality.

### Added

- **An optional start gate: `execution.require_builder_role`.** When set, an
  execution run whose PRD does not name its builder role is refused, with the
  usual `{"override": true}` escape hatch and an error naming the project's
  roles. It closes the gap the picker leaves open — a PRD that says nothing is
  indistinguishable from a single-track project, and falls through to
  `roles.execution[0]`.

  **Default off, and self-limiting when on.** The gate is skipped entirely on a
  project with fewer than two execution roles: there is nothing to choose,
  `execution[0]` is unambiguously right, and demanding the line would block
  every run for nothing. A project that later adds a second role starts
  enforcing automatically — which is when the question becomes real. Projects
  whose PRDs are not written by `/pm` have nobody to add the line, which is the
  other reason this is opt-in rather than the default.

- **`/pm` now writes the line.** The PM base role and the cross-project
  conventions both document the `**Role:**` header, when it is required, and
  why getting it wrong is silent rather than loud.

### Changed

- **A `builderRole` that cannot be resolved now fails the start request** rather
  than falling back to `roles.execution[0]`. The fallback is right for a bugfix
  item's frontmatter `role:` — a best-effort hint where a typo should not stop a
  run — and wrong for an explicit choice, where building under a role the owner
  did not pick is the exact failure the picker exists to remove. The error names
  the project's execution roles. A review-only role is refused for the same
  reason: role lookup treats a category as a preference rather than a filter, so
  it would otherwise resolve and launch with no branch prefix.

- **Monolithic PRD runs and bugfix runs now share one role-resolution path.**
  Both go through `resolveBuilderRole`; the inline `execution[0]` read and its
  hardcoded fallback are gone.

- **A PRD naming a role the project does not have refuses the start**, rather
  than being ignored and built under the default. Ignoring it starts the run
  under a silently different role than the document names — the failure this
  whole change exists to remove. The error names the project's roster, and the
  start view flags the same condition before you click. This can only affect a
  PRD that has a `**Role:**` line, so nothing existing changes.

### Known issues

- **The role order still matters for PRDs that do not name a track.** Whichever
  role sits first builds any run started without a selection, so a roster
  reordered for one track will silently mis-build the next story from another.
  Adding `**Role:**` to a PRD closes that for that PRD; nothing yet tells a PM
  to write the line, so it has to be added by hand for now.

### Upgrade steps

**In Build Studio** — hub and project-server both changed:

```bash
cd packages/hub && npx next build
cd packages/desktop && node inject-resources.js
```

Then restart the Electron app and any running project-servers.

**In each managed project** — nothing to do. The picker defaults to the current
behaviour and no existing PRD has a `**Role:**` line, so nothing moves on its
own.

**To turn on the start gate**, add to a project's `.build-studio/config.yaml`:

```yaml
execution:
  require_builder_role: true
```

It does nothing until the project has two or more execution roles, so setting it
everywhere is safe. Once it is active, the next execution run whose PRD lacks a
`**Role:**` line is refused — with an override — so add the lines first if you
would rather not meet the gate mid-flight.

Two things are worth doing where a project has more than one implementation
track, in this order:

1. Make sure every track has a role in `roles.execution` with its own command
   file. A track with no role is the case that bites hardest — the run builds
   under whichever unrelated role happens to be first.
2. Add `**Role:** <role name>` to the header of PRDs whose track is not the one
   sitting at `roles.execution[0]`. Once a project's in-flight PRDs carry it,
   the reorder-the-roster ritual can be retired for that project.

---

## 2026-08-29 — Re-reviewers actually get the diff this time

### Fixed

- **The server-run iOS suite could spawn `-only-testing:<Scheme>Tests` and run
  nothing.** On a project that sets no `simulator.scheme`, the scope section
  built its own scheme with a `'<Scheme>'` fallback — a placeholder meaning
  "substitute your project's scheme", which is right in prompt text an agent
  reads and fatal in an argv. The project and scheme were discovered correctly;
  only the derived unit-test target still carried the placeholder. xcodebuild
  aborted during target resolution in 683ms with exit 70, zero tests ran, and it
  surfaced a step later as *"qa_validation could not run a check"*.

  The .xcodeproj and scheme are now resolved once, before anything derives a
  target name from them, and the argv builder refuses any argument still
  containing a `<…>` placeholder rather than spawning a doomed command. The
  caller treats that refusal like any other decline and hands the run back to
  the agent.

  Only projects with `simulator.destination` set and `simulator.scheme` unset
  were affected — and only since 2026-08-27, when the server started running the
  suite. The failure was loud and non-destructive (a gate that could not run,
  which is exactly what it was), so nothing was mis-reported as passing.

- **The targeted re-review shipped on 2026-08-22 has never worked.** That entry
  said each review round records the PRD's commit sha so the next round's prompt
  carries `git diff <sha> -- <prd>` as its first step. The recording step called
  `execFileSync` in a function that never imported it — every other use in that
  file does its own local `require('child_process')` first — so it threw
  `ReferenceError` on the first round of every review, in every project, and the
  caller's `catch (_) {}` swallowed it.

  Nothing looked broken, which is why it lasted a week. The re-review block was
  present and correct in every round-2 prompt; it just always rendered in its
  no-diff form, because a missing base is a legitimate state (an uncommitted
  PRD) that the prompt is built to degrade into. Round 2 kept re-reading whole
  documents, and the 27%-more-cache-reads measurement that motivated the change
  was never actually addressed.

  The lookup now lives in `review-rereview.js`, which does its own require and
  is covered by tests that call it. A genuinely absent base still degrades the
  same way, but it now logs why instead of being indistinguishable from a
  programming error.

### Upgrade steps

**In Build Studio** — this entry alone is a project-server change:

```bash
cd packages/desktop && node inject-resources.js --sync-only
```

**If you are pulling from 2026-08-15 or earlier, do the full rebuild instead** —
the entries below this one include hub changes (the Capture Learnings panel, the
execution timeline), and `--sync-only` does not update the Next.js build:

```bash
cd packages/hub && npx next build
cd packages/desktop && node inject-resources.js
```

Either way, restart the Electron app and any running project-servers afterwards.

**In each managed project** — nothing to do for this entry. Read the
per-entry sections below; the 2026-08-23 one has the only caveat worth acting
on (a project that overrides `roles` and drops `standalone: QA`).

### Notes for forks

- `packages/project-server/lib/api/workflow.js` has no module-level
  `child_process` import: all 52 call sites rely on a local
  `require('child_process')` in the same function. That is one edit away from
  the bug above at any time, and the failure is silent wherever the call sits
  inside a `catch`. A sweep of every other file in the repo found none with the
  same exposure — they all import at module level. If you add an `execFileSync`
  call to `workflow.js`, add the require next to it.

---

## 2026-08-27 — The workflow runs the iOS test suite, so QA stops paying to watch it

### Changed

- **On iOS projects, `qa_validation` now runs `xcodebuild test` itself** and
  starts the QA agent with the results already in its prompt. The agent used to
  run the suite, and because a foreground run blocks and a silent one trips the
  15-minute stall watchdog, it was told to background the run and tail the log
  "every few minutes". In practice that meant every ~13 seconds, and every poll
  is an API request that re-reads the agent's whole context.

  Measured across every QA run still on disk:

  | run | requests | polling | share of the step's cache reads |
  |---|---|---|---|
  | fazon FAZ-286 | 148 | 90 | 61% |
  | deskrhythm #1 | 39 | 17 | 47% |
  | deskrhythm #2 | 47 | 16 | 37% |

  On FAZ-286 that was 10.8M cache-read tokens spent watching a counter, in a
  step that was itself 60% of the whole execution run. The cost was turn
  *count*, not context size — context sat flat near 90K while 148 requests each
  paid to re-read it.

  The agent keeps everything else: visual smoke, test-data cleanup, failure
  triage and the report. Only the blocking wait moved.

- **The fallback path polls slowly.** When the server can't run the suite, the
  agent still does — but the instruction now names an explicit interval (2
  minutes minimum, with the wait *inside* one Bash call) and says what polling
  costs, instead of "every few minutes".

### Added

- `simulator.scheme` and `simulator.project` are discovered when unset, via
  `xcodebuild -list`. The scheme named after the project wins; a lone scheme
  wins; anything else is treated as ambiguous and hands the run back to the
  agent rather than guessing. (fazon's project carries both `Fazon` and
  `Copy of Fazon`, and they sort with the copy first.)
- `qa_validation.suite_timeout_minutes` (default 45). A suite past its limit is
  killed and reported to the agent as a gate that could not run — never as a
  result, since a killed run has counts but no verdict.
- `qa_validation.server_runs_suite: false` opts a project out entirely.

### Known issues

- **Non-iOS QA runs are unaffected, and one of them is expensive for a different
  reason.** The polling instructions were gated on a configured simulator, so
  web projects never had the problem — they run `npx vitest run` once and stop.
  But one measured web run still spent 5.9M cache reads across 61 requests,
  dominated by browser automation for the visual smoke (screenshots are image
  tokens, and they inflate every later turn). That needs its own fix.
- **Codex-run QA agents record no token usage at all**, so this measurement
  covers only the Claude-run ones. Seven agents across nine projects is the
  whole visible sample.

### Upgrade steps

**In Build Studio** — project-server change only:

```bash
cd packages/desktop && node inject-resources.js --sync-only
```

Then restart the Electron app and any running project-servers.

**In each managed project** — nothing to do. Scheme and project are discovered
when unset. Two optional knobs if you want them: set `simulator.scheme` to skip
discovery (worth doing if your project has multiple schemes), and
`qa_validation.suite_timeout_minutes` if 45 is wrong for your suite.

---

## 2026-08-23 — A delivered companion spec no longer reports itself rejected

### Fixed

- **An agent waiting at a question was reported as a dead step, and the fix
  offered was the one that destroys its work.** When an agent asks a question it
  draws a menu and waits — producing no log output, which trips the 15-minute
  idle timeout, which stamps the agent `error`. Two things then went wrong at
  once. The stall classifier saw a recoverable report in the transcript (a long
  run has almost always left something report-shaped by then) and called it
  *"An agent finished but never reported — use Recover, or relaunch the step."*
  And the dashboard banner skipped that diagnosis entirely, because it only
  surfaced stalls on agents still marked `running`, so what you actually saw was
  *"all agent(s) errored with no output — fix the cause and relaunch."*

  Every action on offer was destructive: Recover posts a partial report as the
  step's result, and relaunch discards the agent's context and any uncommitted
  work in its worktree. The agent was alive, intact, and one keystroke from
  continuing.

  A pane showing a dialog is now reported as **"An agent is waiting for your
  decision"**, with the action to open its terminal and answer — and it outranks
  both the recoverable-report guess and the dead-step rule. An agent stamped
  `error` by the idle timeout still surfaces its own diagnosis instead of a
  generic one. A genuinely dead step is still reported as dead, and a bare
  prompt with a report behind it is still `finished_not_reported`.

- **QA delivered its companion spec and the dashboard showed "Changes
  requested".** The `companion_specs` step writes specs; it is not a review
  round, and it has no verdict to give. But it resolved each §10 owner without
  saying which variant it wanted, and every preset defines *two* roles named QA
  — `review: QA` (skill `qa_review`, the PRD-review skill) and
  `standalone: QA` (skill `qa`, the test-authoring one). Role lookup searches
  review first, so the spec **author** was handed the **reviewer** skill, whose
  mandated output format is `**Approved:** yes | no`. The agent filled it in
  honestly, the dashboard parsed it as a review verdict, and a spec that had
  been written, committed, and marked Done in the PRD table rendered as
  rejected.

  Only QA was affected — UX, Brand, Architect, Marketing and Security exist
  under one category each and resolved correctly the whole time.

### Changed

- **Companion-spec authors are now told how to report.** The step's instruction
  previously ended without naming an output format, so each agent fell back to
  whatever its role's skill prescribed. It now states that the step is a
  delivery rather than a review, asks for `**All issues addressed:** yes | no`
  about the agent's own deliverable, and explicitly rules out the PRD-review
  format. A problem the author found in the PRD but cannot fix itself goes in
  the summary's first line and under `### Action Items`, addressed to the role
  that owns it — so it stays visible without being reported as a verdict on the
  spec that was delivered.

### Known issues

- `companion_specs` is the last step of the review flow and offers only
  *approve* and *skip*. A genuine PRD defect surfaced there — the case above was
  one, a pinned fixture whose numbers did not reproduce — has no route back to
  the PM, and the run completes with it open. The step's own "no §10 table"
  error text still advises `send_back`, an action that does not exist here.
  Unresolved: whether the step should gain a send-back or whether such findings
  belong in the backlog instead.

### Upgrade steps

**In Build Studio** — hub and project-server both changed, so a full rebuild:

```bash
cd packages/hub && npx next build
cd packages/desktop && node inject-resources.js
```

Then restart the Electron app and any running project-servers.

Time the restart: relaunching stops the project-servers, and an agent parked at
a question is exactly the thing this release makes visible. Answer any waiting
agent first — its context does not survive a relaunched step.

**In each managed project** — nothing to do. The role rosters ship with the
presets and are unchanged. One caveat: a project that overrides `roles` and
drops the `standalone: QA` entry will still resolve QA to the reviewer variant;
the new instruction block keeps the report readable, but adding a
`standalone: QA` role restores the intended skill.

---

## 2026-08-22 — Re-reviews get the diff, and agent costs stop being 4x wrong

> **The diff half of this entry did not actually work until 2026-08-29.** The
> sha recording threw on every round and the error was swallowed, so the
> re-review prompt always rendered without a diff. See the 2026-08-29 entry.
> The token-attribution fix below was unaffected and has worked since it landed.

### Fixed

- **Per-agent token counts and costs were inflated several times over.** Usage
  was attributed by *time window over every transcript in the project directory*
  — but a review step runs six agents concurrently in the same directory, so
  each was charged for all six, plus any other Claude session you had open in
  that project. Measured on one review round: a reviewer reported 1,711,835
  cache-read tokens against a real 421,411, and the round totalled **4.3x** its
  true usage. Usage is now read from the agent's own session transcript.

  An agent with no recorded session id now reports no usage rather than a guess.
  A confidently wrong number is worse than a blank.

### Changed

- **A re-reviewing agent is now handed the exact diff to verify.** The
  instruction already said not to re-read sections no fix touched, but gave no
  way to see which those were — so reviewers opened the whole document anyway.
  On a measured run, 5 of 6 round-2 reviewers read the full 394-line PRD and
  **round 2 cost 27% more in cache reads and 20% more turns than round 1**. Each
  review round now records the PRD's commit sha, and the next round's prompt
  carries `git diff <sha> -- <prd>` as its first step, with instructions to open
  the document only for ranges the diff or their own prior findings name.

  By round 3 of that run the agents had drifted to diff-first behaviour on their
  own and cost roughly halved — this makes that the instruction rather than an
  accident. Runs that started before the sha was recorded fall back to a
  `git log`-based recipe, so nothing loses the guidance mid-run.

- **A re-reviewer now receives its prior findings in full.** A flat 1,200-character
  cap applied to every history entry, which delivered each reviewer **11–18% of
  its own previous review**: the cut landed on the first finding's *title*, so
  every finding body was missing, along with 80% of the PM fix report claiming
  to close them. One reviewer responded by running `sed` over its own transcript
  file to recover what had been cut.

  The most recent round — the reviewer's own findings and the PM fix report
  answering them — is now delivered whole. Earlier rounds stay capped, since
  their findings were already adjudicated in the round that followed, so the
  block stays bounded as rounds accumulate rather than growing with each one.
  Truncation now states how much was removed instead of trailing off.

### Notes for forks

- `computeTokenUsage(startedAt, completedAt, cwd, model, sessionId)` takes a
  fifth argument and returns `null` without it.
- `buildRereviewInstruction(role, skill, prdPath, round, diffBase)` takes a
  fifth argument; omitting it yields the fallback recipe rather than throwing.
- `roleHistory`'s third argument is now `olderMaxChars` — it caps rounds before
  the latest only, and no longer bounds the whole block.
- Review workflows now carry `wf.reviewBaseSha`.

---

## 2026-08-22 — The spec human-gate scan is removed

### Removed

- **The pre-start scan for human-only requirements in specs is gone.** It
  listed things it believed no agent could discharge — a second person, a manual
  review, a sign-off, an owner decision — on the Backlog tab before a run and in
  the `POST /workflow/start` response. In practice it could not tell a *pending*
  obligation from prose that merely mentions one, and the noise crowded out the
  occasional real finding.

  Two examples from the runs that ended it. One item reported **31 gates, 18 of
  them citations of four decisions the owner had already made** — specs cite
  decisions by number ("owner decision 3", "Owner decision 4 resolves it")
  because numbering is how a decision gets recorded. The next item reported
  nine, six of which were `/security` sign-offs — and `/security` is a
  configured agent role that runs during review, so those were not human gates
  at all.

  Two rounds of tightening each cut the count without fixing the class: telling
  "this needs a decision" from "this cites a decision" is a distinction of tense
  and attribution that pattern matching over prose does not reliably make.

  Removed rather than disabled: `lib/spec-human-gates.js`, the
  `humanGates` field on `POST /workflow/start` and
  `GET /workflow/start-readiness`, and both UI panels.

  **Unaffected:** the workflow steps that genuinely wait for you —
  `demo_review`, `device_testing`, `owner_consultations` — are a different
  mechanism (`needs-attention.js`, `HUMAN_GATES`). They are engine-defined,
  unambiguous, and unchanged.

### Upgrade steps

**In Build Studio** — project-server and hub both changed, so this needs the
Next build and a full inject:

```bash
cd packages/hub && npx next build
cd packages/desktop && node inject-resources.js
```

**In each managed project** — nothing to do. Nothing was ever written into your
specs; the scan only read them.

### Notes for forks

- `GET /workflow/start-readiness` still exists and still reports branch,
  default-branch, dirty and `needsAttention` — only `humanGates` is gone from
  its response, and from the start response. A fork reading that field should
  drop it; nothing else about either payload changed.

---

## 2026-08-19 — Capture Learnings shows what the run captured, not the whole archive

### Changed

- **The Capture Learnings review panel now lists only the learnings this run
  wrote or updated.** It was loading every learning in the project — 293 of them
  in one case — under the heading "Review Learnings Before Approving", so the
  two or three the run actually produced were buried in years of history. A
  review surface nobody can read is not a review surface.

  A learning carries no run id, so "this run's" is decided by file mtime against
  the capture agent's start time. That deliberately includes **updated**
  learnings as well as new ones: the capture step appends evidence to existing
  files at least as often as it creates them, and an updated learning is just as
  much a product of the run.

  The full corpus is one click away — **Show all N** — rather than hidden, since
  mtime is a heuristic and a merge or checkout can touch a file. If the run
  captured nothing, the panel says so plainly instead of showing an unfiltered
  list. When neither an agent start time nor a run timestamp is available (very
  old runs), nothing is filtered and the previous behaviour stands.

### Upgrade steps

**In Build Studio** — hub change, so it needs the Next build and a full inject:

```bash
cd packages/hub && npx next build
cd packages/desktop && node inject-resources.js
```

**In each managed project** — nothing to do.

---

## 2026-08-18 — The execution timeline shows Code Review before the run starts

### Fixed

- **The workflow panel omitted Code Review from the execution timeline until a
  run reached it.** `merge_for_review` hands off to `code_review`
  unconditionally, so it always runs — but no preset lists it in its
  `execution` array (each one comments it as "runtime-inserted"). The hub
  compensated by injecting it from live workflow state, and that injection was
  guarded on a workflow existing, so an idle panel advertised a seven-step run
  that would really be eight, hiding the review gate. It is now shown whenever
  the timeline is for an execution workflow.

  Bugfix timelines were never affected: `code_review` is listed explicitly in
  their resolved step list, and that list is still authoritative — a project
  that removes it from a `workflow.bugfix` override still sees it removed.

### Upgrade steps

**In Build Studio** — this is a hub change, so it needs the Next build and a
full inject, not `--sync-only`:

```bash
cd packages/hub && npx next build
cd packages/desktop && node inject-resources.js
```

**In each managed project** — nothing to do.

---

## 2026-08-18 — A live agent waiting on a question is no longer reported as dead

### Fixed

- **An agent waiting at a question prompt was reported as "Process exited ...
  pane is back at a shell prompt", with advice to relaunch it.** Relaunching
  would have killed a live process holding 50 minutes of context and uncommitted
  work. Three checks were reading tmux's `#{pane_current_command}` as proof of
  death, but that field names the foreground process-GROUP LEADER — and agents
  launch as `bash start-<agent>.sh` without `exec`, so it reads `bash` for a
  healthy agent's entire life. The rule now lives in one place
  (`paneReturnedToShell`) and requires a shell pane **and** no live process
  beneath it.
- **An agent that resumed after you answered its question stayed stuck showing
  the old error.** `isRevived` rejected any pane whose command was a shell,
  which is every Claude agent, always — so the revival it was written for could
  never happen, and the card kept offering Recover and Approve. Either would move
  the step and cause the agent's real report to be rejected as belonging to a
  closed step.
- **The CLI's own question dialog was read as evidence the agent was busy.** Its
  footer contains "Esc to cancel", which matched a *working* marker — so the most
  common way an agent blocks on a human was invisible to the stall detector.
  Dialog navigation markers ("Enter to select", "↑/↓ to navigate") now take
  precedence.

### Changed

- **A stalled agent's card now says what is actually wrong.** The waiting/auth/
  finished-without-reporting classifier used to run *after* the 15-minute idle
  timeout and was guarded on the agent still being `running` — but the timeout
  had already flipped it to `error`, so the one component that recognises
  "waiting for input" never ran for its main case. It now runs first, and the
  timeout reports its verdict ("An agent is waiting and will not proceed")
  instead of a generic "may be stuck".
- **Error text for a live-but-stalled agent no longer tells you to relaunch
  without saying what it costs.** Where the process is still alive, the message
  says so and notes that relaunching discards context and uncommitted work.

### Upgrade steps

**In Build Studio** — sync and restart:

```bash
cd packages/desktop && node inject-resources.js --sync-only
```

**In each managed project** — nothing to do.

### Notes for forks

- `agent-recovery.js` exports `paneReturnedToShell({paneCommand, hasLiveChild})`.
  Call it instead of `isShellCommand()` for any liveness decision;
  `isShellCommand()` remains but answers a narrower question than its name
  suggests. `isRevived()` takes a new optional `hasLiveChild`, defaulting to
  `false` so existing callers keep their current behaviour.
- `agent-stalled.js` exports `WAITING_MARKERS`, checked before `WORKING_MARKERS`.

---

## 2026-08-17 — Agent Xcode builds stop leaking gigabytes, and stop being cold

### Fixed

- **The DerivedData reaper now sweeps in-project build directories, not just
  `/private/tmp`.** iOS agents isolate their builds from the IDE's DerivedData,
  which is correct — but many put that directory inside the project
  (`<root>/ios/build/…`), where the reaper never looked. One iOS project had
  accumulated **41 directories totalling 21.8 GB** in-tree, one per agent per
  fix and review round, going back months. Run `node
  packages/project-server/lib/tmp-derived-clean.js --dry-run --scan-projects` to
  size your own.
- **The reaper's "never touch a live build" guard was not holding for relative
  paths.** It read `-derivedDataPath` from the process table and resolved it
  against its *own* working directory, so a build started as
  `cd ios; xcodebuild … -derivedDataPath build/DerivedDataX` resolved to a
  nonexistent path and matched nothing. Live builds were protected only by the
  180-minute freshness guard. Relative paths are now resolved against the build
  process's own cwd; if that cannot be read the directory name is guarded
  instead, which errs toward keeping too much.

### Changed

- **iOS agents are told to reuse one DerivedData directory per run**
  (`ios/build/dd-<item>`) instead of inventing a name per step and per round.
  Two effects on an unmodified config: builds after the first in a run are
  incremental rather than cold (minutes per review round), and a run leaves one
  directory behind instead of one per agent. The isolation from an open Xcode is
  unchanged — that part was always right.
- **The installed sweep LaunchAgent now passes `--scan-projects`**, reading the
  project registry at run time so projects added later are covered without
  reinstalling.

### Upgrade steps

**In Build Studio** — reinstall the sweep so it picks up the new flag, then sync
and restart:

```bash
./scripts/install-xctest-sweep.sh
cd packages/desktop && node inject-resources.js --sync-only
```

**In each managed project** — nothing to do, but iOS projects may want to
reclaim what has already accumulated. Check first, then delete:

```bash
node <build-studio>/packages/project-server/lib/tmp-derived-clean.js --dry-run --scan-projects
node <build-studio>/packages/project-server/lib/tmp-derived-clean.js --scan-projects
```

Do this with no workflow running. DerivedData is a pure build cache — the only
cost of deleting it is one cold rebuild.

### Notes for forks

- `tmp-derived-clean.js` takes `--dir` (repeatable) instead of a single scan
  directory. `--tmp-dir` still works as an alias, so existing wrappers and
  LaunchAgents keep running unchanged.
- Its JSON output renames `tmpDir` (string) to `dirs` (array). A fork parsing
  `--json` needs updating.

---

## 2026-08-17 — A fix plan that fails to arrive is caught while the agent can still fix it

### Fixed

- **A fix planner whose plan never reached the server no longer stalls the run
  silently.** The failure looked like this: the planner did its job, wrote a
  complete plan, then lost it building the HTTP request — a multi-line
  `python3 -c` mangled by the shell, so only its prose summary was sent. The
  server accepted the prose, answered `{"ok":true}`, marked the agent done and
  closed its window. Nothing looked wrong until the owner clicked **Approve**
  hours later and got *"No valid fix plan found in planner feedback"*, with a
  dead button and a suggestion to relaunch a planner that had already done the
  work correctly.

  Feedback for `fix_plan` is now checked when it is POSTed, while the agent is
  still alive. A post with no parseable task array is refused with the required
  format, so the agent — which still holds its plan — retries and usually
  succeeds. Rejected payloads are kept on the agent record rather than
  discarded.

### Changed

- **A `fix_plan` step can now be blocked by the engine before you ever approve
  it.** After three rejected posts the last payload is accepted anyway (nothing
  is thrown away), the step is marked `blocked`, and it surfaces in **Needs
  attention** with an explanation — instead of the agent burning context on a
  format it cannot produce. The note points at the agent's scratchpad, because
  in the observed case the plan existed on disk and only the POST failed.
- **Blocked steps no longer auto-advance.** Auto-advance runs the approval path,
  which is precisely what a blocked step says cannot succeed. It now waits for
  you.
- **Fix planner prompts now say to post the plan from a file** (`--data-binary
  @payload.json`) rather than assembling JSON inline in a shell string or
  heredoc. This is the root cause of the incident above, not a style
  preference.

### Notes for forks

- Fix-plan extraction moved out of the approve handler into
  `lib/plan-contract.js` (`extractFixPlan`). The POST-time check and the approve
  path now share it deliberately — if they diverged, validation would move the
  stall rather than remove it. A fork that patched the parsing cascade inline in
  `api/workflow.js` needs to re-point that patch.
- Validation is an allowlist and currently covers `fix_plan` only. `planning` is
  deliberately excluded: its approve path can build a task plan out of markdown
  role headers and numbered lists, so prose there is legitimate.

### Upgrade steps

**In Build Studio** — sync the project-server into the bundle, then restart the
app and any running project-servers:

```bash
cd packages/desktop && node inject-resources.js --sync-only
```

**In each managed project** — nothing to do.

---

## 2026-08-15 — A check that cannot run is no longer reported as a defect

### Added

- **Gate agents can now say "the gate could not run".** One verdict channel
  (`Approved: no` + a blocking count) carried two unrelated conditions: the gate
  ran and the code failed it, and the gate never executed at all. Downstream they
  were indistinguishable, so an environment problem entered the fix pipeline as
  work no developer could complete — a QA agent that could not reach a browser
  filed it as BLOCKING and the fix planner aimed a task at the project; another,
  pointed at a dev-server port nobody was serving, did the same. Each cost a full
  fix round.

  Agents now report `**Gate could not run:** <what failed to execute>` instead of
  a blocking verdict. It surfaces to the owner as `gate_blocked`, and
  `send_to_devs` refuses to build a fix plan from it (override available). A
  check that *ran* and failed is untouched — that is what the fix loop is for.

### Changed

- **Reviewers no longer read each other's findings when re-checking their own.**
  Onboarding's `team_review` now scopes history the same way PRD re-review
  already did: your own prior findings plus the fix reports, not all six roles'
  verdicts. Less prompt, and no reading another reviewer's blocker before
  forming your own view.

- **An item can be dragged into a release group with no visible rows.** Nothing
  registered a release as a drop target, so the branch handling it was
  unreachable — with Hide done on, a group whose items are all done could not be
  dropped into. The target is registered *only* while a group is empty, so
  ordinary row-to-row drags see no new competing droppable.

### Fixed

- **Security: git operations no longer build shell strings.** Branch names come
  from workflow state and backlog ids, and every git call interpolated them into
  a shell command — two without even quoting. A branch named `x$(...)` was
  command execution. All fifteen call sites now pass an argument list, with a
  test asserting that a name containing `$(touch …)` creates nothing.

### Fixed

- **The human-gate panel no longer fires on decisions that were already made.**
  A backlog item recording a decision uses the same words as one requiring it —
  reported on an item whose only match was the heading
  `## Owner decision (2026-08-15)`. A **dated** heading records; an undated
  `## Owner decision needed on the schema` still reports. Prose pointing back at
  a decision ("written per owner decision") is filtered too.

### Notes for forks

`gate-blocked.js` is deliberately narrow: it detects "did not execute", never
"executed and I disliked the result". If you widen the marker, it becomes an
escape hatch from real failures — the pattern is anchored to a line start and
requires a reason, and the tests assert that an ordinary failing-test report is
*not* diverted.

---

## 2026-08-12 — Agents that are alive but stuck now say so

### Added

- **The watchdog now detects agents that are running yet will never finish.**
  The existing checks ask *is the process alive?* and answer correctly — which
  is exactly why three failures in one day went unsurfaced. All three left a
  healthy, repainting process, so the idle-stall timer never fired:

  - an expired CLI login blocked three reviewers for **39 minutes** while the
    three that had already reported looked fine;
  - an agent wrote a complete review and stopped without posting it (twice in
    five days) — the step waits forever for a report that exists but was never
    sent;
  - an agent sitting at a prompt with nothing behind it.

  Liveness and progress are different axes. The discriminator is what the pane
  ends with: a working agent shows a spinner and `esc to interrupt`, a blocked
  one shows a bare prompt. Three conditions are reported —
  **`auth_blocked`** (login expired, invalid key, credit or usage limit — fires
  immediately, since the message is terminal), **`finished_not_reported`** (bare
  prompt, no feedback, and a recoverable report already in the transcript), and
  **`agent_waiting`** (bare prompt, nothing recoverable — deliberately the
  weakest claim, with no automatic action offered).

  Advisory, never a halt: it appears as the same ⏸ banner human gates use, with
  the remedy stated. A false positive costs a glance; a false halt costs a run.

### Notes for forks

`agent-stalled.js` is pure — pane text in, verdict out — so the rules are
testable without a tmux session. Two invariants: absence of the *working*
marker is what indicates waiting (positive evidence of working, rather than
enumerating every prompt shape), and an unreadable pane returns null, because it
is not evidence of anything. The marker is cleared when an agent recovers on its
own; a stale "needs you" is worse than none.

---

## 2026-08-12 — Re-review rounds verify fixes instead of re-reading the PRD

### Changed

- **From round 2, PRD reviewers verify their own prior findings rather than
  sweeping the document again.** Until now the reviewing instruction was
  byte-identical every round — *"Read the PRD file, then analyze it"* — with no
  diff and no changed-section scoping. The only round-awareness was a rule
  saying *"after round 2, only raise genuinely new issues"*.

  That combination is a finding generator, not a review: a round-3 reviewer
  opens the whole PRD, is told the only acceptable output is NEW material, and
  has a fresh lens to apply. On a real run a reviewer reported "the round-2
  blocker is resolved" and then raised three findings from a surface no earlier
  round had touched. It did what it was asked.

  Rounds 2+ now get a targeted contract: locate the fix for each of your prior
  findings and mark it CLOSED / NOT CLOSED / REGRESSED; read the sections the
  fixes touched; do not re-assess sections no fix touched and you did not
  previously flag. An unclosed finding or a regression **still blocks** — what
  is ruled out is treating an already-reviewed document as unread.

  `code_review` has worked this way for implementation review since it was
  written ("do not re-audit code that was already approved in round 1"); PRD
  review simply never got the same treatment.

- **A re-reviewing role now sees only its own prior findings, plus PM's fix
  reports.** The shared history handed all six roles' feedback to every
  reviewer, which was the bulk of the prompt and invited anchoring — Brand
  reading Architect's blocking finding before forming its own view. PM's fix
  report is always included, because it is the claim being verified. Every other
  step keeps the full cross-role history.

### Upgrade steps

**In Build Studio** — sync and restart:

```bash
cd packages/desktop && node inject-resources.js --sync-only
```

**In each managed project** — nothing to do.

### Notes for forks

This narrows what a re-review LOOKS at; closure mode (above) changes what
happens to findings that still surface. They are complementary and a run wants
both — verification first, and a contract for the residue. Per-agent history is
overridden through `agent.historyOverride`; leave it unset and the agent gets
the shared cross-role history as before.

---

## 2026-08-12 — PRD review converges on its own

### Changed

- **After two review rounds, reviewers switch from discovery to closure.** A PRD
  review that keeps surfacing genuinely new material each round is progressing
  yet can never approve — the reviewers' "fresh angle each round" method is an
  unbounded lens generator, so round 3 raises three new blockers, round 4 raises
  three more, and the run only stops at the cap with an owner reading six agent
  transcripts to decide which findings were real.

  From round 3 (configurable), the finding **contract** changes. Still blocking:
  a regression, an incomplete fix citing a specific earlier finding, or a newly
  found defect causing data loss, security exposure or corruption. No longer
  blocking: anything from sweeping an angle no previous round examined, missing
  tests for behaviour verified correct by other means, and polish or spec-letter
  divergence without user-facing harm. Those are reported under a
  **Follow-up proposals** heading to file as backlog items.

  `Approved: yes` with a rich follow-up list is the designed good outcome —
  nothing is lost, it moves from blocking the run to being tracked work.

  This machinery already existed (`review-wrapup.js`) but reached only
  `final_review`, and only past the round cap — which made it unreachable in
  practice: with a cap of 5 it could not engage until round 6, three full
  six-agent rounds after the problem starts.

### Upgrade steps

**In Build Studio** — sync and restart:

```bash
cd packages/desktop && node inject-resources.js --sync-only
```

**In each managed project** — nothing to do. Defaults apply; tune per project
with `review.fresh_lens_rounds: N` in `.build-studio/config.yaml` (default 2 —
raise for deeper review, set high to disable), or `review.wrapup: false` to opt
out entirely. `final_review` is untouched and keeps its own cap-based trigger
and its own `final_review.wrapup_past_cap` opt-out.

### Notes for forks

The two flows now have separate thresholds and separate opt-outs on purpose: an
owner who wants unbounded PRD review should not have to give up closure on
`final_review` to get it. `buildWrapupBlock` also takes the flow, because the
heading has to be true for the round it lands in — telling a round-3 PRD
reviewer it is "past the owner-approved cap" is false, and a reviewer that
catches the prompt lying has every reason to discount the rest of it.

---

## 2026-08-12 — A finished agent's log is readable again

### Fixed

- **A completed agent's log rendered as one unreadable blob.** The fallback
  below reads the `pipe-pane` file, which is the raw byte stream a TUI wrote —
  not the rendered terminal `capture-pane` returns. In that stream `\r` is the
  line break: one real 52 KB agent log contained **two** `\n` bytes total. Split
  on `\n` it became ~3 "lines", i.e. the whole file run together, and every
  agent's log looked alike because they share a banner and prompt preamble with
  nothing after it delimited. Logs now split on `\r` too, and cursor-column
  escapes become spacing instead of being dropped (which was gluing words
  together). Spinner frames are filtered too — the CLI animates its status line
  in place, so every repaint became its own line (462 of 839 on a real review
  log) and arrived as vertical one-character slices (`✽ u n` / ` r i`). Only
  lines that are glyphs alone, or a run of single-character tokens, are dropped;
  real short lines are longer than that and survive. Unicode is preserved, and escape stripping now follows ECMA-48
  properly — the previous pattern missed every sequence a current terminal
  negotiates at startup (`ESC[>1u`, `ESC[?2026$p`, `ESC 7`/`ESC 8`), which
  survived as literal garbage on the first lines of every log.

- **Clicking Log on a completed agent said "No output yet — agent starting…".**
  Exactly backwards: the agent had finished, and the more cleanly a step ran the
  less of it you could see. An agent's tmux window is reaped the moment it
  reports, so the pane is empty from then on — and the route the hub calls,
  `GET /terminal/workflow/:role`, read only the pane and returned `''` when it
  was gone.

  It now falls back to the log file, which `pipe-pane` has been streaming to
  disk all along. A sibling route (`/workflow/log`) already had this fallback;
  this one did not, and the hub calls this one.

### Notes for forks

The pane is the live view; the file is the record. Any route serving agent
output needs both — reading only the pane silently loses every agent that has
already finished, which is the majority of them at any given moment.

---

## 2026-08-12 — Reorder the backlog while filtered

### Changed

- **Drag-to-reorder now works with Hide done and the type filters on.** It was
  disabled whenever any filter was active. That turned out to be caution rather
  than a constraint: the reorder never works on visible indices — both endpoints
  are resolved against the full item list and the complete group structure is
  persisted, not a delta. "Move A to where B is" is well-defined however many
  rows are hidden between them.

  Verified against a group holding 72 items of which 3 were visible: dragging
  the last visible item to the top moved it from index 43 to 10, shifted the 33
  hidden rows it passed by one, kept all 72 ids, and persisted exactly the
  visible order shown on screen.

  **Search still disables it**, deliberately — its visible set changes as you
  type, so a drag begun under one result set can end under another. The hint and
  the drag handle's accessible label now say that instead of the old, broader
  "while a filter is active".

### Known issues

- **An item still cannot be dropped into a release group with no visible rows.**
  Nothing registers a release as a drop target — there are no `useDroppable`
  calls in the tab — so the `overIsRelease` branch in `onDragOver` has never been
  reachable. This is pre-existing and unchanged, but enabling filtered reordering
  makes it easier to meet: Hide done can empty a group that previously showed
  rows. Wiring a release-level droppable would change collision detection for
  every drag, so it is left as its own change rather than a rider on this one.

---

## 2026-08-11 — Visual smoke evidence is no longer committed

### Changed

- **Workflow runs no longer commit their screenshots.** Visual smoke evidence is
  written to `docs/pr-evidence/<PRD>/visual/` exactly as before and is still
  required — the AC verifier resolves cited paths against the working tree, so a
  missing directory still blocks a visual AC from being marked MET. What changed
  is that the files are now **gitignored**: they are a run artifact that needs to
  exist on disk, not a source artifact that needs to exist forever.

  Screenshots do not delta-compress, so every regeneration was a full blob
  retained permanently. Measured across the projects here before the change: one
  repository held **1 060 MB of evidence PNGs in a 1.5 GB `.git`**, with 368 MB
  of that added in a single fortnight and up to **21 committed versions of one
  ~2 MB screenshot**. A second was 92% evidence by size. Nothing read any of it —
  every reference to the directory outside `docs/` is a writer.

  The prose beside the images (`.md`, `.txt`, `.json`) is still tracked. It is
  small, and it is the part that gets read.

### Upgrade steps

**In Build Studio** — rebuild, inject, restart:

```bash
cd packages/hub && npx next build
cd packages/desktop && node inject-resources.js
```

**In each managed project** — add the ignore rule and untrack the images. This
stops the growth; it changes no history and is reversible. Run per project:

```bash
cat >> .gitignore <<'EOF'

# Visual smoke evidence — regenerated per run, kept on disk, never committed
docs/pr-evidence/**/*.png
docs/pr-evidence/**/*.jpg
docs/pr-evidence/**/*.jpeg
docs/pr-evidence/**/*.gif
docs/pr-evidence/**/*.pdf
EOF

git ls-files 'docs/pr-evidence' | grep -iE '\.(png|jpg|jpeg|gif|pdf)$' \
  | tr '\n' '\0' | xargs -0 --no-run-if-empty git rm --cached --
git add .gitignore && git commit -m "chore(git): stop committing visual smoke evidence"
```

The files stay on disk — only the tracking stops. Re-running onboarding on an
existing project also adds the ignore rule (it is idempotent and appends only
what is missing), but it will not untrack what is already committed; the command
above is what does that.

### Known issues

- **Untracking does not shrink your repository.** The blobs stay in every commit
  that already contains them, so `.git` will not get smaller — the growth stops,
  the weight remains. Expect no change from `du -sh .git` after the upgrade
  steps; that is correct, not a failed upgrade.

  To size your own situation:

  ```bash
  git rev-list --objects --all \
    | git cat-file --batch-check='%(objecttype) %(objectsize) %(rest)' \
    | awk '$1=="blob" && $3 ~ /pr-evidence/ {s+=$2} END {printf "%.0f MB\n", s/1048576}'
  ```

  Reclaiming that space requires rewriting history (`git-filter-repo` or
  equivalent), which **changes every commit id**. Everyone with a clone must
  re-clone or hard-reset, open PRs need rebasing, and any unpushed work must be
  replayed. That is a deliberate, coordinated operation — it is intentionally not
  part of these upgrade steps, and it is not recommended unless the measurement
  above shows a number worth the disruption. A few hundred MB of static dead
  weight is usually cheaper to live with than a rewrite.

  If you do rewrite: push everything you care about first, and tell anyone else
  with a clone before you force-push.

### Notes for forks

The ignore list lives in two places that must stay in step —
`BUILD_STUDIO_GITIGNORE_PATTERNS` in `lib/onboard.js` (applied when onboarding an
existing repository) and `templates/default/.gitignore` (applied when scaffolding
a new one). Adding a pattern to only one leaves half the projects unprotected.

The directory itself is deliberately **not** ignored wholesale, and neither are
`.md`/`.txt`/`.json`. If you ignore the whole directory you also lose the
evidence notes, and the AC verifier will still pass because it only checks that
cited paths exist on disk — so the loss is silent. There is a test pinning both
halves of this in `onboard.test.js`.

---

## 2026-08-09 — Human gates are listed before a run, not discovered at the round cap

### Changed

- **Non-Claude code reviewers are told the review method instead of a skill name
  they cannot invoke.** The review prompts said "Use the `/code-review` skill at
  high effort — a multi-angle, recall-biased pass". That harness is compiled into
  the `claude` binary, so for a codex or opencode reviewer the instruction was
  inert. It reported so itself: *"skill is not available in this session, so I'll
  use the project's review instructions"* — and then ran a single pass where the
  prompt specified recall-biased multi-pass. With the review slot set to codex,
  that was **every code review, final review and bugfix review in the
  installation**.

  Those prompts now spell out the method for non-Claude CLIs: pass 1 finds every
  plausible issue without judging, pass 2 actively tries to disprove each one,
  and only what survives is reported. Claude keeps the real reference, since it
  can run it.

  This is a *translation*, not the file-inlining used for `.claude/commands` and
  `.claude/skills` — there is no file to point at. A same-named marketplace
  plugin does exist on disk, but it is a different tool (drives `gh pr diff`,
  launches sub-agents, posts a GitHub PR comment), and inlining it would aim a
  reviewer at a pull request instead of the branch diff.

  Prompts that deliberately say "Do **NOT** use the /code-review skill" — the
  targeted re-review and the bugfix review, which opt out of the fan-out on
  purpose — are left alone.

### Added

- **Human gates are now reported on every way a run can start, including from
  no UI at all.** The first version of this checked only the Backlog tab's Start
  button — one of three entry points. The Workflow tab has its own start path,
  and an automated caller posts to the API directly. A run started from either of
  those saw nothing.

  That gap had teeth: an unattended job started an item carrying six gates,
  including an owner decision, then rewrote the spec to declare the gate
  automated and marked the item Reviewed — while the test underneath was
  unchanged. The scan now runs server-side on `POST /workflow/start`, so the
  gates come back in the response for **any** caller and are written to the
  server log for the ones with no screen. The Workflow tab renders them as a
  dismissible notice beside the run. Both endpoints share one helper rather than
  the copy the first version inlined.

- **Requirements only a person can discharge are surfaced on the Start click.**
  Starting a run from the Backlog now scans that item's spec set — the item
  file, its PRD, and the docs the PRD links — for requirements no agent can
  satisfy: a second person, a manual review, a recorded reviewer identity, a
  sign-off, an owner decision. If any are found, the first click lists them with
  file, line and the sentence itself, and offers **Start anyway** or **Cancel**.

  It is advisory and never blocks a start. The point is not to forbid human
  gates — they are legitimate, and an agent should not be making those calls on
  the owner's behalf — but to have them resolved up front rather than found
  eight rounds in. The prompt for this: a QA spec required "a second person
  reviews the fixture diff for sensitive data and records reviewer/date in the
  manifest". No agent can do that. It was reported BLOCKING in all seven
  code-review rounds of one run, the developer correctly refused to fabricate a
  reviewer every time, and the run hit its round cap having found **zero**
  product defects.

  A spec that has already *replaced* its gate is not reported as having one —
  "enforced mechanically, not by attestation" reads as a negation, because a
  list that cries wolf gets ignored.

### Fixed

- **Security: the human-gate scan could be pointed at files outside the project.**
  Introduced and fixed the same day, but it was on `main` in between — pull if you
  took `aab0a0b`. The scan built its file list from three untrusted sources: the
  `item` request parameter, a backlog item's `prd:` frontmatter value, and a regex
  over PRD body text. It resolved absolute paths as given and joined relative ones
  with no containment check, so `prd: /etc/hosts` or `?item=../../../../etc/hosts`
  read that file and returned every line matching a gate pattern in the API
  response — an information-disclosure primitive driven by repo content that
  agents write.

  Now guarded at both layers: the item id must match `^[A-Za-z0-9][A-Za-z0-9._-]*$`
  with no `..`, and every path the scanner reads goes through `assertInside`
  against the project root. A refused path is skipped rather than failing the
  scan, so one bad `prd:` value does not hide the gates in the other files.

- **QA was told dev servers were running when none were, and given a port the
  project does not use.** The QA prompt asserted "Worktree dev servers are
  already running on offset ports" unconditionally, falling back to a hardcoded
  `5173`/`4000` whenever the run had started none. A bugfix run works in the
  project root and starts no servers; a project with no `dev_commands` has none
  to start either way.

  The result on a hello-world bugfix: QA pointed `playwright-cli` at an invented
  `http://localhost:5173`, got `ERR_CONNECTION_REFUSED`, and reported it as a
  blocking finding — while the project serves on `4173` via Playwright's own
  `webServer` block, which starts it automatically (the E2E suite passed 7/7 in
  the same run). The fix planner then spotted the port mismatch and aimed a fix
  task at **the project**, i.e. at changing a working repo to match a prompt that
  was wrong.

  The section is now conditional: it lists the servers the workflow actually
  started, or states plainly that none were and that no port should be guessed —
  a connection refused on a port nobody serves is an environment characteristic,
  not a finding. When a step genuinely needs the app served, it points at the
  project's own configuration (`package.json` scripts, the E2E runner's
  `webServer` block, which names both the command and the port) instead of a
  default that belongs to no project.

- **An execution run that hit the fix-loop round cap could not be moved at all.**
  The execution flow parks a run at `review_cap_reached` but implemented no
  transition out of it — only the *review* flow had one, and it routes to steps
  (`reviewing`, `companion_specs`) that do not exist in an execution run. Every
  action answered "no valid transition for step=review_cap_reached", including
  the Force Continue button the UI offers. The run was unmovable without editing
  state by hand.

  Both ways out now work: **Another round** restarts the round budget and
  re-enters the source step, **Force Continue** re-enters that step's own
  approve path (so it routes wherever an approved review routes, and keeps
  doing so if that changes) and records the override on `wf.capOverrides`.

- **Expanding a backlog item could send the view back to the top**, putting the
  body you just asked for off screen. Expanding a row now pins that row in
  place. Note this was not reproducible from a browser against the same build —
  several rows, a full poll cycle, and both synthetic and real click paths all
  held position — so this anchors the symptom rather than claiming to have
  found the trigger. Pinning the clicked row is right regardless of cause.

### Upgrade steps

**In Build Studio** — hub and project-server both changed, so a full rebuild,
inject and app restart:

```bash
cd packages/hub && npx next build
cd packages/desktop && node inject-resources.js
```

**In each managed project** — nothing to do. The gate scan reads specs where
they already are and writes nothing.

### Notes for forks

`agent-skills.js` now has two mechanisms, and the distinction matters when you
add to either. `inlineReferencedDefinitions` resolves names to **files** — a
project edits `.claude/commands/qa.md` once and all three CLIs see it, which is
the property to preserve. `translateClaudeOnlyCapabilities` is the fallback for
capabilities that have no file because they live inside the Claude binary; it
rewrites the reference into prose. Prefer the first whenever a file exists, and
when adding to `CLAUDE_ONLY_TRANSLATIONS` match only the affirmative form — a
prompt that says "do NOT use X" must not be rewritten into a description of X.

`spec-human-gates.js` is pattern-based and deliberately conservative. Two
invariants if you extend `PATTERNS`: a phrase must be specific enough that
ordinary spec prose does not trip it (plain "review" is hopeless — every spec
says it about agents), and every addition needs a matching consideration in
`NEGATIONS`, or a spec that has removed its gate starts reporting one. The scan
result reports `total` and `truncated` alongside the capped list; keep that —
a silently truncated list reads as the whole list.

---

## 2026-08-09 — Non-Claude agents can finally read their own role definitions

### Added

- **Delete a recording from Home → Demos.** Each row in the recordings list has
  a delete button, behind a confirmation that names what is about to go — the
  recording, its rendered cuts, the upload master and your notes, whichever of
  those exist. Cancel holds focus and Escape closes, so the destructive button is
  never the one you hit by reflex. Deletion is permanent and nothing is moved to
  the Trash, which the dialog says outright. A recording that is still being
  written is refused rather than deleted: the recorder holds an open handle
  inside that folder, and pulling it out from under a live capture corrupts the
  take instead of cancelling it.

### Changed

- **Codex and OpenCode agents now receive the role definitions and skills their
  prompts refer to.** Build Studio scaffolds roles into `.claude/commands/` and
  skills into `.claude/skills/`, and the step prompts name them — "Use the /qa
  skill", "Use the `qa-browser-testing` skill". Those are Claude Code paths.
  Every non-Claude agent has therefore been running **without its role
  definition** and without any skill it was pointed at, silently, for as long as
  the CLI picker has existed.

  What such an agent does is not nothing — it substitutes something of its own,
  chosen with no knowledge of what the project provides. Those names now resolve
  at launch, at the one point where the agent's CLI is known, and the file
  contents are appended to the prompt for any CLI that cannot load them. Only
  names that actually exist on disk in that project are inlined, so a reference
  to a Claude Code built-in (`/code-review`) adds nothing rather than inventing
  something.

  Expect non-Claude prompts to grow by roughly the size of one role file plus
  any referenced skill — about 12 KB on a QA step here.

- **The QA visual-smoke step now names `playwright-cli` instead of describing
  the goal.** When a browser target is configured, the instruction gives the
  actual commands and explicitly rules out CLI-native browser tools
  (`agent.browsers`, Computer Use, in-app browser skills), including the standing
  rule that "No browser is available" means the wrong tool was used and is never
  a finding to report.

### Fixed

- **A codex QA agent could fail a run over a screenshot it was never able to
  take.** On a hello-world bugfix (a one-character Swedish typo, fixed correctly
  in the very first commit), QA needed a visual smoke, could not see the
  `qa-browser-testing` skill, and reached for codex's own in-app browser runtime
  — whose bundled instructions tell it to try that *before* falling back to
  standalone Playwright. In a headless tmux pane that runtime does not exist, so
  it got `No browser is available` and filed the gap as a **blocking defect**.
  Code review inherited the blocker, fix_plan planned work no developer could do,
  and the run reached round 2 with zero code defects ever found. `playwright-cli`
  was installed throughout and never invoked once.

  There was already a guard for this loop, added for an Electron project in
  July — but it only fires when `features.playwright_cli` is **false**. It
  covered "no browser configured" and missed "browser configured, but this agent
  cannot reach it". Both changes above close that second case.

### Known issues

- An environmental block and a real defect still reach the workflow through the
  same signal (`**Approved:** no` + a blocking count), so a gate that *cannot
  run* is indistinguishable downstream from one that ran and failed, and can
  still enter the fix pipeline as work no developer can complete. Giving QA a
  distinct "gate could not run" channel is the real repair; the changes above
  remove the cause that has actually fired, not the class.

### Upgrade steps

**In Build Studio** — this touches both the hub and the project-server, so it
needs a full rebuild and inject, then an app restart:

```bash
cd packages/hub && npx next build
cd packages/desktop && node inject-resources.js
```

Running project-servers need restarting too, or agents launched from them keep
using the old prompt assembly.

**In each managed project** — nothing to do. The role and skill files are read
where they already are; nothing is copied, moved or rewritten.

### Notes for forks

`agent-skills.js` resolves the names by **existence on disk**, never from a
list — `.claude/commands/<name>.md` for a `/name` reference, and
`.claude/skills/<name>/SKILL.md` for a backticked `` `name` skill `` reference.
Two invariants to preserve if you extend it:

- The command pattern is anchored on a word boundary before the slash, so path
  segments (`docs/qa/…`, `e2e/support/…`) cannot match. Loosening that inlines
  role files into prompts that never asked for them.
- If a CLI gains native `.claude/` loading, add it to `NATIVE_CLAUDE_DIR_CLIS`
  or its agents get the definitions twice.

Oversized files are skipped and *named* as skipped in the prompt rather than
truncated — an agent handed a silently-cut role definition treats the fragment
as the whole thing.

---

## 2026-08-09 — Recover no longer strands a planner step

### Fixed

- **Recovering a planner that died without reporting left the step with no way
  forward.** When an agent exits without posting its feedback, Recover falls
  back to reconstructing a report from the commits on the branch. That is right
  for a Dev agent, whose deliverable *is* the diff — and structurally wrong for
  a planner, whose entire output is the JSON task list it posts and which never
  touches git. So Recover filed a prose summary of *other* agents' commits under
  the planner's name, marked the step `done`, and reaped its window. The
  `fix_plan` approval gate then rejected it — correctly, since it parses planner
  feedback for a ```json block — and the run was stuck: the step could be
  neither approved nor recovered again.

  Recover now refuses the git fallback for `Planner` and `Fix Planner` and says
  why, pointing at Relaunch. A planner that reported nothing produced nothing to
  lose, so relaunching costs only the re-run. Transcript recovery is unchanged
  and still preferred for both roles — a planner's own words *do* contain its
  plan; only the commit-based reconstruction was ever incapable of recovering
  one.

### Upgrade steps

**In Build Studio** — sync the project-server into the app bundle and restart
it, then restart any running project-servers:

```bash
cd packages/desktop && node inject-resources.js --sync-only
```

**In each managed project** — nothing to do.

### Notes for forks

`exit-recovery.js` now exports `isPlanningRole()` and `PLANNING_ROLES`, and
`hasRecoverableWork(facts, role)` takes the role as an optional second argument
(omitting it keeps the old behaviour). If you add a role whose deliverable is a
plan rather than a diff, add it to `PLANNING_ROLES` — the matching uses the same
normalisation as the workflow API's `normalizeRole`, so spelling variants are
already covered.

---

## 2026-08-07 — Make the learnings system measurable per project

A review of the knowledge/learning system asked three questions: is it used,
can we tell where, and does it stop issues recurring. The first had an answer
(5.8% of injections are applied), the second did not, and the third was being
answered by a counter that had been dead for months.

### Added

- **Per-project learning counters.** `learnings-stats.json` now records
  `byProject` alongside the global totals, so "is this earning its keep in the
  project I am actually working in" becomes answerable. The global rate says
  whether the system works at all; only this says where.

### Changed

- **Stack-specific learnings no longer reach projects without that stack.** The
  injection budget is six entries per prompt, and the entries consuming it
  hardest were framework trivia in the wrong place: `Svelte bind:value…` at 831
  injections and **zero** applications, `@next/mdx auto-pipeline…` at 711/0,
  `__NEXT_PRIVATE_STANDALONE_CONFIG…` at 665/0. Fifty-eight Swift-tagged
  entries sat in the shared pool, eligible for an Electron/TypeScript project
  where none could ever apply.

  A learning with no stack tag is a general engineering principle and is
  **always** eligible — those are the entries that actually get applied, at
  18-29%. Only a learning declaring a stack the project lacks is dropped, and
  if the project's stack cannot be determined nothing is dropped at all.
  Withholding a relevant learning is a silent regression that resurfaces weeks
  later as a repeated mistake; showing an irrelevant one costs a sixth of a
  prompt. Measured on this installation: 22% of the eligible pool filtered for
  an Electron project, 4% for an iOS one, and **no project loses any of its own
  captured learnings**.

- **`timesCited` and `recurrences` are retired.** Both date from the
  keyword-citation era — which "cited" 67% of injections on coincidence — and
  neither has been written since self-reporting replaced it. A
  `recurrences: 5536` total reads like a live measurement of prevented
  recurrence, and nothing measures that. They now sit under `legacy` on each
  entry, and the stats file is backed up once before the first rewrite.

  **Recurrence prevention is still not measured.** Self-reporting captures
  claimed use, which is a different thing. Worth knowing before drawing
  conclusions from the numbers.

### Fixed

- **An agent you revive from the live terminal now clears its own error.** The
  watchdog's dead-process verdict was final: once an agent was marked `error`,
  nothing re-examined it. But that verdict is about a process, and a human can
  change the fact underneath it — answering a blocking prompt in the terminal
  revives an agent that has already been written off.

  Seen on a fix_execution run: the pane fell back to a shell, the agent was
  marked *"process exited… after 20m of work"*, the owner answered the question
  in the terminal, and the agent carried on working — while the card still
  showed an error and still offered **Recover** and **Approve**. Both move the
  step, and once the step moves the agent's eventual report is refused as
  belonging to a closed one, discarding the work in flight.

  The watchdog now clears the error and returns the agent to `running` when the
  pane shows a real agent process **and** the log is actively producing output.
  Both signals are required: a non-shell pane command alone could be a transient
  tool child, and recent output alone could be a dying process's last gasp.
  Getting this wrong is self-correcting — a falsely revived agent is re-judged
  on the next tick — whereas the old behaviour stayed wrong until someone
  noticed.

### Upgrade steps

**In Build Studio** — project-server only: `cd packages/desktop && node
inject-resources.js --sync-only`, then restart the project-servers.

**In each managed project** — nothing to do. Stack detection is automatic, and
the legacy-counter migration runs on first read.

---

## 2026-08-05 — Close the project-server to other browser tabs

### Security

Read this one even if you skip the rest: it changes who could reach your
project-servers, and the answer was wider than the README claimed.

- **The API no longer answers every website you visit.** Each project-server
  sent `Access-Control-Allow-Origin: *`, and it has no authentication of any
  kind. Binding to `127.0.0.1` — which it does — keeps out other *machines*, not
  other *tabs*: any page open in your browser could call
  `http://localhost:<port>/api/...` and read the response. That reaches project
  and PRD file contents, config, git operations, and agent session control. The
  wildcard paired with `Allow-Headers: Content-Type` also cleared the preflight
  for JSON bodies, so writes were reachable too, not only reads.

  The header is now echoed back only for an allow-listed origin — by default the
  hub, `http://localhost:18080` and its `127.0.0.1` spelling. Anything else gets
  no CORS headers and the browser refuses the response. Requests carrying no
  `Origin` at all are still served, because those are non-browser callers (the
  Electron health poll, the overseer's loopback call, `curl`) and were never the
  exposure.

- **The terminal WebSocket now checks its origin.** This is the half that CORS
  could not have fixed. WebSockets are exempt from the same-origin policy, so no
  response header stops a page from opening `ws://localhost:<port>` — and that
  socket hands every client the project's persistent pty and writes whatever it
  sends straight to the shell. Any page you visited could open an interactive
  shell as you, in your project directory. The handshake is now rejected with
  403 unless the origin is allow-listed.

  Had only the CORS half shipped, the boundary would have looked closed while
  the more direct path stayed open — which is why both landed together.

- **File routes no longer accept a sibling directory whose name extends the
  allowed one.** `files.js`, `status.js` and `runbooks.js` each checked
  containment with `abs.startsWith(base)`, which is a string test, not a path
  test: with `docs/` allowed, `docs-private/secret.md` passes it, because the
  characters do in fact match. A `path-guard.js` helper that gets this right has
  been in the tree — and tested against precisely this — since it was written;
  it was simply never wired into these four call sites. It is now.

  The `/chat` route is the one to notice. It writes nothing, but whatever it
  reads is pasted into the model's system prompt and streamed back, so an
  escape there was a way to read a file out through the response.

- **The document-write route stops accepting paths that end in code
  execution.** `PUT /api/file` checked only that the target was somewhere under
  the project — and carried none of the directory or file-type limits its
  read-side twin had. Writing `.git/hooks/pre-commit` was therefore allowed by
  the guard behaving exactly as designed, and ran as you on that repository's
  next commit. Writes are now confined to `.md`/`.markdown`/`.txt`, outside a
  blocked set of directories.

- **Sensitive directories are matched per path segment, not by string prefix.**
  The old `/^(\.git|node_modules|dist|\.next|\.env)/` test was wrong in both
  directions: it refused `.github/` for merely starting with `.git`, and it only
  ever examined the first segment, so `docs/.git/config` walked straight past
  it. Matching segments also let the list grow to the things that actually
  decide behaviour — `.github/` (runs in CI), `.claude/` (steers future agents),
  `.build-studio/` (ports and model selection), and `.env.*` variants.

- **Widening is possible, but now deliberate.** Set
  `BUILD_STUDIO_ALLOWED_ORIGINS` to a comma-separated list to replace the
  default allowlist, mirroring how `BUILD_STUDIO_LISTEN_HOST` works. A literal
  `*` in that variable is treated as an origin named `*` and matches nothing —
  the old behaviour cannot be restored by accident.

No evidence any of this was exploited; it is reachable-in-principle, found by
review, not by an incident.

### Added

- **A Rebase button on the CI/CD tab**, shown only when your branch is behind
  its remote. Merging a Dependabot PR on github.com — which the Monitor tab now
  actively encourages, one advisory at a time — moves the remote and leaves your
  local branch behind, so the next Push from this tab is rejected as
  non-fast-forward. The remedy was always a terminal away; the point is not to
  need a terminal in the middle of a flow that otherwise happens here.

  It appears directly above Push, because it is the step that unblocks it. What
  it does:

  - Fetches first, then rebases your branch onto the ref a push would update —
    the branch's own upstream, or the remote's default branch.
  - **Stashes and restores uncommitted work** (`--autostash`), so edits in
    flight are not a reason to be sent away.
  - **On conflict, aborts and puts everything back**, reporting which files
    clashed. Nothing is left half-done, and you choose whether to resolve it
    yourself or hand it to an agent.
  - **Refuses to act if a rebase is already in progress.** It will not abort a
    rebase it did not start — that is somebody's half-finished conflict
    resolution, and it is not this button's to discard. The refusal names
    `git rebase --abort`, because you can land in that state without having done
    anything: stopping or redeploying a project-server kills the `git` child
    along with it, parking the repository mid-rebase.

  A rebase can succeed and still leave you work: restoring the stash can itself
  conflict. That case is reported as a warning rather than a success, because
  "rebased 3 commits" over a conflicted working tree is how a broken tree gets
  pushed. A zero exit status is likewise not taken as proof the rebase finished
  — the route re-checks for a parked rebase afterwards and says so plainly.

  **Do not stop or redeploy a project-server while a rebase is running.** The
  `git` process is a child of that server and dies with it, leaving the
  repository parked mid-rebase — clean working tree, no conflict, but detached.
  `git rebase --abort` restores it and loses nothing. This is worth knowing
  because the symptom reads like a conflict and is not one.

- **Advisory rows now say what they need from you.** Previously a row you could
  clear by merging a waiting PR looked identical to one needing an afternoon's
  judgement, so a long list was untriageable and the honest response was to stop
  opening it. Each advisory now carries one of:

  - **merge** — Dependabot has a fix PR open and it is not a major. The row
    links to the PR rather than the advisory, because the PR is the action.
  - **major — review** — a PR exists, but a green build is not sufficient
    evidence to merge a major.
  - **pinned — decide** — a patched version exists upstream and no PR appeared,
    which almost always means a transitive pin. A decision, not a merge.
  - **no fix yet** — nothing to take.
  - **updates off** — security updates are disabled, so no PR was ever
    attempted and nothing can be concluded until they are on.

  Within a severity, rows needing a decision sort above rows you can merge, and
  the header splits the count — "18 ready to merge · 3 need a decision" rather
  than "21 open".

- **A row for "alerts are on but nothing acts on them."** A repository can see
  advisories and have no mechanism to fix them, which is how thirteen piled up
  on one project here when nine needed only a version bump. That state is now
  reported rather than left to be inferred from a list that quietly grows.

### Changed

- **"pinned — decide" is split into a fix you can run and a wait you cannot.**
  That one badge was covering two situations with opposite answers, and the
  common one was not a decision at all:

  - **run one command** — a fix is reachable without a breaking change. The row
    prints the exact command (`npm audit fix`, or a `uv lock --upgrade-package`
    for Python).
  - **breaking bump — review** — a fix exists, but only by moving a parent
    across a major version. A real decision, and the row names which parent and
    to what version.
  - **blocked upstream** — no fix is reachable at all until someone upstream
    ships a release.
  - **no PR — decide** — the honest remainder: a patch exists, no PR appeared,
    and we could not determine which of the above applies. This is the old
    behaviour, now confined to the cases that earn it.

  **For npm the verdict comes from `npm audit fix --dry-run`, not from reading
  the lockfile — and not from npm's `fixAvailable` flag either.**
  That distinction is the whole feature. Asking "does every current parent
  permit the patched version" gets the wrong answer whenever the fix arrives by
  updating an *ancestor*: `miniflare` pins `undici` to an exact version, but
  `miniflare` comes in via `wrangler`, and a wrangler within the range already
  in your `package.json` ships a miniflare carrying the patch. Reading the
  lockfile sees a hard pin and reports a dead end; npm sees a one-command fix.
  Every "blocked upstream" row on this installation was of that shape.

  The lockfile analysis is kept only for the direction it is still sound in — if
  every current parent already permits the patch, regenerating really does fix
  it — and is consulted only when `npm audit` is unavailable. Its "blocked"
  answer is no longer trusted at all.

  Measured here, every advisory previously filed under "pinned — decide" turned
  out to be clearable: 15 npm ones with a single `npm audit fix`, and a
  `cryptography>=42.0` whose lockfile simply pinned an older build. Demanding
  judgement where the answer is one command is how a list teaches you to stop
  opening it.

  **The analysis refuses to guess.** An ecosystem it has no reader for (only npm
  and pip today), an unreadable manifest, an `npm audit` entry that does not
  mention the specific advisory — each falls back to the vaguer label rather
  than asserting something wrong. A false "run one command" costs you a command
  that does nothing; a false "blocked upstream" hides a fix, which is worse.
  Saying *"I could not tell"* is cheaper than either.

  Sorting changed with it: **blocked upstream now sorts last**, below even "no
  fix yet". It is the one row that re-reading cannot change, and it is excluded
  from the "needs a decision" count — a number that stays non-zero no matter
  what you do is a number you stop believing.

- **Build Studio now runs `git fetch` on your projects.** It never did before,
  which meant the CI/CD tab's "behind: N" was only as current as the last time
  *you* fetched in a terminal. Two managed projects here were displaying
  **behind: 0** while their remotes had genuinely moved on — and that is the
  normal state immediately after merging a PR on github.com, which is exactly
  when the number gets read.

  The fetch is cached with a 60-second TTL and runs in the background off the
  CI/CD tab's poll, so the tab still answers instantly and a corrected count
  appears on the following poll rather than the current one. A repository whose
  fetch fails backs off to five minutes instead of retrying every poll.

  `git fetch` only updates remote-tracking refs — it does not touch your branch,
  your working tree, or your stash. But it is network traffic against your
  projects' remotes that did not happen before, so it is worth knowing about if
  you work offline or on a metered connection.

  Hovering "behind" now tells you when origin was last checked, so a zero can be
  told apart from a zero nobody has verified since yesterday.

- **The back button from a project now reads "← home", not "← projects".** The
  cross-project view holds four tabs — Projects, Demos, Model, Monitor — so
  labelling the container after one of its own children read as a loop: you
  clicked "projects" and landed somewhere whose first tab was also Projects.

  "Home" names the view's position rather than its contents, which is what
  "projects" got wrong and what any contents-based name would get wrong again
  the next time a tab is added. It also matches what the source has always
  called it (`home-tabs.tsx`, `HomeContent`, `HomePage`).

- **Enabling dependency alerts also enables security updates.** The button on a
  not-enabled row now switches on both. Enabling sight without action is the
  trap the row exists to close — turning on alerts alone produces a repo that
  watches advisories accumulate.

### Fixed

- **One file per status listing lost its first letter and sat in the wrong
  box.** The CI/CD tab showed `ocs` for `docs/…` and `2e` for `e2e/…`, filed
  under *staged* while actually being merely modified.

  `git status --porcelain` is columnar — `XY <path>`, index status then worktree
  status — so a leading space is data: `" M docs/a.md"` means *modified, not
  staged*. The command's output was passed through a `.trim()` that is correct
  for every other read in that module (a branch name, a rev count) and wrong
  here. It stripped the leading space from the **first line only**, which is why
  exactly one row misbehaved at a time: the line then read as index-status `M`,
  landing in the staged list, and the fixed-width path offset ate one character.

  Counts and the *Commit all changes* button were unaffected — the file was
  still counted, just under the wrong heading — which is why this stayed a
  cosmetic annoyance rather than causing a bad commit. "fatal: invalid refspec ''".** `git branch
  --show-current` is empty when HEAD is detached, and that empty string went
  straight into `git push origin ''`. The message named neither the cause nor
  the cure, and one managed project here hit it.

  The CI/CD tab now says HEAD is detached before you click, disables Push and
  Rebase (neither has a branch to act on), and leads with the part that actually
  matters: **a commit made while detached belongs to no branch**, so it becomes
  unreachable the moment you check one out. The warning gives the command to
  save it first. Detached HEADs are easy to reach by accident — checking out
  `origin/main` directly does it — and the old error gave no hint that anything
  was at risk.

- **The CI light no longer tracks whichever branch pushed last.** CI status
  considered every push run regardless of branch, so a push to a feature branch
  became "the latest run" and the light reported that branch's result. It is now
  scoped to the repository's default branch.

  Latent for most projects today, and it would have become permanent the moment
  Dependabot started opening PRs — those push constantly. The same scoping is
  correct for scheduled-job alerts, since GitHub only runs `schedule` workflows
  on the default branch.

- **Leaving the hub and coming back no longer drops you on Projects.** The home
  view never persisted its tab, so every return from a project reset it — which
  went unnoticed while Projects was where you wanted to be anyway, and became
  obvious as soon as there was a Monitor tab worth returning to. Per-project
  dashboards have persisted their function and tab for a while; home now does
  the same, in `localStorage` under `build-studio:home-tab`.

  A stored tab that no longer exists falls back to Projects rather than
  rendering nothing, and a first launch (`?onboarding=1`) still lands on
  Projects whatever was stored.

- **The Monitor tab no longer says "nothing to handle" before it has looked.**
  Between mount and the first poll returning, an empty list was reported as
  all-clear. It now says "checking…" until it actually knows.

### Upgrade steps

**In Build Studio** — `cd packages/hub && npx next build`, then
`cd packages/desktop && node inject-resources.js`, then restart the app.

**Restart every running project-server** — unlike the rest of this day's
entries, the security fixes live in `project-server/`, so a server that keeps
running keeps serving the wildcard and the old path checks. Stop and start each
one from the hub, or restart the Electron app. Until a given server is
restarted, that project is still reachable from any browser tab.

**In each managed project** — nothing to do.

**If you run the hub somewhere other than `http://localhost:18080`** — set
`BUILD_STUDIO_ALLOWED_ORIGINS` to that origin before restarting, or the hub's
SSE connections and terminals will be refused. The default covers the standard
Electron setup, where nothing is needed.

### Notes for forks

- **New containment guards must go through `assertInside`
  (`lib/path-guard.js`), never `abs.startsWith(base)`.** The latter reads as
  correct and is not. The helper and its tests predate this release; four call
  sites simply never used it, which is most of why this entry exists.
- **`PUT /api/file` is stricter than it was, and has no in-tree caller.**
  Nothing in the hub calls it — which is why the write restrictions could be
  drawn tightly without breaking a screen. If your fork writes through it, the
  limits are: text extensions only, and no path segment in `BLOCKED_SEGMENTS`.
  Widen those constants deliberately rather than removing the guard.
- **`fix-reachability.js` fails closed, and that is the design.** Every function
  returns null the moment it meets a version range, operator or manifest it does
  not confidently understand, and the caller keeps the vaguer label. It carries
  no semver dependency for the same reason — a hand-checked narrow grammar that
  opts out loudly is safer here than a broad one that always answers. If you add
  an ecosystem, preserve that: return null rather than a plausible guess.

- **A verdict needs attribution, not just evidence.** npm's update plan names
  packages without paths, so it says nothing usable about a package installed at
  several versions at once — which is normal, not exotic. `npmInstalledCopies`
  exists to detect that, and the plan is consulted only when exactly one copy is
  present. Any signal keyed on a bare package name deserves the same suspicion.

- **Ask the package manager before reading its lockfile.** The npm path went the
  other way first and was wrong on every row: reading the lockfile answers "can
  the patch be installed given the parents' *current* versions", when the
  question is "given their *allowed* versions" — and the two differ exactly when
  the fix comes from bumping an ancestor. `npm audit --json` answers the real
  question with the registry behind it. If you add an ecosystem, look for its
  equivalent (`pip-audit`, `cargo audit`) before writing range arithmetic.

- **`npm audit --json` exits non-zero whenever it finds anything**, which is the
  only case it is ever called in — read the report off the rejected exec's
  stdout, not from a success path that will never run.

- **Pass `--include=dev` to any npm command the project-server runs.** It is
  spawned with `NODE_ENV=production`, which npm reads as `--omit=dev` — so an
  audit reports *zero* vulnerabilities on a project whose advisories are all
  devDependencies, and every dependent check silently degrades to "could not
  tell" instead of failing. Build tooling is exactly where these advisories
  live, so the omission is close to total.

- **The CORS allowlist and the WebSocket check must stay in step.** They read
  the same allowlist from `lib/allowed-origins.js` on purpose. If you add an
  origin for one, you have added it for the other — and if you relax only the
  CORS half, you have reopened nothing, while relaxing only the WebSocket half
  reopens everything, since that socket is a shell.

---

## 2026-08-04 — A Monitor tab, and CI that tells you when it breaks

Two monitoring gaps closed together, because both came down to the same missing
piece: nothing polled GitHub unless you already had the right tab open. You
could not be told about a failure you were not already watching.

### Added

- **A Monitor tab** on the home view, beside Projects / Demos / Model. It lists
  cross-project conditions that nobody triggered and that can go red days after
  your last commit: scheduled workflows whose latest run failed, and open
  dependency advisories. Grouped worst-first, since that is how a morning triage
  actually reads.

  Nothing is stored. Every row is derived on each poll, so an alert is visible
  exactly as long as its condition holds — fix the advisory, or let the nightly
  job go green, and the row disappears on its own. There is no dismiss button by
  design: a stored acknowledgement drifts, and a Monitor tab still showing a
  vulnerability that was patched last week is one you learn to ignore.

- **Desktop notifications on CI failure and recovery.** Push, go do something
  else, and the app tells you when the run turns red — and again when it goes
  back to green, so you do not have to check to learn a fix landed. They fire
  from the Electron main process, so they arrive with the app in the background.

  Notifications are for *transitions*, never conditions: an unchanged red run
  never re-announces itself, and the first poll after launch only establishes a
  baseline. Otherwise every start-up would greet you with alarms about failures
  that may be a week old.

- **A red CI pulse** on the CI/CD tab, the function that owns it, and the
  project button in the status bar. It shares the existing pulse mechanic but
  not its colour — orange still means one thing only, "a human is blocking the
  machine, go unblock it", and that signal was worth protecting.

### Changed

- **The CI light now tracks your push CI, not whichever workflow ran most
  recently.** With no `deployment.ci_workflow` configured, CI status came from
  the single most recent run of *any* workflow — so on a project whose most
  frequent runs are nightly cron jobs, the CI/CD tab reported the cron's result.
  One managed project here showed a red CI light for a failing staleness gate
  while its actual push CI was green the whole time.

  CI now considers only `push` and `workflow_dispatch` runs. **If a project's CI
  light changes colour after this update, the new colour is the correct one** —
  and the scheduled job it used to be showing you has moved to the Monitor tab,
  where it belongs. Nothing to configure; `ci_workflow` still narrows the light
  if you have set it.

- **`deployment.ci_workflow` accepts a filename, a path, or the workflow's
  display name.** All three now resolve: `deploy-pages.yml`,
  `.github/workflows/deploy-pages.yml`, or `Deploy Pages`. Previously the value
  was handed straight to `gh run list --workflow`, which accepts the first two
  but not reliably the third; the value is now mapped through the repository's
  real workflow list before anything is filtered.

  Worth knowing because the two spellings are not derivable from each other — a
  workflow displayed as "Deploy to Pages" can live in `deploy-pages.yml` — so if
  you ever saw a blank CI light on a project with `ci_workflow` set, a mismatch
  between the two was the likely cause and is no longer possible.

- **`GET /api/deployment/ci-status` is served from cache.** It used to shell out
  to `gh` twice, synchronously, on every request. That was survivable while it
  only ran with the CI/CD tab open; now that CI state feeds the tab selector,
  the status bar and notifications, it is read continuously across every
  project. GitHub is queried on a backoff — fast while a run is in flight,
  every five minutes when nothing is happening — and one `gh run list` serves
  both the CI light and the Monitor tab's scheduled alerts.

  Projects without `deployment.repo` make no GitHub calls at all.

### Known issues

- **Dependency alerts start out enabled on very few repositories.** A repo
  without them returns a 403 and shows an *"alerts are not enabled"* row on the
  Monitor tab instead of advisories. That row is information rather than an
  error, and carries an **enable** button that turns the feature on through the
  same `gh` credential Monitor already uses.

  The button exists because linking to GitHub's settings page is a trap on a
  **private** repository: GitHub answers an unauthenticated request with 404
  rather than a sign-in prompt — it will not confirm the repo exists — so a
  browser session that is not signed in looks exactly like a dead link. Doing it
  server-side removes the browser, and the question of which browser profile
  answered, from the loop.

  If you debug that 403, ignore `gh`'s advice that it *"needs the
  `admin:repo_hook` scope"*. It is misleading: the same token reads alerts fine
  on the repository where the feature is on. The scope is not the problem.

- **A scheduled job is reported on its first failure**, at moderate severity,
  escalating to high once it has failed twice running. One failure may be flaky
  infrastructure — but suppressing it hides a real break for a full day, since
  the next data point is 24 hours away. If that proves noisy, the threshold is
  the thing to change.

### Upgrade steps

**In Build Studio** — full rebuild, since both hub and project-server changed:
`cd packages/hub && npx next build`, then
`cd packages/desktop && node inject-resources.js`, then restart the app *and*
the project-servers (the cached poller lives in the project-server).

If you are pulling this day and 2026-08-05 together — which is likely, as they
were published in one go — do the 2026-08-05 steps instead. They are the same
rebuild plus a mandatory project-server restart, and they cover this section.

macOS will ask permission the first time a notification fires.

**In each managed project** — nothing to do, but two things are worth knowing.
A project needs `deployment.repo` in `.build-studio/config.yaml` to appear on
Monitor at all; that is already set on the projects with CI. And dependency
advisories need Dependabot alerts enabled on the repository — see Known issues.

### Notes for forks

- **Alerts are derived, never stored, and that is load-bearing.** The auto-clear
  behaviour is not a feature that was built; it is what you get by keeping no
  state. If you add a source, make it queryable for its current condition rather
  than a fire-and-forget event, or you will need reconciliation logic that
  drifts. If you add acknowledgement, key it on a stable per-alert identity
  (GitHub's Dependabot `number`, never the package name) — keying on the
  package means acknowledging one advisory silently swallows the next one for
  that dependency, which is the one you most want to see.

- **New API surface.** On each project-server: `GET /api/monitor/alerts`,
  `GET /api/monitor/summary`, `POST /api/monitor/enable-alerts`. On the hub:
  `GET /api/monitor` (fans out across projects) and
  `POST /api/monitor/enable-alerts`. `GET /api/global-status` gained `ci` and
  `alerts` fields on each project — both optional and independently fetched, so
  a monitor failure cannot cost you the workflow status that route existed for.

- **Never poll GitHub from a UI cadence.** `lib/github-cache.js` exists so the
  hub can poll every 6 seconds while GitHub is queried once per TTL. Reading
  `gh` directly from a route puts a subprocess on every request, and once that
  route feeds a status bar rather than a single open tab, it is a continuous
  stream of authenticated calls against the same credential the push button and
  the CI-investigate agent depend on.

---

## 2026-07-31 — Recover stuck agents, reap finished ones, and pause before thrashing

Four separate stalls this week traced back to the same shape: workflow state
asserting an agent was `running` when nothing was behind it, or an agent
finishing without telling anyone. Each was recoverable, and in each case the
obvious remedy — relaunch the step — was the one that destroyed the work.

### Added

- **Recover an agent's report from its transcript.** An agent can complete its
  work — write the files, make the commit, print the full report — and then end
  its turn without running the feedback POST. The workflow then waits forever on
  output that already exists: the Claude CLI writes every turn to a JSONL
  transcript, and Build Studio already records each agent's `cliSessionId`.

  When a run halts, the banner now offers **↩ Recover \<role\>'s report** if that
  output is sitting on disk, and delivers it verbatim as the feedback the agent
  failed to send — full fidelity, not a scrape of the reflowed terminal. It is
  routed through the normal feedback endpoint, so format gates, telemetry and
  auto-advance all run unchanged; recovery is not a second, weaker path into
  workflow state.

  This beats nudging the pane, which is what one would try first: under memory
  pressure the process stops accepting input altogether, so a nudge cannot land,
  while the transcript is unaffected. Two agents were recovered this way after
  being confirmed unreachable. New: `GET /workflow/recoverable`,
  `POST /workflow/recover`.

- **A memory guard before each fan-out.** Agents are not launched into a machine
  with no room for them. The budget scales with the batch — roughly 200 MB per
  agent plus 1 GB headroom — so a one-agent bugfix is not blocked by a ceiling
  that exists for six-agent review fan-outs.

  It deliberately does *not* gate on swap used, the obvious signal: swap
  occupancy is a **lagging** measure. Measured at 89% on an idle machine with
  1.5 GB of agents running, it would have deferred every launch on a healthy
  box. Available memory (free + inactive + speculative + purgeable, as Activity
  Monitor counts it) is current rather than historical. Fails open — memory that
  cannot be read never blocks a launch, so non-macOS hosts are unaffected.

### Changed

- **Agents are configured per STEP GROUP, not per role.** The Model page had a
  Default / Developer / Reviewer slot, which cut across the grain of the actual
  decision: what you want from a model depends on what the *step* is doing, not
  on the job title of the agent doing it. The `reviewing` step ran Security on
  the Reviewer slot and Brand on the Default slot purely because of their role
  names, though both were reviewing the same PRD.

  The page now shows one row per group, plus a Default row that a group
  inherits from when it sets nothing:

  | Group | Steps |
  | --- | --- |
  | **Plan & specify** | `ceo_synthesis` `pm_scoping` `pm_draft` `pm_revision` `pm_fix` `pm_synthesis` `discovery` `architect_backfill` `companion_specs` `planning` `fix_plan` |
  | **Build** | `task_execution` `fix_execution` `qa_tests` `devops_init` `devops_detect` |
  | **Review & verify** | `reviewing` `team_review` `code_review` `security_audit` `qa_validation` `ac_verification` `coverage_matrix` `final_review` `capture_learnings` |

  Steps that launch no agent are deliberately absent — the human gates
  (`owner_consultations`, `owner_signoff`, `demo_review`, `device_testing`) and
  the mechanical git steps (`merge_for_review`, `merge_to_main`). They have no
  model to pick, so offering one would have been a lie.

  **The grouping is not hardcoded.** It lives in config as `step_groups`, at
  the installation level (`~/.build-studio/config.json`) or per project, so you
  can split the expensive backstop out of Review, add a cheap bucket for
  mechanical steps, or regroup entirely — without touching code:

  ```yaml
  # .build-studio/config.yaml — optional; omit to use the shipped grouping
  step_groups:
    plan:   { label: Plan & specify, steps: [pm_draft, planning, fix_plan] }
    build:  { label: Build,          steps: [task_execution, fix_execution] }
    review: { label: Review,         steps: [code_review, qa_validation] }
    gate:   { label: Final gate,     steps: [final_review] }   # e.g. keep the backstop expensive
  ```

  A step listed in two groups belongs to the first. A step in no group runs on
  the Default row, so a step added by a newer Build Studio still works before
  anyone has grouped it.

- **What the Model page shows is now what runs.** Precedence is reversed so the
  UI outranks `config.yaml`:

  ```
  per-run override  >  UI role slot  >  project config.yaml  >  preset  >  agent_defaults
                       (project Model page when "Use default" is unchecked,
                        otherwise the global Model page)
  ```

  `config.yaml` `step_models` / `step_efforts` used to outrank the role slots,
  so choosing a model in the UI silently did nothing on any step `config.yaml`
  named — and the agent card showed the `config.yaml` value with no hint the
  picker had been ignored. They are now a **fallback for what the UI has not
  configured**. A per-run override still wins over everything.

  **This will change how your steps run.** Because the global Model page always
  carries `default_model` and `default_effort`, and an empty per-role slot falls
  back to those, a project's `step_models` / `step_efforts` now only apply when
  the corresponding slots are *all* empty. A project running a deliberate
  per-step configuration — e.g. `task_execution: opus[1m]` at effort `xhigh` for
  whole-PRD monolithic work — will now get the role slot's model and effort
  instead. **Move that setting to the Model page** (uncheck "Use default" on the
  project and set the role slot) to keep it. `modelSource` on the agent card
  names the deciding layer in every case, so a value you did not expect says
  where it came from.

- **A global Model page change now reaches running project-servers.** The hub
  writes `~/.build-studio/config.json` and nothing told the servers, so each one
  kept the CLI slots it resolved at startup. Switching the global developer CLI
  and immediately starting a run launched agents on the **old** CLI while the UI
  showed the new one — the setting was right, the running server's copy was
  stale. Project-level edits never showed this, because saving them calls
  `reloadConfig()` directly; only the global path had no route back. The global
  file is now watched alongside `config.yaml` and `local.json`.

- **Finished agents are now closed instead of left running.** A CLI agent does
  not exit when it finishes; it sits at its prompt holding 100-200 MB
  indefinitely. Across a multi-round run this becomes the dominant memory cost —
  one 4-round review left 21 windows from rounds 1-3 resident, about 4 GB, long
  after the workflow had stopped referencing them (each round overwrites
  `steps[*].agents`, so nothing pointed at the old ones any more, and no sweeper
  could have found them either).

  An agent's tmux window is now closed the moment its feedback is recorded —
  which is also *before* the next round overwrites the record. On a 16 GB
  machine this is the difference between finishing a review and swapping hard
  enough that agents stop responding to input.

  **Its logs are not lost.** `pipe-pane` has always streamed each pane to
  `tmp/.logs/<window>-<workflow-id>.log`, and View Log now falls back to that
  file when the window is gone — so agent logs now outlive the session, which
  they previously did not. Set `reap_finished_agents: false` in a project's
  config to keep the old behaviour.

- **A launch that declines to do anything now says so.** The task-execution
  guard that refuses to start a second agent while one is in flight answered a
  bare `200`, indistinguishable from a successful launch. Auto-advance counted
  it as success and re-fired every 8 seconds forever, and a relaunch that hit it
  reported success while doing nothing. It now returns a `declined` reason,
  which auto-advance treats like any other refusal — surfacing it on the step
  after a few attempts instead of spinning silently.

### Fixed

- **A finished PRD review no longer skips companion specs and leaves the item
  Drafted.** A review had three ways to reach `completed`, and only one did the
  whole job:

  | Path | Companion specs | Item → Reviewed |
  | --- | --- | --- |
  | `companion_specs` approved | yes | yes |
  | round cap exceeded | **no** | **no** |
  | all reviewers approve cleanly in-round | **no** | yes |

  The backlog transition lived *inside* the `companion_specs` handler, so any
  path that skipped that step also skipped marking the item — the run reported
  success having silently dropped two phases. Observed on a review that ran its
  full four rounds: the item stayed `Drafted` and two of three **Required**
  companion specs were never written, while the PRD's own gate says every
  Required spec must exist before execution. The clean-approval path is the
  more insidious one: it *does* mark the item Reviewed, so the item looks ready
  while its preparation gate is unmet.

  Completion is now a single function that always marks the item, and no path
  reaches the end without passing through `companion_specs`.

- **The review round cap is now 5, up from 4.** With strict auto-advance on —
  where *any* finding, low severity included, sends the round back to PM —
  reaching four rounds before the last LOWs are cleared is ordinary rather than
  pathological, so the old cap was interrupting healthy runs. Projects that set
  `max_review_rounds` in `config.yaml` keep their own value.

  The number also had three spellings in code (`|| 4`, `|| 4`, `|| 2`), so a
  config that failed to supply it would cap the loop at 2 while the UI showed
  4. It now comes from one constant.

- **Hitting the review round cap now stops and asks, instead of ending the
  run.** Reaching the cap says the loop ran as long as you allowed — not that
  the PRD is finished — so the engine no longer decides for you. The run halts
  on a blocked `review_cap_reached` step (auto-advance will not act on it) and
  offers both ways out: **another review round**, or **move on to companion
  specs**. Neither is preselected, and the run cannot finish from there.

- **An agent that exits after committing is no longer reported as "stalled",
  and its work can be recovered.** Two gaps, both hit by the same run.

  The idle watchdog reported every silent agent as *"Stalled — may be stuck,
  waiting for input, or context exhausted"*. For a CLI with no resumable session
  (codex, opencode) that is systematically wrong: the dead-process check is
  deliberately downgraded for those, because the shell-pane heuristic false-fired
  on a healthy agent at two minutes — but the downgrade only means "not
  confident enough to auto-resume", not "alive". Observed on an agent that had
  committed 557 lines of tests and quit a quarter of an hour earlier. At the
  15-minute mark the pane is re-read, and an exited process is now named as one.

  Recovery previously required a Claude transcript, so those same CLIs had no
  route back at all. Where no transcript exists, Build Studio now reconstructs a
  report **from the commits** — and is careful about the difference. It is
  labelled `RECONSTRUCTED, not agent-authored`, states that it describes what is
  on disk rather than a conclusion the agent reached, raises any uncommitted
  leftovers as a caveat that the agent may have stopped mid-task, and closes by
  naming what it does *not* assert: correctness, completeness, or whether
  anything passes. The step's own gate still does the real validating.

  The agent's own words are always preferred when they survive; the git
  reconstruction is the weaker fallback and the UI says which one you are about
  to file.

- **A CI investigation survives leaving the CI/CD tab.** The run id lived only
  in the browser tab that started it, so navigating away and back discarded the
  only handle to a running investigation — the DevOps agent carried on, wrote
  its proposal, and nothing could ever surface it. The tab now rediscovers an
  investigation on mount via `GET /deployment/ci-investigate/active`, resuming
  the poll if it is still running or showing the proposal if it finished while
  you were elsewhere.

  Resolution deliberately does not trust the in-memory run record, which is the
  weakest of the three signals because it dies with the server. The **proposal
  file and the working tree** are durable, so a finished investigation is
  recoverable even when the run that produced it has been forgotten — which is
  precisely the case worth recovering. A run that vanished leaving no proposal
  reports itself as lost rather than spinning forever.

  Accepting or dismissing a fix now clears the record, so a proposal you have
  already dealt with stops re-appearing.

- **The CI/CD DevOps card no longer clips its own buttons.** The card was capped
  at 560px with `overflow: hidden` while the column holding Commit, Push and the
  deploy targets refused to shrink. A long target label — "iOS → App Store
  metadata (fastlane deliver)" — therefore pushed past the card edge and was cut
  off, and the info column beside it collapsed toward zero width, wrapping
  "versioning: semver" over the deploy descriptions. The card now uses the
  width available to it, matching the CI Health / Changelog / Working Tree
  sections below, and long labels wrap instead of setting the column's width.

- **A failing watchdog tick no longer kills the project-server.** The 30-second
  agent watchdog ran with no error handling, so any throw inside it became an
  uncaught exception and exited the process — the project simply disappeared
  from the hub, offering "Start server" with no indication why, while its agents
  carried on in tmux. The watchdog is advisory; it decides whether to nudge a
  stalled agent, and it must never be able to take down the server it watches.
  A failing tick is now logged and skipped.

- **A usage-limit block is now recognised as waiting, and resumes itself.** An
  agent parked on a provider usage limit looks exactly like a stalled one to an
  idle timeout — no output either way — and was reported as *"Stalled — no log
  activity for 15 minutes … may be stuck, crashed, or context exhausted"*. It
  was neither stuck nor crashed: the processes sat alive at their prompts, and
  the notice they printed says precisely when they resolve:

  ```
  You've hit your session limit · resets 10am (Europe/Stockholm)
  ```

  That notice is now read, the agent is marked **blocked** rather than errored,
  the Workflow tab shows *"N agents are waiting on the usage limit — resuming
  automatically at 10:00"*, and the run resumes on its own once the reset lands.
  Capped at three attempts per block, so a limit that keeps re-blocking surfaces
  instead of being hammered the moment each reset arrives. Nothing to click; the
  live terminal still works if you would rather push them along.

  The detection reads the **pane**, not the log tail: an idle TUI keeps
  repainting, so the notice ends up far back in the file — measured 140 KB of
  redraw after it in a real agent log, which any fixed tail would miss.

  Not marking these agents `error` is the load-bearing half, and it is what the
  next two entries are about.

- **Silence from a reviewer is no longer read as consent.** A reviewer that
  errored *without reporting* has not said "no objection" — it has said nothing.
  `error` counted as a terminal state, so when one reviewer returned and
  approved while five others were blocked, the round advanced on that single
  verdict, ran companion specs, and completed the run with five reviews missing.
  An approve now refuses while any reviewer failed without reporting, naming
  them, and takes an explicit `override` for the case where one is genuinely
  never coming back.

- **Feedback can no longer be filed against a step it was not written for.**
  Reports are matched to an agent by role *within the current step*, so a review
  arriving after the run moved on landed on whatever same-named agent now sat
  there. Four PRD reviews were recorded as companion-spec deliverables that way,
  marking that step complete without a single spec being written — the item
  reached `Reviewed` with all four Required specs missing from disk. Agents now
  stamp the step they were launched for into their feedback call, and a mismatch
  is refused with an explanation rather than misfiled. The content stays in the
  agent's transcript, where the recovery path can deliver it deliberately.

- **The paid-LLM test gate now blocks `openrouter.ai`.** It matched the three
  first-party endpoints but not the gateway, which mattered more than the
  omission suggests: one OpenRouter key fronts every model behind it, so a test
  calling it bills exactly like a direct provider call while naming none of the
  hosts the gate knew about. Found on a file that named both OpenRouter and
  Anthropic — the scan flagged the Anthropic line and walked past the OpenRouter
  one directly above it.

- **A step no longer fails to launch when the previous agent's window was the
  last one.** Reaping a finished agent's window (new in this release) ends the
  tmux session if nothing else is open, and tmux shuts the server down
  asynchronously — so a step launched in the same request as the reap could see
  the session alive and then hit `no server running` a moment later. The step
  was left half-started: an errored agent, no process, and a `dead_step` halt.

  Window creation now recovers by re-creating the session, and only when the
  session has genuinely vanished — a failure with the session still standing
  still surfaces. This was a regression introduced by the reaper in this same
  release; if you are pulling both at once you will not have seen it.

- **Agent cards no longer label every Claude model "Sonnet".** The badge
  detected the model family with `model.startsWith('opus')`, which only ever
  worked for the short aliases (`opus`, `opus[1m]`). Since the Model page began
  writing full ids discovered from models.dev, `claude-opus-5[1m]` failed every
  branch and fell through to the Sonnet default — so an Opus agent displayed
  **Sonnet** while genuinely running Opus, and `claude-haiku-4-5` did too.

  Display only: the launch flag, the workflow state and the CLI transcript all
  carried the right model throughout. But it made a correct configuration look
  broken, which is worse than an honest gap. Family is now matched anywhere in
  the string, Fable is recognised, and an unfamiliar model shows its own name
  instead of being labelled as whichever family sat last in the chain.

- **The account-usage widget no longer reports 1% as 100%.** Any usage figure
  at or below 1 was treated as a fraction and multiplied by 100, so a barely
  used account showed a full red bar saying the budget was gone. It failed in
  the worst direction and only on small values, which is why it looked
  intermittent — and why the weekly window beside it stayed correct.

  Every field involved is already named as a percentage (Anthropic
  `utilization`, Codex `used_percent`), and one live payload settles it:
  `five_hour: 2` next to `seven_day: 49`. As fractions those would be 200% and
  4900%. Values are now taken as given and clamped to 100.

- **A config change no longer stops propagating after the first one.** The
  config watcher watched files, but every writer here saves atomically — write
  a `.tmp`, then rename over the target. A rename replaces the inode, and a
  file watcher follows the inode it opened, so it fired exactly once and was
  then attached to a deleted file. Measured against three atomic writes: a file
  watcher saw one, a directory watcher saw all three. It now watches the
  containing directories and filters by name, which also picks up a
  `local.json` that did not exist when the server started.

- **A halted step is reported even with auto-advance off.** "Every agent died"
  was only ever recorded by the auto-advance tick, so the identical dead step
  produced no signal at all when auto-advance was off. It is now derived
  directly, and reads the same to every consumer.

- **A stalled task-execution agent is now timed out.** The 15-minute idle
  watchdog read only `steps[currentStep].agents`, which is empty for
  task-execution runs, so it never examined them. An agent that died on a
  provider usage limit sat marked `running` with a shell prompt in its pane for
  40 minutes past the timeout, reporting nothing wrong. It now sweeps agents in
  both homes, and marks the step's copy and the task's copy together — marking
  only one left the launch guard still seeing a running task.

- **A killed tmux session no longer leaves a task-execution run stuck forever.**
  The stale-session sweep marked running agents as failed, but read only
  `steps[*].agents` — and task-execution agents live on
  `taskExecution.taskStates[i].agents`, mirrored onto the step only by a
  function the normal launch path never calls. So the mirror is routinely empty
  while a task runs, and the sweep skipped exactly the case it existed for.
  After a machine restart the run sat inert with an agent marked `running` and
  no process behind it, reporting nothing wrong, while the project's workflow
  slot stayed held so nothing else could start.

- **Relaunching a task-execution step now works.** It reset the step but not
  `taskExecution`, leaving every in-flight task still marked `running` — so the
  launch guard declined and the relaunch silently did nothing, ending with the
  step `pending`, the task `running`, and no process anywhere. In-flight tasks
  are now returned to pending (finished ones stay done), and `completedTasks` is
  no longer discarded by the reset.

- **A project could go permanently unstartable because `GET /workflow` crashed.**
  A fix planner is free to emit a numeric task id — the `WorkflowStep` type has
  always declared `id?: number` — but the findings matcher called `.split()` and
  `.includes()` on it. The `TypeError` took the whole endpoint down with a 500,
  so the Workflow tab rendered nothing, the finished run could not be closed
  out, and because it still held the project's single workflow slot, *every*
  Start button in that project stayed blocked with no visible cause. The two
  endpoints disagreeing was the only clue: `start-readiness` doesn't use the
  matcher, so it kept correctly reporting "blocked" while the tab showed an
  empty screen. Ids are coerced instead of assumed. Present since the initial
  release; it needed a run whose planner happened to number its tasks.

- **A blocked Start button now tells you why.** The tooltip was on the `disabled`
  button itself, and Chromium dispatches no mouse events on a disabled element —
  so the explanation appeared only on buttons that weren't blocked, which is
  exactly backwards. It now lives on a wrapper, so hovering any blocked button
  gives the reason.

### Upgrade steps

**In Build Studio** — hub and project-server both changed, so a full inject, not
`--sync-only`: `cd packages/hub && npx next build`, then
`cd packages/desktop && node inject-resources.js`. Restart the app, and restart
the project-servers — the reaper, the memory guard and the stale-session sweep
are all server-side.

**Your existing agent settings migrate themselves — nothing to type.** The old
role slots are rewritten onto groups the first time a config is read:

```
developer_cli / developer_model / developer_effort   →  Build group
reviewer_cli  / reviewer_model  / reviewer_effort    →  Review group
default_*                                            →  unchanged; still the
                                                        fallback every group
                                                        inherits from
```

That mapping is exact for the steps each slot used to drive, so most steps run
on precisely what they ran on before. **Three shift**, because grouping unifies
steps the old slots split apart — all three move from the Default slot's values
to the group's:

| Step | Was | Now |
| --- | --- | --- |
| `reviewing` (Brand, Marketing, UX, Architect) | Default slot | Review slot — Security already used it |
| `capture_learnings` | Default slot | Review slot |
| `qa_tests` | Default slot | Build slot |

If your Default and Review slots differ, check `reviewing` and
`capture_learnings`; if Default and Build differ, check `qa_tests`. Anything you
dislike is one edit on the Model page, or a `step_groups` block moving the step
elsewhere.

**In each managed project** — **check any project that sets `step_models` or
`step_efforts` in `config.yaml`.** Those entries no longer outrank the Model
page, so a per-step model or effort you rely on will be replaced by the role
slot's value unless you move it to the Model page (uncheck "Use default" on the
project, then set the role slot). To find them:

```
grep -l -E '^(step_models|step_efforts):' */.build-studio/config.yaml
```

The two new config keys are optional and default to on:

```yaml
# config.yaml — both optional
reap_finished_agents: true    # false keeps finished agent windows open
memory_guard:
  enabled: true
  per_agent_mb: 200           # working-set estimate per agent
  headroom_mb: 1024           # left for the app, servers and OS
```

### Known issues

- Auto-advance is still implemented twice, client-side and server-side. Both
  now carry the dead-step guard, but a fix to one still has to be mirrored by
  hand into the other.

### Notes for forks

- **Agents live in two places.** Step agents are on `steps[key].agents`;
  task-execution agents are on `taskExecution.taskStates[i].agents` and only
  *mirrored* onto the step by `updateStepAgents`, which the normal launch path
  does not call. Any sweep over "all agents" must read both, or it will silently
  skip every task-execution run — use `agentRecovery.allAgentsOf(wf)`. The
  mirror is a shallow copy, so both views need marking to stay consistent.

- **Reaping is hooked to feedback, not to a timer.** That is deliberate: a
  periodic sweeper cannot find agents from earlier rounds, because each round
  overwrites `steps[*].agents` and the records are gone. The moment feedback is
  recorded is the last moment the agent is still addressable.

- **The memory guard fails open by design.** A guard that blocks work because it
  could not take a measurement is worse than no guard. If you extend it, keep
  unreadable input returning "allow".

- **The step grouping is data, not code.** `packages/shared/step-groups.js`
  supplies only the DEFAULT; the live mapping comes from config. If you add a
  workflow step, add it to a group there — or leave it, and it runs on the
  Default row rather than failing.

- **The per-role resolvers are gone.** `resolveCliForRole`,
  `resolveModelForRole`, `resolveEffortForRole` and `resolveAgentLaunchSettings`
  were removed from `shared/cli.js`; `resolveStepLaunchSettings(stepKey, wf,
  cliConfig, groups)` replaces all four. `isDeveloperRole` / `isReviewerRole`
  remain — the auto-reviewer rule still uses them. A fork calling the old
  functions should switch to the step-based one rather than reinstate them,
  since role-based resolution no longer matches what the UI shows.

- **One validator for both Model pages.** `validateCliPatch` in `shared/cli.js`
  is used by the project route and the installation-wide route. Two
  hand-written validators for one shape is how a value comes to be accepted in
  one place and rejected in the other.

## 2026-07-29 — Say why a run is stopped, and stop overruling the model picker

### Added

- **One derived answer to "can this proceed without me?"**
  (`project-server/lib/needs-attention.js`). The engine already halted correctly
  in half a dozen places, but each recorded itself differently — a stashed
  `autoAdvanceError`, a `blocked` step, a `review_cap_reached` step, a manual
  gate, a finished run still holding the slot. Nothing named the *condition*, so
  every consumer re-derived it from a different subset and they disagreed.

  Now derived (never stored — a stale "needs you" is worse than none) and served
  on `GET /workflow` and `GET /workflow/start-readiness` as
  `{ reason, step, title, detail, action }`. The Workflow tab shows one banner
  covering every halt, saying what happened and what clears it, replacing a
  banner that only knew about `autoAdvanceError`.

- **`modelSource` on each agent**, recording which layer chose its model —
  `step`, `role`, `preset`, or `default` — surfaced in the agent card's model
  tooltip. A model that isn't the one picked in the Agents tab now explains
  itself instead of reading as a broken picker.

### Changed

- **Workflow preset `step_models` / `step_efforts` no longer override the
  Agents-tab role slots.** They predate UI model configuration and encode a cost
  trade-off (`reviewing: 'sonnet'` — *"near-Opus at code analysis, far
  cheaper"*), and they silently outranked an explicit UI selection on every step
  a preset happened to name. Precedence is now:

  ```
  per-run override  >  project config.yaml  >  UI role slot  >  preset  >  agent_defaults
  ```

  A project's own `step_models` still wins over a role slot — it is a current,
  deliberate, more-specific choice. Only the *shipped* half was demoted, and it
  remains the fallback for a project nobody has configured, including a slot
  momentarily cleared mid-reconfig. `agent_defaults` is still the last resort, so
  an agent can never launch without a model.

  This was only possible after splitting the merge in `resolvePreset`, which
  flattened preset and project entries into one object with no provenance.

- **A completed-but-unfinished run no longer reads as "Busy" on the Backlog
  Start button.** It holds the workflow slot until closed, so a start still
  fails — but nothing is running and it will never clear on its own. It now shows
  red **Finish** with the reason, matching the rule that amber resolves itself
  and red waits for you.

### Fixed

- **The fix-task counter no longer shows a fraction that cannot move.** Under the
  monolithic fix builder one agent takes every task in a single pass, so
  `fixTaskIndex` stays at 0 and `completedTasks` stays empty until both jump to N
  at the end — the panel read `Fix 1/7` and `0/7 fix tasks completed` for the
  whole run, then completed. Worse, `Fix 1/7` named a specific task the agent was
  not working on. Monolithic runs now read `7 fixes in one pass`; the sequential
  path keeps its counter, where the count is real.

### Upgrade steps

**In Build Studio** — hub and project-server both changed: `cd packages/hub &&
npx next build`, then `cd packages/desktop && node inject-resources.js`. Restart
the app **and the project-servers** — `needsAttention` and the precedence change
are server-side.

**In each managed project** — nothing to do. But **check your agent cards after
the first run**: if a step was previously running a preset's model, it will now
run whatever the Agents tab says. That is the intended fix, and it may be a
stronger and more expensive model than before. To pin a step regardless of the
slot, set it in that project's `config.yaml` under `step_models` — project
entries still win.

## 2026-07-28 — Start a run from the Backlog tab

### Added

- **A Start button on every backlog row**, so a run can be kicked off from the
  item instead of retyping its id into the Workflow tab. The run type is derived
  from the item, mirroring the server's own start guardrails:

  | Item | Status | Starts |
  | --- | --- | --- |
  | Bug | `Backlog` or `Blocked` | `bugfix` |
  | Feature / Task | `Drafted` | `review` |
  | Feature / Task | `Reviewed` | `execution` |

  Anything else hides the button rather than offering a click that would 409.
  Run options are fixed per type, matching how these are run in practice:
  review goes out auto-advance + strict, execution and bugfix go out
  auto-advance + skip-demo-review.

- **`GET /workflow/start-readiness`** — reports `activeWorkflow`, `branch`,
  `onDefaultBranch` and `dirty`, so the button can show *why* it is blocked
  before the click. Read-only; it runs the same git reads the start guardrail
  does. The server remains authoritative — this only avoids offering a
  click that would be rejected.

  The two blocked states are coloured differently on purpose, because they ask
  different things of you: **amber "Busy"** (a run is already active) clears by
  itself when that run ends; **red "Blocked"** (uncommitted changes, or not on
  the default branch) waits for you to commit, stash, or switch back. A dirty
  tree blocks execution and bugfix only — review creates no branch and commits
  to the default branch, so it runs fine alongside uncommitted drafts, exactly
  as the server guardrail allows.

### Upgrade steps

**In Build Studio** — hub and project-server both changed, so a full inject, not
`--sync-only`: `cd packages/hub && npx next build`, then
`cd packages/desktop && node inject-resources.js`. Restart the app, and restart
the project-servers too — the readiness endpoint is server-side.

**In each managed project** — nothing to do.

## 2026-07-28 — Auto-advance no longer walks past a dead step

### Fixed

- **Opening the app could advance a workflow past a step whose agents all died,
  marking unreviewed work `completed` and merging it.** Auto-advance is
  implemented twice — a server-side tick and a client-side loop in
  `workflow-view.tsx` that runs whenever the workflow view is mounted. Only the
  server had the guard for a step where every agent errored with no feedback; the
  client counted `status: 'error'` as done, found no blocking verdict (there was
  no feedback at all to find one in), and approved the step forward. The server
  would halt and stash `step.autoAdvanceError`, and the next time anyone opened
  the app the client walked straight past it.

  Seen on fazon `faz-197`: a Codex reviewer died three seconds in on an MCP
  authorization error, the server correctly halted for seven hours, and opening
  the app advanced `code_review` through `merge_to_main` — merging five fix
  commits whose round-2 review never ran. The client now mirrors the server's
  guard. Note the guard is deliberately narrow: a step where *some* agents
  reported still advances on those reports; only a step where *nothing* reported
  is treated as dead.

### Known issues

- **Auto-advance still exists in two places.** This fix brings the client back in
  line, but two implementations of one policy will drift again. The durable fix
  is to delete the client loop and let the server tick own advancement.

### Upgrade steps

**In Build Studio** — hub-only change: `cd packages/hub && npx next build`, then
`cd packages/desktop && node inject-resources.js`, then restart the app. The
project-servers can keep running; the guard is client-side.

**In each managed project** — nothing to do. But if a workflow of yours ever
advanced past a step whose agents all died, its later steps ran on unreviewed
work — worth checking any run that reported success while an agent shows
`status: error`.

## 2026-07-27 — Next.js 16.2.12 (nine advisories)

### Fixed

- **`next` 16.2.10 → 16.2.12**, closing nine advisories published that day — four
  high, five medium. They cover SSRF in rewrites and in Server Actions on custom
  servers, a middleware/proxy bypass, unauthenticated disclosure of internal
  Server Function endpoints, denial of service in Server Actions and in the image
  optimization API via SVG, and two cache-confusion issues. All are fixed in
  16.2.11; `packages/hub/package.json` already declared `^16`, so this needed no
  override. Most require network reach to the hub, which the loopback change
  above independently limits to the local machine.
- **`postcss` override tightened to `^8.5.18`** (top-level resolves to 8.5.23).
  The previous `^8.5.10` still permitted 8.5.10–8.5.17, which are vulnerable to a
  path traversal in source-map auto-loading.

### Known issues

- **`next` bundles its own `postcss` 8.4.31**, which is vulnerable to the three
  postcss advisories. `next` pins that version exactly, and unlike 16.2.10 it no
  longer dedupes to the root override — `npm dedupe`, a tightened range, and a
  scoped `next: { postcss }` override all failed to collapse it, so no override
  is left in place pretending to fix it. It is build-time only: `postcss` appears
  in neither the standalone build output nor the shipped `.app`, it processes
  only this repo's own stylesheets during `next build`, and all three advisories
  require attacker-controlled CSS. Expected to resolve when `next` bumps its pin.

### Upgrade steps

**In Build Studio** — `npm install` to pick up the lockfile change, then rebuild
and inject. A Next version change lives in the standalone bundle, so this needs
the full `node inject-resources.js`, not `--sync-only`.

**In each managed project** — nothing to do.

## 2026-07-27 — Security: bind to loopback, patch `fast-uri`

### Added

- **`SECURITY.md`** — private vulnerability reporting (enabled on the repo), plus
  an explicit scope: what counts as a vulnerability versus what follows from the
  design. The unauthenticated local API on its loopback binding and agents
  executing code are deliberate; escaping those boundaries is not.
- **A "Security & intended use" section in the README**, above the install
  instructions. Build Studio is a local single-developer tool, not hardened for
  shared or production environments, and it runs AI agents that execute code —
  worth knowing before the first run rather than after.
- **`license: "Apache-2.0"` in every `package.json`.** The repo has always been
  Apache-2.0 via `LICENSE` and `NOTICE`, but the package metadata declared no
  licence at all, which is the kind of inconsistency that matters for anyone
  consuming or redistributing the packages.

### Fixed

- **The hub and every project-server listened on all network interfaces.** The
  hub set `HOSTNAME: '0.0.0.0'` explicitly and project-server called
  `server.listen(port)` with no host, which Node defaults to `0.0.0.0`. On any
  shared network — café, coworking space, hotel, client office — anyone could
  reach the dashboard and every project-server API, none of which require
  authentication: they start and stop workflows, write project config, read
  project files, and proxy tmux sessions. The only client is the Electron app on
  the same machine, over `localhost`, so nothing was gained by binding wide.
  Both now bind `127.0.0.1`. `next dev` was doing the same in dev mode and is now
  pinned too.

  Set `BUILD_STUDIO_LISTEN_HOST=0.0.0.0` to opt back in deliberately — e.g. to
  reach the hub from a phone on the same network. Treat that as exposing an
  unauthenticated API, and prefer an SSH tunnel where you can.

- **`fast-uri` bumped to 3.1.4** (CVE-2026-16221, GHSA-v2hh-gcrm-f6hx, CVSS 7.5)
  via a root `overrides` entry. It arrives through
  `electron-builder → app-builder-lib → ajv`, all build-time, so the vulnerable
  code never shipped in the app — but the patch is within `ajv`'s declared
  `^3.0.1` range, so there is no reason not to take it.

### Known issues

- **`sharp` 0.34.5 (GHSA-f88m-g3jw-g9cj) is still present**, pulled in by
  `next@16.2.10`. The libvips CVEs require processing untrusted image input, and
  no such path exists today: `images.remotePatterns` is unset so every remote URL
  is rejected, the only same-origin sources are repo-shipped files under
  `public/` and the `/avatars/[...path]` route (locked to
  `^\d+\/[\w-]+\.png$` with a traversal guard), and nothing in the app accepts an
  image upload. There is no clean fix yet — even `next@16.2.12` pins
  `sharp: ^0.34.5`, so the first patched release (0.35.0) is outside the range
  Next declares. **Re-evaluate before adding any image upload, any
  user-supplied avatar, or an `images.remotePatterns` entry.**

### Upgrade steps

**In Build Studio** — `npm install` for the `fast-uri` override, then rebuild and
inject. **Restart the project-servers, not just the app** — the loopback bind is
project-server code, so any server left running from before stays on `0.0.0.0`
and the fix appears not to have worked. Confirm with:

```bash
lsof -nP -iTCP -sTCP:LISTEN | grep -E ':(18080|300[0-9])'
```

Every line should read `127.0.0.1`, not `*`.

**In each managed project** — nothing to do. But if you have been running Build
Studio on untrusted networks, note that the dashboard and every project-server
API were reachable by anyone on that network, unauthenticated, until this change.

## 2026-07-27 — Demo recorder: output folder, narration, signature re-seal

### Added

- **The demo recordings folder is configurable** from the Demos tab. Precedence:
  `DEMO_RECORDINGS_DIR` env → your setting → a folder next to your managed
  projects → `~/Movies/build-studio-demos`. The panel shows which tier won, and
  goes read-only when the env var overrides. Backed by
  `GET`/`PUT /api/demos/settings`, which writes `demoRecordingsDir` into
  `~/.build-studio/config.json`.

### Fixed

- **Narration was dropped from rendered demos.** The EDL render passed `-an`, so
  microphone audio on manual segments never reached the output. Segments with an
  audio stream now keep it, speed-matched to the video via an `atempo` chain
  (ffmpeg clamps `atempo` to 0.5–2.0, so larger factors chain), and silent
  clips — automation timelapses have no audio — are padded with `anullsrc` so
  everything concatenates uniformly.
- **Injecting into the `.app` broke its code signature and silently revoked
  Screen Recording.** Writing files into an already-signed bundle invalidates the
  sealed-resource hashes; macOS then treats the app as tampered and drops its TCC
  grants, so `desktopCapturer` fails with "Failed to get sources".
  `inject-resources.js` now re-seals after every inject, auto-detecting an Apple
  Development identity (override with `BUILD_STUDIO_SIGN_IDENTITY`) and falling
  back to ad-hoc signing. Added `NSScreenCaptureUsageDescription` so the prompt
  explains itself.
- **The recorder and the hub resolved the recordings folder with two separate
  copies of the same logic**, which could drift and have the recorder write where
  the hub does not look. Both now call
  `@build-studio/shared/demo-recordings`.

### Upgrade steps

**In Build Studio** — **re-grant Screen Recording once** if you injected before
this landed: macOS may still hold a revoked grant for the tampered bundle.
System Settings → Privacy & Security → Screen Recording, toggle Build Studio off
and on, then restart the app. With a cert-signed build the grant is keyed to the
designated requirement, so it survives all later rebuilds; an ad-hoc fallback
needs a re-grant after each rebuild.

**In each managed project** — nothing to do.

Existing recordings are unaffected: the default resolution order is unchanged,
so a folder that resolved before still resolves the same way.

## 2026-07-27 — Model catalog auto-discovery, uniform role slots

Claude model list auto-discovery, uniform role slots, and per-step overrides
that reach every CLI.

### Added

- **Claude models are discovered from models.dev** instead of a hand-maintained
  list — the same source that already backed the Codex and OpenCode pickers. New
  Anthropic releases appear without a code change. `[1m]` variants are
  synthesized only for models whose context window is actually 1M, so Haiku 4.5
  and Opus 4.1/4.5 correctly don't get one.
- **Per-model Claude effort options**, read from models.dev `reasoning_options`.
  Replaces the static ladder plus a `model.startsWith('opus')` heuristic that
  stripped `xhigh` from Fable. Where models.dev has no entry the documented
  ladder is still offered — its Anthropic coverage is partial (`claude-sonnet-5`
  reports none despite supporting the full range), and hiding a real control is
  worse than offering one the CLI ignores.
- **`step_models` / `step_efforts` accept a per-CLI map**, so a step can pin a
  model on any CLI rather than Claude alone:

  ```yaml
  step_models:
    code_review:
      claude: sonnet5
      codex: gpt-5.6-sol
      opencode: openrouter/moonshotai/kimi-k3
  ```

- `buildCliFlags(cli, model, effort)` in `@build-studio/shared/cli` — the single
  place mapping a resolved triple to command-line fragments, now used by both the
  pure resolver and the workflow launcher.

### Changed

Behaviour that shifts on an unmodified config:

- **The Reviewer slot applies in every workflow type**, not just `execution`.
  Reviewers in bugfix / review / kickoff / demo_review runs now follow
  `reviewer_cli` / `reviewer_model` / `reviewer_effort` instead of the Default
  slot. The legacy per-run `wf.reviewerCli` knob stays execution-scoped so
  in-flight runs keep their assignment.
- **`Final Reviewer` follows the Reviewer slot** (was the Default slot).
- **`developer_model` / `developer_effort` inherit the Default slot when unset**,
  matching the Reviewer slot. Previously an unset Developer model meant "let the
  CLI pick its own default" — if that was deliberate, pin the Developer row
  explicitly to restore it.
- **`step_efforts` and `agent_defaults.effort` apply to every CLI.** The token
  vocabulary is shared (`claude --effort`, `codex model_reasoning_effort`,
  `opencode --variant`), so these were Claude-only by accident. Note not every
  model accepts every level — older Codex models stop at `high`; use a per-CLI
  map to narrow. `step_models` values stay Claude-only in their bare string form
  by design, because those are Claude short names.
- **One-shot and run-task agents change model.** `lib/oneshot.js` and
  `lib/api/run.js` each carried a private map pinned to `claude-opus-4-6` /
  `claude-sonnet-4-6`; both now use the shared `MODEL_IDS`, so those paths move
  to whatever `opus` / `sonnet` resolve to (currently Opus 4.8 / Sonnet 5).
- **The Claude picker lists CLI aliases plus full model ids** (`claude-opus-5`,
  `claude-sonnet-5[1m]`). Version-pinned legacy keys (`opus4.7`, `sonnet4.6`,
  `sonnet5`, …) still resolve in stored configs but are no longer offered as
  options. Nothing breaks; the spelling in the dropdown changes.
- **Per-project catalog endpoints are backed by the shared `getCatalog`.**
  `/api/opencode/models` and `/api/opencode/model-efforts` no longer hand-roll
  their own fetch, TTL and stale-fallback logic; they share one
  `.build-studio/cli-catalog-cache.json` instead of two separate files.
- `opus` still resolves to Opus 4.8 — deliberately **not** promoted to Opus 5,
  which is selectable explicitly as `claude-opus-5`.

### Fixed

- **A catalog cache written before a field existed satisfied the TTL check and
  served that field as `undefined` for up to 24h after an upgrade**, which made
  the Claude picker silently fall back to its static list. Cache reads are now
  schema-guarded: a payload missing any currently-read field forces a refetch,
  while still serving as the offline fallback.
- **An inherited Developer/Reviewer CLI rendered identically to an explicitly
  chosen one**, so moving the Default row looked like it silently moved the
  others. Inherited picks now render dashed/outlined, and re-clicking a pinned
  CLI hands the slot back to Default.
- **Per-step overrides never reached Codex or OpenCode agents.** The launcher
  hand-rolled its own flag strings for Claude and reused the shared resolver only
  for the other two, so the step layer existed on one path only.
- **`.gitignore` enumerated cache files by name and missed
  `opencode-model-efforts-cache.json`**, which was committed into managed
  projects. Now a `.build-studio/*-cache.json` glob covering present and future
  cache files.
- Model/effort resolution validates on the way out: a model incompatible with its
  CLI, or an effort that isn't a plain token, yields no flag rather than reaching
  a shell command line.

### Upgrade steps

**In Build Studio**

1. **Rebuild, inject, restart.** Both `hub/` and `project-server/`+`shared/`
   changed, so `--sync-only` is not enough:

   ```bash
   cd packages/hub && npx next build
   cd packages/desktop && node inject-resources.js
   ```

   Then restart the app — **and this time restart the project-servers too.**

   Project-servers are detached `node` processes that deliberately outlive the
   app, so an update can land without interrupting in-flight workflows or their
   tmux sessions; the app re-adopts them on launch. That property is usually what
   you want, but it means a surviving server keeps running the code it started
   with. This change lives in project-server, so any server left running stays
   bound to `0.0.0.0` and the fix looks like it silently failed.

   `inject-resources.js` lists servers on stale code after every run. Either stop
   and start each project from the hub, or:

   ```bash
   node inject-resources.js --restart-projects
   ```

   To confirm nothing is left on the old build:

   ```bash
   lsof -nP -iTCP -sTCP:LISTEN | grep -E ':(18080|300[0-9])'
   ```

2. **Review the `Changed` section above** — several items alter agent behaviour
   without any config edit.

**In each managed project** — run this in every repo Build Studio manages, not
just in Build Studio itself:

1. **Untrack any committed cache file.** This is the one thing that fails
   silently, because the efforts cache was never in the gitignore list, so it was
   committed into managed projects:

   ```bash
   git ls-files '.build-studio/*-cache.json'    # anything listed is tracked
   git rm --cached <anything listed>
   ```

   Re-onboarding adds the `.build-studio/*-cache.json` glob automatically;
   otherwise add it to that project's `.gitignore` by hand.

2. **Delete the two orphaned caches** (optional, ~350KB each). A new
   `.build-studio/cli-catalog-cache.json` replaces
   `opencode-models-cache.json` and `opencode-model-efforts-cache.json`; the old
   two are no longer read.

3. **Nothing to migrate in `config.yaml`.** Bare `step_models` / `step_efforts`
   values keep working unchanged.

The hub's own `~/.build-studio/opencode-catalog-cache.json` needs no action — it
refetches itself on schema mismatch.

### Notes for forks

- `CLAUDE_MODELS` is no longer the picker source; it now serves only as the
  offline fallback. A fork reading it directly will silently get the old static
  list.
- If you add a field to the catalog cache payload, add it to
  `isCurrentCatalogSchema()` too — and never the reverse. A field in the schema
  check that the payload never produces makes every read miss the TTL and refetch
  on every request.
