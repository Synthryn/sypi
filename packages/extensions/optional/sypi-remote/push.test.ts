import { afterEach, describe, expect, it, vi } from "vitest";
import type { RemoteStore, StoredPushSubscription } from "./src/store.ts";
import { MAX_SUBSCRIPTIONS_PER_DEVICE, normalizePushMessage, PushService } from "./src/push.ts";

const webPushMock = vi.hoisted(() => ({
  generateVAPIDKeys: vi.fn<() => { publicKey: string; privateKey: string }>(() => ({
    publicKey: "public",
    privateKey: "private",
  })),
  setVapidDetails: vi.fn<(subject: string, publicKey: string, privateKey: string) => void>(),
  sendNotification: vi.fn<
    (subscription: unknown, payload: string, options: unknown) => Promise<void>
  >(() => Promise.resolve()),
}));

vi.mock("web-push", () => ({ default: webPushMock }));

const subscription: StoredPushSubscription = {
  deviceId: "device",
  endpoint: "https://push.example.test/subscription",
  expirationTime: null,
  keys: { auth: "auth", p256dh: "p256dh" },
};

function store(rows: readonly StoredPushSubscription[] = []): RemoteStore {
  const vapid = { publicKey: "public", privateKey: "private" };
  let subscriptions = [...rows];
  return {
    vapidKeys: () => vapid,
    saveVapidKeys: vi.fn<(keys: { publicKey: string; privateKey: string }) => void>(),
    subscriptions: () => [...subscriptions],
    saveSubscription: vi.fn<(subscription: StoredPushSubscription) => void>((next) => {
      subscriptions = [...subscriptions.filter((row) => row.endpoint !== next.endpoint), next];
    }),
    removeSubscription: vi.fn<(endpoint: string) => void>((endpoint) => {
      subscriptions = subscriptions.filter((row) => row.endpoint !== endpoint);
    }),
    revokeDevice: vi.fn<(deviceId: string) => void>((deviceId) => {
      subscriptions = subscriptions.filter((row) => row.deviceId !== deviceId);
    }),
  } as unknown as RemoteStore;
}

afterEach(() => {
  webPushMock.sendNotification.mockReset();
  webPushMock.sendNotification.mockResolvedValue(undefined);
  webPushMock.setVapidDetails.mockClear();
});

