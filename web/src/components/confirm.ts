/**
 * Asks before something that's hard to take back, in the app's own style.
 * Resolves true for the confirm button, false for Cancel, Escape or a click outside.
 */
export function confirmAction(message: string, { confirm = "Continue", danger = false }: { confirm?: string; danger?: boolean } = {}): Promise<boolean> {
  // jsdom has no modal dialogs; tests stub the browser's confirm instead.
  if (import.meta.env.MODE === "test" || typeof HTMLDialogElement === "undefined" || !("showModal" in HTMLDialogElement.prototype)) {
    return Promise.resolve(window.confirm(message));
  }
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.className = "confirm-dialog";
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
    dialog.append(text, row);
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
