import { useState } from "react";
import { Icon } from "./icons";

const KEY = "resonance.contrast";

function saved(): boolean {
  try {
    return localStorage.getItem(KEY) === "high";
  } catch {
    return false;
  }
}

function apply(high: boolean) {
  if (high) document.documentElement.dataset.contrast = "high";
  else delete document.documentElement.dataset.contrast;
}

/** Before the first render, so a high-contrast device never flashes the normal colors. */
export function applySavedContrast() {
  apply(saved());
}

/** High contrast for bright venues, remembered on this device. */
export function ContrastToggle() {
  const [high, setHigh] = useState(saved);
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
        setHigh(!high);
      }}
    >
      <Icon name="contrast" size={18} />
      <span>High contrast · {high ? "On" : "Off"}</span>
    </button>
  );
}
