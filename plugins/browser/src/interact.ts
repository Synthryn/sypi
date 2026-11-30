import type { PluginHostJson } from "sypi/sdk/host";
import * as act from "./actions.ts";
import { BrowserError } from "./errors.ts";
import type { BrowserSession } from "./session.ts";
import type { Tab } from "./tab.ts";

type Args = { readonly [key: string]: PluginHostJson };

/** Page interaction tools: tabs, click, type, select, scroll, wait and eval. */
export class Interactions {
  constructor(
    private readonly session: BrowserSession,
    private readonly approve: (occurrenceId: string, url: URL) => Promise<void>,
  ) {}
  async tabs(args: Args): Promise<PluginHostJson> {
    const { action, tab } = args;
    if (action !== "list" && action !== "switch" && action !== "close")
      throw new BrowserError("Invalid action", "none");
    if (action !== "list" && (typeof tab !== "string" || !/^t\d{1,6}$/u.test(tab)))
      throw new BrowserError("Invalid tab", "none");
    try {
      if (action === "switch") this.session.switchTo(tab as string);
      else if (action === "close") await this.session.closeTab(tab as string);
    } catch (error) {
      throw new BrowserError(String(error instanceof Error ? error.message : error), "none");
    }
    const tabs = this.session.list();
    return {
      tabs: tabs.map((item) => ({
        tab: item.tab,
        url: item.url.slice(0, 512),
        title: item.title.slice(0, 100),
        active: item.active,
      })),
      active: tabs.find((item) => item.active)?.tab ?? "",
    };
  }
  private target(args: Args, optional = false): act.Target {
    const { selector, text } = args;
    for (const value of [selector, text])
      if (
        value !== undefined &&
        (typeof value !== "string" || value.length < 1 || value.length > 512)
      )
        throw new BrowserError("Invalid selector or text", "none");
    if ((selector === undefined) === (text === undefined) && !(optional && selector === undefined))
      throw new BrowserError("Give exactly one of selector or text", "none");
    return {
      ...(selector !== undefined ? { selector: selector as string } : {}),
      ...(text !== undefined ? { text: text as string } : {}),
    };
  }
  /** Click, type, select and scroll; all but scroll change page state, so the page's origin is approved first. */
  async interact(occurrenceId: string, tool: string, args: Args): Promise<PluginHostJson> {
    const shoot = args["screenshot"];
    if (shoot !== undefined && typeof shoot !== "boolean")
      throw new BrowserError("Invalid screenshot", "none");
    let target: act.Target;
    let run: (tab: Tab) => Promise<string>;
    const timeout = this.session.timeoutMs;
    switch (tool) {
      case "browser.click":
        target = this.target(args);
        run = (tab) => act.click(tab, target, timeout);
        break;
      case "browser.type": {
        target = this.target(args);
        const { value, submit } = args;
        if (typeof value !== "string" || value.length > 4096)
          throw new BrowserError("Invalid value", "none");
        if (submit !== undefined && typeof submit !== "boolean")
          throw new BrowserError("Invalid submit", "none");
        run = (tab) => act.typeText(tab, target, value, submit === true, timeout);
        break;
      }
      case "browser.select": {
        target = this.target(args);
        const { value, label } = args;
        if (
          (value === undefined) === (label === undefined) ||
          ![value, label].every(
            (v) => v === undefined || (typeof v === "string" && v.length <= 512),
          )
        )
          throw new BrowserError("Give exactly one of value or label", "none");
        run = (tab) =>
          act.select(
            tab,
            target,
            {
              ...(value !== undefined ? { value: value as string } : {}),
              ...(label !== undefined ? { label: label as string } : {}),
            },
            timeout,
          );
        break;
      }
      default: {
        target = this.target(args, true);
        const { to, pixels } = args;
        const how = Object.keys(target).length > 0 ? 1 : 0;
        if (to !== undefined && to !== "top" && to !== "bottom")
          throw new BrowserError("Invalid to", "none");
        if (
          pixels !== undefined &&
          (typeof pixels !== "number" || !Number.isSafeInteger(pixels) || Math.abs(pixels) > 100000)
        )
          throw new BrowserError("Invalid pixels", "none");
        if (how + (to !== undefined ? 1 : 0) + (pixels !== undefined ? 1 : 0) !== 1)
          throw new BrowserError("Give exactly one of selector, text, to or pixels", "none");
        run = (tab) =>
          act.scroll(tab, {
            ...target,
            ...(to !== undefined ? { to: to as string } : {}),
            ...(pixels !== undefined ? { pixels } : {}),
          });
      }
    }
    const tab = this.page();
    if (tool !== "browser.scroll") await this.consentToAct(occurrenceId, tab);
    const note = await this.guard(() =>
      tool === "browser.scroll"
        ? run(tab)
        : this.session.gated(
            (url) => this.approve(occurrenceId, url),
            () => run(tab),
          ),
    );
    return this.outcome(tab, note, shoot === true);
  }
  async wait(args: Args): Promise<PluginHostJson> {
    const { networkIdle, timeoutMs } = args;
    const timeout = timeoutMs ?? 10000;
    if (
      typeof timeout !== "number" ||
      !Number.isSafeInteger(timeout) ||
      timeout < 100 ||
      timeout > 30000
    )
      throw new BrowserError("Invalid timeoutMs", "none");
    if (networkIdle !== undefined && networkIdle !== true)
      throw new BrowserError("Invalid networkIdle", "none");
    if (networkIdle === true && (args["selector"] !== undefined || args["text"] !== undefined))
      throw new BrowserError("Give exactly one of selector, text or networkIdle", "none");
    const condition: act.Target & { networkIdle?: boolean } =
      networkIdle === true ? { networkIdle: true } : this.target(args);
    const tab = this.page();
    return this.outcome(tab, await this.guard(() => act.wait(tab, condition, timeout)), false);
  }
  /** Always asked (consent is every call); the engine refuses anything that would change the page. */
  async eval(args: Args): Promise<PluginHostJson> {
    const expression = args["expression"];
    if (typeof expression !== "string" || expression.length < 1 || expression.length > 4096)
      throw new BrowserError("Invalid expression", "none");
    const tab = this.page();
    const result = await this.guard(() => act.evaluate(tab, expression));
    return { url: tab.page?.url ?? "", ...result };
  }
  private page(): Tab {
    try {
      return this.session.active;
    } catch (error) {
      throw new BrowserError(String(error instanceof Error ? error.message : error), "none");
    }
  }
  /**
   * A page change needs the page's host approved on every action. The address is read from the engine
   * (the page may have navigated itself). The host remembers an "allow for the session" grant and does
   * not prompt again; an allow-once grant is spent, so it asks again.
   */
  private async consentToAct(occurrenceId: string, tab: Tab): Promise<void> {
    const { url: address } = await this.guard(() => tab.refresh());
    let url: URL;
    try {
      url = new URL(address);
    } catch {
      throw new BrowserError("The tab has no page; call browser.open", "none");
    }
    if (url.protocol !== "http:" && url.protocol !== "https:")
      throw new BrowserError("The tab has no http(s) page; call browser.open", "none");
    url.hash = "";
    await this.approve(occurrenceId, url);
    this.session.allow(url.host);
  }
  private async guard<T>(action: () => Promise<T>): Promise<T> {
    try {
      return await action();
    } catch (error) {
      if (error instanceof BrowserError) throw error;
      throw new BrowserError(String(error instanceof Error ? error.message : error), "unknown");
    }
  }
  private popups(): string[] {
    const urls = this.session.takeBlocked();
    return urls.length
      ? [
          `Blocked ${urls.length} pop-up window(s) (${urls.join(", ")}); new windows are never opened.`,
        ]
      : [];
  }
  private async outcome(tab: Tab, note: string, shoot: boolean): Promise<PluginHostJson> {
    const base = {
      note: [...this.popups(), note].join(" ").slice(0, 512),
      url: tab.page?.url ?? "",
      title: (tab.page?.title ?? "").slice(0, 512),
    };
    if (!shoot) return base;
    const image = await this.guard(() => this.session.screenshot(false));
    return { type: "image", ...image, sourceUrl: base.url, ...base };
  }
}
