import type { ReactElement } from "react";
import { ThemeProvider } from "@synthryn/sytui";
import { render, type ScrollFeel } from "@synthryn/sytui/testing";
import { shippedActionRegistry } from "../../../../helpers/shipped-actions.ts";
import type {
  ApprovalChoice,
  ApprovalReview,
  ControlResult,
  RuntimeControl,
} from "../../../../../apps/sypi/src/runtime/control.ts";
import { shellKeys } from "../../../../../apps/sypi/src/shell/shell-keys.ts";
import { createSlotRegistry, drawnAs } from "../../../../../apps/sypi/src/slots/registry.ts";
import { Slot, SlotsProvider, UiModeProvider } from "../../../../../apps/sypi/src/slots/slot.tsx";
import { createAppStore } from "../../../../../apps/sypi/src/state/app-state.ts";
import { createClientStore } from "../../../../../apps/sypi/src/state/client-store.ts";
import type { ApprovalDetail } from "../../../../../apps/sypi/src/state/entities.ts";
import type { UiEvent } from "../../../../../apps/sypi/src/state/events.ts";
import { useStore } from "../../../../../apps/sypi/src/state/store.ts";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import { EnvironmentProvider } from "../../../../../apps/sypi/src/theme/context.tsx";
import { tailwindThemeCss, themeVariables } from "../../../../../apps/sypi/src/theme/css.ts";
import { applyOverrides, buildCatalog } from "../../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../../apps/sypi/src/theme/themes/builtin.ts";
import { approvalsFeature } from "../../../../../apps/sypi/src/features/approvals/index.ts";

const SESSION = "s1";
type Draft<E> = E extends UiEvent ? Omit<E, "sessionId" | "seq"> : never;

class FakeControl implements RuntimeControl {
  readonly answers: [string, ApprovalChoice][] = [];
  result: ControlResult = { ok: true };
  send(): Promise<ControlResult> {
    return Promise.resolve({ ok: true });
  }
  shell(): Promise<ControlResult> {
    return Promise.resolve({ ok: false, reason: "not under test" });
  }
  stop(): Promise<ControlResult> {
    return Promise.resolve({ ok: true });
  }
  readonly patterns: (string | undefined)[] = [];
  /** The change-by-change selection each answer carried, in answer order; `undefined` for none. */
  readonly reviews: (ApprovalReview | undefined)[] = [];
  approve(
    approvalId: string,
    choice: ApprovalChoice,
    pattern?: string,
    review?: ApprovalReview,
  ): Promise<ControlResult> {
    this.answers.push([approvalId, choice]);
    this.reviews.push(review);
    if (pattern !== undefined) this.patterns.push(pattern);
    return Promise.resolve(this.result);
  }
}

export const EDIT: ApprovalDetail = {
  tool: "edit",
  arguments: "path: src/app.ts\nline two\nline three",
  scope: "edits to src/app.ts",
};

/** A request that hides part of itself: it can only be allowed after "Show all". */
export const SECRET_EDIT: ApprovalDetail = {
  ...EDIT,
  arguments: "path: src/app.ts\napi_key: sk-live-1234\nline three",
};

export const COMMAND: ApprovalDetail = {
  tool: "command",
  session: true,
  arguments: "command: npm test\ndirectory: /work/project",
  scope: "this exact command",
};

const catalog = buildCatalog(builtinThemes());

