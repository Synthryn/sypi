import { createHash } from "node:crypto";
import { lineHash } from "../../packages/runtime/src/tools/edit-formats/hashline.ts";
import type { BatchActivity } from "../../packages/runtime/src/agent/run-tools.ts";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { setCommandEnvironmentPass } from "../../packages/runtime/src/sessions/command-policy.ts";
import { connectPrivateLocalService } from "../../packages/client/src/local-connection.ts";
import {
  createRemoteProfilePeer,
  type RemoteProfilePeer,
} from "../../packages/client/src/remote-profile-peer.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../packages/protocol/src/session-contract.ts";
import { DEFAULT_SESSION_CATALOG_QUERY } from "../../packages/protocol/src/session-catalog.ts";
import { Redactor } from "../../packages/runtime/src/redaction/redactor.ts";
import { buildPack } from "../../packages/runtime/src/sessions/pack.ts";
import type {
  PackedRecord,
  PackedSubmission,
} from "../../packages/runtime/src/storage/session-pack.ts";
import type { PrivateRuntimeProvider } from "../../packages/runtime/src/service/application/types.ts";

const MODEL = "claude-sonnet-5";
const REFACTOR = "Refactor auth middleware";

/** One scripted model answer: optional text, at most one tool call, and what the router bills for it. */
export interface Step {
  readonly text?: string;
  readonly call?: {
    /** Unique within the run; defaults to the scripted turn's position. */
    readonly id?: string;
    readonly name: string;
    readonly args: Record<string, unknown>;
  };
  readonly cost: number;
  /** Total tokens the router reports for the answer; the mockup's reply meta reads 1.5k and 1.6k. */
  readonly tokens?: number;
  /** Input tokens the router reports for the request, where the conversation sent more than the reply's share. */
  readonly prompt?: number;
  /** How long the model takes to answer: the reply meta reads its duration. */
  readonly delayMs?: number;
  /** How long the call's tool takes once the person has allowed it: the tool card reads its duration. */
  readonly toolMs?: number;
  /** Never answers: the request stays open until the person stops the turn. */
  readonly hold?: boolean;
}
const steps: Step[] = [];

/** How long a seeded turn may take to reach its scripted end before the fixture gives up with an error instead of hanging. Read off the process clock: the fixture skews Date and performance. */
const HOLD_DEADLINE_S = 30;
/** Called when a held request starts waiting. */
let onHold: (() => void) | undefined;

const sse = (data: unknown): string => `data: ${JSON.stringify(data)}\n\n`;

/** The answer in OpenRouter's chat-completions shape: the only one that carries `usage.cost`. */
export function answer(step: Step, stream: boolean): Response {
  const total = step.tokens ?? 840;
  const prompt = step.prompt ?? Math.round(total * 0.83);
  const usage = {
    prompt_tokens: prompt,
    completion_tokens: total - Math.round(total * 0.83),
    total_tokens: total,
    cost: step.cost,
    prompt_tokens_details: { cached_tokens: 0 },
    completion_tokens_details: { reasoning_tokens: 0 },
  };
  const base = {
    id: "gen-mockup",
    provider: "Anthropic",
    model: MODEL,
    created: 1_800_000_000,
  };
  const calls = step.call && [
    {
      index: 0,
      id: step.call.id ?? `call_${steps.length}`,
      type: "function",
      function: {
        name: step.call.name,
        arguments: JSON.stringify(step.call.args),
      },
    },
  ];
  const finish = calls ? "tool_calls" : "stop";
  if (!stream)
    return Response.json({
      ...base,
      object: "chat.completion",
      choices: [
        {
          index: 0,
          finish_reason: finish,
          message: {
            role: "assistant",
            content: step.text ?? null,
            tool_calls: calls,
          },
        },
      ],
      usage,
    });
  const chunk = (delta: object, reason: string | null) =>
    sse({
      ...base,
      object: "chat.completion.chunk",
      choices: [
        {
          index: 0,
          delta,
          finish_reason: reason,
          native_finish_reason: reason,
        },
      ],
    });
  const body =
    ": OPENROUTER PROCESSING\n\n" +
    chunk(
      {
        role: "assistant",
        content: "",
        ...(calls ? { tool_calls: calls } : {}),
      },
      null,
    ) +
    (step.text === undefined ? "" : chunk({ role: "assistant", content: step.text }, null)) +
    chunk({ role: "assistant", content: "" }, finish) +
    sse({ ...base, object: "chat.completion.chunk", choices: [], usage }) +
    "data: [DONE]\n\n";
  return new Response(body, {
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  });
}

/**
 * The scripted model for the `mockup` scenario: named as the mockup's model chip, billing like an
 * OpenRouter route, answering the seeded turns in order and "Done." to anything after them. Its
 * context window is sized so the finished conversation reads as the mockup's 18%.
 */
