export interface BrowserTestGlobals {
  document: Document | undefined;
  Element: typeof Element;
}

declare global {
  interface Element {
    readonly children: readonly Element[];
    readonly parentElement: Element | null;
    readonly localName: string;
    readonly dataset: Record<string, string>;
    className: string;
    id: string;
    textContent: string | null;
    value: string;
    focused: boolean;
    disabled: boolean;
    readonly classList: DOMTokenList;
    focus(): void;
    append(...nodes: readonly unknown[]): void;
    appendChild<T extends Element>(child: T): T;
    replaceChildren(...nodes: readonly unknown[]): void;
    removeChild(child: Element): void;
    querySelector<E extends Element = Element>(selector: string): E | null;
    querySelectorAll<E extends Element = Element>(selector: string): readonly E[];
    closest<E extends Element = Element>(selector: string): E | null;
    matches(selector: string): boolean;
    setAttribute(name: string, value: string): void;
    getAttribute(name: string): string | null;
    removeAttribute(name: string): void;
    hasAttribute(name: string): boolean;
    addEventListener(name: string, listener: (event: Event) => void): void;
    removeEventListener(name: string, listener: (event: Event) => void): void;
    dispatchEvent(event: Event): boolean;
    click(): void;
    dispatch(name: string, event?: unknown): void;
  }

  interface Document extends Element {
    createElement(tagName: string): Element;
    readonly activeElement: Element | null;
    readonly defaultView?: Window | null;
  }

  interface Window {
    readonly document: Document;
    readonly window: Window;
    readonly Element: typeof Element;
    readonly HTMLElement: typeof HTMLElement;
    readonly HTMLButtonElement: typeof HTMLButtonElement;
    readonly HTMLFormElement: typeof HTMLFormElement;
    readonly HTMLInputElement: typeof HTMLInputElement;
    readonly HTMLSelectElement: typeof HTMLSelectElement;
    readonly HTMLTextAreaElement: typeof HTMLTextAreaElement;
    readonly CustomEvent: typeof CustomEvent;
    readonly Event: typeof Event;
  }

  interface HTMLElement extends Element {}
  interface HTMLButtonElement extends HTMLElement {}
  interface HTMLFormElement extends HTMLElement {}
  interface HTMLSelectElement extends HTMLElement {}
  interface HTMLTextAreaElement extends HTMLElement {}

  interface HTMLInputElement extends HTMLElement {
    checked: boolean;
    selectionStart: number | null;
    selectionEnd: number | null;
    setSelectionRange(start: number, end: number): void;
  }

  interface ServiceWorkerContainer {}
  interface ServiceWorkerRegistration {}

  var document: Document | undefined;

  var Element: {
    new (...args: readonly unknown[]): Element;
    prototype: Element;
  };

  var HTMLButtonElement: {
    new (...args: readonly unknown[]): HTMLButtonElement;
    prototype: HTMLButtonElement;
  };

  var HTMLFormElement: {
    new (...args: readonly unknown[]): HTMLFormElement;
    prototype: HTMLFormElement;
  };

  var HTMLInputElement: {
    new (...args: readonly unknown[]): HTMLInputElement;
    prototype: HTMLInputElement;
  };

  var HTMLSelectElement: {
    new (...args: readonly unknown[]): HTMLSelectElement;
    prototype: HTMLSelectElement;
  };

  var HTMLTextAreaElement: {
    new (...args: readonly unknown[]): HTMLTextAreaElement;
    prototype: HTMLTextAreaElement;
  };
}

interface DOMTokenList {
  add(...tokens: readonly string[]): void;
  remove(...tokens: readonly string[]): void;
  contains(token: string): boolean;
}
