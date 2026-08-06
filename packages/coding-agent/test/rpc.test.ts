import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentEvent } from "@synthryn/sypi-agent-core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { RpcClient } from "../src/modes/rpc/rpc-client.ts";

const currentDir = dirname(fileURLToPath(import.meta.url));

type SessionEntry = {
  type: string;
  message?: { role: string; output?: string };
  [key: string]: unknown;
};

function isBashMessage(entry: SessionEntry): boolean {
  return entry.type === "message" && entry.message?.role === "bashExecution";
}

/**
 * End to end over the real RPC transport: these spawn dist/cli.js and bill a
 * live Anthropic key, so they skip unless one is in the environment and never
 * run on the gate. Build the package before running them.
 */
describe.skipIf(!process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_OAUTH_TOKEN)(
  "RPC mode",
  () => {
    let client: RpcClient;
    let sessionDir: string;

    beforeEach(() => {
      sessionDir = mkdtempSync(join(tmpdir(), "sypi-rpc-test-"));
      client = new RpcClient({
        cliPath: join(currentDir, "..", "dist", "cli.js"),
        cwd: join(currentDir, ".."),
        env: { SYPI_CODING_AGENT_DIR: sessionDir },
        provider: "anthropic",
        model: "claude-sonnet-4-5",
      });
    });

    afterEach(async () => {
      await client.stop();
      if (sessionDir && existsSync(sessionDir)) {
        rmSync(sessionDir, { recursive: true });
      }
    });

    function readSessionEntries(): SessionEntry[] {
      const sessionsPath = join(sessionDir, "sessions");
      const cwdSessionDirs = readdirSync(sessionsPath);
      expect(cwdSessionDirs.length).toBeGreaterThan(0);
      const cwdSessionDir = join(sessionsPath, cwdSessionDirs[0]);
      const sessionFiles = readdirSync(cwdSessionDir).filter((f) => f.endsWith(".jsonl"));
      expect(sessionFiles.length).toBe(1);
      return readFileSync(join(cwdSessionDir, sessionFiles[0]), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as SessionEntry);
    }

    /**
     * The session file is appended after the RPC response returns, so every
     * read of it waits on the entry the assertion is about rather than on a
     * duration — a loaded box flushes later than any fixed sleep allows.
     */
    async function waitForSessionEntries(
      predicate: (entries: SessionEntry[]) => boolean,
    ): Promise<SessionEntry[]> {
      return await vi.waitFor(
        () => {
          const entries = readSessionEntries();
          expect(predicate(entries)).toBe(true);
          return entries;
        },
        { timeout: 10000, interval: 25 },
      );
    }

    test("reports the configured model and an idle, empty session", async () => {
      await client.start();
      const state = await client.getState();

      expect(state.model).toBeDefined();
      expect(state.model?.provider).toBe("anthropic");
      expect(state.model?.id).toBe("claude-sonnet-4-5");
      expect(state.isStreaming).toBe(false);
      expect(state.messageCount).toBe(0);
    }, 30000);

    test("persists the prompt and the reply to the session file", async () => {
      await client.start();

      const events = await client.promptAndWait("Reply with just the word 'hello'");

      const messageEndEvents = events.filter((e) => e.type === "message_end");
      expect(messageEndEvents.length).toBeGreaterThanOrEqual(2);

      const entries = await waitForSessionEntries(
        (parsed) => parsed.filter((e) => e.type === "message").length >= 2,
      );

      expect(entries[0].type).toBe("session");

      const messages = entries.filter((e) => e.type === "message");
      const roles = messages.map((m) => m.message?.role);
      expect(roles).toContain("user");
      expect(roles).toContain("assistant");
    }, 90000);

    test("records one compaction entry when compaction is requested by hand", async () => {
      await client.start();

      await client.promptAndWait("Say hello");

      const result = await client.compact();
      expect(result.summary).toBeDefined();
      expect(result.tokensBefore).toBeGreaterThan(0);

      const entries = await waitForSessionEntries((parsed) =>
        parsed.some((e) => e.type === "compaction"),
      );

      const compactionEntries = entries.filter((e) => e.type === "compaction");
      expect(compactionEntries.length).toBe(1);
      expect(compactionEntries[0].summary).toBeDefined();
    }, 120000);

    test("runs a bash command and reports its output and exit code", async () => {
      await client.start();

      const result = await client.bash("echo hello");
      expect(result.output.trim()).toBe("hello");
      expect(result.exitCode).toBe(0);
      expect(result.cancelled).toBe(false);
    }, 30000);

    test("appends a bash execution to the session as its own message", async () => {
      await client.start();

      // A session file only exists once the first assistant message lands.
      await client.promptAndWait("Say hi");

      const uniqueValue = `test-${Date.now()}`;
      await client.bash(`echo ${uniqueValue}`);

      const entries = await waitForSessionEntries((parsed) => parsed.some(isBashMessage));

      const bashMessages = entries.filter(isBashMessage);
      expect(bashMessages.length).toBe(1);
      expect(bashMessages[0].message?.output).toContain(uniqueValue);
    }, 90000);

    test("puts bash output where the model can read it back", async () => {
      await client.start();

      const uniqueValue = `unique-${Date.now()}`;
      await client.bash(`echo ${uniqueValue}`);

      const events = await client.promptAndWait(
        "What was the exact output of the echo command I just ran? Reply with just the value, nothing else.",
      );

      const messageEndEvents = events.filter((e) => e.type === "message_end") as AgentEvent[];
      const assistantMessage = messageEndEvents.find(
        (e): e is Extract<AgentEvent, { type: "message_end" }> =>
          e.type === "message_end" && e.message?.role === "assistant",
      );
      if (!assistantMessage || assistantMessage.type !== "message_end") {
        throw new Error("expected an assistant message_end event");
      }
      const message = assistantMessage.message;
      if (message.role !== "assistant") {
        throw new Error("expected an assistant message_end event");
      }

      const textContent = message.content.find((c) => c.type === "text");
      expect(textContent?.text).toContain(uniqueValue);
    }, 90000);

    test("keeps a thinking level set over RPC visible in the reported state", async () => {
      await client.start();

      await client.setThinkingLevel("high");

      const state = await client.getState();
      expect(state.thinkingLevel).toBe("high");
    }, 30000);

    test("moves off the current thinking level when asked to cycle", async () => {
      await client.start();

      const initialState = await client.getState();
      const initialLevel = initialState.thinkingLevel;

      const result = await client.cycleThinkingLevel();
      if (!result) {
        throw new Error("expected a cycling result");
      }
      expect(result.level).not.toBe(initialLevel);

      const newState = await client.getState();
      expect(newState.thinkingLevel).toBe(result.level);
    }, 30000);

    test("never reports or cycles onto a thinking level outside the advertised set", async () => {
      await client.start();

      const levels = await client.getAvailableThinkingLevels();
      expect(levels.length).toBeGreaterThan(0);

      // The current level reported by get_state must be in the available list
      const state = await client.getState();
      expect(levels).toContain(state.thinkingLevel);

      // cycle_thinking_level must only ever land on levels from get_available_thinking_levels
      const initialLevel = state.thinkingLevel;
      const cycled = await client.cycleThinkingLevel();
      if (!cycled) {
        throw new Error("expected a cycling result");
      }
      expect(levels).toContain(cycled.level);
      // distinct cycle step (unless only one level)
      expect(levels.length === 1 || cycled.level !== initialLevel).toBe(true);
    }, 30000);

    test("advertises every model with the fields a client needs to pick one", async () => {
      await client.start();

      const models = await client.getAvailableModels();
      expect(models.length).toBeGreaterThan(0);

      for (const model of models) {
        expect(model.provider).toBeDefined();
        expect(model.id).toBeDefined();
        expect(model.contextWindow).toBeGreaterThan(0);
        expect(typeof model.reasoning).toBe("boolean");
      }
    }, 30000);

    test("counts the user and assistant messages of the live session in its stats", async () => {
      await client.start();

      await client.promptAndWait("Hello");

      const stats = await client.getSessionStats();
      expect(stats.sessionFile).toBeDefined();
      expect(stats.sessionId).toBeDefined();
      expect(stats.userMessages).toBeGreaterThanOrEqual(1);
      expect(stats.assistantMessages).toBeGreaterThanOrEqual(1);
    }, 90000);

    test("clears the message count when a new session starts", async () => {
      await client.start();

      await client.promptAndWait("Hello");

      let state = await client.getState();
      expect(state.messageCount).toBeGreaterThan(0);

      await client.newSession();

      state = await client.getState();
      expect(state.messageCount).toBe(0);
    }, 90000);

    test("writes an HTML export to the path it reports", async () => {
      await client.start();

      await client.promptAndWait("Hello");

      const result = await client.exportHtml();
      expect(result.path).toBeDefined();
      expect(result.path.endsWith(".html")).toBe(true);
      expect(existsSync(result.path)).toBe(true);
    }, 90000);

    test("has no last assistant text until an assistant has replied", async () => {
      await client.start();

      let text = await client.getLastAssistantText();
      expect(text).toBeUndefined();

      await client.promptAndWait("Reply with just: test123");

      text = await client.getLastAssistantText();
      expect(text).toContain("test123");
    }, 90000);

    test("returns only entries after the since cursor, and rejects an unknown one", async () => {
      await client.start();

      await client.promptAndWait("Reply with just 'ok'");

      const { entries, leafId } = await client.getEntries();
      expect(entries.length).toBeGreaterThanOrEqual(2);
      for (const entry of entries) {
        expect(entry.id).toBeDefined();
      }
      expect(leafId).toBe(entries[entries.length - 1].id);

      const since = await client.getEntries(entries[0].id);
      expect(since.entries.map((e) => e.id)).toEqual(entries.slice(1).map((e) => e.id));
      expect(since.leafId).toBe(leafId);

      await expect(client.getEntries("nonexistent-id")).rejects.toThrow("Entry not found");
    }, 90000);

    test("returns a tree whose single chain matches the flat entry list", async () => {
      await client.start();

      await client.promptAndWait("Reply with just 'ok'");

      const { entries, leafId } = await client.getEntries();
      const { tree, leafId: treeLeafId } = await client.getTree();
      expect(treeLeafId).toBe(leafId);

      expect(tree.length).toBe(1);
      const chainIds: string[] = [];
      let nodes = tree;
      while (nodes.length === 1) {
        chainIds.push(nodes[0].entry.id);
        nodes = nodes[0].children;
      }
      expect(nodes.length).toBe(0);
      expect(chainIds).toEqual(entries.map((e) => e.id));
    }, 90000);

    test("retains pre-compaction entries in get_entries, in the same order", async () => {
      await client.start();

      await client.promptAndWait("Reply with just 'ok'");
      const before = await client.getEntries();

      await client.compact();

      const after = await client.getEntries();
      expect(after.entries.slice(0, before.entries.length).map((e) => e.id)).toEqual(
        before.entries.map((e) => e.id),
      );
      expect(after.entries.some((e) => e.type === "compaction")).toBe(true);
    }, 120000);

    test("records a session name in the state and in the session file", async () => {
      await client.start();

      let state = await client.getState();
      expect(state.sessionName).toBeUndefined();

      // A session file only exists once the first assistant message lands.
      await client.promptAndWait("Reply with just 'ok'");

      await client.setSessionName("my-test-session");

      state = await client.getState();
      expect(state.sessionName).toBe("my-test-session");

      const entries = await waitForSessionEntries((parsed) =>
        parsed.some((e) => e.type === "session_info"),
      );

      const sessionInfoEntries = entries.filter((e) => e.type === "session_info");
      expect(sessionInfoEntries.length).toBe(1);
      expect(sessionInfoEntries[0].name).toBe("my-test-session");
    }, 60000);
  },
);
