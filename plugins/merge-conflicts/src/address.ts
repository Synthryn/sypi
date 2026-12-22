import {
  addressRequest,
  addressWriteRequest,
  pageAddressText,
  type AddressReply,
} from "@synthryn/sypi/sdk/addresses";
import { plain, type Choice } from "./markers.ts";
import type { Block, Conflicts } from "./service.ts";

const USAGE =
  "Use @merge-conflicts, @merge-conflicts/<n>, or @merge-conflicts/<n>/ours|theirs|base; write @merge-conflicts/<n> (the new text) or @merge-conflicts/all (ours, theirs, both or both-theirs-first).";
const SIDES = ["ours", "theirs", "base"] as const;
const SHARED: readonly Choice[] = ["ours", "theirs", "both", "both-theirs-first"];

const lines = (values: readonly string[]) => values.map(plain).join("\n");
const place = (block: Block) => `${block.path}:${block.hunk.from + 1}-${block.hunk.to + 1}`;

/** The block a path segment names, counted over every conflict block of the workspace. */
function find(blocks: readonly Block[], segment: string): Block {
  const found = /^[1-9]\d{0,5}$/u.test(segment) ? blocks[Number(segment) - 1] : undefined;
  if (found === undefined)
    throw new Error(
      blocks.length === 0
        ? "No conflict blocks in the workspace."
        : `No block ${segment}; there are ${blocks.length} (1 to ${blocks.length}). ${USAGE}`,
    );
  return found;
}

function listing(blocks: readonly Block[]): string {
  if (blocks.length === 0) return "No conflict blocks in the workspace.";
  return blocks
    .map((block) => {
      const { n, hunk } = block;
      const labels = [hunk.oursLabel, hunk.theirsLabel].filter((label) => label !== "").join(" | ");
      return `${n}  ${place(block)}${labels === "" ? "" : `  ${labels}`}`;
    })
    .join("\n");
}

/** The conflict blocks as `@merge-conflicts/<n>` entries, for completion and container search. */
export async function listAddress(
  service: Conflicts,
): Promise<{ entries: { path: string; detail: string }[] }> {
  const blocks = await service.blocks();
  return {
    entries: blocks
      .slice(0, 500)
      .map((block) => ({ path: String(block.n), detail: place(block).slice(0, 200) })),
  };
}

/** `@merge-conflicts[/<n>[/ours|theirs|base]]`: the conflict blocks git left in the workspace. */
export async function readAddress(service: Conflicts, input: unknown): Promise<AddressReply> {
  const request = addressRequest(input);
  const [first, side, ...extra] = request.path.split("/").filter(Boolean);
  const blocks = await service.blocks();
  if (first === undefined) return { text: pageAddressText(listing(blocks), request.query) };
  const block = find(blocks, first);
  if (extra.length > 0 || (side !== undefined && !SIDES.includes(side as never)))
    throw new Error(USAGE);
  const { hunk } = block;
  let text: string;
  if (side === undefined)
    text = `# ${place(block)}\n${lines(block.lines.slice(hunk.from, hunk.to + 1))}`;
  else if (side === "base") {
    if (hunk.base === undefined)
      throw new Error(
        "This block has no base section; git writes one only with merge.conflictStyle diff3 or zdiff3.",
      );
    text = lines(hunk.base);
  } else text = lines(hunk[side as "ours" | "theirs"]);
  return { text: pageAddressText(text, request.query) };
}

/**
 * `@merge-conflicts/<n>` replaces one block with the content; `@merge-conflicts/all` takes the side
 * the content names in every block. Each file is one write the person approves in the usual dock.
 */
export async function writeAddress(
  service: Conflicts,
  occurrenceId: string,
  input: unknown,
  remainingMs: number,
): Promise<AddressReply> {
  const { path, content } = addressWriteRequest(input);
  const segments = path.split("/").filter(Boolean);
  const [target] = segments;
  if (segments.length !== 1 || target === undefined) throw new Error(USAGE);
  const blocks = await service.blocks();
  if (target !== "all") {
    const block = find(blocks, target);
    const done = await service.resolve(
      occurrenceId,
      block.path,
      [{ hunk: block.hunk.number, choice: "text", text: content }],
      // The file's other blocks stay in conflict, so markers are expected.
      { allowMarkers: true, digest: block.digest, remainingMs },
    );
    return {
      text: `Replaced block ${target} of ${block.path}; ${done.remaining} conflict(s) left in the file. Not staged: the user marks it resolved in /conflicts, or runs git add.`,
    };
  }
  const choice = content.trim() as Choice;
  if (!SHARED.includes(choice))
    throw new Error(`Write one of ${SHARED.join(", ")} to @merge-conflicts/all.`);
  if (blocks.length === 0) throw new Error("No conflict blocks in the workspace.");
  const byFile = Map.groupBy(blocks, (block) => block.path);
  const receipt: string[] = [];
  let failed = 0;
  for (const [file, group] of byFile)
    try {
      await service.resolve(
        occurrenceId,
        file,
        group.map((block) => ({ hunk: block.hunk.number, choice })),
        { allowMarkers: false, digest: group[0]?.digest ?? "", remainingMs },
      );
      receipt.push(`${file}: took ${choice} for ${group.length} block(s)`);
    } catch (error) {
      failed += 1;
      receipt.push(
        `${file}: not written (${error instanceof Error ? error.message : String(error)})`,
      );
    }
  // Every file refused is a failed write, not a receipt the model could mistake for success.
  if (failed === byFile.size) throw new Error(receipt.join("\n"));
  return {
    text: pageAddressText(
      `${receipt.join("\n")}\nNot staged: the user marks files resolved in /conflicts, or runs git add.`,
      "",
      false,
    ),
  };
}
