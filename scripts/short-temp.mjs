import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A runtime's socket lives in its state directory and Darwin caps socket paths at 104 bytes, so a
// test's temporary directory must leave room for fixture subdirectories. The default macOS TMPDIR
// (/private/var/folders/…/T) does not.
const SHORT_TEMP_BYTES = 40;

function fits(path) {
  return Buffer.byteLength(path, "utf8") <= SHORT_TEMP_BYTES;
}

/**
 * Creates a private (0700) directory whose `tmp` child fits the socket budget, under the system
 * temporary directory when it is short enough and under /tmp otherwise.
 */
export function createShortTempRoot() {
  const systemTemp = realpathSync(tmpdir());
  let base = systemTemp;
  try {
    if (!fits(join(systemTemp, "sypi-t-XXXXXX", "tmp"))) base = realpathSync("/tmp");
    return mkdtempSync(join(base, "sypi-t-"));
  } catch (error) {
    throw new Error(
      `cannot create private temporary storage at ${base}; child temp paths must fit the ${SHORT_TEMP_BYTES}-byte socket constraint; provide a writable canonical short TMPDIR or writable /tmp: ${error.message}`,
      { cause: error },
    );
  }
}

/**
 * Vitest global setup: gives the test workers a short private TMPDIR when the inherited one is too
 * long, and removes it afterwards. A short TMPDIR the caller set (scripts/test.mjs, CI) is kept.
 */
export default function setup() {
  // Windows has no /tmp, and its pipe names do not depend on where the folder is.
  if (process.platform === "win32" || fits(realpathSync(tmpdir()))) return undefined;
  const root = createShortTempRoot();
  const temp = join(root, "tmp");
  mkdirSync(temp, { mode: 0o700 });
  process.env["TMPDIR"] = temp;
  process.env["TMP"] = temp;
  process.env["TEMP"] = temp;
  return () => rmSync(root, { recursive: true, force: true });
}
