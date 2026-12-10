import { describe, expect, it } from "vitest";
import { mountModels, seededSource } from "./harness.tsx";

const open = async (source: ReturnType<typeof seededSource>) => {
  const m = await mountModels(source, {}, { rows: 60 });
  await m.actions.run("provider.login");
  await m.settle();
  return m;
};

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
