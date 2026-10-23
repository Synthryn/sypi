# Profile memory

Optional Alpha package; not a core dependency. Build core first with `npm run build`, then in `plugins/memory` run `npm install --offline --ignore-scripts --no-audit --no-fund --package-lock=false`, `npm run build`, and `npm run pack`. Install `sypi-memory-0.1.0.tgz` from the Plugins page after reviewing its digest, tools and permissions. This package requires Node 22.23.2.

Enable the package and explicitly select its tools in the profile editor. Installation alone adds no model tools. Unselected/disabled tools add no schemas, descriptions or prompts to provider requests. No embeddings, network calls, extra model requests, runtime dependencies or static instructions are added.

- `memory.write({id,text,source})`: create or replace a record. `source` is a package/model-supplied label, not trusted user provenance. The admitted run, operation, occurrence, package digest and generation are recorded separately.
- `memory.read({id})`: read one record, or null.
- `memory.search({query,limit})`: case-sensitive substring retrieval against text/source; limit 1–32. Results stop before the host's 16 KiB string or outer response-frame limit and set `value.more` when matches remain; use `memory.read` for individual omitted records. No fuzzy/vector search.
- `memory.delete({id})`: delete one record.

Tools return `{result: "<JSON>"}`. Every tool has separate host-owned consent: Deny, Allow Once, Always allow for this Workspace, or Always Allow (all workspaces). Nested managed state effects require their own permissions; tool consent does not grant state access.

`/memory-list` lists records and their provenance in a portable session panel. `/memory-delete <record-id>` deletes a record using the composer's `{ "text": "record-id" }` command arguments. User commands are not model tools.

Permissions are exactly `state.read`, `state.write`, and `presentation.publish`. All data uses host-managed private state keyed by durable profile identity, package origin/id and state namespace; no path/profile selector comes from model arguments. Code runs as a normal Node plugin, not an OS sandbox. Records are bounded by the existing codecs (128 records, 8192 UTF-8 text bytes each) and the managed state document/frame limit of 64 KiB; an oversized write is refused rather than truncated. CAS conflicts and unknown publication outcomes are surfaced, never automatically retried.

Restart and approved digest replacement retain the stable state namespace and data. Disable and **Remove (keep data)** detach discovery without deleting memories; reinstall with the same origin/id and state namespace restores them. **Remove and delete package data** requires a separate host confirmation and purges the package's managed namespaces across profiles after admitted work drains. The host reports incomplete deletion rather than claiming success when files cannot be safely attributed or removed. Individual records can also be deleted with `memory.delete`. Profile definitions and sessions are never deleted by this package.