export function createMockupProviderFixture(): PrivateRuntimeProvider {
  const fetcher: typeof fetch = async (input, init) => {
    if (new Headers(init?.headers).get("authorization") !== "Bearer fixture-only-key")
      throw new Error("fixture request did not use its selected credential");
    if (!String(input instanceof Request ? input.url : input).endsWith("/chat/completions"))
      return Response.json({ data: [] });
    const body = JSON.parse(init?.body as string) as {
      stream?: boolean;
      tools?: { function: { name: string } }[];
      messages?: { role: string; content?: unknown }[];
    };
    const step = upgradeTitle(body.messages ?? []) ??
      steps.shift() ??
      upgradeStep(body.messages ?? []) ?? { text: "Done.", cost: 0 };
    if (step.hold) {
      onHold?.();
      return new Promise<never>((_, reject) =>
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("The operation was aborted", "AbortError")),
        ),
      );
    }
    if (step.delayMs) skewClock(step.delayMs);
    // Kept until that call finishes: a concurrent title request must not clear it.
    if (step.toolMs !== undefined) pendingToolMs = step.toolMs;
    return answer(step, body.stream === true);
  };
  return {
    label: "Deterministic private fixture · no network",
    credentialReference: "private-fixture-credential",
    modelReference: MODEL,
    kind: "chat-completions",
    service: "openrouter",
    openrouter: { dataCollection: "deny", allowFallbacks: false },
    selection: {
      accountId: "private-fixture-account",
      apiKey: "fixture-only-key",
      model: MODEL,
    },
    contextLimits: {
      contextWindow: CONTEXT_WINDOW,
      maxInputTokens: null,
      maxOutputTokens: null,
      source: "mockup fixture",
    },
    fetcher,
  };
}

/** Sized so the finished conversation's 9.7k reported prompt tokens are 18% of it. */
const CONTEXT_WINDOW = 54_000;

const PROVIDER = "imported";
let serial = 0;
const user = (text: string): PackedRecord => ({
  recordId: `u${++serial}`,
  kind: "user-message",
  effectId: null,
  contentJson: JSON.stringify({ text }),
  providerId: null,
  opaqueJson: null,
});
const said = (text: string): PackedRecord => ({
  recordId: `a${++serial}`,
  kind: "assistant-message",
  effectId: null,
  contentJson: JSON.stringify({ text }),
  providerId: PROVIDER,
  opaqueJson: null,
});

const single = (prompt: string, reply: string): readonly PackedSubmission[] => [
  { records: [user(prompt), said(reply)] },
];

/** Oldest first, so the newest import is the one the sidebar lists first; the refactor session is run after them. */
export const MOCKUP_SESSIONS: readonly {
  readonly title: string;
  readonly turns: readonly PackedSubmission[];
  /**
   * How the sidebar's state is reached: `answered` runs the turn through the runtime, so its model
   * request is journaled and finished (Completed); `stopped` stops it mid-answer, which leaves the
   * request's outcome unknown (Needs attention). An import has no journaled request (In progress).
   */
  readonly run?: "answered" | "stopped";
}[] = [
  {
    title: "Plan the storage migration",
    turns: single("Plan the storage migration", "Here is a plan."),
    run: "answered",
  },
  {
    title: "Audit CI cache keys",
    turns: single("Audit CI cache keys", "The keys look stable."),
    run: "stopped",
  },
  {
    title: "Explain build.rs",
    turns: single("Explain build.rs", "It compiles the protobufs."),
  },
  {
    title: "Bump tokio to 1.40",
    turns: single("Bump tokio to 1.40", "Bumped and built."),
  },
  {
    title: "Draft release notes",
    turns: single("Draft release notes", "Drafted."),
    run: "answered",
  },
  {
    title: "Fix flaky retry test",
    // The mockup's thread has a third entry (a Grep); tool records are not messages here, so a closing note stands in for the count.
    turns: [
      {
        records: [
          user("Fix flaky retry test"),
          said("Pinned the clock."),
          said("Grepped jitter in src/net/retry.rs: 3 matches."),
        ],
      },
    ],
  },
];

/** The mockup pins its release notes; every other session is listed. */
const SESSION_FLAGS: Readonly<Record<string, { pinned?: boolean; archived?: boolean }>> = {
  "Draft release notes": { pinned: true },
};

/** Every session's title, oldest first. */
export const MOCKUP_TITLES: readonly string[] = [
  ...MOCKUP_SESSIONS.map((session) => session.title),
  REFACTOR,
];

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** How long before `now` each session last moved, as the mockup's sidebar ages read: 2h, Yesterday, Tue, Mon, Last week. */
export function mockupAges(now: Date): Readonly<Record<string, number>> {
  const since = (weekday: number): number => ((now.getDay() - weekday + 7) % 7 || 7) * DAY;
  // Never closer than the row above it, so the ages stay in the mockup's order whatever today is.
  const tuesday = Math.max(since(2), 2 * DAY);
  const monday = Math.max(since(1), tuesday + DAY);
  return {
    "Refactor auth middleware": 0,
    "Fix flaky retry test": 2 * HOUR,
    "Draft release notes": DAY,
    "Bump tokio to 1.40": tuesday,
    "Explain build.rs": monday,
    "Audit CI cache keys": Math.max(8 * DAY, monday + HOUR),
    "Plan the storage migration": 9 * DAY,
  };
}

