import { afterEach, describe, expect, it, vi } from "vitest";
import type { ActionResult } from "../../../../apps/sypi/src/actions/registry.ts";

const lent: string[] = [];
let shell = true;
vi.mock("../../../../apps/sypi/src/job-control.ts", () => ({
  hasJobControlShell: () => shell,
}));
vi.mock("react", () => ({ useEffect: (effect: () => unknown) => effect() }));
vi.mock("@synthryn/sytui", () => ({
  useApp: () => ({
    suspend: () => lent.push("suspend"),
    withTerminal: async (work: () => void) => work(),
  }),
}));

describe.skipIf(process.platform === "win32")("Ctrl+Z", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    lent.length = 0;
    shell = true;
  });

  const suspend = async (): Promise<ActionResult | undefined> => {
    const { SuspendKey } = await import("../../../../apps/sypi/src/suspend-key.tsx");
    let run: (() => ActionResult | Promise<ActionResult>) | undefined;
    SuspendKey({
      actions: {
        provide: (action: { readonly run: typeof run }) => (run = action.run),
        run: (id: string) => void lent.push(id),
      } as never,
    });
    return await run?.();
  };

  it("names fg on the handed-back terminal before it stops the job", async () => {
    vi.spyOn(process.stdout, "write").mockImplementation((text) => {
      lent.push(String(text));
      return true;
    });
    vi.spyOn(process, "kill").mockImplementation((_pid, signal) => {
      lent.push(String(signal));
      return true;
    });
    await suspend();
    expect(lent).toEqual(["\nSyPi is stopped. Type fg to return.\n", "SIGSTOP"]);
  });

  it("does not stop where no shell could continue it, and says why", async () => {
    shell = false;
    const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
    expect(await suspend()).toEqual({ ok: false, reason: expect.stringContaining("no shell") });
    expect(kill).not.toHaveBeenCalled();
    expect(lent).toEqual(["toast.show"]);
  });
});
