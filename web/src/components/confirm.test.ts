// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it } from "vitest";
import { confirmAction, setNativeConfirm } from "./confirm";

beforeEach(() => {
  setNativeConfirm(false);
  // jsdom has dialogs but not their modal methods.
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new Event("close"));
  };
});
afterEach(() => {
  setNativeConfirm(true);
  document.body.innerHTML = "";
});

const dialog = () => document.querySelector<HTMLDialogElement>("dialog.confirm-dialog")!;
const button = (text: string) => [...dialog().querySelectorAll("button")].find((b) => b.textContent === text)!;

it("names the action and resolves true for it", async () => {
  const answer = confirmAction("Revoke the key?", { confirm: "Revoke", danger: true });
  expect(dialog().textContent).toContain("Revoke the key?");
  expect(button("Revoke").className).toContain("btn-danger");
  expect(document.activeElement).toBe(button("Cancel"));
  button("Revoke").click();
  await expect(answer).resolves.toBe(true);
  expect(document.querySelector("dialog")).toBeNull();
});

it("resolves false for Cancel, a click outside and Escape", async () => {
  const cancelled = confirmAction("Stop the run?");
  button("Cancel").click();
  await expect(cancelled).resolves.toBe(false);

  const outside = confirmAction("Stop the run?");
  dialog().dispatchEvent(new MouseEvent("click", { bubbles: true }));
  await expect(outside).resolves.toBe(false);

  const escaped = confirmAction("Stop the run?");
  dialog().close(); // what the browser does on Escape
  await expect(escaped).resolves.toBe(false);
});

it("doesn't cancel on a click inside the box", async () => {
  const answer = confirmAction("Rent GPUs?", { confirm: "Rent GPUs" });
  dialog().querySelector<HTMLElement>(".confirm-text")!.click();
  expect(dialog().open).toBe(true);
  button("Rent GPUs").click();
  await expect(answer).resolves.toBe(true);
});
