import { kib, short, text, type Act, type Node, type Review } from "./cards.ts";
import { diffLines } from "./diff.ts";
import { isText, type PackageFile } from "./skill.ts";

/** What file contents one view carries: the host refuses a view past 64 KiB, its other texts included. */
const SHOWN_BYTES = 40_000;
const MANIFEST = "SKILL.md";

const VERB = {
  install: "installing",
  update: "updating",
  remove: "removing",
  create: "saving",
} as const;

const LABEL: Record<Review["kind"], string> = {
  install: "Install",
  update: "Update",
  remove: "Remove",
  create: "Save skill",
};

const costOf = (body: string): number => Buffer.byteLength(JSON.stringify(body));

const fileList = (title: string, files: readonly PackageFile[]): string =>
  [title, ...files.map((file) => `${file.path}  ${kib(file.bytes.length)}`)].join("\n");

/** What a file would say from now on: its changed lines, or all of it when it is new; undefined when it is no text. */
function bodyOf(old: Buffer | undefined, now: Buffer): string | undefined {
  if (!isText(now)) return undefined;
  const whole = now.toString("utf8");
  const diff = old && isText(old) ? diffLines(old.toString("utf8"), whole) : undefined;
  return diff === undefined || costOf(diff) > SHOWN_BYTES ? whole : diff;
}

/**
 * Every file that is written or goes, whole, SKILL.md first; what does not fit in one view is named in
 * `left`. `readable` is whether the user can still read all of it before confirming: what is left out has
 * to be open to them in the source, which a skill the model wrote does not have.
 */
function contents(review: Review): { shown: string[]; left: string[]; readable: boolean } {
  const before = new Map((review.before ?? []).map(({ path, bytes }) => [path, bytes]));
  const files = review.pkg?.files ?? [];
  const shown: string[] = [];
  const left: string[] = [];
  let readable = true;
  let room = SHOWN_BYTES;
  for (const { path, bytes } of [
    ...files.filter((file) => file.path === MANIFEST),
    ...files.filter((file) => file.path !== MANIFEST),
  ]) {
    const old = before.get(path);
    before.delete(path);
    if (old?.equals(bytes)) continue;
    const head = `${old === undefined ? "added" : "changed"} ${path}`;
    const body = bodyOf(old, bytes);
    const cost = body === undefined ? 0 : costOf(body);
    if (body === undefined || cost > room) {
      left.push(
        `${head}  ${kib(bytes.length)}, ${body === undefined ? "not text" : "does not fit"}`,
      );
      if (path === MANIFEST || review.origin === undefined) readable = false;
    } else {
      room -= cost;
      shown.push(`${head}\n${body}`);
    }
  }
  for (const path of before.keys()) shown.push(`removed ${path}`);
  return { shown, left, readable };
}

/** The view the user reads before anything is written or deleted: all of it, then the buttons. */
export function reviewNodes(id: string, review: Review, acts: Map<string, Act>): Node[] {
  const { pkg, kind } = review;
  const label = `${LABEL[kind]} ${review.name}`;
  acts.set(`${id}-cancel`, { kind: "cancel", review: id });
  const cancel: Node = { kind: "button", nodeId: `${id}-cancel`, label: "Cancel" };
  const meta = [
    label,
    kind === "remove"
      ? "⚠ Deletes this skill folder and its files"
      : `● Review before ${VERB[kind]}`,
    `From ${review.source}${review.commit ? `  commit ${review.commit.slice(0, 10)}` : ""}`,
    ...(pkg ? [`${pkg.files.length} files, ${kib(pkg.bytes)}  ${short(pkg.digest)}`] : []),
    ...(review.beforeDigest ? [`Replaces ${short(review.beforeDigest)}`] : []),
  ].join("\n");
  if (kind === "remove") {
    acts.set(`${id}-accept`, { kind: "accept", review: id });
    return [
      text(`${id}-meta`, meta),
      text(`${id}-files`, fileList("Files removed", review.before ?? [])),
      { kind: "button", nodeId: `${id}-accept`, label },
      cancel,
    ];
  }
  const { shown, left, readable } = contents(review);
  if (readable) acts.set(`${id}-accept`, { kind: "accept", review: id });
  return [
    text(`${id}-meta`, meta),
    text(`${id}-files`, fileList("Files", pkg?.files ?? [])),
    text(`${id}-contents`, shown.length === 0 ? "No file changed." : shown.join("\n\n")),
    ...(left.length === 0
      ? []
      : [
          text(
            `${id}-left`,
            [
              readable
                ? `⚠ Not shown here; open them in the source before ${VERB[kind]}:`
                : review.origin === undefined
                  ? "⚠ Not shown here, and the model wrote it, so there is no source to read it in. Nothing can be written from here:"
                  : `⚠ ${MANIFEST} cannot be shown here, so nothing can be written from here:`,
              ...left,
            ].join("\n"),
          ),
        ]),
    ...(readable
      ? [{ kind: "button" as const, nodeId: `${id}-accept`, label, approves: true as const }]
      : []),
    cancel,
  ];
}
