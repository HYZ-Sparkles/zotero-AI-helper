import { createIcon } from "../ui/icons";
import type { IconName } from "../ui/icons";

const XHTML_NS = "http://www.w3.org/1999/xhtml";

export function htmlElement<K extends keyof HTMLElementTagNameMap>(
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

export function actionButton(
  doc: Document,
  labelText: string,
  className = "zah-pref-button",
): HTMLButtonElement {
  const button = htmlElement(doc, "button", className);
  button.type = "button";
  button.textContent = labelText;
  return button;
}

export interface IconButtonOptions {
  icon: IconName;
  /** 悬停提示，与无障碍标签分开给：按钮只看图标时，两者可以不同。 */
  title: string;
  label: string;
  className?: string;
  filled?: boolean;
}

export function iconButton(
  doc: Document,
  options: IconButtonOptions,
): HTMLButtonElement {
  const button = htmlElement(
    doc,
    "button",
    options.className ? `zah-icon-btn ${options.className}` : "zah-icon-btn",
  );
  button.type = "button";
  button.title = options.title;
  button.setAttribute("aria-label", options.label);
  button.append(
    createIcon(doc, options.icon, { size: 15, filled: options.filled }),
  );
  return button;
}

export function textInput(
  doc: Document,
  options: { type?: string; placeholder?: string } = {},
): HTMLInputElement {
  const input = htmlElement(doc, "input", "zah-pref-input");
  input.type = options.type ?? "text";
  if (options.placeholder) {
    input.placeholder = options.placeholder;
  }
  input.addEventListener("input", () => {
    delete input.dataset.invalid;
  });
  return input;
}

export function checkbox(
  doc: Document,
  labelText: string,
): { input: HTMLInputElement; wrapper: HTMLElement } {
  const wrapper = htmlElement(doc, "label", "zah-pref-checkbox");
  const input = htmlElement(doc, "input");
  input.type = "checkbox";
  const text = htmlElement(doc, "span");
  text.textContent = labelText;
  wrapper.append(input, text);
  return { input, wrapper };
}

export function field(
  doc: Document,
  labelText: string,
  control: HTMLElement,
): HTMLElement {
  const wrapper = htmlElement(doc, "div", "zah-pref-field");
  const label = htmlElement(doc, "label", "zah-pref-label");
  const text = htmlElement(doc, "span");
  text.textContent = labelText;
  label.append(text, control);
  wrapper.append(label);
  return wrapper;
}

export function fieldError(doc: Document): HTMLElement {
  const slot = htmlElement(doc, "div", "zah-pref-error");
  slot.setAttribute("role", "alert");
  slot.hidden = true;
  return slot;
}

export function showError(
  slot: HTMLElement,
  message: string | undefined,
): void {
  slot.textContent = message ?? "";
  slot.hidden = !message;
  slot.dataset.kind = "danger";
}
