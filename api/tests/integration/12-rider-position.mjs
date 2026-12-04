/**
 * Her live position, while her taxi is coming.
 *
 *   before a driver has the ride, she has nobody to tell
 *   once he accepts, her phone's position reaches his — and only his
 *   his trip read carries it too, for a screen opened in between
 *   nobody else can send it for her trip, and nonsense is refused
 *   once she is in the car it stops, and the last one is forgotten
 */
import { readFileSync } from "node:fs";

const API = "http://localhost:4000";
const LOG = process.argv[2];
const CHECKPOINT = { lat: 4.1531, lng: 9.2764 };
// Where she walks to while he is coming: the main road, a short way down.
const ROADSIDE = { lat: 4.1519, lng: 9.2771 };

// Ending in 7, always: the fake payment provider fails a number ending 00.
const nonce = `${String(Date.now()).slice(-4)}7`;
const RIDER_PHONE = `+2376794${nonce}`;
const OTHER_PHONE = `+2376795${nonce}`;
const DRIVER_PHONE = `+2376796${nonce}`;
const DRIVER_PLATE = `SW ${nonce} R`;

let pass = 0;
let fail = 0;
const check = (label, cond, detail = "") => {
  if (cond) {
    pass += 1;
    console.log(`  ok    ${label}`);
  } else {
    fail += 1;
    console.log(`  FAIL  ${label}${detail ? `  <- ${detail}` : ""}`);
  }
};

