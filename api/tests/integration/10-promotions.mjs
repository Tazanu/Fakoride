/**
 * Money off a ride, and who pays for it.
 *
 * Promotions are off on the runner's server, as in production. This suite
 * starts a second one on 4002 with both on (150 each), on the same database
 * and Redis. What has to hold:
 *
 *   a rider's first phone-paid ride costs 150 less, and only the first
 *   the driver is paid his whole fare anyway — Fako pays the 150
 *   a cash ride gets nothing off, and earns an inviter nothing
 *   a friend's code is entered once, before a first ride, and never your own
 *   the friend's first phone-paid ride gives the inviter 150 off her next one,
 *   which is spent once
 *   and the driver, with weekly bonuses at 2 and 4 rides, is paid each tier
 *   once, as earnings that are not trips
 *
 * The driver waits at Mile 16, three kilometres from any other suite's.
 */
import { readFileSync } from "node:fs";
import { createWriteStream } from "node:fs";
import { execSync, spawn } from "node:child_process";
import { join } from "node:path";

const API = "http://localhost:4002";
const TSX = join(import.meta.dirname, "../../node_modules/tsx/dist/cli.mjs");
const LOG = process.argv[2];
const OWN_LOG = `${LOG}.promotions`;
const MILE16 = { lat: 4.119, lng: 9.302 };
/** What this suite's server sets FIRST_RIDE_DISCOUNT_XAF and INVITE_REWARD_XAF to. */
const REWARD = 150;

// Ending in 7, always: the fake payment provider fails a number ending 00 and
// leaves one ending 11 pending forever.
const nonce = `${String(Date.now()).slice(-4)}7`;
const DRIVER_PHONE = `+2376788${nonce}`;
const DRIVER_PLATE = `SW ${nonce} P`;
const INVITER_PHONE = `+2376789${nonce}`;
const FRIEND_PHONE = `+2376790${nonce}`;
const CASH_FRIEND_PHONE = `+2376791${nonce}`;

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

async function call(method, path, { token, body, headers } = {}) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      ...(body ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(process.env.SUITE_IP ? { "x-forwarded-for": process.env.SUITE_IP } : {}),
      ...headers,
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

const codesLogged = (phone) =>
  [...readFileSync(OWN_LOG, "utf8").matchAll(/"to":"(\+237\d+)","message":"(\d{6})/g)].filter((m) => m[1] === phone);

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

const DB = (process.env.DATABASE_URL ?? "").split("/").pop()?.split("?")[0] || "fako_ride";
const sql = (q) =>
  execSync(`docker exec fako-postgres psql -U fako -d ${DB} -tAc "${q.replace(/"/g, '\\"')}"`, {
    encoding: "utf8",
  }).trim();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Poll until `read()` is truthy, or give up. */
async function eventually(read, { within = 6000, every = 150 } = {}) {
  const until = Date.now() + within;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > until) return value;
    await sleep(every);
  }
}

/** The provider settles after a moment; poll our own view until it has. */
async function settled(paymentId, token, timeoutMs = 8000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const { body } = await call("GET", "/drivers/me/payments", { token });
    const row = body.payments?.find((p) => p.id === paymentId);
    if (row && ["SUCCESSFUL", "FAILED", "EXPIRED"].includes(row.status)) return row;
    await sleep(300);
  }
  return null;
}

// --- a server with the promotions on -----------------------------------------

