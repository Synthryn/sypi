import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import type * as NodeFs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { create } from "tar";
import { afterAll, expect, it, vi } from "vitest";
import { readMember } from "../src/archive.ts";
import { eventually } from "../../../tests/helpers/eventually.ts";
import { makeZip } from "./fixtures.ts";

// Every descriptor and stream the plugin opens, watched at `node:fs`: Windows has no list of a
// process's open files.
const opened = vi.hoisted(() => ({
  descriptors: new Map<number, unknown>(),
  streams: [] as { path: unknown; stream: { closed: boolean } }[],
}));
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof NodeFs>();
  return {
    ...fs,
    openSync: (...args: Parameters<typeof fs.openSync>) => {
      const fd = fs.openSync(...args);
      opened.descriptors.set(fd, args[0]);
      return fd;
    },
    closeSync: (fd: number) => {
      fs.closeSync(fd);
      opened.descriptors.delete(fd);
    },
    createReadStream: (...args: Parameters<typeof fs.createReadStream>) => {
      const stream = fs.createReadStream(...args);
      opened.streams.push({ path: args[0], stream });
      return stream;
    },
  };
});

const workspace = mkdtempSync(join(tmpdir(), "sypi-reader-close-"));
afterAll(() => rmSync(workspace, { recursive: true, force: true }));

it("releases the file for a deflated zip entry and a tar.gz entry when a read stops early", async () => {
  const noise = Buffer.alloc(1_000_000);
  for (let i = 0; i < noise.length; i++) noise[i] = (i * 2654435761) >>> 24;
  const zip = join(workspace, "noise.zip");
  writeFileSync(
    zip,
    makeZip([{ name: "n.txt", data: Buffer.from(noise.toString("base64")), deflate: true }]),
  );
  writeFileSync(join(workspace, "noise.txt"), noise.toString("base64"));
  const tar = join(workspace, "noise.tar");
  await create({ cwd: workspace, file: tar, portable: true }, ["noise.txt"]);
  const tgz = join(workspace, "noise.tgz");
  writeFileSync(tgz, gzipSync(readFileSync(tar)));
  for (const [path, entry] of [
    [zip, "n.txt"],
    [tgz, "noise.txt"],
  ] as const)
    for (let i = 0; i < 5; i++) {
      const member = await readMember(path, statSync(path).size, entry, 10);
      expect(member.more).toBe(true);
    }
  const archives = new Set<unknown>([zip, tgz]);
  const read = opened.streams.filter(({ path }) => archives.has(path));
  expect(read.length).toBeGreaterThanOrEqual(10);
  await eventually(() => expect(read.filter(({ stream }) => !stream.closed)).toHaveLength(0));
  expect([...opened.descriptors.values()].filter((path) => archives.has(path))).toEqual([]);
});
