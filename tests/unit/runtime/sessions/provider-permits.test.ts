import { expect, test } from "vitest";
import { ProviderPermits } from "../../../../packages/runtime/src/sessions/provider-permits.ts";

/** A fetcher whose responses stay open until `finish` is called for that request. */
function held() {
  const open: (() => void)[] = [];
  const started: string[] = [];
  const fetcher = ((input: unknown) => {
    started.push(String(input));
    return new Promise<Response>((resolve) =>
      open.push(() => resolve(new Response(null, { status: 200 }))),
    );
  }) as unknown as typeof fetch;
  return { fetcher, started, finish: () => open.shift()?.() };
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test("a provider's own cap holds its requests back while another provider goes on", async () => {
  const permits = new ProviderPermits(4);
  permits.limits = new Map([["slow", 1]]);
  const { fetcher, started, finish } = held();
  const slow = permits.wrap(fetcher, 4, "slow");
  const fast = permits.wrap(fetcher, 4, "fast");
  void slow("slow-1");
  void slow("slow-2");
  void fast("fast-1");
  await tick();
  // The second slow request waits for its provider's slot, not for the overall one.
  expect(started).toEqual(["slow-1", "fast-1"]);
  finish();
  await tick();
  expect(started).toEqual(["slow-1", "fast-1", "slow-2"]);
});

test("the overall capacity still bounds every provider together, and a cap lifted live frees the line", async () => {
  const permits = new ProviderPermits(2);
  permits.limits = new Map([["a", 1]]);
  const { fetcher, started, finish } = held();
  const a = permits.wrap(fetcher, 2, "a");
  const b = permits.wrap(fetcher, 2, "b");
  void a("a-1");
  void a("a-2");
  void b("b-1");
  void b("b-2");
  await tick();
  expect(started).toEqual(["a-1", "b-1"]);
  permits.limits = new Map();
  finish();
  await tick();
  // One slot freed: a-2 is first in line and, with its cap gone, takes it.
  expect(started).toEqual(["a-1", "b-1", "a-2"]);
});
