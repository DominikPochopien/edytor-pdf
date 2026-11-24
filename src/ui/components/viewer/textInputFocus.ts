/** Focuses the hidden text field of the page text editor (the panel's buttons use it). */
let focus: () => void = () => undefined;

export function setTextInputFocus(action: () => void): void {
  focus = action;
}

export function focusTextInput(): void {
  focus();
}
