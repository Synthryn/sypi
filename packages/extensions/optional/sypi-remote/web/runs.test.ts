import type { BrowserTestGlobals } from "../browser-test-globals.js";

import { readFileSync } from "node:fs";
import { parseHTML } from "linkedom";
import { afterEach, describe, expect, it } from "vitest";
import {
  MAX_RENDERED_RUNS,
  createRunsView,
  formatElapsed,
  normalizeRunsSnapshot,
  renderRunsMarkup,
  statusLabel,
} from "./runs.js";

function snapshot(records: readonly Record<string, unknown>[], capabilities?: unknown) {
  return {
    session: { id: "session-1" },
    agents: [{ sessionId: "session-1", availableAgents: ["coder", "reviewer"], records }],
    ...(capabilities === undefined ? {} : { capabilities }),
  };
}

const browserGlobal = globalThis as unknown as BrowserTestGlobals & Record<string, unknown>;
const DOM_GLOBALS = [
  "document",
  "Element",
  "HTMLButtonElement",
  "HTMLFormElement",
  "HTMLInputElement",
  "HTMLSelectElement",
  "HTMLTextAreaElement",
  "CustomEvent",
  "Event",
  "FormData",
] as const;
const previousGlobals = new Map<string, unknown>();
const selectionByInput = new WeakMap<object, { start: number; end: number }>();

class FormDataFromForm {
  readonly #values = new Map<string, string>();

  constructor(form: Element) {
    for (const field of form.querySelectorAll("input,select,textarea")) {
      const name = field.getAttribute("name");
      if (!name) continue;
      const type = field.getAttribute("type");
      const control = field as unknown as { readonly checked?: unknown; readonly value?: unknown };
      if (type === "checkbox" && control.checked !== true && !field.hasAttribute("checked"))
        continue;
      const value =
        type === "checkbox"
          ? (field.getAttribute("value") ?? "on")
          : field.localName === "select"
            ? (field.querySelector("option[selected]")?.getAttribute("value") ??
              field.querySelector("option")?.getAttribute("value") ??
              "")
            : typeof control.value === "string"
              ? control.value
              : (field.textContent ?? "");
      this.#values.set(name, value);
    }
  }

  get(name: string): string | null {
    return this.#values.get(name) ?? null;
  }
}

function installDom(): { document: Document; window: Window } {
  const parsed = parseHTML("");
  const target = browserGlobal;
  for (const name of DOM_GLOBALS) {
    if (!previousGlobals.has(name)) previousGlobals.set(name, target[name]);
  }
  const values: Record<string, unknown> = {
    document: parsed.document,
    Element: parsed.window.Element,
    HTMLButtonElement: parsed.window.HTMLButtonElement,
    HTMLFormElement: parsed.window.HTMLElement,
    HTMLInputElement: parsed.window.HTMLInputElement,
    HTMLSelectElement: parsed.window.HTMLSelectElement,
    HTMLTextAreaElement: parsed.window.HTMLTextAreaElement,
    CustomEvent: parsed.window.CustomEvent,
    Event: parsed.window.Event,
    FormData: FormDataFromForm,
  };
  Object.defineProperties(parsed.window.HTMLInputElement.prototype, {
    selectionStart: {
      configurable: true,
      get(this: object): number {
        return selectionByInput.get(this)?.start ?? 0;
      },
    },
    selectionEnd: {
      configurable: true,
      get(this: object): number {
        return selectionByInput.get(this)?.end ?? 0;
      },
    },
    setSelectionRange: {
      configurable: true,
      value(this: object, start: number, end: number): void {
        selectionByInput.set(this, { start, end });
      },
    },
  });
  for (const name of DOM_GLOBALS)
    Object.defineProperty(globalThis, name, { configurable: true, value: values[name] });
  return parsed as unknown as { document: Document; window: Window };
}

afterEach(() => {
  const target = globalThis as unknown as Record<string, unknown>;
  for (const name of DOM_GLOBALS) {
    const value = previousGlobals.get(name);
    if (value === undefined) Reflect.deleteProperty(target, name);
    else Object.defineProperty(globalThis, name, { configurable: true, value });
  }
  previousGlobals.clear();
});

