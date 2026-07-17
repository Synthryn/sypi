import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { initTheme } from "@earendil-works/pi-coding-agent";
import type { SelectItem, SelectListTheme } from "@earendil-works/pi-tui";
import { writeProfile } from "../../core/index.ts";
import { createHarness, type Harness } from "../../test/harness.ts";
import {
  BOARD_HINT,
  buildMemoryBoardRows,
  createMemoryBoard,
  type MemoryBoardAction,
} from "./board.ts";
import { BGE_SMALL_DIM, hashEmbedder } from "./embed.ts";
import { rankHybrid } from "./score.ts";
import { GLOBAL_NAMESPACE, InMemoryStore, type SearchHit, SqliteVecStore } from "./store.ts";
import extension, {
  formatInjection,
  lastUserText,
  LIST_LIMIT,
  MEMORY_MARKER,
  type MemoryDeps,
  namespacesFor,
  opAdd,
  opForget,
  opList,
  opSearch,
  registerMemory,
  RESEARCH_TYPE,
  RETRIEVE_K,
  retrieve,
} from "./index.ts";

const FACTS = [
  "Deploy to production with the command make ship",
  "The database backup runs nightly via a cron job",
  "The frontend uses Tailwind for all component styling",
];

function memDeps(): MemoryDeps {
  return { store: new InMemoryStore(), embedder: hashEmbedder() };
}

async function seed(deps: MemoryDeps, cwd: string, scope?: "global"): Promise<string[]> {
  const ids: string[] = [];
  for (const fact of FACTS) ids.push((await opAdd(deps, cwd, fact, scope)).id);
  return ids;
}

describe("jardopi-memory embed", () => {
  it("is deterministic and 384-dim", async () => {
    const e = hashEmbedder();
    expect(e.dim).toBe(BGE_SMALL_DIM);
    const [a] = await e.embedDocuments(["hello world"]);
    const b = await e.embedQuery("hello world");
    expect(a).toEqual(b);
  });
});

describe("jardopi-memory InMemoryStore", () => {
  it("adds, searches by keyword, forgets, and isolates namespaces", async () => {
    const deps = memDeps();
    const ids = await seed(deps, "/repo/app");
    const hits = await opSearch(deps, "/repo/app", "how do I deploy to production", 3);
    expect(hits[0]?.text).toContain("Deploy to production");

    const first = ids[0];
    expect(first).toBeDefined();
    if (first !== undefined) {
      expect(opForget(deps, first)).toBe(true);
      const after = await opSearch(deps, "/repo/app", "how do I deploy to production", 3);
      expect(after.some((h) => h.text.includes("Deploy to production"))).toBe(false);
    }

    // A different project sees none of app's project-scoped notes.
    const other = await opSearch(deps, "/repo/other", "database backup", 3);
    expect(other).toHaveLength(0);
  });

  it("counts only the requested namespaces", async () => {
    const store = new InMemoryStore();
    const embedder = hashEmbedder();
    const deps = { store, embedder };
    await opAdd(deps, "/repo/app", "project note", undefined);
    await opAdd(deps, "/repo/app", "shared note", "global");
    expect(store.count(namespacesFor("/repo/app"))).toBe(2);
    expect(store.count([GLOBAL_NAMESPACE])).toBe(1);
  });
});

describe("jardopi-memory SqliteVecStore", () => {
  let dir: string;
  let store: SqliteVecStore;

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("does native cosine KNN with namespace isolation", async () => {
    dir = mkdtempSync(join(tmpdir(), "jardopi-mem-"));
    store = SqliteVecStore.open(join(dir, "memory.db"), BGE_SMALL_DIM);
    const embedder = hashEmbedder();
    const deps: MemoryDeps = { store, embedder };

    await seed(deps, "/repo/app");
    await opAdd(deps, "/repo/app", "Global fact: the org uses UTC everywhere", "global");

    const hits = await opSearch(deps, "/repo/app", "how do I deploy to production", 3);
    expect(hits[0]?.text).toContain("Deploy to production");
    expect(hits[0]?.score).toBeGreaterThan(0);

    // Second project shares only the global namespace.
    const other = store.search(namespacesFor("/repo/other"), await embedder.embedQuery("UTC"), 5);
    expect(other.every((h) => h.namespace === GLOBAL_NAMESPACE)).toBe(true);
    expect(other.some((h) => h.text.includes("UTC"))).toBe(true);

    expect(store.list(GLOBAL_NAMESPACE)).toHaveLength(1);
  });
});

