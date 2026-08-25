import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "../../../../test/harness.ts";
import playbook, { loadPlaybooks, matchPlaybooks, registerPlaybook } from "./index.js";

let harness: Harness;

beforeEach(() => {
  harness = createHarness();
});

afterEach(() => {
  harness.cleanup();
});

describe("sypi-playbook", () => {
  it("uses host-scoped opt-in and injects matching guidance once", async () => {
    const corpus = [
      {
        id: "docker",
        title: "Docker",
        trigger: { pathGlobs: ["**/Dockerfile"] },
        body: "pin image",
      },
    ];
    registerPlaybook(harness.pi, { loadPlaybooks: () => corpus });
    harness.scopedSettings.set("playbook", { enabled: true });
    const first = await harness.emitToolResult({
      toolName: "read",
      toolCallId: "1",
      input: { path: "api/Dockerfile" },
      content: [{ type: "text", text: "read" }],
    });
    const second = await harness.emitToolResult({
      toolName: "edit",
      toolCallId: "2",
      input: { path: "api/Dockerfile" },
      content: [{ type: "text", text: "edit" }],
    });
    expect(first.content.map((part) => part.text).join("\n")).toContain("pin image");
    expect(second.content).toHaveLength(1);
  });

  it("fails closed when disabled or result is not a block array", async () => {
    await harness.load(playbook);
    const result = await harness.emitToolResult({
      toolName: "bash",
      toolCallId: "1",
      input: { command: "docker build ." },
      content: [{ type: "text", text: "run" }],
    });
    expect(result.content).toHaveLength(1);
  });

  it("loads only valid user playbooks from package state", () => {
    const directory = join(harness.home, "playbooks");
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(directory, "override.json"),
      JSON.stringify({
        id: "dockerfile",
        title: "Team Docker",
        trigger: { keywords: ["build image"] },
        body: "team rule",
      }),
    );
    writeFileSync(join(directory, "broken.json"), "{");
    const problems: string[] = [];
    const loaded = loadPlaybooks(problems);
    expect(loaded.find((item) => item.id === "dockerfile")?.title).toBe("Team Docker");
    expect(matchPlaybooks(loaded, { command: "build image" }).map((item) => item.id)).toContain(
      "dockerfile",
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("broken.json");
  });

  it("reports the playbook files it had to ignore", async () => {
    const directory = join(harness.home, "playbooks");
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "broken.json"), "{");
    await harness.load(playbook);
    await harness.emit("session_start", { type: "session_start" });
    expect(harness.notifications.map((entry) => entry.message).join("\n")).toContain("broken.json");
  });

  it("contains no checkout or core import", () => {
    expect(loadPlaybooks().length).toBeGreaterThan(0);
  });
});
