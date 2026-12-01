import type { ReactElement } from "react";
import type { ActionResult } from "../actions/registry.ts";
import type { FeatureContext } from "../features/feature.ts";
import type { RuntimeControl } from "../runtime/control.ts";

/** What a page module draws and does; the host owns the route, the entry points and the lifetime. */
export interface ClientPage {
  /** The page's content, drawn in place of the transcript until `close` runs or the page is closed. */
  readonly render: (page: { readonly close: () => void }) => ReactElement;
  /** Called each time the page opens, before it is drawn. */
  readonly onOpen?: () => void;
  /** Called each time the page closes, however it closed (Esc, a button, the package turned off). */
  readonly onClose?: () => void;
}

/**
 * The terminal surface, as a package with declared terminals sees it. A terminal's program, arguments
 * and folder are the person's settings for its kind (`panes.kinds.<id>` for the official panes
 * package's `lazygit` and `nvim`, a `panes.programs` entry for any other kind); the package names
 * the kind and may pass a file, never a command line. Only the package's own declared kinds can be opened,
 * and every terminal it opened ends when the package is turned off. Another package's terminals are
 * never touched, and only the official panes package gets the built-in `lazygit` and `nvim` programs.
 */
export interface ClientTerminals {
  /** Opens the declared terminal `id` (or focuses it when already open); `path:line` puts the cursor there. */
  open(
    id: string,
    target?: { readonly path?: string | undefined; readonly line?: number | undefined },
  ): ActionResult | Promise<ActionResult>;
  /** The id of the terminal tab in front, when it is one of this package's. */
  active(): string | undefined;
  close(id: string): void;
  /** Runs an exited terminal's program again in the same tab. */
  restart(id: string): void;
  next(): void;
  toggleFullscreen(): void;
  /** Gives focus back to the message box. */
  leave(): void;
}

/**
 * What a client module gets for one enabled package. Everything it adds goes through the API
 * and leaves with the package; nothing here widens what the package may do on its own.
 */
export interface ClientExtensionApi {
  readonly package: { readonly id: string; readonly version: string };
  /** The client's registries and stores, as a built-in feature gets them. */
  readonly context: FeatureContext;
  readonly control: RuntimeControl;
  /** The client's own state folder. */
  readonly home: string;
  /** Present only for a package that declares terminals. */
  readonly terminals: ClientTerminals | undefined;
  readonly pages: {
    /**
     * Gives the declared page `id` its content: the host adds the palette entry and the slash names
     * from the manifest. A page the manifest does not declare throws. The returned function removes
     * the page, closing it first if it is open.
     */
    register(id: string, page: ClientPage): () => void;
  };
}

/** The client-side half of a package, shipped with the client and chosen by the manifest's `clientSurfaces.module`. */
export interface ClientModule {
  /** Runs when the package is enabled; the returned function undoes everything it added. */
  activate(api: ClientExtensionApi): () => void;
}
