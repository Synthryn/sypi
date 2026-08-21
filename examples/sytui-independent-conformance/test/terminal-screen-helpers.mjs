import { EventEmitter } from "node:events";

export class FakeInput extends EventEmitter {
  isRaw = false;
  rawModeCalls = [];

  pause() {
    return this;
  }

  resume() {
    return this;
  }

  setRawMode(enabled) {
    this.isRaw = enabled;
    this.rawModeCalls.push(enabled);
    return this;
  }
}

export class FakeOutput extends EventEmitter {
  isTTY = true;
  columns = 80;
  rows = 24;
  writes = [];

  write(bytes) {
    this.writes.push(...bytes);
    return true;
  }
}

export function waitFor(predicate) {
  return new Promise((resolve, reject) => {
    const deadline = setTimeout(
      () => reject(new Error("timed out waiting for terminal app")),
      2_000,
    );
    const check = () => {
      if (predicate()) {
        clearTimeout(deadline);
        resolve();
        return;
      }
      setImmediate(check);
    };
    check();
  });
}

export function findHitRegion(rendered, targetId) {
  const nodes = new Map(rendered.scene.nodes.map((node) => [node.id.toString(), node]));
  const pending = [targetId.toString()];
  const visited = new Set();
  while (pending.length > 0) {
    const nodeId = pending.shift();
    if (nodeId === undefined || visited.has(nodeId)) continue;
    visited.add(nodeId);
    const region = rendered.hitRegions.find(
      (candidate) =>
        candidate.targetId === BigInt(nodeId) &&
        candidate.rect.width > 0 &&
        candidate.rect.height > 0,
    );
    if (region !== undefined) return region;
    const node = nodes.get(nodeId);
    if (node !== undefined) pending.push(...node.children.map((childId) => childId.toString()));
  }
  return undefined;
}

export function mouseReport(region, release = false) {
  const suffix = release ? "m" : "M";
  return `\u001b[<0;${region.rect.column + 1};${region.rect.row + 1}${suffix}`;
}

export function countOccurrences(value, needle) {
  let count = 0;
  let offset = 0;
  while (true) {
    const found = value.indexOf(needle, offset);
    if (found < 0) return count;
    count += 1;
    offset = found + needle.length;
  }
}

export function createVirtualScreen(columns, rows) {
  if (!Number.isSafeInteger(columns) || columns <= 0) {
    throw new RangeError("columns must be positive");
  }
  if (!Number.isSafeInteger(rows) || rows <= 0) {
    throw new RangeError("rows must be positive");
  }

  const cells = Array.from({ length: rows }, () => Array.from({ length: columns }, () => " "));
  const decoder = new TextDecoder();
  let cursorColumn = 0;
  let cursorRow = 0;
  let cursorVisible = true;

  const apply = (bytes) => {
    const text = decoder.decode(bytes);
    let index = 0;
    while (index < text.length) {
      const character = text[index];
      if (character === "\u001b") {
        index = applyEscape(text, index + 1);
        continue;
      }
      if (character === "\n") {
        cursorColumn = 0;
        cursorRow = Math.min(rows - 1, cursorRow + 1);
        index += 1;
        continue;
      }
      if (character === "\r") {
        cursorColumn = 0;
        index += 1;
        continue;
      }
      if (character >= " " && character !== "\u007f") {
        if (cursorColumn < columns) cells[cursorRow][cursorColumn] = character;
        cursorColumn = Math.min(columns, cursorColumn + 1);
      }
      index += 1;
    }
  };

  const applyEscape = (text, start) => {
    const kind = text[start];
    if (kind === "[") return applyCsi(text, start + 1);
    if (kind === "]") return skipOsc(text, start + 1);
    return Math.min(text.length, start + 1);
  };

  const applyCsi = (text, start) => {
    let end = start;
    while (end < text.length) {
      const code = text.charCodeAt(end);
      if (code >= 0x40 && code <= 0x7e) break;
      end += 1;
    }
    if (end >= text.length) return end;
    const final = text[end];
    const payload = text.slice(start, end);
    const privateMode = payload.startsWith("?");
    const parameters = parseParameters(privateMode ? payload.slice(1) : payload);
    if (final === "J" && parameters[0] === 2) {
      for (const row of cells) row.fill(" ");
    } else if (final === "K") {
      const mode = parameters[0] ?? 0;
      if (mode === 0) cells[cursorRow].fill(" ", cursorColumn);
      else if (mode === 1) cells[cursorRow].fill(" ", 0, cursorColumn + 1);
      else if (mode === 2) cells[cursorRow].fill(" ");
    } else if (final === "H" || final === "f") {
      cursorRow = clamp((parameters[0] ?? 1) - 1, 0, rows - 1);
      cursorColumn = clamp((parameters[1] ?? 1) - 1, 0, columns - 1);
    } else if (privateMode && final === "h" && parameters[0] === 25) {
      cursorVisible = true;
    } else if (privateMode && final === "l" && parameters[0] === 25) {
      cursorVisible = false;
    }
    return end + 1;
  };

  return Object.freeze({
    apply,
    snapshot() {
      return Object.freeze({
        rows: Object.freeze(cells.map((row) => row.join(""))),
        cursor: Object.freeze({
          column: cursorColumn,
          row: cursorRow,
          visible: cursorVisible,
        }),
      });
    },
  });
}

function skipOsc(text, start) {
  let index = start;
  while (index < text.length) {
    if (text[index] === "\u0007") return index + 1;
    if (text[index] === "\u001b" && text[index + 1] === "\\") return index + 2;
    index += 1;
  }
  return index;
}

function parseParameters(value) {
  if (value.length === 0) return [];
  return value.split(";").map((part) => {
    const parsed = Number.parseInt(part, 10);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
  });
}

function clamp(value, minimum, maximum) {
  return Math.max(minimum, Math.min(maximum, value));
}