describe("jardopi-memory context injection", () => {
  it("prepends only the top-k notes, marked", async () => {
    const deps = memDeps();
    // Five distinct facts, retrieval bounded to RETRIEVE_K.
    for (const fact of [...FACTS, "Logs ship to Datadog", "Secrets live in 1Password"]) {
      await opAdd(deps, "/repo/app", fact, undefined);
    }
    const hits = await retrieve(
      deps,
      "/repo/app",
      "deploy database frontend logs secrets",
      RETRIEVE_K,
    );
    expect(hits.length).toBeLessThanOrEqual(RETRIEVE_K);
    const body = formatInjection(hits);
    expect(body.startsWith(MEMORY_MARKER)).toBe(true);
    expect(body.split("\n- ")).toHaveLength(hits.length + 1);
  });

  it("returns nothing when the store is empty", async () => {
    const deps = memDeps();
    expect(await retrieve(deps, "/repo/app", "anything", RETRIEVE_K)).toHaveLength(0);
  });

  it("extracts the last user text from string and part content", () => {
    const messages: Array<{ role: string; content: unknown }> = [
      { role: "user", content: "first" },
      { role: "assistant", content: "reply" },
      { role: "user", content: [{ type: "text", text: "second" }] },
    ];
    expect(lastUserText(messages)).toBe("second");
  });
});

describe("jardopi-memory tool + hook wiring", () => {
  afterEach(() => {
    // no shared state
  });

  it("dispatches add/search/forget and injects via the context hook", async () => {
    const h = createHarness();
    const deps = memDeps();
    registerMemory(h.pi, async () => deps);

    const add = await h.callTool("memory", { op: "add", text: FACTS[0] });
    const savedId = (add.details as { id: string }).id;
    expect(savedId).toBeTruthy();
    await h.callTool("memory", { op: "add", text: FACTS[1] });

    const search = await h.callTool("memory", {
      op: "search",
      query: "how do I deploy to production",
    });
    expect(search.content[0]?.text).toContain("Deploy to production");

    // Context hook injects the relevant note ahead of the conversation.
    const [result] = (await h.emit("context", {
      type: "context",
      messages: [{ role: "user", content: "remind me how to deploy to production" }],
    })) as Array<{ messages: Array<{ content: string }> } | undefined>;
    expect(result?.messages[0]?.content.startsWith(MEMORY_MARKER)).toBe(true);
    expect(result?.messages).toHaveLength(2);

    const forget = await h.callTool("memory", { op: "forget", id: savedId });
    expect(forget.content[0]?.text).toContain("forgot");
  });

  it("errors on missing required args", async () => {
    const h = createHarness();
    registerMemory(h.pi, async () => memDeps());
    const bad = await h.callTool("memory", { op: "add" });
    expect(bad.isError).toBe(true);
  });

  it("loads as an extension without throwing", async () => {
    const h = createHarness();
    await expect(h.load(extension)).resolves.toBeUndefined();
  });
});

function researchInjection(h: Harness): string | undefined {
  const msg = h.sentMessages.find(
    (m) => (m as { customType?: string }).customType === RESEARCH_TYPE,
  );
  return msg === undefined ? undefined : String((msg as { content?: unknown }).content);
}