/**
 * What this client keeps in its own home, written the way the client writes it: when each session
 * last moved, which is what the dashboard's ages read. Client settings (the moved-packages offer)
 * are the launcher's: the client has read them before its runtime, and so this seed, starts.
 */
export function seedMockupHome(
  home: string,
  sessions: ReadonlyMap<string, { readonly id: string; readonly messages: number }>,
  workspace: string,
  now: Date,
): void {
  mkdirSync(home, { recursive: true });
  const ages = mockupAges(now);
  const book: Record<string, unknown> = {};
  for (const [title, session] of sessions) {
    const age = ages[title];
    if (age === undefined) continue;
    book[session.id] = {
      workspace,
      messages: session.messages,
      at: now.getTime() - age,
      title,
    };
  }
  writeFileSync(join(home, "home-activity.json"), JSON.stringify(book));
}

const COST = 0.05;
interface File {
  readonly path: string;
  readonly content: string;
}
/** The hashline payload (claude models edit in this format) that turns `before` into `after`: keep the shared first lines, replace or append the rest. */
function hashlinePayload(before: string, after: string): string {
  const old = before.split("\n").slice(0, -1);
  const next = after.split("\n").slice(0, -1);
  let keep = 0;
  while (keep < old.length && keep < next.length && old[keep] === next[keep]) keep++;
  const body = next.slice(keep).map((line) => `+${line}`);
  if (keep === old.length) return ["append", ...body].join("\n");
  const anchor = (index: number): string => `${index + 1}#${lineHash(old[index] ?? "")}`;
  return [`replace ${anchor(keep)}..${anchor(old.length - 1)}`, ...body].join("\n");
}
const edit = (
  path: string,
  before: string,
  after: string,
  text?: string,
  cost = COST,
): Step & { file: File } => ({
  ...(text === undefined ? {} : { text }),
  call: {
    name: "edit",
    args: {
      path,
      expectedRevision: `sha256:${createHash("sha256").update(before).digest("hex")}`,
      replacement: hashlinePayload(before, after),
    },
  },
  cost,
  file: { path, content: before },
});
const final = (
  text: string,
  cost = COST,
  tokens?: number,
  delayMs?: number,
  prompt?: number,
): Step => ({
  text,
  cost,
  ...(tokens === undefined ? {} : { tokens }),
  ...(prompt === undefined ? {} : { prompt }),
  ...(delayMs === undefined ? {} : { delayMs }),
});

/** The mock's snippet sits at column 0: the file is a bare excerpt, not an indented function body. */
const REFRESH_BEFORE = "const exp = claims.exp * 1000\nif (exp < Date.now() / 1000) {\n";
const REFRESH_AFTER = [
  "const exp = claims.exp * 1000",
  "if (exp <= Date.now()) {",
  '  return deny(res, 401, "token_expired")',
  "}",
  "",
].join("\n");
const PLAN = "# Plan\n- rename getToken to loadToken\n- add a retry helper\n";
/** Turn 2 renames the eight accessors, which live in five files. */
const KINDS = ["Access", "Refresh", "Session", "Csrf", "Id", "Device", "Scope", "Nonce"];
const ACCESSOR_FILES: readonly (readonly [string, readonly string[]])[] = [
  ["src/auth/access.ts", KINDS.slice(0, 2)],
  ["src/auth/session.ts", KINDS.slice(2, 4)],
  ["src/auth/device.ts", KINDS.slice(4, 6)],
  ["src/auth/scope.ts", KINDS.slice(6, 7)],
  ["src/auth/nonce.ts", KINDS.slice(7)],
];
const accessors = (verb: string, kinds: readonly string[]): string =>
  kinds.map((kind) => `export const ${verb}${kind}Token = () => 1\n`).join("");
const rename = ACCESSOR_FILES.map(([path, kinds]) =>
  edit(path, accessors("get", kinds), accessors("load", kinds), undefined, 0.03),
);
/** Turn 3: the retry helper grows from one placeholder line to 31 and is wired into two more files; turn 4 adds one more line. */
const RETRY_BEFORE = "export const retries = 1\n";
const RETRY_AFTER = `${RETRY_BEFORE}${Array.from({ length: 30 }, (_, index) => `export const backoff${index} = ${index}\n`).join("")}`;
const WIRING = [
  ["src/net/index.ts", "export {}\n", 'export {}\nexport * from "./retry"\n'],
  [
    "src/net/client.ts",
    "export const client = 1\n",
    'export const client = 1\nexport { retries } from "./retry"\n',
  ],
] as const;

/** The turn-2 steps that start the build and the watcher (they run on) and three lints (they end once the window has attached, so each is announced). */
const FINISHED_JOBS = 3;
const job = (id: string, name: string, why: string): Step => ({
  call: {
    id,
    name: "command",
    args: { executable: "npm", argv: ["run", name], cwd: ".", why, background: true, intent: null },
  },
  cost: 0,
});
const jobSteps = (): Step[] => [
  ...Array.from({ length: FINISHED_JOBS }, (_, index) => job(`call_lint_${index}`, "lint", "Lint")),
  job("call_build", "build", "Build"),
  job("call_watch", "watch", "Watch"),
];

