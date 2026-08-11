import { describe, expect, it, vi } from "vitest";
import {
  createInstallController,
  detectInstallCapabilities,
  getInstallGuidance,
} from "./web/install.js";
import { createSessionState, sessionHasPendingWork } from "./web/session-state.js";

type Listener = (event: unknown) => void;

class EventTargetHarness {
  readonly listeners = new Map<string, Set<Listener>>();

  addEventListener(type: string, listener: Listener): void {
    const listeners = this.listeners.get(type) ?? new Set<Listener>();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type: string, event: unknown = {}): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

function windowHarness(): EventTargetHarness & { readonly matchMedia: () => { matches: boolean } } {
  const target = new EventTargetHarness() as EventTargetHarness & {
    readonly matchMedia: () => { matches: boolean };
  };
  Object.defineProperty(target, "matchMedia", { value: () => ({ matches: false }) });
  return target;
}

function controllerOptions(windowValue: EventTargetHarness, serviceWorker?: EventTargetHarness) {
  return {
    register: false,
    window: windowValue as unknown as Record<string, unknown>,
    document: { defaultView: windowValue as unknown as Record<string, unknown> },
    navigator: {
      platform: "MacIntel",
      userAgent: "Mozilla/5.0",
      onLine: true,
      serviceWorker: serviceWorker as unknown as ServiceWorkerContainer,
    },
    serviceWorker: serviceWorker as unknown as ServiceWorkerContainer,
  };
}

describe("remote PWA install lifecycle", () => {
  it("returns platform guidance without pretending every browser has a prompt", () => {
    const guidance = getInstallGuidance("ios");
    expect(guidance).toEqual({
      title: "Add SyPi to your Home Screen",
      steps: [
        "Open this private link in Safari.",
        "Tap Share, then Add to Home Screen.",
        "Tap Add to keep SyPi on your Home Screen.",
      ],
    });
    expect(
      detectInstallCapabilities({
        navigator: {
          userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
          platform: "iPhone",
          onLine: true,
        },
        window: windowHarness() as unknown as Record<string, unknown>,
      }),
    ).toMatchObject({ platform: "ios", installed: false, promptSupported: false });
  });

  it("keeps the browser install prompt behind an explicit user action", async () => {
    const windowValue = windowHarness();
    const controller = createInstallController(controllerOptions(windowValue));
    const preventDefault = vi.fn<() => void>();
    const prompt = vi.fn<() => Promise<void>>(async () => undefined);
    windowValue.dispatch("beforeinstallprompt", {
      preventDefault,
      prompt,
      userChoice: Promise.resolve({ outcome: "accepted" }),
    });

    expect(preventDefault).toHaveBeenCalledOnce();
    expect(controller.getStatus()).toMatchObject({ installState: "prompt", promptAvailable: true });
    await expect(controller.install()).resolves.toEqual({ ok: true, reason: "accepted" });
    expect(prompt).toHaveBeenCalledOnce();
    expect(controller.getStatus()).toMatchObject({
      installState: "accepted",
      promptAvailable: false,
    });
    controller.destroy();
  });

  it("does not activate a waiting worker while unsent work exists", async () => {
    const windowValue = windowHarness();
    const serviceWorker = new EventTargetHarness();
    const waiting = { postMessage: vi.fn<(message: unknown) => void>() };
    const registration = Object.assign(new EventTargetHarness(), {
      active: {},
      waiting,
    });
    let pending = true;
    const controller = createInstallController({
      ...controllerOptions(windowValue, serviceWorker),
      registration: registration as unknown as ServiceWorkerRegistration,
      hasPendingWork: () => pending,
    });

    expect(controller.getStatus()).toMatchObject({ updateReady: true, updateBlocked: true });
    await expect(controller.activateUpdate()).resolves.toEqual({
      ok: false,
      reason: "pending-work",
    });
    expect(waiting.postMessage).not.toHaveBeenCalled();

    pending = false;
    await expect(controller.activateUpdate()).resolves.toEqual({
      ok: true,
      reason: "activation-requested",
    });
    expect(waiting.postMessage).toHaveBeenCalledWith({
      type: "sypi:activate-update",
      confirmed: true,
    });
    controller.destroy();
  });

  it("blocks updates for pending work in a background session", async () => {
    const windowValue = windowHarness();
    const serviceWorker = new EventTargetHarness();
    const waiting = { postMessage: vi.fn<(message: unknown) => void>() };
    const registration = Object.assign(new EventTargetHarness(), { active: {}, waiting });
    const active = createSessionState("active");
    const background = createSessionState("background");
    background.composerDraft = "draft kept for another session";
    const controller = createInstallController({
      ...controllerOptions(windowValue, serviceWorker),
      registration: registration as unknown as ServiceWorkerRegistration,
      hasPendingWork: () => [active, background].some(sessionHasPendingWork),
    });

    expect(controller.getStatus()).toMatchObject({ updateReady: true, updateBlocked: true });
    await expect(controller.activateUpdate()).resolves.toEqual({
      ok: false,
      reason: "pending-work",
    });
    expect(waiting.postMessage).not.toHaveBeenCalled();
    controller.destroy();
  });

  it("reports a service-worker update and clears it after activation", () => {
    const windowValue = windowHarness();
    const serviceWorker = new EventTargetHarness();
    const registration = Object.assign(new EventTargetHarness(), { active: {}, waiting: {} });
    const changes: boolean[] = [];
    const controller = createInstallController({
      ...controllerOptions(windowValue, serviceWorker),
      registration: registration as unknown as ServiceWorkerRegistration,
      onChange: (status) => changes.push(status.updateReady),
    });

    serviceWorker.dispatch("message", { data: { type: "sypi:sw-update-ready" } });
    expect(controller.getStatus()).toMatchObject({ serviceWorker: "waiting", updateReady: true });
    serviceWorker.dispatch("message", { data: { type: "sypi:sw-updated" } });
    expect(controller.getStatus()).toMatchObject({ serviceWorker: "ready", updateReady: false });
    expect(changes).toContain(true);
    expect(changes.at(-1)).toBe(false);
    controller.destroy();
  });

  it("does not claim an install prompt on iOS while keeping it available to desktop listeners", () => {
    const windowValue = windowHarness();
    expect(
      detectInstallCapabilities({
        navigator: {
          userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
          platform: "iPhone",
          onLine: true,
        },
        window: windowValue as unknown as Record<string, unknown>,
      }),
    ).toMatchObject({ platform: "ios", promptSupported: false });
    expect(
      detectInstallCapabilities({
        navigator: { userAgent: "Mozilla/5.0", platform: "Win32", onLine: true },
        window: windowValue as unknown as Record<string, unknown>,
      }),
    ).toMatchObject({ platform: "desktop", promptSupported: true });
  });

  it("removes lifecycle listeners when the controller is destroyed", () => {
    const windowValue = windowHarness();
    const serviceWorker = new EventTargetHarness();
    const controller = createInstallController(controllerOptions(windowValue, serviceWorker));
    expect(windowValue.listeners.get("online")?.size).toBe(1);
    expect(windowValue.listeners.get("offline")?.size).toBe(1);
    expect(serviceWorker.listeners.get("message")?.size).toBe(1);
    controller.destroy();
    expect(windowValue.listeners.get("online")?.size).toBe(0);
    expect(windowValue.listeners.get("offline")?.size).toBe(0);
    expect(serviceWorker.listeners.get("message")?.size).toBe(0);
    expect(serviceWorker.listeners.get("controllerchange")?.size).toBe(0);
  });

  it("keeps an update ready when the activation message cannot be delivered", async () => {
    const windowValue = windowHarness();
    const waiting = {
      postMessage: vi.fn<() => void>(() => {
        throw new Error("worker is gone");
      }),
    };
    const registration = Object.assign(new EventTargetHarness(), { active: {}, waiting });
    const controller = createInstallController({
      ...controllerOptions(windowValue),
      registration: registration as unknown as ServiceWorkerRegistration,
      hasPendingWork: () => false,
    });
    await expect(controller.activateUpdate()).resolves.toEqual({
      ok: false,
      reason: "worker is gone",
    });
    expect(controller.getStatus()).toMatchObject({
      updateReady: true,
      serviceWorkerError: "worker is gone",
    });
    controller.destroy();
  });
});
