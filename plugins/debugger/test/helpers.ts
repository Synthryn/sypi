import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { resolveAdapter, type AdapterSpec } from "../src/adapters.ts";
import { DEFAULTS } from "../src/config.ts";

export const scratch = (name: string) =>
  realpathSync(mkdtempSync(join(realpathSync(tmpdir()), `sypi-debugger-${name}-`)));

export const FIXTURE = resolve(import.meta.dirname, "fixtures/app.js");
export const BUILT_ADAPTER = resolve(import.meta.dirname, "../dist/node-adapter.js");

export const nodeSpec = (): AdapterSpec => {
  const spec = resolveAdapter("node", DEFAULTS, undefined, BUILT_ADAPTER);
  if ("problem" in spec) throw new Error(spec.problem);
  return spec;
};

export const nodeAttach = (port: number): object => {
  const attach = nodeSpec().attach;
  if (!attach) throw new Error("the node adapter attaches by port");
  return attach({ host: "127.0.0.1", port });
};

export const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** A Messages-API streamed reply: one tool call or one text block. */
export function reply(content: Record<string, unknown>): Response {
  const call = content["type"] === "tool_use";
  const events = [
    {
      type: "message_start",
      message: {
        id: "m",
        type: "message",
        role: "assistant",
        model: "fixture",
        content: [],
        usage: { input_tokens: 1, output_tokens: 0 },
      },
    },
    {
      type: "content_block_start",
      index: 0,
      content_block: call ? { ...content, input: {} } : { type: "text", text: "" },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: call
        ? { type: "input_json_delta", partial_json: JSON.stringify(content["input"]) }
        : { type: "text_delta", text: content["text"] },
    },
    { type: "content_block_stop", index: 0 },
    {
      type: "message_delta",
      delta: { stop_reason: call ? "tool_use" : "end_turn", stop_sequence: null },
      usage: { output_tokens: 1 },
    },
    { type: "message_stop" },
  ];
  return new Response(
    events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}
