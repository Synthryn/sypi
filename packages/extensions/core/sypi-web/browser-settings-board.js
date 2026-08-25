import { normalizeBrowserRuntimeChain } from "./browser-catalog.js";
function asRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : undefined;
}
export function browserFallbacksFromSettings(value) {
  return normalizeBrowserRuntimeChain(asRecord(value)?.["browserFallbacks"]);
}
export function browserFallbackSummary(chain) {
  if (chain.length === 0) return "plain HTTP only";
  return `${chain.length} enabled`;
}
export function createInputLayer(onKey) {
  return {
    pointerPolicy: "full",
    handleInput: (event) => {
      if (event.type === "key") onKey(event.data);
    },
  };
}
export class BrowserRuntimeSurface {
  current;
  disposed = false;
  constructor(current) {
    this.current = current;
  }
  get inputLayer() {
    return this.current.inputLayer;
  }
  get cancelClaim() {
    return this.current.cancelClaim;
  }
  get pointerPolicy() {
    return this.current.pointerPolicy;
  }
  get activePane() {
    return this.current.activePane;
  }
  replace(next) {
    if (this.disposed) {
      next.dispose();
      return;
    }
    const previous = this.current;
    this.current = next;
    previous.dispose();
  }
  setActivePane(pane) {
    return this.current.setActivePane(pane);
  }
  handleInput(data) {
    this.current.handleInput(data);
  }
  render(width, context) {
    return this.current.render(width, context);
  }
  renderViewport(width, rows, context) {
    return this.current.renderViewport(width, rows, context);
  }
  invalidate() {
    this.current.invalidate();
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.current.dispose();
  }
}
