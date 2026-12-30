import { describe, expect, it } from "vitest";
import { Narration } from "../../../../../apps/sypi/src/features/linear/index.tsx";
import type { ClientStore } from "../../../../../apps/sypi/src/state/client-store.ts";
import { eventually } from "../../../../helpers/eventually.ts";
import { mountFeature } from "../testing.tsx";

const rows = Array.from({ length: 25 }, (_, at) => `+row ${at + 1}`).join("\n");

/** A session waiting on one long file change. */
const waiting = {
  activeSessionId: "s",
  entities: {
    sessions: { s: { messageIds: [], runIds: [] } },
    asks: {},
    approvals: {
      a: {
        id: "a",
        sessionId: "s",
        prompt: "Change a file",
        status: "pending",
        detail: {
          tool: "create",
          arguments: "path: f",
          scope: "",
          diff: {
            patch: `--- f\n+++ f\n@@ -1,0 +1,25 @@\n${rows}`,
            added: 25,
            removed: 0,
            truncated: false,
          },
        },
      },
    },
  },
};

describe("linear mode and a long change", () => {
  it("reads the rest when its button is pressed, then takes the button away", async () => {
    const client = {
      get: () => waiting,
      subscribe: () => () => undefined,
    } as unknown as ClientStore;
    const { view } = await mountFeature(
      {
        id: "narration",
        install: ({ slots, config }) => {
          slots.register({
            slot: "palette",
            owner: "narration",
            op: { kind: "add" },
            render: () => <Narration client={client} config={config} answered={() => undefined} />,
          });
          return () => undefined;
        },
      },
      ["palette"],
      { columns: 200, rows: 80 },
    );
    const button = await eventually(() =>
      view.getByRole("button", { name: "Hear more of the change" }),
    );
    expect(view.queryByText(/row 25/u)).toBeNull();
    await view.user.press(button);
    await eventually(() => view.getByText(/row 25/u));
    expect(view.queryByRole("button", { name: "Hear more of the change" })).toBeNull();
  });
});
