export function createSerializedQueueFlusher(options) {
  if (typeof options?.list !== "function") throw new Error("offline queue: list is required");
  if (typeof options?.send !== "function") throw new Error("offline queue: send is required");
  if (typeof options?.remove !== "function") throw new Error("offline queue: remove is required");
  let active;

  async function flush() {
    if (active) return active;
    active = (async () => {
      const queued = await options.list();
      for (const item of queued) {
        try {
          await options.send(item);
          await options.remove(item.id);
        } catch {
          return;
        }
      }
    })();
    try {
      await active;
    } finally {
      active = undefined;
    }
  }

  return { flush };
}