/** The prompt the mockup's permission screen is typed with, and the model's two scripted answers to it. */
const UPGRADE = "upgrade dependencies";
const CONTEXT_NOTE = "[Context for this request, not a message from the user";
const OUTDATED_CALL = "call_outdated";
const upgrade = (id: string, argv: string[], text?: string): Step => ({
  ...(text === undefined ? {} : { text }),
  call: {
    id,
    name: "command",
    args: {
      executable: "npm",
      argv,
      cwd: ".",
      why: "Upgrade dependencies",
      background: false,
      interactive: false,
      timeoutSeconds: 30,
      nonInteractive: true,
    },
  },
  cost: COST,
  tokens: 3100,
  prompt: 9700,
  delayMs: 36_000,
});
const SAFE =
  "Safe to take now (patch/minor within the range): `zod`, `undici` 6.x, `vitest` 1.x and `@types/node` 20.x. **Do not** take `express` 5 or `undici` 7 in the same change: Express 5 changes how rejected promises in handlers are routed, which touches our error middleware.";

/** The fast-role title request for the upgrade session: the name is the prompt itself, as the mockup shows. */
function upgradeTitle(messages: readonly { role: string; content?: unknown }[]): Step | undefined {
  const text = messages.map((message) => JSON.stringify(message.content ?? "")).join("\n");
  return text.includes("Write a title of at most six words") && text.includes(`User: ${UPGRADE}`)
    ? { text: UPGRADE, cost: 0 }
    : undefined;
}

/** Answers a person's typed `upgrade dependencies`: look at what is outdated, then ask to update the safe ones. */
function upgradeStep(messages: readonly { role: string; content?: unknown }[]): Step | undefined {
  // The runtime appends its own context note as a user message after the person's prompt.
  const lastUser = messages.findLastIndex(
    (message) =>
      message.role === "user" &&
      !(typeof message.content === "string" && message.content.startsWith(CONTEXT_NOTE)),
  );
  const prompt = messages[lastUser]?.content;
  if (typeof prompt !== "string" || prompt.trim() !== UPGRADE) return undefined;
  const results = messages.slice(lastUser).filter((message) => message.role === "tool").length;
  if (results === 0) return upgrade(OUTDATED_CALL, ["outdated"]);
  if (results === 1)
    return upgrade("call_update", ["update", "zod", "undici", "vitest", "@types/node"], SAFE);
  return undefined;
}

/**
 * The person's side of the first call: `npm outdated` only reads, so it is allowed once as it asks
 * and the card the mockup shows is the update's. Left running for the life of the runtime.
 */
export async function allowOutdated(runtime: {
  readonly socketPath: string;
  readonly credentialPaths: { readonly user: string };
}): Promise<void> {
  const connection = await connectPrivateLocalService({
    socketPath: runtime.socketPath,
    credentialPath: runtime.credentialPaths.user,
  });
  const peer = createRemoteProfilePeer(connection);
  let answered = "";
  for (;;) {
    const command = (await peer.getCommandState()).pendingApproval;
    if (command && command.callId === OUTDATED_CALL && command.approvalId !== answered) {
      answered = command.approvalId;
      await answerCommand(peer, command);
    }
    await new Promise((wake) => setTimeout(wake, 50));
  }
}

/** Where the workspace's `npm` shim lives: outside the workspace, per process so parallel runs never release or replace each other's lints, put on the runtime's PATH by `installMockupShim`. */
const SHIM_DIRECTORY = join(tmpdir(), `sypi-mockup-bin-${process.pid}`);
const LINT_RELEASE = join(SHIM_DIRECTORY, "lint-release");
const NPM = `#!/bin/sh
case "$1" in
  outdated) /bin/sleep 0.6; printf 'Package        Current  Wanted  Latest\\nexpress        4.19.2   4.21.1  5.0.1\\nzod            3.22.4   3.23.8  3.23.8\\nundici         6.6.2    6.19.8  7.0.0\\nvitest         1.5.0    1.6.0   2.1.4\\n@types/node    20.11.0  20.16.0 22.7.5\\n'; exit 0 ;;
  update) /bin/sleep 6; exit 0 ;;
esac
case "$2" in
  build|watch) exec /bin/sleep 3600 ;;
  lint) while [ ! -e "${LINT_RELEASE}" ] && kill -0 $PPID 2>/dev/null; do /bin/sleep 0.2; done; exit 0 ;;
esac
printf '2 passed, 1 failed\\nrefresh rejects expired token\\n'
exit 1
`;

/** The runtime's tool activity tracker; a built runtime passes the class of its own build. */
export interface ToolActivity {
  readonly prototype: Pick<BatchActivity, "finish">;
}

/**
 * A stand-in `npm` for the mockup's cards: `npm test -- auth` fails, as the mockup's card reads, and
 * `npm run lint|build|watch` are a lint that ends when the live events land and a build and a watcher that
 * run on; the lint also ends when the runtime that started it is gone, so a killed run leaves no loop behind. Commands name it bare, so the runtime finds it on the PATH this puts first, and commands
 * inherit that PATH.
 */
