import { describe, expect, it } from "vitest";
import { mount } from "./harness.tsx";

describe("/clear", () => {
  it("asks first when the session has messages, clears on confirm and says so in the transcript", async () => {
    const t = await mount();
    try {
      await t.message("hello");
      await t.run("session.clear");
      expect(t.view.frame()).toContain("Clear the context?");
      expect(t.control.clears).toBe(0);
      await t.view.user.press(t.view.getByRole("button", { name: "Clear" }));
      await t.settle();
      expect(t.control.clears).toBe(1);
      expect(t.view.frame()).not.toContain("Clear the context?");
      expect(t.messages().at(-1)?.text).toContain("Context cleared");
      // The earlier messages stay in the transcript: only what is sent is emptied.
      expect(t.messages()[0]?.id).toBe("hello");
    } finally {
      await t.close();
    }
  });

  it("keeps the context when the person declines", async () => {
    const t = await mount();
    try {
      await t.message("hello");
      await t.run("session.clear");
      await t.view.user.press(t.view.getByRole("button", { name: "Keep" }));
      await t.settle();
      expect(t.control.clears).toBe(0);
      expect(t.view.frame()).not.toContain("Clear the context?");
    } finally {
      await t.close();
    }
  });

  it("clears an empty session or a session with confirming off at once", async () => {
    const empty = await mount();
    try {
      await empty.run("session.clear");
      expect(empty.control.clears).toBe(1);
    } finally {
      await empty.close();
    }
    const quick = await mount({ contextView: { confirmClear: false } });
    try {
      await quick.message("hello");
      await quick.run("session.clear");
      expect(quick.control.clears).toBe(1);
    } finally {
      await quick.close();
    }
  });

  it("shows the runtime's refusal and leaves no cleared notice", async () => {
    const t = await mount({ contextView: { confirmClear: false } });
    try {
      t.control.clearResult = { ok: false, reason: "a run is active; stop it first" };
      await t.message("hello");
      const result = await t.run("session.clear");
      expect(result).toMatchObject({ ok: false });
      expect(t.view.frame()).toContain(
        "Could not clear the context: a run is active; stop it first",
      );
      expect(t.messages().some((m) => m.text.includes("Context cleared"))).toBe(false);
    } finally {
      await t.close();
    }
  });
});
