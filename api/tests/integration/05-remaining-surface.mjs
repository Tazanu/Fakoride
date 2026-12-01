/**
 * The endpoints the first four suites never touched.
 *
 * Written before starting the apps, because "the backend is done" is a claim
 * about endpoints nobody has called yet as much as about the ones we walked.
 * Three of these — resolve, zones, search — are the first three calls the rider
 * home screen makes, and nothing had ever exercised them.
 */
import { readFileSync } from "node:fs";
import { execSync } from "node:child_process";

const API = "http://localhost:4000";
const LOG = process.argv[2];
const CHECKPOINT = { lat: 4.1531, lng: 9.2764 };
/** Between Checkpoint and Molyko, so resolution has to actually choose. */
const SOMEWHERE = { lat: 4.1543, lng: 9.2752 };

// Ending in 7, always. The fake payment provider fails a number ending 00 and
// leaves one ending 11 pending forever; when this came straight off the clock,
// about two runs in a hundred drew one and a dozen money checks failed for no
// reason in the code.
const nonce = `${String(Date.now()).slice(-4)}7`;
const DRIVER_PHONE = `+2376733${nonce}`;
const DRIVER_PLATE = `SW ${nonce} R`;
const REJECT_PHONE = `+2376744${nonce}`;
const REJECT_PLATE = `SW ${nonce} J`;
const RIDER_PHONE = `+2376755${nonce}`;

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
      // Each suite arrives from its own address, as separate people would.
      ...(process.env.SUITE_IP ? { "x-forwarded-for": process.env.SUITE_IP } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  try {
    return { status: res.status, body: JSON.parse(text) };
  } catch {
    return { status: res.status, body: { raw: text } };
  }
}

