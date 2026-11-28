// diagrams end to end: the model draws a flowchart and a sequence diagram (Mermaid, the built-in
// renderer, in the themed colours the package settings name), the same flowchart again (served from the
// cache), and a diagram with a syntax error (a result the model can read, not a failed turn). The
// pictures are saved in the package's data folder; the request guidance reaches the model.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import {
  capture,
  check,
  connect,
  installPlugin,
  sendMessage,
  sleep,
  transcript,
  until,
  useFakeModel,
} from "./lib.mjs";

const PIPELINE = [
  "flowchart LR",
  "  Src[Source files] --> Parse[Parser]",
  "  Parse --> Check{Valid?}",
  "  Check -->|yes| Emit[(Emitter)]",
  "  Check -->|no| Report([Report errors])",
  "  Report -.-> Src",
].join("\n");
const LOGIN = [
  "sequenceDiagram",
  "  autonumber",
  "  actor U as User",
  "  participant B as Browser",
  "  participant S as Server",
  "  U->>B: Open the app",
  "  B->>+S: POST /login",
  "  alt known user",
  "    S-->>-B: token",
  "  else unknown user",
  "    S--xB: 401",
  "  end",
  "  Note over B,S: the token is kept in memory",
  "  B-->>U: Dashboard",
].join("\n");

export const scripts = {
  "draw the pipeline": { tool: "diagram.render", args: { source: PIPELINE } },
  "draw the login": { tool: "diagram.render", args: { source: LOGIN, kind: "mermaid" } },
  "draw the pipeline again": { tool: "diagram.render", args: { source: PIPELINE } },
  "draw the broken": {
    tool: "diagram.render",
    args: { source: "flowchart TD\n  A --> B\n  B[unclosed" },
  },
};

/** Width, height and the pixel at (x, y) of a PNG this plugin wrote (8-bit RGBA, filter 0). */
function inspect(file, x, y) {
  const bytes = readFileSync(file);
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  const data = [];
  for (let at = 8; at < bytes.length; at += 12 + bytes.readUInt32BE(at))
    if (bytes.toString("latin1", at + 4, at + 8) === "IDAT")
      data.push(bytes.subarray(at + 8, at + 8 + bytes.readUInt32BE(at)));
  const raw = inflateSync(Buffer.concat(data));
  const i = y * (width * 4 + 1) + 1 + x * 4;
  return { width, height, pixel: [...raw.subarray(i, i + 4)] };
}

export async function diagrams({ run, out, model, log, fakeModel }) {
  const client = await connect(run.state);
  await useFakeModel(client, model);
  // Package settings go through the profile editor, as the Plugins settings page does.
  await client.peer.openProfileEditor(client.profileId);
  const guard = client.peer.getProfileEditorState(client.profileId)?.guard;
  await client.peer.setPluginSettings(
    client.profileId,
    [{ origin: "local:sypi-diagrams", packageId: "diagrams", value: { theme: "midnight" } }],
    guard,
  );
  await client.peer.saveProfileEditor(
    client.profileId,
    client.peer.getProfileEditorState(client.profileId).guard,
  );
  await installPlugin(client, "diagrams");
  await sleep(1500);
  const shot = (name, options) =>
    log(capture(run, join(out, name), { settle: 5, cols: 130, rows: 60, timeout: 30, ...options }));

  await sendMessage(client, "draw the pipeline please");
  await until("the flowchart's result", async () =>
    (await transcript(client)).some(
      (entry) => entry.kind === "tool" && /"ok":\s*true/u.test(entry.content),
    ),
  );
  shot("diagrams-1-flowchart.png");
  await sendMessage(client, "draw the login please");
  shot("diagrams-2-sequence.png");
  await sendMessage(client, "draw the pipeline again please");
  await sendMessage(client, "draw the broken one please");
  await sleep(1000);

  const tools = (await transcript(client)).filter((entry) => entry.kind === "tool");
  const results = tools.map((entry) => entry.content.replaceAll("\\", ""));
  check("four diagram calls ended", tools.length === 4);
  check(
    "the flowchart and the sequence diagram were drawn by the built-in renderer",
    /"diagram":\s*"flowchart"/u.test(results[0] ?? "") &&
      /"engine":\s*"builtin"/u.test(results[0] ?? "") &&
      /"diagram":\s*"sequence"/u.test(results[1] ?? ""),
  );
  check("the same source again came from the cache", /"cached":\s*true/u.test(results[2] ?? ""));
  check(
    "the syntax error came back as a result naming its line",
    /"ok":\s*false/u.test(results[3] ?? "") && /line 3/u.test(results[3] ?? ""),
  );

  const cache = join(run.state, "data", "diagrams", "cache");
  check("the pictures are in the package's data folder", existsSync(cache));
  const files = readdirSync(cache).filter((name) => name.endsWith(".png"));
  check("two distinct pictures were cached (the repeat reused one)", files.length === 2);
  const sizes = files.map((name) => inspect(join(cache, name), 0, 0));
  check(
    "each is a PNG painted in the midnight theme's canvas colour",
    sizes.length === 2 &&
      sizes.every(
        ({ width, height, pixel }) =>
          width > 100 && height > 100 && pixel.join() === [0x19, 0x1b, 0x22, 255].join(),
      ),
  );
  writeFileSync(join(out, "model.log"), fakeModel.output());
  const notes = fakeModel
    .output()
    .split("\n")
    .filter((line) => line.startsWith("SYS "));
  check(
    "the request guidance reached the model",
    notes.some((line) => line.includes("diagram.render tool (Mermaid source")),
  );
}