describe("jardopi-memory post-compaction re-search (T-201)", () => {
  const DROPPED_FACT = "The staging API key must rotate every thirty days";
  // A summary that discusses the topic but omits the specific fact above.
  const SUMMARY = "The staging API key rotation schedule was discussed; it must rotate on time.";

  async function compact(h: Harness): Promise<void> {
    await h.emit("session_compact", {
      type: "session_compact",
      compactionEntry: { type: "compaction", summary: SUMMARY },
      fromExtension: false,
      reason: "threshold",
      willRetry: false,
    });
  }

  it("re-injects a fact the summary dropped, when reSearch is on", async () => {
    const h = createHarness();
    writeProfile({ name: "personal", memory: { reSearch: true } });
    const deps = memDeps();
    // A durable, global fact — retrievable from any cwd.
    await opAdd(deps, h.cwd, DROPPED_FACT, "global");
    registerMemory(h.pi, async () => deps);

    await compact(h);

    const injected = researchInjection(h);
    expect(injected).toBeDefined();
    expect(injected).toContain(MEMORY_MARKER);
    expect(injected).toContain("rotate every thirty days");
  });

  it("stays off by default (no injection without the toggle)", async () => {
    const h = createHarness();
    writeProfile({ name: "personal" });
    const deps = memDeps();
    await opAdd(deps, h.cwd, DROPPED_FACT, "global");
    registerMemory(h.pi, async () => deps);

    await compact(h);

    expect(researchInjection(h)).toBeUndefined();
  });
});

describe("jardopi-memory opList", () => {
  it("merges project + global namespaces, newest first, capped at the limit", async () => {
    const deps = memDeps();
    const [proj, glob] = namespacesFor("/repo/app");
    expect(proj).toBeDefined();
    expect(glob).toBeDefined();
    if (proj === undefined || glob === undefined) return;
    const [vec] = await deps.embedder.embedDocuments(["seed"]);
    expect(vec).toBeDefined();
    if (vec === undefined) return;
    deps.store.add({ id: "a", namespace: proj, text: "oldest", createdAt: 1 }, vec);
    deps.store.add({ id: "b", namespace: glob, text: "middle", createdAt: 2 }, vec);
    deps.store.add({ id: "c", namespace: proj, text: "newest", createdAt: 3 }, vec);
    expect(opList(deps, "/repo/app", 2).map((n) => n.id)).toEqual(["c", "b"]);
    // A different project sees only the shared global note.
    expect(opList(deps, "/repo/other", 10).map((n) => n.id)).toEqual(["b"]);
  });
});

describe("jardopi-memory /memory command", () => {
  it("non-TUI: bare /memory lists a note saved via the memory tool (one shared store)", async () => {
    const h = createHarness();
    h.hasUI = false;
    const deps = memDeps();
    registerMemory(h.pi, async () => deps);
    const add = await h.callTool("memory", { op: "add", text: FACTS[0] });
    const id = (add.details as { id: string }).id;
    await h.runCommand("memory");
    const shown = h.notifications.at(-1)?.message ?? "";
    expect(shown).toContain(id);
    expect(shown).toContain("Deploy to production");
  });

  it("non-TUI: bare /memory caps the recent list at LIST_LIMIT", async () => {
    const h = createHarness();
    h.hasUI = false;
    const deps = memDeps();
    registerMemory(h.pi, async () => deps);
    for (let i = 0; i < LIST_LIMIT + 3; i += 1) {
      await h.callTool("memory", { op: "add", text: `note number ${i}` });
    }
    await h.runCommand("memory");
    const shown = h.notifications.at(-1)?.message ?? "";
    expect(shown.split("\n")).toHaveLength(LIST_LIMIT);
  });

  it("bare /memory on an empty store reports no memories", async () => {
    const h = createHarness();
    registerMemory(h.pi, async () => memDeps());
    await h.runCommand("memory");
    expect(h.notifications.at(-1)?.message).toBe("no memories");
  });

  it("non-TUI: /memory <query> semantically searches the shared store", async () => {
    const h = createHarness();
    h.hasUI = false;
    const deps = memDeps();
    registerMemory(h.pi, async () => deps);
    for (const fact of FACTS) await h.callTool("memory", { op: "add", text: fact });
    await h.runCommand("memory", "how do I deploy to production");
    expect(h.notifications.at(-1)?.message).toContain("Deploy to production");
  });

  it("/memory forget <id> deletes from the store the tool shares", async () => {
    const h = createHarness();
    const deps = memDeps();
    registerMemory(h.pi, async () => deps);
    const add = await h.callTool("memory", { op: "add", text: FACTS[0] });
    const id = (add.details as { id: string }).id;
    await h.runCommand("memory", `forget ${id}`);
    expect(h.notifications.at(-1)?.message).toBe(`forgot ${id}`);
    // The tool shares the same store — the note is gone from its search too.
    const search = await h.callTool("memory", { op: "search", query: "deploy to production" });
    expect(search.content[0]?.text).not.toContain("Deploy to production");
  });

  it("/memory forget with no id reports usage as an error", async () => {
    const h = createHarness();
    registerMemory(h.pi, async () => memDeps());
    await h.runCommand("memory", "forget");
    expect(h.notifications.at(-1)?.level).toBe("error");
    expect(h.notifications.at(-1)?.message).toContain("usage");
  });

  it("/memory forget <unknown> reports no matching note", async () => {
    const h = createHarness();
    registerMemory(h.pi, async () => memDeps());
    await h.runCommand("memory", "forget nope");
    expect(h.notifications.at(-1)?.message).toBe("no note with id nope");
  });
});

