import { createHash } from "node:crypto";
import type { ControlObject } from "../../packages/protocol/src/session-contract.ts";
import type { ResponsesSelection } from "../../packages/runtime/src/providers/_dialects/responses.ts";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}

export function sse(value: ControlObject): string {
  const type = value["type"];
  if (typeof type !== "string") throw new Error("fixture event omitted its type");
  return `event: ${type}\ndata: ${JSON.stringify(value)}\n\n`;
}

export function message(id: string, text: string): ControlObject {
  return {
    id,
    type: "message",
    status: "completed",
    role: "assistant",
    content: [{ type: "output_text", text }],
  };
}

export function call(id: string, callId: string, name: string, args: string): ControlObject {
  return { id, type: "function_call", call_id: callId, name, arguments: args };
}

export function responseParts(
  responseId: string,
  output: readonly ControlObject[],
  usage?: ControlObject,
): readonly string[] {
  const events: string[] = [];
  for (const [outputIndex, item] of output.entries()) {
    const itemType = item["type"];
    const itemId = item["id"];
    if (typeof itemType !== "string" || typeof itemId !== "string")
      throw new Error("fixture item identity is invalid");
    const added =
      itemType === "message"
        ? { ...item, status: "in_progress", content: [] }
        : { ...item, arguments: "" };
    events.push(
      sse({
        type: "response.output_item.added",
        response_id: responseId,
        output_index: outputIndex,
        item: added,
      }),
    );
    if (itemType === "message") {
      const content = item["content"];
      if (
        !Array.isArray(content) ||
        content.length !== 1 ||
        content[0] === null ||
        typeof content[0] !== "object"
      )
        throw new Error("fixture message content is invalid");
      const text = Reflect.get(content[0], "text");
      if (typeof text !== "string") throw new Error("fixture message text is invalid");
      events.push(
        sse({
          type: "response.output_text.delta",
          response_id: responseId,
          item_id: itemId,
          output_index: outputIndex,
          content_index: 0,
          delta: text,
        }),
      );
      events.push(
        sse({
          type: "response.output_text.done",
          response_id: responseId,
          item_id: itemId,
          output_index: outputIndex,
          content_index: 0,
          text,
        }),
      );
    } else if (itemType === "function_call") {
      const callId = item["call_id"];
      const name = item["name"];
      const args = item["arguments"];
      if (typeof callId !== "string" || typeof name !== "string" || typeof args !== "string")
        throw new Error("fixture tool call is invalid");
      events.push(
        sse({
          type: "response.function_call_arguments.delta",
          response_id: responseId,
          item_id: itemId,
          output_index: outputIndex,
          delta: args,
        }),
      );
      events.push(
        sse({
          type: "response.function_call_arguments.done",
          response_id: responseId,
          item_id: itemId,
          output_index: outputIndex,
          arguments: args,
        }),
      );
    }
    events.push(
      sse({
        type: "response.output_item.done",
        response_id: responseId,
        output_index: outputIndex,
        item,
      }),
    );
  }
  events.push(
    sse({
      type: "response.completed",
      response_id: responseId,
      response: {
        id: responseId,
        status: "completed",
        output,
        ...(usage === undefined ? {} : { usage }),
      },
    }),
  );
  return events;
}

export interface PrivateProviderFixture {
  readonly label: string;
  readonly credentialReference: string;
  readonly modelReference: string;
  readonly selection: ResponsesSelection;
  readonly fetcher: typeof fetch;
  readonly requests: () => number;
  readonly firstResponseEnded: () => boolean;
  readonly releaseFirstResponse: () => void;
  readonly firstRequestStarted: Promise<void>;
}

export function reply(
  responseId: string,
  output: readonly ControlObject[],
  usage?: ControlObject,
): Response {
  return eventStream(responseParts(responseId, output, usage).join(""));
}

function eventStream(body: string | ReadableStream<Uint8Array>): Response {
  return new Response(body, { headers: { "content-type": "text/event-stream; charset=utf-8" } });
}

const identity = () => ({
  label: "Deterministic private fixture · no network",
  credentialReference: "private-fixture-credential",
  modelReference: "private-fixture-model",
  selection: {
    accountId: "private-fixture-account",
    apiKey: "fixture-only-key",
    model: "private-fixture-model",
  },
});

