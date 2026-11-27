#!/usr/bin/env node
/**
 * Runs Fako Ride on a phone over the USB cable.
 *
 * One app now, both sides: which half opens is decided by the account you sign
 * in with, not by which project you started.
 *
 * This exists because the Wi-Fi route does not work here. The MTN HomeBox has
 * AP isolation on, so the handset cannot open a socket to the laptop at all —
 * Expo Go sits on "Downloading" until it gives up, and nothing in the output
 * says why. The cable sidesteps the router entirely, and as a bonus the phone
 * charges instead of draining and the bundle never costs a franc of data.
 *
 *   npm run phone
 *
 * Two things have to be true for that to work, and both are easy to get wrong:
 *
 *   1. `adb reverse` points the phone's own localhost back down the cable, so
 *      8081 (Metro) and 4000 (the API) resolve to this laptop. It is dropped on
 *      every unplug, which is why this re-arms it on each run.
 *   2. Metro has to be listening on IPv4. `expo start --localhost` binds ::1
 *      only, and `adb reverse` forwards to 127.0.0.1 — the two never meet, the
 *      phone connects to a dead port, and again nothing says why. So we do not
 *      pass --localhost; the default bind covers both, and
 *      REACT_NATIVE_PACKAGER_HOSTNAME is what makes the app ask for 127.0.0.1.
 */

import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

/** Metro, and the API that src/api/client.ts derives from Metro's host. */
const PORTS = [8081, 4000];

/**
 * Find adb.
 *
 * It is usually not on PATH on Windows even when Android Studio installed it,
 * so fall back to the standard SDK locations before giving up.
 */
function findAdb() {
  if (spawnSync("adb", ["version"]).status === 0) return "adb";

  const roots = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "Android", "Sdk"),
    process.env.HOME && join(process.env.HOME, "Library", "Android", "sdk"),
    process.env.HOME && join(process.env.HOME, "Android", "Sdk"),
  ].filter(Boolean);

  for (const root of roots) {
    for (const name of ["adb.exe", "adb"]) {
      const candidate = join(root, "platform-tools", name);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

/** The attached device, or an explanation of why there isn't one. */
function device(adb) {
  const out = spawnSync(adb, ["devices"], { encoding: "utf8" }).stdout ?? "";
  const rows = out
    .split("\n")
    .slice(1)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.split(/\s+/));

  const ready = rows.find((r) => r[1] === "device");
  if (ready) return { serial: ready[0] };

  // These two are worth naming, because the fix is on the handset and no
  // amount of restarting the bundler will help.
  if (rows.some((r) => r[1] === "unauthorized")) {
    return { error: 'Phone says "unauthorized" — tap "Allow USB debugging" on its screen, ticking "Always allow from this computer".' };
  }
  if (rows.some((r) => r[1] === "offline")) {
    return { error: "Phone is offline to adb — unplug and replug the cable, then set the USB mode to File transfer (MTP)." };
  }
  return { error: "No phone attached. Plug it in, and enable USB debugging under Developer options." };
}

const adb = findAdb();
if (!adb) {
  console.error("Could not find adb. Install Android platform-tools, or set ANDROID_HOME.");
  process.exit(1);
}

/** Only keep the cable link up; Metro is already running somewhere else. */
const linkOnly = process.argv.includes("--link-only");

/** Point the phone's own localhost ports down the cable. False if adb refused. */
function arm() {
  return PORTS.every((port) => spawnSync(adb, ["reverse", `tcp:${port}`, `tcp:${port}`]).status === 0);
}

/** Whether both ports are still forwarded right now. */
function armed() {
  const out = spawnSync(adb, ["reverse", "--list"], { encoding: "utf8" }).stdout ?? "";
  return PORTS.every((port) => out.includes(`tcp:${port} tcp:${port}`));
}

// Starting Expo for a phone that is not there is pointless, so that still
// stops here. Keeping the link only waits: a phone flapping between "device"
// and "offline" is exactly what it exists for.
const found = device(adb);
const upAtStart = !found.error && arm();
if (upAtStart) {
  console.log(`Phone ${found.serial} is listening on ${PORTS.join(" and ")} down the cable.`);
} else if (linkOnly) {
  console.log(`${found.error ?? `Could not forward ports ${PORTS.join(" and ")} yet.`} Waiting for it…`);
} else {
  console.error(found.error ?? `Could not forward ports ${PORTS.join(" and ")} to the phone.`);
  process.exit(1);
}

/**
 * Keep the cable link up for as long as this runs.
 *
 * `adb reverse` is dropped every time the phone reconnects — a loose cable, the
 * phone switching USB mode, the screen locking on some handsets — and nothing
 * says so. The app on the phone just stops reaching the laptop: requests fail
 * at once, and a screen waiting on one (the fare) sat spinning. So look every
 * few seconds and put it back, and say when it happens.
 */
const LINK_CHECK_MS = 3000;
let wasUp = upAtStart;
setInterval(() => {
  const ok = armed() || (device(adb).serial !== undefined && arm() && armed());
  if (ok && !wasUp) console.log(`\n[phone] Link restored — reload the page on the phone if it shows "No network".\n`);
  if (!ok && wasUp) console.log(`\n[phone] Phone disconnected. Plug it back in; the link comes back by itself.\n`);
  wasUp = ok;
}, LINK_CHECK_MS);

// Everything after `npm run phone --` reaches expo, so `-- --clear` works —
// except --link-only, which is ours.
const passthrough = process.argv.slice(2).filter((a) => a !== "--link-only");

/**
 * Only the link: for when Metro is already running in another terminal, say
 * `npx expo start --web` with the phone opening http://localhost:8081 in
 * Chrome. `npm run phone:link`.
 */
if (linkOnly) {
  console.log("Keeping the link up. On the phone, open http://localhost:8081 in Chrome. Ctrl+C to stop.\n");
} else {
  // With expo-dev-client installed, `expo start` serves the development build —
  // the installed "Fako Ride" app, which draws the real map. Expo Go cannot load
  // MapLibre and shows the sketch; `npm run phone:go` still targets it.
  console.log(
    passthrough.includes("--go")
      ? "Press a in the Expo terminal to open the app in Expo Go (sketch map only).\n"
      : "Press a in the Expo terminal to open the installed development build (real map).\n",
  );
  startExpo();
}

/**
 * Run Expo's CLI entry on this Node directly, rather than shelling out to npx.
 *
 * `spawn(cmd, args, { shell: true })` concatenates instead of escaping, which
 * Node now warns about (DEP0190) and which would mangle any passthrough
 * argument containing a space. expo/bin/cli is plain JS, so there is nothing
 * a shell was needed for.
 */
function startExpo() {
  const cli = join(here, "..", "node_modules", "expo", "bin", "cli");
  const expo = spawn(process.execPath, [cli, "start", ...passthrough], {
    stdio: "inherit",
    env: { ...process.env, REACT_NATIVE_PACKAGER_HOSTNAME: "127.0.0.1" },
  });
  expo.on("exit", (code) => process.exit(code ?? 0));
}
