import { expect, it } from "vitest";
import { noForkFilter } from "../../../../packages/runtime/src/commands/no-fork-filter.ts";

const ALLOWED = 0x7fff0000;
const NOT_PERMITTED = 0x00050001;
const NO_SUCH_CALL = 0x00050026;

/** Runs the filter as the kernel does, over one system call. */
function verdict(program: Buffer, call: { audit: number; number: number; flags?: number }) {
  const data = Buffer.alloc(64);
  data.writeUInt32LE(call.number, 0);
  data.writeUInt32LE(call.audit, 4);
  data.writeUInt32LE(call.flags ?? 0, 16);
  let loaded = 0;
  for (let at = 0; at < program.length; at += 8) {
    const code = program.readUInt16LE(at);
    const [met, unmet] = [program.readUInt8(at + 2), program.readUInt8(at + 3)];
    const value = program.readUInt32LE(at + 4);
    const jump = (matches: boolean) => (at += 8 * (matches ? met : unmet));
    if (code === 0x06) return value;
    if (code === 0x20) loaded = data.readUInt32LE(value);
    else if (code === 0x15) jump(loaded === value);
    else if (code === 0x35) jump(loaded >= value);
    else if (code === 0x45) jump((loaded & value) !== 0);
    else throw new Error(`the kernel knows no instruction ${code} here`);
  }
  throw new Error("the filter ends without a verdict");
}

// What glibc passes for a new thread, for fork and for posix_spawn.
const THREAD = 0x003d0f00;
const FORK = 0x01200011;
const SPAWN = 0x4111;

it.each([
  { machine: "x64", audit: 0xc000003e, clone: 56, execve: 59, forks: [57, 58] },
  { machine: "arm64", audit: 0xc00000b7, clone: 220, execve: 221, forks: [] },
] as const)("on $machine a process starts threads and no process", (on) => {
  const program = noForkFilter(on.machine);
  const ask = (number: number, flags = 0) => verdict(program, { audit: on.audit, number, flags });
  expect(ask(on.clone, THREAD)).toBe(ALLOWED);
  expect(ask(on.clone, FORK)).toBe(NOT_PERMITTED);
  expect(ask(on.clone, SPAWN)).toBe(NOT_PERMITTED);
  expect(on.forks.map((fork) => ask(fork))).toEqual(on.forks.map(() => NOT_PERMITTED));
  // Its flags lie in memory a filter cannot read; libc falls back to clone.
  expect(ask(435)).toBe(NO_SUCH_CALL);
  // bubblewrap starts the plugin itself after the filter is on.
  expect(ask(on.execve)).toBe(ALLOWED);
  expect(ask(0)).toBe(ALLOWED);
  // The same calls by another architecture's numbers.
  expect(ask(0x40000000 + on.clone, THREAD)).toBe(NOT_PERMITTED);
  expect(verdict(program, { audit: 0x40000003, number: 2 })).toBe(NOT_PERMITTED);
});

it("refuses a machine whose calls it does not know", () => {
  expect(() => noForkFilter("riscv64")).toThrow("riscv64");
});