if (await fetch(`${API}/health`).then(() => true, () => false)) {
  console.log("  FAIL  something is already answering on 4002 — stop it and run again");
  process.exit(1);
}
const server = spawn(process.execPath, [TSX, "src/server.ts"], {
  cwd: join(import.meta.dirname, "../.."),
  stdio: ["ignore", "pipe", "pipe"],
  env: {
    ...process.env,
    PORT: "4002",
    NODE_ENV: "development",
    SMS_PROVIDER: "console",
    MOMO_PROVIDER: "fake",
    DOCUMENT_STORE: "postgres",
    TRUST_PROXY: "1",
    PAYMENT_RECONCILE_AFTER_SECONDS: "1",
    PAYMENT_JOB_INTERVAL_SECONDS: "1",
    EXPO_PUSH_URL: `${process.env.PUSH_STANDIN}/--/api/v2/push/send`,
    FIRST_RIDE_DISCOUNT_XAF: String(REWARD),
    INVITE_REWARD_XAF: String(REWARD),
    // Small, so four rides reach both: 500 at two rides, 900 more at four.
    WEEKLY_BONUS_TIERS: "2:500,4:900",
  },
});
// Its own log: two processes writing one file overwrite each other's lines.
// Every sign-in below goes through this server, so its codes are read here.
const serverLog = createWriteStream(OWN_LOG);
server.stdout.pipe(serverLog);
server.stderr.pipe(serverLog);
process.on("exit", () => server.kill());
const upUntil = Date.now() + 90_000;
let up = false;
while (!up && Date.now() < upUntil) {
  up = await fetch(`${API}/health`).then((r) => r.ok, () => false);
  if (!up) await new Promise((r) => setTimeout(r, 500));
}
if (!up) {
  console.log("  FAIL  the promotions server did not start");
  process.exit(1);
}

// --- setup ------------------------------------------------------------------

const adminToken = await signIn("+237600000099", "RIDER", "Ops Desk");
const driverToken = await signIn(DRIVER_PHONE, "DRIVER", "Ikome Sako");
await call("POST", "/drivers/apply", {
  token: driverToken,
  body: { name: "Ikome Sako", plate: DRIVER_PLATE, cniNumber: `8${nonce}0001`, homeZone: "MILE16" },
});
const queue = await call("GET", "/admin/drivers", { token: adminToken });
const driverId = queue.body.drivers.find((d) => d.plate === DRIVER_PLATE).id;
await call("POST", `/admin/drivers/${driverId}/verify`, {
  token: adminToken,
  body: { licenceNumber: `S10-${nonce}P`, overrideMissingDocuments: true, note: "Test fixture — no documents uploaded." },
});
await call("POST", "/drivers/online", { token: driverToken, body: MILE16 });

const inviter = await signIn(INVITER_PHONE, "RIDER", "Manyaka");
const friend = await signIn(FRIEND_PHONE, "RIDER", "Etongwe");
const cashFriend = await signIn(CASH_FRIEND_PHONE, "RIDER", "Mbella");

const quote = (token) =>
  call("GET", `/fares/quote?fromLat=${MILE16.lat}&fromLng=${MILE16.lng}&toZone=MOLYKO`, { token });

/** One ride from Mile 16 to Molyko, start to finish, paid the given way. */
async function ride(token, paymentMethod) {
  const trip = await call("POST", "/trips", {
    token,
    body: { pickupLat: MILE16.lat, pickupLng: MILE16.lng, toZone: "MOLYKO", paymentMethod },
  });
  if (trip.body.status !== "OFFERED") throw new Error(`no taxi: ${JSON.stringify(trip.body)}`);
  const offer = await call("GET", "/drivers/me/offer", { token: driverToken });
  await call("POST", `/trips/${trip.body.id}/accept`, { token: driverToken });
  await call("POST", `/trips/${trip.body.id}/start`, { token: driverToken, body: { pin: trip.body.pin } });
  const done = await call("POST", `/trips/${trip.body.id}/complete`, { token: driverToken });
  if (done.body.payment?.id) await settled(done.body.payment.id, driverToken);
  return { trip: trip.body, offer: offer.body.offer, done: done.body };
}

const ledger = (tripId, type) =>
  Number(sql(`SELECT coalesce(sum("amountXaf"), 0) FROM "LedgerEntry" WHERE "tripId"='${tripId}' AND type='${type}'`));

// ---------------------------------------------------------------------------
console.log("\n=== a code to give a friend ===");

