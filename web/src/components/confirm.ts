// Tests that render whole pages stub the browser's confirm and give dialogs a no-op showModal,
// which would leave this dialog waiting forever, so under Vitest they get window.confirm.
// confirm.test.ts turns this off to check the dialog itself.
let native = import.meta.env.MODE === "test";
export const setNativeConfirm = (on: boolean) => {
  native = on;
};

/**
 * Asks before something that's hard to take back, in the app's own style.
 * Resolves true for the confirm button, false for Cancel, Escape or a click outside.
 */
export function confirmAction(message: string, { confirm = "Continue", danger = false }: { confirm?: string; danger?: boolean } = {}): Promise<boolean> {
  if (native || typeof HTMLDialogElement === "undefined" || !("showModal" in HTMLDialogElement.prototype)) {
    return Promise.resolve(window.confirm(message));
  }
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.className = "confirm-dialog";
    // The padding sits on this inner box, so a click on the dialog element itself is always the backdrop.
    const box = document.createElement("div");
    box.className = "confirm-box";
    const text = document.createElement("p");
    text.className = "confirm-text";
    text.textContent = message;
    const row = document.createElement("div");
    row.className = "confirm-actions";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "btn btn-secondary";
    cancel.textContent = "Cancel";
    const ok = document.createElement("button");
    ok.type = "button";
    ok.className = `btn ${danger ? "btn-danger" : "btn-primary"}`;
    ok.textContent = confirm;
    row.append(cancel, ok);
    box.append(text, row);
    dialog.append(box);
    let answer = false;
    const finish = (value: boolean) => {
      answer = value;
      dialog.close();
    };
    cancel.addEventListener("click", () => finish(false));
    ok.addEventListener("click", () => finish(true));
    dialog.addEventListener("click", (e) => e.target === dialog && finish(false));
    dialog.addEventListener("close", () => {
      dialog.remove();
      resolve(answer);
    });
    document.body.append(dialog);
    dialog.showModal();
    cancel.focus();
  });
}
