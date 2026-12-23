import { expect, it } from "vitest";
import { transformRequestMessages } from "../../../../packages/runtime/src/plugins/request-transforms.ts";
import { fixture } from "./request-transforms.fixture.ts";

type Piece = { id: string; text: string };
const messages = [{ id: "1", role: "user" as const, text: "use KEY123" }];
const hide = (input: Record<string, unknown>) => ({
  status: "replaced",
  value: {
    messages: [],
    results: (input["results"] as Piece[]).map((piece) => ({
      ...piece,
      text: piece.text.replaceAll("KEY123", "«secret:1»"),
    })),
  },
});

it("a hook that declared includeResults is offered tool results and request text in pieces and may rewrite them", async () => {
  const seen: unknown[] = [];
  const { admitted } = fixture([
    {
      id: "h",
      phase: "message.before_request",
      includeResults: true,
      handle: (input) => (seen.push(input), hide(input)),
    },
  ]);
  const long = `${"KEY123 line\n".repeat(2000)}tail KEY123`;
  const out = await transformRequestMessages(admitted, "r", messages, undefined, [
    { id: "7.0", text: long },
  ]);
  expect(out.messages[0]?.text).toBe("use «secret:1»");
  expect(out.results?.[0]?.text).toBe(long.replaceAll("KEY123", "«secret:1»"));
  expect(seen.length).toBeGreaterThan(1);
  for (const input of seen as { messages: unknown[] }[]) expect(input.messages).toEqual([]);
});

it("a hook that did not opt in never sees tool results and the input keeps its old shape", async () => {
  const seen: Record<string, unknown>[] = [];
  const { admitted } = fixture([
    {
      id: "h",
      phase: "message.before_request",
      handle: (input) => (seen.push(input), { status: "unchanged" }),
    },
  ]);
  const out = await transformRequestMessages(admitted, "r", messages, undefined, [
    { id: "7.0", text: "KEY123" },
  ]);
  // The result's piece id would be in the input if results were passed under any key.
  expect(JSON.stringify(seen)).not.toContain('"7.0"');
  expect(seen[0] && "results" in seen[0]).toBe(false);
  expect(out.messages).toEqual(messages);
});
