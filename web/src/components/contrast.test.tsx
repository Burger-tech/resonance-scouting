// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { applySavedContrast, ContrastToggle } from "./contrast";

let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  delete document.documentElement.dataset.contrast;
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
});

const toggles = () => [...document.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")];

it("applies the saved setting before the first render", () => {
  localStorage.setItem("resonance.contrast", "high");
  applySavedContrast();
  expect(document.documentElement.dataset.contrast).toBe("high");
});

it("keeps every toggle in step and remembers the choice", async () => {
  await act(async () =>
    root.render(
      <>
        <ContrastToggle />
        <ContrastToggle />
      </>,
    ),
  );
  expect(toggles().map((b) => b.getAttribute("aria-pressed"))).toEqual(["false", "false"]);
  await act(async () => toggles()[1]!.click());
  expect(document.documentElement.dataset.contrast).toBe("high");
  expect(localStorage.getItem("resonance.contrast")).toBe("high");
  expect(toggles().map((b) => b.textContent)).toEqual(["High contrast · On", "High contrast · On"]);
  await act(async () => toggles()[0]!.click());
  expect(document.documentElement.dataset.contrast).toBeUndefined();
  expect(toggles().every((b) => b.getAttribute("aria-pressed") === "false")).toBe(true);
});
