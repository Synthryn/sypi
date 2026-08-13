import {
  Container,
  type SelectItem,
  SelectList,
  type SelectListLayoutOptions,
  TruncatedText,
} from "@synthryn/sypi-tui";
import { getSelectListTheme, theme } from "../theme/theme.ts";

import { DynamicBorder } from "./dynamic-border.ts";

const SHOW_IMAGES_SELECT_LIST_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 12,
  maxPrimaryColumnWidth: 32,
};

/**
 * Component that renders a show images selector with borders
 */
export class ShowImagesSelectorComponent extends Container {
  readonly pointerPolicy = "full" as const;
  private selectList: SelectList;

  constructor(currentValue: boolean, onSelect: (show: boolean) => void, onCancel: () => void) {
    super();

    const items: SelectItem[] = [
      { value: "yes", label: "yes", description: "show images inline in terminal" },
      { value: "no", label: "no", description: "show text placeholder instead" },
    ];

    // Add top border
    this.addChild(new DynamicBorder());

    // Create selector
    this.selectList = new SelectList(
      items,
      5,
      getSelectListTheme(),
      SHOW_IMAGES_SELECT_LIST_LAYOUT,
    );

    // Preselect current value
    this.selectList.setSelectedIndex(currentValue ? 0 : 1);

    this.selectList.onSelect = (item) => {
      onSelect(item.value === "yes");
    };

    this.selectList.onCancel = () => {
      onCancel();
    };

    this.addChild(this.selectList);

    // Add bottom border
    this.addChild(
      new TruncatedText(theme.fg("dim", "↑↓/wheel move  enter/click select  esc close"), 1, 0),
    );
    this.addChild(new DynamicBorder());
  }

  getSelectList(): SelectList {
    return this.selectList;
  }
}
