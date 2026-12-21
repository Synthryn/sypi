import { strict as assert } from "node:assert";
import { PublicExchange } from "@synthryn/sypi/sdk/client";
import {
  encodePublicResult,
  parsePublicRequest,
  parseControlFrame,
} from "@synthryn/sypi/sdk/protocol";
import { PluginHostFramer } from "@synthryn/sypi/sdk/host";
import { isPluginHookPhase } from "@synthryn/sypi/sdk/hooks";
import { isContributionDescriptor } from "@synthryn/sypi/sdk/contributions";

assert.equal(typeof PluginHostFramer, "function");
assert.equal(isPluginHookPhase("before.message"), false);
assert.equal(isContributionDescriptor({}), false);
assert.deepEqual(
  parseControlFrame(Buffer.from('{"enabled":false}\n')).value,
  Object.assign(Object.create(null), { enabled: false }),
);
assert.throws(() => parseControlFrame(Buffer.from('{"x":1,"x":2}\n')), SyntaxError);
const exchange = new PublicExchange();
const first = exchange.prepare("client.session.detach", { attachmentId: "first" });
const second = exchange.prepare("client.session.unsubscribe", { subscriptionId: "second" });
assert.deepEqual(parsePublicRequest(first.frame).params, { attachmentId: "first" });
assert.deepEqual(parsePublicRequest(second.frame).params, { subscriptionId: "second" });
let firstSettled = false;
const observedFirst = first.result.then((result) => {
  firstSettled = true;
  return result;
});
assert.throws(
  () =>
    exchange.receive(
      Buffer.from(
        JSON.stringify({
          jsonrpc: "2.0",
          id: first.id,
          result: { status: "unsubscribed" },
        }) + "\n",
      ),
    ),
  /invalid public exchange frame/u,
);
assert.deepEqual(
  exchange.receive(
    encodePublicResult("client.session.unsubscribe", second.id, {
      status: "unsubscribed",
    }),
  ),
  { kind: "settled" },
);
assert.deepEqual(await second.result, { status: "unsubscribed" });
assert.equal(firstSettled, false);
const reply = encodePublicResult("client.session.detach", first.id, { status: "detached" });
assert.deepEqual(exchange.receive(reply), { kind: "settled" });
assert.deepEqual(await observedFirst, { status: "detached" });
assert.deepEqual(exchange.receive(reply), { kind: "ignored" });
exchange.close();
for (const specifier of [
  "sypi",
  "@synthryn/sypi/packages/protocol/src/public-session-contract.ts",
  "@synthryn/sypi/dist/packages/protocol/src/public-session-contract.js",
]) {
  await assert.rejects(import(specifier), { code: "ERR_PACKAGE_PATH_NOT_EXPORTED" });
}
process.stdout.write(
  "SDK_DATA_COHORT_OK (correlation, pending preservation, five entries, deep-import refusal)\n",
);
