import { describe, expect, it, vi } from "vitest";
import { createEventBus } from "../src/core/event-bus.ts";

describe("event bus error capture", () => {
  it("reports synchronous handler errors without throwing from emit", () => {
    const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      const eventBus = createEventBus();
      eventBus.on("sync", () => {
        throw new Error("sync failure");
      });

      expect(() => eventBus.emit("sync", undefined)).not.toThrow();
      expect(write).toHaveBeenCalledWith("Event handler error (sync): Error: sync failure\n");
    } finally {
      write.mockRestore();
    }
  });

  it("reports asynchronous handler errors", async () => {
    const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      const eventBus = createEventBus();
      eventBus.on("async", async () => {
        throw new Error("async failure");
      });

      eventBus.emit("async", undefined);

      await vi.waitFor(() =>
        expect(write).toHaveBeenCalledWith("Event handler error (async): Error: async failure\n"),
      );
    } finally {
      write.mockRestore();
    }
  });
});