function otpFromLog(phone) {
  const log = readFileSync(LOG, "utf8");
  const m = [...log.matchAll(/"to":"(\+237\d+)","message":"(\d{6})/g)].filter((x) => x[1] === phone);
  if (!m.length) throw new Error(`no OTP for ${phone}`);
  return m[m.length - 1][2];
}
/** How many codes the server has logged for this number so far. */
const codesLogged = (phone) =>
  [...readFileSync(LOG, "utf8").matchAll(/"to":"(\+237\d+)","message":"(\d{6})/g)].filter((m) => m[1] === phone).length;

/**
 * Ask for a code and wait until the server has logged it.
 *
 * This used to sleep 250 ms and hope. The log line lands a moment after the
 * response, and on a slow machine the moment is longer than that — the suite
 * then threw "no OTP" and died without a summary line.
 */
async function requestCode(phone) {
  const seen = codesLogged(phone);
  await call("POST", "/auth/otp/request", { body: { phone } });
  const until = Date.now() + 5000;
  while (codesLogged(phone) <= seen && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
}


async function signIn(phone, role, name) {
  await requestCode(phone);
  const v = await call("POST", "/auth/otp/verify", { body: { phone, code: otpFromLog(phone), role, name } });
  if (v.status !== 200) throw new Error(JSON.stringify(v.body));
  return v.body.token;
}

/**
 * The database the API under test is actually using.
 *
 * These helpers used to hardcode `fako_ride`. That is right until somebody
 * points the suite at a second database to avoid destroying their dev data —
 * and then every SQL assertion silently queries the wrong one and fails,
 * which reads exactly like a pile of real bugs. Follow DATABASE_URL.
 */
const DB = (process.env.DATABASE_URL ?? "").split("/").pop()?.split("?")[0] || "fako_ride";

const sql = (q) =>
  execSync(`docker exec fako-postgres psql -U fako -d ${DB} -tAc "${q.replace(/"/g, '\\"')}"`, {
    encoding: "utf8",
  }).trim();

/** The numbered Redis database the API under test is using — the runner gives it its own. */
const REDIS_DB = new URL(process.env.REDIS_URL ?? "redis://localhost:6379").pathname.slice(1) || "0";
const redisCmd = (...args) =>
  execSync(`docker exec fako-redis redis-cli -n ${REDIS_DB} ${args.join(" ")}`, { encoding: "utf8" }).trim();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- setup ------------------------------------------------------------------

const adminToken = await signIn("+237600000099", "RIDER", "Ops Desk");
const riderToken = await signIn(RIDER_PHONE, "RIDER", "Ayuk");

// Clear the road so dispatch has exactly one bike to choose from.
const leftover = await call("GET", "/admin/drivers?status=ACTIVE", { token: adminToken });
for (const d of leftover.body.drivers ?? []) {
  await call("POST", `/admin/drivers/${d.id}/suspend`, { token: adminToken, body: { reason: "Clearing the road." } });
}

const driverToken = await signIn(DRIVER_PHONE, "DRIVER", "Ernest Njie");
await call("POST", "/drivers/apply", {
  token: driverToken,
  body: { name: "Ernest Njie", plate: DRIVER_PLATE, cniNumber: `7${nonce}0001`, homeZone: "MOLYKO" },
});
const pending = await call("GET", "/admin/drivers", { token: adminToken });
const driver = pending.body.drivers.find((d) => d.plate === DRIVER_PLATE);
await call("POST", `/admin/drivers/${driver.id}/verify`, { token: adminToken, body: { licenceNumber: `S10-${nonce}`, overrideMissingDocuments: true, note: "Test fixture — no documents uploaded." } });
await call("POST", "/drivers/online", { token: driverToken, body: CHECKPOINT });

console.log("\n=== the gazetteer, which the rider home screen opens with ===");
const zones = await call("GET", "/geo/zones");
check("every zone is served, without signing in", zones.body.zones?.length === 20, JSON.stringify(zones.body.zones?.length));
const checkpoint = zones.body.zones?.find((z) => z.code === "CHECKPOINT");
check("a zone carries its centroid and elevation", checkpoint?.centroid?.lat === 4.1531 && checkpoint?.elevationM === 470, JSON.stringify(checkpoint?.elevationM));
check("and the landmarks people actually name", checkpoint?.landmarks?.some((l) => l.name === "Checkpoint"), JSON.stringify(checkpoint?.landmarks?.map((l) => l.name)));
check("with the aliases they use out loud", checkpoint?.landmarks?.find((l) => l.name === "Checkpoint")?.aliases?.includes("CP"), JSON.stringify(checkpoint?.landmarks?.[0]?.aliases));

console.log("\n=== where am I ===");
const resolved = await call("GET", `/geo/resolve?lat=${CHECKPOINT.lat}&lng=${CHECKPOINT.lng}`);
check("a GPS fix becomes a zone", resolved.body.zone?.code === "CHECKPOINT", JSON.stringify(resolved.body.zone));
check("and a label a bendskin driver would understand", resolved.body.label?.includes("Checkpoint"), JSON.stringify(resolved.body.label));
check("with the nearest place named and measured", resolved.body.nearestLandmark?.name === "Checkpoint" && typeof resolved.body.nearestLandmark?.distanceKm === "number", JSON.stringify(resolved.body.nearestLandmark));

const between = await call("GET", `/geo/resolve?lat=${SOMEWHERE.lat}&lng=${SOMEWHERE.lng}`);
check("a point between two zones still resolves to one", Boolean(between.body.zone?.code), JSON.stringify(between.body.zone));

const badPoint = await call("GET", "/geo/resolve?lat=notanumber&lng=9.2");
check("a malformed fix is rejected, not guessed at", badPoint.status === 400, JSON.stringify(badPoint.status));

console.log("\n=== searching for a place ===");
const byName = await call("GET", "/geo/search?q=check");
check("a partial name finds it", byName.body.results?.some((r) => r.name === "Checkpoint"), JSON.stringify(byName.body.results?.map((r) => r.name)));
check("and says which zone it is in", byName.body.results?.[0]?.zone && byName.body.results?.[0]?.lat, JSON.stringify(byName.body.results?.[0]));

const byAlias = await call("GET", "/geo/search?q=CP");
check("an alias finds it too — 'CP' has to find Checkpoint", byAlias.body.results?.some((r) => r.name === "Checkpoint"), JSON.stringify(byAlias.body.results?.map((r) => r.name)));

const tooShort = await call("GET", "/geo/search?q=c");
check("one letter searches nothing, rather than everything", Array.isArray(tooShort.body.results) && tooShort.body.results.length === 0, JSON.stringify(tooShort.body.results?.length));

const noMatch = await call("GET", "/geo/search?q=zzzznowhere");
check("a miss is an empty list, not an error", noMatch.status === 200 && noMatch.body.results?.length === 0);

console.log("\n=== quoting a fare before anything is booked ===");
const quoteByZone = await call("GET", "/fares/quote?fromZone=CHECKPOINT&toZone=UB", { token: riderToken });
check("a zone pair quotes the seeded fare", quoteByZone.body.priceXaf === 250, JSON.stringify(quoteByZone.body));
check("and the mobile price is 15 less", quoteByZone.body.mobilePriceXaf === 235, JSON.stringify(quoteByZone.body.mobilePriceXaf));
check("saying whether the table or the formula priced it", ["FIELD", "FORMULA"].includes(quoteByZone.body.source), JSON.stringify(quoteByZone.body.source));

const quoteByPoint = await call("GET", `/fares/quote?fromLat=${CHECKPOINT.lat}&fromLng=${CHECKPOINT.lng}&toZone=UB`, { token: riderToken });
check("a GPS point quotes the same fare as the zone does", quoteByPoint.body.priceXaf === quoteByZone.body.priceXaf, JSON.stringify(quoteByPoint.body.priceXaf));

const uphill = await call("GET", "/fares/quote?fromZone=MOLYKO&toZone=GREAT_SOPPO", { token: riderToken });
const downhill = await call("GET", "/fares/quote?fromZone=GREAT_SOPPO&toZone=MOLYKO", { token: riderToken });
check("the mountain is priced directionally — uphill costs more", uphill.body.priceXaf > downhill.body.priceXaf, `up ${uphill.body.priceXaf} vs down ${downhill.body.priceXaf}`);
check("and the uphill leg is flagged as a hill fare", uphill.body.hillFare === true, JSON.stringify(uphill.body.hillFare));

const sameZone = await call("GET", "/fares/quote?fromZone=UB&toZone=UB", { token: riderToken });
check("a trip to where you already are is refused", sameZone.status === 400 && sameZone.body.error.code === "same_zone", JSON.stringify(sameZone.body));

const unknownZone = await call("GET", "/fares/quote?fromZone=CHECKPOINT&toZone=NOWHERE", { token: riderToken });
check("an unknown drop-off is a 404, not a guess", unknownZone.status === 404, JSON.stringify(unknownZone.status));

// A stop on the way: Malingo Junction, between Molyko and Mile 17.
const MALINGO = "4.1553,9.2706";
const direct = await call("GET", "/fares/quote?fromZone=MOLYKO&toZone=MILE17", { token: riderToken });
const viaStop = await call("GET", `/fares/quote?fromZone=MOLYKO&toZone=MILE17&stops=${MALINGO}`, { token: riderToken });
check("a stop on the way is priced, and never below the direct fare", viaStop.status === 200 && viaStop.body.stops === 1 && viaStop.body.priceXaf >= direct.body.priceXaf, `direct ${direct.body.priceXaf} via ${JSON.stringify(viaStop.body)}`);
const threeStops = await call("GET", `/fares/quote?fromZone=MOLYKO&toZone=MILE17&stops=${MALINGO};${MALINGO};${MALINGO}`, { token: riderToken });
check("three stops are refused — two is the most", threeStops.status === 400 && threeStops.body.error?.code === "too_many_stops", JSON.stringify(threeStops.body));

const anonQuote = await call("GET", "/fares/quote?fromZone=CHECKPOINT&toZone=UB");
check("quoting needs an account", anonQuote.status === 401, JSON.stringify(anonQuote.status));

console.log("\n=== the driver's own record ===");
const patched = await call("PATCH", "/drivers/me", {
  token: driverToken,
  body: { hasSpareHelmet: true, gender: "WOMAN", homeZone: "MILE17" },
});
check("he can correct what he carries and where he is based", patched.body.hasSpareHelmet === true && patched.body.gender === "WOMAN", JSON.stringify(patched.body));

const patchedZone = sql(`SELECT z.code FROM "Driver" d JOIN "Zone" z ON z.id=d."homeZoneId" WHERE d.id='${driver.id}'`);
check("the home zone actually moved", patchedZone === "MILE17", patchedZone);

const badZone = await call("PATCH", "/drivers/me", { token: driverToken, body: { homeZone: "ATLANTIS" } });
check("an unknown zone is refused", badZone.status === 404, JSON.stringify(badZone.status));

const plateAttempt = await call("PATCH", "/drivers/me", { token: driverToken, body: { plate: "FAKE 0000" } });
const plateNow = sql(`SELECT plate FROM "Driver" WHERE id='${driver.id}'`);
check("he cannot rewrite his own plate — that is ops' job", plateNow === DRIVER_PLATE, `${plateNow} (status ${plateAttempt.status})`);

const earnings = await call("GET", "/drivers/me/earnings?days=7", { token: driverToken });
check("the rolling earnings window answers", earnings.status === 200 && typeof earnings.body.earnedXaf === "number", JSON.stringify(earnings.body).slice(0, 120));
check("and carries the day's fee alongside the trips", Array.isArray(earnings.body.accessFees) && Array.isArray(earnings.body.trips), JSON.stringify(earnings.body.accessFees));

console.log("\n=== the position fallback, for when the socket is down ===");
/**
 * The dispatch key follows the vehicle, not a guess.
 *
 * These read `drivers:online:MOTO` before the taxi pivot made CAR the
 * default, so they were looking in an empty set: one failed, and the one
 * after it passed vacuously — zero equals zero whether or not suspension
 * clears Redis at all. A test that cannot fail is worse than one that does.
 */
const geoKey = `drivers:online:${sql(`SELECT "vehicleType" FROM "Driver" WHERE id='${driver.id}'`)}`;
const before = redisCmd("GEOPOS", geoKey, driver.id);
const moved = await call("POST", "/drivers/position", { token: driverToken, body: { lat: 4.1600, lng: 9.2800 } });
check("a REST position ping is accepted", moved.body.ok === true, JSON.stringify(moved.body));
const after = redisCmd("GEOPOS", geoKey, driver.id);
check("and actually moves him", after !== before, `${before} -> ${after}`);

const seenAt = sql(`SELECT "lastSeenAt" IS NOT NULL FROM "Driver" WHERE id='${driver.id}'`);
check("it also marks him as recently seen", seenAt === "t", seenAt);

console.log("\n=== asking the provider again about one payment ===");
await call("POST", "/drivers/position", { token: driverToken, body: CHECKPOINT });
const trip = await call("POST", "/trips", {
  token: riderToken,
  body: { pickupLat: CHECKPOINT.lat, pickupLng: CHECKPOINT.lng, toZone: "UB", paymentMethod: "MOMO" },
});
check("a trip is offered to the one bike on the road", trip.body.status === "OFFERED", JSON.stringify(trip.body.status));
await call("POST", `/trips/${trip.body.id}/accept`, { token: driverToken });
await call("POST", `/trips/${trip.body.id}/start`, { token: driverToken, body: { pin: trip.body.pin } });
const completed = await call("POST", `/trips/${trip.body.id}/complete`, { token: driverToken });
const paymentId = completed.body.payment?.id;
check("completing starts a charge", Boolean(paymentId), JSON.stringify(completed.body.payment));

await sleep(600);
const refreshed = await call("POST", `/admin/payments/${paymentId}/refresh`, { token: adminToken });
check("ops can ask the provider again on demand", refreshed.status === 200, JSON.stringify(refreshed.body));
check("and is told what the provider actually said", ["SUCCESSFUL", "PENDING", "FAILED", "EXPIRED"].includes(refreshed.body.providerSaid), JSON.stringify(refreshed.body));

const unknownPayment = await call("POST", "/admin/payments/does-not-exist/refresh", { token: adminToken });
check("refreshing a payment that does not exist is a 404", unknownPayment.status === 404, JSON.stringify(unknownPayment.status));

console.log("\n=== the morning sweep ===");
const sweep = await call("POST", "/admin/access-fees/collect", { token: adminToken });
check("the sweep runs", sweep.status === 200 && typeof sweep.body.attempted === "number", JSON.stringify(sweep.body));
check(
  "and leaves today alone — he is still out working, and pays tomorrow",
  sweep.body.attempted === 0,
  JSON.stringify(sweep.body),
);
const todayStillUnpaid = sql(
  `SELECT paid FROM "AccessFeeCharge" WHERE "driverId"='${driver.id}' ORDER BY "serviceDate" DESC LIMIT 1`,
);
check("today's fee is still outstanding, as designed", todayStillUnpaid === "f", todayStillUnpaid);

console.log("\n=== going offline ===");
const offline = await call("POST", "/drivers/offline", { token: driverToken });
check("he can take himself off the road", offline.body.online === false, JSON.stringify(offline.body));

const gone = redisCmd("ZSCORE", geoKey, driver.id);
check("which clears him from the dispatch geo set", gone === "", `zscore='${gone}'`);

const dbOffline = sql(`SELECT online FROM "Driver" WHERE id='${driver.id}'`);
check("and from Postgres too", dbOffline === "f", dbOffline);

const noBikes = await call("POST", "/trips", {
  token: riderToken,
  body: { pickupLat: CHECKPOINT.lat, pickupLng: CHECKPOINT.lng, toZone: "UB" },
});
check("with nobody on the road a rider is told honestly", noBikes.body.status === "NO_DRIVER_FOUND", JSON.stringify(noBikes.body.status));

console.log("\n=== turning an applicant down ===");
const rejectToken = await signIn(REJECT_PHONE, "DRIVER", "Ndip Arrey");
await call("POST", "/drivers/apply", {
  token: rejectToken,
  body: { name: "Ndip Arrey", plate: REJECT_PLATE, cniNumber: `8${nonce}0002` },
});
const queue = await call("GET", "/admin/drivers", { token: adminToken });
const applicant = queue.body.drivers.find((d) => d.plate === REJECT_PLATE);
check("he is waiting in the queue", Boolean(applicant), JSON.stringify(queue.body.waiting));

const noReason = await call("POST", `/admin/drivers/${applicant.id}/reject`, { token: adminToken, body: {} });
check("rejecting without a reason is refused", noReason.status === 400, JSON.stringify(noReason.status));

const rejected = await call("POST", `/admin/drivers/${applicant.id}/reject`, {
  token: adminToken,
  body: { reason: "The plate on the bike does not match the papers." },
});
check("with a reason it goes through", rejected.body.status === "REJECTED", JSON.stringify(rejected.body));

const stillBlocked = await call("POST", "/drivers/online", { token: rejectToken, body: CHECKPOINT });
check("and he cannot go online", stillBlocked.status === 403, JSON.stringify(stillBlocked.status));

const record = await call("GET", `/admin/drivers/${applicant.id}`, { token: adminToken });
check("the reason is kept, in words a person can read back to him", record.body.history?.[0]?.note?.includes("does not match"), JSON.stringify(record.body.history?.[0]));

// Kept, and until now never shown to him: his app had nothing to read it from.
const hisView = await call("GET", "/auth/me", { token: rejectToken });
check("and he is told it himself, in the app", hisView.body.driver?.status === "REJECTED" && hisView.body.driver?.statusReason?.includes("does not match"), JSON.stringify(hisView.body.driver));

console.log("\n=== help ===");
const help = await call("GET", "/support");
check("anybody can find out how to reach a person, signed in or not", help.status === 200, JSON.stringify(help.status));
check("the number comes back as digits a phone can dial", help.body.phone === "+237677000007", JSON.stringify(help.body));
check("WhatsApp falls back to the same number", help.body.whatsapp === "+237677000007", JSON.stringify(help.body));
check("and there is always an email address", typeof help.body.email === "string" && help.body.email.includes("@"), JSON.stringify(help.body));

console.log("\n=== ID photos, kept in the database ===");
/*
 * Until now no suite uploaded anything: every driver was verified with the
 * missing-documents override, so the path that stores an ID card had never run
 * end to end. The runner starts the API with DOCUMENT_STORE=postgres — what
 * production uses — so these bytes go into StoredFile, not onto a disk.
 */
const upload = async (path, token, bytes, type = "image/jpeg", method = "PUT") => {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { "content-type": type, authorization: `Bearer ${token}` },
    body: bytes,
  });
  const text = await res.text();
  try {
    return { status: res.status, body: JSON.parse(text) };
  } catch {
    return { status: res.status, body: { raw: text } };
  }
};
const fetchBytes = async (path, token) => {
  const res = await fetch(`${API}${path}`, { headers: { authorization: `Bearer ${token}` } });
  return { status: res.status, headers: res.headers, bytes: Buffer.from(await res.arrayBuffer()) };
};
/** A JPEG as far as anybody sniffing the first bytes can tell, and unique to this run. */
const jpeg = (tag) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(`fako-${tag}-${nonce}-`.repeat(20)), Buffer.from([0xff, 0xd9])]);
const png = (tag) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(`fako-${tag}-${nonce}-`.repeat(20))]);

