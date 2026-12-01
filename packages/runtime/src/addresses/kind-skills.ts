import { lstatSync, readFileSync } from "node:fs";
import { META_KINDS } from "../../../protocol/src/meta-address.ts";
import type { AddressKindSpec } from "./spec.ts";
import { AddressError, clipText, lineRange, listing, type AddressRun } from "./types.ts";

const MAX_TEXT_BYTES = 64 * 1024;
const MAX_FILE_BYTES = 4 * 1024 * 1024;

/** `@skills/<id>` and the file under it: the path may arrive as one `id/file` segment from a listing. */
const parts = (path: readonly string[]): string[] => path.flatMap((part) => part.split("/"));

function selected(run: AddressRun, id: string) {
  const skill = run.skills.find((candidate) => candidate.id === id);
  if (skill === undefined) throw new AddressError(`@skills/${id}: not selected for this run`);
  return skill;
}

export function skillsKind(): AddressKindSpec {
  return {
    kind: "skills",
    summary: META_KINDS.skills,
    backing: "file",
    selector: "lines",
    available: (run) => run.skills.length > 0,
    async list(run) {
      return run.skills.flatMap((skill) => [
        { path: skill.id, detail: "selected for this run" },
        ...(run.skillFiles?.list(skill.id) ?? []).map((file) => ({
          path: `${skill.id}/${file}`,
          detail: "file of the skill",
        })),
      ]);
    },
    async read(run, address) {
      const [id, ...rest] = parts(address.path);
      if (id === undefined) return listing("skills", await this.list(run));
      const skill = selected(run, id);
      if (rest.length === 0) return clipText(lineRange(skill.text, address.range), MAX_TEXT_BYTES);
      const file = rest.join("/");
      const path = run.skillFiles?.locate(id, file);
      if (path === undefined)
        throw new AddressError(`@skills/${id}/${file}: no such file in the skill`);
      let text: string;
      try {
        if (lstatSync(path).size > MAX_FILE_BYTES) throw new AddressError("the file is too large");
        text = readFileSync(path, "utf8");
      } catch (error) {
        throw error instanceof AddressError
          ? error
          : new AddressError(`@skills/${id}/${file}: the file cannot be read`);
      }
      if (text.includes("\0")) throw new AddressError(`@skills/${id}/${file}: not a text file`);
      return clipText(lineRange(text, address.range), MAX_TEXT_BYTES);
    },
    locate(run, address) {
      const [id, ...rest] = parts(address.path);
      return id === undefined || rest.length === 0 || !run.skills.some((skill) => skill.id === id)
        ? undefined
        : run.skillFiles?.locate(id, rest.join("/"));
    },
  };
}
