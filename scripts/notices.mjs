// The licence files that travel with what SyPi publishes. A bundle names each file it inlines in a
// comment, so the third-party code in it is read from the bundle, not from a list kept by hand.
import {
  copyFileSync,
  existsSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const NOTICES = "THIRD-PARTY-NOTICES.md";
const FONT = "JetBrains Mono";
const INLINED = /^\s*\/\/ (\S*node_modules\/((?:@[^/\s]+\/)?[^/\s]+))\/\S+$/gmu;
const LICENCE_FILE = /^(?:licen[cs]e|copying|notice|third-?party-?notice)/iu;

/** What `source` inlines from others: package name to its directory, or to undefined for the font. */
export function thirdParty(source) {
  const found = new Map();
  for (const [, directory, name] of source.matchAll(INLINED))
    if (!name.startsWith("@synthryn/")) found.set(name, directory);
  if (/^\s*\/\/ \S*\/draw\/glyphs\.[jt]s$/mu.test(source)) found.set(FONT, undefined);
  return found;
}

function bundles(directory) {
  const dist = join(directory, "dist");
  if (!existsSync(dist)) return [];
  return readdirSync(dist, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".js"))
    .map((file) => readFileSync(join(dist, file), "utf8"));
}

function licenceText(directory, name) {
  const files = readdirSync(directory).filter((file) => LICENCE_FILE.test(file));
  if (files.length === 0) throw new Error(`${name} is bundled but ships no licence file`);
  return files
    .toSorted()
    .map((file) => readFileSync(join(directory, file), "utf8").trim())
    .join("\n\n");
}

/** A licence page of this repository as a section: its own title gives way to the section's. */
function vendored(title, path) {
  const text = readFileSync(path, "utf8").replace(/^# .*\n+/u, "");
  return `## ${title}\n\n${text.trim()}\n`;
}

const fontSection = (root) =>
  vendored(FONT, join(root, "packages", "plugin-sdk", "src", "draw", "FONT-LICENSE.md"));

const page = (sections) =>
  `# Third-party notices\n\nThis package contains the following third-party work.\n\n${sections.join("\n")}`;

/** Notices for the app, which bundles no package but carries the icon drawings and the font. */
export function appNotices(root = ROOT) {
  const icons = join(root, "apps", "sypi", "src", "ui", "ICON-LICENSES.md");
  return page([vendored("Lucide and Feather icons", icons), fontSection(root)]);
}

/** Writes a built plugin's licence files and returns their names, for its archive. */
export function writePluginNotices(directory, root = ROOT) {
  copyFileSync(join(root, "LICENSE"), join(directory, "LICENSE"));
  const found = new Map(bundles(directory).flatMap((source) => [...thirdParty(source)]));
  const notices = join(directory, NOTICES);
  if (found.size === 0) {
    rmSync(notices, { force: true });
    return ["LICENSE"];
  }
  const sections = [...found]
    .toSorted(([left], [right]) => (left < right ? -1 : 1))
    .map(([name, path]) => {
      if (path === undefined) return fontSection(root);
      const at = join(directory, path);
      const { version } = JSON.parse(readFileSync(join(at, "package.json"), "utf8"));
      return `## ${name}\n\nVersion ${version}\n\n\`\`\`text\n${licenceText(at, name)}\n\`\`\`\n`;
    });
  writeFileSync(notices, page(sections));
  return ["LICENSE", NOTICES];
}

/** Refuses a package directory that lacks its licence, or the notice of something it contains. */
export function checkLicences(directory, contains = []) {
  const label = basename(directory);
  if (!existsSync(join(directory, "LICENSE"))) throw new Error(`${label}: no LICENSE file`);
  const notices = join(directory, NOTICES);
  const headings = new Set(
    existsSync(notices)
      ? [...readFileSync(notices, "utf8").matchAll(/^## (.+)$/gmu)].map((match) => match[1])
      : [],
  );
  const inlined = bundles(directory).flatMap((source) => [...thirdParty(source).keys()]);
  const missing = [...new Set([...contains, ...inlined])].filter((name) => !headings.has(name));
  if (missing.length > 0) throw new Error(`${label}: ${NOTICES} lacks ${missing.join(", ")}`);
}
