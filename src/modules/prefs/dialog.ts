const XHTML_NS = "http://www.w3.org/1999/xhtml";

export interface DialogChoice<T extends string> {
  value: T;
  label: string;
  /** 危险操作按钮：样式标红，且不抢默认焦点。 */
  danger?: boolean;
  /** 默认焦点落点，取消类按钮用它。 */
  autofocus?: boolean;
}

export interface PrefsDialogOptions<T extends string> {
  title: string;
  body: string[];
  choices: Array<DialogChoice<T>>;
}

let openDialog: HTMLElement | null = null;
let dialogSeq = 0;

function htmlElement<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
): HTMLElementTagNameMap[K] {
  const element = doc.createElementNS(
    XHTML_NS,
    tag,
  ) as HTMLElementTagNameMap[K];
  if (className) {
    element.className = className;
  }
  return element;
}

/**
 * 面板内的确认层：`Esc` 与「取消」都返回 null，危险按钮不会拿到默认焦点。
 * 同一时刻只允许一层，已有确认层时返回 null（调用方不必重复处理）。
 */
export function openPrefsDialog<T extends string>(
  doc: Document,
  container: Element,
  options: PrefsDialogOptions<T>,
): Promise<T | null> {
  if (openDialog) {
    return Promise.resolve(null);
  }
  const titleId = `zah-dialog-title-${++dialogSeq}`;
  const overlay = htmlElement(doc, "div", "zah-dialog-overlay");
  const dialog = htmlElement(doc, "div", "zah-dialog");
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-labelledby", titleId);
  const title = htmlElement(doc, "h2", "zah-dialog-title");
  title.id = titleId;
  title.textContent = options.title;
  dialog.append(title);
  for (const line of options.body) {
    const paragraph = htmlElement(doc, "p");
    paragraph.textContent = line;
    dialog.append(paragraph);
  }
  const actions = htmlElement(doc, "div", "zah-dialog-actions");
  const buttons = options.choices.map((choice) => {
    const button = htmlElement(
      doc,
      "button",
      choice.danger ? "zah-pref-button zah-pref-danger" : "zah-pref-button",
    );
    button.type = "button";
    button.textContent = choice.label;
    button.dataset.choice = choice.value;
    if (choice.autofocus) {
      button.dataset.autofocus = "true";
    }
    actions.append(button);
    return button;
  });
  dialog.append(actions);
  overlay.append(dialog);
  container.append(overlay);
  openDialog = overlay;

  return new Promise<T | null>((resolve) => {
    const finish = (value: T | null) => {
      doc.removeEventListener("keydown", onKey, true);
      overlay.remove();
      if (openDialog === overlay) {
        openDialog = null;
      }
      resolve(value);
    };
    const onKey = (event: Event) => {
      const key = (event as KeyboardEvent).key;
      if (key === "Escape") {
        event.preventDefault();
        finish(null);
      }
    };
    for (const [index, choice] of options.choices.entries()) {
      buttons[index].addEventListener("click", () => finish(choice.value));
    }
    doc.addEventListener("keydown", onKey, true);
    const focusTarget =
      buttons.find((button) => button.dataset.autofocus === "true") ??
      buttons[0];
    focusTarget?.focus();
  });
}
