import type { EditFormat } from "./index.ts";

const COMMON =
  "Edit an authorized text file after user approval. Pass the file's `expectedRevision` from your last read and the change in `replacement`. ";

const BY_FORMAT: Readonly<Record<Exclude<EditFormat, "whole">, string>> = {
  patch:
    "`replacement` is a unified diff of hunks: each starts with `@@ -start,count +start,count @@`, then lines prefixed ' ' (context), '-' (remove) or '+' (add). Give 2-3 context lines so each hunk matches exactly one place; a hunk that does not match is refused. Example `replacement`:\n@@ -1,2 +1,2 @@\n function total() {\n-  return 1;\n+  return 2;",
  hashline:
    "A whole-file read shows each line as `NUMBER#HASH|text` (byte-range reads do not). `replacement` is a list of edits using those anchors, each a header line then `+text` lines: `replace 12#abc` or `replace 12#abc..15#def` (replaces the line or range with the + lines), `delete 12#abc[..15#def]`, `after 12#abc`, `before 12#abc`, `append`, `prepend`. Never include the `NUMBER#HASH|` prefix in + lines. An edit whose anchor no longer matches the file is refused; read again. Example `replacement` (anchor copied from your read):\nreplace 12#abc\n+  return 2;",
  patchset:
    "`replacement` is a patch set that changes several files in one call: `*** Begin Patch`, then for each file `*** Add File: path` followed by its lines each prefixed '+', or `*** Update File: path` followed by hunks, then `*** End Patch`. A hunk starts with a line `@@`, then lines prefixed ' ' (context), '-' (remove) or '+' (add); give 2-3 context lines so the hunk matches exactly one place in the file, and read the lines you change first. Deleting files is not supported here. Set `path` to the first file named in the patch and `expectedRevision` to `sha256:` followed by 64 zeros: the runtime ignores both and checks every file itself. Each file asks for its own approval; files are applied in order and a refusal stops the rest. Example `replacement`:\n*** Begin Patch\n*** Update File: src/a.js\n@@\n-  return 1;\n+  return 2;\n*** End Patch",
  replace:
    "`replacement` is one or more blocks `<<<<<<< SEARCH`, the exact existing text, `=======`, the new text, `>>>>>>> REPLACE`. Each search text must occur exactly once in the file; include enough surrounding lines to make it unique. The new lines alone are not enough. Example `replacement`:\n<<<<<<< SEARCH\n  return 1;\n=======\n  return 2;\n>>>>>>> REPLACE",
};

/** What the model is told the edit tool takes; the default description already covers a whole-file `replacement`. */
export const editToolDescription = (format: EditFormat): string | undefined =>
  format === "whole"
    ? undefined
    : (format === "patchset" ? "Edit authorized text files after user approval. " : COMMON) +
      BY_FORMAT[format];
