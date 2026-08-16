import { describe, expect, it, vi } from "vitest";
import { createPushController, detectPushCapabilities } from "./push.js";

function vapidKey(): string {
  let binary = "";
  for (let index = 0; index < 65; index += 1) binary += String.fromCharCode(index + 1);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function subscription() {
  return {
    endpoint: "https://push.example.test/subscription",
    expirationTime: null,
    keys: { auth: "auth", p256dh: "p256dh" },
    toJSON: () => ({
      endpoint: "https://push.example.test/subscription",
      expirationTime: null,
      keys: { auth: "auth", p256dh: "p256dh" },
    }),
    unsubscribe: vi.fn<() => Promise<boolean>>(async () => true),
  };
}

function environment(permission = "default") {
  const current = subscription();
  const request = vi.fn<
    (
      path: string,
      options?: { readonly method?: string; readonly body?: unknown },
    ) => Promise<unknown>
  >(async (path) =>
    path === "api/snapshot" ? { vapidPublicKey: vapidKey() } : { accepted: true },
  );
  const notification = {
    permission,
    requestPermission: vi.fn<() => Promise<string>>(async () => "granted"),
  };
  const pushManager = {
    getSubscription: vi.fn<() => Promise<typeof current | null>>(async () => null),
    subscribe: vi.fn<() => Promise<typeof current>>(async () => current),
  };
  return {
    request,
    notification,
    navigator: { serviceWorker: { ready: Promise.resolve({ pushManager }) } },
    window: { PushManager: {} },
    pushManager,
    current,
  };
}

describe("remote push client", () => {
  it("reports unavailable browser capabilities without pretending permission exists", () => {
    expect(detectPushCapabilities({ navigator: {}, window: {}, Notification: undefined })).toEqual({
      available: false,
      reason: "service worker notifications are unavailable",
    });
    expect(
      detectPushCapabilities({
        navigator: { serviceWorker: { ready: Promise.resolve({}) } },
        window: {},
        Notification: { requestPermission: async () => "default" },
      }),
    ).toEqual({
      available: false,
      reason: "push notifications are unavailable in this browser",
    });
  });

  it("requests a server VAPID key, reuses the browser subscription, and sends only subscription data", async () => {
    const environmentValue = environment();
    const changes: string[] = [];
    const controller = createPushController({
      request: environmentValue.request,
      navigator: environmentValue.navigator,
      window: environmentValue.window,
      Notification: environmentValue.notification,
      onChange: (state) => changes.push(state.status),
    });
    await expect(controller.enable()).resolves.toMatchObject({ ok: true });
    expect(environmentValue.notification.requestPermission).toHaveBeenCalledOnce();
    expect(environmentValue.pushManager.subscribe).toHaveBeenCalledWith({
      userVisibleOnly: true,
      applicationServerKey: expect.any(Uint8Array),
    });
    expect(environmentValue.request).toHaveBeenLastCalledWith("api/push", {
      method: "POST",
      body: {
        endpoint: environmentValue.current.endpoint,
        expirationTime: null,
        keys: environmentValue.current.keys,
      },
    });
    expect(changes).toEqual(["enabling", "subscribed"]);
    expect(JSON.stringify(environmentValue.request.mock.calls)).not.toContain("privateKey");
  });

  it("re-registers an existing subscription for duplicate-safe reconnects", async () => {
    const environmentValue = environment();
    environmentValue.pushManager.getSubscription.mockResolvedValue(environmentValue.current);
    const controller = createPushController({
      request: environmentValue.request,
      navigator: environmentValue.navigator,
      window: environmentValue.window,
      Notification: environmentValue.notification,
      vapidPublicKey: vapidKey(),
    });
    await expect(controller.enable()).resolves.toMatchObject({ ok: true });
    expect(environmentValue.pushManager.subscribe).not.toHaveBeenCalled();
    expect(environmentValue.request).toHaveBeenCalledWith("api/push", expect.any(Object));
  });

  it("discovers an existing device subscription after reload without a server request", async () => {
    const environmentValue = environment("granted");
    environmentValue.pushManager.getSubscription.mockResolvedValue(environmentValue.current);
    const controller = createPushController({
      request: environmentValue.request,
      navigator: environmentValue.navigator,
      window: environmentValue.window,
      Notification: environmentValue.notification,
    });
    await expect(controller.refresh()).resolves.toMatchObject({ status: "subscribed" });
    expect(environmentValue.request).not.toHaveBeenCalled();
  });

  it("keeps denied permission and server rejection actionable", async () => {
    const denied = environment("denied");
    const deniedController = createPushController({
      request: denied.request,
      navigator: denied.navigator,
      window: denied.window,
      Notification: denied.notification,
    });
    await expect(deniedController.enable()).resolves.toEqual({
      ok: false,
      reason: "push notifications are blocked in browser settings",
    });
    expect(denied.notification.requestPermission).not.toHaveBeenCalled();
    const failed = environment();
    failed.request.mockImplementation(async (path) =>
      path === "api/snapshot"
        ? { vapidPublicKey: vapidKey() }
        : { ok: false, error: "device signature required" },
    );
    const failedController = createPushController({
      request: failed.request,
      navigator: failed.navigator,
      window: failed.window,
      Notification: failed.notification,
    });
    await expect(failedController.enable()).resolves.toEqual({
      ok: false,
      reason: "push: device signature required",
    });
    expect(failedController.getStatus()).toMatchObject({ status: "error" });
  });

  it("revokes a subscription after reload before disabling it locally", async () => {
    const environmentValue = environment();
    const controller = createPushController({
      request: environmentValue.request,
      navigator: environmentValue.navigator,
      window: environmentValue.window,
      Notification: environmentValue.notification,
      vapidPublicKey: vapidKey(),
    });
    await controller.enable();
    environmentValue.pushManager.getSubscription.mockResolvedValue(environmentValue.current);
    const reloadedController = createPushController({
      request: environmentValue.request,
      navigator: environmentValue.navigator,
      window: environmentValue.window,
      Notification: environmentValue.notification,
      vapidPublicKey: vapidKey(),
    });
    await expect(reloadedController.disable()).resolves.toEqual({ ok: true, local: true });
    expect(environmentValue.current.unsubscribe).toHaveBeenCalledOnce();
    expect(environmentValue.request).toHaveBeenLastCalledWith("api/push", {
      method: "DELETE",
      body: { endpoint: environmentValue.current.endpoint },
    });
  });

  it("keeps the local subscription when server revocation fails", async () => {
    const environmentValue = environment();
    environmentValue.pushManager.getSubscription.mockResolvedValue(environmentValue.current);
    environmentValue.request.mockImplementation(async (path) =>
      path === "api/push" ? { ok: false, error: "device is no longer registered" } : {},
    );
    const controller = createPushController({
      request: environmentValue.request,
      navigator: environmentValue.navigator,
      window: environmentValue.window,
      Notification: environmentValue.notification,
      vapidPublicKey: vapidKey(),
    });
    await expect(controller.disable()).resolves.toEqual({
      ok: false,
      reason: "push: could not disable notifications: device is no longer registered",
    });
    expect(environmentValue.current.unsubscribe).not.toHaveBeenCalled();
    expect(controller.getStatus()).toMatchObject({ status: "error" });
  });

  it("does not call the server when no browser subscription exists", async () => {
    const environmentValue = environment();
    const controller = createPushController({
      request: environmentValue.request,
      navigator: environmentValue.navigator,
      window: environmentValue.window,
      Notification: environmentValue.notification,
      vapidPublicKey: vapidKey(),
    });
    await expect(controller.disable()).resolves.toEqual({ ok: true, local: true });
    expect(environmentValue.request).not.toHaveBeenCalled();
  });

  it("reports a local unsubscribe failure after server revocation", async () => {
    const environmentValue = environment();
    environmentValue.pushManager.getSubscription.mockResolvedValue(environmentValue.current);
    environmentValue.current.unsubscribe.mockResolvedValue(false);
    const controller = createPushController({
      request: environmentValue.request,
      navigator: environmentValue.navigator,
      window: environmentValue.window,
      Notification: environmentValue.notification,
      vapidPublicKey: vapidKey(),
    });
    await expect(controller.disable()).resolves.toEqual({
      ok: false,
      reason:
        "push: could not disable notifications: server revoked push, but browser could not unsubscribe",
    });
    expect(environmentValue.request).toHaveBeenLastCalledWith("api/push", {
      method: "DELETE",
      body: { endpoint: environmentValue.current.endpoint },
    });
    expect(controller.getStatus()).toMatchObject({ status: "error" });
  });

  it("stops work after destroy", async () => {
    const environmentValue = environment();
    const controller = createPushController({
      request: environmentValue.request,
      navigator: environmentValue.navigator,
      window: environmentValue.window,
      Notification: environmentValue.notification,
      vapidPublicKey: vapidKey(),
    });
    const requests = environmentValue.request.mock.calls.length;
    controller.destroy();
    await expect(controller.enable()).resolves.toEqual({
      ok: false,
      reason: "push: controller is destroyed",
    });
    expect(environmentValue.request).toHaveBeenCalledTimes(requests);
  });
});
