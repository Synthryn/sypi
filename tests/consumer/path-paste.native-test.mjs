import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import { fixture, until } from "./client-pty.mjs";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

// The message box shows this only while it holds no text.
const EMPTY_BOX = "Message SyPi";

void describe("image files dropped on a real terminal", () => {
  void it(
    "become attachments whether quoted, escaped or a file address",
    // test-lint-allow no-timeout-override: node --test has no default limit, so a hung terminal would hang the run
    { timeout: 60_000 },
    async (t) => {
      const { root, launch } = fixture(t);
      // Without this a fresh home opens first-run setup, which has no message box.
      const settings = join(root, ".sypi", "config");
      mkdirSync(settings, { recursive: true });
      writeFileSync(join(settings, "settings.toml"), "[onboarding]\ndone = true\n");
      const folder = join(root, "dropped-folder");
      mkdirSync(folder);
      const file = (name) => {
        const path = join(folder, name);
        writeFileSync(path, PNG);
        return path;
      };
      const spellings = [
        ["quoted.png", `'${file("a quoted.png")}'`],
        ["escaped.png", file("an escaped.png").replaceAll(" ", "\\ ")],
        ["address.png", pathToFileURL(file("an address.png")).href],
      ];
      const client = await launch();
      await until(() => client.output().includes(EMPTY_BOX));
      for (const [name, pasted] of spellings) {
        const before = client.output().length;
        client.type(`\u001b[200~${pasted}\u001b[201~`);
        // The path may show for a frame while the file is read. Hangs here if it is never attached,
        // or stays in the message.
        await until(() => {
          const drawn = client.output().slice(before);
          return (
            drawn.includes(`${name} 1x1`) &&
            drawn.lastIndexOf(EMPTY_BOX) > drawn.lastIndexOf("dropped-folder")
          );
        });
      }
    },
  );
});
