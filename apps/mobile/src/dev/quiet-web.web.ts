/**
 * One false alarm from react-native-web, kept off the screen in a browser.
 *
 * "Cannot find single active touch." is logged by react-native-web's touch
 * bookkeeping, in development only, when a two-finger gesture ends — pinching
 * the page to zoom on a phone is enough. The touch still lands and nothing in
 * the app is wrong, but Expo's development overlay turns every console.error
 * into a red bar across the screen, which looks exactly like a crash to whoever
 * is testing on a phone.
 *
 * Only that exact message is dropped. Every other error still reaches the
 * console and the overlay, and none of this exists in a production build.
 */

const NOISE = ["Cannot find single active touch."];

if (__DEV__) {
  const original = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    if (typeof args[0] === "string" && NOISE.includes(args[0])) return;
    original(...args);
  };
}

export {};
