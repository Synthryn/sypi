import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  PluginEffectLedger,
  type EffectOccurrenceInput,
} from "../../../../packages/runtime/src/plugins/effects.ts";
import {
  createSessionReadBackend,
  type SessionReadPorts,
} from "../../../../packages/runtime/src/plugins/session-reads.ts";
import {
  sessionReadPorts,
  type SessionReadDeps,
} from "../../../../packages/runtime/src/service/application/plugin-session-reads.ts";
import { sessionIdentity } from "../../../../packages/runtime/src/service/application/session-state.ts";
import type { PluginHostEffectSpec } from "../../../../packages/protocol/src/plugin-host-contract.ts";

// The ledger's deadline timer is real while its clock is fixed: fake it so a stall cannot expire.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
});

const occurrence = (profileId: string): EffectOccurrenceInput => ({
  instance: {
    runtimeId: "runtime",
    instanceId: "instance",
    profileId,
    generation: "g1",
    configRevision: "c1",
    stateNamespace: "private",
    package: {
      origin: "local",
      id: "example",
      digest: "sha256-reviewed",
      version: { major: 1, minor: 0, patch: 0 },
    },
  },
  purpose: "observation",
  admittedConfig: { revision: "c1" },
  registryLease: "lease-g1",
  operationId: null,
  runId: null,
  permissionMode: "declared",
  requestedCapabilities: ["session.read"],
  permissionCeiling: ["session.read"],
  deadline: 10000,
});

/** Turns per session: [profile, text parts]; "theirs" belongs to another profile. */
const SESSIONS: Record<
  string,
  { profile: string; title: string | null; parts: [string, string][] }
> = {
  mine1: {
    profile: "mine",
    title: "Fix build",
    parts: [
      ["user-message", "fix the build"],
      ["assistant-message", "Fixed it."],
    ],
  },
  mine2: {
    profile: "mine",
    title: null,
    parts: [
      ["user-message", "x".repeat(300)],
      ["assistant-message", "y".repeat(300)],
    ],
  },
  theirs: { profile: "other", title: "Secret", parts: [["user-message", "other profile text"]] },
};
const stateDirectory = tmpdir();

function deps(): SessionReadDeps {
  const sessionOf = (id: string) => SESSIONS[id];
  const scopeOf = (id: string) => ({
    identity: sessionIdentity(stateDirectory, id),
    clientId: "client",
    submissionId: `sub-${id}`,
  });
  return {
    stateDirectory,
    journal: {
      pageSessionCatalog: async (scope: object, query: { profileId: string | null }) => ({
        schemaVersion: 1,
        sequenceCut: "9",
        revision: "1",
        cursor: "c",
        nextCursor: null,
        truncated: false,
        sessions: Object.entries(SESSIONS)
          .filter(([, s]) => query.profileId === null || s.profile === query.profileId)
          .map(([id, s], i) => ({
            identity: { ...scope, sessionId: id },
            submissionId: `sub-${id}`,
            admissionSequence: String(10 - i),
            profileId: s.profile,
            recovery: "completed",
            metadata: { title: s.title, pinned: false, archived: false, revision: "0" },
          })),
      }),
      getSessionMetadata: async (_scope: object, identity: { sessionId: string }) => {
        const s = sessionOf(identity.sessionId);
        return s ? { title: s.title, pinned: false, archived: false, revision: "0" } : null;
      },
      discoverSubmissions: async (identity: { sessionId: string }) => ({
        truncated: false,
        submissions: sessionOf(identity.sessionId)
          ? [{ scope: scopeOf(identity.sessionId), admissionSequence: "5", recovery: "completed" }]
          : [],
      }),
      pageConversationText: async (scope: { identity: { sessionId: string } }) => {
        const s = sessionOf(scope.identity.sessionId);
        return {
          messages: (s?.parts ?? []).map(([kind, text], i) => ({
            sequence: String(i + 1),
            kind: kind as "user-message",
            offset: 0,
            text,
            final: true,
          })),
          cursor: "c",
          nextCursor: undefined,
        };
      },
    },
    views: {
      readSessionView: (identity: { sessionId: string }) =>
        ({ profileId: sessionOf(identity.sessionId)?.profile }) as never,
    },
  } as unknown as SessionReadDeps;
}

function run(
  ports: SessionReadPorts,
  profileId: string,
  spec: PluginHostEffectSpec,
  granted = true,
) {
  const ledger = new PluginEffectLedger(
    {
      current: () => ({ epoch: 0, allowed: granted }),
      prepare: (_spec, _context, epoch) => Promise.resolve({ epoch, current: () => true }),
    },
    { "session.read": createSessionReadBackend(ports) },
    () => 0,
  );
  const issued = ledger.issue(occurrence(profileId));
  return ledger.execute(
    ledger.admit({ instanceId: "instance", occurrenceId: issued, remainingMs: 1000, effect: spec }),
  );
}

it("lists only the calling profile's sessions, and refuses to read another profile's", async () => {
  const ports = sessionReadPorts(deps());
  const listed = await run(ports, "mine", { kind: "session.read" });
  expect(listed).toMatchObject({
    status: "completed",
    value: {
      sessions: [
        { id: "mine1", title: "Fix build", lastActivity: "10", turns: 1 },
        { id: "mine2", title: "", lastActivity: "9", turns: 1 },
      ],
    },
  });
  // The same call from the other profile sees only its own session.
  expect(await run(ports, "other", { kind: "session.read" })).toMatchObject({
    value: { sessions: [{ id: "theirs" }] },
  });
  expect(await run(ports, "mine", { kind: "session.read", sessionId: "mine1" })).toMatchObject({
    status: "completed",
    value: {
      sessionId: "mine1",
      title: "Fix build",
      text: "User: fix the build\n\nAssistant: Fixed it.",
      truncated: false,
    },
  });
  expect(await run(ports, "mine", { kind: "session.read", sessionId: "theirs" })).toMatchObject({
    status: "refused",
    reason: "not-authorized",
  });
  expect(await run(ports, "mine", { kind: "session.read", sessionId: "missing" })).toMatchObject({
    status: "refused",
  });
});

it("caps a transcript at maxChars and says so; a roomy cap returns it whole", async () => {
  const ports = sessionReadPorts(deps());
  const cut = await run(ports, "mine", { kind: "session.read", sessionId: "mine2", maxChars: 256 });
  expect(cut).toMatchObject({ status: "completed", value: { truncated: true } });
  expect((cut.value as { text: string }).text).toHaveLength(256);
  const whole = await run(ports, "mine", {
    kind: "session.read",
    sessionId: "mine2",
    maxChars: 2000,
  });
  expect(whole).toMatchObject({ value: { truncated: false } });
  expect((whole.value as { text: string }).text).toContain("y".repeat(300));
});

it("is refused without the granted capability and runs with it", async () => {
  const ports = sessionReadPorts(deps());
  expect(() => run(ports, "mine", { kind: "session.read" }, false)).toThrow(
    expect.objectContaining({ kind: "not-authorized" }),
  );
  expect(await run(ports, "mine", { kind: "session.read" })).toMatchObject({ status: "completed" });
});