const DOC_PHONE = `+2376777${String(nonce).slice(0, 4)}3`;
const DOC_PLATE = `SW ${String(nonce).slice(-3)} DC`;
const docToken = await signIn(DOC_PHONE, "DRIVER", "Ewane Mbua");
await call("POST", "/drivers/apply", {
  token: docToken,
  body: { name: "Ewane Mbua", plate: DOC_PLATE, cniNumber: `9${nonce}0003`, homeZone: "MOLYKO" },
});
const docQueue = await call("GET", "/admin/drivers", { token: adminToken });
const docDriver = docQueue.body.drivers.find((d) => d.plate === DOC_PLATE);

const idCard = jpeg("id");
const sent = await upload("/drivers/me/documents/NATIONAL_ID", docToken, idCard);
check("a driver can send a photo of his ID card", sent.status === 201 && sent.body.uploaded === true, JSON.stringify(sent.body));

const docKey = sql(`SELECT key FROM "DriverDocument" WHERE "driverId"='${docDriver.id}' AND kind='NATIONAL_ID'`);
const inDb = sql(`SELECT "byteSize" FROM "StoredFile" WHERE key='${docKey}'`);
check("the bytes are in the database, not on a disk", inDb === String(idCard.length), `${inDb} vs ${idCard.length}`);

