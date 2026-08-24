import {
  createApp,
  type AppSource,
  type RenderContext,
  type SytuiInputEvent,
  type SytuiInputReadReceipt,
  type SytuiActionHandlers,
  type SytuiApp,
  type SytuiAppOptions,
  type SytuiJobControlHooks,
  type SytuiProcessSignal,
  type UIElement,
} from "sytui";
import { Button, createActionBinding, Stack, Text } from "sytui/ui";

const INITIAL_VIEWPORT = Object.freeze({ columns: 80, rows: 24 });
const ROOT_STYLE = Object.freeze({
  layout: Object.freeze({
    direction: "column" as const,
    width: Object.freeze({ kind: "fraction" as const, weight: 1 }),
    height: Object.freeze({ kind: "fraction" as const, weight: 1 }),
    padding: 1,
  }),
});

interface SmokeState {
  readonly keyboard: string;
  readonly resize: string;
  readonly viewport: Readonly<{ readonly columns: number; readonly rows: number }>;
}

interface SmokeSource extends AppSource<SmokeState> {
  recordKeyboard(key: string): void;
  recordResize(columns: number, rows: number): void;
}

type SmokeExitMode = "q" | "ctrl-c" | "eof" | "probe" | "split" | "suspend" | "job-control";

/**
 * A deliberately small application used only by the external PTY harness.
 * Every state transition goes through the public source and facade contracts.
 */
