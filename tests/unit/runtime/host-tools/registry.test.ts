import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HostToolRegistry } from "../../../../packages/runtime/src/host-tools/registry.ts";

const frames: string[] = [];
const registry = new HostToolRegistry(() => (frame) => {
  frames.push(new TextDecoder().decode(frame));
  return true;
});
const cancels = (): number => frames.filter((f) => f.includes("hosttools.cancel")).length;
const callId = (): string => /"callId":"([^"]+)"/u.exec(frames[0] ?? "")?.[1] ?? "";

beforeEach(() => {
  vi.useFakeTimers();
  frames.length = 0;
  registry.declare(
    "c",
    [{ name: "slow", description: "d", parameters: { type: "object" } }],
    new Set(),
    [],
  );
});
afterEach(() => vi.useRealTimers());

it("tells the host to cancel when a call times out", async () => {
  const outcome = registry.invoke("c", "slow", {}, "model-call");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(await outcome).toMatchObject({
    isError: true,
    content: [{ text: expect.stringContaining('"slow" did not answer in time') }],
  });
  expect(cancels()).toBe(1);
  expect(registry.result("c", callId(), [], undefined)).toBe(false);
});

it("stops a call that keeps sending updates after 10 minutes, naming the tool", async () => {
  const outcome = registry.invoke("c", "slow", {}, "model-call");
  for (let minute = 0; minute < 10; minute++) {
    await vi.advanceTimersByTimeAsync(59_000);
    expect(registry.update("c", callId())).toBe(true);
  }
  expect(cancels()).toBe(0);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await outcome).toMatchObject({
    isError: true,
    content: [{ text: expect.stringContaining('"slow" ran past the 10 minute limit') }],
  });
  expect(cancels()).toBe(1);
});
