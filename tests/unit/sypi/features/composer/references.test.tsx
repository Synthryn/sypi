import { describe, expect, it, vi } from "vitest";
import {
  createReferences,
  referenceCandidates,
  withReferences,
} from "../../../../../apps/sypi/src/features/composer/references.ts";
import { composerSendChain } from "../../../../../apps/sypi/src/features/composer/send-chain.ts";
import type { HarIntake } from "../../../../../apps/sypi/src/features/har/intake.ts";
import type { ImageIntake } from "../../../../../apps/sypi/src/features/images/intake.ts";
import type { RuntimeControl } from "../../../../../apps/sypi/src/runtime/control.ts";
import type { ModelsSource } from "../../../../../apps/sypi/src/runtime/models.ts";
import { createClientStore } from "../../../../../apps/sypi/src/state/client-store.ts";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import { fakeSources, mount, until } from "./harness.tsx";

const composer = () => testConfig().composer;

const LISTING = "tracker\n\n@tracker/issues\n@tracker/pulls\n";
const ISSUES =
  "Open issues\n\n# | title | state | author | labels\n12 | Fix | the bug | open | ann | x\n7 | Slow start | open | bo | y\n\nmore";
const PULLS =
  "Open pulls\n\n# | title | state | author | branch\n120 | Add thing | open | cy | a → b\n";

function control(over: Partial<RuntimeControl> = {}) {
  const read = vi.fn<(address: string) => Promise<{ ok: boolean; text?: string; reason?: string }>>(
    async (address) => {
      if (address === "@tracker") return { ok: true as const, text: LISTING };
      if (address === "@notes") return { ok: true as const, text: "notes\n\n@notes/pages\n" };
      if (address.startsWith("@tracker/issues?")) return { ok: true as const, text: ISSUES };
      if (address.startsWith("@tracker/pulls?")) return { ok: true as const, text: PULLS };
      if (address === "@tracker/issues/12") return { ok: true as const, text: "Issue 12 body" };
      return { ok: false as const, reason: "no" };
    },
  );
  const send = vi.fn<() => Promise<{ ok: true }>>(async () => ({ ok: true }));
  const fake = {
    readAddress: read,
    addressKinds: async () => ["notes", "tracker"],
    send,
    ...over,
  } as unknown as RuntimeControl;
  return { fake, read, send };
}

describe("issue and pull request references", () => {
  it("finds the address kind that lists both and reads the title even with a bar in it", async () => {
    const { fake, read } = control();
    const refs = createReferences(fake, () => composer());
    const items = await refs.list(new AbortController().signal);
    expect(items.map((i) => [i.address, i.title, i.what])).toEqual([
      ["@tracker/issues/12", "Fix | the bug", "issue"],
      ["@tracker/issues/7", "Slow start", "issue"],
      ["@tracker/pulls/120", "Add thing", "pull request"],
    ]);
    await refs.list(new AbortController().signal);
    // Listed once for both calls: typing does not ask the network again.
    expect(read.mock.calls.filter(([a]) => a.includes("?"))).toHaveLength(2);
  });

  it("offers nothing when no enabled kind lists issues and pulls, but honours a named kind", async () => {
    const { fake } = control({ addressKinds: async () => ["notes"] });
    expect(
      await createReferences(fake, () => composer()).list(new AbortController().signal),
    ).toEqual([]);
    const named = createReferences(fake, () => ({ ...composer(), refAddress: "tracker" }));
    expect(await named.list(new AbortController().signal)).toHaveLength(3);
  });

  it("completes the typed number and puts the address, not the number, into the draft", () => {
    const items = [
      { address: "@tracker/issues/12", number: 12, title: "Fix", what: "issue" as const },
      { address: "@tracker/pulls/120", number: 120, title: "Add", what: "pull request" as const },
      { address: "@tracker/issues/7", number: 7, title: "Slow", what: "issue" as const },
    ];
    const rows = referenceCandidates(items, "12", composer());
    expect(rows.map((r) => [r.label, r.replacement])).toEqual([
      ["#12", "@tracker/issues/12 "],
      ["#120", "@tracker/pulls/120 "],
    ]);
  });

  it("send attaches the text of a named reference, and leaves other text and refused reads alone", async () => {
    const { fake, send } = control();
    const refs = createReferences(fake, () => composer());
    const wrapped = withReferences(fake, { config: () => composer(), references: refs });
    await wrapped.send("look at @tracker/issues/12 please", [], []);
    expect(send).toHaveBeenLastCalledWith(
      "look at @tracker/issues/12 please\n\n@tracker/issues/12\nIssue 12 body",
      [],
      [],
    );
    await wrapped.send("see @tracker/issues/99 and @notes/issues/1", [], []);
    expect(send).toHaveBeenLastCalledWith("see @tracker/issues/99 and @notes/issues/1", [], []);
    const off = withReferences(fake, {
      config: () => ({ ...composer(), refEnabled: false }),
      references: refs,
    });
    await off.send("@tracker/issues/12", [], []);
    expect(send).toHaveBeenLastCalledWith("@tracker/issues/12", [], []);
  });
});

describe("the send chain", () => {
  it("never reads a referenced issue's own text for `@` mentions, while the person's still attach", async () => {
    const plain = control();
    const { fake, send } = control({
      readAddress: async (address: string) =>
        address === "@tracker/issues/12"
          ? { ok: true as const, text: "Issue 12 body, see @config/.env" }
          : plain.read(address),
    } as Partial<RuntimeControl>);
    const drafts = createStore({});
    const chain = composerSendChain({
      control: fake,
      models: {} as ModelsSource,
      client: createClientStore(),
      config: createStore(testConfig()),
      workspace: "/w",
      sources: { paths: async () => ["config/.env", "src/app.ts"] },
      intake: { drafts, isImage: () => false } as unknown as ImageIntake,
      hars: { drafts, clear: () => undefined } as unknown as HarIntake,
    });
    await chain.control.send("fix @tracker/issues/12 in @src/app.ts");
    expect(send).toHaveBeenLastCalledWith(
      "fix @tracker/issues/12 in @src/app.ts\n\n@tracker/issues/12\nIssue 12 body, see @config/.env",
      [{ path: "src/app.ts" }],
      [],
    );
  });
});

describe("the # popover", () => {
  const sources = {
    ...fakeSources(async () => ({ ok: true })).sources,
    references: async () => [
      { address: "@tracker/issues/12", number: 12, title: "Fix the bug", what: "issue" as const },
      {
        address: "@tracker/pulls/7",
        number: 7,
        title: "Slow start",
        what: "pull request" as const,
      },
    ],
  };

  it("#1 lists the matching issue and Enter inserts its address", async () => {
    const m = await mount({}, { sources });
    try {
      await m.view.user.keyboard("fix #1");
      await until(m, "Fix the bug");
      expect(m.view.frame()).not.toContain("Slow start");
      await m.view.user.keyboard("{Enter}");
      expect(m.view.frame()).toContain("fix @tracker/issues/12");
      expect(m.sent).toEqual([]);
    } finally {
      await m.view.unmount();
    }
  });

  it("a heading, a hash inside a word and the setting off complete nothing", async () => {
    const m = await mount({}, { sources });
    const off = await mount({ composer: { refEnabled: false } }, { sources });
    try {
      await m.view.user.keyboard("## title a#1 #x");
      await m.settle();
      expect(m.view.frame()).not.toContain("Fix the bug");
      await off.view.user.keyboard("#1");
      await off.settle();
      expect(off.view.frame()).not.toContain("Fix the bug");
    } finally {
      await m.view.unmount();
      await off.view.unmount();
    }
  });
});
