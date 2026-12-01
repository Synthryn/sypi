import { expect, it } from "vitest";
import { fill, placeholders, words } from "../src/template.ts";

it("splits into words with quotes kept as one argument, and fills after splitting so values never re-split", () => {
  const tokens = words(`transcribe --model {model} "{audio}" --prompt 'hi there' {language}`);
  expect(tokens).toEqual([
    "transcribe",
    "--model",
    "{model}",
    "{audio}",
    "--prompt",
    "hi there",
    "{language}",
  ]);
  expect(fill(tokens, { model: "/m dir/x.bin", audio: "/tmp/a b.wav", language: "en" })).toEqual([
    "transcribe",
    "--model",
    "/m dir/x.bin",
    "/tmp/a b.wav",
    "--prompt",
    "hi there",
    "en",
  ]);
  // A word that is only an unset placeholder goes; text around one stays.
  expect(fill(["{a}", "x={a}"], {})).toEqual(["x="]);
  expect(fill(["--voice", "{voice}", "-m", "{model}"], { model: "x" })).toEqual(["-m", "x"]);
  expect(placeholders(tokens)).toEqual(["model", "audio", "language"]);
  expect(() => words('say "oops')).toThrow("unclosed quote");
});
