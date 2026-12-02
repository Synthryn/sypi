// The inspect channel (contract: SYPI_E2E_INSPECT=<file>): after each committed frame SyPi appends one JSON line
// `{"seq","cols","rows","focused":<testId|null>,"nodes":[{"testId","role","name","bounds":{col,row,width,height},"state"}]}`.
// Only the latest frame matters to a test, so the tail parses just the newest complete line it has read.
import { closeSync, openSync, readSync, statSync } from "node:fs";

/** Parses one line of the channel; throws on anything that is not a frame. */
export function parseFrame(line) {
  const frame = JSON.parse(line);
  if (!Array.isArray(frame.nodes) || typeof frame.seq !== "number")
    throw new Error(`not an inspect frame: ${line.slice(0, 120)}`);
  return frame;
}

/** `{frame, rest}`: the newest complete frame in `text` (undefined if none) and the unfinished tail. */
export function newestFrame(text) {
  const end = text.lastIndexOf("\n");
  if (end < 0) return { frame: undefined, rest: text };
  const lines = text.slice(0, end).split("\n").filter(Boolean);
  const last = lines.at(-1);
  return { frame: last === undefined ? undefined : parseFrame(last), rest: text.slice(end + 1) };
}

/** A tail over the channel file: `latest()` reads what was appended since and returns the newest frame. */
export function tailInspect(file) {
  let offset = 0;
  let rest = "";
  let frame;
  return {
    file,
    latest() {
      let size;
      try {
        size = statSync(file).size;
      } catch {
        return frame; // not created yet: the product writes nothing without the env var or before its first frame
      }
      if (size > offset) {
        const fd = openSync(file, "r");
        try {
          const chunk = Buffer.alloc(size - offset);
          readSync(fd, chunk, 0, chunk.length, offset);
          offset = size;
          const read = newestFrame(rest + chunk.toString("utf8"));
          rest = read.rest;
          frame = read.frame ?? frame;
        } finally {
          closeSync(fd);
        }
      }
      return frame;
    },
  };
}

/** The node with this test id in `frame`; undefined when absent, throws when the id is not unique (a contract breach). */
export function nodeOf(frame, id) {
  const found = frame?.nodes.filter((node) => node.testId === id) ?? [];
  if (found.length > 1)
    throw new Error(
      `test id "${id}" appears ${found.length} times in one frame (ids must be unique)`,
    );
  return found[0];
}

export const idsOf = (frame) => (frame?.nodes ?? []).map((node) => node.testId);

/** A hit `{col,row,width}` (0-based cells, the centre row) the pointer helpers click on. */
export const hitOf = ({ bounds: { col, row, width, height = 1 } }) => ({
  col,
  row: row + Math.floor((Math.max(height, 1) - 1) / 2),
  width,
});
