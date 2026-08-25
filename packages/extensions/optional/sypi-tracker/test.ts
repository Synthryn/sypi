import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "../../../../test/harness.ts";
import {
  ghSearchArgs,
  normalizeIssueId,
  readTrackerConfig,
  renderIssueList,
  setup,
  trackerExec,
} from "./index.js";

let harness: Harness;
let previousPath: string | undefined;
type TrackerSetupOptions = NonNullable<Parameters<typeof setup>[1]>;

beforeEach(() => {
  harness = createHarness();
  previousPath = process.env.PATH;
});

afterEach(() => {
  if (previousPath === undefined) delete process.env.PATH;
  else process.env.PATH = previousPath;
  harness.cleanup();
});

function setupTracker(registration: unknown, exec?: TrackerSetupOptions["exec"]): void {
  const pi = Object.assign({}, harness.pi, {
    readRegistrationScopedSettings: (name: string): unknown =>
      name === "tracker" ? registration : undefined,
  });
  setup(pi, exec === undefined ? undefined : { exec });
}

describe("sypi-tracker", () => {
  it("registers only honest read operations from registration scoped settings", async () => {
    setupTracker({ readOnly: true });
    const definition = harness.tools.get("tracker");
    if (!definition) throw new Error("tracker tool was not registered");
    const op = (
      definition.parameters as {
        properties: { op: { anyOf: Array<{ const: string }> } };
      }
    ).properties.op;
    expect(op.anyOf.map((entry) => entry.const)).toEqual(["search", "get_issue"]);
    expect(readTrackerConfig(harness.ctx)).toEqual({ backend: "github", repo: "", readOnly: true });
  });

  it("keeps schema narrowed after live settings widen and rejects writes", async () => {
    harness.scopedSettings.set("tracker", { readOnly: false, repo: "acme/widgets" });
    const seen: string[][] = [];
    setupTracker({ readOnly: true }, async (command, args) => {
      seen.push([command, ...args]);
      return { stdout: "", stderr: "", code: 0 };
    });
    const result = await harness.callTool("tracker", { op: "create_issue", title: "never" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("read-only");
    expect(seen).toEqual([]);
  });

  it("uses live scoped repo settings and compact GitHub rows", async () => {
    harness.scopedSettings.set("tracker", { repo: "acme/widgets" });
    const calls: string[][] = [];
    setupTracker({}, async (command, args) => {
      calls.push([command, ...args]);
      return {
        stdout: JSON.stringify([
          { number: 9, title: "fix tracker", state: "OPEN", labels: [], assignees: [] },
        ]),
        stderr: "",
        code: 0,
      };
    });
    const result = await harness.callTool("tracker", { op: "search", query: "fix" });
    expect(result.content[0]?.text).toContain("#9  [open]  fix tracker");
    expect(calls).toEqual([["gh", ...ghSearchArgs("fix", 10, "acme/widgets")]]);
    expect(normalizeIssueId("#9")).toBe("9");
    expect(renderIssueList("[]")).toBe("no matching issues");
  });

  it("runs a hermetic fake gh through host execution", async () => {
    const bin = join(harness.home, "bin");
    mkdirSync(bin, { recursive: true });
    const fake = join(bin, "gh");
    writeFileSync(
      fake,
      '#!/usr/bin/env node\nprocess.stdout.write("[{\\"number\\":7,\\"title\\":\\"fake gh\\",\\"state\\":\\"OPEN\\",\\"labels\\":[],\\"assignees\\":[]}]");\n',
      "utf8",
    );
    chmodSync(fake, 0o755);
    process.env.PATH = `${bin}:${previousPath ?? ""}`;
    setupTracker({}, trackerExec(harness.pi));
    const result = await harness.callTool("tracker", { op: "search", query: "fake" });
    expect(result.isError).not.toBe(true);
    expect(result.content[0]?.text).toContain("#7  [open]  fake gh");
  });

  it("has no checkout or core import", () => {
    const source = readFileSync(new URL("./index.js", import.meta.url), "utf8");
    expect(source).toContain("readRegistrationScopedSettings");
    expect(source).not.toContain("../../");
  });
});