const script = Buffer.from("<script>alert(1)</script>".repeat(4));
const disguised = await upload("/drivers/me/documents/VEHICLE_REGISTRATION", docToken, script, "image/jpeg");
check("a file that only claims to be a JPEG is refused", disguised.status === 415 && disguised.body.error?.code === "not_an_image", JSON.stringify(disguised.body));

const opsView = await fetchBytes(`/admin/drivers/${docDriver.id}/documents/NATIONAL_ID`, adminToken);
check("ops gets back exactly the bytes he sent", opsView.status === 200 && opsView.bytes.equals(idCard), `${opsView.status} ${opsView.bytes.length}B`);
check("and it is never cached", /no-store/.test(opsView.headers.get("cache-control") ?? ""), opsView.headers.get("cache-control"));

const selfView = await fetchBytes(`/admin/drivers/${docDriver.id}/documents/NATIONAL_ID`, docToken);
check("the driver himself cannot use the ops route", selfView.status === 403, String(selfView.status));

const reshot = png("id-again");
await upload("/drivers/me/documents/NATIONAL_ID", docToken, reshot, "image/png");
const oldGone = sql(`SELECT count(*) FROM "StoredFile" WHERE key='${docKey}'`);
check("a reshoot replaces the old photo rather than piling up", oldGone === "0", oldGone);
const reshotView = await fetchBytes(`/admin/drivers/${docDriver.id}/documents/NATIONAL_ID`, adminToken);
check("and ops now sees the new one", reshotView.bytes.equals(reshot) && reshotView.headers.get("content-type") === "image/png", reshotView.headers.get("content-type"));

