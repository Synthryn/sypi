import { expect, it } from "vitest";
import {
  compactProviderRequest,
  ContextBlockedError,
} from "../../../../packages/runtime/src/context/compaction.ts";

const run = (provider: string, grown: number) =>
  compactProviderRequest({
    journal: { stampProviderRequest: () => Promise.resolve(undefined) } as never,
    admitted: {
      admission: {
        profile: { profile: { sections: { context: { values: { maxRequestBytes: 5000 } } } } },
      },
    } as never,
    context: {
      cut: { identity: { sessionId: "s" }, records: [] } as never,
      project: () => Promise.reject(new Error("no compaction expected")),
      // Finalizing reruns the transforms and image delivery, which can grow the body.
      finalize: () => Promise.resolve({ fields: { text: "y".repeat(grown) }, contributors: [] }),
    },
    provider,
    model: "m",
    body: { text: "x" },
    apiKey: "",
    outputReserve: 100,
    summarize: () => Promise.reject(new Error("no summary expected")),
  });

it("a final Messages body that outgrew the byte limit after preparation is refused", async () => {
  await expect(run("messages", 6000)).rejects.toBeInstanceOf(ContextBlockedError);
});

it("counts the model and stream fields the provider adds on the wire", async () => {
  // 4990 bytes of text plus its key alone fit; the added fields push the sent body over.
  await expect(run("messages", 4980)).rejects.toBeInstanceOf(ContextBlockedError);
  await expect(run("messages", 4900)).resolves.toMatchObject({ body: { text: "y".repeat(4900) } });
});

it("other request formats have no byte limit", async () => {
  await expect(run("responses", 6000)).resolves.toBeDefined();
});