export function installMockupShim(activity: ToolActivity): void {
  installSkewedClock();
  skewToolTimes(activity);
  mkdirSync(SHIM_DIRECTORY, { recursive: true });
  rmSync(LINT_RELEASE, { force: true });
  writeFileSync(join(SHIM_DIRECTORY, "npm"), NPM, { mode: 0o755 });
  process.env["PATH"] = `${SHIM_DIRECTORY}:${process.env["PATH"] ?? ""}`;
  setCommandEnvironmentPass(["PATH"]);
}

/** Deletes what `installMockupShim` wrote; a lint still waiting on it ends with its runtime. */
export function removeMockupShim(): void {
  rmSync(SHIM_DIRECTORY, { recursive: true, force: true });
}

let skew = 0;
let skewed = false;
/** While a seeded turn runs the clocks stand still, so a duration is exactly what was skewed into it. */
let frozen: { readonly date: number; readonly performance: number } | undefined;
const realNow = Date.now.bind(Date);
const realPerformanceNow = performance.now.bind(performance);

/**
 * Reads a slow model answer's duration off the clock without waiting for it: the runtime's clocks
 * run ahead by `ms` from here on, so the reply meta reads 10s and 15s and seeding stays quick.
 */
function skewClock(ms: number): void {
  skew += ms;
}

/** The tool time of the call the model just made, spent as that call finishes. */
let pendingToolMs = 0;
const timedActivities = new WeakSet<ToolActivity>();

function skewToolTimes(activity: ToolActivity): void {
  if (timedActivities.has(activity)) return;
  timedActivities.add(activity);
  const { finish } = activity.prototype;
  activity.prototype.finish = function (this: BatchActivity, callId, result) {
    skewClock(pendingToolMs);
    pendingToolMs = 0;
    finish.call(this, callId, result);
  };
}

function installSkewedClock(): void {
  if (skewed) return;
  skewed = true;
  const now = (): number => (frozen?.date ?? realNow()) + skew;
  class SkewedDate extends Date {
    constructor(...args: [] | [number | string | Date]) {
      if (args.length === 0) super(now());
      else super(...(args as [number]));
    }
    static override now(): number {
      return now();
    }
  }
  globalThis.Date = SkewedDate as DateConstructor;
  performance.now = () => (frozen?.performance ?? realPerformanceNow()) + skew;
}

interface Turn {
  readonly prompt: string;
  readonly steps: readonly (Step & { file?: File })[];
}

/**
 * The conversation behind the mockup's chat screen: four turns, the last of them the transcript shown
 * there. Turn 1 saves its plan to a file, so all four change files; turn 2 also starts the
 * background jobs, which only live once the runtime has restarted.
 */
function refactorTurns(): readonly Turn[] {
  return [
    {
      prompt: "read the auth module and propose a plan",
      steps: [
        {
          text: "Reading the auth module.",
          call: { name: "read", args: { path: "src/auth/index.ts" } },
          cost: 0.03,
          file: { path: "src/auth/index.ts", content: "// auth\n" },
        },
        edit("src/auth/PLAN.md", "# Plan\n", PLAN, undefined, 0),
        final("Plan: rename getToken to loadToken, then add a retry helper.", 0.08),
      ],
    },
    {
      prompt: "rename getToken to loadToken",
      steps: [...jobSteps(), ...rename, final("Renamed the eight accessors.", 0.07)],
    },
    {
      prompt: "add retry.ts and wire it in",
      steps: [
        edit("src/net/retry.ts", RETRY_BEFORE, RETRY_AFTER, "Adding the retry helper.", 0.09),
        ...WIRING.map(([path, before, after]) => edit(path, before, after, undefined, 0)),
        final("Added the retry helper.", 0.15),
      ],
    },
    {
      prompt: "fix the 401 retry loop in the auth middleware",
      steps: [
        edit(
          "src/net/retry.ts",
          RETRY_AFTER,
          `${RETRY_AFTER}export const backoff30 = 30\n`,
          undefined,
          0,
        ),
        {
          text: "Reading the middleware first. The expiry comparison uses seconds on one side and milliseconds on the other.",
          call: { name: "read", args: { path: "src/auth/middleware.ts" } },
          cost: COST,
          tokens: 1500,
          delayMs: 10_000,
          toolMs: 2_100,
          file: { path: "src/auth/middleware.ts", content: REFRESH_BEFORE },
        },
        {
          call: {
            name: "command",
            args: {
              executable: "npm",
              argv: ["test", "--", "auth"],
              cwd: ".",
              why: "Run the auth tests.",
              background: false,
              interactive: false,
              timeoutSeconds: 30,
              nonInteractive: true,
            },
          },
          cost: COST,
          toolMs: 2_200,
        },
        { ...edit("src/auth/middleware.ts", REFRESH_BEFORE, REFRESH_AFTER), toolMs: 2_300 },
        final(
          "Fixed: the comparison now uses milliseconds on both sides and expired tokens return 401. Running the suite again.",
          0.12,
          1600,
          15_000,
          9_720,
        ),
      ],
    },
  ];
}

type CommandApproval = NonNullable<
  Awaited<ReturnType<RemoteProfilePeer["getCommandState"]>>["pendingApproval"]
>;