describe("remote push notifications", () => {
  it("uses concise categories, private bodies, and internal deep links", () => {
    expect(
      normalizePushMessage({
        category: "approval",
        agentName: "Builder One",
        sessionName: "Session 1",
        body: "Bearer: secret /Users/alice/project https://example.test/private",
        path: "#project/files",
        privacy: "full",
      }),
    ).toEqual({
      title: "SyPi needs approval",
      body: "Bearer: [redacted] [path] [link]",
      category: "approval",
      path: "./#project/files",
      tag: "sypi:approval:builder-one:session-1",
      group: "sypi:approval:builder-one:session-1",
      quiet: false,
    });
    expect(normalizePushMessage({ category: "error", path: "https://evil.example" })).toMatchObject(
      {
        title: "SyPi encountered an error",
        body: "An agent encountered an error",
        path: "./#work",
        category: "error",
      },
    );
  });

  it("infers approval and error categories for legacy senders", () => {
    expect(normalizePushMessage({ title: "Agent needs you", body: "" }).category).toBe("approval");
    expect(normalizePushMessage({ title: "Agent failed", body: "" }).category).toBe("error");
  });

  it("uses generic lock-screen copy unless full content is explicitly allowed", () => {
    expect(
      normalizePushMessage({
        category: "approval",
        title: "Builder One needs you",
        body: "Approve the private deployment in /Users/alice/project",
      }),
    ).toMatchObject({
      title: "SyPi needs approval",
      body: "An agent needs your approval",
      tag: "sypi:approval:builder-one:default",
    });
    expect(
      normalizePushMessage({
        category: "approval",
        title: "Builder One needs you",
        body: "Approve the private deployment",
        privacy: "full",
      }),
    ).toMatchObject({ title: "Builder One needs you", body: "Approve the private deployment" });
  });

  it("bounds notification text at grapheme boundaries", () => {
    const title = `${"a".repeat(79)}e\u0301truncated`;
    const body = `${"b".repeat(179)}\u{1F469}\u200D\u{1F4BB}truncated`;

    expect(normalizePushMessage({ title, body, privacy: "full" })).toMatchObject({
      title: `${"a".repeat(79)}e\u0301`,
      body: `${"b".repeat(179)}\u{1F469}\u200D\u{1F4BB}`,
    });
  });

  it("coalesces identical sends briefly while retaining per-install VAPID behavior", async () => {
    let now = 10_000;
    const service = new PushService(store([subscription]), { now: () => now });
    await service.send({ category: "completion", body: "done" });
    await service.send({ category: "completion", body: "done" });
    expect(webPushMock.sendNotification).toHaveBeenCalledTimes(1);
    expect(webPushMock.sendNotification).toHaveBeenLastCalledWith(
      expect.objectContaining({ endpoint: subscription.endpoint }),
      expect.any(String),
      { TTL: 300, urgency: "normal" },
    );
    now += 5_001;
    await service.send({ category: "completion", body: "done" });
    expect(webPushMock.sendNotification).toHaveBeenCalledTimes(2);
    expect(webPushMock.setVapidDetails).toHaveBeenCalledWith(
      "mailto:notifications@synthryn.dev",
      "public",
      "private",
    );
  });

  it("removes expired subscriptions before sending and revokes a device", async () => {
    const expired = {
      ...subscription,
      endpoint: "https://push.example.test/expired",
      expirationTime: 999,
    };
    const active = {
      ...subscription,
      endpoint: "https://push.example.test/active",
      expirationTime: null,
    };
    let now = 1_000;
    const remoteStore = store([expired, active]);
    const service = new PushService(remoteStore, { now: () => now });
    await service.send({ category: "completion", body: "done" });
    expect(webPushMock.sendNotification).toHaveBeenCalledTimes(1);
    expect(webPushMock.sendNotification).toHaveBeenCalledWith(
      expect.objectContaining({ endpoint: active.endpoint }),
      expect.any(String),
      expect.any(Object),
    );
    service.revokeDevice("device");
    expect(remoteStore.subscriptions()).toEqual([]);
  });

  it("keeps the newest subscriptions within the per-device bound", () => {
    const rows = Array.from({ length: MAX_SUBSCRIPTIONS_PER_DEVICE }, (_, index) => ({
      ...subscription,
      endpoint: `https://push.example.test/${index}`,
    }));
    const remoteStore = store(rows);
    const service = new PushService(remoteStore);
    service.subscribe({ ...subscription, endpoint: "https://push.example.test/new" });
    expect(remoteStore.subscriptions()).toHaveLength(MAX_SUBSCRIPTIONS_PER_DEVICE);
    expect(remoteStore.subscriptions().map((row) => row.endpoint)).not.toContain(rows[0]?.endpoint);
    expect(remoteStore.subscriptions()).toContainEqual({
      ...subscription,
      endpoint: "https://push.example.test/new",
    });
  });

  it("refreshes an existing endpoint when a device reconnects", () => {
    const rows = Array.from({ length: MAX_SUBSCRIPTIONS_PER_DEVICE }, (_, index) => ({
      ...subscription,
      endpoint: `https://push.example.test/reconnect-${index}`,
    }));
    const remoteStore = store(rows);
    const service = new PushService(remoteStore);
    const [first, second, third, fourth] = rows;
    if (first === undefined || second === undefined || third === undefined || fourth === undefined)
      throw new Error("test setup did not create four subscriptions");
    service.subscribe(first);
    service.subscribe({ ...subscription, endpoint: "https://push.example.test/reconnect-new" });

    expect(remoteStore.subscriptions().map((row) => row.endpoint)).toEqual([
      third.endpoint,
      fourth.endpoint,
      first.endpoint,
      "https://push.example.test/reconnect-new",
    ]);
  });

  it("does not revoke a subscription owned by another device", () => {
    const other = {
      ...subscription,
      deviceId: "other-device",
      endpoint: "https://push.example.test/other-device",
    };
    const remoteStore = store([subscription, other]);
    const service = new PushService(remoteStore);

    service.unsubscribe(other.endpoint, subscription.deviceId);
    service.unsubscribe(other.endpoint, subscription.deviceId);

    expect(remoteStore.subscriptions()).toContainEqual(other);
    expect(remoteStore.subscriptions()).toContainEqual(subscription);
  });

  it("retries a network failure once, but never synchronously retries a throttled service", async () => {
    let attempts = 0;
    webPushMock.sendNotification.mockImplementation(async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("network unavailable");
    });
    const service = new PushService(store([subscription]));
    await service.send({ category: "completion", body: "done" });
    expect(webPushMock.sendNotification).toHaveBeenCalledTimes(2);

    webPushMock.sendNotification.mockReset();
    webPushMock.sendNotification.mockRejectedValue({ statusCode: 429 });
    const throttled = new PushService(store([subscription]));
    await throttled.send({ category: "completion", body: "throttled" });
    expect(webPushMock.sendNotification).toHaveBeenCalledOnce();

    webPushMock.sendNotification.mockReset();
    webPushMock.sendNotification.mockRejectedValue({ statusCode: 503 });
    const unavailable = new PushService(store([subscription]));
    await unavailable.send({ category: "completion", body: "unavailable" });
    expect(webPushMock.sendNotification).toHaveBeenCalledOnce();
  });

  it("allows a failed delivery to be retried without duplicating successful devices", async () => {
    const first = { ...subscription, endpoint: "https://push.example.test/first" };
    const second = { ...subscription, endpoint: "https://push.example.test/second" };
    webPushMock.sendNotification.mockImplementation(async (target) => {
      if ((target as { readonly endpoint: string }).endpoint === second.endpoint)
        throw new Error("second device offline");
    });
    const service = new PushService(store([first, second]));
    await service.send({ category: "completion", body: "partial" });
    await service.send({ category: "completion", body: "partial" });
    expect(
      webPushMock.sendNotification.mock.calls.filter(
        ([target]) => (target as { readonly endpoint: string }).endpoint === first.endpoint,
      ),
    ).toHaveLength(1);
    expect(
      webPushMock.sendNotification.mock.calls.filter(
        ([target]) => (target as { readonly endpoint: string }).endpoint === second.endpoint,
      ),
    ).toHaveLength(2);
  });
});
