import { describe, expect, it, vi } from "vitest";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import { sessionTitles } from "../../../../apps/sypi/src/runtime/session-titles.ts";
import type { LibraryControl, LibrarySession } from "../../../../apps/sypi/src/runtime/control.ts";
import { eventually } from "../../../helpers/eventually.ts";

const row = (title: string | null): LibrarySession => ({
  id: "s1",
  title,
  pinned: false,
  archived: false,
  profileId: "p",
  sequence: "1",
  revision: "1",
});

describe("the session's own title", () => {
  it("is the catalogue's, looked up once, and follows a rename made through the library", async () => {
    const client = createClientStore({ schedule: () => () => undefined });
    client.push({ type: "session.opened", sessionId: "s1", seq: 1, title: "" });
    const list = vi.fn<LibraryControl["list"]>(() => Promise.resolve([row("Old work")]));
    const update = vi.fn<LibraryControl["update"]>((s, c) =>
      Promise.resolve({ ok: true as const, session: { ...s, title: c.title ?? null } }),
    );
    const titles = sessionTitles(client);
    const library = titles.wrap({ list, update });
    titles.follow("s1");
    titles.follow("s1");
    await eventually(() => expect(client.pending().sessions["s1"]?.title).toBe("Old work"));
    expect(list).toHaveBeenCalledTimes(1);
    await library?.update(row("Old work"), { title: "Renamed" });
    expect(client.pending().sessions["s1"]?.title).toBe("Renamed");
  });

  it("is looked up for a session shown before the library was wired", async () => {
    const client = createClientStore({ schedule: () => () => undefined });
    client.push({ type: "session.opened", sessionId: "s1", seq: 1, title: "" });
    const titles = sessionTitles(client);
    titles.follow("s1");
    const list = vi.fn<LibraryControl["list"]>(() => Promise.resolve([row("Old work")]));
    titles.wrap({ list, update: vi.fn<LibraryControl["update"]>() });
    await eventually(() => expect(client.pending().sessions["s1"]?.title).toBe("Old work"));
  });
});
