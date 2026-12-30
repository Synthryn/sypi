const LOAD = 0x20;
const IF_EQUAL = 0x15;
const IF_AT_LEAST = 0x35;
const IF_ANY_BIT = 0x45;
const RETURN = 0x06;

const ALLOW = 0x7fff0000;
const EPERM = 0x00050001;
/** libc then makes its threads with `clone`, whose flags can be read here. */
const ENOSYS = 0x00050026;

/** Where the kernel puts the call's number, the architecture and the low half of the first argument. */
const NUMBER = 0;
const ARCHITECTURE = 4;
const FLAGS = 16;

const CLONE3 = 435;
const CLONE_THREAD = 0x10000;
/** The second set of x64 call numbers (x32). */
const X32 = 0x40000000;

const MACHINES: Partial<
  Record<NodeJS.Architecture, { audit: number; clone: number; forks: readonly number[] }>
> = {
  x64: { audit: 0xc000003e, clone: 56, forks: [57, 58] },
  arm64: { audit: 0xc00000b7, clone: 220, forks: [] },
};

/**
 * A seccomp filter, as bubblewrap's `--seccomp` reads it, under which a process can start threads
 * but no other process, as `(deny process-fork)` does on macOS. Throws where it is not known how.
 */
export function noForkFilter(architecture: NodeJS.Architecture = process.arch): Buffer {
  const machine = MACHINES[architecture];
  if (machine === undefined)
    throw new Error(`The sandbox cannot keep a plugin from starting programs on ${architecture}.`);
  const refuse = (number: number) => [
    [IF_EQUAL, 0, 1, number],
    [RETURN, 0, 0, EPERM],
  ];
  const steps = [
    [LOAD, 0, 0, ARCHITECTURE],
    [IF_EQUAL, 1, 0, machine.audit],
    [RETURN, 0, 0, EPERM],
    [LOAD, 0, 0, NUMBER],
    [IF_AT_LEAST, 0, 1, X32],
    [RETURN, 0, 0, EPERM],
    [IF_EQUAL, 0, 1, CLONE3],
    [RETURN, 0, 0, ENOSYS],
    ...machine.forks.flatMap(refuse),
    [IF_EQUAL, 1, 0, machine.clone],
    [RETURN, 0, 0, ALLOW],
    [LOAD, 0, 0, FLAGS],
    [IF_ANY_BIT, 0, 1, CLONE_THREAD],
    [RETURN, 0, 0, ALLOW],
    [RETURN, 0, 0, EPERM],
  ] as const;
  const program = Buffer.alloc(steps.length * 8);
  for (const [index, [code = 0, met = 0, unmet = 0, value = 0]] of steps.entries()) {
    program.writeUInt16LE(code, index * 8);
    program.writeUInt8(met, index * 8 + 2);
    program.writeUInt8(unmet, index * 8 + 3);
    program.writeUInt32LE(value, index * 8 + 4);
  }
  return program;
}
