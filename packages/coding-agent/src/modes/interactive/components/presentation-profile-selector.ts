import {
  Container,
  SettingsList,
  type TuiInputEvent,
  type TuiInputLayer,
} from "@synthryn/sypi-tui";
import {
  COLOR_VISION_FILTERS,
  PRESENTATION_FONTS,
  type PresentationPalette,
  type PresentationProfileController,
  type PresentationSelection,
} from "../theme/presentation-profile.ts";
import { getSettingsListTheme } from "../theme/theme.ts";
import { DynamicBorder } from "./dynamic-border.ts";

export interface PresentationProfileSelectorOptions {
  readonly controller: PresentationProfileController;
  readonly palette: PresentationPalette;
  readonly onDone: () => void;
  readonly onError: (error: Error) => void;
}

/** Staged profile editor. Only its explicit accept key writes durable state. */
export class PresentationProfileSelectorComponent extends Container {
  readonly inputLayer: TuiInputLayer = {
    pointerPolicy: "full",
    handleInput: (event) => this.handleTuiInput(event),
  };
  readonly #controller: PresentationProfileController;
  readonly #palette: PresentationPalette;
  readonly #onDone: () => void;
  readonly #onError: (error: Error) => void;
  readonly #list: SettingsList;
  #selection: PresentationSelection;

  constructor(options: PresentationProfileSelectorOptions) {
    super();
    this.#controller = options.controller;
    this.#palette = options.palette;
    this.#onDone = options.onDone;
    this.#onError = options.onError;
    this.#selection = this.#controller.open().current;
    this.addChild(new DynamicBorder());
    this.#list = new SettingsList(
      [
        {
          id: "font",
          label: "Font",
          currentValue: this.#selection.font,
          values: [...PRESENTATION_FONTS],
        },
        {
          id: "motion",
          label: "Motion",
          currentValue: this.#selection.motion,
          values: ["full", "reduced", "none"],
        },
        {
          id: "contrast",
          label: "Contrast",
          currentValue: this.#selection.contrast,
          values: ["standard", "high"],
        },
        {
          id: "colorVision",
          label: "Color vision",
          currentValue: this.#selection.colorVision,
          values: [...COLOR_VISION_FILTERS],
        },
        { id: "save", label: "Save presentation", currentValue: "apply", values: ["apply"] },
      ],
      5,
      getSettingsListTheme(),
      (id, value) => this.change(id, value),
      () => this.cancel(),
    );
    this.addChild(this.#list);
    this.addChild(new DynamicBorder());
  }

  getSettingsList(): SettingsList {
    return this.#list;
  }

  handleInput(data: string): void {
    this.#list.handleInput(data);
  }

  private handleTuiInput(event: TuiInputEvent): void {
    if (event.type === "key") this.handleInput(event.data);
  }

  private change(id: string, value: string): void {
    switch (id) {
      case "font":
        this.#selection = { ...this.#selection, font: value as PresentationSelection["font"] };
        return;
      case "motion":
        this.#selection = { ...this.#selection, motion: value as PresentationSelection["motion"] };
        return;
      case "contrast":
        this.#selection = {
          ...this.#selection,
          contrast: value as PresentationSelection["contrast"],
        };
        return;
      case "colorVision":
        this.#selection = {
          ...this.#selection,
          colorVision: value as PresentationSelection["colorVision"],
        };
        return;
      case "save":
        this.accept();
    }
  }

  private accept(): void {
    try {
      this.#controller.accept(this.#selection, this.#palette);
      this.#onDone();
    } catch (error: unknown) {
      this.#onError(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private cancel(): void {
    this.#controller.cancel();
    this.#onDone();
  }
}
