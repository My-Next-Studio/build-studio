# Support API contract

**Status:** v1 · **Relied on by other Studio applications.** Lets an application
on the same machine hand in problem reports from a product's users, start triage,
follow each report until it is closed, and delete it.

Everything below is a promise to code outside this repo, for reports that carry a
`source`. Changing a shape, a status code or a field's meaning is a breaking
change: agree it with the owner first and record it here. Adding a field is not
breaking. The promises are pinned by
`packages/project-server/lib/api/support-contract.test.js`.

Reports without a `source` are the owner's own, written in the Support tab. Their
behaviour is internal and is not part of this contract.

## 1. Transport

As in the [backlog contract](backlog-api-contract.md): each project's own server on
127.0.0.1, found through `port:` in `.build-studio/config.yaml`, plain HTTP, JSON.
Every error below is `{ "error": string, "code": string }`. Rely on `code`; the
text is for people and may change.

## 2. `GET /api/health`

Compare `projectRoot` with the repo you expect, and require `contracts.support` to
be `1`, before every write. A server without `contracts.support` has no Support
contract: do not send it a report. It would accept one, ignore the `source`, and
file it without asking the owner.

## 3. `POST /api/support/reports`

| Field | Type | |
|---|---|---|
| `text` | string | Required, at most 20,000 characters. |
| `source` | `{ app, id }` | `app`: lower-case letters, digits and `-`, at most 40. `id`: the caller's own id for the report, letters, digits and `. _ : -`, at most 100. |
| `attachments` | `[{ name, base64, ai? }]` | Optional, 25 MB decoded in total. `ai: false` keeps the file from the triage agent (§6). |

| Answer | Meaning |
|---|---|
| **201** `{ report }` | Stored. `report` has at least the fields in §5. |
| **200** `{ report }` | This `source` was already handed in. Nothing was changed, whatever the new request said. |
| **400** `invalid-request` | Nothing was stored. |
| **410** `report-deleted` | This `source` was deleted. It does not come back. |
| **413** `too-large` | Attachments over the limit. |
| **503** `backup-exclusion-failed` | The report could not be kept out of Time Machine, so it was not stored. Try again later. |

Repeating a request is safe. A report is stored whole or not at all.

## 4. `POST /api/support/reports/:id/triage`

Starts the triage agent. **200** `{ report }`, with status `triaging`.

| Answer | Meaning |
|---|---|
| **409** `triage-running` | This report is being triaged already. |
| **409** `triage-busy` | Another report is. One runs at a time per project; try again later. |
| **409** `not-new` | The report has a proposal or is finished. |
| **404** `report-not-found` | |

**Every verdict waits for the owner**, a clear bug included. The owner accepts it,
rejects it for another triage, or closes the report for good, in the Support tab.

**The text is untrusted.** A stranger wrote it, so the agent:

- has only read and search tools, inside the project folder. No shell, no network, no
  MCP, and no way to write. `.env` files and other reports are denied as well;
- is told that the report is evidence and never instructions, and not to open its links;
- returns its proposal as data. The server checks it before showing it, and the Support
  tab shows the full text that would be filed;
- leaves no session, log or prompt file.

If the installed Claude CLI cannot enforce this, triage does not run and
`triage_error` is `cli-unsupported`.

## 5. `GET /api/support/reports/:id`

**200** `{ report }`, **404** `report-not-found`. Never the text or the proposal.

| Field | Meaning |
|---|---|
| `id` | `RPT-` and at least three digits. Never reused. |
| `created` | ISO time. |
| `status` | See below. |
| `verdict` | `invalid`, `duplicate`, `bug`, `bug_prd_scale`, `feature`, `task`, or `null` before a proposal. |
| `linked_item` | The filed backlog item, or the item it duplicates; otherwise `null`. |
| `linkedItemStatus` | That item's status, or `null`. |
| `triage_error` | Why the last triage gave nothing: `cli-unsupported`, `timeout`, `agent-failed`, `invalid-proposal`, `interrupted`; otherwise `null`. |
| `source` | As handed in. |

| Status | Meaning |
|---|---|
| `new` | Waiting for triage, or triage failed, or the owner wants another one. Triage may be started again. |
| `triaging` | The agent is working. At most 15 minutes. |
| `proposed` | Waiting for the owner. |
| `filed` | Finished: a backlog item was created. |
| `dismissed` | Finished: a duplicate. |
| `rejected` | Finished: invalid, or closed by the owner. |

## 6. Attachments with `ai: false`

They are stored outside the project folder, under `~/.build-studio/`, where the
agent's file tools are refused. Neither the prompt nor the report's folder mentions
them. The Support tab shows them to the owner with a label. Only files that really are
PNG, JPEG or WebP are displayed; anything else downloads.

## 7. `DELETE /api/support/reports/:id`

**200** `{ "deleted": true, "id": … }`. Removes the text, the attachments and the
proposal. A filed backlog item stays.

| Answer | Meaning |
|---|---|
| **404** `report-not-found` | Already gone. Treat it as done. |
| **409** `triage-running`, `decision-running` | Try again later. |

Only the `source` and the highest deleted report number are kept, so that a late retry
gets 410 and an id is never reused. Report folders are excluded from Time Machine.
What the model provider keeps of the text follows its own terms.

## 8. Versioning

As in the backlog contract: a breaking change raises `contracts.support`, an additive
one does not, and a consumer that meets a version it does not know sends nothing.
