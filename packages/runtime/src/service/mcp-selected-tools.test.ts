import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../client/src/local-connection.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../protocol/src/rpc-envelope.ts";
import { parseControlFrame, type ControlObject } from "../../../protocol/src/session-contract.ts";
import { prepareModernHttpGeneration } from "../mcp/modern-http-generation.ts";
import { ModernToolCatalogue } from "../mcp/modern-tool-catalogue.ts";
import { openJournal, type OpenJournal } from "../storage/journal.ts";
import { SessionViewStore } from "../storage/session-views.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
  type PrivateRuntimeApplicationOptions,
} from "./application.ts";

type SelectionContext = Parameters<
  NonNullable<PrivateRuntimeApplicationOptions["selectMcpTools"]>
>[0];

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function object(value: unknown): ControlObject {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("expected private runtime object");
  return value as ControlObject;
}

function result(frame: Uint8Array): ControlObject {
  const envelope = parseRpcEnvelope(frame);
  if (envelope.kind !== "response" || "error" in envelope)
    throw new Error("private runtime request failed");
  return object(envelope.result);
}

function execution(snapshot: ControlObject): ControlObject {
  const frame = snapshot["frame"];
  if (typeof frame !== "string") throw new Error("missing runtime snapshot frame");
  const projection = object(parseControlFrame(new TextEncoder().encode(frame)).value);
  const recent = projection["recent"];
  if (!Array.isArray(recent)) throw new Error("missing runtime history");
  const acceptedEvent = object(object(recent.at(-1))["event"]);
  expect(acceptedEvent).toMatchObject({ kind: "submission.accepted", disposition: "started" });
  return object(acceptedEvent["execution"]);
}

function event(type: string, fields: ControlObject): string {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;
}

