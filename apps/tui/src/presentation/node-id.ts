let nextNodeId = 1n;

/** Allocate scene-wide explicit identities without reusing a disposed view's nodes. */
export function allocateNodeId(): string {
  if (nextNodeId > 18_446_744_073_709_551_615n) {
    throw new Error("UI node identifiers exhausted.");
  }
  return (nextNodeId++).toString(10);
}
