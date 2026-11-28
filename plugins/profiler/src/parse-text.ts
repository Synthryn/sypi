import { finish, frame, ProfileError, Tree, type Frame, type Profile } from "./model.ts";

/** `name (file:line)` as a name and a place; a bare name has no place. */
function split(text: string): { name: string; where: string } {
  const open = /^(.*?)\s+\(([^()]*)\)$/u.exec(text);
  return open ? { name: open[1] || text, where: open[2] ?? "" } : { name: text, where: "" };
}

/**
 * Collapsed stacks, one `root;caller;callee count` per line (py-spy `--format raw`, folded perf
 * output). `sampleUs` is how long one sample stood for, when the profiler's rate is known.
 */
export function collapsed(text: string, sampleUs?: number): Profile {
  const tree = new Tree();
  for (const line of text.split("\n")) {
    const match = /^(.+?)\s+(\d+)\s*$/u.exec(line);
    if (!match) continue;
    const count = Number(match[2]);
    tree.add(
      (match[1] ?? "").split(";").map(split),
      sampleUs === undefined ? count : count * sampleUs,
    );
  }
  if (tree.root.children.length === 0) throw new ProfileError("No collapsed stacks found.");
  return tree.finish(sampleUs === undefined ? "samples" : "us");
}

/** Text of `perf script`: blocks of a header line and one indented `address symbol (library)` per frame. */
export const isPerfScript = (text: string): boolean =>
  /^\s+[0-9a-f]+ \S.* \(.*\)$/mu.test(text) && !/^Call graph:/mu.test(text);

export function perfScript(text: string, sampleUs?: number): Profile {
  const tree = new Tree();
  for (const block of text.split(/\n\s*\n/u)) {
    const stack = block
      .split("\n")
      .map((line) => /^\s+[0-9a-f]+ (.+?) \((.*)\)$/u.exec(line))
      .filter((match) => match !== null)
      .map((match) => ({
        // The symbol's offset (`+0x1f`) is not part of its name.
        name: (match[1] ?? "").replace(/\+0x[0-9a-f]+$/u, "") || "[unknown]",
        where: match[2] ?? "",
      }))
      .toReversed();
    tree.add(stack, sampleUs ?? 1);
  }
  if (tree.root.children.length === 0) throw new ProfileError("No perf call stacks found.");
  return tree.finish(sampleUs === undefined ? "samples" : "us");
}

const WAITING =
  /^(__psynch_cvwait|__psynch_mutexwait|__semwait_signal|__ulock_wait2?|__workq_kernreturn|__select|__sigwait|kevent(64)?|mach_msg2?(_trap)?|poll|__wait4|__sleep)$/u;

/** The report gives totals only: what the children do not account for is the frame's own time. */
function ownTime(node: Frame, idle: boolean): void {
  let kids = 0;
  for (const child of node.children) {
    ownTime(child, idle);
    kids += child.total;
  }
  // A thread parked in a wait call is not using the CPU; its samples only crowd the table.
  node.self = !idle && WAITING.test(node.name) ? 0 : Math.max(0, node.total - kids);
}

/** Whether `text` is a macOS `sample` report. */
export const isSampleReport = (text: string): boolean => /^Call graph:/mu.test(text);

/**
 * The call graph of a macOS `sample` report: lines of `<branch marks><count> <symbol> (in <library>)
 * + <offset> [<address>]`, each level two columns deeper. Time per sample is the report's interval.
 */
export function sampleReport(text: string, idle: boolean): Profile {
  const interval = Number(
    /with (\d+) milliseconds of run time between samples/u.exec(text)?.[1] ?? 1,
  );
  const start = text.indexOf("Call graph:");
  const root = frame("(root)");
  const stack: { node: Frame; column: number }[] = [{ node: root, column: -1 }];
  for (const line of text.slice(start).split("\n").slice(1)) {
    if (line.startsWith("Total number in stack")) break;
    const match = /^([ +!:|]*?)(\d+) (.+)$/u.exec(line);
    if (!match) continue;
    const column = (match[1] ?? "").length;
    const detail = split(
      (match[3] ?? "").replace(/\s+\[0x[0-9a-f]+\]\s*$/u, "").replace(/\s+\+ \d+\s*$/u, ""),
    );
    const node = frame(detail.name, detail.where.replace(/^in /u, ""));
    node.total = Number(match[2]) * interval * 1000;
    while ((stack.at(-1)?.column ?? -1) >= column) stack.pop();
    stack.at(-1)?.node.children.push(node);
    stack.push({ node, column });
  }
  if (root.children.length === 0)
    throw new ProfileError("No call graph found in the sample report.");
  for (const child of root.children) ownTime(child, idle);
  return finish(root, "us");
}
