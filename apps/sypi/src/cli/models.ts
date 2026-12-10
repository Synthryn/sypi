import { processIo, splitFlags, whereFrom, WHERE_FLAGS, type Io } from "./shared-io.ts";

const USAGE = "usage: sypi --models [search]\n";

/** `sypi --models [search]`: one signed-in model per line (`key`, name, context, efforts); returns the exit code. */
export async function run(args: readonly string[], io: Io = processIo()): Promise<number> {
  const parsed = splitFlags(args, ["--state-directory", ...WHERE_FLAGS], []);
  if (typeof parsed === "string" || parsed.positional.length > 1) {
    io.err(
      `sypi --models: ${typeof parsed === "string" ? parsed : "too many arguments"}\n${USAGE}`,
    );
    return 2;
  }
  const search = parsed.positional[0]?.toLowerCase();
  const connection = await io.models(
    parsed.values.get("--state-directory"),
    whereFrom(parsed.values),
  );
  try {
    const listing = await connection.source.models();
    if (!listing.ok) {
      io.err(`sypi: ${listing.reason}\n`);
      return 1;
    }
    for (const entry of listing.models) {
      if (search !== undefined && !`${entry.key} ${entry.name}`.toLowerCase().includes(search))
        continue;
      const context =
        entry.contextWindow === null ? "" : ` ${Math.round(entry.contextWindow / 1000)}k`;
      const efforts = entry.efforts.length === 0 ? "" : ` [${entry.efforts.join(",")}]`;
      io.out(`${entry.key}  ${entry.name}${context}${efforts}\n`);
    }
    for (const failure of listing.failures) io.err(`${failure.provider}: ${failure.reason}\n`);
    for (const account of listing.narrowed ?? [])
      io.err(`${account.provider}: ${account.notice}\n`);
    return 0;
  } finally {
    await connection.close();
  }
}
