import { expect, it, vi } from "vitest";
import { toolPreview } from "../../../../packages/runtime/src/plugins/tool-preview.ts";

const run = async (invoke: () => Promise<unknown>, signal = new AbortController().signal) => {
  const d = { operations: new Map() };
  const cancel = vi.fn<() => void>();
  const said = await toolPreview(d as never, {
    operation: { scope: { profileId: "p" }, owner: { permissionCeiling: ["network"] } } as never,
    host: { invoke, cancel } as never,
    handler: { id: "x.preview" } as never,
    input: {},
    signal,
  });
  expect(d.operations.size).toBe(0);
  return { said, cancel };
};

it("a preview that fails, is oversized or is late leaves the plain card", async () => {
  expect((await run(async () => ({ status: "completed", output: "ok" }))).said).toBe("ok");
  expect((await run(async () => Promise.reject(new Error("boom")))).said).toBeUndefined();
  expect(
    (await run(async () => ({ status: "completed", output: "x".repeat(4001) }))).said,
  ).toBeUndefined();
  vi.useFakeTimers();
  try {
    const late = run(() => new Promise(() => undefined));
    await vi.advanceTimersByTimeAsync(5000);
    const { said, cancel } = await late;
    expect(said).toBeUndefined();
    expect(cancel).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it("a call cancelled while its preview runs cancels the preview; one cancelled before never starts it", async () => {
  const controller = new AbortController();
  const running = run(() => new Promise(() => undefined), controller.signal);
  controller.abort();
  const { said, cancel } = await running;
  expect(said).toBeUndefined();
  expect(cancel).toHaveBeenCalledOnce();
  const invoke = vi.fn<() => Promise<unknown>>(async () => ({ status: "completed", output: "x" }));
  expect((await run(invoke, controller.signal)).said).toBeUndefined();
  expect(invoke).not.toHaveBeenCalled();
});