console.log("\n=== a rider's face, same store ===");
const face = jpeg("face");
const faceSent = await upload("/me/photo", docToken, face);
check("a photo of yourself is accepted", faceSent.status === 200 || faceSent.status === 201, JSON.stringify(faceSent.body));
const faceKey = sql(`SELECT "photoKey" FROM "User" WHERE phone='${DOC_PHONE}'`);
check("and kept in the database too", sql(`SELECT count(*) FROM "StoredFile" WHERE key='${faceKey}'`) === "1", faceKey);
const faceBack = await fetchBytes("/me/photo", docToken);
check("you get your own photo back unchanged", faceBack.status === 200 && faceBack.bytes.equals(face), `${faceBack.status} ${faceBack.bytes.length}B`);
const faceGone = await call("DELETE", "/me/photo", { token: docToken });
check("removing it is allowed", faceGone.status === 200 || faceGone.status === 204, String(faceGone.status));
check("and the bytes are actually deleted, not just unlinked", sql(`SELECT count(*) FROM "StoredFile" WHERE key='${faceKey}'`) === "0");

console.log("\n=== guessing a login code ===");
/*
 * Asking for codes was always limited. Answering was not: a million codes and
 * nothing counting the misses. Five attempts at a code, then it is gone — and
 * the attempts are counted before they are compared, so a burst sent all at
 * once cannot slip the right one in before the first miss burns it.
 */