const mine = await call("GET", "/me/invite", { token: inviter });
check("a rider has an invite code to share", mine.status === 200 && /^[A-Z2-9]{6}$/.test(mine.body.code ?? ""), JSON.stringify(mine.body));
check("worth what the runner set", mine.body.enabled === true && mine.body.rewardXaf === REWARD, JSON.stringify(mine.body));
const again = await call("GET", "/me/invite", { token: inviter });
check("and it is the same code each time she looks", again.body.code === mine.body.code);
check("it needs an account", (await call("GET", "/me/invite")).status === 401);

const typed = `${mine.body.code.slice(0, 3).toLowerCase()}-${mine.body.code.slice(3).toLowerCase()}`;
const redeemed = await call("POST", "/me/invite/redeem", { token: friend, body: { code: typed } });
check("a new rider enters it the way people type it", redeemed.status === 200 && redeemed.body.inviterName === "Manyaka", JSON.stringify(redeemed.body));
const twice = await call("POST", "/me/invite/redeem", { token: friend, body: { code: mine.body.code } });
check("but only once", twice.status === 409 && twice.body.error?.code === "already_invited", JSON.stringify(twice.body));
const own = await call("POST", "/me/invite/redeem", { token: inviter, body: { code: mine.body.code } });
check("and never her own", own.status === 400 && own.body.error?.code === "own_code", JSON.stringify(own.body));
const madeUp = await call("POST", "/me/invite/redeem", { token: cashFriend, body: { code: "ZZZZZZ" } });
check("a code nobody has is a 404", madeUp.status === 404 && madeUp.body.error?.code === "invite_not_found", JSON.stringify(madeUp.body));
check("the friend is no longer offered the code box", (await call("GET", "/me/invite", { token: friend })).body.canRedeem === false);

// ---------------------------------------------------------------------------
console.log("\n=== a first ride, paid by phone ===");

const firstQuote = await quote(friend);
check(
  "her quote shows the first-ride discount",
  firstQuote.body.discount?.xaf === REWARD && firstQuote.body.discount?.reason === "FIRST_RIDE",
  JSON.stringify(firstQuote.body.discount),
);
const first = await ride(friend, "MOMO");
check("she is charged the phone price less the discount", first.trip.priceXaf === firstQuote.body.mobilePriceXaf - REWARD, `${first.trip.priceXaf} vs ${firstQuote.body.mobilePriceXaf}`);
check("and the booking says so", first.trip.discountXaf === REWARD && first.trip.discountReason === "FIRST_RIDE", JSON.stringify(first.trip));
check(
  "the driver is offered his whole fare",
  first.offer?.priceXaf === firstQuote.body.mobilePriceXaf && first.offer?.fromFakoXaf === REWARD,
  JSON.stringify(first.offer),
);
check("what she paid reaches his ledger", ledger(first.trip.id, "FARE_MOBILE") === first.trip.priceXaf, String(ledger(first.trip.id, "FARE_MOBILE")));
check("and Fako pays him the discount on top", ledger(first.trip.id, "DISCOUNT_TOPUP") === REWARD, String(ledger(first.trip.id, "DISCOUNT_TOPUP")));
const today = await call("GET", "/drivers/me/today", { token: driverToken });
check(
  "his day counts the whole fare, as one trip",
  today.body.earnedXaf === firstQuote.body.mobilePriceXaf && today.body.tripCount === 1,
  JSON.stringify(today.body),
);
const detail = await call("GET", `/trips/${first.trip.id}`, { token: driverToken });
check("his trip screen can show what came from Fako", detail.body.discountXaf === REWARD, JSON.stringify(detail.body.discountXaf));

const secondQuote = await quote(friend);
check("her second ride has nothing off", secondQuote.body.discount === null, JSON.stringify(secondQuote.body.discount));

// ---------------------------------------------------------------------------
console.log("\n=== the friend who invited her ===");

const rewarded = await eventually(async () => (await call("GET", "/me/invite", { token: inviter })).body.creditXaf === REWARD);
check("the inviter has 150 to spend", rewarded);
const counts = (await call("GET", "/me/invite", { token: inviter })).body;
check("counted once, for one friend", counts.invitedCount === 1 && counts.rewardedCount === 1, JSON.stringify(counts));

