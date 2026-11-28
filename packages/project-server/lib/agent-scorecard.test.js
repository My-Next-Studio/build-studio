'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  severityFromFeedback, agentRecords, aggregate, appendRun, readLog, dedupe,
  USAGE_TRUSTED_FROM,
} = require('./agent-scorecard');

const AFTER = '2026-09-01T10:00:00.000Z';   // usage recorded post-fix: trusted
const BEFORE = '2026-08-09T10:00:00.000Z';  // pre-fix: not trusted

const usage = (over = {}) => ({
  inputTokens: 1000, outputTokens: 200, cacheRead: 50000, cacheCreate: 100,
  costUSD: 0.5, model: 'claude-opus-5', source: 'transcript', ...over,
});

function wfWith(agents, over = {}) {
  return {
    id: 'wf-1', type: 'execution', input: 'EX-1', round: 2, updatedAt: AFTER,
    steps: { code_review: { agents } }, ...over,
  };
}

// ── severity parsing ─────────────────────────────────────────────────────────

test('a structured verdict yields its three counts', () => {
  const s = severityFromFeedback('## Review: QA\n\n**Approved:** no\n**Blocking:** 2  |  **Medium:** 3  |  **Low:** 1\n');
  assert.deepEqual(s, { blocking: 2, medium: 3, low: 1 });
});

test('feedback with no verdict is null, not zeroes', () => {
  // A builder posts an implementation report with no severities. Counting that
  // as 0/0/0 would make every builder look like a flawless reviewer in any
  // average over "findings raised".
  assert.equal(severityFromFeedback('Implemented all ACs; suite green.'), null);
  assert.equal(severityFromFeedback(''), null);
  assert.equal(severityFromFeedback(null), null);
});

test('a verdict missing the optional tiers still counts blocking', () => {
  assert.deepEqual(severityFromFeedback('**Blocking:** 0'), { blocking: 0, medium: 0, low: 0 });
});

// ── flattening a workflow ────────────────────────────────────────────────────

test('both agent homes are swept, including task_execution', () => {
  // task_execution's agents live under taskExecution.taskStates; the step-level
  // mirror is routinely empty mid-run. Reading only steps[] drops the builder —
  // the role a scorecard most wants to see.
  const wf = wfWith([{ role: 'Code Reviewer', status: 'done', startedAt: AFTER }], {
    taskExecution: { taskStates: { '0': { agents: [{ role: 'iOS Dev', status: 'done', startedAt: AFTER }] } } },
  });
  const roles = agentRecords(wf, 'p').map((r) => `${r.role}@${r.step}`).sort();
  assert.deepEqual(roles, ['Code Reviewer@code_review', 'iOS Dev@task_execution']);
});

test('duration is computed only when both timestamps are present and ordered', () => {
  const [a, b, c] = agentRecords(wfWith([
    { role: 'A', startedAt: AFTER, completedAt: '2026-09-01T10:00:30.000Z' },
    { role: 'B', startedAt: AFTER },
    { role: 'C', startedAt: '2026-09-01T10:01:00.000Z', completedAt: AFTER }, // ends before it starts
  ]), 'p');
  assert.equal(a.durationMs, 30000);
  assert.equal(b.durationMs, null);
  assert.equal(c.durationMs, null, 'a negative duration is not data');
});

// ── the trust boundary, which is the point of the module ─────────────────────

test('usage recorded before the attribution fix is not counted as data', () => {
  // Pre-2026-08-22 numbers came from a time-window sweep that charged six
  // concurrent reviewers for all six, overstating one round by 4.3x. Averaging
  // that into real measurements produces a confident wrong answer.
  const [r] = agentRecords(wfWith([{ role: 'QA', startedAt: BEFORE, tokenUsage: usage() }]), 'p');
  assert.equal(r.tokens, null);
  assert.equal(r.costUSD, null);
  assert.equal(r.usageSource, null);
});

test('usage recorded after the fix is counted', () => {
  const [r] = agentRecords(wfWith([{ role: 'QA', startedAt: AFTER, tokenUsage: usage() }]), 'p');
  assert.equal(r.tokens.cacheRead, 50000);
  assert.equal(r.costUSD, 0.5);
});

