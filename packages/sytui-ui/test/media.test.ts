import { describe, expect, it } from "vitest";

import {
  Image,
  MEDIA_SURFACE_PROTOCOL,
  MAX_MEDIA_PAYLOAD_BYTES,
  Media,
  MediaInputError,
  createMediaCapabilityHandoff,
  createMediaSource,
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

  it("uses a fixed neutral custom surface only after capability gating", () => {
    const media = Image({
      alt: "architecture diagram",
      source: SOURCE,
      bounds: BOUNDS,
      capabilities: { images: true },
    });

    expect(childAt(media, 0)).toMatchObject({
      kind: "custom-surface",
      props: { protocol: MEDIA_SURFACE_PROTOCOL, alt: "architecture diagram" },
    });
    expect(JSON.stringify(media)).not.toContain("\u001b");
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
    const lease = handoff.acquire(SOURCE, BOUNDS);

    expect(lease).not.toBeNull();
    expect(requests).toEqual(["12x6"]);
    lease?.release();
    lease?.release();
    expect(releases).toEqual(["media/one"]);
    handoff.dispose();
    expect(releases).toEqual(["media/one"]);
    expect(handoff.acquire(SOURCE, BOUNDS)).toBeNull();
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
