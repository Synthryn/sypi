import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  realpathSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import type { ProfileEntry } from "../../../../packages/runtime/src/profiles/resolve.ts";
import {
  createClientSubmitHandler,
  issueClientSelectionToken,
} from "../../../../packages/runtime/src/sessions/client-submit.ts";
import { startAdmitted } from "../../../helpers/service-provider-rpc.ts";
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";
import {
  openJournal,
  type JournalScope,
} from "../../../../packages/runtime/src/storage/journal.ts";

async function within<T>(promise: Promise<T>, milliseconds: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error("effect fixture deadline exceeded")),
          milliseconds,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function verifyRecoveredSubmission(withEffects: boolean) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-effect-recovery-"));
  const workspace = join(root, "workspace");
  const allowed = join(workspace, "allowed");
  const markerPath = join(allowed, "effects.txt");
  const readMarker = () => {
    const exists = existsSync(markerPath);
    return { exists, text: exists ? readFileSync(markerPath, "utf8") : null };
  };
  const expectedMarker = withEffects
    ? { exists: true, text: "a\nb\n" }
    : { exists: false, text: null };
  const controlPath = withEffects ? markerPath : join(allowed, "control.txt");
  const controlText = withEffects ? "a\nb\n" : "independent control\n";
  const expectedSequence = withEffects ? "4" : "1";
  const databasePath = join(root, "journal.sqlite");
  const childPath = join(root, "interrupted-sibling.mjs");
  const scope: JournalScope = {
    identity: { runtimeId: "runtime-1", historyId: "history-1", sessionId: "session-1" },
    clientId: "client-a",
    submissionId: "sequence-original",
  };
  const execution = {
    profileId: "profile-a",
    runId: "run-a",
    generation: "generation-a",
    configRevision: "revision-a",
  };
  const message = { text: "Write two sibling markers" };
  const profiles = new ProfileDraftCatalog({
    profiles: new Map<string, ProfileEntry>([
      [
        "profile-a",
        {
          status: "available",
          definition: {
            id: "profile-a",
            displayName: "Profile A",
            revision: "saved:1",
            sections: { appearance: { local: { theme: "day" } } },
          },
        },
      ],
    ]),
    schemas: {
      authReferences: { kind: "object", fields: {} },
      appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
      permissionRequests: { kind: "object", fields: {} },
      pluginConfiguration: { kind: "namespaces" },
    },
    builtin: {
      revision: "builtin:1",
      sections: {
        authReferences: {},
        appearance: { theme: "default" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    },
    bindings: { credential: new Set(), model: new Set() },
  });
  let journalOpenAttempted = false;
  let journal: Awaited<ReturnType<typeof openJournal>> | undefined;
  let child: ReturnType<typeof spawn> | undefined;
  let closed: Promise<unknown> | undefined;
  let childClosed = false;
  try {
    mkdirSync(allowed, { recursive: true });
    if (!withEffects) writeFileSync(controlPath, controlText);
    const moduleUrl = new URL(
      "../../../../packages/runtime/src/storage/journal.ts",
      import.meta.url,
    ).href;
    const childSource = `import { appendFileSync } from "node:fs";
import { openJournal } from ${JSON.stringify(moduleUrl)};
const journal = await openJournal(${JSON.stringify(databasePath)});
const scope = ${JSON.stringify(scope)};
const admission = await journal.admit({ scope, payload: ${JSON.stringify({ profileId: execution.profileId, message })} });
if (!admission.created) throw new Error("fixture admission was not fresh");
${
  withEffects
    ? `
const first = await journal.recordIntent(scope, "sibling-a", { kind: "append-marker", value: "a" });
if (!first.created) throw new Error("fixture intent was not fresh");
appendFileSync(${JSON.stringify(markerPath)}, "a\\n");
const completed = await journal.recordResult(scope, "sibling-a", "completed");
const second = await journal.recordIntent(scope, "sibling-b", { kind: "append-marker", value: "b" });
if (!completed.created || !second.created) throw new Error("fixture sibling was not fresh");
appendFileSync(${JSON.stringify(markerPath)}, "b\\n");
process.stdout.write(JSON.stringify({ admission: admission.sequence, first: first.sequence, completed: completed.sequence, second: second.sequence }) + "\\n");
`
    : `process.stdout.write(JSON.stringify({ admission: admission.sequence }) + "\\n");`
}
await new Promise(() => {});
`;
    writeFileSync(childPath, childSource);
    child = spawn(process.execPath, [childPath], { stdio: ["ignore", "pipe", "pipe"] });
    if (!child.stdout || !child.stderr) throw new Error("fixture pipes unavailable");
    let stdout = "";
    let stderr = "";
    let readyResolve: (() => void) | undefined;
    const ready = new Promise<void>((resolve) => {
      readyResolve = resolve;
    });
    closed = once(child, "close").then((result) => {
      childClosed = true;
      return result;
    });
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout = (stdout + chunk).slice(0, 4096);
      if (stdout.includes("\n")) readyResolve?.();
    });
    child.stderr.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(0, 4096);
    });
    const readiness = await within(
      Promise.race([ready.then(() => "ready"), closed.then(() => "closed")]),
      10_000,
    );
    if (readiness !== "ready") throw new Error(`fixture exited before crash readiness: ${stderr}`);
    expect(JSON.parse(stdout)).toEqual(
      withEffects
        ? { admission: "1", first: "2", completed: "3", second: "4" }
        : { admission: "1" },
    );
    expect(child.kill("SIGTERM")).toBe(true);
    expect({ exit: await within(closed, 5_000), stderr }).toMatchObject({
      exit: [null, "SIGTERM"],
    });
    expect(readMarker()).toEqual(expectedMarker);

    journalOpenAttempted = true;
    journal = await openJournal(databasePath);
    const recovered = await journal.readSubmission(scope);
    expect(recovered).toMatchObject(
      withEffects
        ? {
            scope,
            admissionSequence: "1",
            recovery: "outcome-unknown",
            effects: [
              {
                effectId: "sibling-a",
                intentSequence: "2",
                resultSequence: "3",
                outcome: "completed",
                recovery: "completed",
              },
              {
                effectId: "sibling-b",
                intentSequence: "4",
                resultSequence: null,
                outcome: null,
                recovery: "outcome-unknown",
              },
            ],
          }
        : { scope, admissionSequence: "1", recovery: "pending", effects: [] },
    );
    expect(recovered?.effects).toHaveLength(withEffects ? 2 : 0);
    expect(await journal.lastSequence()).toBe(expectedSequence);
    const runtime = new RuntimeFileExecutionOwner({
      workspaceRoot: workspace,
      policy: {
        grants: [{ id: "owner-workspace", directory: "allowed", operations: ["read"] }],
      },
      owner: {
        requestEdit: async () => undefined,
        isRevoked: () => false,
        isRevokedNow: () => false,
      },
      profiles,
      journal,
    });
    const submit = createClientSubmitHandler({
      runtime,
      trusted: { identity: scope.identity, clientId: scope.clientId, execution },
    });
    const request = (id: string, sequenceId: string) =>
      encodeRpcRequest("client.session.submit", id, {
        sequenceId,
        payload: message,
        selectionRevision: issueClientSelectionToken({
          identity: scope.identity,
          clientId: scope.clientId,
          execution,
        }),
      });
    // Legacy fingerprints cannot prove current-wire identity; preserve the ambiguous receipt.
    const retry = await submit(request("retry-original", scope.submissionId));
    expect(retry.admitted).toBeUndefined();
    if (!retry.response) throw new Error("retry response unavailable");
    expect(parseRpcEnvelope(retry.response)).toMatchObject({
      kind: "response",
      id: "retry-original",
      result: { status: "conflict" },
    });
    expect(await journal.readSubmission(scope)).toEqual(recovered);
    expect(await journal.lastSequence()).toBe(expectedSequence);
    expect(readMarker()).toEqual(expectedMarker);

    const fresh = await submit(request("fresh-control", "sequence-fresh"));
    if (!fresh.response) throw new Error("control response unavailable");
    expect(parseRpcEnvelope(fresh.response)).toMatchObject({
      kind: "response",
      id: "fresh-control",
      result: { status: "admitted" },
    });
    if (!fresh.admitted) throw new Error("fresh control did not receive runtime tools");
    await startAdmitted(journal, fresh.admitted);
    expect(fresh.admitted.admission.scope).toEqual({
      ...scope,
      submissionId: "sequence-fresh",
    });
    expect(
      await fresh.admitted.tools.read({
        callId: "read-control",
        path: withEffects ? "allowed/effects.txt" : "allowed/control.txt",
      }),
    ).toMatchObject({
      status: "completed",
      operation: "read",
      text: controlText,
    });
    expect(
      await journal.readSubmission({ ...scope, submissionId: "sequence-fresh" }),
    ).toMatchObject({
      recovery: "completed",
      effects: [{ effectId: "read-control", outcome: "completed" }],
    });
    expect(await journal.readSubmission(scope)).toEqual(recovered);
    return readMarker();
  } finally {
    try {
      if (child && closed && !childClosed) {
        child.kill("SIGKILL");
        await within(closed, 5_000);
      }
    } finally {
      await journal?.close();
      if ((!child || childClosed) && (!journalOpenAttempted || journal !== undefined))
        rmSync(root, { recursive: true, force: true });
    }
  }
}

it("recovered submission preserves completed sibling without replay", async () => {
  expect(await verifyRecoveredSubmission(true)).toEqual({ exists: true, text: "a\nb\n" });
}, 30_000);

it("recovered pending admission cannot recreate execution authority", async () => {
  expect(await verifyRecoveredSubmission(false)).toEqual({ exists: false, text: null });
}, 30_000);