const GUESSED = `+2376790${String(nonce).slice(0, 4)}7`;
await requestCode(GUESSED);
const realCode = otpFromLog(GUESSED);
const wrongOnes = Array.from({ length: 5 }, (_, i) => String((Number(realCode) + i + 1) % 1_000_000).padStart(6, "0"));

const answers = [];
for (const code of wrongOnes) answers.push(await call("POST", "/auth/otp/verify", { body: { phone: GUESSED, code } }));
check("the first four misses are just wrong", answers.slice(0, 4).every((a) => a.body.error?.code === "wrong_code"), JSON.stringify(answers.map((a) => a.body.error?.code)));
check("the fifth burns the code", answers[4].status === 429 && answers[4].body.error?.code === "too_many_attempts", JSON.stringify(answers[4].body));

const tooLate = await call("POST", "/auth/otp/verify", { body: { phone: GUESSED, code: realCode } });
check("after that even the right code is refused", tooLate.status === 400 && !tooLate.body.token, JSON.stringify(tooLate.body));

// A burst: forty at once, the right code among them near the end.
await requestCode(GUESSED);
const burstCode = otpFromLog(GUESSED);
const burst = Array.from({ length: 40 }, (_, i) =>
  i === 35 ? burstCode : String((Number(burstCode) + i + 1) % 1_000_000).padStart(6, "0"),
);
const burstAnswers = await Promise.all(burst.map((code) => call("POST", "/auth/otp/verify", { body: { phone: GUESSED, code } })));
const looked = burstAnswers.filter((a) => a.body.token || a.body.error?.code === "wrong_code").length;
check("of forty guesses sent at once, at most five are ever compared", looked <= 5, `${looked} compared`);

// And a person who mistypes once still gets in.
await requestCode(GUESSED);
const honest = otpFromLog(GUESSED);
await call("POST", "/auth/otp/verify", { body: { phone: GUESSED, code: String((Number(honest) + 1) % 1_000_000).padStart(6, "0") } });
const second = await call("POST", "/auth/otp/verify", { body: { phone: GUESSED, code: honest } });
check("one typo and then the right code still signs in", Boolean(second.body.token), JSON.stringify(second.body));

