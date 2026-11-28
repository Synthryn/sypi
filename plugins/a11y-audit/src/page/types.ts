/** The part of the page's DOM the page code reads; it runs in the page, so the Node-hosted build declares it here. */
export interface PageNode {
  readonly nodeType: number;
  readonly nodeValue: string | null;
  readonly textContent: string | null;
  readonly childNodes: ArrayLike<PageNode>;
}
export interface PageElement extends PageNode {
  readonly localName: string;
  readonly id: string;
  readonly children: ArrayLike<PageElement>;
  readonly parentElement: PageElement | null;
  readonly outerHTML: string;
  readonly tabIndex: number;
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
  getAttributeNames(): string[];
  closest(selector: string): PageElement | null;
  matches(selector: string): boolean;
  querySelector(selector: string): PageElement | null;
  querySelectorAll(selector: string): ArrayLike<PageElement>;
  cloneNode(deep: boolean): PageElement;
  checkVisibility(options: {
    visibilityProperty: boolean;
    contentVisibilityAuto: boolean;
  }): boolean;
}
/** The form control and media members, for elements known to be one. */
export interface PageControl extends PageElement {
  readonly type: string;
  readonly value: string;
  readonly alt: string;
  readonly multiple: boolean;
  readonly size: number;
  readonly muted: boolean;
  readonly labels: ArrayLike<PageElement> | null;
}
export interface PageStyle {
  readonly backgroundImage: string;
  readonly backgroundColor: string;
  readonly color: string;
  readonly opacity: string;
  readonly fontSize: string;
  readonly fontWeight: string;
}
export interface PageDocument {
  readonly title: string;
  readonly documentElement: PageElement;
  readonly body: PageElement;
  querySelectorAll(selector: string): ArrayLike<PageElement>;
  getElementById(id: string): PageElement | null;
}

/** What the page-side code is told; plain JSON. */
export interface PageOptions {
  readonly rules: readonly string[];
  /** Elements kept per rule (the count still covers all of them). */
  readonly nodes: number;
  readonly snippet: number;
  /** Contrast thresholds as ratios (4.5), not tenths. */
  readonly contrastNormal: number;
  readonly contrastLarge: number;
}

export interface Hit {
  readonly el: PageElement;
  readonly detail?: string;
}

export interface Helpers {
  readonly options: PageOptions;
  readonly all: readonly PageElement[];
  /** Elements matching a selector that are drawn (not display:none, not under aria-hidden or inert). */
  find(selector: string): PageElement[];
  rendered(el: PageElement): boolean;
  exposed(el: PageElement): boolean;
  role(el: PageElement): string;
  /** The accessible name, simplified from the naming rules; empty when there is none. */
  name(el: PageElement): string;
  tabbable(el: PageElement): boolean;
  /** The element's own text, whitespace collapsed. */
  text(el: PageElement): string;
}

export type Check = (h: Helpers) => Hit[];
