import { type PluginHostJson, toHostJson } from "@synthryn/sypi/sdk/host";
import {
  ADDRESS_CONTRIBUTION_ID,
  ADDRESS_LIST_CONTRIBUTION_ID,
  ADDRESS_WRITE_CONTRIBUTION_ID,
} from "@synthryn/sypi/sdk/addresses";
import { listAddress, readAddress, writeAddress } from "./address.ts";
import { CHOICES, type Choice } from "./markers.ts";
import type { Resolution } from "./resolve.ts";
import type { Conflicts } from "./service.ts";

export type Args = Readonly<Record<string, unknown>>;

const headOf = (value: string, max: number) => value.slice(0, max);

function path(args: Args): string {
  const value = args["path"];
  if (typeof value !== "string" || value === "" || value.length > 512)
    throw new Error("path is required: a conflicted file from conflicts_list.");
  return value;
}

/** The model's decisions, checked before anything is read or asked. */
function resolutions(args: Args): Resolution[] {
  const list = args["resolutions"];
  if (!Array.isArray(list) || list.length === 0 || list.length > 50)
    throw new Error("resolutions: 1 to 50 entries of { hunk, choice, text? }.");
  return list.map((entry: unknown) => {
    const { hunk, choice, text } = (entry ?? {}) as Record<string, unknown>;
    if (!Number.isSafeInteger(hunk) || (hunk as number) < 1)
      throw new Error("hunk is the block number from conflicts_show, starting at 1.");
    if (typeof choice !== "string" || !CHOICES.includes(choice as Choice))
      throw new Error(`choice is one of ${CHOICES.join(", ")}.`);
    if (text !== undefined && (typeof text !== "string" || text.length > 12_000))
      throw new Error("text is a string of at most 12000 characters.");
    return {
      hunk: hunk as number,
      choice: choice as Choice,
      ...(text === undefined ? {} : { text }),
    };
  });
}

/** Runs one of the three tools and shapes its answer to the manifest's output schema. */
export async function toolOutput(
  service: Conflicts,
  occurrenceId: string,
  tool: string,
  args: Args,
  remainingMs: number,
): Promise<PluginHostJson> {
  if (tool === ADDRESS_CONTRIBUTION_ID) return toHostJson(await readAddress(service, args));
  if (tool === ADDRESS_LIST_CONTRIBUTION_ID) return toHostJson(await listAddress(service));
  if (tool === ADDRESS_WRITE_CONTRIBUTION_ID)
    return toHostJson(await writeAddress(service, occurrenceId, args, remainingMs));
  if (tool === "conflicts_list") {
    const { operation, files } = await service.list();
    const text = files.filter((file) => file.text && file.hunks > 0).length;
    return {
      operation,
      files: files.slice(0, 100).map((file) => ({
        path: headOf(file.path, 512),
        state: file.state,
        hunks: file.hunks,
        note: headOf(file.note, 500),
      })),
      summary:
        files.length === 0
          ? "No conflicted files."
          : `${files.length} conflicted file(s); ${text} with conflict blocks to resolve.`,
    };
  }
  if (tool === "conflicts_show") {
    const context = args["context"];
    if (
      context !== undefined &&
      (!Number.isSafeInteger(context) || (context as number) < 0 || (context as number) > 10)
    )
      throw new Error("context is a whole number from 0 to 10.");
    const shown = await service.show(path(args), (context as number | undefined) ?? 3);
    // A two-way conflict has no `base`; host JSON carries no `undefined`, so the key is left out.
    return toHostJson({
      ...shown,
      path: headOf(shown.path, 512),
      hunks: shown.hunks.map(({ base, ...hunk }) => ({
        ...hunk,
        ...(base === undefined ? {} : { base }),
        oursLabel: headOf(hunk.oursLabel, 200),
        theirsLabel: headOf(hunk.theirsLabel, 200),
        baseLabel: headOf(hunk.baseLabel, 200),
      })),
    });
  }
  if (tool === "conflicts_resolve") {
    const { digest, allowMarkers } = args;
    if (digest !== undefined && (typeof digest !== "string" || digest.length > 64))
      throw new Error("digest is the value conflicts_show returned.");
    if (allowMarkers !== undefined && typeof allowMarkers !== "boolean")
      throw new Error("allowMarkers is true or false.");
    const file = path(args);
    const done = await service.resolve(occurrenceId, file, resolutions(args), {
      allowMarkers: allowMarkers === true,
      ...(digest === undefined ? {} : { digest }),
      remainingMs,
    });
    return {
      status: done.remaining === 0 ? "resolved" : "partial",
      path: headOf(file, 512),
      applied: done.applied,
      remaining: done.remaining,
      note:
        done.remaining === 0
          ? "No conflict markers are left. The file is not staged: the user marks it resolved in the /conflicts panel, or runs git add."
          : `${done.remaining} conflict(s) remain in the file.`,
    };
  }
  throw new Error("Unknown handler");
}
