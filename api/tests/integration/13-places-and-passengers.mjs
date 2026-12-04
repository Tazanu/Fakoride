/**
 * Home and Work, a ride for somebody else, and the welcome screen's language.
 *
 *   a new account starts in the language chosen before signing in
 *   Home and Work: set, moved, read back with their zone, forgotten
 *   a Home outside Fako is refused; nobody else sees hers
 *   a ride booked for somebody else: the driver is told who, and gets
 *     their number once he accepts; a number that is not one is refused
 *   deleting the account takes her places and her passengers' numbers
 */
import { readFileSync } from "node:fs";

const API = "http://localhost:4000";
const LOG = process.argv[2];
const CHECKPOINT = { lat: 4.1531, lng: 9.2764 };
// Where she walks to while he is coming: the main road, a short way down.
const ROADSIDE = { lat: 4.1519, lng: 9.2771 };

// Ending in 7, always: the fake payment provider fails a number ending 00.
const nonce = `${String(Date.now()).slice(-4)}7`;
const RIDER_PHONE = `+2376797${nonce}`;
const OTHER_PHONE = `+2376798${nonce}`;
const FRENCH_PHONE = `+2376799${nonce}`;
const DRIVER_PHONE = `+2376780${nonce}`;
const DRIVER_PLATE = `SW ${nonce} H`;
const PASSENGER_PHONE = "677123457";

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

