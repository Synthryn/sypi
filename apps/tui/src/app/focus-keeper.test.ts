import { expect, it, vi } from "vitest";
import { keepPreferredFocus } from "./focus-keeper.ts";

// A stand-in for the SyTUI app: it owns focus, input counting and the focus order, the
// three facts the keeper reads. Its focus() accepts only nodes in the current order.
function terminal(order: bigint[], focused: bigint | null) {
  const state = { order, focused, inputs: 0, requests: [] as bigint[], app: "active" };
  const app = {
    snapshot: {
      get inputEvents() {
        return state.inputs;
      },
      get state() {
        return state.app;
      },
    },
    interaction: {
      get snapshot() {
        return { focusedNodeId: state.focused, terminalFocused: true, viewport: null };
      },
      get artifacts() {
        return { focusOrder: state.order };
      },
      focus(nodeId: bigint) {
        state.requests.push(nodeId);
        if (!state.order.includes(nodeId)) {
          return { ok: false as const, error: { code: "interaction-focus-invalid" } };
        }
        state.focused = nodeId;
        return { ok: true as const, value: nodeId };
      },
    },
    whenIdle: () => Promise.resolve(),
  };
  return { state, app: app as unknown as Parameters<typeof keepPreferredFocus>[0] };
}

async function settle(check: () => void) {
  check();
  await Promise.resolve();
  await Promise.resolve();
}

const QUIT = 1n;
const COMPOSER = 2n;
const BUTTON = 3n;

it("moves the startup fallback from Quit to the composer", async () => {
  const { state, app } = terminal([QUIT, COMPOSER], QUIT);
  await settle(keepPreferredFocus(app, () => "2").check);
  expect(state.focused).toBe(COMPOSER);
});

it("keeps focus the user moved by key or pointer", async () => {
  const { state, app } = terminal([QUIT, COMPOSER], QUIT);
  const keeper = keepPreferredFocus(app, () => "2");
  await settle(keeper.check);
  state.inputs += 1;
  state.focused = QUIT;
  await settle(keeper.check);
  expect(state.focused).toBe(QUIT);
  expect(state.requests).toEqual([COMPOSER]);
});

it("returns to the composer when the node the user pressed disappears", async () => {
  const { state, app } = terminal([QUIT, BUTTON], BUTTON);
  const keeper = keepPreferredFocus(app, () => "2");
  await settle(keeper.check);
  expect(state.focused).toBe(BUTTON);
  // Finishing onboarding: the pressed button leaves and the framework falls back to Quit.
  state.inputs += 1;
  state.order = [QUIT, COMPOSER];
  state.focused = QUIT;
  await settle(keeper.check);
  expect(state.focused).toBe(COMPOSER);
});

it("keeps the invoker a dismissed dialog restored", async () => {
  const SEARCH = 4n;
  const DIALOG = 5n;
  const { state, app } = terminal([QUIT, SEARCH, COMPOSER], COMPOSER);
  const keeper = keepPreferredFocus(app, () => "2");
  await settle(keeper.check);
  // The user opens Search; its dialog takes focus.
  state.inputs += 1;
  state.order = [QUIT, SEARCH, COMPOSER, DIALOG];
  state.focused = DIALOG;
  await settle(keeper.check);
  // Escape closes the dialog and SyTUI restores Search, which opened it.
  state.inputs += 1;
  state.order = [QUIT, SEARCH, COMPOSER];
  state.focused = SEARCH;
  await settle(keeper.check);
  expect(state.focused).toBe(SEARCH);
  expect(state.requests).toEqual([]);
});

it("leaves focus unchanged when the composer is not rendered", async () => {
  const { state, app } = terminal([QUIT, BUTTON], QUIT);
  await settle(keepPreferredFocus(app, () => "2").check);
  expect(state.focused).toBe(QUIT);
});

it("waits for the app to open before correcting the startup fallback", async () => {
  vi.useFakeTimers();
  try {
    const { state, app } = terminal([QUIT, COMPOSER], QUIT);
    state.app = "opening";
    const keeper = keepPreferredFocus(app, () => "2");
    keeper.check();
    await vi.advanceTimersByTimeAsync(100);
    expect(state.requests).toEqual([]);
    state.app = "active";
    await vi.advanceTimersByTimeAsync(100);
    expect(state.focused).toBe(COMPOSER);
    keeper.dispose();
  } finally {
    vi.useRealTimers();
  }
});

it("focuses a requested control once, even after the user moved focus", async () => {
  const { state, app } = terminal([QUIT, COMPOSER, BUTTON], COMPOSER);
  const pending = ["3"];
  const keeper = keepPreferredFocus(
    app,
    () => "2",
    () => pending.shift(),
  );
  state.inputs += 1;
  await settle(keeper.check);
  expect(state.focused).toBe(BUTTON);
  state.inputs += 1;
  state.focused = COMPOSER;
  await settle(keeper.check);
  expect(state.focused).toBe(COMPOSER);
  expect(state.requests).toEqual([BUTTON]);
});

it("returns a key to the composer before the busy app becomes idle", async () => {
  const { state, app } = terminal([QUIT, BUTTON, COMPOSER], BUTTON);
  const keeper = keepPreferredFocus(app, () => "2");
  await settle(keeper.check);
  // Streaming continues after an approval decision, so the app never reports idle.
  app.whenIdle = () => new Promise<void>(() => {});
  state.inputs += 1;
  state.order = [QUIT, COMPOSER];
  state.focused = QUIT;
  keeper.check();
  expect(state.focused).toBe(QUIT);
  keeper.beforeKey();
  expect(state.focused).toBe(COMPOSER);
});

it("corrects a fallback from later frames while an earlier idle wait is still pending", async () => {
  const { state, app } = terminal([QUIT, BUTTON, COMPOSER], BUTTON);
  const keeper = keepPreferredFocus(app, () => "2");
  await settle(keeper.check);
  app.whenIdle = () => new Promise<void>(() => {});
  // The approval decision removes its button while the turn keeps streaming.
  state.inputs += 1;
  keeper.check();
  state.order = [QUIT, COMPOSER];
  state.focused = QUIT;
  keeper.check();
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(state.focused).toBe(COMPOSER);
});
