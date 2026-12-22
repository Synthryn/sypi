import { strict as assert } from "node:assert";
import { PublicExchange } from "@synthryn/sypi/sdk/client";
import {
  encodePublicResult,
  encodePublicRequest,
  parsePublicRequest,
  parseControlFrame,
  type ParsedControlFrame,
  type ControlValue,
  type PublicResult,
  type PublicActionValue,
} from "@synthryn/sypi/sdk/protocol";
import {
  clip,
  encodePluginHostFrame,
  expectChildRoles,
  isRecord,
  oneLine,
  plural,
  toHostJson,
  type ChildRolesResult,
  type PluginHostEffectSpec,
  type PluginHostMethodMap,
} from "@synthryn/sypi/sdk/host";
import {
  captureContributionData,
  isContributionConfigType,
  isContributionConfigValue,
  type ContributionMutation,
} from "@synthryn/sypi/sdk/contributions";
import { transformInput, type PluginObservationOrigin } from "@synthryn/sypi/sdk/hooks";

export async function consume(): Promise<void> {
  const control: ParsedControlFrame = parseControlFrame(
    new TextEncoder().encode('{"enabled":false}\n'),
  );
  const controlValue: ControlValue = control.value;
  assert.deepEqual(controlValue, Object.assign(Object.create(null), { enabled: false }));
  assert.throws(() => parseControlFrame(new TextEncoder().encode('{"x":1,"x":2}\n')), SyntaxError);
  const exchange = new PublicExchange();
  const first = exchange.prepare("client.session.detach", { attachmentId: "first" });
  const second = exchange.prepare("client.session.unsubscribe", { subscriptionId: "second" });
  assert.equal(parsePublicRequest(first.frame).method, "client.session.detach");
  assert.throws(() =>
    exchange.receive(
      new TextEncoder().encode(
        `${JSON.stringify({ jsonrpc: "2.0", id: first.id, result: { status: "unsubscribed" } })}\n`,
      ),
    ),
  );
  assert.deepEqual(
    exchange.receive(
      encodePublicResult("client.session.unsubscribe", second.id, { status: "unsubscribed" }),
    ),
    { kind: "settled" },
  );
  const secondResult: PublicResult<"client.session.unsubscribe"> = await second.result;
  assert.equal(secondResult.status, "unsubscribed");
  assert.deepEqual(
    exchange.receive(encodePublicResult("client.session.detach", first.id, { status: "detached" })),
    { kind: "settled" },
  );
  const firstResult: PublicResult<"client.session.detach"> = await first.result;
  assert.equal(firstResult.status, "detached");
  const effect: PluginHostEffectSpec = {
    kind: "state.compare-exchange",
    key: "preferences",
    expectedRevision: null,
    value: false,
  };
  const origin: PluginObservationOrigin = {
    profileId: "profile",
    configRevision: "config",
    submissionId: null,
  };
  const mutation: ContributionMutation = {
    kind: "remove",
    registrationId: "registration",
    expectedRevision: "revision",
  };
  assert.deepEqual(captureContributionData(mutation), mutation);
  assert.equal(isContributionConfigType({ kind: "boolean" }), true);
  assert.equal(isContributionConfigValue(false, { kind: "boolean" }), true);
  const action: PublicActionValue = { kind: "press" };
  assert.equal(action.kind, "press");
  assert.ok(
    encodePluginHostFrame(
      {
        jsonrpc: "2.0",
        id: "p:effect",
        method: "host.effect.admit",
        params: { instanceId: "instance", occurrenceId: "occurrence", remainingMs: 100, effect },
      },
      {
        direction: "plugin-to-host",
        protocol: { major: 1, minor: 1 },
        features: ["host.supervision.v1", "host.effects.v1"],
      },
    ).length,
  );
  assert.ok(
    encodePublicRequest(
      "client.command.invoke",
      "command",
      {
        attachmentId: "attachment",
        command: { registrationId: "command", expectedRevision: "revision" },
        submissionId: "submission",
        profileId: origin.profileId,
        expectedConfigRevision: origin.configRevision,
        arguments: false,
      },
      undefined,
      { protocol: { major: 1, minor: 1 }, features: ["plugin.commands.v1"] },
    ).length,
  );
  assert.equal(clip(oneLine(" a long\n  line "), 4), "a l…");
  assert.equal(plural(1, "file"), "1 file");
  assert.equal(plural(2, "match", "matches"), "2 matches");
  assert.equal(isRecord([]), false);
  assert.deepEqual(toHostJson({ list: [1, null] }), { list: [1, null] });
  assert.throws(() => toHostJson({ rate: 0.5 }), TypeError);
  assert.throws(() => transformInput({ phase: "run.before_settle" }), TypeError);
  // The `child.roles` answer is checked, never cast.
  assert.throws(() => expectChildRoles({ roles: [] }), TypeError);
  exchange.close();
}

export const roleIds = (offered: ChildRolesResult): string[] =>
  offered.roles.map((role) => role.roleId);

type KeyOf<T> = T extends unknown ? keyof T : never;
type Has<T, K extends string> = K extends KeyOf<T> ? true : false;
type Accepts<T, V> = V extends T ? true : false;
type DetachParams = Parameters<typeof PublicExchange.prototype.prepare<"client.session.detach">>[1];
type DetachResult = PublicResult<"client.session.detach">;
type EncodedDetach = Parameters<typeof encodePublicResult<"client.session.detach">>[2];
type Unsubscribed = { status: "unsubscribed" };

/** What the published types must refuse; a wrong entry fails the typecheck. */
export const publishedTypes: {
  detachTakesAttachment: Has<DetachParams, "attachmentId">;
  detachTakesSubscription: Has<DetachParams, "subscriptionId">;
  detachResultUnsubscribes: Accepts<DetachResult, Unsubscribed>;
  encodedDetachUnsubscribes: Accepts<EncodedDetach, Unsubscribed>;
  actionValueCarriesPermission: Has<PublicActionValue, "permission">;
  executeReplacesEffect: Has<PluginHostMethodMap["host.effect.execute"]["params"], "effect">;
} = {
  detachTakesAttachment: true,
  detachTakesSubscription: false,
  detachResultUnsubscribes: false,
  encodedDetachUnsubscribes: false,
  actionValueCarriesPermission: false,
  executeReplacesEffect: false,
};
