import { describe, expect, it } from "vitest";
import { createTurnMeta } from "../../../../../apps/sypi/src/features/transcript/turn-meta.ts";
import type {
  Receipt,
  SavedRequestPage,
} from "../../../../../apps/sypi/src/runtime/saved-requests.ts";
import type { AppStore } from "../../../../../apps/sypi/src/state/app-state.ts";
import { createClientStore } from "../../../../../apps/sypi/src/state/client-store.ts";
import { eventually } from "../../../../helpers/eventually.ts";

describe("hydrating a long saved session", () => {
  it("never has more receipt reads open than the connection takes", async () => {
    const turns = Array.from({ length: 200 }, (_, n) => `r${n}`);
    const client = createClientStore();
    let open = 0;
    let most = 0;
    let read = 0;
    const meta = createTurnMeta({
      client,
      app: { get: () => ({}), subscribe: () => () => {} } as unknown as AppStore,
      requests: () => async () =>
        ({
          requests: turns.map((submissionId, n) => ({
            submissionId,
            sequence: String(n),
            state: "completed",
          })),
          cursor: undefined,
        }) as unknown as SavedRequestPage,
      receipt: () => async (): Promise<Receipt> => {
        most = Math.max(most, ++open);
        await new Promise((done) => setTimeout(done, 0));
        open -= 1;
        read += 1;
        throw new Error("no receipt");
      },
    });
    client.switchSession("s1");
    client.push({ type: "session.opened", sessionId: "s1", seq: 1, title: "t" });
    client.flush();
    client.setHistory(
      "s1",
      turns.flatMap((id) => [
        { id: `user-${id}`, role: "user" as const, text: "q" },
        { id: `assistant-${id}`, role: "assistant" as const, text: "a" },
      ]),
    );
    await eventually(() => expect(read).toBeGreaterThanOrEqual(turns.length));
    expect(most).toBeLessThanOrEqual(64);
    meta.dispose();
  });
});
