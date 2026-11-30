import type { ControlObject } from "../../packages/protocol/src/session-contract.ts";
import { call, message, responseParts } from "./private-provider.ts";

/** One scripted child: its role, what it is asked, and the steps it takes; the last step is its answer. */
interface Child {
  readonly roleId: string;
  readonly label: string;
  readonly task: string;
  readonly steps: readonly string[];
}

const DEFAULT_STEP_MS = 3000;
const CHILDREN: readonly Child[] = [
  {
    roleId: "scout",
    label: "Scout",
    task: "Map where the greeting is defined and used.",
    steps: [
      "Looking for the greeting in src/. ",
      "Found it exported from src/app.ts; two callers import it. ",
      "Scouting done: one definition, two callers (the banner and the footer).",
    ],
  },
  {
    roleId: "reviewer",
    label: "Reviewer",
    task: "Review the planned greeting change for risks.",
    steps: [
      "Reading the planned edit. ",
      "The new text is longer, and the banner truncates at 12 cells. ",
      "Review done: one layout risk (the banner cuts the greeting), no logic risk.",
    ],
  },
  {
    roleId: "tester",
    label: "Tester",
    task: "List the tests that cover the greeting.",
    steps: [
      "Searching the test folder. ",
      "banner.test.ts checks the exact text; footer.test.ts only that one shows. ",
      "Testing notes done: two tests cover it, none for a longer greeting.",
    ],
  },
];

const MARKER = "FIXTURE-CHILD";

/** Waits `stepMs`, or rejects as soon as the run is aborted (a stopped child). */
const pause = (stepMs: number, signal?: AbortSignal | null) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, stepMs);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason ?? new Error("aborted"));
      },
      { once: true },
    );
  });

/** The todo call a child makes alongside step `index`: it starts a list, then ticks items off. */
function progress(child: Child, index: number): ControlObject {
  const items = child.steps.slice(0, -1).map((_, i) => `${child.label} step ${i + 1}`);
  const base = { phases: null, phase: null, task: null, items: null };
  const intent = child.steps[index]?.trim() ?? null;
  return index === 0
    ? { ...base, op: "init", phases: [{ name: child.label, items }], intent }
    : { ...base, op: "done", task: items[index - 1] ?? null, intent };
}

const reply = (responseId: string, output: readonly ControlObject[]) =>
  new Response(
    responseParts(responseId, output, {
      input_tokens: 1800 + output.length * 700,
      output_tokens: 240,
      input_tokens_details: { cached_tokens: 900 },
    }).join(""),
    { headers: { "content-type": "text/event-stream; charset=utf-8" } },
  );

/** The `hostChildWork` of the demo profile: one role per scripted child, all served by this provider. */
function subagentChildWork(credentialReference: string, modelReference: string) {
  return {
    roles: CHILDREN.map((child) => ({
      origin: "local:sypi-subagents",
      packageId: "subagents",
      contributionId: "delegate-tool",
      roleId: child.roleId,
      revision: "role-1",
      label: child.label,
      credentialReference,
      modelReference,
      effort: null,
      instructions: `${MARKER} ${child.roleId}`,
      tools: [{ kind: "core", id: "todo" }],
      fileGrantIds: [],
    })),
    limits: { providerRequests: 2, active: 2, queued: 8, total: 16 },
  };
}

/** The `hostSelections.tools` entry that offers the subagents package's model tool to the parent. */
const SUBAGENT_TOOL = {
  origin: "local:sypi-subagents",
  packageId: "subagents",
  contributionId: "delegate-tool",
};

/**
 * Explicit contributor-only model fixture for the subagent demo. The parent answers any prompt by
 * calling the delegate tool once with every scripted child as a task (run in parallel), then summarises; each child streams its lines
 * slowly so the tray and the live child view have something to show. It never uses the network.
 */
export function createSubagentProviderFixture(options: { readonly stepMs?: number } = {}) {
  const stepMs = options.stepMs ?? (Number(process.env["SYPI_FIXTURE_STEP_MS"]) || DEFAULT_STEP_MS);
  const credentialReference = "private-fixture-credential";
  const modelReference = "private-fixture-model";
  const fetcher: typeof fetch = async (_input, init) => {
    if (new Headers(init?.headers).get("authorization") !== "Bearer fixture-only-key")
      throw new Error("fixture request did not use its selected credential");
    if (typeof init?.body !== "string") throw new Error("fixture request has no body");
    const text = init.body;
    const body = JSON.parse(text) as { readonly tools?: readonly ControlObject[] };
    const id = `fixture-subagents-${text.length}-${Date.now()}`;
    const role = new RegExp(`${MARKER} (\\w+)`, "u").exec(text)?.[1];
    if (role !== undefined) {
      const child = CHILDREN.find((entry) => entry.roleId === role);
      if (child === undefined) throw new Error(`unknown fixture role ${role}`);
      // Each model request is one step of the child; its tool results so far say which one this is.
      const step = text.split("function_call_output").length - 1;
      await pause(stepMs, init.signal);
      const last = step >= child.steps.length - 1;
      return reply(id, [
        message(`${id}-step`, child.steps[step] ?? ""),
        ...(last
          ? []
          : [call(`${id}-todo`, `${id}-todo-call`, "todo", JSON.stringify(progress(child, step)))]),
      ]);
    }
    if (text.includes("function_call_output"))
      return reply(id, [
        message(`${id}-done`, "All three subagents reported back; their handoffs are above."),
      ]);
    const tool = body.tools?.find((entry) =>
      JSON.stringify(entry["description"]).includes("pre-approved role child"),
    )?.["name"];
    if (typeof tool !== "string") throw new Error("the delegate tool is not offered; install it");
    return reply(id, [
      message(`${id}-plan`, "I will hand the work to three subagents, in parallel. "),
      call(
        `${id}-call`,
        `${id}-delegate`,
        tool,
        JSON.stringify({
          tasks: CHILDREN.map((child) => ({ role: child.roleId, task: child.task })),
        }),
      ),
    ]);
  };
  return {
    label: "Deterministic private fixture · no network",
    credentialReference,
    modelReference,
    selection: {
      accountId: "private-fixture-account",
      apiKey: "fixture-only-key",
      model: modelReference,
    },
    fetcher,
    requests: () => 0,
    firstResponseEnded: () => true,
    releaseFirstResponse: () => undefined,
    firstRequestStarted: Promise.resolve(),
    /** The profile the runtime creates before it starts: the model tool selected and the child roles bound. */
    profile: {
      id: "fixture-subagents",
      displayName: "Subagent demo",
      revision: "saved",
      sections: {
        authReferences: { local: { credentialReference, modelReference } },
        appearance: { local: { theme: "dark" } },
        pluginConfiguration: {
          local: {
            hostSelections: { loop: { kind: "core" }, tools: [SUBAGENT_TOOL] },
            hostChildWork: subagentChildWork(credentialReference, modelReference),
          },
        },
      },
    },
  };
}
