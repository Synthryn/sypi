import { readFileSync, statSync } from "node:fs";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";

export interface Compressed {
  readonly gzip: number;
  readonly brotli: number;
}

/** Real gzip and brotli sizes of files; a file is compressed again only when its size or time changed. */
export class Sizes {
  private readonly cache = new Map<string, { stamp: string; sizes: Compressed }>();

  measure(path: string, quality: number, maxBytes: number): Compressed | undefined {
    try {
      const info = statSync(path);
      if (!info.isFile() || info.size > maxBytes) return undefined;
      const stamp = `${info.mtimeMs}:${info.size}:${quality}`;
      const known = this.cache.get(path);
      if (known?.stamp === stamp) return known.sizes;
      const bytes = readFileSync(path);
      const sizes = {
        gzip: gzipSync(bytes, { level: 9 }).length,
        brotli: brotliCompressSync(bytes, {
          params: {
            [constants.BROTLI_PARAM_QUALITY]: quality,
            [constants.BROTLI_PARAM_SIZE_HINT]: bytes.length,
          },
        }).length,
      };
      if (this.cache.size > 4000) this.cache.clear();
      this.cache.set(path, { stamp, sizes });
      return sizes;
    } catch {
      return undefined;
    }
  }
}
