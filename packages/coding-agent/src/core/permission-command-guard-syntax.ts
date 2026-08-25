/** Combined short-flag characters (`-rf` → r,f); stops at `--`. */
export function flagChars(args: readonly string[]): Set<string> {
  const set = new Set<string>();
  for (const argument of args) {
    if (argument === "--") break;
    if (/^-[A-Za-z0-9]+$/.test(argument)) {
      for (const character of argument.slice(1)) set.add(character);
    }
  }
  return set;
}

/** Long flags with any `=value` stripped; stops at `--`. */
export function longFlags(args: readonly string[]): Set<string> {
  const set = new Set<string>();
  for (const argument of args) {
    if (argument === "--") break;
    if (argument.startsWith("--")) set.add(argument.split("=")[0] ?? argument);
  }
  return set;
}

/** Non-flag arguments (everything after a `--` separator counts). */
export function positionals(args: readonly string[]): string[] {
  const out: string[] = [];
  let separatorSeen = false;
  for (const argument of args) {
    if (!separatorSeen && argument === "--") {
      separatorSeen = true;
      continue;
    }
    if (!separatorSeen && argument.startsWith("-") && argument !== "-") continue;
    out.push(argument);
  }
  return out;
}

/** Git subcommand after global options like `-C <path>` / `-c k=v`. */
export function gitSubcommand(argv: readonly string[]): {
  sub: string | undefined;
  rest: string[];
} {
  let index = 1;
  while (index < argv.length) {
    const argument = argv[index];
    if (argument === undefined) break;
    if (argument === "-C" || argument === "-c") {
      index += 2;
      continue;
    }
    if (argument.startsWith("-")) {
      index += 1;
      continue;
    }
    return { sub: argument, rest: argv.slice(index + 1) };
  }
  return { sub: undefined, rest: [] };
}
