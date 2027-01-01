import { describe, expect, it, vi } from "vitest";
import { announce } from "../../../../../apps/sypi/src/features/linear/announce.ts";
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
            render: () => (
              <Narration client={client} config={config} slots={slots} answered={() => undefined} />
            ),
          });
          return () => undefined;
        },
      },
      ["palette"],
      { columns: 200, rows: 80 },
    );
    // The greeting comes a moment later and moves the button, so a press before it could miss.
    await eventually(() => view.getByText(/Type a message/u));
    const button = await eventually(() =>
      view.getByRole("button", { name: "Hear more of the change" }),
    );
    expect(view.queryByText(/row 25/u)).toBeNull();
    await view.user.press(button);
    await eventually(() => view.getByText(/row 25/u));
    expect(view.queryByRole("button", { name: "Hear more of the change" })).toBeNull();
    // A narration left mounted would take the next test's announcements.
    await view.unmount();
  });
});

describe("linear mode while a page covers the message box", () => {
  it("says what the page has to say, and greets only once the box is there", async () => {
    const answered = vi.fn<() => void>();
    const close = vi.fn<() => void>();
    const idle = {
      get: () => ({ activeSessionId: undefined }),
      subscribe: () => () => undefined,
    } as unknown as ClientStore;
    const { view } = await mountFeature(
      {
        id: "narration",
        install: ({ slots, config }) => {
          const page = slots.register({
            slot: "takeover",
            owner: "setup",
            op: { kind: "add" },
            render: () => <span>setup</span>,
          });
          close.mockImplementation(() => {
            if (page.ok) page.registration.dispose();
          });
          slots.register({
            slot: "palette",
            owner: "narration",
            op: { kind: "add" },
            render: () => (
              <Narration client={idle} config={config} slots={slots} answered={answered} />
            ),
          });
          return () => undefined;
        },
      },
      ["palette"],
      { columns: 200, rows: 40 },
    );
    announce("Welcome to SyPi. Press Enter: Get started.");
    await eventually(() => view.getByText(/Press Enter: Get started/u));
    expect(view.queryByText(/Type a message/u)).toBeNull();
    close();
    await eventually(() => view.getByText(/Type a message/u));
    await view.unmount();
  });
});
