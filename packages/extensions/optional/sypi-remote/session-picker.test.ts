import { describe, expect, it } from "vitest";
import { sessionMetadata, sessionTitle } from "./web/session-picker.js";

describe("remote session picker snapshot contract", () => {
  it("renders sparse session rows without fabricated metadata", () => {
    const session = { path: "/tmp/session.jsonl", id: "session-a" };
    expect(sessionTitle(session)).toBe("Untitled session");
    expect(sessionMetadata(session)).toBe("Session details unavailable");
  });

  it("renders bounded optional metadata when a snapshot provides it", () => {
    const session = {
      path: "/tmp/session.jsonl",
      id: "session-a",
      name: "Design review",
      modified: "2026-08-10T12:34:56.000Z",
      messageCount: 4,
    };
    expect(sessionTitle(session)).toBe("Design review");
    expect(sessionMetadata(session)).toContain("4 messages");
  });
});