/**
 * Answers a command approval. `standing` names the scope of a standing grant, as the dialog's
 * "always" choice gives; without it the command is allowed once. A standing grant moves the
 * authority epoch, which retires the one-off claims that were taken before it: grant first, then run.
 */
async function answerCommand(
  peer: RemoteProfilePeer,
  command: CommandApproval,
  standing?: "workspace" | "all-workspaces",
): Promise<void> {
  const target = {
    approvalId: command.approvalId,
    callId: command.callId,
    execution: command.execution,
    binding: command.bindings.decision,
  };
  if (standing === undefined) return peer.decideCommandApproval(target, "allow-once");
  const displayed = await peer.getCommandApprovalOffers(target);
  // A command with redacted or truncated arguments cannot be granted for good.
  if (displayed.persistentUnavailableReason !== null)
    return peer.decideCommandApproval(target, "allow-once");
  const offer = displayed.offers.find(
    (item) =>
      item.scope.kind === standing &&
      item.selector.family === "command" &&
      item.selector.mode === "exact",
  );
  if (!offer) throw new Error(`the command offered no ${standing} standing grant`);
  await peer.decideCommandApproval(
    target,
    standing === "workspace" ? "always-workspace" : "always-all",
    { displayed, offerId: offer.id, highRiskConfirmed: offer.highRisk },
  );
}

/** Resolves when the runtime reports the submission's turn finished. */
function terminal(connection: {
  onFrame(listener: (frame: Uint8Array) => void): () => void;
}): Promise<unknown> {
  return new Promise((resolve) => {
    const off = connection.onFrame((frame) => {
      const envelope = parseRpcEnvelope(frame);
      if (envelope.kind !== "notification" || envelope.method !== "runtime.session.terminal")
        return;
      off();
      resolve(envelope.params);
    });
  });
}

/**
 * Runs the mockup's refactor conversation as a person would: each prompt is submitted to the
 * runtime, the model's scripted answers drive real tool calls, and every file or command approval is
 * answered through the approval API, so receipts, usage, checkpoints and cost are the runtime's own.
 */
async function runRefactor(
  runtime: {
    readonly socketPath: string;
    readonly credentialPaths: { readonly user: string };
  },
  peer: RemoteProfilePeer,
  workspace: string,
  turns: readonly Turn[],
  first: number,
  sessionId?: string,
  title = REFACTOR,
): Promise<{ readonly id: string; readonly messages: number }> {
  // The turns edit real files; the workspace is put back as it was once they have run.
  const before = new Map<string, string | null>();
  for (const file of turns.flatMap((turn) => turn.steps.flatMap((step) => step.file ?? []))) {
    const path = join(workspace, file.path);
    // The first content a file is given is the one it starts with; later edits build on the earlier ones.
    if (before.has(path)) continue;
    before.set(path, existsSync(path) ? readFileSync(path, "utf8") : null);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, file.content);
  }
  const opened = await peer.openWorkspace();
  const identity = (
    sessionId === undefined
      ? await peer.createSession(opened.runtime.profile.id)
      : await peer.openSession(sessionId)
  ).runtime.projection.identity;
  // Submit holds its connection until the turn settles; approvals are answered on another.
  const submitter = await connectPrivateLocalService({
    socketPath: runtime.socketPath,
    credentialPath: runtime.credentialPaths.user,
  });
  try {
    frozen = { date: realNow(), performance: realPerformanceNow() };
    const submitPeer = createRemoteProfilePeer(submitter);
    for (const [offset, turn] of turns.entries()) {
      const index = first + offset;
      steps.push(...turn.steps);
      const snapshot = await submitPeer.openWorkspace();
      const done = terminal(submitter);
      const sent = submitter.sendFrame(
        encodeRpcRequest("client.session.submit", `mockup-submit-${index}`, {
          sequenceId: `mockup-turn-${index}`,
          payload: { text: turn.prompt },
          selectionRevision: snapshot.runtime.selectionRevision,
        }),
      );
      let answered = "";
      const run = { settled: false };
      void done.then(() => (run.settled = true));
      const deadline = process.uptime() + HOLD_DEADLINE_S;
      while (!run.settled) {
        if (process.uptime() > deadline)
          throw new Error(`mockup fixture: turn ${index} did not settle`);
        const file = (await peer.openWorkspace()).pendingApproval;
        if (file) await peer.decideApproval(file, "allow-once");
        const command = (await peer.getCommandState()).pendingApproval;
        if (command && command.approvalId !== answered) {
          answered = command.approvalId;
          await answerCommand(peer, command);
        }
        if (!file) await new Promise((wake) => setTimeout(wake, 5));
      }
      await sent;
    }
  } finally {
    frozen = undefined;
    await submitter.close();
    for (const [path, content] of before)
      if (content === null) rmSync(path, { force: true });
      else writeFileSync(path, content);
  }
  const metadata = await peer.getSessionMetadata?.(identity.sessionId);
  if (metadata && metadata.title !== title)
    await peer.updateSessionMetadata?.(identity.sessionId, metadata.revision, {
      title,
      pinned: metadata.pinned,
      archived: metadata.archived,
    });
  const after = await peer.openWorkspace();
  return { id: identity.sessionId, messages: after.runtime.transcript.length };
}

