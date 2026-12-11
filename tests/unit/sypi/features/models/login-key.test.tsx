import { describe, expect, it } from "vitest";
import { mountModels, seededSource } from "./harness.tsx";

const open = async (source: ReturnType<typeof seededSource>) => {
  const m = await mountModels(source, {}, { rows: 60 });
  await m.actions.run("provider.login");
  await m.settle();
  return m;
};

describe("the key form", () => {
  it("opens with focus in API key, which sits above Model, and typing fills the key", async () => {
    const m = await open(seededSource());
    await m.keys("Beta{Enter}");
    const rows = m.frame().split("\n");
    const keyLabel = rows.findIndex((row) => /^\W*API key\b/u.test(row));
    const modelLabel = rows.findIndex((row) => /^\W*Model\b/u.test(row));
    expect(keyLabel).toBeGreaterThan(0);
    expect(modelLabel).toBeGreaterThan(keyLabel);
    const at = m.focused();
    expect(at?.row).toBeGreaterThan(keyLabel);
    expect(at?.row).toBeLessThan(modelLabel);
    await m.keys("abc");
    expect(m.frame().split("\n")[at?.row ?? 0]).toContain("***");
  });
});

describe("a pasted key while the runtime checks it, and after", () => {
  it("says why an accepted key lists fewer models than the provider serves", async () => {
    const source = seededSource();
    const accepted = source.apiKey.bind(source);
    const notice = "Showing the 1 models your Groq account allows";
    Object.assign(source, {
      apiKey: async (...args: Parameters<typeof accepted>) => ({
        ...(await accepted(...args)),
        narrowed: notice,
      }),
    });
    const m = await open(source);
    await m.keys("Groq{Enter}");
    await m.keys("sk-groq-2{Enter}");
    expect(m.frame()).toContain("Start on a model");
    expect(m.frame()).toContain(notice);
  });

  it("shows the key being checked and takes no second press until the runtime answers", async () => {
    const source = seededSource();
    const accepted = source.apiKey.bind(source);
    let release: (() => void) | undefined;
    const checked = new Promise<void>((done) => (release = done));
    Object.assign(source, {
      apiKey: async (...args: Parameters<typeof accepted>) => {
        await checked;
        return accepted(...args);
      },
    });
    const m = await open(source);
    await m.keys("Groq{Enter}");
    await m.keys("sk-groq-2{Enter}");
    expect(m.frame()).toContain("Checking the key with Groq...");
    await m.keys("{Enter}");
    release?.();
    await m.settle();
    expect(source.keys).toHaveLength(1);
    expect(m.frame()).toContain("Signed in to Groq. The key is saved.");
  });
});

/** Groq's answer stretched to 30 models, the account starting on the fourth. */
const longList = () => {
  const source = seededSource();
  const accepted = source.apiKey.bind(source);
  Object.assign(source, {
    apiKey: async (...args: Parameters<typeof accepted>) => {
      const answer = await accepted(...args);
      const base = answer.models?.[0];
      if (base === undefined) throw new Error("Groq lists no model");
      const models = Array.from({ length: 30 }, (_, i) => ({
        ...base,
        model: `groq-m${i + 1}`,
        name: `Groq Model ${i + 1}`,
        key: `${base.credentialId}/groq-m${i + 1}`,
      }));
      return { ...answer, models, start: models[3]?.key };
    },
  });
  return source;
};
const signIn = async (source: ReturnType<typeof longList>) => {
  const m = await open(source);
  await m.keys("Groq{Enter}");
  await m.keys("sk-groq-2{Enter}");
  await m.settle();
  return m;
};

describe("the models an accepted key lists", () => {
  it("starts on the account's model at once, so Continue leaves a model that sends", async () => {
    const source = longList();
    await signIn(source);
    expect(source.selected.map((pick) => [pick.entry.model, pick.asDefault])).toEqual([
      ["groq-m4", true],
    ]);
  });

  it("starts on the highlighted model when Enter is pressed after the arrows", async () => {
    const source = longList();
    const m = await signIn(source);
    await m.keys("{ArrowDown}{ArrowDown}{Enter}");
    await m.settle();
    expect(source.selected.at(-1)?.entry.model).toBe("groq-m6");
  });

  it("says how many models are not shown yet and loads them, and a search finds any", async () => {
    const source = longList();
    const m = await signIn(source);
    expect(m.frame()).not.toContain("Groq Model 30");
    expect(m.frame()).toMatch(/Show \d+ more \(\d+ left\)/u);
    await m.keys("Model 30");
    await m.settle();
    expect(m.frame()).toContain("Groq Model 30");
    await m.keys("{Enter}");
    await m.settle();
    expect(source.selected.at(-1)?.entry.model).toBe("groq-m30");
  });
});

/** The sheet's outline: the columns of its top edge and the rows from it to its bottom edge. */
const outline = (frame: string) => {
  const lines = frame.split("\n");
  const top = lines.findIndex((line) => line.includes("▄▄▄▄"));
  const bottom = lines.findLastIndex((line) => line.includes("▀▀▀▀") && !line.includes("▐"));
  const edge = lines[top] ?? "";
  return { left: edge.indexOf("▄"), right: edge.lastIndexOf("▄"), top, bottom };
};

describe("the sign-in sheet's size", () => {
  it("keeps one size and place from the provider list through the key form", async () => {
    for (const [columns, rows] of [
      [120, 40],
      [80, 24],
    ] as const) {
      const m = await mountModels(seededSource(), {}, { columns, rows });
      await m.actions.run("provider.login");
      await m.settle();
      const list = outline(m.frame());
      await m.keys("Groq{Enter}");
      await m.settle();
      expect(m.frame()).toContain("Save key");
      expect(outline(m.frame())).toEqual(list);
    }
  });
});
