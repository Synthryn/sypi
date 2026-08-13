import { setExternalStyle } from "./dynamic-style.js";

const VIEWPORT_KEY = "responsive-viewport";
let pending = false;

function viewportHeight() {
  const viewport = globalThis.visualViewport;
  if (viewport && Number.isFinite(viewport.height) && viewport.height > 0) {
    return viewport.height;
  }
  return globalThis.innerHeight;
}

function keyboardInset() {
  const viewport = globalThis.visualViewport;
  if (!viewport || !Number.isFinite(viewport.height)) return 0;
  return Math.max(0, globalThis.innerHeight - viewport.height - viewport.offsetTop);
}

function updateViewport() {
  pending = false;
  const root = globalThis.document?.documentElement;
  if (!root) return;
  const height = viewportHeight();
  if (!Number.isFinite(height) || height <= 0) return;
  setExternalStyle(root, "--visual-viewport-height", `${Math.round(height)}px`, VIEWPORT_KEY);
  setExternalStyle(root, "--keyboard-inset", `${Math.round(keyboardInset())}px`, VIEWPORT_KEY);
  root.toggleAttribute("data-sypi-keyboard", keyboardInset() >= 80);
}

function scheduleViewportUpdate() {
  if (pending) return;
  pending = true;
  if (typeof globalThis.requestAnimationFrame === "function") {
    globalThis.requestAnimationFrame(updateViewport);
    return;
  }
  updateViewport();
}

updateViewport();
globalThis.addEventListener?.("resize", scheduleViewportUpdate, { passive: true });
globalThis.addEventListener?.("orientationchange", scheduleViewportUpdate, { passive: true });
globalThis.addEventListener?.("focusin", scheduleViewportUpdate, { passive: true });
globalThis.visualViewport?.addEventListener("resize", scheduleViewportUpdate, { passive: true });
globalThis.visualViewport?.addEventListener("scroll", scheduleViewportUpdate, { passive: true });