/**
 * Runs a turn whose first answer reads a file and says `reply`, then holds the next request and
 * stops the turn as a person's Esc does: the messages so far are kept, and the held model request's
 * outcome stays unknown.
 */
async function runStopped(
  runtime: {
    readonly socketPath: string;
    readonly credentialPaths: { readonly user: string };
  },
  peer: RemoteProfilePeer,
  workspace: string,
  title: string,
  prompt: string,
  reply: string,
  existing?: string,
): Promise<string> {
  const file = join(workspace, "ci.yml");
  const existed = existsSync(file);
  if (!existed) writeFileSync(file, "cache: key\n");
  const opened = await peer.openWorkspace();
  const connection = await connectPrivateLocalService({
    socketPath: runtime.socketPath,
    credentialPath: runtime.credentialPaths.user,
  });
  let sessionId: string;
  try {
    // The stop is of this connection's open session.
    const own = createRemoteProfilePeer(connection);
    await own.openWorkspace();
    sessionId = (
      existing === undefined
        ? await own.createSession(opened.runtime.profile.id)
        : await own.openSession(existing)
    ).runtime.projection.identity.sessionId;
    let rpcSerial = 0;
    const rpc = async (method: string, params: ControlObject = {}) => {
      const response = parseRpcEnvelope(
        await connection.sendFrame(encodeRpcRequest(method, `mockup-stop-${++rpcSerial}`, params)),
      );
      if (response.kind !== "response" || "error" in response)
        throw new Error(JSON.stringify(response));
      return response.result as Record<string, unknown>;
    };
    const held = new Promise<void>((resolve) => (onHold = resolve));
    steps.push(
      { text: reply, call: { name: "read", args: { path: "ci.yml" } }, cost: 0.01 },
      { cost: 0, hold: true },
    );
    const selected = await rpc("client.runtime.open");
    const result = await rpc("client.session.submit", {
      sequenceId: `mockup-stop-${title}`,
      payload: { text: prompt },
      selectionRevision: selected["selectionRevision"] as number,
    });
    if (result["status"] !== "admitted") throw new Error(JSON.stringify(result));
    const waiting = { held: false };
    void held.then(() => (waiting.held = true));
    const deadline = process.uptime() + HOLD_DEADLINE_S;
    while (!waiting.held) {
      if (process.uptime() > deadline)
        throw new Error(`mockup fixture: the model request for "${title}" was never held`);
      const approval = (await own.openWorkspace()).pendingApproval;
      if (approval) await own.decideApproval(approval, "allow-once");
      else await new Promise((wake) => setTimeout(wake, 5));
    }
    onHold = undefined;
    const { status: _status, ...target } = (await rpc("client.runtime.open"))[
      "activeStop"
    ] as Record<string, unknown>;
    await rpc("client.session.stop", target as ControlObject);
    while ((await rpc("client.runtime.open"))["activeStop"] !== undefined)
      await new Promise((wake) => setTimeout(wake, 20));
  } finally {
    await connection.close();
    if (!existed) rmSync(file, { force: true });
  }
  const metadata = await peer.getSessionMetadata?.(sessionId);
  if (metadata)
    await peer.updateSessionMetadata?.(sessionId, metadata.revision, {
      title,
      pinned: metadata.pinned,
      archived: metadata.archived,
    });
  return sessionId;
}

/**
 * Brings the mockup's sessions into a running runtime: the five short ones through its
 * session-pack import (the path a person's `unpack` takes), the refactor conversation by actually
 * running its turns (see `runRefactor`). With a client `home`, its persisted state is seeded too
 * (see `seedMockupHome`).
 */
