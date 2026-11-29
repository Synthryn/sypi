import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { isPublicClientNode } from "sypi/sdk/protocol";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginHostInstance, PluginHostScope } from "sypi/sdk/host";
import { SEGMENTS, DEFAULTS, type Configuration, type SegmentId } from "../src/config.ts";
import { Focus } from "../src/focus.ts";
import { Host, type Request } from "../src/host.ts";
import type { Probes } from "../src/probes.ts";
import { Publisher } from "../src/publish.ts";
import { Enabled } from "../src/state.ts";
import { Styles } from "../src/styles.ts";

export const scopeOf = (sessionId = "session-1"): PluginHostScope =>
  ({
    runtimeId: "runtime",
    historyId: "history",
    sessionId,
    profileId: "profile",
    runId: "run",
    operationId: "operation",
    generation: "generation",
    configRevision: "config",
  }) as PluginHostScope;

const reg = (name: string) => ({ registrationId: name, revision: "rev-0" });

export const NOON = new Date(2026, 10, 28, 14, 5, 0).getTime();

/** Styles over the real publisher and host code with the host's end faked; probes are counted. */
export function rig(over: Partial<Configuration> = {}, { approve = true } = {}) {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-status-styles-")));
  mkdirSync(join(root, "data"));
  const config: Configuration = { ...DEFAULTS, ...over };
  let clock = NOON;
  const reads = { git: 0, battery: 0, versions: 0, load: 0 };
  const probes: Probes = {
    git: async () => (reads.git++, { branch: "main", dirty: 3 }),
    battery: async () => (reads.battery++, { percent: 15, charging: false }),
    versions: async () => (reads.versions++, { node: "22.1.0", python: "3.12.2" }),
    load: () => (reads.load++, { load1: 1.5, cpus: 8 }),
  };
  const published: {
    registrationId: string;
    delivery: Record<string, unknown>;
  }[] = [];
  const writes: Record<string, unknown>[] = [];
  let revisions = 0;
  let last: Record<string, unknown> = {};
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return { configRevision: "config", configuration: config };
    if (method === "host.effect.admit") {
      last = params["effect"] as Record<string, unknown>;
      const shown = (last["delivery"] as { view?: { root: unknown } } | undefined)?.view;
      if (shown && !isPublicClientNode(shown.root))
        throw new Error(`The host would refuse this tree: ${JSON.stringify(shown.root)}`);
      return { actionId: "a", actionRevision: "r", remainingMs: 5000 };
    }
    if (last["kind"] === "workspace.write") {
      writes.push(last);
      if (!approve) return { status: "refused", effects: "none", reason: "declined" };
      mkdirSync(join(root, ".sypi"), { recursive: true });
      writeFileSync(last["path"] as string, last["newText"] as string);
      return { status: "completed", value: { status: "written" } };
    }
    published.push(last as never);
    return { status: "completed", value: { revision: `rev-${++revisions}` } };
  }) as unknown as Request;
  const instance = {
    instanceId: "instance",
    generation: "generation",
    package: { id: "status-styles" },
  } as unknown as PluginHostInstance;
  const host = new Host(instance, request);
  const publisher = new Publisher(host, {
    panel: reg("panel"),
    segments: Object.fromEntries(SEGMENTS.map((id) => [id, reg(id)])) as never,
  });
  const focus = new Focus();
  const enabled = new Enabled(join(root, "data"));
  const styles = new Styles(host, publisher, probes, focus, enabled, root, () => clock);
  return {
    root,
    styles,
    focus,
    reads,
    published,
    /** The kind of root the newest publication of a segment drew. */
    rootKind: (id: SegmentId) =>
      (
        published.filter((item) => item.registrationId === id).at(-1)?.delivery as {
          view: { root: { kind: string } };
        }
      )?.view.root.kind,
    writes,
    advance: (ms: number) => {
      clock += ms;
    },
    remove: () => rmSync(root, { recursive: true, force: true }),
    settings: () => readFileSync(join(root, ".sypi", "settings.toml"), "utf8"),
    hook: (session = "session-1") =>
      styles.hook("occ", {
        phase: "model.before_request",
        scope: scopeOf(session),
        run: { kind: "root" },
        requestId: "r",
        instructions: [],
      } as never),
    usage: (call: {
      input?: number;
      output?: number;
      costUsd?: number | null;
      model?: string;
      id: string;
    }) =>
      styles.observe({
        occurrenceId: "occ",
        event: {
          phase: "model.usage",
          context: { kind: "operation", scope: scopeOf() },
          eventId: call.id,
          relatedId: call.id,
          usage: {
            modelId: call.model ?? "anthropic/claude-sonnet-5-5-20261101",
            inputTokens: call.input ?? 0,
            outputTokens: call.output ?? 0,
            cachedInputTokens: null,
            costUsd: call.costUsd === undefined ? null : call.costUsd,
          },
        },
      } as never),
    press: (nodeId: string) =>
      styles.action({
        occurrenceId: "occ",
        scope: scopeOf(),
        nodeId,
        value: { kind: "press" },
      } as never),
    /** The newest text published for a segment ("" when hidden or never published). */
    text: (id: SegmentId) => {
      const newest = published.filter((item) => item.registrationId === id).at(-1);
      const shape = (
        newest?.delivery as {
          view: { root: { text?: string; items?: { label: string }[] } };
        }
      )?.view.root;
      return shape?.text ?? shape?.items?.[0]?.label ?? "";
    },
    panel: () =>
      JSON.stringify(
        (
          published.filter((item) => item.registrationId === "panel").at(-1)?.delivery as {
            view: { root: unknown };
          }
        )?.view.root,
      ),
    count: (id: string) => published.filter((item) => item.registrationId === id).length,
  };
}
