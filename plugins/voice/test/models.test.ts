import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { discoverModels } from "../src/models.ts";

const homes: string[] = [];
const home = () => {
  const path = realpathSync(mkdtempSync(join(tmpdir(), "sypi-models-")));
  homes.push(path);
  return path;
};
const touch = (path: string) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, "x".repeat(2_000_000));
};
afterEach(() => {
  for (const path of homes.splice(0)) rmSync(path, { recursive: true, force: true });
});

it("lists whisper model files from the usual folders and an extra one, base before tiny, ignoring other files", () => {
  const h = home();
  touch(join(h, ".cache/whisper/ggml-tiny.bin"));
  touch(join(h, ".cache/whisper/ggml-base.en.bin"));
  touch(join(h, ".cache/whisper/notes.txt"));
  touch(join(h, "models/nested/deeper/ggml-small.bin"));
  touch(join(h, "elsewhere/ggml-medium.bin"));
  writeFileSync(join(h, ".cache/whisper/ggml-empty.bin"), "");
  const found = discoverModels("whisper", join(h, "elsewhere"), h, [
    "~/.cache/whisper",
    "~/models",
  ]);
  expect(found.map(({ name }) => name)).toEqual([
    "ggml-base.en.bin",
    "ggml-small.bin",
    "ggml-tiny.bin",
    "ggml-medium.bin",
  ]);
  expect(found[0]).toMatchObject({
    path: join(h, ".cache/whisper/ggml-base.en.bin"),
    megabytes: 2,
  });
});

it("lists piper voices (.onnx) and nothing when no folder exists", () => {
  const h = home();
  touch(join(h, ".local/share/piper/en/en_US-lessac-medium.onnx"));
  touch(join(h, ".local/share/piper/en/en_US-lessac-medium.onnx.json"));
  expect(
    discoverModels("piper", undefined, h, ["~/.local/share/piper"]).map((m) => m.name),
  ).toEqual(["en_US-lessac-medium.onnx"]);
  expect(discoverModels("whisper", undefined, h, ["~/nowhere"])).toEqual([]);
});
