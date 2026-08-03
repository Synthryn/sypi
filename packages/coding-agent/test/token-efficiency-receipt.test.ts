import { complete, fauxAssistantMessage, registerFauxProvider } from "@synthryn/sypi-ai/compat";
import type { Context } from "@synthryn/sypi-ai";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  appendSideRequest,
  createLiveSideRequestPrefix,
  createProviderCacheStateReceipt,
  createSideRequestId,
} from "../src/core/side-request.ts";
import {
  condenseOversizedToolResult,
  createToolResultVirtualReadResolver,
  estimateToolResultTokens,
  toolResultTruncationNote,
  ToolResultStateStore,
} from "../src/core/tool-results.ts";

describe("token-efficiency receipt", () => {
  it("keeps main prefix reusable after a side request with a measured input delta", async () => {
    const registration = registerFauxProvider();
    try {
      registration.setResponses([
        fauxAssistantMessage("warm"),
        fauxAssistantMessage("cached side"),
        fauxAssistantMessage("uncached side"),
        fauxAssistantMessage("main continuation"),
      ]);
      const liveContext: Context = {
        systemPrompt: "stable-prefix ".repeat(600),
        messages: [{ role: "user", content: "main request", timestamp: 1 }],
      };
      const model = registration.getModel();
      const main = await complete(model, liveContext, {
        sessionId: "main-session",
        cacheRetention: "short",
      });
      const prefix = createLiveSideRequestPrefix(model, liveContext, {
        providerCacheKey: "main-session",
        cacheRetention: "short",
        transport: undefined,
      });
      if (prefix === undefined) throw new Error("expected live prefix");
      const sideContext = appendSideRequest(prefix, {
        prompt: "side question",
        system: undefined,
        timestamp: 2,
      });
      const cached = await complete(model, sideContext, {
        sessionId: prefix.providerCacheKey,
        cacheRetention: prefix.cacheRetention,
      });
      const uncached = await complete(model, sideContext, {
        sessionId: "comparison-session",
        cacheRetention: prefix.cacheRetention,
      });
      const continued = await complete(
        model,
        {
          ...liveContext,
          messages: [
            ...liveContext.messages,
            { role: "user", content: "continue main", timestamp: 3 },
          ],
        },
        { sessionId: "main-session", cacheRetention: "short" },
      );
      const measuredInputDelta = uncached.usage.input - cached.usage.input;
      const receipt = createProviderCacheStateReceipt(
        prefix.identity,
        createSideRequestId(prefix.identity, 1),
        cached.usage,
      );

      expect(main.usage.cacheWrite).toBeGreaterThan(0);
      expect(measuredInputDelta).toBe(2_107);
      expect(continued.usage.cacheRead).toBeGreaterThan(0);
      expect(receipt).toMatchObject({
        prefix: prefix.identity,
        state: "partial",
        cacheRead: cached.usage.cacheRead,
        cacheWrite: cached.usage.cacheWrite,
        uncachedInput: cached.usage.input,
      });
    } finally {
      registration.unregister();
    }
  });

  it("measures virtual paging and exact recovery selectors", () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-token-receipt-"));
    try {
      const agentDir = join(root, "state");
      const cwd = join(root, "project");
      mkdirSync(join(cwd, ".sypi"), { recursive: true });
      writeFileSync(
        join(cwd, ".sypi", "profile.json"),
        JSON.stringify({ toolresult: { virtualRead: true } }),
      );
      const virtualSource = Array.from(
        { length: 405 },
        (_unused, index) => `line ${index + 1}`,
      ).join("\n");
      const virtualPath = new ToolResultStateStore(agentDir).write(virtualSource);
      if (virtualPath === undefined) throw new Error("expected virtual result");
      const resolver = createToolResultVirtualReadResolver({ cwd, agentDir, projectTrusted: true });
      if (resolver === undefined) throw new Error("expected trusted resolver");
      const virtual = resolver({
        path: `sypi://toolresult/${basename(virtualPath, ".txt")}`,
        offset: undefined,
        limit: undefined,
      });
      if (virtual?.kind !== "text") throw new Error("expected virtual page");

      const recoveredSource = Array.from(
        { length: 2_000 },
        (_unused, index) => `line ${index + 1}`,
      ).join("\n");
      const condensed = condenseOversizedToolResult("bash", recoveredSource);
      if (condensed === undefined) throw new Error("expected condensed result");
      const recovered = `${condensed.text}\n${toolResultTruncationNote(
        recoveredSource,
        condensed.text,
        condensed.notes,
        "/tmp/result",
      )}`;

      expect(estimateToolResultTokens(virtualSource) - estimateToolResultTokens(virtual.text)).toBe(
        442,
      );
      expect(virtual.text).toContain("re-read sypi://toolresult/");
      expect(estimateToolResultTokens(recoveredSource) - estimateToolResultTokens(recovered)).toBe(
        4_552,
      );
      expect(recovered).toContain("full output: /tmp/result");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