async function signIn(phone, role, name, language) {
  const seen = codesLogged(phone).length;
  await call("POST", "/auth/otp/request", { body: { phone } });
  const until = Date.now() + 5000;
  while (codesLogged(phone).length <= seen && Date.now() < until) await sleep(50);
  const codes = codesLogged(phone);
  if (!codes.length) throw new Error(`no OTP for ${phone}`);
  const v = await call("POST", "/auth/otp/verify", { body: { phone, code: codes[codes.length - 1][2], role, name, ...(language ? { language } : {}) } });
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
const leftover = await call("GET", "/admin/drivers?status=ACTIVE", { token: adminToken });
for (const d of leftover.body.drivers ?? []) {
  await call("POST", `/admin/drivers/${d.id}/suspend`, { token: adminToken, body: { reason: "Places suite needs an empty corridor." } });
}
const driverToken = await signIn(DRIVER_PHONE, "DRIVER", "Mbua Joseph");
await call("POST", "/drivers/apply", {
  token: driverToken,
  body: { name: "Mbua Joseph", plate: DRIVER_PLATE, cniNumber: `9${nonce}0021` },
});
const queue = await call("GET", "/admin/drivers", { token: adminToken });
const applicant = queue.body.drivers?.find((d) => d.plate === DRIVER_PLATE);
await call("POST", `/admin/drivers/${applicant.id}/verify`, {
  token: adminToken,
  body: { licenceNumber: `S10-${nonce}`, overrideMissingDocuments: true, note: "Test fixture — no documents uploaded." },
});
await call("POST", "/drivers/online", { token: driverToken, body: CHECKPOINT });

// ---------------------------------------------------------------------------
console.log("\n=== the language picked before signing in ===");

const frenchToken = await signIn(FRENCH_PHONE, "RIDER", "Ewoki Anne", "fr");
const frenchMe = await call("GET", "/auth/me", { token: frenchToken });
check("a new account starts in French when French was picked", frenchMe.body.language === "fr", JSON.stringify(frenchMe.body));
const again = await signIn(FRENCH_PHONE, "RIDER", undefined, "en");
const stillFrench = await call("GET", "/auth/me", { token: again });
check("signing in again does not change an existing account's language", stillFrench.body.language === "fr", JSON.stringify(stillFrench.body));

// ---------------------------------------------------------------------------
console.log("\n=== Home and Work ===");

const riderToken = await signIn(RIDER_PHONE, "RIDER", "Lyonga Ruth");
const otherToken = await signIn(OTHER_PHONE, "RIDER", "Etuge Paul");

const none = await call("GET", "/me/places", { token: riderToken });
check("a new rider has none", none.status === 200 && none.body.places.length === 0, JSON.stringify(none.body));

const home = await call("PUT", "/me/places/home", { token: riderToken, body: { lat: 4.1549, lng: 9.2903 } });
check("she sets Home", home.status === 200 && home.body.place?.kind === "HOME", JSON.stringify(home.body));
check("named from the nearest landmark", typeof home.body.place?.label === "string" && home.body.place.label.length > 2, JSON.stringify(home.body.place));
check("and priced from its zone", typeof home.body.place?.zone?.code === "string", JSON.stringify(home.body.place));

const work = await call("PUT", "/me/places/WORK", { token: riderToken, body: { lat: 4.1601, lng: 9.2851, label: "UB main gate" } });
check("she sets Work in her own words", work.status === 200 && work.body.place?.label === "UB main gate", JSON.stringify(work.body));

const moved = await call("PUT", "/me/places/HOME", { token: riderToken, body: { lat: 4.1531, lng: 9.2764 } });
const both = await call("GET", "/me/places", { token: riderToken });
check(
  "moving Home replaces it rather than adding a second",
  both.body.places?.length === 2 && both.body.places.find((p) => p.kind === "HOME")?.lat === 4.1531,
  JSON.stringify(both.body),
);

const douala = await call("PUT", "/me/places/HOME", { token: riderToken, body: { lat: 4.0511, lng: 9.7679 } });
check("a Home outside Fako is refused", douala.status === 400 && douala.body.error?.code === "outside_service_area", JSON.stringify(douala.body));
const badKind = await call("PUT", "/me/places/SCHOOL", { token: riderToken, body: { lat: 4.15, lng: 9.29 } });
check("only Home and Work exist", badKind.status === 400, JSON.stringify(badKind.body));
const theirs = await call("GET", "/me/places", { token: otherToken });
check("nobody else sees hers", theirs.body.places?.length === 0, JSON.stringify(theirs.body));
const anon = await call("GET", "/me/places");
check("nor anybody signed out", anon.status === 401, String(anon.status));

const forgot = await call("DELETE", "/me/places/work", { token: riderToken });
const afterForget = await call("GET", "/me/places", { token: riderToken });
check("she forgets Work", forgot.status === 200 && afterForget.body.places?.length === 1, JSON.stringify(afterForget.body));

const copy = await call("GET", "/me/export", { token: riderToken });
check("her copy of her data lists her places", copy.body.savedPlaces?.length === 1 && copy.body.savedPlaces[0].kind === "HOME", JSON.stringify(copy.body.savedPlaces));

// ---------------------------------------------------------------------------
console.log("\n=== a ride for somebody else ===");

const badNumber = await call("POST", "/trips", {
  token: riderToken,
  body: { pickupLat: CHECKPOINT.lat, pickupLng: CHECKPOINT.lng, toZone: "UB", paymentMethod: "CASH", passenger: { name: "Mama Lyonga", phone: "12345" } },
});
check("a passenger number that is not one is refused", badNumber.status === 400 && badNumber.body.error?.code === "bad_passenger_phone", JSON.stringify(badNumber.body));

const driverSocket = await connect(driverToken);
const offered = next(driverSocket, "trip:offer", 5000);
const booked = await call("POST", "/trips", {
  token: riderToken,
  body: {
    pickupLat: CHECKPOINT.lat,
    pickupLng: CHECKPOINT.lng,
    toZone: "UB",
    paymentMethod: "CASH",
    passenger: { name: "Mama Lyonga Grace", phone: PASSENGER_PHONE },
  },
});
check("she books it", booked.body.status === "OFFERED", JSON.stringify(booked.body));
const offer = await offered;
check("his offer says who he is collecting, first name only", offer?.passengerName === "Mama", JSON.stringify(offer));

const hersBefore = await call("GET", `/trips/${booked.body.id}`, { token: riderToken });
check("she sees who it is for", hersBefore.body.passenger?.name === "Mama Lyonga Grace", JSON.stringify(hersBefore.body.passenger));

await call("POST", `/trips/${booked.body.id}/accept`, { token: driverToken });
const his = await call("GET", `/trips/${booked.body.id}`, { token: driverToken });
check(
  "once he accepts he has their name and number, in the one shape",
  his.body.passenger?.name === "Mama Lyonga Grace" && his.body.passenger?.phone === `+237${PASSENGER_PHONE}`,
  JSON.stringify(his.body.passenger),
);
await call("POST", `/trips/${booked.body.id}/arrived`, { token: driverToken });
await call("POST", `/trips/${booked.body.id}/start`, { token: driverToken, body: { pin: booked.body.pin } });
await call("POST", `/trips/${booked.body.id}/complete`, { token: driverToken });
driverSocket.close();

// ---------------------------------------------------------------------------
console.log("\n=== leaving ===");

const gone = await call("DELETE", "/me", { token: riderToken, body: { confirm: "DELETE" } });
check("she deletes her account", gone.status === 200, JSON.stringify(gone.body));
const ownersLeft = await call("GET", `/trips/${booked.body.id}`, { token: driverToken });
check(
  "her passenger's name and number go with it",
  ownersLeft.body.passenger === null || ownersLeft.body.passenger === undefined,
  JSON.stringify(ownersLeft.body.passenger),
);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
