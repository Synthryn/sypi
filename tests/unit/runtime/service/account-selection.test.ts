import { expect, it } from "vitest";
import {
  AccountAffinity,
  accountForTurn,
} from "../../../../packages/runtime/src/service/application/account-routing.ts";
import type { ResolvedProfile } from "../../../../packages/runtime/src/profiles/resolve.ts";
import type { ModelFallbackPolicy } from "../../../../packages/runtime/src/sessions/provider-fallback.ts";
import type { PrivateRuntimeProvider } from "../../../../packages/runtime/src/service/application/types.ts";

const later = new Date(Date.now() + 3_600_000).toISOString();
interface Account {
  provider: PrivateRuntimeProvider;
  used: { short: number | null; weekly?: number };
}
const bodies: Record<string, unknown>[] = [];
const account = (c: string, short: number | null, model = "gpt-5"): Account => {
  const a: Account = {
    used: { short },
    provider: {
      kind: "responses",
      credentialReference: c,
      modelReference: `ref-${c}`,
      label: c,
      selection: { model, accountId: c, apiKey: "k" },
      fetcher: async (_input: unknown, init?: RequestInit) => {
        bodies.push(
          JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Record<string, unknown>,
        );
        return new Response("ok");
      },
      modelReasoning: () => ({
        efforts: ["low", "high"],
        thinking: [],
        budget: { min: 1, max: 2 },
      }),
      subscriptionUsage: () => ({
        observedAt: new Date().toISOString(),
        windows: [
          ...(a.used.short === null
            ? []
            : [
                {
                  name: "five-hour" as const,
                  usedPercent: a.used.short,
                  resetsAt: later,
                  windowMinutes: 300,
                },
              ]),
          ...(a.used.weekly === undefined
            ? []
            : [
                {
                  name: "seven-day" as const,
                  usedPercent: a.used.weekly,
                  resetsAt: later,
                  windowMinutes: 10080,
                },
              ]),
        ],
      }),
    },
  };
  return a;
};
const profile = (values: Record<string, unknown> = {}): ResolvedProfile =>
  ({ profileId: "p1", sections: { authReferences: { values } } }) as never;
const headroom: ModelFallbackPolicy = {
  chain: [],
  revert: "next-turn",
  on: "all",
  quota: { reservePct: 10, accounts: [], select: "headroom" },
};
const turn = (
  policy: ModelFallbackPolicy,
  all: Account[],
  own: Account,
  affinity: AccountAffinity,
  p = profile(),
) =>
  accountForTurn(
    policy,
    all.map((a) => a.provider),
    p,
    own.provider,
    own.provider,
    affinity,
  );

it("keeps the default pinned selection on the bound account, ranking nothing", () => {
  const [a, b] = [account("a", 80), account("b", 0)] as [Account, Account];
  const affinity = new AccountAffinity();
  const pinned = { ...headroom, quota: { reservePct: 10, accounts: [] } };
  for (const policy of [
    { chain: [], revert: "next-turn", on: "all" } as ModelFallbackPolicy,
    pinned,
  ])
    expect(turn(policy, [a, b], a, affinity)).toBe(a.provider);
  expect(affinity.get("p1")).toBeUndefined();
});

it("moves a turn to the emptier account of the same model", () => {
  const [a, b] = [account("a", 70), account("b", 10)] as [Account, Account];
  expect(turn(headroom, [a, b], a, new AccountAffinity())?.credentialReference).toBe("b");
});

it("never moves a turn to another model", () => {
  const [a, other] = [account("a", 70), account("other", 0, "gpt-5-mini")] as [Account, Account];
  expect(turn(headroom, [a, other], a, new AccountAffinity())).toBe(a.provider);
});

it("stays on its account while healthy even when a sibling gets emptier", () => {
  const [a, b] = [account("a", 20), account("b", 40)] as [Account, Account];
  const affinity = new AccountAffinity();
  expect(turn(headroom, [a, b], b, affinity)?.credentialReference).toBe("a");
  a.used.short = 80;
  b.used.short = 0;
  expect(turn(headroom, [a, b], b, affinity)?.credentialReference).toBe("a");
});

it.each([
  ["hot", 85],
  ["inside the reserve", 91],
  ["blocked", 100],
])("leaves its account once it is %s", (_name, used) => {
  const [a, b] = [account("a", 20), account("b", 40)] as [Account, Account];
  const affinity = new AccountAffinity();
  expect(turn(headroom, [a, b], b, affinity)?.credentialReference).toBe("a");
  a.used.short = used;
  expect(turn(headroom, [a, b], b, affinity)?.credentialReference).toBe("b");
  expect(affinity.get("p1")).toBe("b");
});

