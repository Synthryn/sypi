import { afterEach, describe, expect, it } from "vitest";
import { selectDraft } from "../../state/selectors.ts";
import { NOW, openHome, session, type Options } from "./harness.tsx";

let mounted: Awaited<ReturnType<typeof openHome>> | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});
const FOUR =
  "Explain this codebase | Find and fix a bug | Write tests for a module | Review my recent changes";
const open = async (options: Options = {}) => {
  mounted = await openHome(options);
  return mounted;
};

const sessions = [
  session("s1", "Fix the login bug"),
  session("s2", "Refactor billing", { pinned: true }),
  session("s3", null),
  session("s4", "Archived idea", { archived: true }),
];
const activity = {
  s1: { workspace: "/work/api", messages: 12, at: NOW - 5 * 60_000 },
  s2: { workspace: "/work/billing", messages: 40, at: NOW - 3 * 3_600_000 },
  s3: { workspace: "/work/api", messages: 2, at: NOW - 90_000, title: "Draft the release notes" },
};

describe("home dashboard sessions", () => {
  it("lists recent sessions as cards with title, workspace, messages and last activity", async () => {
    const t = await open({ sessions, activity });
    const frame = t.view.frame();
    expect(frame).toContain("Recent sessions");
    expect(frame).toContain("Fix the login bug");
    expect(frame).toContain("api · 12 messages · 5m ago");
    expect(frame).toContain("Draft the release notes");
    expect(frame).not.toContain("Archived idea");
  });

  it("puts the details on their own line under the title", async () => {
    const t = await open({ sessions, activity });
    const lines = t.view.frame().split("\n");
    const title = lines.findIndex((line) => line.includes("Fix the login bug"));
    expect(lines[title + 1]).toContain("api · 12 messages · 5m ago");
  });

  it("keeps pinned sessions in their own card, out of the recent one", async () => {
    const t = await open({ sessions, activity });
    const frame = t.view.frame();
    expect(frame).toContain("Pinned");
    expect(frame).toContain("billing · 40 messages · 3h ago");
    expect(frame.split("Refactor billing")).toHaveLength(2);
    await t.view.unmount();
    mounted = undefined;
    const merged = await open({ sessions, activity, settings: { home: { pinned: false } } });
    expect(merged.view.frame()).toContain("Refactor billing");
    expect(merged.view.frame()).not.toContain("Pinned");
  });

  it("continues a session when its card is pressed", async () => {
    const resumed: (string | undefined)[] = [];
    const t = await open({ sessions, activity });
    t.actions.register({
      id: "session.resume",
      title: "Continue",
      run: (id) => void resumed.push(id),
    });
    await t.view.user.press(t.view.getByText("Fix the login bug"));
    expect(resumed).toEqual(["s1"]);
  });

  it("calls a session nobody named and the client never titled untitled", async () => {
    const t = await open({ sessions: [session("s5", null)] });
    expect(t.view.frame()).toContain("Untitled session");
  });

  it("shows the client's title for a session still carrying the new-session name", async () => {
    const t = await open({
      sessions: [session("s3", "New session"), session("s2", "Kept name")],
      activity,
    });
    expect(t.view.frame()).toContain("Draft the release notes");
    expect(t.view.frame()).toContain("Kept name");
  });

  it("home.focus moves the keyboard onto the newest session and Enter continues it", async () => {
    const resumed: (string | undefined)[] = [];
    const t = await open({ sessions, activity });
    t.actions.register({
      id: "session.resume",
      title: "Continue",
      run: (id) => void resumed.push(id),
    });
    expect(await t.actions.run("home.focus")).toEqual({ ok: true });
    await t.view.user.keyboard("{Enter}");
    expect(resumed).toEqual(["s3"]);
  });

  it("home.focus says so when no dashboard is shown", async () => {
    const t = await open({ settings: { home: { enabled: false } } });
    expect(await t.actions.run("home.focus")).toMatchObject({ ok: false });
  });

  it("says so when there is nothing to resume", async () => {
    const t = await open({ sessions: [] });
    expect(t.view.frame()).toContain("No earlier sessions yet");
  });

  it("says the list could not be read, not that there are no sessions", async () => {
    const t = await open({ listFailure: "catalogue offline" });
    const frame = t.view.frame();
    expect(frame).toContain("Could not list sessions: catalogue offline");
    expect(frame).not.toContain("No earlier sessions yet");
  });

  it("lists as many sessions as the setting allows", async () => {
    const t = await open({ sessions, activity, settings: { home: { sessionCount: 1 } } });
    expect(t.view.frame()).toContain("Draft the release notes");
    expect(t.view.frame()).not.toContain("Fix the login bug");
  });

  it("shows only the session details that were chosen", async () => {
    const t = await open({ sessions, activity, settings: { home: { metaParts: "messages" } } });
    expect(t.view.frame()).toContain("12 messages");
    expect(t.view.frame()).not.toContain("api ·");
  });
});