export function createSmokeSource(): SmokeSource {
  let state: SmokeState = Object.freeze({
    keyboard: "waiting",
    resize: "waiting",
    viewport: INITIAL_VIEWPORT,
  });
  let disposed = false;
  const listeners = new Set<() => void>();

  const notify = (): void => {
    if (disposed) return;
    for (const listener of listeners) listener();
  };

  const update = (next: SmokeState): void => {
    if (disposed) return;
    state = Object.freeze(next);
    notify();
  };

  return {
    getSnapshot: () => state,
    subscribe(listener) {
      if (disposed) return () => undefined;
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    render(snapshot, context?: RenderContext): UIElement {
      const viewport = context?.viewport ?? snapshot.viewport;
      return renderSmokeView(snapshot, viewport);
    },
    dispose: () => {
      disposed = true;
      listeners.clear();
    },
    recordKeyboard: (key) => update({ ...state, keyboard: key, viewport: state.viewport }),
    recordResize: (columns, rows) => {
      const viewport = Object.freeze({ columns, rows });
      update({ ...state, resize: `${columns}x${rows}`, viewport });
    },
  };
}

function renderSmokeView(
  state: SmokeState,
  viewport: Readonly<{ readonly columns: number; readonly rows: number }>,
): UIElement {
  return Stack({
    id: 1n,
    style: ROOT_STYLE,
    children: [
      Text({ text: "sytui pty smoke", tone: "accent" }),
      Text({ text: `keyboard ${state.keyboard}` }),
      Text({ text: `resize ${state.resize}` }),
      Text({ text: `viewport ${viewport.columns}x${viewport.rows}`, tone: "muted" }),
      Button({
        id: 2n,
        label: "acknowledge keyboard",
        commandId: "pty.ack",
        bindings: [
          createActionBinding({
            commandId: "pty.ack",
            title: "acknowledge keyboard",
            keyboardRoutes: [{ keys: ["Enter"] }],
            pointerRoutes: [{ gesture: "activate", button: "primary" }],
          }),
        ],
        children: Text({ text: "[ press enter ]", tone: "success" }),
      }),
    ],
  });
}

export async function runSmokeApp(mode: SmokeExitMode = readExitMode()): Promise<void> {
  const source = createSmokeSource();
  let app: SytuiApp<SmokeState> | undefined;
  const keepAlive = mode === "job-control" ? setInterval(() => undefined, 1_000) : undefined;
  const processLike = globalThis as typeof globalThis & {
    readonly process?: Readonly<{
      readonly on?: (signal: string, listener: () => void) => unknown;
      readonly removeListener?: (signal: string, listener: () => void) => unknown;
    }>;
  };
  const processBoundary = processLike.process;
  if (processBoundary?.on === undefined || processBoundary.removeListener === undefined) {
    throw new Error("PTY smoke process signal boundary is unavailable");
  }
  const processHooks = {
    on: (signal: SytuiProcessSignal, listener: () => void): unknown =>
      processBoundary.on(signal, listener),
    removeListener: (signal: SytuiProcessSignal, listener: () => void): unknown =>
      processBoundary.removeListener(signal, listener),
  };
  const jobControlHooks: SytuiJobControlHooks = {
    on: (signal, listener): unknown => processBoundary.on(signal, listener),
    removeListener: (signal, listener): unknown => processBoundary.removeListener(signal, listener),
  };

  const actions: SytuiActionHandlers = Object.freeze({
    "pty.ack": () => source.recordKeyboard("enter"),
  });
  const appOptions = {
    source,
    actions,
    advanced: {
      onRead: (receipt: SytuiInputReadReceipt): void => {
        const event = receipt.events.find(
          (candidate) =>
            isQuitEvent(candidate) ||
            (mode === "probe" && isProbeReply(candidate)) ||
            (mode === "split" && isSplitKey(candidate)) ||
            (mode === "suspend" && isSuspendKey(candidate)),
        );
        if (event === undefined) return;
        setTimeout(() => {
          const closeOperation = app?.close();
          if (closeOperation !== undefined) void closeOperation.catch(() => undefined);
        }, 0);
      },
      ...(mode === "job-control"
        ? {
            interrupts: {
              jobControl: true,
              jobControlStop: (): void => undefined,
              jobControlSource: jobControlHooks,
              process: processHooks,
            },
          }
        : {}),
      ...(mode === "eof" ? { rawMode: false } : {}),
    },
    interactionOptions: {
      onKey: (event: { readonly key: string }): boolean => {
        source.recordKeyboard(event.key);
        return true;
      },
      onResize: (event: { readonly columns: number; readonly rows: number }): void => {
        source.recordResize(event.columns, event.rows);
      },
    },
    render: {
      defaultViewport: INITIAL_VIEWPORT,
    },
  } satisfies SytuiAppOptions<SmokeState>;
  app = createApp(appOptions);
  const receipt = await app.run();
  if (keepAlive !== undefined) clearInterval(keepAlive);
  const expectedOutcome = mode === "eof" ? "eof" : "closed";
  if (receipt.outcome !== expectedOutcome) {
    throw new Error(`PTY smoke expected ${expectedOutcome}, ended with ${receipt.outcome}`);
  }
  const runningApp = app;
  if (runningApp === undefined) throw new Error("PTY smoke app was not created");
  const [firstClose, secondClose] = await Promise.all([runningApp.close(), runningApp.close()]);
  if (firstClose.outcome !== "closed" || secondClose.outcome !== "closed") {
    throw new Error("PTY smoke close was not idempotent");
  }
}

function isQuitEvent(event: SytuiInputEvent): boolean {
  return event.type === "text" ? event.text === "q" : event.type === "key" && event.key === "q";
}

function readExitMode(): SmokeExitMode {
  const processLike = globalThis as typeof globalThis & {
    readonly process?: Readonly<{ readonly argv?: readonly unknown[] }>;
  };
  const argument = processLike.process?.argv?.[2];
  if (argument === "--ctrl-c") return "ctrl-c";
  if (argument === "--eof") return "eof";
  if (argument === "--probe") return "probe";
  if (argument === "--split") return "split";
  if (argument === "--suspend") return "suspend";
  if (argument === "--job-control") return "job-control";
  return "q";
}

function isProbeReply(event: SytuiInputEvent): boolean {
  return event.type === "reply" && event.kind === "osc" && event.command === "1";
}

function isSplitKey(event: SytuiInputEvent): boolean {
  return event.type === "key" && event.key === "up";
}

function isSuspendKey(event: SytuiInputEvent): boolean {
  return event.type === "key" && event.key === "z" && event.modifiers.includes("ctrl");
}

await runSmokeApp();
