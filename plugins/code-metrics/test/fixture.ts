import { commit, workspace } from "./helpers.ts";

/** A function with nine paths: a hotspot when it changes often. */
export const TANGLE = (tag: string) => `export function tangle${tag}(a: number, b: string): number {
  if (a > 0 && b) {
    for (const x of [1]) {
      console.log(x ? 1 : 2);
    }
  }
  switch (a) { case 1: break; case 2: break; default: break; }
  try { run(); } catch (e) { fail(e); }
  return a || 0;
}
export function plain(): number {
  return 1;
}
`;

const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
const busy = (at: number) => `export function busy() {\n  return ${at};\n}\n`;

/**
 * A repository: `hot.ts` and `calm.ts` are equally tangled; `hot.ts` changed in three commits in the
 * last ten days and `calm.ts` in one, 20 days ago; `busy.ts` changed as often as `hot.ts` but is
 * trivial; `old.py` and the first commit of everything are 200 days old.
 */
export function repo() {
  const box = workspace({
    "src/hot.ts": TANGLE("Hot"),
    "src/calm.ts": TANGLE("Calm"),
    "src/busy.ts": busy(0),
    "lib/old.py": "def old(a):\n    if a:\n        return 1\n    return 0\n",
    "README.md": "# not code\n",
  });
  commit(box.dir, "start", ago(200));
  box.put({ "src/calm.ts": `${TANGLE("Calm")}// touched\n` });
  commit(box.dir, "calm", ago(20));
  for (let at = 1; at <= 3; at += 1) {
    box.put({ "src/hot.ts": `${TANGLE("Hot")}// change ${at}\n`, "src/busy.ts": busy(at) });
    commit(box.dir, `change ${at}`, ago(10 - at));
  }
  return box;
}
