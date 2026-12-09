import { execFile } from "node:child_process";

/** Misspelt words with the checker's suggestions, best first. Correct words are absent. */
export type Misspelt = Map<string, string[]>;

export interface Checker {
  readonly name: string;
  check(words: readonly string[]): Promise<Misspelt>;
}

const TIMEOUT_MS = 8000;

/** Runs a command with `input` on stdin; rejects on a missing command, a failure or the deadline. */
function run(command: string, args: string[], input: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(command, args, { timeout: TIMEOUT_MS }, (error, out) => {
      if (error) reject(error);
      else resolve(out);
    });
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(input);
  });
}

/** macOS NSSpellChecker through JXA: one word per input line, one JSON array per word, no compile step. */
const JXA = `
ObjC.import("AppKit");
ObjC.import("Foundation");
const text = ObjC.unwrap($.NSString.alloc.initWithDataEncoding(
  $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile, $.NSUTF8StringEncoding));
const checker = $.NSSpellChecker.sharedSpellChecker;
checker.automaticallyIdentifiesLanguages = false;
const out = [];
for (const word of text.split("\\n")) {
  if (word === "") continue;
  const found = checker.checkSpellingOfStringStartingAt(word, 0);
  if (Number(found.length) === 0) { out.push(null); continue; }
  const guesses = checker.guessesForWordRangeInStringLanguageInSpellDocumentWithTag(
    $.NSMakeRange(0, word.length), word, checker.language, 0);
  out.push(guesses.js ? guesses.js.map((g) => ObjC.unwrap(g)).slice(0, 5) : []);
}
JSON.stringify(out);
`;

export const macChecker: Checker = {
  name: "macOS",
  async check(words) {
    const out = await run("osascript", ["-l", "JavaScript", "-e", JXA], words.join("\n"));
    const lists: unknown = JSON.parse(out);
    const misspelt: Misspelt = new Map();
    if (!Array.isArray(lists)) return misspelt;
    words.forEach((word, i) => {
      const found = lists[i];
      if (Array.isArray(found))
        misspelt.set(
          word,
          found.filter((g): g is string => typeof g === "string"),
        );
    });
    return misspelt;
  },
};

/** aspell and hunspell share the `-a` pipe protocol: `*` right, `&` wrong with suggestions, `#` wrong with none. */
const pipeChecker = (name: string): Checker => ({
  name,
  async check(words) {
    const out = await run(name, ["-a"], words.map((word) => `^${word}`).join("\n") + "\n");
    // The first line is the banner; each word then answers with one line.
    const lines = out.split("\n").slice(1);
    const misspelt: Misspelt = new Map();
    const answers = lines.filter((line) => line !== "");
    words.forEach((word, i) => {
      const line = answers[i] ?? "";
      if (line.startsWith("&"))
        misspelt.set(
          word,
          line
            .slice(line.indexOf(":") + 1)
            .split(",")
            .map((g) => g.trim())
            .filter(Boolean)
            .slice(0, 5),
        );
      else if (line.startsWith("#")) misspelt.set(word, []);
    });
    return misspelt;
  },
});

const present = (command: string): Promise<boolean> =>
  new Promise((resolve) => execFile(command, ["--version"], { timeout: 3000 }, (e) => resolve(!e)));

/** The checker this machine has: NSSpellChecker on macOS, else aspell, else hunspell; undefined when none. */
export async function findChecker(): Promise<Checker | undefined> {
  if (process.platform === "darwin") return macChecker;
  for (const name of ["aspell", "hunspell"]) if (await present(name)) return pipeChecker(name);
  return undefined;
}