export async function mount(
  settings: Record<string, Record<string, unknown>> = {},
  rows = 16,
  columns = 80,
  /** A sheet drawn beside the dock, as the shell draws one over the page. */
  sheet?: ReactElement,
  noColor = false,
  /** How scrolling feels: by itself a test's wheel moves one row a notch, and nothing glides. */
  scrollFeel?: ScrollFeel,
) {
  // Transitions would move a button between finding it and pressing it. No press guard unless a test sets one.
  const config = createStore(
    testConfig({
      ...settings,
      ask: { permissionGuardMillis: 0, ...settings["ask"] },
      progress: { reduceMotion: true, ...settings["progress"] },
    }),
  );
  const client = createClientStore({ schedule: () => () => undefined });
  const control = new FakeControl();
  const { feature, approvals } = approvalsFeature({ client, control, config });
  const slots = createSlotRegistry();
  const actions = shippedActionRegistry();
  feature.install({
    slots,
    client,
    app: createAppStore({ themeId: "synthryn", runtime: undefined }),
    config,
    actions,
  });
  const base = catalog.get(config.get().theme.id);
  if (base === undefined) throw new Error("theme missing");
  const theme = applyOverrides(base, {});
  function Harness(): ReactElement {
    const current = useStore(config, (value) => value);
    return (
      <ThemeProvider theme={themeVariables(theme)} mode={theme.scheme}>
        <SlotsProvider value={slots}>
          <EnvironmentProvider value={{ theme, config: current, actions, graphics: false }}>
            <UiModeProvider value={drawnAs(current.ui.mode)}>
              <div
                // The shell's own keys: they reach a card in an open sheet, where the page's do not.
                {...shellKeys(actions, false)}
                className="flex flex-col h-full w-full bg-canvas text-ink"
              >
                <Slot id="approval" />
                {sheet}
              </div>
            </UiModeProvider>
          </EnvironmentProvider>
        </SlotsProvider>
      </ThemeProvider>
    );
  }
  const view = await render(<Harness />, {
    columns,
    rows,
    ...(noColor ? { styleEnvironment: { noColor } } : {}),
    ...(scrollFeel ? { scrollFeel } : {}),
    tailwind: { theme: tailwindThemeCss(theme) },
  });
  let seq = 0;
  const push = async (event: Draft<UiEvent>) => {
    client.push({ ...event, sessionId: SESSION, seq: ++seq });
    client.flush();
    await view.rerender(<Harness />);
  };
  await push({ type: "session.opened", title: "Work" });
  client.switchSession(SESSION);
  const ask = (approvalId: string, detail: ApprovalDetail | undefined = EDIT) =>
    push({
      type: "approval.requested",
      approvalId,
      prompt: approvalId,
      ...(detail ? { detail } : {}),
    });
  const resolve = (approvalId: string) =>
    push({ type: "approval.resolved", approvalId, approved: true });
  const refresh = () => view.rerender(<Harness />);
  return { view, config, control, actions, approvals, ask, resolve, push, refresh };
}

export type Mounted = Awaited<ReturnType<typeof mount>>;

/** The words on screen without what the wrapping put between them: card borders, breaks, indentation. */
export const said = (t: Mounted): string => t.view.frame().replace(/[\u2502\s]+/gu, "");

const ALLOWS = [/^Allow once/u, /^Allow for session/u, /^Always allow/u, /^Apply/u];
const MENU = [
  /^Allow once/u,
  /^Allow for session/u,
  /^Always allow(?! this| these)/u,
  /^Always allow these arguments/u,
  /^Always allow this program/u,
];

/** Tries to allow the waiting request by every way the card has: each key, held; each button; each menu entry. A try may scroll: `look` runs after each. */
export async function allowEveryWay(t: Mounted, look = (): void => undefined): Promise<void> {
  const settled = async (): Promise<void> => {
    await t.refresh();
    look();
  };
  for (const action of ["allowOnce", "allowSession", "allowAlways"])
    for (let held = 0; held < 3; held++) {
      await t.actions.run(`approval.${action}`);
      await settled();
    }
  for (const name of ALLOWS) {
    const button = t.view.queryByRole("button", { name });
    if (button !== null) await t.view.user.press(button);
    await settled();
  }
  for (const name of MENU) {
    const menu = t.view.queryByRole("button", { name: "More answers" });
    if (menu === null) return;
    await t.view.user.press(menu);
    const entry = t.view.queryByRole("menuitem", { name });
    // A press beside the menu closes it. A lone Escape could be read as one key with the next press.
    if (entry === null) await t.view.user.pointer({ column: 0, row: 0, action: "click" });
    else await t.view.user.press(entry);
    await settled();
  }
}

/** Reads the card from top to end with keys, trying `allow` at each step; whether all of `ends` was on screen by the time it was allowed. */
export async function allowedAfter(
  t: Mounted,
  ends: readonly string[],
  allow: (t: Mounted, look: () => void) => unknown = allowEveryWay,
  by: "scrollDown" | "pageDown" = "scrollDown",
): Promise<boolean> {
  const seen = new Set<string>();
  const look = (): void => {
    // What was on screen before the press that allowed it.
    if (t.control.answers.length > 0) return;
    const now = said(t);
    for (const end of ends) if (now.includes(end.replaceAll(" ", ""))) seen.add(end);
  };
  for (let step = 0; step < 400; step++) {
    look();
    await allow(t, look);
    if (t.control.answers.length > 0) return seen.size === ends.length;
    await t.refresh();
    look();
    await t.actions.run(`approval.${by}`);
    await t.refresh();
  }
  throw new Error(`never allowed:\n${t.view.frame()}`);
}
