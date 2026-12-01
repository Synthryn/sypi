import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_PATH } from "./engine.ts";

/**
 * macOS on-device recognition needs a program that links Apple's Speech framework and carries a
 * usage description. None ships with the package: this source is compiled on the user's own Mac
 * with their Swift toolchain (Xcode or the Command Line Tools) the first time it is needed.
 * It reads an audio file, sets requiresOnDeviceRecognition (no network) and prints the text.
 */
export const SWIFT_SOURCE = String.raw`import Foundation
import Speech

let args = CommandLine.arguments
func fail(_ message: String, _ code: Int32) -> Never {
  FileHandle.standardError.write(Data((message + "\n").utf8)); exit(code)
}
guard args.count >= 2 else { fail("usage: stt <audio> [locale|auto]", 64) }
let locale = args.count > 2 && args[2] != "auto" ? Locale(identifier: args[2]) : Locale.current
SFSpeechRecognizer.requestAuthorization { status in
  guard status == .authorized else {
    fail("Speech recognition is not allowed: enable it for your terminal in System Settings > Privacy & Security > Speech Recognition", 77)
  }
  guard let recognizer = SFSpeechRecognizer(locale: locale), recognizer.supportsOnDeviceRecognition else {
    fail("No on-device speech model for \(locale.identifier): add the language in System Settings > Keyboard > Dictation", 78)
  }
  let request = SFSpeechURLRecognitionRequest(url: URL(fileURLWithPath: args[1]))
  request.requiresOnDeviceRecognition = true
  request.shouldReportPartialResults = false
  recognizer.recognitionTask(with: request) { result, error in
    if let result = result, result.isFinal { print(result.bestTranscription.formattedString); exit(0) }
    if let error = error { fail(error.localizedDescription, 1) }
  }
}
RunLoop.main.run()
`;

const PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>app.sypi.voice.stt</string><key>NSSpeechRecognitionUsageDescription</key><string>SyPi turns your dictation into text on this Mac.</string></dict></plist>
`;

const run = (file: string, args: readonly string[], cwd?: string) => {
  const { promise, resolve } = Promise.withResolvers<{
    ok: boolean;
    output: string;
  }>();
  execFile(
    file,
    args,
    {
      cwd,
      timeout: 180_000,
      maxBuffer: 1 << 20,
      env: { PATH: DEFAULT_PATH, HOME: process.env["HOME"] ?? "" },
    },
    (error, stdout, stderr) => resolve({ ok: error === null, output: `${stdout}${stderr}`.trim() }),
  );
  return promise;
};

export type HelperResult = { readonly path: string } | { readonly problem: string };

/** The compiled helper inside `directory`, built from the bundled source when absent or out of date. */
export async function ensureHelper(
  directory: string | undefined,
  platform: string = process.platform,
  exec: typeof run = run,
): Promise<HelperResult> {
  if (platform !== "darwin")
    return {
      problem: "The system engine is macOS only; use dictationEngine local.",
    };
  if (directory === undefined)
    return {
      problem: "The host gave the voice plugin no data folder to build the speech helper in.",
    };
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const source = join(directory, "stt.swift");
  const binary = join(directory, "stt");
  const current =
    existsSync(binary) && existsSync(source) && readFileSync(source, "utf8") === SWIFT_SOURCE;
  if (current) return { path: binary };
  if (!(await exec("/usr/bin/xcode-select", ["-p"])).ok)
    return {
      problem:
        "The system engine builds a small helper with Swift, which needs Xcode or the Command Line Tools (xcode-select --install). Or use dictationEngine local.",
    };
  // A failed build must not leave the old binary next to the new source.
  rmSync(binary, { force: true });
  writeFileSync(source, SWIFT_SOURCE);
  writeFileSync(join(directory, "Info.plist"), PLIST);
  const built = await exec(
    "/usr/bin/swiftc",
    [
      "-O",
      "stt.swift",
      "-Xlinker",
      "-sectcreate",
      "-Xlinker",
      "__TEXT",
      "-Xlinker",
      "__info_plist",
      "-Xlinker",
      "Info.plist",
      "-o",
      "stt",
    ],
    directory,
  );
  return built.ok
    ? { path: binary }
    : {
        problem: `Building the speech helper failed: ${built.output.slice(0, 300)}`,
      };
}
