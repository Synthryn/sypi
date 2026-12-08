import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RoleBinding } from "../../../../../apps/sypi/src/config/domains/model-roles.ts";
import {
  capLevel,
  parseJudgement,
  withAutoEffort,
} from "../../../../../apps/sypi/src/features/effort/auto.ts";
import type { Level } from "../../../../../apps/sypi/src/features/effort/model.ts";
import { modelLabel } from "../../../../../apps/sypi/src/features/effort/status.ts";
import type {
  ControlResult,
  RuntimeControl,
  SideOutcome,
} from "../../../../../apps/sypi/src/runtime/control.ts";
import type { ModelEntry } from "../../../../../apps/sypi/src/runtime/models.ts";
import { inMemoryModels } from "../../../../../apps/sypi/src/runtime/models-memory.ts";
import { createAppStore } from "../../../../../apps/sypi/src/state/app-state.ts";

const entry: ModelEntry = {
  key: "credential-demo/m",
  credentialId: "credential-demo",
  provider: "demo",
  providerLabel: "Demo",
  billing: "API billing",
  model: "demo-m",
  name: "Demo M",
  contextWindow: null,
  maxOutputTokens: null,
  tools: true,
  vision: null,
  efforts: ["low", "medium", "high", "xhigh"],
  thinking: [],
  pricing: null,
};

type Judge = (askId: string, role: string, material: string) => Promise<SideOutcome>;

function setup(
  judge: Judge,
  options: {
    effortDefault?: string;
    ceiling?: Level;
    timeoutMs?: number;
    fast?: boolean;
    model?: ModelEntry;
    startControls?: { effort: string };
  } = {},
) {
  const model = options.model ?? entry;
  const source = inMemoryModels({
    providers: [
      {
        id: "demo",
        flow: "api-key",
        label: "Demo",
        requires: [],
        secretOptional: false,
        accounts: [
          {
            credentialId: "credential-demo",
            accountId: "demo",
            model: "demo-m",
            billing: "API billing",
          },
        ],
      },
    ],
    models: [model],
    current: model.key,
  });
  const sent: { text: string; effort: string | undefined }[] = [];
  const asked: { role: string; material: string }[] = [];
  const cancelled: string[] = [];
  const base = {
    send: async (text: string): Promise<ControlResult> => {
      sent.push({ text, effort: (await source.controls())?.effort });
      return { ok: true };
    },
    handoff: {
      summarize: (askId: string, request: { role: string; material: string }) => {
        asked.push({ role: request.role, material: request.material });
        return judge(askId, request.role, request.material);
      },
    },
    side: {
      cancel: (askId: string) => {
        cancelled.push(askId);
        return Promise.resolve({ ok: true } as ControlResult);
      },
    },
  } as unknown as RuntimeControl;
  const app = createAppStore({ themeId: "t", runtime: { profile: "p", model: "Demo M" } } as never);
  const control = withAutoEffort(base, {
    source,
    config: () => ({
      effortDefault: options.effortDefault ?? "auto",
      effortAutoCeiling: options.ceiling ?? "high",
      effortAutoTimeoutMs: options.timeoutMs ?? 4000,
      effortBudgets: {},
    }),
    roles: () => (options.fast === false ? {} : { fast: {} as RoleBinding }),
    app,
  });
  return { control, source, sent, asked, cancelled, app };
}

const answers =
  (text: string): Judge =>
  () =>
    Promise.resolve({ status: "answered", text });

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("automatic effort", () => {
  it("parses the judge's word and holds it to the ceiling", () => {
    expect(parseJudgement("  **High**.")).toBe("high");
    expect(parseJudgement("no idea")).toBeUndefined();
    expect(capLevel("max", "high")).toBe("high");
    expect(capLevel("low", "high")).toBe("low");
  });

  it("sends the prompt on the level the fast-role judge names and shows it", async () => {
    const t = setup(answers("medium"));
    await t.control.send("rename this variable");
    expect(t.asked).toEqual([{ role: "fast", material: "rename this variable" }]);
    expect(t.sent).toEqual([{ text: "rename this variable", effort: "medium" }]);
    expect(modelLabel(t.app.get().runtime, "{model} ({effort})")).toBe("Demo M (auto→medium)");
    // Each prompt gets its own rating.
    const harder = setup(answers("high"));
    await harder.control.send("first");
    expect(harder.sent[0]?.effort).toBe("high");
  });

  it("caps the judged level at effort.autoCeiling, and lets a higher ceiling through", async () => {
    const capped = setup(answers("max"), { ceiling: "medium" });
    await capped.control.send("hard");
    expect(capped.sent[0]?.effort).toBe("medium");
    const open = setup(answers("max"), { ceiling: "max" });
    await open.control.send("hard");
    expect(open.sent[0]?.effort).toBe("xhigh"); // max is the model's highest word
  });

  it("goes out on the level in use when the judge outlasts effort.autoTimeoutMs", async () => {
    const t = setup(() => new Promise(() => undefined), { timeoutMs: 500 });
    const done = t.control.send("slow judge");
    await vi.advanceTimersByTimeAsync(499);
    expect(t.sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await expect(done).resolves.toEqual({ ok: true });
    expect(t.sent).toEqual([{ text: "slow judge", effort: undefined }]);
    expect(t.cancelled).toHaveLength(1);
    expect(t.app.get().runtime?.effort).toBe("auto");
  });

  it("keeps the last chosen level when a later judgement fails or is unreadable", async () => {
    let next: Judge = answers("high");
    const t = setup((...args) => next(...args));
    await t.control.send("one");
    next = () => Promise.reject(new Error("provider down"));
    await t.control.send("two");
    next = answers("¯\\_(ツ)_/¯");
    await t.control.send("three");
    next = () => Promise.resolve({ status: "failed", reason: "x" });
    await t.control.send("four");
    expect(t.sent.map((s) => s.effort)).toEqual(["high", "high", "high", "high"]);
    expect(t.app.get().runtime?.effort).toBe("auto→high");
  });

  it("makes no judge call when the level is not auto, was set by the person, or there is no fast role", async () => {
    const fixed = setup(answers("low"), { effortDefault: "high" });
    await fixed.control.send("a");
    const noFast = setup(answers("low"), { fast: false });
    await noFast.control.send("b");
    const mine = setup(answers("low"));
    await mine.source.select(entry, { effort: "max" }, false);
    await mine.control.send("c");
    const plain = setup(answers("low"), { model: { ...entry, efforts: [] } });
    await plain.control.send("d");
    for (const t of [fixed, noFast, mine, plain]) expect(t.asked).toEqual([]);
    expect(mine.sent[0]?.effort).toBe("max");
    expect(fixed.sent).toHaveLength(1);
    expect(noFast.sent).toEqual([{ text: "b", effort: undefined }]);
  });

  it("keeps each message on the level chosen for it when prompts are sent together", async () => {
    const levels: Record<string, string> = { first: "low", second: "high" };
    const t = setup((_id, _role, material) =>
      Promise.resolve({ status: "answered", text: levels[material] ?? "low" }),
    );
    await Promise.all([t.control.send("first"), t.control.send("second")]);
    expect(t.sent).toEqual([
      { text: "first", effort: "low" },
      { text: "second", effort: "high" },
    ]);
  });
});
