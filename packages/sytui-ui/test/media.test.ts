import { describe, expect, it, vi } from "vitest";

import {
  Image,
  MEDIA_SURFACE_PROTOCOL,
  MAX_MEDIA_PAYLOAD_BYTES,
  MAX_MEDIA_RELEASE_ATTEMPTS,
  Media,
  MediaCleanupError,
  MediaInputError,
  createMediaCapabilityHandoff,
  createMediaSource,
  type MediaLease,
} from "../src/index.ts";
import { childAt } from "./helpers.ts";

const SOURCE = Object.freeze({ mimeType: "image/png" as const, data: "iVBORw0KGgo=" });
const BOUNDS = Object.freeze({ columns: 12, rows: 6 });

describe("media surfaces", () => {
  it("renders readable text when host media capability is absent", () => {
    const media = Media({
      alt: "architecture\u001b[31m diagram",
      source: SOURCE,
      bounds: BOUNDS,
    });

    expect(media).toMatchObject({
      kind: "view",
      props: {
        style: {
          layout: { width: { kind: "cells", value: 12 }, height: { kind: "cells", value: 6 } },
        },
        semantics: {
          role: "region",
          name: "architecture[31m diagram",
          description: "image unavailable",
          value: "architecture[31m diagram",
        },
      },
    });
    expect(childAt(media, 0)).toMatchObject({
      kind: "text",
      props: { text: "architecture[31m diagram" },
    });
  });

  it("keeps a capabilities-only surface readable without a host lease", () => {
    const media = Image({
      alt: "architecture diagram",
      source: SOURCE,
      bounds: BOUNDS,
      capabilities: { images: true },
    });

    expect(childAt(media, 0)).toMatchObject({
      kind: "text",
      props: { text: "architecture diagram" },
    });
    expect(JSON.stringify(media)).not.toContain("\u001b");
  });

  it("renders a native surface only for a matching active host lease", () => {
    const requests: string[] = [];
    const handoff = createMediaCapabilityHandoff({
      capabilities: { images: true },
      acquire(request) {
        requests.push(`${request.generation}:${request.protocol}`);
        return { id: "media/matching", release() {} };
      },
    });
    const lease = handoff.acquire(SOURCE, BOUNDS, "7");
    const activeLease = requireLease(lease);

    expect(requests).toEqual([`7:${MEDIA_SURFACE_PROTOCOL}`]);
    expect(
      childAt(
        Media({
          alt: "architecture diagram",
          source: SOURCE,
          bounds: BOUNDS,
          generation: "7",
          capabilities: handoff.capabilities,
          lease: activeLease,
        }),
        0,
      ),
    ).toMatchObject({
      kind: "custom-surface",
      props: {
        protocol: MEDIA_SURFACE_PROTOCOL,
        alt: "architecture diagram",
        id: "media/matching",
      },
    });
  });

  it("does not acquire a lease without a valid session generation", () => {
    let acquisitions = 0;
    const handoff = createMediaCapabilityHandoff({
      capabilities: { images: true },
      acquire() {
        acquisitions += 1;
        return { id: "media/missing-generation", release() {} };
      },
    });

    expect(handoff.acquire(SOURCE, BOUNDS)).toBeNull();
    expect(handoff.acquire(SOURCE, BOUNDS, "generation-1")).toBeNull();
    expect(acquisitions).toBe(0);
  });

  it("falls back for inactive, reused, and mismatched leases", () => {
    const handoff = createMediaCapabilityHandoff({
      capabilities: { images: true },
      acquire(request) {
        return { id: `media/${request.generation}`, release() {} };
      },
    });
    const lease = handoff.acquire(SOURCE, BOUNDS, "8");
    const activeLease = requireLease(lease);

    const render = (overrides: Partial<Parameters<typeof Media>[0]> = {}) =>
      childAt(
        Media({
          alt: "architecture diagram",
          source: SOURCE,
          bounds: BOUNDS,
          generation: "8",
          capabilities: handoff.capabilities,
          lease: activeLease,
          ...overrides,
        }),
        0,
      );

    expect(render()).toMatchObject({ kind: "custom-surface" });
    expect(render({ generation: "9" })).toMatchObject({ kind: "text" });
    expect(render({ bounds: { columns: 10, rows: 6 } })).toMatchObject({ kind: "text" });
    expect(render({ source: { mimeType: "image/png", data: "AAAA" } })).toMatchObject({
      kind: "text",
    });

    activeLease.release();
    expect(render()).toMatchObject({ kind: "text" });
    expect(render()).toMatchObject({ kind: "text" });
  });

  it("rejects a host lease advertising another protocol", () => {
    const handoff = createMediaCapabilityHandoff({
      capabilities: { images: true },
      acquire() {
        return { id: "media/wrong-protocol", protocol: "other.media/1", release() {} };
      },
    });

    expect(() => handoff.acquire(SOURCE, BOUNDS, "1")).toThrow(MediaInputError);
  });

  it("rejects malformed or oversized public payloads", () => {
    expect(() => createMediaSource({ mimeType: "image/png", data: "not base64" })).toThrow(
      MediaInputError,
    );
    expect(() => createMediaSource({ mimeType: "image/png", data: "A".repeat(4) })).not.toThrow();
    expect(() =>
      createMediaSource({
        mimeType: "image/png",
        data: "A".repeat(Math.ceil((MAX_MEDIA_PAYLOAD_BYTES * 4) / 3) + 4),
      }),
    ).toThrow(MediaInputError);
    expect(
      childAt(
        Media({
          alt: "unsafe payload",
          source: { mimeType: "image/png", data: "\u001b[31m" },
          bounds: BOUNDS,
          capabilities: { images: true },
        }),
        0,
      ),
    ).toMatchObject({ kind: "text" });
  });

  it("tracks host leases and releases each resource exactly once", () => {
    const releases: string[] = [];
    const requests: string[] = [];
    const handoff = createMediaCapabilityHandoff({
      capabilities: { images: true, maxPayloadBytes: 128, maxPixels: 256 },
      acquire(request) {
        requests.push(`${request.bounds.columns}x${request.bounds.rows}`);
        return {
          id: "media/one",
          release() {
            releases.push("media/one");
          },
        };
      },
    });
    const lease = handoff.acquire(SOURCE, BOUNDS, "1");
    const activeLease = requireLease(lease);

    expect(requests).toEqual(["12x6"]);
    activeLease.release();
    activeLease.release();
    expect(releases).toEqual(["media/one"]);
    handoff.dispose();
    expect(releases).toEqual(["media/one"]);
    expect(handoff.acquire(SOURCE, BOUNDS, "1")).toBeNull();
  });

  it("disposes outstanding host leases and fails closed when disabled", () => {
    const releases: string[] = [];
    const handoff = createMediaCapabilityHandoff({
      capabilities: { images: false },
      acquire() {
        throw new Error("must not acquire while disabled");
      },
    });

    expect(handoff.acquire(SOURCE, BOUNDS)).toBeNull();
    expect(releases).toEqual([]);
    handoff.dispose();
  });

  it("retains a lease after a failed host release and retries to acknowledgement", () => {
    const release = vi
      .fn<() => void>()
      .mockImplementationOnce(() => {
        throw new Error("host is busy");
      })
      .mockImplementation(() => undefined);
    const handoff = createMediaCapabilityHandoff({
      capabilities: { images: true },
      acquire() {
        return {
          id: "media/retry",
          release,
        };
      },
    });
    const lease = requireLease(handoff.acquire(SOURCE, BOUNDS, "1"));

    expect(() => lease.release()).toThrow("host is busy");
    expect(lease.active).toBe(true);
    expect(lease.releaseState).toBe("release-failed");
    expect(lease.releaseAttempts).toBe(1);

    expect(() => lease.release()).not.toThrow();
    expect(lease.active).toBe(false);
    expect(lease.releaseState).toBe("released");
    expect(lease.releaseAttempts).toBe(2);
    lease.release();
    expect(release).toHaveBeenCalledTimes(2);
    handoff.dispose();
  });

  it("reports unresolved leases from disposal and permits bounded recovery", () => {
    const release = vi
      .fn<() => void>()
      .mockImplementationOnce(() => {
        throw new Error("decoder still busy");
      })
      .mockImplementation(() => undefined);
    const handoff = createMediaCapabilityHandoff({
      capabilities: { images: true },
      acquire() {
        return {
          id: "media/disposal-retry",
          release,
        };
      },
    });
    const lease = requireLease(handoff.acquire(SOURCE, BOUNDS, "2"));

    let failure: unknown;
    try {
      handoff.dispose();
    } catch (cause: unknown) {
      failure = cause;
    }
    expect(failure).toBeInstanceOf(MediaCleanupError);
    expect(failure).toMatchObject({
      name: "MediaCleanupError",
      receipt: {
        released: [],
        unresolved: [{ id: "media/disposal-retry", attempts: 1, state: "release-failed" }],
      },
    });
    expect(lease.active).toBe(true);

    expect(() => handoff.dispose()).not.toThrow();
    expect(lease.releaseState).toBe("released");
    expect(release).toHaveBeenCalledTimes(2);
  });

  it("stops retrying a terminal release failure while retaining its receipt", () => {
    const release = vi.fn<() => void>().mockImplementation(() => {
      throw new Error("decoder cannot release");
    });
    const handoff = createMediaCapabilityHandoff({
      capabilities: { images: true },
      acquire() {
        return {
          id: "media/terminal",
          release,
        };
      },
    });
    const lease = requireLease(handoff.acquire(SOURCE, BOUNDS, "3"));

    for (let index = 0; index < MAX_MEDIA_RELEASE_ATTEMPTS; index += 1) {
      expect(() => lease.release()).toThrow("decoder cannot release");
    }
    expect(lease.releaseState).toBe("release-terminal");
    expect(lease.releaseAttempts).toBe(MAX_MEDIA_RELEASE_ATTEMPTS);
    expect(lease.active).toBe(true);
    expect(() => lease.release()).toThrow("decoder cannot release");
    expect(release).toHaveBeenCalledTimes(MAX_MEDIA_RELEASE_ATTEMPTS);

    let failure: unknown;
    try {
      handoff.dispose();
    } catch (cause: unknown) {
      failure = cause;
    }
    expect(failure).toBeInstanceOf(MediaCleanupError);
    expect(failure).toMatchObject({
      name: "MediaCleanupError",
      unresolved: [
        { id: "media/terminal", attempts: MAX_MEDIA_RELEASE_ATTEMPTS, state: "release-terminal" },
      ],
    });
    expect(release).toHaveBeenCalledTimes(MAX_MEDIA_RELEASE_ATTEMPTS);
  });
});

function requireLease(lease: MediaLease | null): MediaLease {
  if (lease === null) throw new Error("expected a host media lease");
  return lease;
}
