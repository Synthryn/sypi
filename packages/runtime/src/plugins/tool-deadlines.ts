import { PLUGIN_HOST_MAX_DEADLINE_MS } from "../../../protocol/src/plugin-host-contract.ts";

/** How long a plugin tool call may run before the host cancels it, by package and by tool. */
export interface ToolDeadlinePolicy {
  /** A tool call's budget unless a package or tool says otherwise. */
  readonly toolMs: number;
  /** The budget of a call that waits on the user (a staged write), and of the consent prompt. */
  readonly userWaitMs: number;
  /** Nothing may exceed this, whatever a package or tool asks for. */
  readonly maxMs: number;
  /** Keyed by package id. */
  readonly packages: Readonly<
    Record<
      string,
      {
        readonly toolMs?: number;
        /** Tool ids (contribution ids) whose call waits on the user. */
        readonly waitsForUser?: readonly string[];
        /** Tool id to its own budget; wins over everything but `maxMs`. */
        readonly tools?: Readonly<Record<string, number>>;
      }
    >
  >;
}

export const DEFAULT_TOOL_DEADLINES: ToolDeadlinePolicy = Object.freeze({
  toolMs: 60_000,
  userWaitMs: 600_000,
  maxMs: PLUGIN_HOST_MAX_DEADLINE_MS,
  packages: Object.freeze({
    // A staged write waits for Post or Discard; ssh.exec may run for the longest allowed command.
    forgejo: {
      waitsForUser: ["forgejo.pr.comment", "forgejo.issue.comment", "forgejo.pr.create"],
    },
    "ssh-hosts": { tools: { "ssh.exec": 630_000 } },
    // Several children work in parallel and each may run for minutes.
    subagents: { tools: { "delegate-tool": 900_000 } },
    // Image models routinely take longer than a minute; the network effect itself caps at 120 s.
    "image-gen": { tools: { "image.generate": 130_000 } },
    // A cell may run for minutes; the plugin clamps each cell to the time the host leaves it.
    "eval-kernel": { tools: { "eval.run": 330_000 } },
    // An interactive capture waits for the person to pick a region or window.
    screenshot: { waitsForUser: ["screenshot.capture"] },
    // A whole test suite may run for minutes; the plugin's own timeout (at most 900 s) ends it first.
    "test-runner": { tools: { "tests.run": 930_000 } },
    // A model download may take many minutes; the plugin's own pull limit (at most 1700 s) ends it first.
    "local-models": { tools: { "localmodels.pull": 1_000_000 } },
    // Research plans, runs rounds of parallel children and writes up; its own time budget (at most 1800 s) ends it first.
    research: { tools: { "research.report": 1_800_000 } },
  }),
});

const budget = (value: unknown): value is number =>
  typeof value === "number" &&
  Number.isSafeInteger(value) &&
  value >= 1_000 &&
  value <= PLUGIN_HOST_MAX_DEADLINE_MS;

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Checks an untrusted policy; undefined when any budget is not a whole number of ms within bounds. */
export function parseToolDeadlinePolicy(value: unknown): ToolDeadlinePolicy | undefined {
  if (!record(value) || !budget(value["toolMs"]) || !budget(value["userWaitMs"])) return undefined;
  if (!budget(value["maxMs"]) || !record(value["packages"])) return undefined;
  const packages: Record<string, ToolDeadlinePolicy["packages"][string]> = {};
  for (const [id, raw] of Object.entries(value["packages"])) {
    if (!record(raw)) return undefined;
    const tools = raw["tools"];
    const waits = raw["waitsForUser"];
    if (raw["toolMs"] !== undefined && !budget(raw["toolMs"])) return undefined;
    if (tools !== undefined && (!record(tools) || !Object.values(tools).every(budget)))
      return undefined;
    if (
      waits !== undefined &&
      (!Array.isArray(waits) || !waits.every((tool) => typeof tool === "string"))
    )
      return undefined;
    packages[id] = {
      ...(raw["toolMs"] === undefined ? {} : { toolMs: raw["toolMs"] as number }),
      ...(waits === undefined ? {} : { waitsForUser: waits as string[] }),
      ...(tools === undefined ? {} : { tools: tools as Record<string, number> }),
    };
  }
  return {
    toolMs: value["toolMs"],
    userWaitMs: value["userWaitMs"],
    maxMs: value["maxMs"],
    packages,
  };
}

/** The budget of one call, in ms. */
export function toolCallMs(policy: ToolDeadlinePolicy, packageId: string, toolId: string): number {
  const entry = Object.hasOwn(policy.packages, packageId) ? policy.packages[packageId] : undefined;
  const own = entry?.tools && Object.hasOwn(entry.tools, toolId) ? entry.tools[toolId] : undefined;
  const wanted =
    own ??
    (entry?.waitsForUser?.includes(toolId) ? policy.userWaitMs : (entry?.toolMs ?? policy.toolMs));
  return Math.min(wanted, policy.maxMs);
}

/** How long the consent prompt of a call may wait for the user, in ms. */
export function consentWaitMs(policy: ToolDeadlinePolicy): number {
  return Math.min(policy.userWaitMs, policy.maxMs);
}
