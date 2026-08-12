import { visibleWidth } from "./utils.ts";

/** Random-access terminal lines for content that should not be materialized up front. */
export interface VirtualizedLines {
  readonly length: number;
  /** Maximum natural line width when known, before a surrounding frame adds chrome. */
  readonly naturalWidth?: number;
  lineAt(index: number): string | undefined;
}

export function virtualizedLinesFromArray(lines: readonly string[]): VirtualizedLines {
  let naturalWidth = 0;
  for (const line of lines) naturalWidth = Math.max(naturalWidth, visibleWidth(line.trimEnd()));
  return {
    length: lines.length,
    naturalWidth,
    lineAt: (index) => lines[index],
  };
}

export function concatVirtualizedLines(sources: readonly VirtualizedLines[]): VirtualizedLines {
  const offsets: number[] = [0];
  for (const source of sources) {
    offsets.push((offsets[offsets.length - 1] ?? 0) + Math.max(0, Math.floor(source.length)));
  }

  let naturalWidth: number | undefined;
  for (const source of sources) {
    if (source.naturalWidth === undefined) {
      naturalWidth = undefined;
      break;
    }
    naturalWidth = Math.max(naturalWidth ?? 0, source.naturalWidth);
  }

  return {
    length: offsets[offsets.length - 1] ?? 0,
    ...(naturalWidth === undefined ? {} : { naturalWidth }),
    lineAt: (index) => {
      if (index < 0 || index >= (offsets[offsets.length - 1] ?? 0)) return undefined;
      let low = 0;
      let high = sources.length - 1;
      while (low < high) {
        const middle = Math.floor((low + high) / 2);
        if ((offsets[middle + 1] ?? 0) <= index) low = middle + 1;
        else high = middle;
      }
      const sourceStart = offsets[low] ?? 0;
      return sources[low]?.lineAt(index - sourceStart);
    },
  };
}

export function mapVirtualizedLines(
  source: VirtualizedLines,
  map: (line: string, index: number, length: number) => string,
): VirtualizedLines {
  return {
    length: source.length,
    lineAt: (index) => {
      const line = source.lineAt(index);
      return line === undefined ? undefined : map(line, index, source.length);
    },
  };
}
