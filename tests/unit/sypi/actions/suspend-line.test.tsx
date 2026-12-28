import { afterEach, describe, expect, it, vi } from "vitest";
import type { ActionResult } from "../../../../apps/sypi/src/actions/registry.ts";

const lent: string[] = [];
vi.mock("react", () => ({ useEffect: (effect: () => unknown) => effect() }));
vi.mock("@synthryn/sytui", () => ({
  useApp: () => ({
    suspend: () => lent.push("suspend"),
    withTerminal: async (work: () => void) => work(),
  }),
}));

describe.skipIf(process.platform === "win32")("Ctrl+Z", () => {
  afterEach(() => vi.restoreAllMocks());

  it("names fg on the handed-back terminal before it stops the job", async () => {
    const { SuspendKey } = await import("../../../../apps/sypi/src/suspend-key.tsx");
    vi.spyOn(process.stdout, "write").mockImplementation((text) => {
      lent.push(String(text));
      return true;
    });
    vi.spyOn(process, "kill").mockImplementation((_pid, signal) => {
      lent.push(String(signal));
      return true;
    });
    let run: (() => ActionResult | Promise<ActionResult>) | undefined;
    SuspendKey({
      actions: {
        provide: (action: { readonly run: typeof run }) => (run = action.run),
      } as never,
    });
    await run?.();
    expect(lent).toEqual(["\nSyPi is stopped. Type fg to return.\n", "SIGSTOP"]);
  });
});
