import { complete, fauxAssistantMessage, registerFauxProvider } from "@synthryn/sypi-ai/compat";
import type { Context } from "@synthryn/sypi-ai";
import { describe, expect, it } from "vitest";
import {
  appendSideRequest,
  createLiveSideRequestPrefix,
  createProviderCacheStateReceipt,
  createSideRequestId,
} from "../src/core/side-request.ts";

describe("cache-safe side request", () => {
  it("captures an immutable exact provider prefix", () => {
    const registration = registerFauxProvider();
    try {
      const liveTool = {
        name: "read",
        description: "read data",
        parameters: { type: "object" },
        prepareArguments: (args: unknown) => args,
        execute: async () => ({ content: [], details: undefined }),
      };
      const context: Context = {
        systemPrompt: "live system",
        messages: [{ role: "user", content: "original", timestamp: 1 }],
        tools: [liveTool],
      };
      const prefix = createLiveSideRequestPrefix(registration.getModel(), context, {
        providerCacheKey: "main-session",
        cacheRetention: "short",
        transport: "sse",
      });
      if (prefix === undefined) throw new Error("expected live prefix");

      context.messages[0] = { role: "user", content: "changed", timestamp: 2 };
      expect(prefix.context.messages[0]).toMatchObject({ content: "original" });
      expect(prefix.identity).toMatchObject({
        algorithm: "sha256",
        digest: expect.stringMatching(/^[a-f0-9]{64}$/u),
      });
      expect(Object.isFrozen(prefix)).toBe(true);
      expect(Object.isFrozen(prefix.context)).toBe(true);
      expect(Object.isFrozen(prefix.context.tools?.[0]?.parameters)).toBe(true);
      expect(prefix.context.tools?.[0]).toEqual({
        name: "read",
        description: "read data",
        parameters: { type: "object" },
      });
    } finally {
      registration.unregister();
    }
  });

  it("measures provider cache reuse against the same uncached side context", async () => {
    const registration = registerFauxProvider();
    try {
      registration.setResponses([
        fauxAssistantMessage("warm"),
        fauxAssistantMessage("cached"),
        fauxAssistantMessage("uncached"),
      ]);
      const liveContext: Context = {
        systemPrompt: "stable-prefix ".repeat(600),
        messages: [{ role: "user", content: "main request", timestamp: 1 }],
      };
      const main = await complete(registration.getModel(), liveContext, {
        sessionId: "main-session",
        cacheRetention: "short",
      });
      const prefix = createLiveSideRequestPrefix(registration.getModel(), liveContext, {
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

      const cached = await complete(registration.getModel(), sideContext, {
        sessionId: prefix.providerCacheKey,
        cacheRetention: prefix.cacheRetention,
      });
      const uncached = await complete(registration.getModel(), sideContext, {
        sessionId: "comparison-session",
        cacheRetention: prefix.cacheRetention,
      });
      const measuredInputDelta = uncached.usage.input - cached.usage.input;
      const receipt = createProviderCacheStateReceipt(
        prefix.identity,
        createSideRequestId(prefix.identity, 1),
        cached.usage,
      );

      expect(main.usage.cacheWrite).toBeGreaterThan(0);
      expect(cached.usage.cacheRead).toBeGreaterThan(0);
      expect(measuredInputDelta).toBeGreaterThan(0);
      expect(receipt).toMatchObject({
        state: "partial",
        cacheRead: cached.usage.cacheRead,
        cacheWrite: cached.usage.cacheWrite,
        uncachedInput: cached.usage.input,
      });
      expect(Object.isFrozen(receipt)).toBe(true);
      expect(Object.isFrozen(receipt.prefix)).toBe(true);
    } finally {
      registration.unregister();
    }
  });

  it("refuses a cache-safe handle without provider affinity", () => {
    const registration = registerFauxProvider();
    try {
      expect(
        createLiveSideRequestPrefix(
          registration.getModel(),
          { messages: [] },
          {
            providerCacheKey: undefined,
            cacheRetention: "short",
            transport: undefined,
          },
        ),
      ).toBeUndefined();
      expect(
        createLiveSideRequestPrefix(
          registration.getModel(),
          { messages: [] },
          {
            providerCacheKey: "main-session",
            cacheRetention: "none",
            transport: undefined,
          },
        ),
      ).toBeUndefined();
    } finally {
      registration.unregister();
    }
  });
});
