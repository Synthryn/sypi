import { describe, expect, it, vi } from "vitest";

type SpawnStub = (
  command: string,
  args: string[],
  options: object,
) => {
  once: (event: "error" | "spawn", listener: (error?: Error) => void) => void;
  unref: () => void;
};

const spawn = vi.hoisted(() =>
  vi.fn<SpawnStub>(() => ({
    once: (event, listener) => {
      if (event === "spawn") listener();
    },
    unref: () => {},
  })),
);

vi.mock("node:child_process", () => ({ spawn }));

const { openBrowser } = await import("../src/utils/open-browser.ts");

describe("openBrowser", () => {
  // The target is named by the login server and opens with no click, so a scheme
  // whose handler is an arbitrary program never reaches `open`/`xdg-open`.
  it("launches only http and https targets", async () => {
    for (const target of [
      "file:///Applications/Calculator.app",
      "vscode://extension/install",
      "javascript:alert(1)",
      "not-a-url",
      "",
    ]) {
      spawn.mockClear();
      await expect(openBrowser(target)).rejects.toThrow("only http and https targets are opened");
      expect(spawn).not.toHaveBeenCalled();
    }

    for (const target of ["https://radius.example/authorize", "http://127.0.0.1:8788/callback"]) {
      spawn.mockClear();
      void openBrowser(target);
      expect(spawn).toHaveBeenCalledOnce();
      expect(spawn.mock.calls[0]?.[1]).toContain(target);
    }
  });
});