it("keeps the bound account when no account is allowed", () => {
  const [a, b] = [account("a", 100), account("b", 100)] as [Account, Account];
  expect(turn(headroom, [a, b], a, new AccountAffinity())).toBe(a.provider);
});

it("does not move a role-pinned turn or an extension-bound profile", () => {
  const [a, b] = [account("a", 70), account("b", 0)] as [Account, Account];
  const providers = [a.provider, b.provider];
  expect(
    accountForTurn(headroom, providers, profile(), a.provider, b.provider, new AccountAffinity()),
  ).toBe(b.provider);
  expect(turn(headroom, [a, b], a, new AccountAffinity(), profile({ providerChoice: {} }))).toBe(
    a.provider,
  );
});

it("lays the profile's model controls over the account it moves to", async () => {
  const [a, b] = [account("a", 70), account("b", 10)] as [Account, Account];
  const moved = turn(
    headroom,
    [a, b],
    a,
    new AccountAffinity(),
    profile({ modelControls: '{"effort":"high"}' }),
  );
  expect(moved?.credentialReference).toBe("b");
  await moved?.fetcher("https://x.invalid/", { body: "{}" });
  expect(bodies.at(-1)).toMatchObject({ reasoning: { effort: "high" } });
});

it("forgets the oldest remembered account past its capacity", () => {
  const affinity = new AccountAffinity(2);
  affinity.set("one", "a");
  affinity.set("two", "b");
  affinity.get("one");
  affinity.set("three", "c");
  expect([affinity.get("one"), affinity.get("two"), affinity.get("three")]).toEqual([
    "a",
    undefined,
    "c",
  ]);
});

it("pins per affinity key when one is given, so two conversations of a profile do not share an account", () => {
  const [a, b] = [account("a", 20), account("b", 40)] as [Account, Account];
  const affinity = new AccountAffinity();
  const call = (key: string, own: Account) =>
    accountForTurn(
      headroom,
      [a, b].map((x) => x.provider),
      profile(),
      own.provider,
      own.provider,
      affinity,
      key,
    );
  expect(call("s1", b)?.credentialReference).toBe("a");
  a.used.short = 0;
  b.used.short = 0;
  a.used.weekly = 50;
  expect(call("s2", b)?.credentialReference).toBe("b");
  expect(call("s1", b)?.credentialReference).toBe("a");
  expect(affinity.get("p1")).toBeUndefined();
});

it("a read-only lookup answers as the turn would but remembers nothing", () => {
  const [a, b] = [account("a", 20), account("b", 40)] as [Account, Account];
  const affinity = new AccountAffinity();
  const call = (peek: boolean, own: Account) =>
    accountForTurn(
      headroom,
      [a, b].map((x) => x.provider),
      profile(),
      own.provider,
      own.provider,
      affinity,
      "s1",
      peek,
    );
  expect(call(true, b)?.credentialReference).toBe("a");
  expect(affinity.peek("s1")).toBeUndefined();
  expect(call(false, b)?.credentialReference).toBe("a");
  a.used.short = 90;
  expect(call(true, b)?.credentialReference).toBe("b");
  expect(affinity.peek("s1")).toBe("a");
  a.used.short = 100;
  b.used.short = 100;
  expect(call(true, b)).toBe(b.provider);
  expect(affinity.peek("s1")).toBe("a");
});

it("a read-only lookup leaves the eviction order alone", () => {
  const [a, b] = [account("a", 20), account("b", 40)] as [Account, Account];
  const affinity = new AccountAffinity(2);
  const call = (key: string, peek = false) =>
    accountForTurn(
      headroom,
      [a, b].map((x) => x.provider),
      profile(),
      b.provider,
      b.provider,
      affinity,
      key,
      peek,
    );
  call("s1");
  call("s2");
  expect(call("s1", true)?.credentialReference).toBe("a");
  call("s3");
  expect([affinity.peek("s1"), affinity.peek("s2"), affinity.peek("s3")]).toEqual([
    undefined,
    "a",
    "a",
  ]);
});

it("stays on the bound account when the other account's model record refuses the profile's controls", () => {
  const [a, b] = [account("a", 70), account("b", 10)] as [Account, Account];
  b.provider = {
    ...b.provider,
    modelReasoning: () => ({ efforts: ["low"], thinking: [], budget: null }) as never,
  };
  const moved = turn(
    headroom,
    [a, b],
    a,
    new AccountAffinity(),
    profile({ modelControls: '{"effort":"high"}' }),
  );
  expect(moved).toBe(a.provider);
});