describe("remote runs surface", () => {
  it("keeps the tablet launch controls in a readable two-column grid", () => {
    const stylesheet = readFileSync(new URL("./runs.css", import.meta.url), "utf8");
    expect(stylesheet).toContain("@media (min-width: 721px) and (max-width: 900px)");
    expect(stylesheet).toContain("grid-template-columns: minmax(10rem, 1fr) minmax(14rem, 1fr)");
    expect(stylesheet).toContain(".runs-launch > button {\n    grid-column: 2;");
  });

  it("normalizes the active session into stable, useful rows", () => {
    const model = normalizeRunsSnapshot(
      snapshot([
        {
          id: "done-1",
          name: "reviewer",
          task: "Review the change",
          status: "done",
          startedAt: 1_000,
          finishedAt: 91_000,
          summary: "review complete",
          model: "luna",
          toolCalls: 4,
        },
        {
          id: "run-1",
          name: "coder",
          task: "Build the screen",
          status: "running",
          startedAt: 1_000,
          summary: "writing the screen",
          unreadCount: 2,
          toolCalls: 7,
          worktree: "/tmp/agent-1",
        },
        {
          id: "approval-1",
          name: "tester",
          task: "Run checks",
          status: "needs-approval",
          startedAt: 61_000,
        },
      ]),
      121_000,
    );

    expect(model.enabled).toBe(true);
    expect(model.availableAgents).toEqual(["coder", "reviewer"]);
    expect(model.records.map((run) => run.id)).toEqual(["run-1", "approval-1", "done-1"]);
    expect(model.records[0]).toMatchObject({
      name: "coder",
      status: "running",
      model: "Model not reported",
      elapsed: "2m 00s",
      unread: 2,
      toolCalls: 7,
    });
    expect(model.records[1]).toMatchObject({ status: "needs-approval", unread: 1 });
    expect(model.active).toBe(1);
    expect(model.attention).toBe(1);
  });

  it("reports capability-disabled hosts honestly", () => {
    const model = normalizeRunsSnapshot(snapshot([], { multiAgent: false }));
    expect(model.enabled).toBe(false);
    expect(model.reason).toContain("multi-agent");
    expect(renderRunsMarkup(model)).toContain("unavailable on this host");
  });

  it("reads the manifest form of an unavailable optional module", () => {
    const model = normalizeRunsSnapshot(
      snapshot([], {
        manifest: {
          modules: [
            {
              id: "multi-agent",
              status: "unavailable",
              enabled: false,
              available: false,
              reason: "extension is not installed",
            },
          ],
        },
      }),
    );
    expect(model.enabled).toBe(false);
    expect(model.reason).toBe("extension is not installed");
  });

  it("bounds large DOM output while retaining search and required actions", () => {
    const records = Array.from({ length: MAX_RENDERED_RUNS + 25 }, (_, index) => ({
      id: `agent-${index}`,
      name: `agent-${index}`,
      task: `Task ${index}`,
      status: "running",
      startedAt: 1_000,
    }));
    const model = normalizeRunsSnapshot(snapshot(records), 2_000);
    const markup = renderRunsMarkup(model);
    expect((markup.match(/class="runs-card /gu) ?? []).length).toBe(MAX_RENDERED_RUNS);
    expect(markup).toContain("80 of 105 shown");
    expect(markup).toContain("Showing 80 of 105 matching runs");
    expect(markup).toContain('data-run-action="inspect"');
    expect(markup).toContain('data-run-action="open"');
    expect(markup).toContain('data-run-action="steer"');
    expect(markup).toContain('data-run-action="cancel"');
  });

  it("filters by status and safely escapes task content", () => {
    const model = normalizeRunsSnapshot(
      snapshot([
        {
          id: "one",
          name: "one",
          task: "<unsafe>",
          status: "failed",
          startedAt: 1,
          result: "failure",
        },
        { id: "two", name: "two", task: "ship", status: "done", startedAt: 1 },
      ]),
      2_000,
    );
    const markup = renderRunsMarkup(model, { filter: "finished", search: "unsafe" });
    expect(markup).toContain("one");
    expect(markup).toContain("&lt;unsafe&gt;");
    expect(markup).not.toContain(">unsafe<");
    expect(markup).not.toContain('data-run-id="two"');
  });

  it("keeps canceled runs distinct, finished, and non-active", () => {
    const model = normalizeRunsSnapshot(
      snapshot([
        { id: "running", name: "coder", status: "running", startedAt: 1 },
        { id: "failed", name: "tester", status: "failed", startedAt: 1, finishedAt: 2 },
        { id: "cancelled", name: "reviewer", status: "cancelled", startedAt: 1, finishedAt: 2 },
        { id: "aborted", name: "auditor", status: "aborted", startedAt: 1, finishedAt: 2 },
      ]),
      2_000,
    );

    expect(model.records.map((run) => run.status)).toEqual([
      "running",
      "failed",
      "canceled",
      "canceled",
    ]);
    expect(model.active).toBe(1);
    expect(model.records.filter((run) => run.status === "canceled")).toHaveLength(2);
    expect(statusLabel("canceled")).toBe("Canceled");
    expect(statusLabel("aborted")).toBe("Canceled");

    const markup = renderRunsMarkup(model, { filter: "finished" });
    expect(markup).toContain('class="runs-card status-canceled"');
    expect(markup).toContain(">Canceled</span>");
    expect(markup).not.toContain('data-run-id="running"');
    expect(markup).toContain('data-run-id="cancelled"');
    expect(markup).toContain('data-run-id="aborted"');

    const activeMarkup = renderRunsMarkup(model, { filter: "active" });
    expect(activeMarkup).toContain('data-run-id="running"');
    expect(activeMarkup).not.toContain('data-run-id="cancelled"');
    expect(activeMarkup).not.toContain('data-run-id="aborted"');
  });

  it("formats elapsed time without a live clock dependency", () => {
    expect(formatElapsed(1_000, 2_000)).toBe("1s");
    expect(formatElapsed(1_000, 62_000)).toBe("1m 01s");
    expect(formatElapsed(1_000, 3_661_000)).toBe("1h 01m");
    expect(formatElapsed(1_000, 90_061_000)).toBe("1d 01h");
    expect(statusLabel("needs_approval")).toBe("Needs approval");
  });

  it("keeps the launch draft and safe backend reason after a failed spawn", async () => {
    const { document } = installDom();
    const root = document.createElement("main");
    const toasts: string[] = [];
    const requests: Array<{ path: string; options?: Record<string, unknown> }> = [];
    const controller = createRunsView({ document, toast: (message) => toasts.push(message) });
    controller.update({
      root,
      snapshot: snapshot([]),
      request: async (path, options) => {
        requests.push({ path, options });
        return { ok: false, error: "agent capacity is full" };
      },
    });
    const form = controller.view.querySelector("form[data-run-launch]");
    expect(form).not.toBeNull();
    const task = form?.querySelector("input[name=task]");
    if (!(task instanceof HTMLInputElement) || !(form instanceof HTMLFormElement))
      throw new Error("launch controls did not render");
    task.value = "Review the pending changes";
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await Promise.resolve();
    await Promise.resolve();

    expect(requests).toHaveLength(1);
    expect(requests[0]?.path).toBe("api/agents");
    expect(requests[0]?.options?.body).toEqual({
      op: "spawn",
      name: "coder",
      task: "Review the pending changes",
      worktree: true,
    });
    expect(toasts).toEqual(["agent capacity is full"]);
    const preserved = controller.view.querySelector("input[name=task]");
    expect(preserved?.getAttribute("value")).toBe("Review the pending changes");
    controller.destroy();
  });

  it("keeps a steer draft visible after a failed update", async () => {
    const { document } = installDom();
    const root = document.createElement("main");
    const toasts: string[] = [];
    const controller = createRunsView({ document, toast: (message) => toasts.push(message) });
    controller.update({
      root,
      snapshot: snapshot([
        {
          id: "run-1",
          name: "coder",
          task: "Review the pending changes",
          status: "running",
          startedAt: 1_000,
        },
      ]),
      request: async () => ({ ok: false, error: "run is paused" }),
    });
    const steer = controller.view.querySelector('button[data-run-action="steer"]');
    if (!(steer instanceof HTMLButtonElement)) throw new Error("steer control did not render");
    steer.dispatchEvent(new Event("click", { bubbles: true }));
    const textarea = controller.view.querySelector("form[data-run-steer] textarea");
    if (!(textarea instanceof HTMLTextAreaElement)) throw new Error("steer editor did not render");
    textarea.value = "Keep the diff review focused";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    const form = textarea.closest("form");
    if (!(form instanceof HTMLFormElement)) throw new Error("steer form did not render");
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await Promise.resolve();
    await Promise.resolve();

    expect(toasts).toEqual(["run is paused"]);
    const preserved = controller.view.querySelector("form[data-run-steer] textarea");
    if (!(preserved instanceof HTMLTextAreaElement)) throw new Error("steer draft disappeared");
    expect(preserved.value).toBe("Keep the diff review focused");
    expect(controller.view.querySelector("form[data-run-steer] textarea")).not.toBeNull();
    controller.destroy();
  });

  it("restores the search caret after a real input event", () => {
    const { document } = installDom();
    const root = document.createElement("main");
    const controller = createRunsView({ document });
    controller.update({ root, snapshot: snapshot([]) });
    const search = controller.view.querySelector("input[data-run-search]");
    if (!(search instanceof HTMLInputElement)) throw new Error("search control did not render");
    search.value = "cod";
    search.setSelectionRange(2, 2);
    search.dispatchEvent(new Event("input", { bubbles: true }));
    const rerendered = controller.view.querySelector("input[data-run-search]");
    if (!(rerendered instanceof HTMLInputElement)) throw new Error("search control disappeared");
    expect(rerendered.selectionStart).toBe(2);
    controller.destroy();
  });
});