console.log("\n=== signing out, and meaning it ===");
/*
 * "Sign out" used to delete the token from the phone and nothing else: a copy
 * of it — a stolen phone, a log line — kept working for thirty days. Now the
 * session ends on the server, and its live connection closes with it.
 */
const { io: socketClient } = await import("socket.io-client");
/** Opens a live connection with a token; resolves once the server has said yes or no. */
const openSocket = (token) =>
  new Promise((resolve) => {
    const sock = socketClient(API, { auth: { token }, transports: ["websocket"], reconnection: false });
    sock.on("connect", () => resolve({ sock, ok: true }));
    sock.on("connect_error", (err) => resolve({ sock, ok: false, reason: err.message }));
  });
const closedByServer = (sock) =>
  new Promise((resolve) => {
    if (!sock.connected) return resolve("already closed");
    const t = setTimeout(() => resolve(null), 3000);
    sock.on("disconnect", (reason) => {
      clearTimeout(t);
      resolve(reason);
    });
  });

const SESSION_PHONE = `+2376822${String(nonce).slice(0, 4)}1`;
const phoneA = await signIn(SESSION_PHONE, "RIDER", "Session Rider");
const phoneB = await signIn(SESSION_PHONE, "RIDER", "Session Rider");
check("one account can be signed in on two phones", (await call("GET", "/auth/me", { token: phoneA })).status === 200 && (await call("GET", "/auth/me", { token: phoneB })).status === 200);

const liveA = await openSocket(phoneA);
check("each with its own live connection", liveA.ok, liveA.reason);
const aClosing = closedByServer(liveA.sock);

const out = await call("POST", "/auth/sign-out", { token: phoneA });
check("signing out is accepted", out.status === 204, String(out.status));
const afterOut = await call("GET", "/auth/me", { token: phoneA });
check("and that token is now refused everywhere, not just forgotten on the phone", afterOut.status === 401 && afterOut.body.error?.code === "signed_out", JSON.stringify(afterOut.body));
check("its live connection is closed by the server", (await aClosing) === "io server disconnect");
check("the other phone is untouched", (await call("GET", "/auth/me", { token: phoneB })).status === 200);
const reopenA = await openSocket(phoneA);
check("a signed-out token cannot open a new live connection", !reopenA.ok, reopenA.reason);
reopenA.sock.close();

console.log("\n=== the stolen phone ===");
const stolen = phoneB;
const inHand = await signIn(SESSION_PHONE, "RIDER", "Session Rider");
await call("PUT", "/me/push-token", { token: stolen, body: { token: `ExponentPushToken[stolen-${nonce}]` } });
const liveStolen = await openSocket(stolen);
const stolenClosing = closedByServer(liveStolen.sock);

const everywhere = await call("POST", "/auth/sign-out-everywhere", { token: inHand });
check("the owner can sign out every phone at once", everywhere.status === 200 && typeof everywhere.body.token === "string", JSON.stringify(everywhere.body).slice(0, 80));
check("the stolen phone is refused", (await call("GET", "/auth/me", { token: stolen })).body.error?.code === "signed_out");
check("its live connection is closed", (await stolenClosing) === "io server disconnect");
check("it stops receiving the owner's rides", sql(`SELECT coalesce("pushToken", 'none') FROM "User" WHERE phone='${SESSION_PHONE}'`) === "none");
check("the token the owner used to ask is ended too", (await call("GET", "/auth/me", { token: inHand })).status === 401);
const fresh = everywhere.body.token;
check("but the fresh one handed back works, so recovering costs no SMS", (await call("GET", "/auth/me", { token: fresh })).status === 200);
const liveFresh = await openSocket(fresh);
check("and can open a live connection", liveFresh.ok, liveFresh.reason);
liveFresh.sock.close();

console.log("\n=== signing out on an old phone ===");
const oldPhone = await signIn(SESSION_PHONE, "RIDER", "Session Rider");
const newPhone = await signIn(SESSION_PHONE, "RIDER", "Session Rider");
await call("PUT", "/me/push-token", { token: oldPhone, body: { token: `ExponentPushToken[old-${nonce}]` } });
await call("PUT", "/me/push-token", { token: newPhone, body: { token: `ExponentPushToken[new-${nonce}]` } });
await call("POST", "/auth/sign-out", { token: oldPhone, body: { pushToken: `ExponentPushToken[old-${nonce}]` } });
check("does not silence the phone that replaced it", sql(`SELECT "pushToken" FROM "User" WHERE phone='${SESSION_PHONE}'`) === `ExponentPushToken[new-${nonce}]`);
await call("POST", "/auth/sign-out", { token: newPhone, body: { pushToken: `ExponentPushToken[new-${nonce}]` } });
check("while signing out on the registered phone forgets it", sql(`SELECT coalesce("pushToken", 'none') FROM "User" WHERE phone='${SESSION_PHONE}'`) === "none");

