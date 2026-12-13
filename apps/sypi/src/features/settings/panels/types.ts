import type { ReactElement } from "react";
import type { ActionRegistry } from "../../../actions/registry.ts";
import type { SypiConfig } from "../../../config/schema.ts";
import type { SlotRegistry } from "../../../slots/registry.ts";
import type { AppStore } from "../../../state/app-state.ts";
import type { ClientStore } from "../../../state/client-store.ts";
import type { Store } from "../../../state/create-store.ts";
import type { ThemeCatalog } from "../../../theme/registry.ts";
import type { SettingsPage } from "../state.ts";

/** What an editor panel works with: the page it stages into and the live client around it. */
export interface PanelContext {
  readonly page: SettingsPage;
  readonly config: Store<SypiConfig>;
  readonly app: AppStore;
  readonly client: ClientStore;
  readonly slots: SlotRegistry;
  readonly actions: ActionRegistry;
  readonly catalog: ThemeCatalog;
}

export interface PanelKey {
  readonly key: string;
  readonly modifiers: readonly string[];
}

/**
 * A focused editor in front of the settings list. It stages through the page (so the page's Save
 * writes) and reads every label and key from the `editors` settings.
 */
export interface Panel {
  readonly id: string;
  /** The tab whose section offers it. */
  readonly tab: string;
  title(config: SypiConfig): string;
  /** The chord that opens it from anywhere on the page. */
  chord(config: SypiConfig): string;
  /** Makes the page's search field filter this panel (`page.state.query`); returns its placeholder. */
  search?(config: SypiConfig): string;
  /** Called when it opens. */
  enter(): void;
  /** Whether it is recording the next key as a chord: line edits are then its keys, not the field's. */
  capturing?(): boolean;
  /** A key pressed while it is open; true when the panel used it. */
  key(event: PanelKey, config: SypiConfig): boolean;
  readonly View: () => ReactElement;
}
