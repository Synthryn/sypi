/**
 * Per-origin consent for attached tabs. A tab may be driven only while its current top-level origin
 * is one the person approved for this attach; any other origin (redirect, link, script, or a
 * navigation SyPi asks for) is asked about first, and a decline detaches the tab.
 * `ask(tabId, origin)` resolves true/false; `detach(tabId)` drops the debugger.
 */
export function createGuard({ originOf, ask, detach }) {
  const approved = new Map(); // tabId -> Set of origins the person allowed
  const current = new Map(); // tabId -> last URL seen
  const asking = new Map(); // tabId -> { origin, answer }

  const fine = (tabId, url) => {
    const origin = originOf(url);
    return origin ? approved.get(tabId)?.has(origin) === true : url === "" || url === "about:blank";
  };

  async function ensure(tabId, url) {
    if (!approved.has(tabId)) throw new Error("Tab is not attached");
    if (fine(tabId, url)) return;
    const origin = originOf(url);
    if (!origin) throw new Error("The tab is on a page that cannot be shared");
    let pending = asking.get(tabId);
    if (pending?.origin !== origin) {
      const entry = {
        origin,
        answer: ask(tabId, origin).then(async (allowed) => {
          if (asking.get(tabId) === entry) asking.delete(tabId);
          if (allowed) approved.get(tabId)?.add(origin);
          else {
            forget(tabId);
            await detach(tabId);
          }
          return allowed;
        }),
      };
      asking.set(tabId, entry);
      pending = entry;
    }
    if (!(await pending.answer)) throw new Error("You declined");
  }

  function forget(tabId) {
    approved.delete(tabId);
    current.delete(tabId);
    asking.delete(tabId);
  }

  return {
    /** Starts guarding `tabId`, which the person approved on `origin` (empty for a tab SyPi made). */
    track(tabId, origin, url) {
      approved.set(tabId, new Set(origin ? [origin] : []));
      current.set(tabId, url ?? "");
    },
    forget,
    /** Whether the tab's events may leave the browser right now. */
    open: (tabId) => approved.has(tabId) && fine(tabId, current.get(tabId) ?? ""),
    /** The tab moved: suspend forwarding until the person approves where it went. */
    moved(tabId, url) {
      if (!approved.has(tabId)) return;
      current.set(tabId, url);
      void ensure(tabId, url).catch(() => {});
    },
    /** Throws unless a command may reach the tab at `url`, asking about a new origin first. */
    ensure,
  };
}