export async function seedMockupSessions(
  runtime: {
    readonly socketPath: string;
    readonly credentialPaths: { readonly user: string };
  },
  options: {
    readonly home?: string;
    readonly workspace?: string;
    readonly now?: Date;
  } = {},
): Promise<void> {
  const now = options.now ?? new Date();
  const seeded = new Map<string, { readonly id: string; readonly messages: number }>();
  const connection = await connectPrivateLocalService({
    socketPath: runtime.socketPath,
    credentialPath: runtime.credentialPaths.user,
  });
  const directory = mkdtempSync(join(tmpdir(), "sypi-mockup-"));
  const ages = mockupAges(now);
  try {
    const peer = createRemoteProfilePeer(connection);
    await peer.openWorkspace();
    for (const [index, session] of MOCKUP_SESSIONS.entries()) {
      const messages = session.turns.reduce((sum, turn) => sum + turn.records.length, 0);
      const [prompt, reply] = (session.turns[0]?.records ?? []).map(
        (record) => (JSON.parse(record.contentJson) as { text: string }).text,
      );
      let id: string | undefined;
      const age = ages[session.title] ?? 0;
      const workspace = options.workspace ?? directory;
      // The journal's worker stamps a session's home with its own clock, which `skewClock` cannot
      // reach: a run starts in a session imported (empty) at its age, whose stamp then stays.
      const importPack = async (
        submissions: readonly PackedSubmission[],
      ): Promise<string | undefined> => {
        const { bytes } = buildPack({
          sourceSessionId: `mockup-${index}`,
          title: session.title,
          profileName: "mockup",
          submissions: submissions.map((one) => ({ ...one, cards: new Map() })),
          redactor: new Redactor(),
          workspace: directory,
          privateRoots: [],
          secretFiles: [],
          includeFiles: false,
          maxBytes: 1_000_000,
          now: new Date(now.getTime() - age),
        });
        const path = join(directory, `${index}.pack`);
        writeFileSync(path, bytes);
        return (await peer.unpackSession({ path, maxBytes: 1_000_000, apply: true })).imported
          ?.sessionId;
      };
      if (session.run === "answered")
        id = (
          await runRefactor(
            runtime,
            peer,
            workspace,
            [{ prompt: prompt ?? "", steps: [final(reply ?? "", 0.01)] }],
            100 + index,
            await importPack([]),
            session.title,
          )
        ).id;
      else if (session.run === "stopped")
        id = await runStopped(
          runtime,
          peer,
          workspace,
          session.title,
          prompt ?? "",
          reply ?? "",
          await importPack([]),
        );
      else id = await importPack(session.turns);
      if (id === undefined) continue;
      const flags = SESSION_FLAGS[session.title];
      const metadata = flags && (await peer.getSessionMetadata?.(id));
      if (metadata)
        await peer.updateSessionMetadata?.(id, metadata.revision, {
          title: metadata.title,
          pinned: flags.pinned ?? metadata.pinned,
          archived: flags.archived ?? metadata.archived,
        });
      seeded.set(session.title, { id, messages });
    }
    const turns = refactorTurns().slice(0, 1);
    seeded.set(
      REFACTOR,
      await runRefactor(runtime, peer, options.workspace ?? directory, turns, 0),
    );
  } finally {
    await connection.close();
    rmSync(directory, { recursive: true, force: true });
  }
  if (options.home !== undefined)
    seedMockupHome(options.home, seeded, options.workspace ?? "", now);
}

/**
 * Runs the refactor conversation's remaining turns in its seeded session, after the runtime restarts
 * (background jobs only live in a running runtime), so the conversation ends where the mockup's does.
 */
export async function finishMockupRefactor(
  runtime: {
    readonly socketPath: string;
    readonly credentialPaths: { readonly user: string };
  },
  workspace: string,
): Promise<void> {
  const connection = await connectPrivateLocalService({
    socketPath: runtime.socketPath,
    credentialPath: runtime.credentialPaths.user,
  });
  try {
    const peer = createRemoteProfilePeer(connection);
    await peer.openWorkspace();
    const page = await peer.pageSessionCatalog?.(
      { ...DEFAULT_SESSION_CATALOG_QUERY, view: "all" },
      undefined,
    );
    const row = page?.sessions.find((session) => session.metadata.title === REFACTOR);
    if (!row) throw new Error(`mockup fixture: the ${REFACTOR} session is not seeded`);
    // Its standing grant moves the authority epoch, which would retire the claims of the turns run
    // after it: connect first, so the refactor's cards keep their saved output.
    await connectMockupMcp(peer);
    await runRefactor(
      runtime,
      peer,
      workspace,
      refactorTurns().slice(1),
      1,
      row.identity.sessionId,
    );
    // The app opens on a fresh session, as a person's does: it lists first, and the refactor is one pick away.
    await peer.createSession((await peer.openWorkspace()).runtime.profile.id);
    void allowOutdated(runtime).catch((error: unknown) =>
      process.stderr.write(`mockup upgrade turn failed: ${String(error)}\n`),
    );
  } finally {
    await connection.close();
  }
}

/** The mockup's one MCP server, configured as a person would and connected, so the app announces it. */
async function connectMockupMcp(peer: RemoteProfilePeer): Promise<void> {
  const profileId = (await peer.openWorkspace()).runtime.profile.id;
  const current = await peer.getMcpSettings(profileId);
  await peer.setMcpSettings(profileId, "profile", current.revision, {
    id: "forgejo",
    name: "forgejo",
    enabled: true,
    transport: {
      kind: "stdio",
      command: process.execPath,
      argv: [fileURLToPath(new URL("./mcp-revisions.mjs", import.meta.url)), "2025-11-25"],
    },
  });
  // Its launch asks once, and the answer is a standing grant, so the next launch connects unasked.
  const connecting = peer.connectMcpServer(profileId, "forgejo");
  const launch = { settled: false };
  void connecting.finally(() => (launch.settled = true)).catch(() => undefined);
  while (!launch.settled) {
    const command = (await peer.getCommandState()).pendingApproval;
    if (command) {
      await answerCommand(peer, command, "all-workspaces");
      break;
    }
    await new Promise((wake) => setTimeout(wake, 20));
  }
  await connecting;
}

/** How long after the runtime reopens the live events land: the window has attached by then. */
export const LIVE_AFTER_MS = 10_000;

/** What happens while the window is attached: the three lints end now, so each is announced. */
export async function scheduleMockupLive(delayMs = LIVE_AFTER_MS): Promise<void> {
  await new Promise((wake) => setTimeout(wake, delayMs));
  writeFileSync(LINT_RELEASE, "");
}
