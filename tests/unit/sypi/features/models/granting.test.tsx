import { beforeEach, describe, expect, it, vi } from "vitest";
import { GUARDED, pause, SMALL, tabTo, unseenWhenGranted, words } from "../../ui/reading.ts";
import { AGENT_RELEASE, mountModels, seededSource } from "./harness.tsx";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  return () => vi.useRealTimers();
});

type Size = readonly [number, number];
/** Types `name` into the open list's search field and picks it; the list comes once its source answered. */
const find = async (m: Awaited<ReturnType<typeof mountModels>>, name: string) => {
  await vi.waitFor(async () => {
    await m.settle();
    expect(m.focused()).not.toBeNull();
  });
  await m.keys(name);
  expect(m.frame()).toContain(name);
  await m.keys("{Enter}");
  await pause();
};

/** The sign-in sheet of `provider`, opened from the provider list. */
const open = async (
  source: ReturnType<typeof seededSource>,
  provider: string,
  [columns, rows]: Size,
  models: Record<string, unknown> = {},
) => {
  const m = await mountModels(
    source,
    { ...GUARDED, models: { pickerWidth: 90, ...models } },
    { columns, rows },
  );
  await m.actions.run("provider.login");
  await find(m, provider);
  return m;
};
type Mounted = Awaited<ReturnType<typeof open>>;

/** What was never on screen by the time the button `name` granted. */
const unseen = async (m: Mounted, name: RegExp, all: readonly string[], granted: () => boolean) => {
  const first = m.view.frame();
  await tabTo(m, name);
  const missed = await unseenWhenGranted(m, all, granted);
  return missed.filter((word) => !first.includes(word));
};

const installed = (source: ReturnType<typeof seededSource>) => () =>
  source.agentCalls.some((call) => call.startsWith("install"));

describe("installing a provider's agent", () => {
  const all = words(90);
  const card = async (source: ReturnType<typeof seededSource>, size: Size) => {
    const m = await open(source, "Agent host", size);
    await m.press(/Start sign-in/u);
    await pause();
    return m;
  };

  it.each(SMALL)("waits until all of the release was shown, at %i x %i", async (...size) => {
    const source = seededSource({}, false, {
      ...AGENT_RELEASE,
      executes: all.slice(0, 30).join(" "),
      verification: all.slice(30, 60).join(" "),
      runs: all.slice(60).join(" "),
    });
    const m = await card(source, size);
    const texts = [...all, "Version:", "License:", "downloaded"];
    expect(await unseen(m, /Show rest|Install this/u, texts, installed(source))).toEqual([]);
  });

  it("takes one press where all of it fits", async () => {
    const source = seededSource();
    const m = await card(source, [100, 30]);
    await m.press(/Install this release/u);
    expect(installed(source)()).toBe(true);
  });
});

describe("sending prompts to another host", () => {
  const card = async (host: string, size: Size) => {
    const source = seededSource();
    const m = await open(source, "Custom endpoint", size, {
      signInModels: "custom=m1",
      signInUrls: `custom=https://${host}/v1/chat/completions`,
    });
    await m.press(/^Sign in$/u);
    await pause();
    return { m, source };
  };

  it.each(SMALL)("waits until the whole address was shown, at %i x %i", async (...size) => {
    const all = words(28);
    const { m, source } = await card(`${all.join(".")}.example.com`, size);
    const granted = () => source.keys.length > 0;
    expect(await unseen(m, /Show rest|^Allow$/u, all, granted)).toEqual([]);
  });

  it("takes one press where all of it fits", async () => {
    const { m, source } = await card("llm.example.com", [100, 30]);
    await m.press(/^Allow$/u);
    expect(source.keys).toHaveLength(1);
  });
});

describe("sending the history to another account", () => {
  const question = async (notice: string, [columns, rows]: Size) => {
    const source = seededSource();
    const m = await mountModels(
      source,
      { ...GUARDED, models: { pickerWidth: 90, destinationNotice: notice } },
      { columns, rows },
    );
    await m.actions.run("model.pick");
    await find(m, "alpha");
    return { m, source };
  };

  it.each(SMALL)("waits until all of the notice was shown, at %i x %i", async (...size) => {
    const all = words(200);
    const { m, source } = await question(all.join(" "), size);
    const granted = () => source.selected.length > 0;
    expect(await unseenWhenGranted(m, all, granted)).toEqual([]);
  });

  it("takes one press where all of it fits", async () => {
    const { m, source } = await question("{from} => {to}", [100, 30]);
    await m.keys("{Enter}");
    expect(source.selected).toHaveLength(1);
  });
});
