import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Stand-ins for a recorder and a transcriber on one PATH folder. The recorder writes a WAV-sized file
 * to the `.wav` argument and either stops by itself after `recordSeconds` or waits for SIGINT.
 * The transcriber prints `heard` (or exits 1 when `fail` is set) and logs its arguments.
 */
export function fakeAudio(
  options: { recorder?: string; recordSeconds?: number; heard?: string; fail?: boolean } = {},
) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "sypi-dictation-test-")));
  const log = join(directory, "log");
  writeFileSync(log, "");
  const script = (name: string, body: string[]) => {
    const path = join(directory, name);
    writeFileSync(path, ["#!/bin/sh", ...body, ""].join("\n"));
    chmodSync(path, 0o755);
    return path;
  };
  script(options.recorder ?? "rec", [
    'for a in "$@"; do case "$a" in *.wav) out="$a";; esac; done',
    'head -c 4000 /dev/zero > "$out"',
    // Logged last: once these lines exist the file does too, so a test may stop the recording.
    `echo "RECORD $* AUDIODEV=$AUDIODEV" >> '${log}'`,
    `echo "PID $$" >> '${log}'`,
    `exec sleep ${options.recordSeconds ?? 30}`,
  ]);
  const transcriber = script("whisper-cli", [
    `echo "TRANSCRIBE $*" >> '${log}'`,
    options.fail
      ? "echo 'model load failed' >&2; exit 1"
      : `echo '${options.heard ?? "hello there [BLANK_AUDIO]"}'`,
  ]);
  const model = join(directory, "ggml-base.bin");
  writeFileSync(model, "model");
  return {
    directory,
    model,
    transcriber,
    lines: () => readFileSync(log, "utf8").split("\n").filter(Boolean),
    remove: () => rmSync(directory, { recursive: true, force: true }),
  };
}

/** Runs `body` with `directory` first on PATH, restoring it afterwards. */
export async function withPath<T>(directory: string, body: () => Promise<T>): Promise<T> {
  const before = process.env["PATH"];
  process.env["PATH"] = directory;
  try {
    return await body();
  } finally {
    if (before === undefined) delete process.env["PATH"];
    else process.env["PATH"] = before;
  }
}