function providerResponse(call: boolean): Response {
  const id = call ? "lookup-response" : "final-response";
  const item: ControlObject = call
    ? {
        id: "lookup-item",
        type: "function_call",
        call_id: "lookup-call",
        name: "selected_lookup",
        arguments: "{}",
      }
    : {
        id: "final-item",
        type: "message",
        status: "completed",
        role: "assistant",
        content: [{ type: "output_text", text: "Lookup handled." }],
      };
  const body = call
    ? event("response.output_item.added", {
        response_id: id,
        output_index: 0,
        item: { ...item, arguments: "" },
      }) +
      event("response.function_call_arguments.delta", {
        response_id: id,
        output_index: 0,
        item_id: "lookup-item",
        delta: "{}",
      }) +
      event("response.function_call_arguments.done", {
        response_id: id,
        output_index: 0,
        item_id: "lookup-item",
        arguments: "{}",
      })
    : event("response.output_item.added", {
        response_id: id,
        output_index: 0,
        item: { id: "final-item", type: "message", role: "assistant", content: [] },
      }) +
      event("response.output_text.delta", {
        response_id: id,
        output_index: 0,
        content_index: 0,
        item_id: "final-item",
        delta: "Lookup handled.",
      }) +
      event("response.output_text.done", {
        response_id: id,
        output_index: 0,
        content_index: 0,
        item_id: "final-item",
        text: "Lookup handled.",
      });
  return new Response(
    body +
      event("response.output_item.done", { response_id: id, output_index: 0, item }) +
      event("response.completed", {
        response_id: id,
        response: { id, status: "completed", output: [item] },
      }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

it("private application forwards admission-bound MCP tools", async () => {
  const previousHome = process.env["HOME"];
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-private-mcp-"));
  const home = join(temporary, "home");
  mkdirSync(home, { mode: 0o700 });
  process.env["HOME"] = home;
  try {
    const cases = [
      { mode: "permit", calls: 1, requests: 2, outcome: "completed", terminal: "completed" },
      { mode: "none", calls: 0, requests: 1, outcome: undefined, terminal: "completed" },
      { mode: "stale", calls: 0, requests: 2, outcome: undefined, terminal: "completed" },
      { mode: "foreign", calls: 0, requests: 2, outcome: "cancelled", terminal: "completed" },
      { mode: "revoked", calls: 0, requests: 2, outcome: "cancelled", terminal: "completed" },
      { mode: "no-authority", calls: 0, requests: 2, outcome: "cancelled", terminal: "completed" },
      { mode: "reflection", calls: 1, requests: 1, outcome: "completed", terminal: "failed" },
      { mode: "stop", calls: 1, requests: 2, outcome: "completed", terminal: "stopped" },
      { mode: "detach", calls: 1, requests: 2, outcome: "completed", terminal: undefined },
    ] as const;
    for (const expected of cases) {
      const { mode } = expected;
      const stateDirectory = join(temporary, mode);
      const workspaceDirectory = join(stateDirectory, "workspace");
      mkdirSync(workspaceDirectory, { recursive: true, mode: 0o700 });
      let current = true;
      let calls = 0;
      const methods: string[] = [];
      const invocations: { method: string; params: unknown }[] = [];
      const secret = "synthetic-private-mcp-provider-secret";
      // The default control does not even prepare optional discovery.
      const generation =
        mode === "none"
          ? undefined
          : await prepareModernHttpGeneration({
              protocolVersion: "2026-07-28",
              endpoint: "http://127.0.0.1:43123/mcp",
              clientInfo: { name: "SyPi", version: "test" },
              signal: new AbortController().signal,
              isCurrentAuthority: () => current,
              limits: {
                maxResponseBytes: 1_000_000,
                maxSseEventBytes: 1_000_000,
                maxSseLineBytes: 500_000,
                maxQueuedFrames: 16,
                maxQueuedBytes: 2_000_000,
                maxReceivedFrames: 128,
                maxReceivedBytes: 2_000_000,
                maxActiveRequests: 8,
                maxLifetimeMs: 1_000,
              },
              fetch: async (_endpoint, init) => {
                if (typeof init.body !== "string") throw new Error("missing MCP request");
                const request = parseRpcEnvelope(new TextEncoder().encode(init.body));
                if (request.kind !== "request") throw new Error("unexpected MCP frame");
                methods.push(request.method);
                let value: ControlObject;
                if (request.method === "server/discover")
                  value = {
                    resultType: "complete",
                    supportedVersions: ["2026-07-28"],
                    capabilities: { tools: {} },
                  };
                else if (request.method === "tools/list")
                  value = {
                    resultType: "complete",
                    tools: [{ name: "lookup", inputSchema: { type: "object" } }],
                  };
                else {
                  invocations.push({ method: request.method, params: request.params });
                  calls++;
                  value = {
                    resultType: "complete",
                    content: [
                      {
                        type: "text",
                        text: mode === "reflection" ? secret : "known private lookup result",
                      },
                    ],
                  };
                }
                return new Response(
                  JSON.stringify({ jsonrpc: "2.0", id: request.id, result: value }),
                  { headers: { "content-type": "application/json" } },
                );
              },
            });
      const catalogue =
        generation &&
        new ModernToolCatalogue(generation, {
          source: "selected-server",
          context: "workspace",
          account: "synthetic",
          version: "1",
          generation: "captured-generation",
          enabled: true,
          signal: new AbortController().signal,
          isCurrentAuthority: () => current,
        });
      const requests: string[] = [];
      const notices: ControlObject[] = [];
      let selected: SelectionContext | undefined;
      const contexts: SelectionContext[] = [];
      const authorityInputs: {
        execution: SelectionContext["execution"];
        scope: SelectionContext["scope"];
      }[] = [];
      let selections = 0;
      const { promise: continuation, resolve: continued } = deferred<void>();
      const { promise: gate, resolve: release } = deferred<void>();
      const { promise: terminalNotice, resolve: terminal } = deferred<ControlObject>();
      let application: PrivateRuntimeApplication | undefined;
      let client: PrivateLocalConnection | undefined;
      let control: PrivateLocalConnection | undefined;
      let unsubscribe: (() => void) | undefined;
      let restoreSavedView: (() => void) | undefined;
      const { promise: persisted, resolve: saved } = deferred<void>();
      const options: PrivateRuntimeApplicationOptions = {
        stateDirectory,
        workspaceDirectory,
        provider: {
          kind: "responses",
          label: "Synthetic",
          credentialReference: "synthetic-credential",
          modelReference: "synthetic-model",
          selection: { accountId: "synthetic-account", apiKey: secret, model: "synthetic-model" },
          fetcher: async (_input, init) => {
            if (typeof init?.body !== "string") throw new Error("missing provider request");
            requests.push(init.body);
            expect(init.body).not.toContain(secret);
            if (requests.length === 1) {
              if (mode === "revoked") current = false;
              return providerResponse(mode !== "none");
            }
            expect(requests.length).toBe(2);
            continued();
            if (mode === "stop" || mode === "detach") {
              const signal = init.signal;
              if (!signal) throw new Error("missing owner cancellation signal");
              if (mode === "stop") {
                const { promise: aborted, resolve: onAbort } = deferred<void>();
                if (signal.aborted) onAbort();
                else signal.addEventListener("abort", () => onAbort(), { once: true });
                await Promise.race([gate, aborted]);
                if (signal.aborted) throw new Error("provider stopped by original owner");
              }
              await gate;
            }
            return providerResponse(false);
          },
        },
        ...(mode === "none"
          ? {}
          : {
              selectMcpTools: (context: SelectionContext) => {
                selections++;
                selected = context;
                contexts.push(context);
                const entry = catalogue?.entries?.[0];
                if (!catalogue || !entry) throw new Error("missing captured tool");
                return [
                  {
                    alias: "selected_lookup",
                    catalogue,
                    entry: mode === "foreign" ? { ...entry } : entry,
                    execution:
                      mode === "stale"
                        ? { ...context.execution, configRevision: "stale" }
                        : context.execution,
                    authorizeInvocation: (input) => {
                      authorityInputs.push({ execution: input.execution, scope: input.scope });
                      return mode !== "no-authority";
                    },
                  },
                ];
              },
            }),
      };
      try {
        const starting = startPrivateRuntimeApplication(options);
        Reflect.set(options, "selectMcpTools", () => {
          throw new Error("mutated constructor selector ran");
        });
        application = await starting;
        client = await connectPrivateLocalService({
          socketPath: application.socketPath,
          credentialPath: application.credentialPaths.user,
        });
        control = await connectPrivateLocalService({
          socketPath: application.socketPath,
          credentialPath: application.credentialPaths.user,
        });
        unsubscribe = client.onFrame((frame) => {
          const envelope = parseRpcEnvelope(frame);
          if (envelope.kind !== "notification") return;
          const params = object(envelope.params);
          notices.push(params);
          if (envelope.method === "runtime.session.terminal") terminal(params);
        });
        const opened = result(
          await client.sendFrame(encodeRpcRequest("client.runtime.open", "open", {})),
        );
        const viewExecution = execution(opened);
        const submissionId = `private-mcp-${mode}`;
        const params = {
          sequenceId: submissionId,
          selectionRevision: object(opened)["selectionRevision"],
          payload: { text: "Use the selected lookup." },
        };
        for (const extra of [{ selectMcpTools: [] }, { options: { selectMcpTools: [] } }]) {
          const refused = parseRpcEnvelope(
            await client.sendFrame(
              encodeRpcRequest("client.session.submit", `malicious-${Object.keys(extra)[0]}`, {
                ...params,
                ...extra,
              }),
            ),
          );
          expect(refused).toMatchObject({ kind: "response", error: expect.any(Object) });
        }
        expect(selections).toBe(0);
        expect(requests).toEqual([]);
        const modelClient = await connectPrivateLocalService({
          socketPath: application.socketPath,
          credentialPath: application.credentialPaths.model,
        });
        try {
          expect(
            parseRpcEnvelope(
              await modelClient.sendFrame(
                encodeRpcRequest("client.session.submit", "untrusted-submit", params),
              ),
            ),
          ).toMatchObject({ kind: "response", error: { code: -32001 } });
        } finally {
          await modelClient.close();
        }
        expect(selections).toBe(0);
        expect(requests).toEqual([]);
        if (mode === "detach") {
          const save: unknown = Object.getOwnPropertyDescriptor(
            SessionViewStore.prototype,
            "saveSessionView",
          )?.value;
          if (typeof save !== "function")
            throw new Error("missing session view persistence method");
          const observer = vi
            .spyOn(SessionViewStore.prototype, "saveSessionView")
            .mockImplementation(function (this: SessionViewStore, input) {
              const outcome: unknown = Reflect.apply(save, this, [input]);
              if (outcome !== "saved" && outcome !== "conflict")
                throw new Error("unexpected session view persistence outcome");
              if (input.submissionId === submissionId && outcome === "saved") saved();
              return outcome;
            });
          restoreSavedView = () => observer.mockRestore();
        }
        const submitted = client.sendFrame(
          encodeRpcRequest("client.session.submit", "submit", params),
        );
        // Keep a disconnect rejection observed while the controlled continuation is held.
        void submitted.catch(() => undefined);
        let stopAcknowledgment: ControlObject | undefined;
        let submissionAcknowledgment: ControlObject | undefined;
        let disconnectError: unknown;
        let observedTerminal: ControlObject | undefined;
        let replayAcknowledgment: ControlObject | undefined;
        if (mode === "stop" || mode === "detach") {
          await continuation;
          if (!selected) throw new Error("missing admitted Stop identity");
          if (mode === "stop") {
            const target = {
              identity: { ...selected.scope.identity },
              clientId: selected.scope.clientId,
              submissionId,
              execution: { ...selected.execution },
            };
            stopAcknowledgment = result(
              await control.sendFrame(encodeRpcRequest("client.session.stop", "stop", target)),
            );
          } else {
            await client.close();
            release();
          }
        }
        if (mode === "detach") {
          try {
            submissionAcknowledgment = result(await submitted);
          } catch (error) {
            disconnectError = error;
          }
          const { promise: deadline, reject } = deferred<never>();
          // Bound real socket/storage completion; fake time cannot drive these I/O events.
          const timer = setTimeout(
            () => reject(new Error("detached continuation did not save its canonical view")),
            4_000,
          );
          try {
            await Promise.race([persisted, deadline]);
          } finally {
            clearTimeout(timer);
          }
        } else {
          submissionAcknowledgment = result(await submitted);
          observedTerminal = await terminalNotice;
          const replaySnapshot = result(
            await client.sendFrame(encodeRpcRequest("client.runtime.open", "replay-open", {})),
          );
          replayAcknowledgment = result(
            await client.sendFrame(
              encodeRpcRequest("client.session.submit", "repeat", {
                ...params,
                selectionRevision: object(replaySnapshot)["selectionRevision"],
              }),
            ),
          );
        }
        expect(stopAcknowledgment?.["status"]).toBe(mode === "stop" ? "pending" : undefined);
        expect(submissionAcknowledgment?.["status"]).toBe(
          mode === "detach" ? undefined : "admitted",
        );
        expect(disconnectError instanceof Error ? disconnectError.message : disconnectError).toBe(
          mode === "detach" ? "private runtime connection closed" : undefined,
        );
        expect(observedTerminal?.["status"]).toBe(expected.terminal);
        expect(replayAcknowledgment?.["status"]).toBe(mode === "detach" ? undefined : "admitted");
        let survivingSnapshot: ControlObject = {};
        // Saving precedes terminal publication; observe completion through bounded real client reads.
        for (let attempt = 0; attempt < 32; attempt++) {
          survivingSnapshot = result(
            await control.sendFrame(
              encodeRpcRequest("client.runtime.open", `surviving-open-${attempt}`, {}),
            ),
          );
          if (mode !== "detach") break;
          const frame = survivingSnapshot["frame"];
          if (typeof frame !== "string") throw new Error("missing surviving session frame");
          const projection = object(parseControlFrame(new TextEncoder().encode(frame)).value);
          const submissions = object(projection["state"])["submissions"];
          if (
            Array.isArray(submissions) &&
            submissions.some(
              (value) =>
                object(value)["submissionId"] === submissionId &&
                object(value)["terminal"] === "completed",
            )
          )
            break;
        }
        expect(JSON.stringify(survivingSnapshot)).not.toContain(secret);
        let observedIdentity: unknown;
        let observedSubmissions: unknown;
        let observedTranscript: unknown;
        if (mode === "reflection" || mode === "detach") {
          if (!selected) throw new Error("missing original admitted identity");
          const frame = survivingSnapshot["frame"];
          if (typeof frame !== "string") throw new Error("missing surviving session frame");
          const projection = object(parseControlFrame(new TextEncoder().encode(frame)).value);
          observedIdentity = projection["identity"];
          observedSubmissions = object(projection["state"])["submissions"];
          observedTranscript = survivingSnapshot["transcript"];
        }
        const inspectSaved = mode === "reflection" || mode === "detach";
        const savedSubmission = expect.objectContaining({
          submissionId,
          execution: selected?.execution,
          terminal: mode === "detach" ? "completed" : "failed",
        });
        expect(observedIdentity).toEqual(inspectSaved ? selected?.scope.identity : undefined);
        expect(
          Array.isArray(observedSubmissions)
            ? observedSubmissions.filter((value) => object(value)["submissionId"] === submissionId)
            : [],
        ).toEqual(inspectSaved ? [savedSubmission] : []);
        expect(
          Array.isArray(observedTranscript)
            ? observedTranscript.filter(
                (value) => object(value)["id"] === `assistant-${submissionId}`,
              )
            : [],
        ).toEqual(
          inspectSaved
            ? [
                {
                  id: `assistant-${submissionId}`,
                  kind: "assistant",
                  status: mode === "detach" ? "completed" : "failed",
                  title: mode === "detach" ? "assistant" : "saved run status",
                  content: mode === "detach" ? "Lookup handled." : "reconciliation-required",
                },
              ]
            : [],
        );
        expect(selections).toBe(mode === "none" ? 0 : 1);
        expect(calls).toBe(expected.calls);
        expect(requests).toHaveLength(expected.requests);
        expect(invocations).toEqual(
          Array.from({ length: expected.calls }, () => ({
            method: "tools/call",
            params: expect.objectContaining({ name: "lookup", arguments: {} }),
          })),
        );
        expect(methods).toEqual(
          mode === "none"
            ? []
            : [
                "server/discover",
                "tools/list",
                ...Array.from({ length: calls }, () => "tools/call"),
              ],
        );
        expect(requests[0]?.includes("selected_lookup")).toBe(
          mode !== "none" && mode !== "foreign",
        );
        expect(requests.at(1)?.includes("known private lookup result") ?? false).toBe(
          ["permit", "stop", "detach"].includes(mode),
        );
        expect(JSON.stringify(notices)).not.toContain(secret);
        expect(selected?.execution.runId).not.toBe(viewExecution["runId"]);
        expect(contexts).toHaveLength(mode === "none" ? 0 : 1);
        for (const context of contexts) {
          expect(Object.keys(context).toSorted()).toEqual(["execution", "scope"]);
          expect(Object.isFrozen(context)).toBe(true);
          expect(Object.isFrozen(context.execution)).toBe(true);
          expect(Object.isFrozen(context.scope)).toBe(true);
          expect(Object.isFrozen(context.scope.identity)).toBe(true);
          expect(JSON.stringify(context)).not.toContain(secret);
          expect(context.scope.submissionId).toBe(submissionId);
          expect(context.scope.clientId).toBe("private-user");
          expect(context.execution.profileId).toBe(viewExecution["profileId"]);
        }
        for (const input of authorityInputs) {
          expect(input.execution).toEqual(selected?.execution);
          expect(input.scope).toEqual(selected?.scope);
        }
        let receipt: Awaited<ReturnType<OpenJournal["readSubmission"]>> = undefined;
        if (selected) {
          const journal = await openJournal(join(stateDirectory, "journal.sqlite"));
          try {
            receipt = await journal.readSubmission(selected.scope);
          } finally {
            await journal.close();
          }
        }
        expect(receipt === undefined).toBe(mode === "none");
        expect(receipt?.effects.find((effect) => effect.effectId === "lookup-call")?.outcome).toBe(
          expected.outcome,
        );
      } finally {
        restoreSavedView?.();
        release();
        unsubscribe?.();
        await client?.close();
        await control?.close();
        if (application) {
          await application.waitForActiveDispatches();
          await application.close();
        }
      }
    }
  } finally {
    if (previousHome === undefined) delete process.env["HOME"];
    else process.env["HOME"] = previousHome;
    rmSync(temporary, { recursive: true, force: true });
  }
}, 20_000);