// Her own first ride comes first: the first-ride discount, and the credit waits.
const inviterFirst = await ride(inviter, "ORANGE_MONEY");
check("her own first ride uses the first-ride discount", inviterFirst.trip.discountReason === "FIRST_RIDE", JSON.stringify(inviterFirst.trip));
const creditQuote = await quote(inviter);
check(
  "then the credit comes off the next",
  creditQuote.body.discount?.xaf === REWARD && creditQuote.body.discount?.reason === "INVITE_CREDIT",
  JSON.stringify(creditQuote.body.discount),
);

const cashRide = await call("POST", "/trips", {
  token: inviter,
  body: { pickupLat: MILE16.lat, pickupLng: MILE16.lng, toZone: "MOLYKO", paymentMethod: "CASH" },
});
check("a cash ride gets nothing off", cashRide.body.discountXaf === 0 && cashRide.body.priceXaf === creditQuote.body.priceXaf, JSON.stringify(cashRide.body));
await call("POST", `/trips/${cashRide.body.id}/cancel`, { token: inviter, body: { reason: "test over" } });

const creditRide = await ride(inviter, "MOMO");
check(
  "a phone-paid ride spends the credit",
  creditRide.trip.discountReason === "INVITE_CREDIT" && creditRide.trip.discountXaf === REWARD,
  JSON.stringify(creditRide.trip),
);
check("which Fako pays the driver", ledger(creditRide.trip.id, "DISCOUNT_TOPUP") === REWARD);
const spent = sql(`SELECT count(*) FROM "RideCredit" WHERE "usedTripId"='${creditRide.trip.id}'`);
check("and the credit is marked spent on that ride", spent === "1", spent);
check("so there is nothing left to take off", (await quote(inviter)).body.discount === null);

// ---------------------------------------------------------------------------
console.log("\n=== a friend who pays cash ===");

await call("POST", "/me/invite/redeem", { token: cashFriend, body: { code: mine.body.code } });
const cashFirst = await ride(cashFriend, "CASH");
check("her cash first ride has nothing off", cashFirst.trip.discountXaf === 0, JSON.stringify(cashFirst.trip));
check("and nothing is paid to the driver on top", ledger(cashFirst.trip.id, "DISCOUNT_TOPUP") === 0);
await sleep(300);
const after = (await call("GET", "/me/invite", { token: inviter })).body;
check("and it earns the inviter nothing", after.rewardedCount === 1 && after.creditXaf === 0, JSON.stringify(after));

// ---------------------------------------------------------------------------
console.log("\n=== the driver's weekly bonus ===");

// Four completed rides: the friend's, the inviter's two, the cash friend's.
const bonusRows = sql(`SELECT string_agg(rides || ':' || "amountXaf", ',' ORDER BY rides) FROM "DriverBonus" WHERE "driverId"='${driverId}'`);
check("both tiers are paid, once each", bonusRows === "2:500,4:900", bonusRows);
const bonusLedger = Number(sql(`SELECT coalesce(sum("amountXaf"), 0) FROM "LedgerEntry" WHERE "driverId"='${driverId}' AND type='BONUS'`));
check("as bonus entries in his ledger", bonusLedger === 1400, String(bonusLedger));
const week = await call("GET", "/drivers/me/week", { token: driverToken });
check(
  "his week shows where he stands",
  week.body.bonus?.rides === 4 && week.body.bonus?.earnedXaf === 1400 && week.body.bonus?.next === null,
  JSON.stringify(week.body.bonus),
);
check("and counts four trips, not six", week.body.tripCount === 4, JSON.stringify(week.body.tripCount));
const payable = await call("GET", "/drivers/me/balance", { token: driverToken });
check("the bonus is part of what we hold for him", (payable.body.heldXaf ?? 0) >= 1400, JSON.stringify(payable.body));

await call("POST", "/drivers/offline", { token: driverToken });

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
