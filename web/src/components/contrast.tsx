import { useSyncExternalStore } from "react";
import { Icon } from "./icons";

const KEY = "resonance.contrast";
const listeners = new Set<() => void>();
const subscribe = (f: () => void) => {
  listeners.add(f);
  return () => void listeners.delete(f);
};
/** What's applied to the page, so every toggle agrees even when storage isn't available. */
const isHigh = () => document.documentElement.dataset.contrast === "high";

function apply(high: boolean) {
  if (high) document.documentElement.dataset.contrast = "high";
  else delete document.documentElement.dataset.contrast;
  listeners.forEach((f) => f());
}

/** Before the first render, so a high-contrast device never flashes the normal colors. */
export function applySavedContrast() {
  let high = false;
  try {
    high = localStorage.getItem(KEY) === "high";
  } catch {
    // Private windows: normal contrast.
  }
  apply(high);
}

/** High contrast for bright venues, remembered on this device. */
export function ContrastToggle() {
  const high = useSyncExternalStore(subscribe, isHigh, () => false);
  return (
    <button
      type="button"
      className="nav-item"
      aria-pressed={high}
      onClick={() => {
        apply(!high);
        try {
          localStorage.setItem(KEY, high ? "normal" : "high");
        } catch {
          // Private windows: it lasts until the page closes.
        }
      }}
    >
      <Icon name="contrast" size={18} />
      <span>High contrast · {high ? "On" : "Off"}</span>
    </button>
  );
}
