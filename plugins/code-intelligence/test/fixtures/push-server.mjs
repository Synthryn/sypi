import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// A real stdio LSP peer that, like many servers, only PUSHES diagnostics (it has no
// diagnosticProvider). It publishes a diagnostic for each "BAD" after didOpen and didSave (unless
// the control directory holds `silent`), and answers hover, rename, code action and
// willRenameFiles from the file text. Each launch and the last positions it was asked about are
// recorded in the control directory so a test can see exactly what reached it.
const control = process.argv[2];
appendFileSync(join(control, "launches.log"), `${process.pid}\n`);
const documents = new Map();
let buffer = Buffer.alloc(0);
const send = (message) => {
  const body = JSON.stringify({ jsonrpc: "2.0", ...message });
  process.stdout.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
};
const record = (name, value) => writeFileSync(join(control, name), JSON.stringify(value));
const lineOf = (text, line) => text.split("\n")[line] ?? "";
const wordAt = (text, { line, character }) => {
  const row = lineOf(text, line);
  let start = character;
  let end = character;
  while (start > 0 && /\w/u.test(row[start - 1] ?? "")) start--;
  while (end < row.length && /\w/u.test(row[end] ?? "")) end++;
  return row.slice(start, end);
};
const occurrences = (text, word) => {
  const edits = [];
  text.split("\n").forEach((row, line) => {
    for (const match of row.matchAll(new RegExp(`\\b${word}\\b`, "gu")))
      edits.push({
        range: {
          start: { line, character: match.index },
          end: { line, character: match.index + word.length },
        },
        newText: "",
      });
  });
  return edits;
};
const base = (uri) =>
  uri
    .split("/")
    .pop()
    .replace(/\.[^.]+$/u, "");
const publish = (uri) => {
  if (existsSync(join(control, "silent"))) return;
  const diagnostics = [];
  (documents.get(uri) ?? "").split("\n").forEach((row, line) => {
    const at = row.indexOf("BAD");
    if (at >= 0)
      diagnostics.push({
        severity: 1,
        message: "bad word",
        range: { start: { line, character: at }, end: { line, character: at + 3 } },
      });
  });
  send({ method: "textDocument/publishDiagnostics", params: { uri, diagnostics } });
};
const handle = (request) => {
  const { method, params, id } = request;
  if (method === "initialize")
    send({
      id,
      result: {
        capabilities: {
          hoverProvider: true,
          renameProvider: true,
          codeActionProvider: { resolveProvider: true },
          workspace: { fileOperations: { willRename: { filters: [{ pattern: { glob: "**" } }] } } },
        },
      },
    });
  else if (method === "textDocument/didOpen") {
    documents.set(params.textDocument.uri, params.textDocument.text);
    record("opened.json", { languageId: params.textDocument.languageId });
    publish(params.textDocument.uri);
  } else if (method === "textDocument/didSave") {
    if (typeof params.text === "string") documents.set(params.textDocument.uri, params.text);
    publish(params.textDocument.uri);
  } else if (method === "textDocument/hover") {
    record("position.json", params.position);
    send({
      id,
      result: {
        contents: {
          kind: "markdown",
          value: `word: ${wordAt(documents.get(params.textDocument.uri), params.position)}`,
        },
      },
    });
  } else if (method === "textDocument/rename") {
    const uri = params.textDocument.uri;
    record("position.json", params.position);
    const word = wordAt(documents.get(uri), params.position);
    send({
      id,
      result: {
        changes: {
          [uri]: occurrences(documents.get(uri), word).map((edit) => ({
            ...edit,
            newText: params.newName,
          })),
        },
      },
    });
  } else if (method === "textDocument/codeAction") {
    const uri = params.textDocument.uri;
    record("range.json", { range: params.range, diagnostics: params.context.diagnostics.length });
    const word = wordAt(documents.get(uri), params.range.start);
    const replace = (newText) => ({
      changes: {
        [uri]: [
          {
            range: {
              start: params.range.start,
              end: {
                line: params.range.start.line,
                character: params.range.start.character + word.length,
              },
            },
            newText,
          },
        ],
      },
    });
    send({
      id,
      result: [
        { title: "Make it fixed", kind: "quickfix", edit: replace("fixed") },
        { title: "Run the linter", kind: "source", command: { title: "lint", command: "lint" } },
        { title: "Make it lazy", kind: "refactor", data: { newText: "lazy" } },
      ],
    });
  } else if (method === "codeAction/resolve") {
    const uri = [...documents.keys()][0];
    const word = "x";
    send({
      id,
      result: {
        ...params,
        edit: {
          changes: {
            [uri]: [
              {
                range: {
                  start: { line: 0, character: 0 },
                  end: { line: 0, character: word.length },
                },
                newText: params.data.newText,
              },
            ],
          },
        },
      },
    });
  } else if (method === "workspace/willRenameFiles") {
    const { oldUri, newUri } = params.files[0];
    const changes = {};
    for (const name of readdirSync(process.cwd()).filter((entry) => entry.endsWith(".txt"))) {
      const path = join(process.cwd(), name);
      const edits = occurrences(readFileSync(path, "utf8"), base(oldUri)).map((edit) => ({
        ...edit,
        newText: base(newUri),
      }));
      if (edits.length > 0) changes[pathToFileURL(path).href] = edits;
    }
    send({ id, result: { changes } });
  } else if (id !== undefined) send({ id, result: null });
};
process.stdin.on("data", (bytes) => {
  buffer = Buffer.concat([buffer, bytes]);
  for (;;) {
    const boundary = buffer.indexOf("\r\n\r\n");
    if (boundary < 0) return;
    const length = Number(
      /Content-Length: (\d+)/u.exec(buffer.subarray(0, boundary).toString())?.[1],
    );
    if (buffer.length < boundary + 4 + length) return;
    const request = JSON.parse(buffer.subarray(boundary + 4, boundary + 4 + length).toString());
    buffer = buffer.subarray(boundary + 4 + length);
    handle(request);
  }
});
