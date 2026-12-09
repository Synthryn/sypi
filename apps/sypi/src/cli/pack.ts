import { resolve } from "node:path";
import { packConfig } from "../config/domains/storage.ts";
import { defaultStateDirectory } from "../runtime/open.ts";
import {
  openSettings,
  processIo,
  splitFlags,
  whereFrom,
  WHERE_FLAGS,
  type Io,
} from "./shared-io.ts";

const FLAGS = ["--state-directory", ...WHERE_FLAGS];

async function open(io: Io, values: ReadonlyMap<string, string>) {
  const settings = openSettings(io, whereFrom(values));
  const options = packConfig((definition) => settings.get(definition));
  settings.close();
  const stateDirectory = values.get("--state-directory") ?? defaultStateDirectory(io.env);
  const connection = await io.packs?.(stateDirectory, whereFrom(values));
  return { options, connection };
}

/** `sypi --pack <session-id> <file>`: returns the exit code. */
export async function run(args: readonly string[], io: Io = processIo()): Promise<number> {
  const parsed = splitFlags(args, FLAGS, []);
  if (typeof parsed === "string" || parsed.positional.length !== 2) {
    io.err(
      `sypi --pack: ${typeof parsed === "string" ? parsed : "needs a session id and a file"}\nusage: sypi --pack <session-id> <file>\n`,
    );
    return 2;
  }
  const [sessionId, file] = parsed.positional as [string, string];
  const { options, connection } = await open(io, parsed.values);
  const control = connection?.control;
  if (control === undefined) {
    io.err("sypi --pack: this runtime cannot pack sessions.\n");
    await connection?.close();
    return 1;
  }
  try {
    const result = await control.pack(sessionId, resolve(io.cwd, file), options);
    if (!result.ok) {
      io.err(`sypi --pack: ${result.reason}\n`);
      return 1;
    }
    const { path, messages, files, bytes, skipped } = result.value;
    io.out(`Wrote ${path}: ${messages} messages, ${files} files, ${bytes} bytes.\n`);
    for (const item of skipped) io.out(`  left out ${item.path}: ${item.reason}\n`);
    return 0;
  } finally {
    await connection?.close();
  }
}

/** `sypi --unpack <file> [--yes]`: returns the exit code. Nothing is imported unless the answer is yes. */
export async function runUnpack(args: readonly string[], io: Io = processIo()): Promise<number> {
  const parsed = splitFlags(args, FLAGS, ["--yes"]);
  if (typeof parsed === "string" || parsed.positional.length !== 1) {
    io.err(
      `sypi --unpack: ${typeof parsed === "string" ? parsed : "needs a file"}\nusage: sypi --unpack <file> [--yes]\n`,
    );
    return 2;
  }
  const path = resolve(io.cwd, parsed.positional[0] as string);
  const { options, connection } = await open(io, parsed.values);
  const control = connection?.control;
  if (control === undefined) {
    io.err("sypi --unpack: this runtime cannot import sessions.\n");
    await connection?.close();
    return 1;
  }
  try {
    const seen = await control.inspect(path, options);
    if (!seen.ok) {
      io.err(`sypi --unpack: ${seen.reason}\n`);
      return 1;
    }
    const pack = seen.value;
    io.out(
      `${pack.title ?? "Untitled session"} (from profile ${pack.profile}, ${pack.createdAt}): ${pack.messages} messages, ${pack.files.length} files.\n`,
    );
    if (pack.exists) io.out("This session is already here: it will be imported as a fork.\n");
    if (!parsed.on.has("--yes")) {
      if (!io.interactive) {
        io.err("sypi --unpack: confirm with --yes when not at a terminal. Nothing was imported.\n");
        return 1;
      }
      const answer = (await io.ask("Import it? [y/N] ")).trim().toLowerCase();
      if (answer !== "y" && answer !== "yes") {
        io.out("Nothing was imported.\n");
        return 0;
      }
    }
    const done = await control.unpack(path, options);
    if (!done.ok) {
      io.err(`sypi --unpack: ${done.reason}\n`);
      return 1;
    }
    const imported = done.value.imported;
    io.out(
      `Imported as session ${imported?.sessionId ?? "?"}${imported?.folder ? `; files are in ${imported.folder}` : ""}.\n`,
    );
    return 0;
  } finally {
    await connection?.close();
  }
}
