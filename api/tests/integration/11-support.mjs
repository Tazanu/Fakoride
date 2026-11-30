/**
 * The support chat: she writes, the desk answers, her phone is told.
 *
 *   a message starts a conversation, and the console shows it as waiting
 *   only the desk can read the desk's list; nobody reads anyone else's chat
 *   an answer reaches her by push, stops it waiting, and shows as unread
 *   opening the chat reads it
 *   a ride she names is kept only if it was hers
 *   deleting the account takes the conversation with it
 */
import { readFileSync } from "node:fs";
import { execSync } from "node:child_process";

const API = "http://localhost:4000";
const LOG = process.argv[2];
const PUSH = process.env.PUSH_STANDIN;

// Ending in 7, always: the fake payment provider fails a number ending 00.
const nonce = `${String(Date.now()).slice(-4)}7`;
const RIDER_PHONE = `+2376792${nonce}`;
const OTHER_PHONE = `+2376793${nonce}`;
const RIDER_PUSH = `ExponentPushToken[support-${nonce}]`;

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

const DB = (process.env.DATABASE_URL ?? "").split("/").pop()?.split("?")[0] || "fako_ride";
const sql = (q) =>
  execSync(`docker exec fako-postgres psql -U fako -d ${DB} -tAc "${q.replace(/"/g, '\\"')}"`, {
    encoding: "utf8",
  }).trim();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const received = () => fetch(`${PUSH}/__received`).then((r) => r.json());

const adminToken = await signIn("+237600000099", "RIDER", "Ops Desk");
const rider = await signIn(RIDER_PHONE, "RIDER", "Ngole");
const other = await signIn(OTHER_PHONE, "RIDER", "Atem");
await call("PUT", "/me/push-token", { token: rider, body: { token: RIDER_PUSH } });
const riderId = sql(`SELECT id FROM "User" WHERE phone='${RIDER_PHONE}'`);
const someoneElsesTrip = sql(`SELECT id FROM "Trip" ORDER BY "requestedAt" DESC LIMIT 1`);

// ---------------------------------------------------------------------------
console.log("\n=== she writes ===");

const empty = await call("GET", "/me/support", { token: rider });
check("before writing there is no conversation", empty.status === 200 && empty.body.messages.length === 0, JSON.stringify(empty.body));
check("it needs an account", (await call("GET", "/me/support")).status === 401);

const blank = await call("POST", "/me/support", { token: rider, body: { body: "   " } });
check("an empty message is refused", blank.status === 400, JSON.stringify(blank.status));
const tooLong = await call("POST", "/me/support", { token: rider, body: { body: "x".repeat(1001) } });
check("and so is an essay", tooLong.status === 400, JSON.stringify(tooLong.status));

const first = await call("POST", "/me/support", {
  token: rider,
  body: { body: "  I left my bag in the taxi from Molyko.  ", tripId: someoneElsesTrip },
});
check(
  "a message is kept, trimmed",
  first.status === 201 && first.body.body === "I left my bag in the taxi from Molyko." && first.body.fromUs === false,
  JSON.stringify(first.body),
);
check("a ride that was not hers is not attached to it", first.body.tripId === null, JSON.stringify(first.body.tripId));

// ---------------------------------------------------------------------------
console.log("\n=== the desk ===");

check("a rider cannot read the desk's list", (await call("GET", "/admin/support", { token: rider })).status === 403);
const inbox = await call("GET", "/admin/support", { token: adminToken });
const row = inbox.body.threads?.find((t) => t.userId === riderId);
check("the console shows her conversation as waiting", row?.waitingOnUs === true && row?.phone === RIDER_PHONE, JSON.stringify(row));
check("with her last words in the list", row?.last?.body === "I left my bag in the taxi from Molyko.", JSON.stringify(row?.last));
check("and counts it", inbox.body.waiting >= 1, JSON.stringify(inbox.body.waiting));

const thread = await call("GET", `/admin/support/${riderId}`, { token: adminToken });
check(
  "the desk opens it, with who she is",
  thread.status === 200 && thread.body.person.name === "Ngole" && thread.body.messages.length === 1,
  JSON.stringify(thread.body.person),
);
check("a conversation nobody started is a 404", (await call("GET", "/admin/support/nobody", { token: adminToken })).status === 404);

const pushesBefore = (await received()).length;
const answer = await call("POST", `/admin/support/${riderId}`, {
  token: adminToken,
  body: { body: "We called the driver. Your bag is at Molyko park — ask for Pa Ewane." },
});
check("the desk answers", answer.status === 201 && answer.body.fromUs === true, JSON.stringify(answer.body));
let pushed = null;
for (const until = Date.now() + 5000; !pushed && Date.now() < until; ) {
  pushed = (await received()).slice(pushesBefore).find((m) => m.to === RIDER_PUSH && m.data?.kind === "support_reply") ?? null;
  if (!pushed) await sleep(150);
}
check("and her phone is told, with the first words of it", pushed?.body?.startsWith("We called the driver."), JSON.stringify(pushed));
const after = await call("GET", "/admin/support", { token: adminToken });
check("answered, it is no longer waiting", !after.body.threads.some((t) => t.userId === riderId), JSON.stringify(after.body.waiting));

// ---------------------------------------------------------------------------
console.log("\n=== she reads it ===");

const unread = await call("GET", "/me/support/unread", { token: rider });
check("the answer shows as unread", unread.body.unread === 1, JSON.stringify(unread.body));
const opened = await call("GET", "/me/support", { token: rider });
check(
  "she sees both sides, oldest first",
  opened.body.messages.length === 2 && opened.body.messages[1].fromUs === true,
  JSON.stringify(opened.body.messages.map((m) => m.fromUs)),
);
check("and once opened it is read", (await call("GET", "/me/support/unread", { token: rider })).body.unread === 0);
check("nobody else sees her conversation", (await call("GET", "/me/support", { token: other })).body.messages.length === 0);

await call("POST", "/me/support", { token: rider, body: { body: "Thank you!" } });
const again = await call("GET", "/admin/support", { token: adminToken });
check("her thank-you puts it back in the waiting list", again.body.threads.some((t) => t.userId === riderId));
const done = await call("POST", `/admin/support/${riderId}/done`, { token: adminToken });
const afterDone = await call("GET", "/admin/support", { token: adminToken });
check("the desk can close it without a reply", done.status === 200 && !afterDone.body.threads.some((t) => t.userId === riderId));
const all = await call("GET", "/admin/support?show=all", { token: adminToken });
check("it is still there under all conversations", all.body.threads.some((t) => t.userId === riderId && t.waitingOnUs === false));

// ---------------------------------------------------------------------------
console.log("\n=== her account goes ===");

const exported = await call("GET", "/me/export", { token: rider });
check("her copy of everything includes the chat", exported.body.supportChat?.length === 3, JSON.stringify(exported.body.supportChat?.length));
const gone = await call("DELETE", "/me", { token: rider, body: { confirm: "DELETE" } });
check("she deletes her account", gone.status === 200 || gone.status === 204, JSON.stringify(gone.body));
const left = sql(`SELECT count(*) FROM "SupportMessage" WHERE "threadId"='${riderId}'`);
check("and her words to the desk go with it", left === "0", left);

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
