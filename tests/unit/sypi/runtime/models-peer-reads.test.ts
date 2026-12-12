import { describe, expect, it } from "vitest";
import { peerModels, type ModelsPeer } from "../../../../apps/sypi/src/runtime/models-peer.ts";

/**
 * A runtime whose profile reads supersede each other, as the private runtime's do: a read still in
 * flight when the next one is issued fails. `fail` makes the next read refuse.
 */
function supersedingRuntime() {
  let issued = 0;
  let model = "m";
  const state = { reads: 0, fail: false };
  const peer: ModelsPeer = {
    providerAuth: () =>
      Promise.resolve({
        providers: [],
        accounts: [
          {
            id: "cred-0",
            provider: "openai-codex",
            accountId: "a",
            model: "old",
            billing: "subscription",
          },
        ],
      }),
    listProviderBindings: () =>
      Promise.resolve([{ credentialReference: "cred-0", modelReference: model, model }]),
    loadDraft: async () => {
      const mine = ++issued;
      state.reads += 1;
      const refuse = state.fail;
      state.fail = false;
      await new Promise((resolve) => setTimeout(resolve, 1));
      if (refuse) throw new Error("the runtime is not reachable");
      if (mine !== issued) throw new Error("profile reply superseded; explicit readback required");
      return {
        sections: {
          authReferences: {
            values: {
              credentialReference: "cred-0",
              modelReference: model,
              modelControls: '{"effort":"high"}',
            },
          },
        },
      };
    },
    selectProviderBinding: () => Promise.resolve({}),
    saveDraft: () => Promise.resolve({ status: "saved" }),
    selectedSession: () => undefined,
    selectSessionModel: () => Promise.resolve({}),
    saveSessionModelDefault: () => Promise.resolve({}),
  };
  const setModel = (next: string): void => void (model = next);
  return { source: peerModels(peer, () => "profile-1"), state, setModel };
}

describe("reading the profile's model while another read is in flight", () => {
  it("lists the models and providers together, as the picker opens", async () => {
    const { source } = supersedingRuntime();
    const [listing, providers] = await Promise.all([source.models(), source.providers()]);
    expect(listing).toMatchObject({ ok: true, current: "cred-0/m" });
    // The account the profile runs on is marked: its read was not superseded either.
    const accounts = providers.ok ? providers.providers.flatMap((entry) => entry.accounts) : [];
    expect(accounts).toContainEqual(
      expect.objectContaining({ credentialId: "cred-0", active: true }),
    );
  });

  it("names the model and its effort together, as the status line starts", async () => {
    const { source } = supersedingRuntime();
    const [model, controls] = await Promise.all([source.current(), source.controls()]);
    expect(model).toBe("m");
    expect(controls).toEqual({ effort: "high" });
  });

  it("reads again once the shared read settled, so a later change shows", async () => {
    const { source, state, setModel } = supersedingRuntime();
    expect(await source.current()).toBe("m");
    setModel("n");
    expect(await source.current()).toBe("n");
    expect(state.reads).toBe(2);
  });

  it("gives every caller sharing a read its refusal", async () => {
    const { source, state } = supersedingRuntime();
    state.fail = true;
    const refusal = { ok: false, reason: "the runtime is not reachable" };
    expect(await Promise.all([source.models(), source.models()])).toEqual([refusal, refusal]);
    expect(state.reads).toBe(1);
  });
});
