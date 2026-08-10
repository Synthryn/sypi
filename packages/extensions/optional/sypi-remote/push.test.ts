import { afterEach, describe, expect, it, vi } from "vitest";
import type { RemoteStore, StoredPushSubscription } from "./src/store.ts";
import { normalizePushMessage, PushService } from "./src/push.ts";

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
  return {
    vapidKeys: () => vapid,
    saveVapidKeys: vi.fn<(keys: { publicKey: string; privateKey: string }) => void>(),
    subscriptions: () => [...rows],
    saveSubscription: vi.fn<(subscription: StoredPushSubscription) => void>(),
    removeSubscription: vi.fn<(endpoint: string) => void>(),
  } as unknown as RemoteStore;
}

afterEach(() => {
  webPushMock.sendNotification.mockClear();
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

  it("bounds notification text at grapheme boundaries", () => {
    const title = `${"a".repeat(79)}e\u0301truncated`;
    const body = `${"b".repeat(179)}\u{1F469}\u200D\u{1F4BB}truncated`;

    expect(normalizePushMessage({ title, body })).toMatchObject({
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
});
