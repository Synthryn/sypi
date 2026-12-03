import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { httpRevisionFixture } from "../../../fixtures/mcp-revisions.mjs";
import {
  cleanMcpInstructions,
  MAX_MCP_INSTRUCTION_BYTES,
} from "../../../../packages/runtime/src/mcp/instructions.ts";
import { McpConnectionRuntime } from "../../../../packages/runtime/src/mcp/connection-runtime.ts";
import {
  McpSettingsStore,
  resolveEffectiveMcpSettings,
} from "../../../../packages/runtime/src/mcp/settings.ts";

async function connected(version: string, instructions: string | undefined) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-mcp-notes-"));
  const workspace = join(root, "workspace");
  mkdirSync(workspace, { mode: 0o700 });
  const peer = await httpRevisionFixture(
    version,
    instructions === undefined ? {} : { instructions },
  );
  const settings = new McpSettingsStore({
    rootDirectory: join(root, "state"),
    workspaceDirectory: workspace,
  });
  settings.set({ scope: "profile", workspaceIdentity: workspace, profileId: "p" }, 0, {
    id: "peer",
    name: "Peer",
    enabled: true,
    transport: { kind: "remote", url: peer.endpoint, protocolVersion: version },
  });
  const runtime = new McpConnectionRuntime({
    workspaceIdentity: workspace,
    settings: (id) => resolveEffectiveMcpSettings(settings.read(), workspace, id),
    launch: () => Promise.reject(new Error("no launch")),
  });
  await runtime.connect("p", "peer", new AbortController().signal);
  return {
    runtime,
    close: async () => {
      await runtime.close();
      await peer.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

it.each(["2025-11-25", "2026-07-28"])(
  "a connected %s server's notes are labelled with its name, and none are made up when it sent none",
  async (version) => {
    const withNotes = await connected(version, "Prefer the search tool.\u0000\u001b[31m");
    try {
      const block = withNotes.runtime.instructions("p");
      expect(block).toContain("untrusted");
      expect(block).toContain('"server": "peer"');
      expect(block).toContain("Prefer the search tool.[31m");
      expect(block).not.toContain("\u001b");
      expect(withNotes.runtime.instructions("another-profile")).toBe("");
    } finally {
      await withNotes.close();
    }
    const silent = await connected(version, undefined);
    try {
      expect(silent.runtime.instructions("p")).toBe("");
    } finally {
      await silent.close();
    }
  },
);

it("notes are cut to a fixed size on a character boundary, and empty notes count as none", () => {
  const long = cleanMcpInstructions("é".repeat(MAX_MCP_INSTRUCTION_BYTES));
  expect(Buffer.byteLength(long ?? "")).toBeLessThanOrEqual(MAX_MCP_INSTRUCTION_BYTES);
  expect(long).toBe("é".repeat(MAX_MCP_INSTRUCTION_BYTES / 2));
  expect(cleanMcpInstructions("short")).toBe("short");
  expect(cleanMcpInstructions(" \u0007 ")).toBeUndefined();
  expect(cleanMcpInstructions(42)).toBeUndefined();
});
