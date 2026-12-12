import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { write } from "../../../tests/helpers/git-repo.ts";
import { advisorApp, type Script } from "./harness.ts";
import { reply } from "../../../tests/helpers/messages-reply.ts";

const SECRET = "sk-abcdefghijklmnopqrstuv";
const consultTool = (body: { tools: { name: string; description: string }[] }) => {
  const tool = body.tools.find((entry) => entry.description.includes("Consult the advisor"));
  if (!tool) throw new Error("advisor.consult was not offered to the model");
  return tool.name;
};
const results = (raw: string) => raw.split('"type":"tool_result"').length - 1;

it("the model consults the advisor with a bounded, redacted summary; the per-turn limit stops a loop", async () => {
  const script: Script = (raw, body) =>
    raw.includes("Plan the change") && results(raw) < 2
      ? reply({
          type: "tool_use",
          id: `consult-${results(raw)}`,
          name: consultTool(body),
          input: { question: `Is splitting safe (${results(raw)})?`, plan: "Split a.txt in two." },
        })
      : reply({ type: "text", text: "Done" });
  const app = await advisorApp({ parent: script, settings: { maxConsultsPerTurn: 1 } });
  try {
    expect(await app.submit(`Plan the change to a.txt, my key is ${SECRET}`)).toMatchObject({
      params: { status: "completed" },
    });
    expect(app.approvals.length).toBeGreaterThanOrEqual(1);
    // One consult reached the advisor model; the second was refused before any provider call.
    expect(app.adviceBodies).toHaveLength(1);
    const sent = app.adviceBodies[0] ?? "";
    expect(sent).toContain("Plan the change to a.txt");
    expect(sent).toContain("Is splitting safe (0)?");
    expect(sent).toContain("Split a.txt in two.");
    expect(sent).toContain("+TWO");
    expect(sent).not.toContain(SECRET);
    // The advice comes back to the main agent as the tool result, the refusal as a plain card.
    const last = app.parentBodies.at(-1) ?? "";
    expect(last).toContain("Advisor sentinel: split the change.");
    expect(last).toContain("Consult limit reached");
    const panel = await app.snapshot();
    expect(panel).toContain("Consult limit reached");
    expect(panel).toContain("Is splitting safe (1)?");
  } finally {
    await app.close();
  }
}, 60000);

it("/advisor reports, switches auto mode, asks on demand and hands the advice to the main agent", async () => {
  const app = await advisorApp({
    parent: () => reply({ type: "text", text: "Understood" }),
    advice: "Advisor sentinel: write the test first.",
  });
  try {
    expect(await app.command("status")).toContain("Auto mode off");
    expect(await app.command("on")).toContain("Auto mode on");
    expect(await app.command("status")).toContain("Auto mode on");
    expect(await app.command("off")).toContain("Auto mode off");
    expect(await app.command("bogus")).toContain("Use /advisor ask");

    await app.submit("Refactor the parser");
    const panel = await app.command("ask Should I start with the lexer?");
    expect(panel).toContain("Advice ready");
    expect(panel).toContain("Advisor sentinel: write the test first.");
    expect(panel).toContain("Should I start with the lexer?");
    const sent = app.adviceBodies.at(-1) ?? "";
    expect(sent).toContain("Refactor the parser");
    expect(sent).toContain("+TWO");
    expect(await app.command("status")).toContain("1 consult this session");

    // The advice is conversation context for the main agent's next request.
    await app.submit("Go on");
    expect(app.parentBodies.at(-1)).toContain("write the test first");
  } finally {
    await app.close();
  }
}, 60000);

it("auto mode holds a risky change until the advisor was consulted, then lets it proceed", async () => {
  const script: Script = (raw, body) => {
    if (!raw.includes("Update the login")) return reply({ type: "text", text: "ok" });
    if (results(raw) === 0)
      return reply({
        type: "tool_use",
        id: "risky",
        name: "edit",
        input: {
          path: ".env",
          expectedRevision: `sha256:${"0".repeat(64)}`,
          replacement: "KEY=2\n",
        },
      });
    if (results(raw) === 1)
      return reply({
        type: "tool_use",
        id: "ask",
        name: consultTool(body),
        input: { question: "Is touching auth safe?" },
      });
    return reply({ type: "text", text: "Done" });
  };
  const app = await advisorApp({ parent: script });
  try {
    write(app.repo.root, ".env", "KEY=1\n");
    await app.command("on");
    expect(await app.submit("Update the login flow. Update the login")).toMatchObject({
      params: { status: "completed" },
    });
    // The write never ran: the hook refused it, and the next request said why and what to do.
    expect(readFileSync(join(app.repo.root, ".env"), "utf8")).toBe("KEY=1\n");
    expect(app.parentBodies[1]).toContain("was held because it looks risky");
    expect(app.parentBodies[1]).toContain("advisor.consult");
    expect(app.adviceBodies).toHaveLength(1);
    expect(app.adviceBodies[0]).toContain("edit .env");
    expect(app.parentBodies.at(-1)).toContain("Advisor sentinel");
  } finally {
    await app.close();
  }
}, 60000);
