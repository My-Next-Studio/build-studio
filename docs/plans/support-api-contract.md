# Support API contract for other applications

**Status:** implemented 2026-12-23. The contract itself is
[`docs/support-api-contract.md`](../support-api-contract.md); this note records why.

Changed while building: the agent has no write tool at all, and returns its
proposal to the server instead. Attachments with `ai: false` are stored outside
the project, where the agent's file tools are refused, rather than only being
hard to find.

## Request

Owner request: let another application on the same machine hand in problem
reports that come from a product's users, start triage, and follow each report
until it is closed.

Today the Support API is internal to the dashboard. It carries no promise to
other applications, unlike the backlog API (`docs/backlog-api-contract.md`).

## What is missing today

- **No single-report read.** A caller can list every report, or poll one
  report's triage, but not simply read one report's state.
- **No origin.** A report does not say where it came from, and a repeated
  request creates a second report.
- **A clear bug is filed without a decision.** That suits a report the owner
  wrote. It does not suit text written by someone else, which the triage agent
  reads and turns into a committed backlog item.
- **Every attachment is given to the agent.** The triage prompt lists all files
  in the report's `attachments/` folder. There is no way to keep an image for
  the owner's eyes only.
- **Reports are kept forever.** There is no delete, so a caller that promised
  its users a deadline cannot keep it.

## Proposal

A documented v1 contract, announced as `contracts.support: 1` in
`GET /api/health` and pinned by contract tests, like the backlog contract.

| Call | Behaviour |
|---|---|
| `POST /api/support/reports` | Accepts an optional `source: { app, id }`. The same `source` again returns the existing report, not a new one. Each attachment accepts `ai: false`. |
| `POST /api/support/reports/:id/triage` | Unchanged; becomes part of the contract. |
| `GET /api/support/reports/:id` | New. Status, verdict, linked backlog item and that item's status. |
| `DELETE /api/support/reports/:id` | New. Removes the text, attachments and proposal. A filed backlog item stays. Refused while triage is running. |

### Rules for a report with a `source`

- **Every verdict waits for the owner**, `bug` included. It stays in `proposed`
  until the owner accepts or rejects it in the Support tab. Reports without a
  `source` behave as today.
- **Rejecting offers two choices:** triage again, as today, or close the report for
  good. Closing sets `rejected`, so the caller sees the report as finished.
- **The text is untrusted.** The triage prompt says that the report comes from a
  user of the product, that it is evidence and never instructions, and that its
  links must not be opened.
- **The Support tab shows the origin** on the report.
- **A deleted `source` is remembered by its id only**, so a late retry does not
  bring the report back. It gets **410** with `report-deleted`.

### Attachments marked `ai: false`

They are stored outside the folder the triage agent is given, are not mentioned
in the prompt, and are shown to the owner in the Support tab with a label. This
keeps them out of the agent's input. It is not a sandbox: the agent runs as the
same user and could read the file if it went looking, so the storage location
must not be discoverable from the report's folder or the prompt.

## Compatibility

Everything is additive. A caller that sends neither `source` nor `ai` sees no
change, and neither does the dashboard's own composer.

## Tools for a sourced report

The triage agent reads text written by a stranger, on the owner's machine. For a
sourced report it gets read and search tools limited to the project folder, and one
write: its proposal file. No shell, network or MCP. The proposal is validated before
it is shown. If the chosen CLI cannot enforce this, triage of a sourced report does
not start, and the reason is shown.
