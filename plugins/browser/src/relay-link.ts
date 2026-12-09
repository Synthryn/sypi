import type { CdpSocket } from "./cdp.ts";
import type { Relay } from "./relay.ts";

type Json = Record<string, unknown>;
export interface ChromeTab {
  /** `c<chrome tab id>`: the id this plugin uses for a tab of the person's Chrome. */
  tab: string;
  title: string;
  url: string;
}
/** How long a person has to answer the extension's attach question. */
export const ATTACH_MS = 120_000;
const TAB = /^c(\d{1,10})$/u;
const tabNumber = (id: string): number => {
  const match = TAB.exec(id);
  if (!match) throw new Error(`Not a Chrome tab: ${id}`);
  return Number(match[1]);
};
const text = (value: unknown, max: number) =>
  typeof value === "string" ? value.slice(0, max) : "";
export const isChromeTab = (id: string): boolean => TAB.test(id);

/**
 * The browser the session talks to when it uses the person's Chrome: a DevTools "browser" that
 * answers the few Target commands the session needs and forwards every tab command to the
 * extension. A tab the person has not approved cannot be attached, and the extension
 * only ever attaches what this link asks for.
 */
export class RelayLink {
  private readonly owned = new Set<string>();
  private readonly granted = new Map<string, string>();
  /** Why the last tab was detached, for the status line. */
  lastDetached = "";
  constructor(readonly relay: Relay) {}

  async tabs(): Promise<ChromeTab[]> {
    const { tabs } = await this.relay.request("tabs");
    if (!Array.isArray(tabs)) return [];
    return tabs.flatMap((item: unknown) => {
      const id = typeof item === "object" && item !== null ? Reflect.get(item, "id") : undefined;
      if (typeof id !== "number") return [];
      const field = (key: string) => Reflect.get(item as object, key);
      return [{ tab: `c${id}`, title: text(field("title"), 200), url: text(field("url"), 2048) }];
    });
  }
  /** The tab's address and title right now, which the person may have navigated since it was approved. */
  async describe(tab: string): Promise<ChromeTab> {
    const found = await this.relay.request("tab", { tabId: tabNumber(tab) });
    return { tab, title: text(found["title"], 200), url: text(found["url"], 2048) };
  }
  /** The person approved this tab for attaching. */
  grant(tab: string, origin: string): void {
    tabNumber(tab);
    this.granted.set(tab, origin);
  }
  socket(): CdpSocket {
    return new RelaySocket(this);
  }
  /** @internal used by the socket */
  isOwned(tab: string): boolean {
    return this.owned.has(tab);
  }
  /** @internal used by the socket */
  mayAttach(tab: string): boolean {
    return this.owned.has(tab) || this.granted.has(tab);
  }
  /** @internal the origin the person approved for a tab. */
  grantedOrigin(tab: string): string {
    return this.granted.get(tab) ?? "";
  }
  /** @internal used by the socket */
  own(tab: string): void {
    this.owned.add(tab);
  }
  /** @internal used by the socket */
  forget(tab: string): void {
    this.owned.delete(tab);
    this.granted.delete(tab);
  }
}

type Listener = (event: { data?: unknown }) => void;

class RelaySocket implements CdpSocket {
  private readonly message = new Set<Listener>();
  private readonly closed = new Set<Listener>();
  private readonly off: () => void;
  private open = true;
  constructor(private readonly link: RelayLink) {
    this.off = link.relay.onEvent((event) => {
      const tab = typeof event["tabId"] === "number" ? `c${event["tabId"]}` : "";
      if (event["event"] === "cdp" && typeof event["method"] === "string")
        this.emit({ method: event["method"], params: event["params"] ?? {}, sessionId: tab });
      else if (event["event"] === "detached") {
        link.lastDetached = text(event["reason"], 100) || "detached";
        link.forget(tab);
        this.emit({ method: "Target.detachedFromTarget", params: { sessionId: tab } });
      } else if (event["event"] === "disconnected") {
        link.lastDetached = "extension disconnected";
        this.close();
      }
    });
  }
  addEventListener(type: "message" | "close", listener: Listener): void {
    (type === "message" ? this.message : this.closed).add(listener);
  }
  close(): void {
    if (!this.open) return;
    this.open = false;
    this.off();
    for (const listener of this.closed) listener({});
  }
  send(data: string): void {
    const request = JSON.parse(data) as Json;
    const id = request["id"];
    void this.answer(request).then(
      (result) => this.emit({ id, result }),
      (error: unknown) =>
        this.emit({
          id,
          error: { message: error instanceof Error ? error.message : String(error) },
        }),
    );
  }
  private emit(message: Json): void {
    if (!this.open) return;
    const data = JSON.stringify(message);
    for (const listener of this.message) listener({ data });
  }
  private async answer(request: Json): Promise<Json> {
    const { method, sessionId } = request;
    const params = (request["params"] ?? {}) as Json;
    const { relay } = this.link;
    if (typeof sessionId === "string" && sessionId !== "")
      return relay.request("cdp", { tabId: tabNumber(sessionId), method, params });
    const target = text(params["targetId"], 16);
    switch (method) {
      case "Target.createTarget": {
        // A tab made for the session is its own to use and close; the person approved nothing less by asking.
        const made = await relay.request("create", { url: "about:blank" });
        const tab = `c${String(made["tabId"])}`;
        tabNumber(tab);
        this.link.own(tab);
        return { targetId: tab };
      }
      case "Target.attachToTarget":
        if (!this.link.mayAttach(target)) throw new Error(`Tab ${target} was not approved`);
        // The person decides in a window the extension opens, so this waits longer than other calls.
        await relay.request(
          "attach",
          { tabId: tabNumber(target), origin: this.link.grantedOrigin(target) },
          ATTACH_MS,
        );
        return { sessionId: target };
      case "Target.setAutoAttach":
        return {};
      case "Target.closeTarget": {
        // A tab the person had open is only detached from, never closed.
        const owned = this.link.isOwned(target);
        await relay.request(owned ? "close" : "detach", { tabId: tabNumber(target) });
        this.link.forget(target);
        return { success: true };
      }
      default:
        throw new Error(`The relay does not support ${String(method)}`);
    }
  }
}
