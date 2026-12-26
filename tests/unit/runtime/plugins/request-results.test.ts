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

it("a private key block is offered to the hook in one piece", async () => {
  const body = Array.from({ length: 26 }, () => "A".repeat(64)).join("\n");
  const block = `-----BEGIN OPENSSH PRIVATE KEY-----\n${body}\n-----END OPENSSH PRIVATE KEY-----`;
  const comment = "# comment line of a config file, 60 characters long ........\n";
  // The first starts before a piece boundary and ends after it; the second is longer than a usual piece.
  const huge = block.replace(body, `${body}\n`.repeat(3).trim());
  const file = `${comment.repeat(50)}${block}\n${comment.repeat(20)}${huge}\n`;
  const seen: string[] = [];
  const { admitted } = fixture([
    {
      id: "h",
      phase: "message.before_request",
      includeResults: true,
      handle: (input) => (
        seen.push(...(input["results"] as Piece[]).map((piece) => piece.text)),
        hide(input)
      ),
    },
  ]);
  await transformRequestMessages(admitted, "r", [], undefined, [{ id: "7.0", text: file }]);
  expect(seen.join("")).toBe(file);
  expect(seen.some((piece) => piece.includes(block))).toBe(true);
  expect(seen.some((piece) => piece.includes(huge))).toBe(true);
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