// ── T-197: hybrid scoring (vector+BM25, decay, source weights, MMR) ─────────

const NOW = 1_700_000_000_000;
const DAY = 24 * 60 * 60 * 1000;

function hit(over: Partial<SearchHit> & { id: string; text: string; score: number }): SearchHit {
  return {
    namespace: "proj",
    createdAt: NOW,
    ...over,
  };
}

describe("jardopi-memory hybrid scoring (T-197)", () => {
  it("keyword blend outranks a higher pure-vector hit on a keyword-heavy query", () => {
    // B has the higher raw cosine, but A carries every query keyword.
    const a = hit({ id: "a", text: "kubernetes rollback deployment guide", score: 0.5 });
    const b = hit({ id: "b", text: "an unrelated pasta cooking recipe", score: 0.6 });
    const pureVector = [a, b].toSorted((x, y) => y.score - x.score);
    expect(pureVector[0]?.id).toBe("b");
    const ranked = rankHybrid([a, b], "kubernetes rollback deployment", { k: 2, now: NOW });
    expect(ranked[0]?.id).toBe("a");
  });

  it("recency decay reorders equally-relevant notes newest-first", () => {
    const old = hit({ id: "old", text: "alpha beta gamma", score: 0.6, createdAt: NOW - 30 * DAY });
    const fresh = hit({ id: "new", text: "alpha beta gamma", score: 0.6, createdAt: NOW });
    const decayed = rankHybrid([old, fresh], "alpha beta gamma", { k: 2, now: NOW });
    expect(decayed.map((h) => h.id)).toEqual(["new", "old"]);
    // With decay disabled, the equal scores keep input order (stable sort).
    const undecayed = rankHybrid([old, fresh], "alpha beta gamma", {
      k: 2,
      now: NOW,
      decay: false,
    });
    expect(undecayed.map((h) => h.id)).toEqual(["old", "new"]);
  });

  it("global facts are long-lived: undecayed even when old", () => {
    const oldProject = hit({ id: "p", text: "alpha beta", score: 0.8, createdAt: NOW - 30 * DAY });
    const oldGlobal = hit({
      id: "g",
      namespace: GLOBAL_NAMESPACE,
      text: "alpha beta",
      score: 0.8,
      createdAt: NOW - 30 * DAY,
    });
    const ranked = rankHybrid([oldProject, oldGlobal], "alpha beta", { k: 2, now: NOW });
    // The decayed project note falls below the undecayed global fact.
    expect(ranked[0]?.id).toBe("g");
  });

  it("source weights favor a project note over an equal global note", () => {
    const project = hit({ id: "p", text: "alpha beta", score: 0.8 });
    const global = hit({ id: "g", namespace: GLOBAL_NAMESPACE, text: "alpha beta", score: 0.8 });
    const ranked = rankHybrid([project, global], "alpha beta", { k: 2, now: NOW });
    expect(ranked[0]?.id).toBe("p");
  });

  it("opt-in MMR drops a near-duplicate in favor of a diverse hit", () => {
    const a = hit({ id: "a", text: "alpha beta gamma", score: 0.9 });
    const dup = hit({ id: "b", text: "alpha beta gamma", score: 0.85 });
    const diverse = hit({ id: "c", text: "alpha beta zulu yankee", score: 0.82 });
    const opts = { k: 2, now: NOW } as const;
    // Default (no MMR): the two most relevant win — the dup is kept.
    expect(rankHybrid([a, dup, diverse], "alpha beta", opts).map((h) => h.id)).toEqual(["a", "b"]);
    // MMR: the near-duplicate is demoted, the diverse hit takes its slot.
    const mmr = rankHybrid([a, dup, diverse], "alpha beta", { ...opts, mmr: true, mmrLambda: 0.7 });
    expect(mmr.map((h) => h.id)).toEqual(["a", "c"]);
  });

  it("the floor drops low-scoring hits", () => {
    const strong = hit({ id: "strong", text: "alpha beta", score: 0.9 });
    const weak = hit({ id: "weak", text: "zulu yankee xray", score: 0.2 });
    const ranked = rankHybrid([strong, weak], "alpha", { k: 5, now: NOW, floor: 0.35 });
    expect(ranked.map((h) => h.id)).toEqual(["strong"]);
  });
});

