import { expect, it } from "vitest";
import { alive, fakeEngine } from "./fake.ts";
import { reply, voiceApp, type Script } from "./harness.ts";
import { eventually } from "../../../tests/helpers/eventually.ts";

const INSTRUCTION = "Sentinel: end with a spoken summary.";
const speakTool = (body: { tools: { name: string; description: string }[] }) => {
  const tool = body.tools.find((entry) => entry.description.includes("Read text aloud"));
  if (!tool) throw new Error("voice.speak was not offered to the model");
  return tool.name;
};
const results = (raw: string) => raw.split('"type":"tool_result"').length - 1;
const speaksThenFinishes: Script = (raw, body) =>
  raw.includes("Explain the fix") && results(raw) === 0
    ? reply({
        type: "tool_use",
        id: "speak-1",
        name: speakTool(body),
        input: { text: "## Fix\n\nI changed **one** line.\n\n```js\nx()\n```" },
      })
    : reply({ type: "text", text: "Done" });

it("with voice replies on the model is asked to speak, the call goes through consent to the engine, and the engine dies with the runtime", async () => {
  const engine = fakeEngine("say", { seconds: 60 });
  const app = await voiceApp({
    command: engine.path,
    settings: { autoReplies: true, replyInstruction: INSTRUCTION, voice: "Zoe", rate: 210 },
    parent: speaksThenFinishes,
  });
  let pid = 0;
  try {
    expect(await app.submit("Explain the fix")).toMatchObject({ params: { status: "completed" } });
    expect(app.approvals.length).toBeGreaterThanOrEqual(1);
    expect(app.parentBodies[0]).toContain(INSTRUCTION);
    await eventually(() =>
      expect(
        engine.lines().includes("STDIN Fix. I changed one line. Code block, 1 lines of js."),
      ).toBe(true),
    );
    expect(engine.lines()).toContain("ARGS -r 210 -v Zoe -f -");
    // The tool result reached the model as the speech card.
    expect(app.parentBodies.at(-1)).toContain('\\"type\\":\\"speech\\"');
    [pid = 0] = engine.pids();
    expect(alive(pid)).toBe(true);
  } finally {
    await app.close();
  }
  await eventually(() => expect(!alive(pid)).toBe(true));
  engine.remove();
}, 60000);

it("with voice replies off nothing is added to requests, and the tool is still offered", async () => {
  const engine = fakeEngine("say", { seconds: 5 });
  const app = await voiceApp({
    command: engine.path,
    settings: { replyInstruction: INSTRUCTION },
    parent: (_, body) => {
      speakTool(body);
      return reply({ type: "text", text: "Understood" });
    },
  });
  try {
    expect(await app.submit("Hello")).toMatchObject({ params: { status: "completed" } });
    expect(app.parentBodies.join("")).not.toContain(INSTRUCTION);
    expect(engine.pids()).toHaveLength(0);
  } finally {
    await app.close();
    engine.remove();
  }
}, 60000);
