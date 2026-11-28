import { gzipSync } from "node:zlib";

const call = (functionName: string, line = 0) => ({
  functionName,
  url: functionName === "" || functionName.startsWith("(") ? "" : "file:///app/main.js",
  lineNumber: line,
});

/** A V8 CPU profile: main calls hot (4 ms of its own) and cold (1 ms); 2 ms are idle. */
export const CPU_PROFILE = {
  nodes: [
    { id: 1, callFrame: call("(root)"), children: [2, 5] },
    { id: 2, callFrame: call("main", 9), children: [3, 4] },
    { id: 3, callFrame: call("hot", 19), children: [] },
    { id: 4, callFrame: call("cold", 29), children: [] },
    { id: 5, callFrame: call("(idle)"), children: [] },
  ],
  samples: [3, 3, 3, 3, 4, 5, 5, 2],
  timeDeltas: [0, 1000, 1000, 1000, 1000, 1000, 1000, 1000],
};

/** A sampling heap profile: parse holds 3000 bytes, build 500. */
export const HEAP_PROFILE = {
  head: {
    callFrame: call("(root)"),
    selfSize: 0,
    children: [
      {
        callFrame: call("main", 1),
        selfSize: 0,
        children: [
          { callFrame: call("parse", 4), selfSize: 3000, children: [] },
          { callFrame: call("build", 8), selfSize: 500, children: [] },
        ],
      },
    ],
  },
};

/** py-spy `--format raw`: three stacks with counts. */
export const COLLAPSED = [
  "<module> (app.py:1);run (app.py:5);work (app.py:9) 30",
  "<module> (app.py:1);run (app.py:5);wait (app.py:14) 10",
  "<module> (app.py:1);setup (app.py:3) 10",
  "",
].join("\n");

/** `perf script` output: two samples in work, one in setup. */
export const PERF_SCRIPT = [
  "app 100 1.0: 1000 cycles:",
  "\t    55aa work+0x10 (/usr/bin/app)",
  "\t    55bb run+0x4 (/usr/bin/app)",
  "\t    55cc main+0x2 (/usr/bin/app)",
  "",
  "app 100 1.1: 1000 cycles:",
  "\t    55aa work+0x20 (/usr/bin/app)",
  "\t    55bb run+0x4 (/usr/bin/app)",
  "\t    55cc main+0x2 (/usr/bin/app)",
  "",
  "app 100 1.2: 1000 cycles:",
  "\t    55dd setup+0x8 (/usr/bin/app)",
  "\t    55cc main+0x2 (/usr/bin/app)",
  "",
].join("\n");

/** A macOS `sample` report at 1 ms: 100 samples in main, 70 of them in compute. */
export const SAMPLE_REPORT = [
  "Analysis of sampling app (pid 123) every 1 millisecond",
  "Sampling process 123 for 1 seconds with 1 milliseconds of run time between samples",
  "",
  "Call graph:",
  "    100 Thread_1   DispatchQueue_1: com.apple.main-thread  (serial)",
  "      100 start  (in dyld) + 1  [0x1801]",
  "        100 main  (in app) + 40  [0x1002]",
  "          70 compute  (in app) + 12  [0x1003]",
  "          + 70 inner(int)  (in app) + 4  [0x1004]",
  "          20 io  (in libsystem_kernel.dylib) + 8  [0x1005]",
  "    50 Thread_2   DispatchQueue_2: worker  (serial)",
  "      50 _pthread_start  (in libsystem_pthread.dylib) + 1  [0x1006]",
  "        50 __psynch_cvwait  (in libsystem_kernel.dylib) + 8  [0x1007]",
  "",
  "Total number in stack (recursive counted multiple, when >=5):",
].join("\n");

const varint = (value: number): number[] => {
  const out: number[] = [];
  let rest = value;
  while (rest >= 0x80) {
    out.push((rest % 0x80) | 0x80);
    rest = Math.floor(rest / 0x80);
  }
  out.push(rest);
  return out;
};
const key = (field: number, wire: number) => varint(field * 8 + wire);
const num = (field: number, value: number) => [...key(field, 0), ...varint(value)];
const bytes = (field: number, body: readonly number[]) => [
  ...key(field, 2),
  ...varint(body.length),
  ...body,
];
const packed = (field: number, values: readonly number[]) =>
  bytes(
    field,
    values.flatMap((value) => varint(value)),
  );
const string = (field: number, value: string) => bytes(field, [...Buffer.from(value)]);

/** A gzipped Go CPU profile: helper has 6 ms of its own, 5 ms called by run and 1 ms inlined into it. */
export function pprofFile(): Buffer {
  const names = [
    "",
    "samples",
    "count",
    "cpu",
    "nanoseconds",
    "main.run",
    "main.helper",
    "main.go",
  ];
  const fn = (id: number, name: number, line: number) =>
    bytes(5, [...num(1, id), ...num(2, name), ...num(4, 7), ...num(5, line)]);
  const loc = (id: number, lines: readonly [number, number][]) =>
    bytes(4, [
      ...num(1, id),
      ...lines.flatMap(([fid, line]) => bytes(4, [...num(1, fid), ...num(2, line)])),
    ]);
  const profile = [
    ...bytes(1, [...num(1, 1), ...num(2, 2)]),
    ...bytes(1, [...num(1, 3), ...num(2, 4)]),
    ...bytes(2, [...packed(1, [1, 2]), ...packed(2, [5, 5_000_000])]),
    ...bytes(2, [...packed(1, [3]), ...packed(2, [1, 1_000_000])]),
    ...loc(1, [[2, 20]]),
    ...loc(2, [[1, 10]]),
    ...loc(3, [
      [2, 21],
      [1, 11],
    ]),
    ...fn(1, 5, 9),
    ...fn(2, 6, 19),
    ...names.flatMap((name) => string(6, name)),
  ];
  return gzipSync(Buffer.from(profile));
}
