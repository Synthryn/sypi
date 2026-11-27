// eval-kernel end to end: the model runs a Python cell that returns a table, a cell that draws a PNG
// and a cell that does both; the /eval panel and the result cards are captured. Needs a python3.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  capture,
  check,
  click,
  connect,
  installPlugin,
  pluginCommand,
  sendMessage,
  sleep,
  transcript,
  until,
  useFakeModel,
} from "./lib.mjs";

const TABLE =
  "scores = [{'team': 'Falcons', 'wins': 12, 'losses': 4}, {'team': 'Otters', 'wins': 9, 'losses': 7}, {'team': 'Herons', 'wins': 5, 'losses': 11}]";
// A PNG made with the standard library: a horizontal gradient.
const PLOT = `import zlib, struct
def chunk(kind, data):
    body = kind + data
    return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body))
w, h = 240, 120
raw = b"".join(b"\\x00" + b"".join(bytes([x, 255 - x, 128 + y]) for x in range(w)) for y in range(h))
display(b"\\x89PNG\\r\\n\\x1a\\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b""))`;

/** What the scripted model does for each prompt. */
export const scripts = {
  "show the scores": { tool: "eval.run", args: { language: "python", code: `${TABLE}\nscores` } },
  "draw the plot": { tool: "eval.run", args: { language: "python", code: PLOT } },
  "table and plot": {
    tool: "eval.run",
    args: { language: "python", code: `print('wins by team')\n${PLOT}\nscores` },
  },
};

export async function evalKernel({ run, out, model, log }) {
  const client = await connect(run.state);
  await useFakeModel(client, model.provider);
  await installPlugin(client, "eval-kernel");
  await sleep(1500);
  await sendMessage(client, "show the scores");
  await sleep(1500);
  // Expand the card by clicking its toggle (cells measured on this 50-row cell-mode screen).
  log(
    capture(run, join(out, "eval-1-table.png"), {
      settle: 3,
      rows: 50,
      cellsOnly: true,
      keys: [click(7, 10)],
    }),
  );
  await sendMessage(client, "draw the plot");
  await sleep(1500);
  log(capture(run, join(out, "eval-2-image.png"), { settle: 4, rows: 60 }));
  await sendMessage(client, "show the table and plot together");
  await sleep(1500);
  await pluginCommand(client, "eval");
  await sleep(1500);
  log(capture(run, join(out, "eval-3-panel.png"), { settle: 3, rows: 60 }));
  const tools = (await transcript(client)).filter((entry) => entry.kind === "tool");
  check(
    "the table cell returned columns and rows",
    tools.some((entry) => /Falcons/u.test(entry.content) && /columns/u.test(entry.content)),
  );
  const saved = join(run.workspace, ".sypi", "eval");
  await until("the saved images", () => existsSync(saved) && readdirSync(saved).length >= 2);
  check(
    "each drawing cell saved a PNG in the workspace",
    readdirSync(saved).every((name) => name.endsWith(".png")),
  );
  check(
    "the cells shared one kernel (cell numbers count up)",
    tools.some((entry) => /\\?"cell\\?":\s*3/u.test(entry.content)),
  );
}