// ── T-114: /memory board (L10 boardOnEnterStandard) ─────────────────────────

/** Identity SelectListTheme so the board renders without an initialized theme. */
const FAKE_BOARD_THEME: SelectListTheme = {
  selectedPrefix: (t) => t,
  selectedText: (t) => t,
  description: (t) => t,
  scrollInfo: (t) => t,
  noMatch: (t) => t,
};

describe("jardopi-memory board rows (T-114)", () => {
  it("maps id/text; description is the id for a plain row, the score for a search hit", () => {
    const rows = buildMemoryBoardRows([
      { id: "a", namespace: "n", text: "plain note", createdAt: 1 },
      { id: "b", namespace: "n", text: "scored note", createdAt: 2, score: 0.5 },
    ]);
    expect(rows).toEqual([
      { value: "a", label: "plain note", description: "a" },
      { value: "b", label: "scored note", description: "score 0.50" },
    ]);
  });

  it("truncates a long note to a one-line label", () => {
    const long = "x".repeat(100);
    const [row] = buildMemoryBoardRows([{ id: "a", namespace: "n", text: long, createdAt: 1 }]);
    expect(row).toBeDefined();
    if (row === undefined) return;
    expect(row.label.length).toBeLessThanOrEqual(60);
    expect(row.label.endsWith("…")).toBe(true);
  });
});

describe("jardopi-memory board component (T-114)", () => {
  it("enter -> view (hovered row), f -> forget (hovered row), esc -> cancel", () => {
    const items: SelectItem[] = [
      { value: "id-1", label: "first", description: "d" },
      { value: "id-2", label: "second", description: "d" },
    ];
    const results: Array<MemoryBoardAction | undefined> = [];
    const board = createMemoryBoard(items, FAKE_BOARD_THEME, (r) => results.push(r));
    expect(board.render(40).at(-1)).toBe(BOARD_HINT);
    board.handleInput?.("f"); // forget the hovered (first) row
    board.handleInput?.("\r"); // enter -> view
    board.handleInput?.(""); // esc -> cancel
    expect(results).toEqual([
      { kind: "forget", id: "id-1" },
      { kind: "view", id: "id-1" },
      undefined,
    ]);
  });
});

/**
 * A ctx whose `ui.custom` intercepts the board factory, drives it with a
 * throwaway `done`, and hands back the rendered lines — so a test can assert
 * on the rows the command actually built, without a real terminal.
 */