test('the boundary constant is the date of the attribution fix', () => {
  assert.match(USAGE_TRUSTED_FROM, /^2026-08-22/);
});

test('a null cost on trusted usage stays null rather than becoming zero', () => {
  // An unpriced model. Zero would make the role look free.
  const [r] = agentRecords(wfWith([{ role: 'QA', startedAt: AFTER, tokenUsage: usage({ costUSD: null }) }]), 'p');
  assert.notEqual(r.tokens, null, 'tokens are still measured');
  assert.equal(r.costUSD, null);
});

// ── aggregation ──────────────────────────────────────────────────────────────

test('rows group by project, role and step', () => {
  const recs = [
    ...agentRecords(wfWith([{ role: 'QA', startedAt: AFTER, tokenUsage: usage() }]), 'alpha'),
    ...agentRecords(wfWith([{ role: 'QA', startedAt: AFTER, tokenUsage: usage() }]), 'beta'),
  ];
  const rows = aggregate(recs);
  assert.equal(rows.length, 2, 'same role in two projects must not merge — the comparison IS the product');
});

test('measured, unpriced and unmeasured are counted separately', () => {
  // Three different states that a single "cost" column would flatten into one
  // misleading number.
  const recs = agentRecords(wfWith([
    { role: 'QA', startedAt: AFTER, tokenUsage: usage() },                    // priced
    { role: 'QA', startedAt: AFTER, tokenUsage: usage({ costUSD: null }) },   // measured, unpriced
    { role: 'QA', startedAt: BEFORE, tokenUsage: usage() },                   // untrusted era
    { role: 'QA', startedAt: AFTER },                                         // no usage at all
  ]), 'p');
  const [row] = aggregate(recs);
  assert.equal(row.agents, 4);
  assert.equal(row.pricedAgents, 1);
  assert.equal(row.unpricedAgents, 1);
  assert.equal(row.unmeasuredAgents, 2);
  assert.equal(row.tokens.cacheRead, 100000, 'only the two trusted records contribute');
});

test('a run appearing once contributes one run, however many agents it had', () => {
  const recs = agentRecords(wfWith([
    { role: 'QA', startedAt: AFTER }, { role: 'QA', startedAt: AFTER },
  ]), 'p');
  const [row] = aggregate(recs);
  assert.equal(row.agents, 2);
  assert.equal(row.runs, 1);
});

test('findings sum only over agents that gave a verdict', () => {
  const recs = agentRecords(wfWith([
    { role: 'QA', startedAt: AFTER, feedback: '**Blocking:** 1  |  **Medium:** 2  |  **Low:** 0' },
    { role: 'QA', startedAt: AFTER, feedback: 'no verdict here' },
  ]), 'p');
  const [row] = aggregate(recs);
  assert.equal(row.verdicts, 1, 'the denominator excludes the agent that gave none');
  assert.deepEqual(row.findings, { blocking: 1, medium: 2, low: 0 });
});

test('errored agents are counted but still contribute their usage', () => {
  const recs = agentRecords(wfWith([{ role: 'QA', status: 'error', startedAt: AFTER, tokenUsage: usage() }]), 'p');
  const [row] = aggregate(recs);
  assert.equal(row.errored, 1);
  assert.equal(row.tokens.cacheRead, 50000, 'a failed agent still spent the tokens');
});

test('rows are ordered by cache reads — the term that dominates this workload', () => {
  const recs = [
    ...agentRecords(wfWith([{ role: 'Cheap', startedAt: AFTER, tokenUsage: usage({ cacheRead: 10 }) }]), 'p'),
    ...agentRecords(wfWith([{ role: 'Costly', startedAt: AFTER, tokenUsage: usage({ cacheRead: 999999 }) }]), 'p'),
  ];
  assert.equal(aggregate(recs)[0].role, 'Costly');
});

// ── the durable log ──────────────────────────────────────────────────────────

