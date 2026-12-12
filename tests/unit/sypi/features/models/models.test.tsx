import { describe, expect, it, vi } from "vitest";
import type { ModelEntry, ModelsSource } from "../../../../../apps/sypi/src/runtime/models.ts";
import { inMemoryModels } from "../../../../../apps/sypi/src/runtime/models-memory.ts";
import { ALPHA_ONE, GROQ_LARGE, GROQ_SMALL, mountModels, seededSource } from "./harness.tsx";

const open = async (source: ModelsSource, settings = {}) => {
  const m = await mountModels(source, settings);
  await m.actions.run("model.pick");
  await m.settle();
  return m;
};

describe("model picker", () => {
  it("Esc in the search box closes the picker", async () => {
    const m = await open(seededSource());
    await m.keys("groq");
    expect(m.frame()).toContain("Groq Large");
    await m.keys("{Escape}");
    expect(m.frame()).not.toContain("Search models");
  });

  it("opens narrowed to the argument of /model <name>", async () => {
    const m = await mountModels(seededSource());
    await m.actions.run("model.pick", "small");
    await m.settle();
    expect(m.frame()).toContain("Groq Small");
    expect(m.frame()).not.toContain("Alpha One");
    expect(m.frame()).not.toContain("Sign in to Beta");
  });

  it("lists the models of signed-in providers grouped by provider, with what each can do", async () => {
    const m = await open(seededSource());
    const frame = m.frame();
    for (const text of ["Groq", "Alpha", "Groq Large", "Groq Small", "Alpha One"]) {
      expect(frame).toContain(text);
    }
    expect(frame).toContain("128k context");
    expect(frame).toContain("\u21af low/high");
    expect(frame).toContain("\u25c9");
    expect(frame).not.toContain("reasoning");
    expect(frame).not.toContain("vision");
    expect(frame).toContain("$0.1 / $0.4 per 1M");
    expect(frame).toContain("capabilities not reported");
    // the model the session uses is marked, and the signed-out providers wait further down
    expect(frame).toMatch(/Groq Large[^\n]*current/u);
    expect(frame).toContain("Sign in to Beta");
    expect(frame).not.toContain("Closed host");
    expect(frame.indexOf("Groq Large")).toBeLessThan(frame.indexOf("Sign in to Beta"));
  });

  it("filters by the search text, by model or by provider", async () => {
    const m = await open(seededSource());
    await m.keys("small");
    expect(m.frame()).toContain("Groq Small");
    expect(m.frame()).not.toContain("Alpha One");
    expect(m.frame()).not.toContain("Groq Large");
  });

  it.each(["groq-large", "GroqLarge", "large groq", "l.a.r.g.e"])(
    "finds Groq Large however the search is punctuated or ordered: %s",
    async (query) => {
      const m = await open(seededSource());
      await m.keys(query);
      expect(m.frame()).toContain("Groq Large");
      expect(m.frame()).not.toContain("Groq Small");
    },
  );

  it("keeps the details in one column and cuts them at the configured width", async () => {
    const wide = await open(seededSource());
    expect(wide.frame()).toContain("\u21af low/high");
    const narrow = await open(seededSource(), { models: { detailsWidth: 12 } });
    expect(narrow.frame()).not.toContain("\u21af low/high");
  });

  it("names the model in the status line once the runtime attaches after the first screen", async () => {
    const m = await mountModels(seededSource());
    m.app.set((state) => ({ ...state, runtime: undefined }));
    await m.settle();
    expect(m.frame()).not.toContain("groq-large");
    m.app.set((state) => ({
      ...state,
      runtime: { profile: "Default", workspace: "/work/project" },
    }));
    await m.settle();
    expect(m.frame()).toContain("groq-large");
  });

  it("switches the session through the runtime and the status line follows", async () => {
    const source = seededSource();
    const m = await open(source);
    // The sheet's scrim is opaque, so the status line is read from the app state while it is open.
    expect(m.app.get().runtime?.model).toBe("groq-large");
    await m.keys("small{Enter}");
    expect(source.selected).toHaveLength(1);
    expect(source.selected[0]?.entry.key).toBe(GROQ_SMALL.key);
    expect(source.selected[0]?.controls).toBeUndefined();
    expect(source.selected[0]?.asDefault).toBe(false);
    expect(m.app.get().runtime?.model).toBe("groq-small");
    expect(m.frame()).toContain("groq-small");
    expect(m.frame()).not.toContain("Choose model");
  });

  it("asks for a reasoning level on a model that takes one, and passes it to the runtime", async () => {
    const source = seededSource();
    const m = await open(source);
    await m.keys("large{Enter}");
    expect(m.frame()).not.toContain("Groq Small");
    expect(m.frame()).toContain("Provider default");
    await m.keys("high{Enter}");
    expect(source.selected[0]?.entry.key).toBe(GROQ_LARGE.key);
    expect(source.selected[0]?.controls).toEqual({ effort: "high" });
  });

  it("follows its settings: no level question, saving as default, badges, grouping, favourites", async () => {
    const source = seededSource();
    const m = await open(source, {
      models: {
        askReasoning: false,
        setAsDefault: true,
        showContext: false,
        groupByProvider: false,
        favourites: "alpha-one",
        contextBadge: "ctx {tokens}",
      },
    });
    expect(m.frame()).not.toContain("128k");
    expect(m.frame()).toContain("Favourites");
    expect(m.frame()).toContain("favourite");
    expect(m.frame()).toContain("Groq: Groq Large");
    await m.keys("large{Enter}");
    expect(source.selected[0]?.controls).toBeUndefined();
    expect(source.selected[0]?.asDefault).toBe(true);
  });

  it("lists providerOrder's providers first, and leaves hidden models out but the one in use", async () => {
    const m = await open(seededSource(), {
      models: { providerOrder: "Alpha", hidden: "groq-small,groq-large" },
    });
    const frame = m.frame();
    expect(frame).not.toContain("Groq Small");
    expect(frame.indexOf("Alpha One")).toBeLessThan(frame.indexOf("Groq Large"));
    const plain = await open(seededSource());
    expect(plain.frame().indexOf("Groq Large")).toBeLessThan(plain.frame().indexOf("Alpha One"));
  });

  it("applies effort.default without asking when the model takes it", async () => {
    const source = seededSource();
    const m = await open(source, { effort: { default: "high" } });
    await m.keys("large{Enter}");
    expect(m.frame()).not.toContain("Provider default");
    expect(source.selected[0]?.controls).toEqual({ effort: "high" });
  });

  it("lists a model chosen before under Recent", async () => {
    const source = seededSource();
    const m = await open(source, { models: { confirmDestination: false } });
    await m.keys("alpha{Enter}");
    expect(source.selected[0]?.entry.key).toBe(ALPHA_ONE.key);
    await m.actions.run("model.pick");
    await m.settle();
    expect(m.frame()).toContain("Recent");
  });

  it("shows only the badges and words the settings leave on", async () => {
    const m = await open(seededSource(), {
      models: {
        showReasoning: false,
        showVision: false,
        showCost: false,
        pickerPlaceholder: "Find a brain",
        groupSignIn: "Needs an account",
        badgeSeparator: " | ",
      },
    });
    expect(m.frame()).toContain("Find a brain");
    expect(m.frame()).toContain("Needs an account");
    expect(m.frame()).toContain("current | 128k context");
    expect(m.frame()).not.toContain("reasoning");
    expect(m.frame()).not.toContain("vision");
    expect(m.frame()).not.toContain("per 1M");
  });

  it("lists no Recent group when recentCount is 0", async () => {
    const m = await open(seededSource(), {
      models: { recentCount: 0, confirmDestination: false },
    });
    await m.keys("alpha{Enter}");
    await m.actions.run("model.pick");
    await m.settle();
    expect(m.frame()).not.toContain("Recent");
  });

  it("says why when the runtime refuses the switch", async () => {
    const m = await open(seededSource({ select: "the account was signed out elsewhere" }));
    await m.keys("small{Enter}");
    // The refusal arrives after the async switch; wait for it instead of one render.
    await vi.waitFor(async () => {
      await m.settle();
      expect(m.frame()).toContain("the account was signed out elsewhere");
    });
    expect(m.app.get().runtime?.model).toBe("groq-large");
    await m.press(/Close/u);
    expect(m.frame()).not.toContain("the account was signed out");
  });

  it("reaches a model far beyond the visible rows by typing its name, whole long identity included", async () => {
    const many: ModelEntry[] = Array.from({ length: 80 }, (_, i) => ({
      ...GROQ_SMALL,
      key: `credential-groq/m${i}`,
      model: i === 77 ? "provider-family/very-long-model-identifier-2026-11-22-preview" : `m${i}`,
      name:
        i === 77 ? "provider-family/very-long-model-identifier-2026-11-22-preview" : `Model ${i}`,
    }));
    const source = inMemoryModels({
      models: many,
      providers: [
        {
          id: "groq",
          flow: "api-key",
          label: "Groq",
          requires: [],
          secretOptional: false,
          accounts: [
            {
              credentialId: "credential-groq",
              accountId: "default",
              model: "m0",
              billing: "API billing",
            },
          ],
        },
      ],
      current: many[0]?.key ?? "",
      refuse: {},
    });
    const m = await open(source);
    expect(m.frame()).not.toContain("very-long-model-identifier");
    await m.keys("very-long-model-identifier-2026-11-22-preview");
    // The name wraps in its column beside the details, whole and in order.
    const frame = m.frame();
    for (const part of ["provider-family/very-long-", "model-identifier-2026-11-22-", "preview"]) {
      expect(frame).toContain(part);
    }
    await m.keys("{Enter}");
    expect(source.selected[0]?.entry.key).toBe("credential-groq/m77");
  });

  // A press on the Model button drops the action's result, so the sheet itself must say why.
  it("stays up with the runtime's reason when the models cannot be read", async () => {
    const source: ModelsSource = {
      ...seededSource(),
      models: () => Promise.resolve({ ok: false, reason: "the runtime is not reachable" }),
    };
    const m = await open(source);
    expect(m.frame()).toContain("Choose model");
    expect(m.frame()).toContain("the runtime is not reachable");
  });

  it("choosing a signed-out provider opens its sign-in", async () => {
    const m = await open(seededSource());
    await m.keys("Sign in to Beta{Enter}");
    expect(m.frame()).toContain("API key");
    expect(m.frame()).toContain("Sign in to Beta");
  });
});
