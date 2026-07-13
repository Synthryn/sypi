import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "../../test/harness.ts";
import extension from "./index.ts";

const DEMO_SKILL = `---
name: demo
description: a demo skill
---
Do the demo steps.
`;

function writeSkill(dir: string, content: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), content);
}

describe("jardopi-skills", () => {
  let h: Harness;

  beforeEach(async () => {
    h = createHarness();
    writeSkill(join(h.home, "jardopi", "skills", "demo"), DEMO_SKILL);
    await h.load(extension);
  });

  it("op:list shows each skill's name and description", async () => {
    const result = await h.callTool("skill", { op: "list" });
    expect(result.isError).not.toBe(true);
    expect(result.content[0]?.text).toContain("demo");
    expect(result.content[0]?.text).toContain("a demo skill");
  });

  it("op:load returns the skill's markdown body", async () => {
    const result = await h.callTool("skill", { op: "load", name: "demo" });
    expect(result.isError).not.toBe(true);
    expect(result.content[0]?.text).toContain("Do the demo steps.");
  });

  it("op:run activates the skill; context injects its body once", async () => {
    // Inactive skills inject nothing.
    const idle = await h.emit("context", {
      type: "context",
      messages: [{ role: "user", content: "task", timestamp: 1 }],
    });
    expect(idle[0]).toBeUndefined();

    const run = await h.callTool("skill", { op: "run", name: "demo" });
    expect(run.content[0]?.text).toContain("Do the demo steps.");

    const [result] = (await h.emit("context", {
      type: "context",
      messages: [{ role: "user", content: "task", timestamp: 1 }],
    })) as Array<{ messages: Array<{ role: string; content: string }> } | undefined>;
    expect(result?.messages[0]?.content).toContain("Do the demo steps.");

    // Dedup: a second pass with the injected message present returns undefined.
    const second = await h.emit("context", {
      type: "context",
      messages: result?.messages ?? [],
    });
    expect(second[0]).toBeUndefined();
  });

  it("project .pi/jardopi/skills overrides a user skill of the same name", async () => {
    writeSkill(
      join(h.cwd, ".pi", "jardopi", "skills", "demo"),
      "---\nname: demo\ndescription: project demo\n---\nDo the project steps.\n",
    );
    const result = await h.callTool("skill", { op: "load", name: "demo" });
    expect(result.content[0]?.text).toContain("Do the project steps.");
    expect(result.content[0]?.text).not.toContain("Do the demo steps.");
  });

  it("frontmatter-less SKILL.md defaults name to the folder name", async () => {
    writeSkill(join(h.home, "jardopi", "skills", "bare"), "Just body text.\n");
    const list = await h.callTool("skill", { op: "list" });
    expect(list.content[0]?.text).toContain("bare");
    const load = await h.callTool("skill", { op: "load", name: "bare" });
    expect(load.content[0]?.text).toContain("Just body text.");
  });

  it("errors on missing or unknown skill names", async () => {
    const missing = await h.callTool("skill", { op: "load" });
    expect(missing.isError).toBe(true);
    const unknown = await h.callTool("skill", { op: "run", name: "nope" });
    expect(unknown.isError).toBe(true);
  });
});
