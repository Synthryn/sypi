import { realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { PluginHostJson } from "@synthryn/sypi/sdk/host";
import * as act from "./actions.ts";
import { BrowserError } from "./errors.ts";
import type { BrowserSession } from "./session.ts";
import { snapshot } from "./snapshot.ts";
import type { Tab } from "./tab.ts";

type Args = { readonly [key: string]: PluginHostJson };

const CONSOLE_BUDGET = 56_000;

/** Page interaction tools: tabs, snapshot, click, type, select, scroll, drag, upload, dialogs, frames, console, wait and eval. */
const size = (value: PluginHostJson | undefined, min: number, max: number) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;

export class Interactions {
  constructor(
    private readonly session: BrowserSession,
    private readonly approve: (occurrenceId: string, url: URL) => Promise<void>,
    private readonly options: {
      /** The directory uploads may read from: the workspace the host granted. */
      workspace: string | undefined;
      allowUploads: "ask" | "deny";
    },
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
  /** Resizes the active tab's viewport, optionally as a phone (touch, mobile layout); `reset` restores the desktop size. */
  async viewport(args: Args): Promise<PluginHostJson> {
    const { width, height, deviceScaleFactor, mobile, reset } = args;
    if (reset === true) {
      if (Object.keys(args).length > 1)
        throw new BrowserError("reset takes no other field", "none");
    } else if (
      !size(width, 100, 4000) ||
      !size(height, 100, 4000) ||
      (deviceScaleFactor !== undefined && !size(deviceScaleFactor, 1, 4)) ||
      (mobile !== undefined && typeof mobile !== "boolean")
    )
      throw new BrowserError("Give width and height (100-4000), or reset", "none");
    try {
      await this.session.viewport(
        reset === true
          ? undefined
          : {
              width: width as number,
              height: height as number,
              scale: (deviceScaleFactor as number | undefined) ?? 1,
              mobile: mobile === true,
            },
      );
    } catch (error) {
      throw new BrowserError(String(error instanceof Error ? error.message : error), "none");
    }
    const page = this.session.current;
    return {
      note:
        reset === true
          ? "Viewport reset to 1024x768"
          : `Viewport ${width as number}x${height as number}`,
      url: page?.url.slice(0, 4096) ?? "",
      title: page?.title.slice(0, 512) ?? "",
    };
  }
  /** One of selector, text or ref (none when `optional`), plus an optional frame handle. */
  private target(args: Args, optional = false): act.Target {
    const { selector, text, ref, frame } = args;
    for (const value of [selector, text])
      if (
        value !== undefined &&
        (typeof value !== "string" || value.length < 1 || value.length > 512)
      )
        throw new BrowserError("Invalid selector or text", "none");
    if (ref !== undefined && (typeof ref !== "string" || !/^e\d{1,6}$/u.test(ref)))
      throw new BrowserError("Invalid ref", "none");
    if (frame !== undefined && (typeof frame !== "string" || !/^f\d{1,6}$/u.test(frame)))
      throw new BrowserError("Invalid frame", "none");
    const given = [selector, text, ref].filter((value) => value !== undefined).length;
    if (given > 1 || (given === 0 && !optional))
      throw new BrowserError("Give exactly one of selector, text or ref", "none");
    return {
      ...(selector !== undefined ? { selector: selector as string } : {}),
      ...(text !== undefined ? { text: text as string } : {}),
      ...(ref !== undefined ? { ref } : {}),
      ...(frame !== undefined ? { frame } : {}),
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
        const how = (target.selector ?? target.text ?? target.ref) === undefined ? 0 : 1;
        if (to !== undefined && to !== "top" && to !== "bottom")
          throw new BrowserError("Invalid to", "none");
        if (
          pixels !== undefined &&
          (typeof pixels !== "number" || !Number.isSafeInteger(pixels) || Math.abs(pixels) > 100000)
        )
          throw new BrowserError("Invalid pixels", "none");
        if (how + (to !== undefined ? 1 : 0) + (pixels !== undefined ? 1 : 0) !== 1)
          throw new BrowserError("Give exactly one of selector, text, ref, to or pixels", "none");
        run = (tab) =>
          act.scroll(tab, {
            ...target,
            ...(to !== undefined ? { to: to } : {}),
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
  /** The page's accessibility tree with refs for the elements to act on; reads only. */
  async snapshot(args: Args): Promise<PluginHostJson> {
    const { frame } = this.target(args, true);
    const tab = this.page();
    const result = await this.guard(() => snapshot(tab, frame));
    return { sourceUrl: tab.page?.url ?? "", ...result };
  }
  async frames(): Promise<PluginHostJson> {
    const tab = this.page();
    return { sourceUrl: tab.page?.url ?? "", frames: await this.guard(() => act.frames(tab)) };
  }
  /** Console messages and page errors since the tab was opened, newest last, as many as fit one result. */
  console(args: Args): PluginHostJson {
    const { clear } = args;
    if (clear !== undefined && typeof clear !== "boolean")
      throw new BrowserError("Invalid clear", "none");
    const tab = this.page();
    const { entries, dropped } = tab.console.read(clear === true);
    let shown = entries;
    while (Buffer.byteLength(JSON.stringify(shown)) > CONSOLE_BUDGET)
      shown = shown.slice(Math.ceil(shown.length / 5));
    return {
      sourceUrl: tab.page?.url ?? "",
      entries: shown.map(({ level, text }) => ({ level, text })),
      dropped: dropped + entries.length - shown.length,
    };
  }
  /** Files for a file input, only from inside the workspace; asked on every call unless uploads are off. */
  async upload(occurrenceId: string, args: Args): Promise<PluginHostJson> {
    if (this.options.allowUploads === "deny")
      throw new BrowserError("File uploads are turned off in the browser package settings", "none");
    const target = this.target(args);
    const { paths } = args;
    if (
      !Array.isArray(paths) ||
      paths.length < 1 ||
      paths.length > 8 ||
      !paths.every((path) => typeof path === "string" && path.length >= 1 && path.length <= 1024)
    )
      throw new BrowserError("Invalid paths", "none");
    const files = this.granted(paths as string[]);
    const tab = this.page();
    await this.consentToAct(occurrenceId, tab);
    const note = await this.guard(() =>
      this.session.gated(
        (url) => this.approve(occurrenceId, url),
        () => act.upload(tab, target, files),
      ),
    );
    return this.outcome(tab, note, false);
  }
  /** Real paths of files inside the workspace; anything else is refused. */
  private granted(paths: string[]): string[] {
    if (!this.options.workspace) throw new BrowserError("Workspace unavailable", "none");
    const root = realpathSync(this.options.workspace);
    return paths.map((path) => {
      let real: string;
      try {
        real = realpathSync(resolve(root, path));
      } catch {
        throw new BrowserError(`No such file: ${path}`, "none");
      }
      const inside = relative(root, real);
      if (inside === "" || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside))
        throw new BrowserError(`${path} is outside the files this package may read`, "none");
      if (!statSync(real).isFile()) throw new BrowserError(`${path} is not a file`, "none");
      return real;
    });
  }
  /** Accepts or dismisses the dialog that holds the page; `text` answers a prompt. */
  async dialog(occurrenceId: string, args: Args): Promise<PluginHostJson> {
    const { action, text } = args;
    if (action !== "accept" && action !== "dismiss")
      throw new BrowserError("Invalid action", "none");
    if (
      text !== undefined &&
      (typeof text !== "string" || text.length > 1024 || action !== "accept")
    )
      throw new BrowserError("Invalid text", "none");
    const tab = this.page();
    if (!tab.dialog) throw new BrowserError("No JavaScript dialog is open", "none");
    await this.consentToAct(occurrenceId, tab, false);
    const note = await this.guard(() =>
      this.session.gated(
        (url) => this.approve(occurrenceId, url),
        async () => {
          const done = await act.answerDialog(tab, action === "accept", text);
          if (!tab.dialog) await tab.refresh();
          return done;
        },
      ),
    );
    return this.outcome(tab, note, false);
  }
  async drag(occurrenceId: string, args: Args): Promise<PluginHostJson> {
    const { from, to, frame } = args;
    const end = (value: PluginHostJson | undefined): act.Target => {
      if (!value || typeof value !== "object" || Array.isArray(value))
        throw new BrowserError("Invalid drag endpoint", "none");
      if (Object.keys(value).some((key) => !["selector", "text", "ref"].includes(key)))
        throw new BrowserError("Invalid drag endpoint", "none");
      return this.target({ ...(value as Args), ...(frame === undefined ? {} : { frame }) });
    };
    const [source, destination] = [end(from), end(to)];
    const tab = this.page();
    await this.consentToAct(occurrenceId, tab);
    const note = await this.guard(() =>
      this.session.gated(
        (url) => this.approve(occurrenceId, url),
        () => act.drag(tab, source, destination, this.session.timeoutMs),
      ),
    );
    return this.outcome(tab, note, false);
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
  private async consentToAct(occurrenceId: string, tab: Tab, fresh = true): Promise<void> {
    // A dialog blocks every page call, so answering one goes by the address last seen.
    const address = fresh ? (await this.guard(() => tab.refresh())).url : (tab.page?.url ?? "");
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
      note: [
        ...this.popups(),
        note,
        ...(tab.dialog
          ? [
              `A ${tab.dialog.type} dialog is open: "${tab.dialog.message}"; answer it with browser.dialog.`,
            ]
          : []),
      ]
        .join(" ")
        .slice(0, 512),
      url: tab.page?.url ?? "",
      title: (tab.page?.title ?? "").slice(0, 512),
    };
    if (!shoot) return base;
    const image = await this.guard(() => this.session.screenshot(false));
    return { type: "image", ...image, sourceUrl: base.url, ...base };
  }
}
