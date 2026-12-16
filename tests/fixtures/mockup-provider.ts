import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connectPrivateLocalService } from "../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../packages/client/src/remote-profile-peer.ts";
import { Redactor } from "../../packages/runtime/src/redaction/redactor.ts";
import type { ToolCard } from "../../packages/runtime/src/storage/conversation.ts";
import { buildPack } from "../../packages/runtime/src/sessions/pack.ts";
import type {
  PackedRecord,
  PackedSubmission,
} from "../../packages/runtime/src/storage/session-pack.ts";
import { message, responseParts, type PrivateProviderFixture } from "./private-provider.ts";

const MODEL = "claude-sonnet-5";

/** The scripted model for the `mockup` scenario: named as the mockup's model chip, answering one canned line. */
export function createMockupProviderFixture(): PrivateProviderFixture {
  let requestCount = 0;
  const fetcher: typeof fetch = async (_input, init) => {
    requestCount++;
    if (new Headers(init?.headers).get("authorization") !== "Bearer fixture-only-key")
      throw new Error("fixture request did not use its selected credential");
    return new Response(
      responseParts("mockup-response", [message("mockup-message", "Done.")]).join(""),
      { headers: { "content-type": "text/event-stream; charset=utf-8" } },
    );
  };
  return {
    label: "Deterministic private fixture · no network",
    credentialReference: "private-fixture-credential",
    modelReference: MODEL,
    selection: {
      accountId: "private-fixture-account",
      apiKey: "fixture-only-key",
      model: MODEL,
    },
    fetcher,
    requests: () => requestCount,
    firstResponseEnded: () => requestCount > 0,
    releaseFirstResponse: () => undefined,
    firstRequestStarted: Promise.resolve(),
  };
}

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
const cardOf = new Map<string, ToolCard>();
const tool = (card: ToolCard): PackedRecord => {
  const effectId = `effect-${++serial}`;
  cardOf.set(effectId, card);
  return {
    recordId: `t${serial}`,
    kind: "tool-result",
    effectId,
    contentJson: JSON.stringify({ content: card.content }),
    providerId: PROVIDER,
    opaqueJson: null,
  };
};
const edit = (path: string, diff: string, durationMs?: number): PackedRecord =>
  tool({
    status: "completed",
    tool: "edit",
    input: JSON.stringify({ path, diff }),
    content: diff,
    ...(durationMs === undefined ? {} : { durationMs }),
  });

const FIX_DIFF = [
  "  const exp = claims.exp * 1000",
  "-  if (exp < Date.now() / 1000) {",
  "+  if (exp <= Date.now()) {",
  '+    return deny(res, 401, "token_expired")',
  "+  }",
].join("\n");

/** The conversation behind the mockup's chat screen: its last turn is the transcript shown there. */
const refactor: readonly PackedSubmission[] = [
  {
    records: [
      user("scaffold the auth module"),
      said("Scaffolding the auth module."),
      edit("src/auth/index.ts", `+export * from "./token"`),
      said("Scaffolded."),
    ],
  },
  {
    records: [
      user("rename getToken to readToken everywhere"),
      said("Renaming it across the auth module."),
      ...[
        "src/auth/token.ts",
        "src/auth/session.ts",
        "src/auth/refresh.ts",
        "src/api/routes.ts",
        "src/api/client.ts",
      ].map((path) => edit(path, `-getToken\n+readToken`)),
      said("Renamed in five files."),
    ],
  },
  {
    records: [
      user("add retry.ts and tests for the backoff"),
      said("Adding the retry helper and its tests."),
      ...["src/net/retry.ts", "src/net/retry.test.ts", "src/net/index.ts"].map((path) =>
        edit(path, `+export * from "./retry"`),
      ),
      said("Added the helper with tests."),
    ],
  },
  {
    records: [
      user(
        "The refresh-token check in auth middleware is wrong: expired tokens still pass. Can you fix it and add a test?",
      ),
      said(
        "Reading the middleware first. The expiry comparison uses seconds on one side and milliseconds on the other.",
      ),
      tool({
        status: "completed",
        tool: "read",
        input: JSON.stringify({ path: "src/auth/middleware.ts" }),
        content: "export function guard(req, res) { /* ... */ }",
        durationMs: 2100,
      }),
      tool({
        status: "failed",
        tool: "bash",
        input: JSON.stringify({ command: "npm test -- auth" }),
        content: "2 passed, 1 failed\nrefresh rejects expired token",
        exitCode: 1,
        durationMs: 2200,
      }),
      edit("src/auth/middleware.ts", FIX_DIFF, 2300),
      said(
        "Fixed: the comparison now uses milliseconds on both sides and expired tokens return 401. Running the suite again.",
      ),
    ],
  },
];

