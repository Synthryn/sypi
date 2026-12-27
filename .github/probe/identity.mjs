import {
  constants,
  fstatSync,
  lstatSync,
  mkdtempSync,
  openSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { lstat, open, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
const print = (...parts) => process.stdout.write(`${parts.join(" ")}\n`);
print(
  process.version,
  process.versions.uv,
  "O_NOFOLLOW",
  constants.O_NOFOLLOW,
  "O_NONBLOCK",
  constants.O_NONBLOCK,
);
const show = (name, s) =>
  print(
    name.padEnd(16),
    "dev",
    String(s.dev),
    "ino",
    String(s.ino),
    "ctime",
    String(s.ctimeNs),
    "mode",
    s.mode.toString(8),
  );
const big = { bigint: true };
for (const base of [tmpdir(), process.cwd()]) {
  const dir = mkdtempSync(join(base, "probe-"));
  const file = join(dir, "a.txt");
  writeFileSync(file, "hello");
  print("==", dir, "| js realpath", realpathSync(dir), "| native", realpathSync.native(dir));
  show("lstatSync", lstatSync(file, big));
  show("statSync", statSync(file, big));
  show("lstat", await lstat(file, big));
  show("stat", await stat(file, big));
  const fd = openSync(file, "r");
  show("fstatSync", fstatSync(fd, big));
  const handle = await open(file, constants.O_RDONLY);
  show("handle.stat", await handle.stat(big));
  await handle.close();
  show("dir lstat", await lstat(dir, big));
}
