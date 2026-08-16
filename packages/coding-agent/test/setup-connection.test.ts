import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  SETUP_CONNECTION_PRESENTATION_MATRIX,
  SetupConnectionController,
  renderSetupConnection,
  setupConnectionActionForInput,
  type SetupProviderCapability,
  type SetupProviderDiscovery,
} from "../src/core/setup-connection.ts";
import { SetupLifecycle } from "../src/core/setup-lifecycle.ts";

const roots: string[] = [];
const configured: SetupProviderCapability = {
  id: "local",
  label: "Local provider",
  configured: true,
  canAuthorize: false,
  models: [{ id: "local/model", label: "Local model" }],
};

function create(discovery: SetupProviderDiscovery): SetupConnectionController {
  const root = mkdtempSync(join(tmpdir(), "sypi-setup-connection-"));
  roots.push(root);
  return new SetupConnectionController(new SetupLifecycle(root), discovery);
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("setup connection", () => {
  it("does local-only discovery until the user explicitly connects", async () => {
    const calls: boolean[] = [];
    const controller = create({
      discover: async ({ allowNetwork }) => {
        calls.push(allowNetwork);
        return [configured];
      },
      authorize: async () => undefined,
    });

    expect(await controller.discoverOffline()).toMatchObject({ kind: "providers" });
    expect(await controller.connectNow()).toMatchObject({ kind: "providers" });
    expect(calls).toEqual([false, true]);
  });

  it("selects only injected runtime facts and commits the lifecycle after model choice", async () => {
    const controller = create({
      discover: async () => [configured],
      authorize: async () => undefined,
    });
    await controller.discoverOffline();

    expect(controller.selectConfigured("local")).toMatchObject({
      kind: "models",
      models: [{ id: "local/model" }],
    });
    expect(controller.selectModel("invented")).toMatchObject({ kind: "error" });
    // Re-open from actual injected facts after the rejected selection.
    await controller.discoverOffline();
    controller.selectConfigured("local");
    expect(controller.selectModel("local/model")).toMatchObject({
      kind: "configured",
      progress: { completed: ["connection", "authentication", "model"], next: "appearance" },
    });
  });

  it("has truthful empty, retryable failure, cancellation, and configure-later states", async () => {
    const empty = create({ discover: async () => [], authorize: async () => undefined });
    expect(await empty.discoverOffline()).toMatchObject({
      kind: "empty",
      message: expect.stringContaining("local"),
    });

    const failed = create({
      discover: async () => Promise.reject(new Error("network unavailable")),
      authorize: async () => undefined,
    });
    expect(await failed.connectNow()).toMatchObject({
      kind: "error",
      allowNetwork: true,
      message: expect.stringContaining("network unavailable"),
    });
    expect(failed.cancel()).toEqual({ kind: "cancelled" });
    expect(failed.configureLater()).toMatchObject({
      kind: "offline",
      progress: { completed: ["connection", "authentication", "model"], next: "appearance" },
    });
  });

  it("cancels in-flight discovery without holding input", async () => {
    let abort: AbortSignal | undefined;
    const controller = create({
      discover: ({ signal }) =>
        new Promise((resolve, reject) => {
          abort = signal;
          signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        }),
      authorize: async () => undefined,
    });
    const pending = controller.connectNow();
    expect(controller.cancel()).toEqual({ kind: "cancelled" });
    await expect(pending).resolves.toEqual({ kind: "cancelled" });
    expect(abort?.aborted).toBe(true);
  });

  it("maps keyboard and pointer paths equally across the presentation matrix", () => {
    expect(setupConnectionActionForInput({ kind: "keyboard", key: "enter" })).toBe("confirm");
    expect(setupConnectionActionForInput({ kind: "pointer", target: "confirm" })).toBe("confirm");
    expect(setupConnectionActionForInput({ kind: "keyboard", key: "escape" })).toBe("cancel");
    expect(setupConnectionActionForInput({ kind: "pointer", target: "cancel" })).toBe("cancel");
    expect(setupConnectionActionForInput({ kind: "keyboard", key: "o" })).toBe("offline");
    expect(setupConnectionActionForInput({ kind: "pointer", target: "offline" })).toBe("offline");
    expect(setupConnectionActionForInput({ kind: "keyboard", key: "r" })).toBe("retry");
    expect(setupConnectionActionForInput({ kind: "pointer", target: "retry" })).toBe("retry");
    expect(setupConnectionActionForInput({ kind: "keyboard", key: "?" })).toBe("help");
    expect(setupConnectionActionForInput({ kind: "pointer", target: "help" })).toBe("help");

    for (const width of SETUP_CONNECTION_PRESENTATION_MATRIX.widths) {
      for (const motion of SETUP_CONNECTION_PRESENTATION_MATRIX.motion) {
        for (const colorDepth of SETUP_CONNECTION_PRESENTATION_MATRIX.colorDepth) {
          const lines = renderSetupConnection({ kind: "choice" }, { width, motion, colorDepth });
          expect(lines.length).toBeGreaterThan(0);
        }
      }
    }
    for (const motion of SETUP_CONNECTION_PRESENTATION_MATRIX.motion) {
      for (const colorDepth of SETUP_CONNECTION_PRESENTATION_MATRIX.colorDepth) {
        expect(
          renderSetupConnection({ kind: "choice" }, { width: 20, motion, colorDepth }),
        ).toEqual(["model setup", "enter/click begin"]);
      }
    }
    for (const width of SETUP_CONNECTION_PRESENTATION_MATRIX.widths) {
      for (const motion of SETUP_CONNECTION_PRESENTATION_MATRIX.motion) {
        expect(
          renderSetupConnection({ kind: "choice" }, { width, motion, colorDepth: "none" }).join(
            "\n",
          ),
        ).not.toContain("\u001B[");
      }
    }
  });
});
