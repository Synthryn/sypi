/** One page of the Settings sidebar. */
export interface SettingsTabSpec {
  readonly category: string;
  readonly tab: string;
  /** The line under the page title. */
  readonly description: string;
  /** The groups of the page in the order they are shown; any other group follows. */
  readonly groups: readonly string[];
}
