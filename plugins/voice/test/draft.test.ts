import { expect, it } from "vitest";
import { parseIntent } from "../../../apps/sypi/src/features/plugin-views/intents.ts";
import { payloadRef, payloadsOf } from "../../../apps/sypi/src/features/plugin-views/payloads.ts";
import { dictationView } from "../src/dictate.ts";
import { settings } from "../src/config.ts";
import { nodesOf, type View } from "../src/panel.ts";

const view = (text: string | undefined): View => ({
  notice: "",
  speaking: false,
  queued: 0,
  engine: "x",
  ready: false,
  auto: "",
  spoken: undefined,
  error: undefined,
  lastReply: undefined,
  voices: [],
  maxVoices: 0,
  talkEnabled: false,
  download: undefined,
  talk: { phase: "off", muted: false, line: undefined },
  dictation: {
    ...dictationView(
      settings(null),
      { phase: "done", text, unseen: false, sent: false, error: undefined, using: undefined },
      false,
    ),
    ready: true,
  },
});

it("the transcript reaches the composer draft through the client's insert button: the panel holds it as a payload the button names", () => {
  const text = `${"a long dictated sentence, ".repeat(30)}end`;
  const nodes = nodesOf(view(text));
  const root = { kind: "group", nodeId: "voice", label: "Voice", children: nodes };
  const insert =
    JSON.stringify(nodes).match(/"nodeId":"(client:insert:payload:dictation)"/u)?.[1] ?? "";
  const intent = parseIntent(insert);
  expect(intent).toMatchObject({ verb: "insert", text: "payload:dictation" });
  const ref = payloadRef(intent?.text ?? "");
  expect(payloadsOf(root as never, 8, 65_536).get(ref ?? "")).toBe(text);
});

it("no transcript means no insert button", () => {
  expect(JSON.stringify(nodesOf(view(undefined)))).not.toContain("client:insert");
});