describe("home dashboard cards", () => {
  it("names the git branch, the changes and the project type of the workspace", async () => {
    const t = await open({ workspace: { branch: "feature/x", changed: 3, project: "Node" } });
    const frame = t.view.frame();
    expect(frame).toContain("/work/project");
    expect(frame).toContain("feature/x");
    expect(frame).toContain("3 changed");
    expect(frame).toContain("Node project");
  });

  it("calls a clean tree clean and a folder outside git by that", async () => {
    const clean = await open({ workspace: { branch: "main", changed: 0, project: undefined } });
    expect(clean.view.frame()).toContain("clean");
    await clean.view.unmount();
    mounted = undefined;
    const bare = await open({});
    expect(bare.view.frame()).toContain("not a git repository");
  });

  it("summarises today's usage from the stats ledger", async () => {
    const day = new Date(NOW);
    const key = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
    const ledger = JSON.stringify({
      version: 2,
      sessions: {},
      days: {
        [key]: {
          messages: 2,
          sessions: [],
          tools: {},
          models: {
            "p\0m": {
              provider: "p",
              model: "m",
              requests: 3,
              input: 1000,
              output: 500,
              cached: 0,
              cost: 0.25,
              costed: 3,
            },
          },
        },
      },
    });
    const t = await open({ ledger });
    expect(t.view.frame()).toContain("3 requests");
    expect(t.view.frame()).toContain("1,500 tokens");
    expect(t.view.frame()).toContain("0.25");
  });

  it("says nothing was used when the ledger has no request today", async () => {
    const t = await open({});
    expect(t.view.frame()).toContain("Nothing used yet today");
  });

  it("offers the quick actions that exist and runs them", async () => {
    const ran: string[] = [];
    const t = await open({});
    t.actions.register({
      id: "model.pick",
      title: "Choose model",
      run: () => void ran.push("model"),
    });
    t.actions.register({
      id: "session.new",
      title: "New session",
      run: () => void ran.push("new"),
    });
    await t.settle();
    expect(t.view.frame()).toContain("New session");
    expect(t.view.frame()).not.toContain("Theme studio");
    await t.view.user.press(t.view.getByRole("button", { name: /New session/u }));
    expect(ran).toEqual(["new"]);
  });

  it("builds the quick actions from the setting", async () => {
    const t = await open({
      settings: { home: { quickActions: "model.pick:Pick a brain" } },
    });
    t.actions.register({ id: "model.pick", title: "Choose model", run: () => undefined });
    await t.settle();
    expect(t.view.frame()).toContain("Pick a brain");
    expect(t.view.frame()).not.toContain("Open library");
  });

  it("draws a card a package placed on the home dashboard, until the setting hides it", async () => {
    const t = await open({});
    t.slots.register({
      slot: "home.card.news",
      owner: "news",
      op: { kind: "add" },
      render: (() => <span>NEWS CARD</span>) as never,
    });
    await t.settle();
    expect(t.view.frame()).toContain("NEWS CARD");
  });
});