function captureBoardCtx(h: Harness, captured: { lines: string[] }): ExtensionContext {
  const base = h.ctx as unknown as Record<string, unknown>;
  const ui = base["ui"] as Record<string, unknown>;
  return {
    ...base,
    ui: {
      ...ui,
      custom: async (
        factory: (
          tui: unknown,
          theme: unknown,
          keybindings: unknown,
          done: (result: unknown) => void,
        ) => { render: (width: number) => string[] },
      ) => {
        const component = factory(undefined, undefined, undefined, () => {});
        captured.lines = component.render(200);
        return undefined;
      },
    },
  } as unknown as ExtensionContext;
}

/** A ctx whose `ui.custom` resolves a fixed board action, skipping the picker. */
function boardActionCtx(h: Harness, action: MemoryBoardAction | undefined): ExtensionContext {
  const base = h.ctx as unknown as Record<string, unknown>;
  const ui = base["ui"] as Record<string, unknown>;
  return { ...base, ui: { ...ui, custom: async () => action } } as unknown as ExtensionContext;
}

describe("jardopi-memory /memory command board (T-114)", () => {
  it("bare /memory (TUI) opens the board with rows from opList, capped at LIST_LIMIT", async () => {
    initTheme(); // the factory calls getSelectListTheme() internally
    const h = createHarness();
    const deps = memDeps();
    registerMemory(h.pi, async () => deps);
    for (let i = 0; i < LIST_LIMIT + 3; i += 1) {
      await h.callTool("memory", { op: "add", text: `note number ${i}` });
    }
    const captured = { lines: [] as string[] };
    await h.commands.get("memory")?.handler("", captureBoardCtx(h, captured));
    const rowLines = captured.lines.filter((line) => line.includes("note number"));
    expect(rowLines).toHaveLength(LIST_LIMIT);
    expect(h.notifications).toHaveLength(0);
  });

  it("/memory <query> (TUI) opens the board with opSearch hits, carrying score", async () => {
    initTheme(); // the factory calls getSelectListTheme() internally
    const h = createHarness();
    const deps = memDeps();
    registerMemory(h.pi, async () => deps);
    for (const fact of FACTS) await h.callTool("memory", { op: "add", text: fact });
    const captured = { lines: [] as string[] };
    await h.commands
      .get("memory")
      ?.handler("how do I deploy to production", captureBoardCtx(h, captured));
    expect(captured.lines.some((line) => line.includes("Deploy to production"))).toBe(true);
    expect(captured.lines.some((line) => line.includes("score"))).toBe(true);
    expect(h.notifications).toHaveLength(0);
  });

  it("view action shows the hovered row's full text, no mutation", async () => {
    const h = createHarness();
    const deps = memDeps();
    registerMemory(h.pi, async () => deps);
    const add = await h.callTool("memory", { op: "add", text: FACTS[0] });
    const id = (add.details as { id: string }).id;
    await h.commands.get("memory")?.handler("", boardActionCtx(h, { kind: "view", id }));
    expect(h.notifications.at(-1)?.message).toBe(FACTS[0]);
    const search = await h.callTool("memory", { op: "search", query: "deploy to production" });
    expect(search.content[0]?.text).toContain("Deploy to production");
  });

  it("forget action removes the hovered row from the shared store", async () => {
    const h = createHarness();
    const deps = memDeps();
    registerMemory(h.pi, async () => deps);
    const add = await h.callTool("memory", { op: "add", text: FACTS[0] });
    const id = (add.details as { id: string }).id;
    await h.commands.get("memory")?.handler("", boardActionCtx(h, { kind: "forget", id }));
    expect(h.notifications.at(-1)?.message).toBe(`forgot ${id}`);
    const search = await h.callTool("memory", { op: "search", query: "deploy to production" });
    expect(search.content[0]?.text).not.toContain("Deploy to production");
  });

  it("esc from the board resolves undefined: no notify, no mutation", async () => {
    const h = createHarness();
    const deps = memDeps();
    registerMemory(h.pi, async () => deps);
    await h.callTool("memory", { op: "add", text: FACTS[0] });
    await h.commands.get("memory")?.handler("", boardActionCtx(h, undefined));
    expect(h.notifications).toHaveLength(0);
    const search = await h.callTool("memory", { op: "search", query: "deploy to production" });
    expect(search.content[0]?.text).toContain("Deploy to production");
  });
});
