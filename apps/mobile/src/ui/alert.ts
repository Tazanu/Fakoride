/**
 * "Are you sure?" — on a phone and in a browser.
 *
 * React Native's Alert is a no-op on the web: react-native-web does not
 * implement it. Every question the app asks that way simply never appeared in
 * a browser, and the button that asked it did nothing — Cancel ride, Drop this
 * ride, Delete my account, and the notices after Get help among them.
 *
 * Same call as React Native's, so screens import this instead and change
 * nothing else. On a phone it is React Native's own. In a browser it is the
 * browser's own confirm box:
 *
 *   no buttons, or one      a notice; the one button's action runs after OK
 *   a choice and a Cancel   OK runs the choice, Cancel (or Esc) the cancel
 *   two choices             OK runs the first, Cancel the second — the box has
 *                           only two answers, and both are spelled out in it
 */

import { Alert as NativeAlert, Platform, type AlertButton } from "react-native";

function webAlert(title: string, message?: string, buttons?: AlertButton[]): void {
  const text = message ? `${title}\n\n${message}` : title;
  const all = buttons ?? [];
  const choices = all.filter((b) => b.style !== "cancel");
  const cancel = all.find((b) => b.style === "cancel");

  if (all.length <= 1) {
    window.alert(text);
    all[0]?.onPress?.();
    return;
  }

  if (choices.length >= 2) {
    const [first, second] = choices as [AlertButton, AlertButton];
    const picked = window.confirm(`${text}\n\nOK: ${first.text ?? ""}\nCancel: ${second.text ?? ""}`);
    (picked ? first : second).onPress?.();
    return;
  }

  const go = window.confirm(text);
  (go ? choices[0] : cancel)?.onPress?.();
}

export const Alert = {
  alert(title: string, message?: string, buttons?: AlertButton[]): void {
    if (Platform.OS === "web") webAlert(title, message, buttons);
    else NativeAlert.alert(title, message, buttons);
  },
};