const single = (prompt: string, answer: string): readonly PackedSubmission[] => [
  { records: [user(prompt), said(answer)] },
];

/** Oldest first, so the newest import is the one the sidebar lists first. */
export const MOCKUP_SESSIONS: readonly {
  readonly title: string;
  readonly turns: readonly PackedSubmission[];
}[] = [
  {
    title: "Plan the storage migration",
    turns: single("Plan the storage migration", "Here is a plan."),
  },
  {
    title: "Audit CI cache keys",
    turns: single("Audit CI cache keys", "The keys look stable."),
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
  },
  {
    title: "Fix flaky retry test",
    turns: single("Fix flaky retry test", "Pinned the clock."),
  },
  { title: "Refactor auth middleware", turns: refactor },
];

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** How long before `now` each session last moved, as the mockup's sidebar ages read: 2h, Yesterday, Tue, Mon, Last week. */
export function mockupAges(now: Date): Readonly<Record<string, number>> {
  const since = (weekday: number): number => ((now.getDay() - weekday + 7) % 7 || 7) * DAY;
  // Never closer than the row above it, so the ages stay in the mockup's order whatever today is.
  const tuesday = Math.max(since(2), 2 * DAY);
  return {
    "Refactor auth middleware": 0,
    "Fix flaky retry test": 2 * HOUR,
    "Draft release notes": DAY,
    "Bump tokio to 1.40": tuesday,
    "Explain build.rs": Math.max(since(1), tuesday + DAY),
    "Audit CI cache keys": 8 * DAY,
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
  sessions: ReadonlyMap<string, string>,
  workspace: string,
  now: Date,
): void {
  mkdirSync(home, { recursive: true });
  const ages = mockupAges(now);
  const book: Record<string, unknown> = {};
  for (const session of MOCKUP_SESSIONS) {
    const id = sessions.get(session.title);
    const age = ages[session.title];
    if (id === undefined || age === undefined) continue;
    book[id] = {
      workspace,
      messages: session.turns.reduce((sum, turn) => sum + turn.records.length, 0),
      at: now.getTime() - age,
      title: session.title,
    };
  }
  writeFileSync(join(home, "home-activity.json"), JSON.stringify(book));
}

/**
 * Imports the mockup's sessions into a running runtime through its session-pack import, the same
 * path a person's `unpack` takes, so the library, transcript and checkpoints draw from real state.
 * With a client `home`, its persisted state is seeded too (see `seedMockupHome`).
 */
export async function seedMockupSessions(
  runtime: {
    readonly socketPath: string;
    readonly credentialPaths: { readonly user: string };
  },
  options: { readonly home?: string; readonly workspace?: string; readonly now?: Date } = {},
): Promise<void> {
  const now = options.now ?? new Date();
  const imported = new Map<string, string>();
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
      const { bytes } = buildPack({
        sourceSessionId: `mockup-${index}`,
        title: session.title,
        profileName: "mockup",
        submissions: session.turns.map((one) => ({ ...one, cards: cardOf })),
        redactor: new Redactor(),
        workspace: directory,
        privateRoots: [],
        secretFiles: [],
        includeFiles: false,
        maxBytes: 1_000_000,
        now: new Date(now.getTime() - (ages[session.title] ?? 0)),
      });
      const path = join(directory, `${index}.pack`);
      writeFileSync(path, bytes);
      const result = await peer.unpackSession({ path, maxBytes: 1_000_000, apply: true });
      if (result.imported !== undefined) imported.set(session.title, result.imported.sessionId);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
    await connection.close();
  }
  if (options.home !== undefined)
    seedMockupHome(options.home, imported, options.workspace ?? "", now);
}