function assertSelectedCredential(init: RequestInit | undefined): void {
  if (new Headers(init?.headers).get("authorization") !== "Bearer fixture-only-key")
    throw new Error("fixture request did not use its selected credential");
}

/** A scripted model whose answer depends only on the serialized request. */
export function scriptedProvider(
  respond: (request: string, signal?: AbortSignal | null) => Response | Promise<Response>,
): PrivateProviderFixture {
  return {
    ...identity(),
    fetcher: async (_input, init) => {
      assertSelectedCredential(init);
      if (typeof init?.body !== "string") throw new Error("fixture request has no body");
      return respond(init.body, init.signal);
    },
    requests: () => 0,
    firstResponseEnded: () => true,
    releaseFirstResponse: () => undefined,
    firstRequestStarted: Promise.resolve(),
  };
}

export interface PrivateProviderFollowup {
  readonly path: string;
  readonly initialContent: string;
  readonly replacement: string;
  readonly finalText: string;
}

/** Explicit contributor-only model fixture. It never calls the provider network. */
export function createPrivateProviderFixture(
  options: {
    readonly holdFirstResponse?: boolean;
    readonly followup?: PrivateProviderFollowup;
  } = {},
): PrivateProviderFixture {
  const expectedRevision = `sha256:${createHash("sha256").update("before\n").digest("hex")}`;
  const followupRevision = options.followup
    ? `sha256:${createHash("sha256").update(options.followup.initialContent).digest("hex")}`
    : undefined;
  const release = deferred();
  const firstRequest = deferred();
  let requestCount = 0;
  let firstResponseClosed = false;
  const outputs: readonly (readonly ControlObject[])[] = [
    [
      message("fixture-message-1", "Inspecting the approved workspace file."),
      call(
        "fixture-call-1",
        "fixture-read-1",
        "read",
        JSON.stringify({ path: "allowed/notes.txt" }),
      ),
    ],
    [
      message("fixture-message-2", "Preparing the requested replacement."),
      call(
        "fixture-call-2",
        "fixture-edit-1",
        "edit",
        JSON.stringify({
          path: "allowed/notes.txt",
          expectedRevision,
          replacement: "after approved edit\n",
        }),
      ),
    ],
    [message("fixture-message-3", "The approved file change is complete.")],
    ...(options.followup === undefined || followupRevision === undefined
      ? []
      : [
          [
            message("fixture-followup-message-1", `Inspecting ${options.followup.path}.`),
            call(
              "fixture-followup-read-call",
              "fixture-followup-read",
              "read",
              JSON.stringify({ path: options.followup.path }),
            ),
          ],
          [
            message("fixture-followup-message-2", "Preparing the second replacement."),
            call(
              "fixture-followup-edit-call",
              "fixture-followup-edit",
              "edit",
              JSON.stringify({
                path: options.followup.path,
                expectedRevision: followupRevision,
                replacement: options.followup.replacement,
              }),
            ),
          ],
          [message("fixture-followup-message-3", options.followup.finalText)],
        ]),
    [message("fixture-message-4", "A new explicit request after reopen completed.")],
  ];
  const fetcher: typeof fetch = async (_input, init) => {
    requestCount++;
    assertSelectedCredential(init);
    const output = outputs[requestCount - 1];
    if (!output) throw new Error("fixture model request limit exceeded");
    const frames = responseParts(`fixture-response-${requestCount}`, output);
    if (requestCount !== 1) return eventStream(frames.join(""));

    firstRequest.resolve();
    const prelude = frames.slice(0, 2);
    const remainder = frames.slice(2);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(prelude.join("")));
      },
      async pull(controller) {
        if (options.holdFirstResponse) await release.promise;
        for (const frame of remainder) controller.enqueue(new TextEncoder().encode(frame));
        controller.close();
        firstResponseClosed = true;
      },
    });
    return eventStream(stream);
  };

  return {
    ...identity(),
    fetcher,
    requests: () => requestCount,
    firstResponseEnded: () => firstResponseClosed,
    releaseFirstResponse: () => release.resolve(),
    firstRequestStarted: firstRequest.promise,
  };
}
