import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { LedgerStorage } from "./book.ts";

/** The ledger as one private file, replaced whole so a crash never leaves half of it. */
export function fileStorage(path: string): LedgerStorage {
  return {
    read() {
      try {
        return readFileSync(path, "utf8");
      } catch {
        return undefined;
      }
    },
    setAside() {
      renameSync(path, `${path}.bad`);
    },
    write(text) {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      const staged = `${path}.${process.pid}.tmp`;
      writeFileSync(staged, text, { mode: 0o600 });
      renameSync(staged, path);
    },
  };
}
