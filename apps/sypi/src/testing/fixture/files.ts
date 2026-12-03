import { samplePng } from "./png.ts";
import type { FixtureScript } from "./runtime.ts";

/** The file tools' results as the runtime sends them: a glob, a folder read, an image read and a flagged edit. */
export const files: FixtureScript = {
  async run(turn) {
    turn.begin("Look through src and check the generated client.");
    await turn.say("assistant-1", "assistant", "Listing the sources first. ");
    const glob = {
      status: "completed",
      operation: "glob",
      pattern: "src/**/*.ts",
      paths: ["src/app.ts", "src/util/paths.ts", "src/util/text.ts"],
      entriesVisited: 41,
      truncated: true,
      timedOut: false,
    };
    await turn.tool("tool-glob-1", "glob", JSON.stringify({ pattern: "src/**/*.ts" }), [
      JSON.stringify(glob),
    ]);
    const tree = {
      status: "completed",
      operation: "read-directory",
      path: "src",
      text: "src/\n  app.ts 2.0 KB\n  util/ (2 entries)",
      entries: 3,
      truncated: false,
    };
    await turn.tool("tool-tree-1", "read", JSON.stringify({ path: "src" }), [JSON.stringify(tree)]);
    const png = samplePng();
    const image = {
      status: "completed",
      operation: "read-image",
      path: "docs/login.png",
      mimeType: "image/png",
      bytes: png.length,
      data: png.toString("base64"),
    };
    await turn.tool("tool-image-1", "read", JSON.stringify({ path: "docs/login.png" }), [
      JSON.stringify(image),
    ]);
    const edit = {
      status: "completed",
      operation: "edit",
      revision: "r2",
      notice: "src/client.gen.ts looks generated; change its source and regenerate instead.",
    };
    await turn.tool(
      "tool-edit-1",
      "edit",
      JSON.stringify({ path: "src/client.gen.ts", oldText: "retries = 1", newText: "retries = 3" }),
      [JSON.stringify(edit)],
    );
    await turn.say("assistant-2", "assistant", "The generated client was edited; regenerate it.");
  },
};