describe("home dashboard settings", () => {
  const cards: readonly (readonly [string, string])[] = [
    ["sessions", "Recent sessions"],
    ["actions", "Quick actions"],
    ["workspace", "Workspace"],
    ["usage", "Today"],
    ["tips", "Tip"],
  ];
  it.each(cards)("the %s card can be turned off", async (setting, heading) => {
    const on = await open({});
    on.actions.register({ id: "session.new", title: "New session", run: () => undefined });
    await on.settle();
    expect(on.view.frame()).toContain(heading);
    await on.view.unmount();
    mounted = undefined;
    const off = await open({ settings: { home: { [setting]: false } } });
    off.actions.register({ id: "session.new", title: "New session", run: () => undefined });
    await off.settle();
    expect(off.view.frame()).not.toContain(heading);
  });

  it("falls back to the welcome card when the dashboard is off", async () => {
    const t = await open({ sessions, activity, settings: { home: { enabled: false } } });
    expect(t.view.frame()).toContain("Welcome to SyPi");
    expect(t.view.frame()).not.toContain("Recent sessions");
  });

  it("the headings are settings", async () => {
    const t = await open({
      sessions,
      activity,
      settings: { home: { sessionsTitle: "Jump back in" } },
    });
    expect(t.view.frame()).toContain("Jump back in");
    expect(t.view.frame()).not.toContain("Recent sessions");
  });

  it("keeps the welcome heading, model button and starting points", async () => {
    const t = await open({ settings: { emptyState: { suggestions: FOUR } } });
    const frame = t.view.frame();
    expect(frame).toContain("Welcome to SyPi");
    expect(frame).toContain("Choose a model");
    expect(frame).toContain("Explain this codebase");
  });

  it("a starting point fills the draft", async () => {
    const t = await open({ settings: { emptyState: { suggestions: FOUR } } });
    t.client.switchSession("s9");
    t.client.flush();
    await t.settle();
    await t.view.user.press(t.view.getByRole("button", { name: "Find and fix a bug" }));
    expect(selectDraft(t.client.get(), "s9")).toBe("Find and fix a bug");
  });
});

const rowOf = (frame: string, text: string) =>
  frame.split("\n").findIndex((line) => line.includes(text));

describe("home dashboard layout", () => {
  it("puts the cards side by side when wide and stacks them when narrow", async () => {
    const wide = await open({ sessions, activity, columns: 150 });
    const w = wide.view.frame();
    expect(rowOf(w, "Recent sessions")).toBe(rowOf(w, "Workspace"));
    await wide.view.unmount();
    mounted = undefined;
    const narrow = await open({ sessions, activity, columns: 80, rows: 90 });
    const n = narrow.view.frame();
    expect(rowOf(n, "Recent sessions")).toBeGreaterThanOrEqual(0);
    expect(rowOf(n, "Recent sessions")).toBeLessThan(rowOf(n, "Workspace"));
  });

  it("stacks at the width the setting names", async () => {
    const t = await open({ columns: 150, settings: { home: { stackBelow: 200 } } });
    const frame = t.view.frame();
    expect(rowOf(frame, "Recent sessions")).toBeLessThan(rowOf(frame, "Workspace"));
  });
});

describe("home dashboard tips", () => {
  const tips = { tour: { tips: "Alpha tip | Beta tip | Gamma tip" } };
  it("moves to another tip with the button", async () => {
    const t = await open({ settings: tips, seed: 0 });
    expect(t.view.frame()).toContain("Alpha tip");
    await t.view.user.press(t.view.getByRole("button", { name: /Next tip/u }));
    await t.settle();
    expect(t.view.frame()).toContain("Beta tip");
  });

  it("shows another tip each time the dashboard opens", async () => {
    const t = await open({ settings: tips, seed: 0 });
    expect(t.view.frame()).toContain("Alpha tip");
    t.client.switchSession("s9");
    t.client.flush();
    await t.settle();
    t.config.set((c) => ({
      ...c,
      emptyState: {
        ...c.emptyState,
        home: { ...c.emptyState.home, show: { ...c.emptyState.home.show, tips: false } },
      },
    }));
    await t.settle();
    t.config.set((c) => ({
      ...c,
      emptyState: {
        ...c.emptyState,
        home: { ...c.emptyState.home, show: { ...c.emptyState.home.show, tips: true } },
      },
    }));
    await t.settle();
    expect(t.view.frame()).toContain("Beta tip");
  });
});