async function call(method, path, { token, body } = {}) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      ...(body ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(process.env.SUITE_IP ? { "x-forwarded-for": process.env.SUITE_IP } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  try {
    return { status: res.status, body: JSON.parse(text), text };
  } catch {
    return { status: res.status, body: { raw: text }, text };
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const codesLogged = (phone) =>
  [...readFileSync(LOG, "utf8").matchAll(/"to":"(\+237\d+)","message":"(\d{6})/g)].filter((m) => m[1] === phone);

async function signIn(phone, role, name) {
  const seen = codesLogged(phone).length;
  await call("POST", "/auth/otp/request", { body: { phone } });
  const until = Date.now() + 5000;
  while (codesLogged(phone).length <= seen && Date.now() < until) await sleep(50);
  const codes = codesLogged(phone);
  if (!codes.length) throw new Error(`no OTP for ${phone}`);
  const v = await call("POST", "/auth/otp/verify", { body: { phone, code: codes[codes.length - 1][2], role, name } });
  if (v.status !== 200) throw new Error(JSON.stringify(v.body));
  return v.body.token;
}

const { io: socketClient } = await import("socket.io-client");
async function connect(token) {
  const s = socketClient(API, { auth: { token }, transports: ["websocket"], reconnection: false });
  await new Promise((resolve) => {
    s.on("connect", resolve);
    s.on("connect_error", resolve);
  });
  return s;
}
/** The next `event` this socket hears within `ms`, or null. */
const next = (s, event, ms = 3000) =>
  new Promise((resolve) => {
    const t = setTimeout(() => {
      s.off(event, on);
      resolve(null);
    }, ms);
    const on = (payload) => {
      clearTimeout(t);
      s.off(event, on);
      resolve(payload);
    };
    s.on(event, on);
  });

// --- setup ------------------------------------------------------------------

const adminToken = await signIn("+237600000099", "RIDER", "Ops Desk");
// Her ride must go to this suite's driver, so the corridor is cleared.
const leftover = await call("GET", "/admin/drivers?status=ACTIVE", { token: adminToken });
for (const d of leftover.body.drivers ?? []) {
  await call("POST", `/admin/drivers/${d.id}/suspend`, { token: adminToken, body: { reason: "Rider position suite needs an empty corridor." } });
}

const driverToken = await signIn(DRIVER_PHONE, "DRIVER", "Ewane Peter");
await call("POST", "/drivers/apply", {
  token: driverToken,
  body: { name: "Ewane Peter", plate: DRIVER_PLATE, cniNumber: `8${nonce}0012` },
});
const queue = await call("GET", "/admin/drivers", { token: adminToken });
const applicant = queue.body.drivers?.find((d) => d.plate === DRIVER_PLATE);
await call("POST", `/admin/drivers/${applicant.id}/verify`, {
  token: adminToken,
  body: { licenceNumber: `S10-${nonce}`, overrideMissingDocuments: true, note: "Test fixture — no documents uploaded." },
});
await call("POST", "/drivers/online", { token: driverToken, body: CHECKPOINT });
const riderToken = await signIn(RIDER_PHONE, "RIDER", "Enanga Grace");
const otherToken = await signIn(OTHER_PHONE, "RIDER", "Tabi Mary");

const booked = await call("POST", "/trips", {
  token: riderToken,
  body: { pickupLat: CHECKPOINT.lat, pickupLng: CHECKPOINT.lng, toZone: "UB", paymentMethod: "CASH" },
});
if (booked.body.status !== "OFFERED") throw new Error(`no taxi: ${JSON.stringify(booked.body)}`);
const tripId = booked.body.id;

// ---------------------------------------------------------------------------
console.log("\n=== before anybody is coming ===");

const early = await call("POST", `/trips/${tripId}/rider-position`, { token: riderToken, body: ROADSIDE });
check("with no driver yet, her position is not taken", early.status === 409 && early.body.error?.code === "not_now", JSON.stringify(early.body));

// ---------------------------------------------------------------------------
console.log("\n=== while he is coming ===");

await call("POST", `/trips/${tripId}/accept`, { token: driverToken });
const driverSocket = await connect(driverToken);
const riderSocket = await connect(riderToken);
const otherSocket = await connect(otherToken);
check("both phones are connected", driverSocket.connected && riderSocket.connected, "a socket did not connect");

const heard = next(driverSocket, "trip:rider_position");
riderSocket.emit("rider:position", { tripId, ...ROADSIDE });
const got = await heard;
check("her phone's position reaches his", got?.tripId === tripId && got?.lat === ROADSIDE.lat && got?.lng === ROADSIDE.lng, JSON.stringify(got));
check("stamped with when it arrived", typeof got?.at === "string" && !Number.isNaN(Date.parse(got.at)), JSON.stringify(got));

const read = await call("GET", `/trips/${tripId}`, { token: driverToken });
check(
  "and his trip read carries it, for a screen opened in between",
  read.body.rider?.riderPosition?.lat === ROADSIDE.lat && read.body.rider?.riderPosition?.lng === ROADSIDE.lng,
  JSON.stringify(read.body.rider),
);
const hersRead = await call("GET", `/trips/${tripId}`, { token: riderToken });
check("her own read does not echo it back", hersRead.body.rider === undefined, JSON.stringify(hersRead.body.rider));

const viaRest = next(driverSocket, "trip:rider_position");
const rest = await call("POST", `/trips/${tripId}/rider-position`, {
  token: riderToken,
  body: { lat: 4.1522, lng: 9.2769, accuracy: 12.4 },
});
const gotRest = await viaRest;
check("with no socket, the fallback gets it to him too", rest.status === 200 && gotRest?.lat === 4.1522 && gotRest?.accuracy === 12, JSON.stringify({ rest: rest.body, gotRest }));

// ---------------------------------------------------------------------------
console.log("\n=== nobody else ===");

const stranger = await call("POST", `/trips/${tripId}/rider-position`, { token: otherToken, body: ROADSIDE });
check("another rider cannot move her dot", stranger.status === 403, JSON.stringify(stranger.body));
const strangerHeard = next(driverSocket, "trip:rider_position", 1200);
otherSocket.emit("rider:position", { tripId, lat: 4.2, lng: 9.3 });
check("not over the socket either", (await strangerHeard) === null);

const nonsense = await call("POST", `/trips/${tripId}/rider-position`, { token: riderToken, body: { lat: 0, lng: 0 } });
check("a phone with no fix (0,0) is refused", nonsense.status === 400, JSON.stringify(nonsense.body));
const notNumbers = await call("POST", `/trips/${tripId}/rider-position`, { token: riderToken, body: { lat: "4.15", lng: 9.27 } });
check("and so is a position that is not numbers", notNumbers.status === 400, JSON.stringify(notNumbers.body));
const afterNonsense = await call("GET", `/trips/${tripId}`, { token: driverToken });
check("neither moved her dot", afterNonsense.body.rider?.riderPosition?.lat === 4.1522, JSON.stringify(afterNonsense.body.rider));

// ---------------------------------------------------------------------------
console.log("\n=== once she is in the car ===");

await call("POST", `/trips/${tripId}/arrived`, { token: driverToken });
const atKerb = await call("POST", `/trips/${tripId}/rider-position`, { token: riderToken, body: ROADSIDE });
check("while he waits at the kerb she can still be found", atKerb.status === 200, JSON.stringify(atKerb.body));

await call("POST", `/trips/${tripId}/start`, { token: driverToken, body: { pin: booked.body.pin } });
const inCar = await call("POST", `/trips/${tripId}/rider-position`, { token: riderToken, body: ROADSIDE });
check("once the ride starts, her position is not taken", inCar.status === 409 && inCar.body.error?.code === "not_now", JSON.stringify(inCar.body));
const afterStart = await call("GET", `/trips/${tripId}`, { token: driverToken });
check("and the last one is forgotten", afterStart.body.rider?.riderPosition === null, JSON.stringify(afterStart.body.rider));
const quietHeard = next(driverSocket, "trip:rider_position", 1200);
riderSocket.emit("rider:position", { tripId, ...ROADSIDE });
check("the socket goes quiet too", (await quietHeard) === null);

await call("POST", `/trips/${tripId}/complete`, { token: driverToken });
driverSocket.close();
riderSocket.close();
otherSocket.close();

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
