import { expect, it } from "vitest";
import { replaceBearerTokenController } from "./bearer-token-input.ts";

it("clearing a submitted or removed bearer token discards undo and redo history", () => {
  let controller = replaceBearerTokenController();
  try {
    for (const token of ["submitted-token", "removed-token"]) {
      expect(controller.paste(token).ok).toBe(true);
      expect(controller.snapshot.value).toBe(token);
      const previous = controller;
      controller = replaceBearerTokenController(previous);
      expect(controller.undo().ok).toBe(true);
      expect(controller.snapshot.value).toBe("");
      expect(controller.redo().ok).toBe(true);
      expect(controller.snapshot.value).toBe("");
      expect(controller.snapshot.canUndo).toBe(false);
      expect(controller.snapshot.canRedo).toBe(false);
      expect(previous.disposed).toBe(true);
      expect(previous.undo().ok).toBe(false);
    }
  } finally {
    controller.dispose();
  }
});

it("switching servers cannot restore or rebind the previous server's bearer token", () => {
  let controller = replaceBearerTokenController();
  try {
    expect(controller.paste("first-server-token").ok).toBe(true);
    controller = replaceBearerTokenController(controller);
    expect(controller.undo().ok).toBe(true);
    expect(controller.snapshot.value).toBe("");
    expect(controller.paste("second-server-token").ok).toBe(true);
    expect(controller.snapshot.value).toBe("second-server-token");
    expect(controller.undo().ok).toBe(true);
    expect(controller.snapshot.value).toBe("");
    expect(controller.redo().ok).toBe(true);
    expect(controller.snapshot.value).toBe("second-server-token");
    controller = replaceBearerTokenController(controller);
    expect(controller.undo().ok).toBe(true);
    expect(controller.snapshot.value).toBe("");
  } finally {
    controller.dispose();
  }
});
