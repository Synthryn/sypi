import type { Commit } from "./log.ts";

/** A line in one lane, with the colour index of the branch it belongs to. */
export interface Segment {
  readonly lane: number;
  readonly color: number;
}

/** One commit's row of the graph: where its node sits and which lines cross the row. */
export interface Row {
  readonly commit: Commit;
  readonly lane: number;
  readonly color: number;
  /** A line comes into the node from above. */
  readonly above: boolean;
  /** The node's own lane goes on below it (the first parent follows in the same lane). */
  readonly below: boolean;
  /** Lines that run straight past the node. */
  readonly through: readonly Segment[];
  /** Lines from the node down to its other parents, or to a lane its first parent already has. */
  readonly forks: readonly Segment[];
}

interface Open {
  readonly hash: string;
  readonly color: number;
}

/**
 * Assigns lanes to commits listed children-first (`--topo-order`). A lane waits for one commit; the
 * first parent keeps the node's lane; the other parents start lanes of their own, and a parent a lane
 * already waits for is joined by a fork.
 */
export function layoutLanes(commits: readonly Commit[]): Row[] {
  const lanes: (Open | null)[] = [];
  let nextColor = 0;
  const rows: Row[] = [];
  const free = () => {
    const at = lanes.indexOf(null);
    return at === -1 ? lanes.length : at;
  };
  for (const commit of commits) {
    // A hash waits in at most one lane: a second child of it joins that lane (see the forks).
    const first = lanes.findIndex((open) => open?.hash === commit.hash);
    const above = first !== -1;
    const lane = above ? first : free();
    const color = above ? (lanes[first]?.color ?? 0) : nextColor++;
    const through: Segment[] = [];
    lanes.forEach((open, at) => {
      if (open && at !== first) through.push({ lane: at, color: open.color });
    });
    // The node holds its lane while its parents pick theirs.
    lanes[lane] = { hash: "", color };
    const forks: Segment[] = [];
    let below = false;
    commit.parents.forEach((parent, index) => {
      const known = lanes.findIndex((open) => open?.hash === parent);
      if (known !== -1) {
        forks.push({ lane: known, color: lanes[known]?.color ?? 0 });
      } else if (index === 0) {
        lanes[lane] = { hash: parent, color };
        below = true;
      } else {
        const at = free();
        const colorOfFork = nextColor++;
        lanes[at] = { hash: parent, color: colorOfFork };
        forks.push({ lane: at, color: colorOfFork });
      }
    });
    if (!below) lanes[lane] = null;
    rows.push({ commit, lane, color, above, below, through, forks });
  }
  return rows;
}

/** Lanes in use: one more than the farthest lane any row touches. */
export function laneCount(rows: readonly Row[]): number {
  let widest = 0;
  for (const row of rows) {
    widest = Math.max(widest, row.lane + 1);
    for (const segment of [...row.through, ...row.forks])
      widest = Math.max(widest, segment.lane + 1);
  }
  return widest;
}