test('a run appends and reads back', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scorecard-'));
  const n = appendRun(dir, wfWith([{ role: 'QA', startedAt: AFTER, tokenUsage: usage() }]), 'p');
  assert.equal(n, 1);
  const back = readLog(dir);
  assert.equal(back.length, 1);
  assert.equal(back[0].role, 'QA');
});

test('writing a run again appends nothing it already holds', () => {
  // A run is written at owner checks and again at completion. Appending both
  // doubled every run in the file, so anything summing it directly counted each
  // run twice. Only the run's updatedAt moves between the two writes.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scorecard-'));
  const wf = wfWith([{ role: 'QA', startedAt: AFTER, tokenUsage: usage() }]);
  assert.equal(appendRun(dir, wf, 'p'), 1);
  assert.equal(appendRun(dir, { ...wf, updatedAt: '2026-09-01T11:00:00.000Z' }, 'p'), 0);
  assert.equal(readLog(dir).length, 1);
  const rows = aggregate(dedupe(readLog(dir)));
  assert.equal(rows[0].agents, 1);
  assert.equal(rows[0].tokens.cacheRead, 50000);
});

test('writing a run again appends the agents that changed or are new', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scorecard-'));
  appendRun(dir, wfWith([{ role: 'QA', window: 'qa', startedAt: AFTER, status: 'running' }]), 'p');
  const later = wfWith([
    { role: 'QA', window: 'qa', startedAt: AFTER, status: 'done', tokenUsage: usage() },
    { role: 'Knowledge Curator', window: 'learn', startedAt: AFTER, status: 'done' },
  ]);
  assert.equal(appendRun(dir, later, 'p'), 2);
  const back = dedupe(readLog(dir));
  assert.equal(back.length, 2);
  assert.equal(back.find((r) => r.role === 'QA').status, 'done', 'the newer record wins');
});

test('a record says how its agent was launched: effort, advisor and session', () => {
  const [r] = agentRecords(wfWith([{
    role: 'Fullstack Dev', startedAt: AFTER, effort: 'high', advisor: 'fable', cliSessionId: 'sid-1',
    tokenUsage: usage({ advisor: { calls: 3, model: 'claude-fable-5-2', costUSD: 4.2 } }),
  }]), 'p');
  assert.equal(r.effort, 'high');
  assert.equal(r.advisor, 'fable');
  assert.equal(r.advisorBlocked, null);
  assert.equal(r.advisorCalls, 3);
  assert.equal(r.advisorCostUSD, 4.2);
  assert.equal(r.cliSessionId, 'sid-1');
  const [blocked] = agentRecords(wfWith([{
    role: 'Fullstack Dev', startedAt: AFTER,
    advisorBlocked: { advisor: 'fable', name: 'DISABLE_TELEMETRY', source: '.claude/settings.json' },
  }]), 'p');
  assert.equal(blocked.advisor, null);
  assert.equal(blocked.advisorBlocked, 'DISABLE_TELEMETRY');
  assert.equal(blocked.advisorCalls, null, 'no usage recorded is not zero calls');
});

test('a missing or corrupt log degrades to empty, never throws', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scorecard-'));
  assert.deepEqual(readLog(dir), []);
  fs.writeFileSync(path.join(dir, 'scorecard.jsonl'), '{bad json\n{"role":"QA","wfId":"w","step":"s"}\n');
  assert.equal(readLog(dir).length, 1, 'the good line survives');
});

test('appending an empty workflow writes nothing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scorecard-'));
  assert.equal(appendRun(dir, { id: 'x', steps: {} }, 'p'), 0);
  assert.deepEqual(readLog(dir), []);
});

// ── the synthesised planner ──────────────────────────────────────────────────

test('an agent that never launched is not counted', () => {
  // Monolithic planning writes a planner record with a role, a window and
  // feedback, but no CLI, cwd or start time — it synthesises the plan instead
  // of running an agent. Counted, it shows as a permanently unmeasured row and
  // inflates the gap column with something that by design never ran.
  const wf = {
    id: 'wf-p', updatedAt: AFTER,
    steps: {
      planning: { agents: [{ role: 'Planner', window: 'planner', status: 'done', feedback: 'Planning shortcut: monolithic.' }] },
      code_review: { agents: [{ role: 'Code Reviewer', status: 'done', startedAt: AFTER }] },
    },
  }
  const roles = agentRecords(wf, 'p').map(r => r.role)
  assert.deepEqual(roles, ['Code Reviewer'], 'the synthesised planner must not appear')
})

