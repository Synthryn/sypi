import { describe, expect, it } from "vitest";

import {
  Image,
  MEDIA_SURFACE_PROTOCOL,
  MAX_MEDIA_PAYLOAD_BYTES,
  Media,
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
});

function requireLease(lease: MediaLease | null): MediaLease {
  if (lease === null) throw new Error("expected a host media lease");
  return lease;
}
