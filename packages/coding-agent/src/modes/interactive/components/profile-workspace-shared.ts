import type { Component, SelectListLayoutOptions } from "@synthryn/sypi-tui";
import type { PickerSelection } from "../../../core/tui/picker.ts";

export const PROFILE_LIST_ROWS = 10;
export const PROFILE_LIST_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 12,
  maxPrimaryColumnWidth: 22,
};
export const CANCEL = "__cancel__";

export interface ProfileWorkspaceListOptions {
  readonly names: readonly string[];
  readonly selected: string | undefined;
  readonly activeProfile: string;
  readonly readProfile: (name: string) => Readonly<Record<string, unknown>> | undefined;
  readonly isStored: (name: string) => boolean;
  readonly profileStatus: (name: string) => string;
  readonly onSelectionChange: (name: string) => void;
  readonly onUse: (name: string) => void | Promise<void>;
  readonly onClose: () => void;
}

export interface ProfileWorkspacePicker extends Component {
  getSelection(): PickerSelection<string> | undefined;
  handleInput(data: string): void;
  setMaxVisible(rows: number): void;
}
