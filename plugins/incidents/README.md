# Incidents (optional)

`@sypi/incidents` is separately installed; core neither imports nor bundles it. It is an on-call helper for
**PagerDuty** (REST API v2): see the open incidents, open one to read its timeline and notes, see who is on call
now, and acknowledge, resolve or add a note once you approve. The panel is built for a phone-width terminal: one
button, a row of coloured tags and one line of facts per incident.

## What it adds

| Surface                    | What it does                                                                                                                                                                                                                                                      |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/incidents` (`/pd`)       | A panel with tabs **Open** (triggered and acknowledged, most urgent first), **Triggered**, **Resolved** and **On call**. Each row: `#1234 title`, tags for status, urgency and priority (red for triggered, high urgency and P1), then service, age and assignee. |
| An opened incident         | **Back**, **Open** (the incident in your browser), **Acknowledge** (while triggered), **Resolve** (until resolved), the timeline (oldest first), the newest notes, and a **Note** field.                                                                          |
| `/incidents triggered`     | Also `open`, `acknowledged`, `resolved`, `oncall`; `/incidents Q2K8F1AB3C4D5` opens an incident by id and `/incidents #1234` by the number shown in the list on screen.                                                                                           |
| `incidents_read` (model)   | Read-only. `kind: incidents` lists (optionally `status`, `limit`) or, with `id`, reads one incident with its timeline and notes; `kind: oncall` lists who is on call. Results are tables and cards, and what was read is drawn in the panel.                      |
| `incidents_update` (model) | `id` and `action`: `acknowledge`, `resolve` or `note` (with `note` text). **Asks for your consent on every call** and then waits for your Approve (see below).                                                                                                    |

## Connect it

Palette action **Connect an HTTP API** with the address `https://api.pagerduty.com` (`https://api.eu.pagerduty.com` for the EU
service region), your REST API key as the token, and the scheme **Token token=** (the button "Token sent as: …" switches it).

PagerDuty authenticates with `Authorization: Token token=<key>`; that scheme makes exactly that header (the host's `token`
scheme would send `token <key>`, and a `plain` secret cannot hold the space). SyPi keeps the
secret and the host adds it to requests to the destinations the setup creates; the package never sees it. Create the key in
PagerDuty under **Integrations → API Access Keys**: a read-only key can list and read; acknowledging, resolving and noting
need a full-access key.

The setup writes one destination per method; the package uses GET (reads), PUT (acknowledge, resolve) and POST (notes).
Every request is also put to you by the host (destination, revision and method), as for any network effect.

## Changes are approved twice

A write tool never sends on its own. It reads the incident, then **stages** the change: the panel shows
`Approve: <action>` with the incident, the request and a preview (`Status: triggered → acknowledged`, or the exact note
text), and the tool call waits for you. **Approve** sends exactly the previewed request; **Discard** (or no answer before the
call's deadline) sends nothing and tells the model so. The tool also asks the host for consent on every call. The panel's
own **Acknowledge** and **Resolve** buttons and the **Note** field stage the same card. A change PagerDuty would not apply
(acknowledging an acknowledged incident, anything on a resolved one) is refused before a card shows, and a proposal that no
PUT/POST destination covers is refused up front. A server error after Approve is reported as "Not confirmed" (a 5xx may
still have applied the change: check PagerDuty before retrying).

## Package settings

Profile editor, **Plugins**, **Review package settings**, as a JSON value for package `incidents` with origin
`local:sypi-incidents`. The guided setup writes `destinations`; the rest are optional.

| Name             | Default             | Meaning                                                                                                                           |
| ---------------- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `destinations`   | (setup)             | `[{destinationId, destinationRevision, method, url}]`                                                                             |
| `baseUrl`        | the setup's address | the REST API root (the address you typed in the setup, e.g. `https://api.eu.pagerduty.com`)                                       |
| `from`           | `""`                | email of the PagerDuty user changes are made as (the `From` header, sent with changes only); an account-level API key requires it |
| `limit`          | 10                  | rows a read tool returns when the call gives no limit, 1-25                                                                       |
| `panelRows`      | 8                   | rows the panel lists, 1-20                                                                                                        |
| `entries`        | 8                   | timeline entries an opened incident shows, 0-25                                                                                   |
| `notes`          | 5                   | notes an opened incident shows, 0-20                                                                                              |
| `textChars`      | 1000                | characters of a note the panel shows, 100-4000                                                                                    |
| `timeoutSeconds` | 30                  | seconds a request may take, 1-110                                                                                                 |

## Limits

- Fixtures in the tests and the fake server follow the shapes PagerDuty's REST reference documents; no live account
  was available when this was written, so a variation in a real answer may need a fix.
- PagerDuty only. Opsgenie is not supported (a second backend with other shapes, and it is being retired).
- The list is one page (`panelRows` or `limit` rows) with "more not shown" when PagerDuty says there are more; the
  panel does not page, filter by service or team, reassign, snooze or change urgency or priority.
- Incident objects are large; the response cap of the destination (the setup's) may cut a long list, which the panel and
  `incidents_read` say, dropping a half-read row rather than guessing.
- Ages are measured when the panel is drawn and do not tick; press **Refresh**.
