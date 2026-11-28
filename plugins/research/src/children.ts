import type {
  ChildRoleBinding,
  ChildWorkLimits,
  ChildWorkSnapshot,
  PluginHostEffectSpec,
} from "sypi/sdk/host";
import type { Configuration } from "./config.ts";
import type { ChildResult, Children, Role } from "./engine.ts";

export type Effect = (spec: PluginHostEffectSpec) => Promise<unknown>;
interface Offered {
  contextRevision: string;
  roles: ChildRoleBinding[];
  effectiveLimits: ChildWorkLimits;
}
/** One `child.await` is capped by the host, so a long child is awaited again this many times. */
const AWAITS = 20;

export const SETUP =
  "Research needs child roles. Enable the research package in a profile (its default roles researcher and planner are then bound to the profile's model), or bind them under Plugins > Child work with the research.report contribution.";
const ESCAPE =
  "Set requireWebTools to false in the package settings if the role gets its tools another way.";

/**
 * Why the researcher role cannot read the web, from what is installed in the profile (the host lists
 * tool names, not which of them a role has): the search or fetch tool is missing, or the role is bound
 * to fewer extension tools than it needs. An MCP tool on the role is taken as its search tool.
 */
export function webToolProblem(
  role: ChildRoleBinding,
  installed: readonly string[],
  config: Configuration,
): string | undefined {
  if (role.tools.some((tool) => tool.kind === "mcp")) return undefined;
  const needed = [config.searchTool, config.fetchTool];
  const missing = needed.filter((name) => !installed.includes(name));
  if (missing.length > 0)
    return `The researcher role "${role.roleId}" cannot read the web: ${missing.join(" and ")} ${missing.length === 1 ? "is" : "are"} not installed in this profile. Install and enable the Web search and fetch package (search-fetch), then add ${needed.join(" and ")} to the role under Plugins > Child work (or bind an MCP search tool to it). ${ESCAPE}`;
  const bound = role.tools.filter((tool) => tool.kind === "extension").length;
  if (bound < needed.length)
    return `${needed.join(" and ")} are installed, but the researcher role "${role.roleId}" has ${bound} extension tool${bound === 1 ? "" : "s"} bound and needs both. Add them to the role under Plugins > Child work. ${ESCAPE}`;
  return undefined;
}

export type Offer =
  | { readonly problem: string }
  | { readonly children: Children; readonly planner: string; readonly researcher: string };

/** The roles this call may use, or why it cannot research. */
export async function offer(
  effect: Effect,
  parentRunId: string,
  invocationId: string,
  config: Configuration,
  /** Tool names installed in the profile; `undefined` when not checking (or the host does not say). */
  installed: readonly string[] | undefined,
): Promise<Offer> {
  const offered = (await effect({ kind: "child.roles", parentRunId })) as unknown as Offered;
  if (offered.roles.length === 0) return { problem: SETUP };
  const researcher = offered.roles.find((role) => role.roleId === config.researcherRole);
  if (!researcher)
    return {
      problem: `The researcher role "${config.researcherRole}" is not offered. Offered roles: ${offered.roles.map((role) => role.roleId).join(", ")}. Set researcherRole in the package settings.`,
    };
  const lacking = installed && webToolProblem(researcher, installed, config);
  if (lacking) return { problem: lacking };
  const planner = offered.roles.find((role) => role.roleId === config.plannerRole) ?? researcher;
  const roles: Record<Role, ChildRoleBinding> = { planner, researcher };
  let serial = 0;
  const children: Children = {
    active: Math.max(1, offered.effectiveLimits.active),
    total: offered.effectiveLimits.total,
    run: (role, task, signal) => {
      const key = `${invocationId}:${serial++}`;
      return runChild(effect, parentRunId, offered.contextRevision, roles[role], key, task, signal);
    },
  };
  return { children, planner: planner.roleId, researcher: researcher.roleId };
}

/** Waits for a child through the host's capped waits. */
async function settle(effect: Effect, parentRunId: string, childRunId: string) {
  let failure: unknown;
  for (let attempt = 0; attempt < AWAITS; attempt++) {
    try {
      return (await effect({ kind: "child.await", parentRunId, childRunId })) as ChildWorkSnapshot;
    } catch (error) {
      failure = error;
      const status = (await effect({ kind: "child.status", parentRunId, childRunId }).catch(
        () => undefined,
      )) as ChildWorkSnapshot | undefined;
      if (!status) throw error;
      if (status.lifecycle === "terminal") return status;
    }
  }
  throw failure;
}

async function runChild(
  effect: Effect,
  parentRunId: string,
  contextRevision: string,
  role: ChildRoleBinding,
  key: string,
  task: string,
  signal: AbortSignal,
): Promise<ChildResult> {
  if (signal.aborted) throw new Error("stopped");
  const started = (await effect({
    kind: "child.start",
    parentRunId,
    expectedContextRevision: contextRevision,
    delegationKey: key,
    roleId: role.roleId,
    expectedRoleBindingRevision: role.revision,
    task,
    context: [],
  })) as unknown as ChildWorkSnapshot;
  const childRunId = started.child.execution.runId;
  // Stop (or the time budget) reaches a running child: cancel it, best effort.
  const cancel = () =>
    void effect({ kind: "child.status", parentRunId, childRunId })
      .then((status) =>
        effect({
          kind: "child.cancel",
          parentRunId,
          childRunId,
          expectedVersion: (status as ChildWorkSnapshot).version,
        }),
      )
      .catch(() => undefined);
  signal.addEventListener("abort", cancel, { once: true });
  if (signal.aborted) cancel();
  try {
    const child = await settle(effect, parentRunId, childRunId);
    if (signal.aborted) throw new Error("stopped");
    const ok = child.outcome === "completed";
    const why = `the child ${child.outcome ?? child.lifecycle}`;
    return { ok, text: child.result?.text ?? (ok ? "" : why) };
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}
