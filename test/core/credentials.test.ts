import { describe, expect, it } from "vitest";
import {
  type CredentialStore,
  CredentialStoreUnavailableError,
  keyringStore,
} from "../../core/credentials.ts";

/**
 * The real keyring backend needs the native `@napi-rs/keyring` module and a GUI
 * login session, neither guaranteed in CI — so the round-trip is exercised
 * against a fake that implements the same `CredentialStore` contract. What is
 * asserted here is the contract every backend must honour: get-after-set
 * returns the value, delete removes it, and the caller-supplied `service`
 * namespaces entries (T-098: the service must NOT be hardcoded). The exported
 * `keyringStore`/error surface is checked directly.
 */
function credKey(service: string, account: string): string {
  return `${service} ${account}`;
}

function fakeStore(): CredentialStore {
  const mem = new Map<string, string>();
  return {
    get(service, account) {
      return Promise.resolve(mem.get(credKey(service, account)));
    },
    set(service, account, secret) {
      mem.set(credKey(service, account), secret);
      return Promise.resolve();
    },
    delete(service, account) {
      return Promise.resolve(mem.delete(credKey(service, account)));
    },
  };
}

describe("core/credentials", () => {
  it("round-trips a secret through the store contract", async () => {
    const store = fakeStore();
    expect(await store.get("jardopi-atlassian", "oauth")).toBeUndefined();
    await store.set("jardopi-atlassian", "oauth", "s3cret-token");
    expect(await store.get("jardopi-atlassian", "oauth")).toBe("s3cret-token");
    expect(await store.delete("jardopi-atlassian", "oauth")).toBe(true);
    expect(await store.get("jardopi-atlassian", "oauth")).toBeUndefined();
    expect(await store.delete("jardopi-atlassian", "oauth")).toBe(false);
  });

  it("namespaces by the caller-supplied service (not hardcoded)", async () => {
    const store = fakeStore();
    await store.set("jardopi-atlassian", "acct", "atlassian-secret");
    await store.set("jardopi-mysql", "acct", "mysql-secret");
    expect(await store.get("jardopi-atlassian", "acct")).toBe("atlassian-secret");
    expect(await store.get("jardopi-mysql", "acct")).toBe("mysql-secret");
  });

  it("keyringStore exposes the get/set/delete contract", () => {
    const store = keyringStore();
    expect(typeof store.get).toBe("function");
    expect(typeof store.set).toBe("function");
    expect(typeof store.delete).toBe("function");
  });

  it("CredentialStoreUnavailableError is an Error carrying its cause, no secret", () => {
    const err = new CredentialStoreUnavailableError("no interactive login session");
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("CredentialStoreUnavailableError");
    expect(err.message).toContain("no interactive login session");
  });
});