console.log("\n=== how often anybody may ask ===");
/*
 * Each check arrives from an address of its own, so it measures one limit and
 * nothing else. The numbers are the production defaults.
 */
const hit = async (path, ip, { method = "GET", token, body } = {}) => {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      "x-forwarded-for": ip,
      ...(body ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  await res.arrayBuffer();
  return res;
};
/** Sends n requests, a few at a time, and returns their statuses in order. */
async function many(n, send) {
  const statuses = [];
  for (let i = 0; i < n; i += 25) {
    const batch = await Promise.all(Array.from({ length: Math.min(25, n - i) }, (_, j) => send(i + j)));
    statuses.push(...batch.map((r) => r.status));
  }
  return statuses;
}
const runIp = (n) => `10.9.${Number(nonce) % 250}.${n}`;
/**
 * The windows are fixed — every minute, every hour, on the clock. A burst that
 * straddles a boundary would see its count reset halfway and pass or fail on
 * luck, so each one waits for a clear stretch first.
 */
async function clearOfBoundary(windowSeconds, needSeconds = 15) {
  const ms = windowSeconds * 1000;
  const left = ms - (Date.now() % ms);
  if (left < needSeconds * 1000) await new Promise((r) => setTimeout(r, left + 250));
}

// Everything, from one address: 300 a minute.
await clearOfBoundary(60);
const flood = await many(301, () => hit("/geo/zones", runIp(1)));
check("one address gets 300 requests a minute", flood.slice(0, 300).every((s) => s === 200), JSON.stringify(flood.slice(0, 300).filter((s) => s !== 200).slice(0, 3)));
check("and the 301st is told to wait", flood[300] === 429, String(flood[300]));
const waited = await hit("/geo/zones", runIp(1));
check("with how long to wait", Number(waited.headers.get("retry-after")) > 0 && Number(waited.headers.get("retry-after")) <= 60, waited.headers.get("retry-after"));
check("while a different address is not affected", (await hit("/geo/zones", runIp(2))).status === 200);

// Render's health check is never limited.
const health = await many(320, () => hit("/health", runIp(3)));
check("the health check is never limited", health.every((s) => s === 200), JSON.stringify([...new Set(health)]));

// Sign-in codes cost an SMS each: 60 an hour from one address, whatever the numbers.
await clearOfBoundary(3600);
const codes = await many(61, (i) => hit("/auth/otp/request", runIp(4), { method: "POST", body: { phone: `6990${String(nonce).slice(0, 2)}${String(i).padStart(3, "0")}` } }));
// Counted, not positional: the last batch goes out together and any one of it
// may be the request that arrives sixty-first.
check("one address can ask for 60 codes an hour, to different numbers", codes.filter((s) => s === 200).length === 60, JSON.stringify(codes.filter((s) => s !== 200)));
check("but not 61 — each one is an SMS we pay for", codes.filter((s) => s === 429).length === 1, JSON.stringify(codes.filter((s) => s !== 200)));

// Signed in, the count follows the account, not the address.
const counted = await signIn(`+2376833${String(nonce).slice(0, 4)}9`, "RIDER", "Counted Rider");
await clearOfBoundary(60);
const fromA = await many(300, () => hit("/auth/me", runIp(5), { token: counted }));
check("an account is allowed its 300 a minute", fromA.every((s) => s === 200), JSON.stringify([...new Set(fromA)]));
const fromB = await hit("/auth/me", runIp(6), { token: counted });
check("and changing network does not reset it — the account is what is counted", fromB.status === 429, String(fromB.status));

console.log("\n=== other websites ===");
// Every origin used to be welcome. A page on another site, running in the
// browser of somebody signed in to the ops console, must not be able to read
// the API's answers.
const fromElsewhere = await fetch(`${API}/geo/zones`, { headers: { origin: "https://evil.example" } });
check("a page on another website is not given the answer", fromElsewhere.headers.get("access-control-allow-origin") === null, fromElsewhere.headers.get("access-control-allow-origin"));
const preflight = await fetch(`${API}/auth/me`, {
  method: "OPTIONS",
  headers: { origin: "https://evil.example", "access-control-request-method": "GET", "access-control-request-headers": "authorization" },
});
check("nor allowed to send a token", preflight.headers.get("access-control-allow-origin") === null && preflight.headers.get("access-control-allow-headers") === null, JSON.stringify([preflight.headers.get("access-control-allow-origin"), preflight.headers.get("access-control-allow-headers")]));

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