test('a real planner agent IS counted', () => {
  // Fine-grained runs launch one. The discriminator is the start time, not the
  // role name — excluding by role would hide a genuinely expensive planner.
  const wf = { id: 'wf-p2', updatedAt: AFTER, steps: { planning: { agents: [{ role: 'Planner', window: 'planner', status: 'done', startedAt: AFTER }] } } }
  assert.deepEqual(agentRecords(wf, 'p').map(r => r.role), ['Planner'])
})

// ── which round an agent ran in ──────────────────────────────────────────────

test('the round comes from the agent, not from the run', () => {
  // A run that ended at round 4 used to stamp 4 on every agent, including
  // reviewers that ran once in round 1 — making the column wrong for almost
  // every row. The launcher suffixes the window with -r<n> after round 1.
  const wf = {
    id: 'wf-r', round: 4, updatedAt: AFTER,
    steps: {
      reviewing: { agents: [
        { role: 'Brand', window: 'brand', status: 'done', startedAt: AFTER },
        { role: 'QA', window: 'qa-r3', status: 'done', startedAt: AFTER },
      ] },
    },
  }
  const byRole = Object.fromEntries(agentRecords(wf, 'p').map(r => [r.role, r.round]))
  assert.equal(byRole.Brand, 1, 'no suffix means round 1, even in a round-4 run')
  assert.equal(byRole.QA, 3)
})

// ── rounds to converge ───────────────────────────────────────────────────────

/** One aggregate-ready record; only the fields this metric reads. */
const rec = ({ wfId, round }) => ({
  project: 'p', role: 'R', step: 's', wfId, round, status: 'done',
})

test('roundsToConverge is the mean rounds PER RUN, not a max across runs', () => {
  // The distinction the old maxRound column missed. Two runs: one settled in
  // round 1, one needed three rounds. A max across both reports 3 and says the
  // role always needs three; the mean per run reports 2, which is the truth.
  const rows = aggregate([
    rec({ wfId: 'w1', round: 1 }),
    rec({ wfId: 'w2', round: 1 }),
    rec({ wfId: 'w2', round: 3 }),
  ]);
  assert.equal(rows[0].runs, 2)
  assert.equal(rows[0].roundsToConverge, 2)
})

test('roundsToConverge is null when no round was recorded, never 0', () => {
  // "Not measured" and "converged in zero rounds" are different claims, and the
  // second cannot happen. Reporting 0 would make an unmeasured role look like
  // the best-performing one in the table.
  const rows = aggregate([rec({ wfId: 'w1', round: 0 })]);
  assert.equal(rows[0].roundsToConverge, null)
})

test('a role that ran in several rounds of ONE run counts that run once', () => {
  // A review round runs every role again, so a role appears once per round. The
  // run needed 3 rounds; it is still a single run.
  const rows = aggregate([
    rec({ wfId: 'w1', round: 1 }),
    rec({ wfId: 'w1', round: 2 }),
    rec({ wfId: 'w1', round: 3 }),
  ]);
  assert.equal(rows[0].runs, 1)
  assert.equal(rows[0].roundsToConverge, 3)
})

test('every execution row names its chain, so the lean trial can be split by arm', () => {
  const agent = { role: 'Reviewer', window: 'cr', startedAt: AFTER, completedAt: AFTER, status: 'done' };
  // No preset on an execution run means the full chain.
  assert.equal(agentRecords(wfWith([agent]), 'p')[0].preset, 'full');
  assert.equal(agentRecords(wfWith([agent], { preset: 'lean' }), 'p')[0].preset, 'lean');
  // Other run types have no chain to choose.
  assert.equal(agentRecords(wfWith([agent], { type: 'bugfix' }), 'p')[0].preset, null);
});
