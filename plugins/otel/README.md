# OpenTelemetry export

Sends how SyPi runs as OpenTelemetry **traces and metrics** over OTLP/HTTP JSON to a collector you choose: Grafana, Honeycomb, Datadog's OTLP intake, an OpenTelemetry Collector, Jaeger. For teams that want to see model cost, speed and tool use of their agents next to everything else they run.

Nothing is sent until you connect a collector, and **no message text, tool argument, command, file path or tool output is ever exported**. The plugin only wakes when the runtime reports something, sends when a run ends, and never keeps a timer at idle.

## Install

```sh
sypi --plugin install otel
```

Or open `/plugins` in a session, choose **OpenTelemetry export**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## Connect a collector

1. Run the palette action **Connect an HTTP API** with the collector's address (`http://127.0.0.1:4318`, `https://otlp.example.com`) and, if it needs a key, the key as the token. The host stores the key in its credential store and adds it to every request itself; the plugin never sees it and it never reaches the model. Pick the scheme your backend wants with the form's "Token sent as" button: `Bearer` (Grafana Cloud, most collectors), `X-API-Key`, `token`, `Token token=`, `plain` (the key is the whole `Authorization` value) or `basic`.
2. Plain `http` is only accepted for loopback; any other collector needs `https`.
3. The host asks for consent when the plugin first sends (a network request); choose Allow for session or Always so a run end is not held waiting for an answer.
4. Run `/otel`, open the OpenTelemetry panel and press **Test connection**: one span named `sypi.connection.test` is sent and the answer is shown.

The plugin appends the traces and metrics paths (`/v1/traces`, `/v1/metrics` by default) to the first POST address connected for this package. Connect the collector's root (`https://otlp.example.com`), not a full `/v1/traces` URL, or change the paths in the settings.

## What is exported

One trace per run. The root span `sypi.run` has a child span for each of these:

| Span                                 | When                                | Attributes                                                                                                                                                                                                                                                                |
| ------------------------------------ | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sypi.model.request` (kind client)   | one per provider request            | `gen_ai.system` (API family), `gen_ai.request.model`\*, `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens`, `sypi.usage.cache_read_tokens`, `sypi.usage.cache_write_tokens`, `sypi.cost.usd`, `sypi.model.latency_ms`, `sypi.outcome`; status ERROR when it failed |
| `sypi.tool` / `sypi.tool <kind>`\*\* | one per tool call                   | `sypi.outcome` (completed, failed, denied, stopped), `sypi.tool.duration_ms`, `sypi.tool.files`, `sypi.tool.lines`, `sypi.tool.name`\*\*; status ERROR when it failed                                                                                                     |
| `sypi.approval`                      | from "waiting" to the answer        | `sypi.approval.decision` (allowed, denied), `sypi.approval.wait_ms`                                                                                                                                                                                                       |
| `sypi.compaction`                    | when a compaction waits for consent | `sypi.compaction.state`                                                                                                                                                                                                                                                   |
| `sypi.subagent`                      | when a subagent finishes or fails   | `sypi.subagent.outcome`; a span link to the subagent's own trace                                                                                                                                                                                                          |

The root also carries `sypi.session.id`, `sypi.run.outcome`, the run's request and tool counts, total tokens and cost. \*Model ids only when `includeModelNames` is on (the default). \*\*Tool kinds only when `includeToolNames` is on (off by default); they are the kind of call (`command`, `read`, `edit`, `write`, `mcp-tool`), never its arguments.

Metrics are monotonic cumulative sums since the plugin started: `sypi.tokens` (by `sypi.token.type`: input, output, cache_read, cache_write), `sypi.cost` (USD, as the provider reported), `sypi.model.requests` and `sypi.tool.calls` (by outcome), with the model or tool kind added under the same flags. Metrics count every run, whatever the trace sampling.

Every export carries the resource attributes `service.name`, `service.instance.id` (one random id per plugin start), `telemetry.sdk.name` and yours.

## When it sends

A run's spans are queued when the run settles and sent at once, together with the counters. Nothing is sent while a run is going. A request holds at most 12 KB of spans, and one run end makes at most eight requests, so a long queue drains over a few runs.

When the collector is down or refuses, the spans stay in a bounded queue (`queueSpans`, 512 by default); past it the **oldest are dropped and counted**, a warning is raised, and the panel shows the drops. After a failure the collector is left alone for 30 seconds so a run end never waits on a dead host each time; the next run end after that tries again. Metrics are totals, so nothing is lost when one export fails. The queue lives in the plugin's process: spans still queued when SyPi quits are lost.

## Panel

`/otel` opens it. Collector address and paths, the last export (time, result), spans queued, exported and dropped, failures, the sampling and privacy settings, **Test connection** and **Refresh**. The panel shows what it drew at the last press; it does not repaint while a run is going.

## Package settings

| Setting              | Meaning                                                                       | Default       |
| -------------------- | ----------------------------------------------------------------------------- | ------------- |
| `enabled`            | Pause the export without removing the collector                               | true          |
| `serviceName`        | `service.name` of every export                                                | `sypi`        |
| `resourceAttributes` | Extra resource attributes as `key=value` pairs separated by commas (up to 16) | none          |
| `tracesPath`         | Appended to the collector address for traces                                  | `/v1/traces`  |
| `metricsPath`        | Appended to the collector address for metrics                                 | `/v1/metrics` |
| `samplingPercent`    | Share of runs whose trace is exported (0-100); decided when a run starts      | 100           |
| `exportMetrics`      | Also send the counters                                                        | true          |
| `includeToolNames`   | Name the tool kind on spans and counters                                      | false         |
| `includeModelNames`  | Name the model on spans and counters                                          | true          |
| `queueSpans`         | Spans kept while the collector is down (16-4096)                              | 512           |
| `timeoutSeconds`     | Seconds a request may take (1-20)                                             | 10            |

Settings follow the profile and apply from the next event after a change.

## Limits

- The runtime does not report the time to the first token, so it is not exported; `sypi.model.latency_ms` is the time from "request sent" to the usage report. Retries inside a request are not reported.
- An approval is a span of its own: the runtime does not tie it to the tool call that asked, so a tool span has no approval wait of its own.
- A subagent has no start event, so its span has no length; its own trace (a separate run) carries the timing and the span links to it.
- A run in flight when the plugin starts (or when settings turn the export on) is exported from the moment the plugin first hears of it.
- Metric series are capped at 24 (a request is one body of at most 16 KiB); increments of further series are counted in the panel as dropped.
- A request body is limited to 16 KiB by the host: that is why batches are small.
- The cost is what the provider reported; a provider that reports none leaves `sypi.cost.usd` off the span and adds nothing to `sypi.cost` (the tokens are still counted).
- A run's export waits for the host's consent and for the collector: the runtime keeps at most 32 observer events queued for the plugin, so a collector that hangs for the full timeout can make it miss events of runs that finish meanwhile. The 30-second pause after a failure keeps that rare.
- Only OTLP/HTTP with JSON is spoken (no protobuf, no gRPC, no gzip).
