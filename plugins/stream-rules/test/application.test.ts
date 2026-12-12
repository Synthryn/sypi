import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { write } from "../../../tests/helpers/git-repo.ts";
import { reply, rulesApp, type Script } from "./harness.ts";

const SECRET = "sk-abcdefghijklmnopqrstuv";
const editReadme = {
  type: "tool_use",
  id: "edit-1",
  name: "edit",
  input: {
    path: "README.md",
    expectedRevision: `sha256:${"0".repeat(64)}`,
    replacement: "changed\n",
  },
};
const results = (raw: string) => raw.split('"type":"tool_result"').length - 1;

it("remind: a reply mentioning a TODO reminds the model on its next request, and the panel counts it", async () => {
  const app = await rulesApp({
    parent: (raw) =>
      reply({
        type: "text",
        text: raw.includes("Go on") ? "Done" : "Parser fixed. TODO: the empty file case.",
      }),
  });
  try {
    expect(await app.submit("Fix the parser")).toMatchObject({ params: { status: "completed" } });
    expect(app.parentBodies.at(-1)).not.toContain("Record it in the todo list");
    expect(await app.submit("Go on")).toMatchObject({ params: { status: "completed" } });
    expect(app.parentBodies.at(-1)).toContain("Record it in the todo list");
    const panel = await app.command("");
    expect(panel).toContain("todo-mentioned · 1 hit");
    expect(panel).toContain("secret-in-output · 0 hits");
  } finally {
    await app.close();
  }
}, 60000);

it("stop: a reply with a secret-like string ends the turn before anything goes on to the model", async () => {
  const app = await rulesApp({
    parent: () => reply({ type: "text", text: `The key is ${SECRET}` }),
  });
  try {
    expect(await app.submit("What is the key?")).toMatchObject({ params: { status: "completed" } });
    const sent = app.parentBodies.length;
    const stopped = await app.submit("Thanks");
    expect(stopped).toMatchObject({ params: { status: "failed" } });
    expect(app.parentBodies).toHaveLength(sent);
    const panel = await app.command("");
    expect(panel).toContain("secret-in-output · 1 hit");
    expect(panel).toContain('Rule \\"secret-in-output\\" stopped this turn');
    expect(panel).not.toContain(SECRET);
    expect(await app.command("reset")).toContain("Cleared the hit counts");
  } finally {
    await app.close();
  }
}, 60000);

it("hold: an edit outside src/ is refused, the model is told to ask, and the file stays as it was", async () => {
  const script: Script = (raw) =>
    raw.includes("Update the readme") && results(raw) === 0
      ? reply(editReadme)
      : reply({ type: "text", text: "May I change README.md?" });
  const app = await rulesApp({
    parent: script,
    settings: {
      rules: [
        {
          id: "outside-src",
          watch: "tool",
          action: "hold",
          tools: ["edit", "write"],
          outside: ["src/**"],
          message: "Edits outside src/ need the user's say-so.",
        },
      ],
    },
  });
  try {
    write(app.repo.root, "README.md", "hello\n");
    expect(await app.submit("Update the readme")).toMatchObject({
      params: { status: "completed" },
    });
    expect(readFileSync(join(app.repo.root, "README.md"), "utf8")).toBe("hello\n");
    const asked = app.parentBodies.at(-1) ?? "";
    expect(asked).toContain("outside-src");
    expect(asked).toContain("Ask the user for permission");
    expect(await app.command("")).toContain("outside-src · 1 hit");
  } finally {
    await app.close();
  }
}, 60000);

it("stop on a call: the call does not run and the turn ends instead of going on", async () => {
  const app = await rulesApp({
    parent: (raw) => (results(raw) === 0 ? reply(editReadme) : reply({ type: "text", text: "ok" })),
    settings: {
      rules: [
        {
          id: "frozen",
          watch: "tool",
          action: "stop",
          tools: ["edit"],
          message: "README.md is frozen.",
        },
      ],
    },
  });
  try {
    write(app.repo.root, "README.md", "hello\n");
    expect(await app.submit("Update the readme")).not.toMatchObject({
      params: { status: "completed" },
    });
    expect(readFileSync(join(app.repo.root, "README.md"), "utf8")).toBe("hello\n");
    expect(app.parentBodies).toHaveLength(1);
    expect(await app.command("")).toContain("README.md is frozen.");
  } finally {
    await app.close();
  }
}, 60000);

it("invalid settings are named by /rules and block nothing", async () => {
  const app = await rulesApp({
    parent: () => reply({ type: "text", text: `The key is ${SECRET}` }),
    settings: { rules: [{ id: "bad", watch: "text", action: "hold", pattern: "x" }] },
  });
  try {
    expect(await app.submit("Key?")).toMatchObject({ params: { status: "completed" } });
    expect(await app.submit("Again")).toMatchObject({ params: { status: "completed" } });
    expect(await app.command("")).toContain("only a tool rule can hold a call");
  } finally {
    await app.close();
  }
}, 60000);
