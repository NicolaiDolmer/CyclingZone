// #6590 · Push: kryptering (RFC 8291), VAPID (RFC 8292), loft, stille timer
// (tidszoner), resumé-sammenlaegning og "slukket flag = intet sendt".
import test from "node:test";
import assert from "node:assert/strict";
import { createDecipheriv, createECDH, createHmac, createPublicKey, randomBytes, verify } from "node:crypto";

import { createFakeSupabase } from "./testUtils/fakeSupabase.js";
import { RFC8291_VECTOR } from "./testUtils/rfc8291Vector.js";
import {
  DEADLINE_REALERT_MS,
  PUSH_CURSOR_KEY,
  PUSH_DAILY_CAP,
  PUSH_PREFS_VERSION,
  RACE_DIGEST_SETTLE_MS,
  auctionUrl,
  buildDeadlinePayload,
  buildDigestPayload,
  buildInstantPayload,
  canBidAgain,
  deadlineTag,
  formatTimeLeft,
  categoryForType,
  isDigestDue,
  isLastMinuteOutbid,
  isQuietHours,
  lastQuietEnd,
  normalizeTimeZone,
  parseSubscription,
  planUserNotifications,
  PUSH_CATEGORIES,
  resolveCategoryPrefs,
  resolveQuietHours,
  runPushSweep,
  sendTestPush,
  sanitizeCategoryPatch,
  startOfLocalDay,
} from "./pushService.js";
import { buildSeniorStartNotification } from "./seniorStartReminder.js";
import { b64urlDecode, b64urlEncode, buildVapidJwt, encryptPayload, readVapidConfig, sendWebPush } from "./webPush.ts";

const MIN = 60 * 1000;

// ── Hjaelpere ────────────────────────────────────────────────────────────────

function pad32(buf) {
  return buf.length >= 32 ? buf : Buffer.concat([Buffer.alloc(32 - buf.length), buf]);
}

function makeVapidEnv() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return {
    VAPID_PUBLIC_KEY: b64urlEncode(ecdh.getPublicKey()),
    VAPID_PRIVATE_KEY: b64urlEncode(pad32(ecdh.getPrivateKey())),
    VAPID_SUBJECT: "mailto:push-test@example.invalid",
  };
}

function makeBrowserSubscription() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const authSecret = randomBytes(16);
  return { ecdh, authSecret, keys: { p256dh: b64urlEncode(ecdh.getPublicKey()), auth: b64urlEncode(authSecret) } };
}

function hmac(key, data) {
  return createHmac("sha256", key).update(data).digest();
}

/** Modtager-siden af RFC 8291 (det browseren goer), kun til test. */
function decryptPayload(body, uaEcdh, authSecret) {
  const salt = body.subarray(0, 16);
  const idlen = body[20];
  const asPublic = body.subarray(21, 21 + idlen);
  const ciphertext = body.subarray(21 + idlen);
  const ecdhSecret = uaEcdh.computeSecret(asPublic);
  const prkKey = hmac(authSecret, ecdhSecret);
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), uaEcdh.getPublicKey(), asPublic]);
  const ikm = hmac(prkKey, Buffer.concat([keyInfo, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from("Content-Encoding: aes128gcm\0\x01")).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from("Content-Encoding: nonce\0\x01")).subarray(0, 12);
  const decipher = createDecipheriv("aes-128-gcm", cek, nonce);
  decipher.setAuthTag(ciphertext.subarray(ciphertext.length - 16));
  const padded = Buffer.concat([decipher.update(ciphertext.subarray(0, ciphertext.length - 16)), decipher.final()]);
  assert.equal(padded[padded.length - 1], 2, "sidste record slutter med 0x02");
  return padded.subarray(0, padded.length - 1).toString("utf8");
}

// ── RFC 8291 + RFC 8292 ──────────────────────────────────────────────────────

test("encryptPayload genskaber RFC 8291 bilag A byte-for-byte", () => {
  const vector = RFC8291_VECTOR;
  const out = encryptPayload(
    Buffer.from(vector.plaintext),
    { p256dh: vector.uaPub, auth: vector.uaAuth },
    { asPrivateKey: b64urlDecode(vector.asPriv), salt: b64urlDecode(vector.salt) },
  );
  assert.ok(out.equals(b64urlDecode(vector.body)), "krypteret krop matcher RFC-vektoren");
});

test("sendWebPush: browseren kan dekryptere, VAPID-JWT verificerer, headers er korrekte", async () => {
  const env = makeVapidEnv();
  const vapid = readVapidConfig(env);
  assert.ok(vapid);
  const browser = makeBrowserSubscription();
  let captured = null;
  const fetchImpl = async (url, init) => {
    captured = { url, init };
    return { status: 201 };
  };
  const payload = JSON.stringify({ title: "Hej", body: "Du er overbudt", tag: "auctions" });
  const result = await sendWebPush(
    { endpoint: "https://fcm.googleapis.com/fcm/send/abc", ...browser.keys },
    payload,
    vapid,
    { topic: "auctions", urgency: "high", ttlSeconds: 600, fetchImpl, nowSeconds: 1_800_000_000 },
  );
  assert.deepEqual(result, { status: 201, gone: false, ok: true });
  assert.equal(captured.init.headers["Content-Encoding"], "aes128gcm");
  assert.equal(captured.init.headers.TTL, "600");
  assert.equal(captured.init.headers.Urgency, "high");
  assert.equal(captured.init.headers.Topic, "auctions");
  assert.equal(decryptPayload(Buffer.from(captured.init.body), browser.ecdh, browser.authSecret), payload);

  const auth = captured.init.headers.Authorization;
  const match = /^vapid t=([^,]+), k=(.+)$/.exec(auth);
  assert.ok(match, "Authorization: vapid t=…, k=…");
  assert.equal(match[2], env.VAPID_PUBLIC_KEY);
  const [h, c, s] = match[1].split(".");
  const claims = JSON.parse(Buffer.from(c, "base64url").toString("utf8"));
  assert.equal(claims.aud, "https://fcm.googleapis.com");
  assert.equal(claims.sub, env.VAPID_SUBJECT);
  assert.ok(claims.exp > 1_800_000_000 && claims.exp <= 1_800_000_000 + 24 * 3600);
  const pub = b64urlDecode(env.VAPID_PUBLIC_KEY);
  const publicKey = createPublicKey({
    key: { kty: "EC", crv: "P-256", x: b64urlEncode(pub.subarray(1, 33)), y: b64urlEncode(pub.subarray(33)) },
    format: "jwk",
  });
  assert.ok(verify("sha256", Buffer.from(`${h}.${c}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url")));
});

test("sendWebPush: 410 = abonnementet er vaek; netvaerksfejl kaster ikke", async () => {
  const vapid = readVapidConfig(makeVapidEnv());
  const sub = { endpoint: "https://updates.push.services.mozilla.com/wpush/v2/x", ...makeBrowserSubscription().keys };
  assert.deepEqual(await sendWebPush(sub, "{}", vapid, { fetchImpl: async () => ({ status: 410 }) }), { status: 410, gone: true, ok: false });
  assert.deepEqual(
    await sendWebPush(sub, "{}", vapid, { fetchImpl: async () => { throw new Error("ECONNRESET"); } }),
    { status: 0, gone: false, ok: false },
  );
});

test("sendWebPush: server-side VAPID-fejl sletter IKKE abonnementet; ukendt push-vaert sendes aldrig", async () => {
  const env = makeVapidEnv();
  const broken = { publicKey: "AAAA", privateKey: env.VAPID_PRIVATE_KEY, subject: env.VAPID_SUBJECT };
  const keys = makeBrowserSubscription().keys;
  let called = 0;
  const fetchImpl = async () => { called += 1; return { status: 201 }; };
  assert.deepEqual(await sendWebPush({ endpoint: "https://fcm.googleapis.com/fcm/send/x", ...keys }, "{}", broken, { fetchImpl }), { status: 0, gone: false, ok: false });
  const vapid = readVapidConfig(env);
  assert.deepEqual(await sendWebPush({ endpoint: "https://10.0.0.1/x", ...keys }, "{}", vapid, { fetchImpl }), { status: 0, gone: true, ok: false });
  assert.equal(called, 0);
});

test("readVapidConfig: mangler, forkert subject eller noeglepar der ikke haenger sammen = null", () => {
  const env = makeVapidEnv();
  assert.ok(readVapidConfig(env));
  assert.equal(readVapidConfig({ ...env, VAPID_PRIVATE_KEY: "" }), null);
  assert.equal(readVapidConfig({ ...env, VAPID_SUBJECT: "push-test@example.invalid" }), null);
  assert.equal(readVapidConfig({ ...env, VAPID_PUBLIC_KEY: makeVapidEnv().VAPID_PUBLIC_KEY }), null);
  assert.ok(buildVapidJwt("https://a.invalid", readVapidConfig(env)).split(".").length === 3);
});

// ── Kategorier og praeferencer ───────────────────────────────────────────────

test("kategorier: standarder efter opt-in (akademi fra), ukendte typer har ingen kategori", () => {
  // Spiller med push foer #9238 (intet v): de nye kategorier starter slukket.
  assert.deepEqual(resolveCategoryPrefs({}), { auctions: true, watchlist: false, races: true, transfers: true, deadlines: true, academy: false, board: false });
  // Ny abonnent (v = 2): wireframens standard, oenskeliste til, bestyrelsen fra.
  assert.deepEqual(resolveCategoryPrefs({ v: PUSH_PREFS_VERSION }), { auctions: true, watchlist: true, races: true, transfers: true, deadlines: true, academy: false, board: false });
  assert.deepEqual(resolveCategoryPrefs({ categories: { academy: true, races: false } }).academy, true);
  assert.equal(categoryForType("salary_paid"), null);
  assert.equal(categoryForType("stage_result").key, "races");
  assert.deepEqual(sanitizeCategoryPatch({ auctions: false, bogus: true }).unknownKeys, ["bogus"]);
  assert.equal(sanitizeCategoryPatch({ auctions: "no" }).invalid, true);
});

test("parseSubscription afviser http-endpoints og skaeve noegler", () => {
  const keys = makeBrowserSubscription().keys;
  assert.ok(parseSubscription({ endpoint: "https://fcm.googleapis.com/fcm/send/x", keys }));
  assert.equal(parseSubscription({ endpoint: "http://fcm.googleapis.com/x", keys }), null);
  assert.equal(parseSubscription({ endpoint: "https://169.254.169.254/latest", keys }), null, "SSRF: kun kendte push-tjenester");
  assert.equal(parseSubscription({ endpoint: "https://evil.example/fcm.googleapis.com", keys }), null);
  assert.ok(parseSubscription({ endpoint: "https://web.push.apple.com/abc", keys }));
  assert.equal(parseSubscription({ endpoint: "https://fcm.googleapis.com/x", keys: { ...keys, auth: "short" } }), null);
});

// ── Stille timer og tidszoner ────────────────────────────────────────────────

test("stille timer 22-08 regnes i spillerens egen tidszone", () => {
  const evening = new Date("2026-10-13T20:30:00.000Z"); // CEST 22:30 · NY 16:30 · Tokyo 05:30
  assert.equal(isQuietHours(evening, "Europe/Copenhagen"), true);
  assert.equal(isQuietHours(evening, "America/New_York"), false);
  assert.equal(isQuietHours(evening, "Asia/Tokyo"), true);
  const morning = new Date("2026-10-13T06:30:00.000Z"); // CEST 08:30 · NY 02:30
  assert.equal(isQuietHours(morning, "Europe/Copenhagen"), false);
  assert.equal(isQuietHours(morning, "America/New_York"), true);
  // Graenserne: 21:59 er aaben, 22:00 er stille, 07:59 stille, 08:00 aaben (CEST = UTC+2).
  assert.equal(isQuietHours(new Date("2026-10-13T19:59:00.000Z"), "Europe/Copenhagen"), false);
  assert.equal(isQuietHours(new Date("2026-10-13T20:00:00.000Z"), "Europe/Copenhagen"), true);
  assert.equal(isQuietHours(new Date("2026-10-13T05:59:00.000Z"), "Europe/Copenhagen"), true);
  assert.equal(isQuietHours(new Date("2026-10-13T06:00:00.000Z"), "Europe/Copenhagen"), false);
});

test("ugyldig eller manglende tidszone falder tilbage til Europe/Copenhagen", () => {
  assert.equal(normalizeTimeZone(null), "Europe/Copenhagen");
  assert.equal(normalizeTimeZone("Mars/Olympus_Mons"), "Europe/Copenhagen");
  assert.equal(normalizeTimeZone("America/Sao_Paulo"), "America/Sao_Paulo");
});

test("lastQuietEnd og startOfLocalDay haandterer sommertid", () => {
  // 07:00 CEST: stille timer sluttede i GAAR kl. 08.
  assert.equal(lastQuietEnd(new Date("2026-10-13T05:00:00.000Z"), "Europe/Copenhagen").toISOString(), "2026-10-12T06:00:00.000Z");
  assert.equal(lastQuietEnd(new Date("2026-10-13T10:00:00.000Z"), "Europe/Copenhagen").toISOString(), "2026-10-13T06:00:00.000Z");
  // Dagen efter vintertid (CET = UTC+1): kl. 08 lokal = 07:00Z.
  assert.equal(lastQuietEnd(new Date("2026-10-26T10:00:00.000Z"), "Europe/Copenhagen").toISOString(), "2026-10-26T07:00:00.000Z");
  // Skiftedagen selv starter stadig i sommertid: lokal midnat = 22:00Z dagen foer.
  assert.equal(startOfLocalDay(new Date("2026-10-25T12:00:00.000Z"), "Europe/Copenhagen").toISOString(), "2026-10-24T22:00:00.000Z");
  assert.equal(startOfLocalDay(new Date("2026-10-13T03:00:00.000Z"), "America/New_York").toISOString(), "2026-10-12T04:00:00.000Z");
});

// ── Planlaegning: loft, stille timer, digest ─────────────────────────────────

const DAYTIME = new Date("2026-10-13T12:00:00.000Z"); // 14:00 i Koebenhavn
const PREFS = resolveCategoryPrefs({});

function note(id, type, extra = {}) {
  return { id, type, title: `t-${id}`, message: `m-${id}`, related_id: null, created_at: DAYTIME.toISOString(), metadata: null, ...extra };
}

test("loft: ved 5 sendte i dag gaar kun én kategori igennem, resten venter som 'cap'", () => {
  const plan = planUserNotifications({
    notifications: [note("a", "auction_won"), note("b", "transfer_offer_received"), note("c", "selection_warning")],
    prefs: PREFS,
    timeZone: "Europe/Copenhagen",
    sentToday: PUSH_DAILY_CAP - 1,
    now: DAYTIME,
  });
  assert.deepEqual(plan.send.map((s) => s.category.key), ["auctions"]);
  assert.deepEqual(plan.queue.map((q) => [q.notification.id, q.reason]), [["b", "cap"], ["c", "cap"]]);
});

test("loft naaet: intet sendes, alt venter til naeste resumé", () => {
  const plan = planUserNotifications({
    notifications: [note("a", "auction_won")], prefs: PREFS, timeZone: "Europe/Copenhagen", sentToday: PUSH_DAILY_CAP, now: DAYTIME,
  });
  assert.equal(plan.send.length, 0);
  assert.deepEqual(plan.queue.map((q) => q.reason), ["cap"]);
});

test("stille timer: ingen undtagelser, heller ikke en auktion der vindes kl. 23", () => {
  const night = new Date("2026-10-13T21:00:00.000Z"); // 23:00 CEST
  const plan = planUserNotifications({
    notifications: [note("a", "auction_won", { created_at: night.toISOString() })],
    prefs: PREFS, timeZone: "Europe/Copenhagen", sentToday: 0, now: night,
  });
  assert.equal(plan.send.length, 0);
  assert.deepEqual(plan.queue.map((q) => q.reason), ["quiet"]);
  // Samme minut er det eftermiddag i New York: dér sendes den.
  const ny = planUserNotifications({
    notifications: [note("a", "auction_won", { created_at: night.toISOString() })],
    prefs: PREFS, timeZone: "America/New_York", sentToday: 0, now: night,
  });
  assert.equal(ny.send.length, 1);
});

test("loeb og akademi sendes aldrig enkeltvis; flere i samme kategori = ét push", () => {
  const plan = planUserNotifications({
    notifications: [note("s1", "stage_result"), note("t1", "transfer_offer_received"), note("t2", "transfer_counter")],
    prefs: PREFS, timeZone: "Europe/Copenhagen", sentToday: 0, now: DAYTIME,
  });
  assert.deepEqual(plan.queue.map((q) => [q.notification.id, q.reason]), [["s1", "digest"]]);
  assert.equal(plan.send.length, 1);
  assert.deepEqual(plan.send[0].notifications.map((n) => n.id), ["t1", "t2"]);
  assert.equal(buildInstantPayload({ ...plan.send[0], language: "en" }).body, "m-t2", "den nyeste vinder");
});

test("fravalgt kategori og akademi (standard fra) giver intet", () => {
  const plan = planUserNotifications({
    notifications: [note("x", "academy_intake_ready"), note("y", "transfer_offer_received")],
    prefs: resolveCategoryPrefs({ categories: { transfers: false } }),
    timeZone: "Europe/Copenhagen", sentToday: 0, now: DAYTIME,
  });
  assert.equal(plan.send.length + plan.queue.length, 0);
  assert.equal(plan.skipped, 2);
});

test("overbudt giver kun push i sidste minut", () => {
  const at = DAYTIME.getTime();
  const outbid = note("o", "auction_outbid", { related_id: "auc-1" });
  assert.equal(isLastMinuteOutbid(outbid, { calculated_end: new Date(at + 10 * MIN).toISOString() }), true);
  assert.equal(isLastMinuteOutbid(outbid, { calculated_end: new Date(at + 3 * 60 * MIN).toISOString() }), false);
  assert.equal(isLastMinuteOutbid(outbid, null), false);
  const plan = planUserNotifications({
    notifications: [outbid], prefs: PREFS, timeZone: "Europe/Copenhagen", sentToday: 0, now: DAYTIME,
    auctions: new Map([["auc-1", { calculated_end: new Date(at + 3 * 60 * MIN).toISOString() }]]),
  });
  assert.equal(plan.send.length + plan.queue.length, 0);
});

test("#8784 frister: hver type er sin egen push med eget tag; flere af samme type = én push", () => {
  const plan = planUserNotifications({
    notifications: [note("c1", "contract_expiring"), note("c2", "contract_expiring"), note("s1", "selection_warning")],
    prefs: PREFS, timeZone: "Europe/Copenhagen", sentToday: 0, now: DAYTIME,
  });
  assert.equal(plan.send.length, 2, "kontrakter og udtagelse er to forskellige frister");
  const byType = Object.fromEntries(plan.send.map((s) => [s.deadlineType, s]));
  assert.deepEqual(byType.contract_expiring.notifications.map((n) => n.id), ["c1", "c2"]);
  assert.equal(byType.contract_expiring.renotify, true);
  assert.equal(byType.selection_warning.renotify, true);
  assert.equal(deadlineTag("contract_expiring"), "deadline-contract_expiring");
  assert.ok(deadlineTag("deadline_day_warning").length <= 32, "Topic-headeren maa hoejst vaere 32 tegn");
});

test("#8784 frister: samme type inden for 10 min opdateres lydloest og taeller ikke i loftet; derefter vibrerer den igen", () => {
  const recent = new Map([["contract_expiring", DAYTIME.getTime() - 5 * MIN]]);
  const silent = planUserNotifications({
    notifications: [note("c2", "contract_expiring")],
    prefs: PREFS, timeZone: "Europe/Copenhagen", sentToday: PUSH_DAILY_CAP, now: DAYTIME, deadlineLastAlertAt: recent,
  });
  assert.equal(silent.send.length, 1, "en lydloes opdatering gaar igennem selv ved fuldt loft");
  assert.equal(silent.send[0].renotify, false);
  assert.equal(silent.queue.length, 0);

  const old = new Map([["contract_expiring", DAYTIME.getTime() - DEADLINE_REALERT_MS]]);
  const again = planUserNotifications({
    notifications: [note("c3", "contract_expiring")],
    prefs: PREFS, timeZone: "Europe/Copenhagen", sentToday: 1, now: DAYTIME, deadlineLastAlertAt: old,
  });
  assert.equal(again.send[0].renotify, true, "efter 10 min maa den vibrere igen");

  const capped = planUserNotifications({
    notifications: [note("c4", "contract_expiring")],
    prefs: PREFS, timeZone: "Europe/Copenhagen", sentToday: PUSH_DAILY_CAP, now: DAYTIME, deadlineLastAlertAt: old,
  });
  assert.deepEqual(capped.queue.map((q) => q.reason), ["cap"], "en ny vibration respekterer stadig loftet");
});

test("#8784 frister: stille timer gaelder ogsaa lydloese opdateringer; transfers er uaendrede", () => {
  const night = new Date("2026-10-13T21:30:00.000Z"); // 23:30 i Koebenhavn
  const plan = planUserNotifications({
    notifications: [note("c2", "contract_expiring")],
    prefs: PREFS, timeZone: "Europe/Copenhagen", sentToday: 0, now: night,
    deadlineLastAlertAt: new Map([["contract_expiring", night.getTime() - MIN]]),
  });
  assert.equal(plan.send.length, 0);
  assert.deepEqual(plan.queue.map((q) => q.reason), ["quiet"]);
  const transfers = planUserNotifications({
    notifications: [note("t1", "transfer_offer_received")],
    prefs: PREFS, timeZone: "Europe/Copenhagen", sentToday: 0, now: DAYTIME,
  });
  assert.equal(transfers.send[0].deadlineType, undefined);
  assert.equal(buildInstantPayload({ category: transfers.send[0].category, notifications: transfers.send[0].notifications, language: "en" }).tag, "transfers");
});

const contractNote = (id, riders) => ({
  id, type: "contract_expiring", title: "Contract expiring", message: "m",
  metadata: { titleCode: "notif.contractExpiring.title", titleParams: {}, messageCode: "notif.contractExpiring.squadMessage", messageParams: Array.isArray(riders) ? { contractRiders: riders.map((rider) => ({ rider, squad: "senior", value: null })), season: 5 } : { rider: riders, season: 5, squadKey: "notif.contractSquad.senior" } },
});

test("#8784 frist-tekst: én advarsel = egen tekst; flere = antal + navne paa EN og DA", () => {
  const one = buildDeadlinePayload({ type: "contract_expiring", notifications: [contractNote("a", "Anna Berg")], language: "en" });
  assert.equal(one.tag, "deadline-contract_expiring");
  assert.equal(one.renotify, true);
  assert.notEqual(one.title, "");

  const three = [contractNote("a", "Anna Berg"), contractNote("b", ["Bo Dahl", "Anna Berg"]), contractNote("c", "Carl Eng")];
  const en = buildDeadlinePayload({ type: "contract_expiring", notifications: three, language: "en", renotify: false });
  assert.equal(en.title, "3 contracts expiring");
  assert.equal(en.body, "Contracts for Anna Berg, Bo Dahl, and Carl Eng end soon.");
  assert.equal(en.renotify, false);
  const da = buildDeadlinePayload({ type: "contract_expiring", notifications: three, language: "da" });
  assert.equal(da.title, "3 kontrakter udløber");
  assert.equal(da.body, "Kontrakterne for Anna Berg, Bo Dahl og Carl Eng udløber snart.");

  const five = [contractNote("x", ["A1", "B2", "C3", "D4", "E5"])];
  assert.equal(buildDeadlinePayload({ type: "contract_expiring", notifications: five, language: "en" }).body, "Contracts for A1, B2, C3, and 2 more end soon.");

  const races = [
    { id: "r1", type: "selection_warning", title: "t", message: "m", metadata: { titleCode: "notif.selectionWarning.title", messageCode: "notif.selectionWarning.message", messageParams: { race: "Alpine Tour" } } },
    { id: "r2", type: "selection_warning", title: "t", message: "m", metadata: { titleCode: "notif.selectionWarning.title", messageCode: "notif.selectionWarning.message", messageParams: { race: "Coast Classic" } } },
  ];
  const sel = buildDeadlinePayload({ type: "selection_warning", notifications: races, language: "en" });
  assert.equal(sel.title, "2 races need a squad");
  assert.equal(sel.body, "Pick your riders for Alpine Tour and Coast Classic.");
  assert.equal(sel.tag, "deadline-selection_warning");
});

// ── Resumé ───────────────────────────────────────────────────────────────────

test("resumé: kategorier laegges sammen i én besked, EN og DA", () => {
  const en = buildDigestPayload({ countsByCategory: { races: 3, transfers: 1 }, language: "en" });
  assert.equal(en.title, "Since you last looked");
  assert.equal(en.body, "3 race results · 1 transfer offer");
  assert.equal(en.tag, "digest");
  assert.equal(en.url, "/notifications");
  const da = buildDigestPayload({ countsByCategory: { races: 1, deadlines: 2 }, language: "da" });
  assert.equal(da.title, "Siden sidst");
  assert.equal(da.body, "1 løbsresultat · 2 frister");
  const single = buildDigestPayload({ countsByCategory: { races: 2 }, language: "en" });
  assert.equal(single.tag, "races", "én kategori = kategoriens eget tag");
});

test("isDigestDue: loebs-resumé efter ro, morgen-resumé efter stille timer, aldrig i stille timer eller over loftet", () => {
  const now = new Date("2026-10-13T12:00:00.000Z"); // 14:00 CEST
  const tz = "Europe/Copenhagen";
  const race = (ago) => ({ category: "races", reason: "digest", queued_at: new Date(now.getTime() - ago).toISOString() });
  assert.equal(isDigestDue({ rows: [race(RACE_DIGEST_SETTLE_MS + MIN)], now, timeZone: tz, sentToday: 0 }), true);
  assert.equal(isDigestDue({ rows: [race(RACE_DIGEST_SETTLE_MS + MIN), race(10 * MIN)], now, timeZone: tz, sentToday: 0 }), false);
  assert.equal(isDigestDue({ rows: [race(RACE_DIGEST_SETTLE_MS + MIN)], now, timeZone: tz, sentToday: PUSH_DAILY_CAP }), false);
  const night = new Date("2026-10-13T21:00:00.000Z");
  assert.equal(isDigestDue({ rows: [race(5 * 60 * MIN)], now: night, timeZone: tz, sentToday: 0 }), false);
  // Loft-raekke fra i formiddags venter til i morgen; fra i gaar aftes er den klar nu.
  const capToday = { category: "transfers", reason: "cap", queued_at: "2026-10-13T09:00:00.000Z" };
  const quietYesterday = { category: "transfers", reason: "quiet", queued_at: "2026-10-12T21:30:00.000Z" };
  assert.equal(isDigestDue({ rows: [capToday], now, timeZone: tz, sentToday: 0 }), false);
  assert.equal(isDigestDue({ rows: [quietYesterday], now, timeZone: tz, sentToday: 0 }), true);
});

// ── Sweep mod fake-database ──────────────────────────────────────────────────

function recordingSupabase(state) {
  const fake = createFakeSupabase(state);
  const tables = [];
  return { state: fake.state, tables, from: (t) => { tables.push(t); return fake.from(t); } };
}

function baseState({ flag = "on", user = {}, subs = true, deliveries = [], queue = [], notifications = [] } = {}) {
  const browser = makeBrowserSubscription();
  return {
    app_config: [
      { key: "push_enabled", value: flag },
      { key: PUSH_CURSOR_KEY, value: { at: "2026-10-13T11:59:00.000Z", id: null }, updated_at: "v1" },
    ],
    users: [{ id: "u1", language: "en", timezone: "Europe/Copenhagen", push_prefs: {}, role: "manager", is_beta_tester: false, ...user }],
    push_subscriptions: subs
      ? [{ id: "s1", user_id: "u1", endpoint: "https://push.example.invalid/1", ...browser.keys, failure_count: 0 }]
      : [],
    push_deliveries: deliveries,
    push_queue: queue,
    notifications,
    auctions: [],
  };
}

function sentRecorder(result = { status: 201, gone: false, ok: true }) {
  const calls = [];
  const send = async (sub, payload, _vapid, opts) => {
    calls.push({ sub, payload: JSON.parse(payload), opts });
    return result;
  };
  return { calls, send };
}

const SWEEP_NOW = new Date("2026-10-13T12:00:00.000Z");
const freshNote = (id, type, extra = {}) => ({
  id, user_id: "u1", type, title: `T ${id}`, message: `M ${id}`, related_id: null,
  created_at: "2026-10-13T11:59:30.000Z", metadata: null, is_read: false, ...extra,
});

test("slukket flag: intet sendes og intet andet end flaget laeses", async () => {
  const supabase = recordingSupabase(baseState({ flag: "off", notifications: [freshNote("n1", "transfer_offer_received")] }));
  const { calls, send } = sentRecorder();
  const result = await runPushSweep({ supabase, now: SWEEP_NOW, env: makeVapidEnv(), send });
  assert.deepEqual(result, { skipped: "flag_off" });
  assert.equal(calls.length, 0);
  assert.deepEqual([...new Set(supabase.tables)], ["app_config"]);
  assert.equal(supabase.state.push_deliveries.length, 0);
});

test("manglende flag-raekke og manglende VAPID-noegler sender heller intet", async () => {
  const noFlag = baseState({ notifications: [freshNote("n1", "transfer_offer_received")] });
  noFlag.app_config = noFlag.app_config.filter((r) => r.key !== "push_enabled");
  const a = sentRecorder();
  assert.deepEqual(await runPushSweep({ supabase: createFakeSupabase(noFlag), now: SWEEP_NOW, env: makeVapidEnv(), send: a.send }), { skipped: "flag_off" });
  const b = sentRecorder();
  const state = baseState({ notifications: [freshNote("n1", "transfer_offer_received")] });
  assert.deepEqual(await runPushSweep({ supabase: createFakeSupabase(state), now: SWEEP_NOW, env: {}, send: b.send }), { skipped: "vapid_missing" });
  assert.equal(a.calls.length + b.calls.length, 0);
});

test("flag on: transfertilbud sendes straks, etaperesultat lander i resumé-koeen, cursoren flytter", async () => {
  const state = baseState({
    notifications: [
      freshNote("n1", "transfer_offer_received", {
        metadata: { titleCode: "push.digest.title", titleParams: {}, messageCode: "push.digest.count.transfers", messageParams: { count: 1 } },
      }),
      freshNote("n2", "stage_result", { created_at: "2026-10-13T11:59:40.000Z" }),
      freshNote("n3", "salary_paid"),
    ],
  });
  const supabase = createFakeSupabase(state);
  const { calls, send } = sentRecorder();
  const result = await runPushSweep({ supabase, now: SWEEP_NOW, env: makeVapidEnv(), send });
  assert.equal(result.sent, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].payload.tag, "transfers");
  assert.equal(calls[0].payload.title, "Since you last looked", "noeglen renderes paa spillerens sprog");
  assert.equal(calls[0].payload.body, "1 transfer offer");
  assert.equal(calls[0].opts.topic, "transfers");
  assert.deepEqual(state.push_queue.map((q) => [q.notification_id, q.reason]), [["n2", "digest"]]);
  assert.deepEqual(state.push_deliveries.map((d) => [d.category, d.status, d.notification_ids]), [["transfers", "sent", ["n1"]]]);
  const cursor = state.app_config.find((r) => r.key === PUSH_CURSOR_KEY);
  assert.equal(cursor.value.id, "n2");
  assert.ok(state.push_subscriptions[0].last_success_at);

  // Naeste tick ser intet nyt: samme notifikation sendes aldrig to gange.
  const again = await runPushSweep({ supabase, now: new Date(SWEEP_NOW.getTime() + MIN), env: makeVapidEnv(), send });
  assert.equal(again.sent, 0);
  assert.equal(calls.length, 1);
});

test("et andet tick har allerede taget cursoren: intet sendes (ingen dubletter under deploy)", async () => {
  const state = baseState({ notifications: [freshNote("n1", "transfer_offer_received")] });
  const fake = createFakeSupabase(state);
  // Simulér at den anden proces flytter cursoren mellem vores laesning og claim.
  const supabase = {
    from(table) {
      const q = fake.from(table);
      if (table !== "app_config") return q;
      return {
        ...q,
        update(payload) {
          state.app_config.find((r) => r.key === PUSH_CURSOR_KEY).updated_at = "v2";
          return q.update(payload);
        },
      };
    },
  };
  const { calls, send } = sentRecorder();
  const result = await runPushSweep({ supabase, now: SWEEP_NOW, env: makeVapidEnv(), send });
  assert.equal(result.scanned, 0);
  assert.equal(calls.length, 0);
});

test("stille timer i sweepen: notifikationen koees som 'quiet' og sendes ikke", async () => {
  const night = new Date("2026-10-13T21:00:00.000Z");
  const state = baseState({ notifications: [freshNote("n1", "transfer_offer_received", { created_at: "2026-10-13T20:59:30.000Z" })] });
  state.app_config[1].value.at = "2026-10-13T20:59:00.000Z";
  const { calls, send } = sentRecorder();
  await runPushSweep({ supabase: createFakeSupabase(state), now: night, env: makeVapidEnv(), send });
  assert.equal(calls.length, 0);
  assert.deepEqual(state.push_queue.map((q) => q.reason), ["quiet"]);
});

test("loft i sweepen: 6 sendte i dag = koe 'cap'", async () => {
  const deliveries = Array.from({ length: PUSH_DAILY_CAP }, (_, i) => ({
    id: `d${i}`, user_id: "u1", category: "transfers", status: "sent", notification_ids: [], sent_at: `2026-10-13T${String(i + 4).padStart(2, "0")}:00:00.000Z`,
  }));
  // En levering fra i gaar taeller ikke med i dagens loft.
  deliveries.push({ id: "old", user_id: "u1", category: "transfers", status: "sent", notification_ids: [], sent_at: "2026-10-12T20:00:00.000Z" });
  const state = baseState({ deliveries, notifications: [freshNote("n1", "auction_won")] });
  const { calls, send } = sentRecorder();
  await runPushSweep({ supabase: createFakeSupabase(state), now: SWEEP_NOW, env: makeVapidEnv(), send });
  assert.equal(calls.length, 0);
  assert.deepEqual(state.push_queue.map((q) => q.reason), ["cap"]);
});

test("resumé-flush: koeede loebsresultater samles i ét push, allerede laeste tælles ikke med", async () => {
  const queued = "2026-10-13T09:00:00.000Z";
  const state = baseState({
    queue: [
      { id: "q1", user_id: "u1", notification_id: "r1", category: "races", reason: "digest", queued_at: queued },
      { id: "q2", user_id: "u1", notification_id: "r2", category: "races", reason: "digest", queued_at: queued },
      { id: "q3", user_id: "u1", notification_id: "r3", category: "races", reason: "digest", queued_at: queued },
    ],
    notifications: [
      { id: "r1", user_id: "u1", type: "stage_result", is_read: false, created_at: "2026-10-13T08:00:00.000Z" },
      { id: "r2", user_id: "u1", type: "stage_result", is_read: false, created_at: "2026-10-13T08:10:00.000Z" },
      { id: "r3", user_id: "u1", type: "stage_result", is_read: true, created_at: "2026-10-13T08:20:00.000Z" },
    ],
  });
  const { calls, send } = sentRecorder();
  const result = await runPushSweep({ supabase: createFakeSupabase(state), now: SWEEP_NOW, env: makeVapidEnv(), send });
  assert.equal(result.digests, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].payload.body, "2 race results");
  assert.equal(calls[0].payload.tag, "races");
  assert.equal(state.push_queue.length, 0);
  assert.deepEqual(state.push_deliveries[0].notification_ids, ["r1", "r2"]);
});

test("beta-stadie: kun beta-testere og admins faar push", async () => {
  const notifications = [freshNote("n1", "transfer_offer_received")];
  const plain = baseState({ flag: "beta", notifications });
  const a = sentRecorder();
  await runPushSweep({ supabase: createFakeSupabase(plain), now: SWEEP_NOW, env: makeVapidEnv(), send: a.send });
  assert.equal(a.calls.length, 0);
  const tester = baseState({ flag: "beta", notifications, user: { is_beta_tester: true } });
  const b = sentRecorder();
  await runPushSweep({ supabase: createFakeSupabase(tester), now: SWEEP_NOW, env: makeVapidEnv(), send: b.send });
  assert.equal(b.calls.length, 1);
});

test("404/410 fra push-tjenesten sletter abonnementet med det samme", async () => {
  const state = baseState({ notifications: [freshNote("n1", "transfer_offer_received")] });
  const { send } = sentRecorder({ status: 410, gone: true, ok: false });
  await runPushSweep({ supabase: createFakeSupabase(state), now: SWEEP_NOW, env: makeVapidEnv(), send });
  assert.equal(state.push_subscriptions.length, 0);
  assert.equal(state.push_deliveries[0].status, "gone");
});

test("spiller uden abonnement: ingen opslag af hans profil, intet koeet", async () => {
  const state = baseState({ subs: false, notifications: [freshNote("n1", "transfer_offer_received")] });
  const { calls, send } = sentRecorder();
  await runPushSweep({ supabase: createFakeSupabase(state), now: SWEEP_NOW, env: makeVapidEnv(), send });
  assert.equal(calls.length, 0);
  assert.equal(state.push_queue.length, 0);
});

// ── #9238 · samlet indstillingsside ──────────────────────────────────────────

test("#9238 nye push-typer: oenskeliste, transfersvar og bestyrelsen har en kategori", () => {
  assert.equal(categoryForType("watchlist_rider_auction").key, "watchlist");
  assert.equal(categoryForType("transfer_offer_accepted").key, "transfers");
  assert.equal(categoryForType("transfer_offer_rejected").key, "transfers");
  assert.equal(categoryForType("board_update").key, "board");
  assert.equal(categoryForType("board_critical").key, "board");
  // Et gemt valg vinder altid over standarden, ogsaa for gamle spillere.
  assert.equal(resolveCategoryPrefs({ categories: { watchlist: true } }).watchlist, true);
  assert.equal(resolveCategoryPrefs({ v: PUSH_PREFS_VERSION, categories: { watchlist: false } }).watchlist, false);
});

test("#9238 stille timer kan slaas fra; til som standard", () => {
  assert.equal(resolveQuietHours({}), true);
  assert.equal(resolveQuietHours(null), true);
  assert.equal(resolveQuietHours({ quietHours: false }), false);
  const night = new Date("2026-10-13T21:30:00.000Z"); // 23:30 i Koebenhavn
  const on = planUserNotifications({ notifications: [note("t1", "transfer_offer_received")], prefs: PREFS, timeZone: "Europe/Copenhagen", sentToday: 0, now: night });
  assert.equal(on.send.length, 0);
  assert.deepEqual(on.queue.map((q) => q.reason), ["quiet"]);
  const off = planUserNotifications({ notifications: [note("t1", "transfer_offer_received")], prefs: PREFS, timeZone: "Europe/Copenhagen", sentToday: 0, now: night, quietHours: false });
  assert.equal(off.send.length, 1);
  const raceRow = { reason: "digest", category: "races", queued_at: new Date(night.getTime() - RACE_DIGEST_SETTLE_MS).toISOString() };
  assert.equal(isDigestDue({ rows: [raceRow], now: night, timeZone: "Europe/Copenhagen", sentToday: 0 }), false);
  assert.equal(isDigestDue({ rows: [raceRow], now: night, timeZone: "Europe/Copenhagen", sentToday: 0, quietHours: false }), true);
});

test("#9238 sweep: gammel push-spiller faar ikke oenskeliste-push uden at have valgt det; ny abonnent goer", async () => {
  const legacy = baseState({ notifications: [freshNote("w1", "watchlist_rider_auction")] });
  const a = sentRecorder();
  await runPushSweep({ supabase: createFakeSupabase(legacy), now: SWEEP_NOW, env: makeVapidEnv(), send: a.send });
  assert.equal(a.calls.length, 0);

  const fresh = baseState({ user: { push_prefs: { v: PUSH_PREFS_VERSION } }, notifications: [freshNote("w1", "watchlist_rider_auction")] });
  const b = sentRecorder();
  await runPushSweep({ supabase: createFakeSupabase(fresh), now: SWEEP_NOW, env: makeVapidEnv(), send: b.send });
  assert.equal(b.calls.length, 1);
  assert.equal(b.calls[0].payload.tag, "watchlist");
  assert.equal(b.calls[0].payload.url, "/auctions");
});

test("#9238 testbesked: kun spillerens egne enheder, taeller ikke i loftet", async () => {
  const state = baseState();
  const { calls, send } = sentRecorder();
  const result = await sendTestPush({ supabase: createFakeSupabase(state), userId: "u1", env: makeVapidEnv(), send, now: SWEEP_NOW });
  assert.equal(result.status, "sent");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].payload.tag, "test");
  assert.equal(calls[0].payload.title, "Test from Cycling Zone");
  assert.equal(state.push_deliveries.length, 0, "testen bogfoeres ikke som en leverance");
  const none = await sendTestPush({ supabase: createFakeSupabase(baseState({ subs: false })), userId: "u1", env: makeVapidEnv(), send, now: SWEEP_NOW });
  assert.equal(none.status, "no_device");
  assert.equal((await sendTestPush({ supabase: createFakeSupabase(state), userId: "u1", env: {}, send, now: SWEEP_NOW })).status, "unavailable");
});

test("#8784 sweep: ny kontrakt-advarsel 5 min efter erstatter pushen lydloest med samlet tekst og taeller ikke i loftet", async () => {
  const earlier = { id: "d0", user_id: "u1", category: "deadlines", notification_ids: ["old1"], sent_at: "2026-10-13T11:55:00.000Z", status: "sent" };
  const oldNote = { ...freshNote("old1", "contract_expiring", { metadata: contractNote("old1", "Anna Berg").metadata }), created_at: "2026-10-13T11:54:00.000Z" };
  const newNote = freshNote("n1", "contract_expiring", { metadata: contractNote("n1", "Bo Dahl").metadata });
  const state = baseState({ deliveries: [earlier], notifications: [oldNote, newNote] });
  const { calls, send } = sentRecorder();
  await runPushSweep({ supabase: createFakeSupabase(state), now: SWEEP_NOW, env: makeVapidEnv(), send });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].payload.tag, "deadline-contract_expiring");
  assert.equal(calls[0].opts.topic, "deadline-contract_expiring");
  assert.equal(calls[0].payload.renotify, false, "inden for 10 min: ingen ny vibration");
  assert.equal(calls[0].payload.title, "2 contracts expiring");
  assert.equal(calls[0].payload.body, "Contracts for Anna Berg and Bo Dahl end soon.");
  const update = state.push_deliveries.find((d) => d.id !== "d0");
  assert.equal(update.category, "deadlines_update", "lydloese opdateringer bogfoeres uden for loftet");
  assert.equal(state.push_queue.length, 0);
  assert.equal(state.notifications.length, 2, "indbakken er uaendret");

  // 10 min efter den vibrerende push maa samme frist vibrere igen.
  const later = { ...earlier, sent_at: "2026-10-13T11:49:00.000Z" };
  const next = baseState({ deliveries: [later], notifications: [oldNote, newNote] });
  const b = sentRecorder();
  await runPushSweep({ supabase: createFakeSupabase(next), now: SWEEP_NOW, env: makeVapidEnv(), send: b.send });
  assert.equal(b.calls.length, 1);
  assert.equal(b.calls[0].payload.renotify, true);
  assert.equal(next.push_deliveries.find((d) => d.id !== "d0").category, "deadlines");
});

// ── #9514: sæsonskiftets push ────────────────────────────────────────────────

const missingNote = (id, squad, count, seasonNumber = 7) => freshNote(id, "squad_below_minimum", {
  metadata: {
    squad, seasonNumber, titleCode: "notif.squadBelowMinimum.titleJunior", messageCode: "notif.squadBelowMinimum.messageJunior",
    titleParams: {}, messageParams: { count, min: 6 },
  },
});
const meetingNote = freshNote("m1", "board_update", {
  metadata: {
    titleCode: "notif.boardMandateOpened.title", titleParams: {},
    messageCode: "notif.boardMandateOpened.messageNoChairman", messageParams: { season: 7, days: 5 },
  },
});
const reseedNote = freshNote("m2", "board_update", {
  metadata: { titleCode: "notif.poolReseeded.title", titleParams: {}, messageCode: "notif.poolReseeded.message", messageParams: { pool: "A" } },
});

async function seasonPush({ stage, user = {}, notifications }) {
  const state = baseState({ user: { language: "da", push_prefs: { categories: { board: true } }, ...user }, notifications });
  if (stage) state.app_config.push({ key: "season_digest_9514", value: stage });
  const { calls, send } = sentRecorder();
  await runPushSweep({ supabase: createFakeSupabase(state), now: SWEEP_NOW, env: makeVapidEnv(), send });
  return calls.map((c) => ({ title: c.payload.title, body: c.payload.body }));
}

test("#9514 push: skiftets hold og årsmøde giver én push hver med de godkendte tekster", async () => {
  const sent = await seasonPush({ stage: "on", notifications: [missingNote("n1", "junior", 4), meetingNote, reseedNote] });
  assert.equal(sent.length, 2);
  assert.ok(sent.some((p) => p.title === "Juniorholdet mangler 2 ryttere" && p.body === "4 ryttere. Der skal 6 til for at stille til start."));
  assert.ok(sent.some((p) => p.title === "Bestyrelsen venter på dit svar" && p.body === "Årsmødet er indkaldt. Du har 5 dage til at godkende målene."));
});

test("#9514 push: årsmødet skjuler ikke en alvorlig besked fra bestyrelsen", async () => {
  const pullout = freshNote("m0", "board_critical", { title: "Sponsoren trækker sig", message: "Alvorlig besked" });
  for (const notifications of [[pullout, meetingNote], [meetingNote, pullout, reseedNote]]) {
    const sent = await seasonPush({ stage: "on", notifications });
    assert.deepEqual(sent, [{ title: "Sponsoren trækker sig", body: "Alvorlig besked" }]);
  }
});

test("#9514 push: flere hold uden ryttere nok står i samme push", async () => {
  const sent = await seasonPush({ stage: "on", notifications: [missingNote("n1", "u23", 5), missingNote("n2", "junior", 0)] });
  assert.deepEqual(sent, [{
    title: "2 hold mangler ryttere",
    body: "U23-holdet: 5 ryttere og Juniorholdet: ingen ryttere. Der skal 6 til for at stille til start.",
  }]);
});

test("#9514 push: en ulæst holdbesked skjuler ikke hastebeskeden før løbsstart", async () => {
  for (const [slot, text] of [["3h", "inden for 3 timer"], ["24h", "inden for 24 timer"]]) {
    const { type, metadata } = buildSeniorStartNotification({ candidate: { slot, seniorCount: 4, missing: 2, gameDay: 3 }, seasonNumber: 7 });
    const urgent = freshNote("n2", type, { metadata });
    const [sent, ...rest] = await seasonPush({ stage: "on", notifications: [missingNote("n1", "junior", 4), urgent] });
    assert.deepEqual(rest, []);
    assert.equal(sent.title, "Du mangler seniorryttere");
    assert.ok(sent.body.includes(text), `${slot}: ${sent.body}`);
  }
});

test("#9514 push: årsmødet skjuler ikke en nyere besked, der ikke hører til skiftet", async () => {
  const debt = freshNote("m3", "board_update", { metadata: { titleCode: "notif.debtWarning.title", messageCode: "notif.debtWarning.message" } });
  const [sent, ...rest] = await seasonPush({ stage: "on", notifications: [meetingNote, debt] });
  assert.deepEqual(rest, []);
  assert.match(sent.title, /Negativ saldo/);
});

test("#9514 push: slukket kontakt og spiller uden for beta får de hidtidige tekster", async () => {
  for (const stage of [null, "off", "beta"]) {
    const sent = await seasonPush({ stage, notifications: [missingNote("n1", "junior", 4)] });
    assert.deepEqual(sent.map((p) => p.title), ["Juniorholdet er under løbs-minimum"], String(stage));
  }
  const tester = await seasonPush({ stage: "beta", user: { is_beta_tester: true }, notifications: [missingNote("n1", "junior", 4)] });
  assert.equal(tester[0].title, "Juniorholdet mangler 2 ryttere");
});

test("#9514 push: en besked uden tal falder tilbage til sin egen tekst", async () => {
  const bare = freshNote("n1", "squad_below_minimum", { metadata: { squad: "junior", seasonNumber: 7 } });
  assert.deepEqual(await seasonPush({ stage: "on", notifications: [bare] }), [{ title: "T n1", body: "M n1" }]);
});


// ── #8784 · Rytteren foerst, to knapper, og "Skal handles" paa ikonet ────────

const AUCTION_ID = "3f2b8c1e-1111-4222-8333-944445555666";
const categoryByKey = (key) => PUSH_CATEGORIES.find((c) => c.key === key);
const MY_TEAM = "team-me";
const openAuction = (extra = {}) => ({ id: AUCTION_ID, calculated_end: "2026-10-13T12:04:20.000Z", status: "active", current_bidder_id: "team-other", ...extra });
const inFourMinutes = new Map([[AUCTION_ID, openAuction()]]);
const outbidNote = (extra = {}) => freshNote("o1", "auction_outbid", {
  related_id: AUCTION_ID,
  metadata: {
    titleCode: "notif.transfer.auctionOutbid.title",
    messageCode: "notif.transfer.bidReceived.message",
    messageParams: { riderName: "Anna Berg", bidderName: "Example Cycling", amount: 214000 },
  },
  ...extra,
});
const auctionPayload = (notification, { language = "en", key = "auctions", auctions = inFourMinutes, viewerTeamId = MY_TEAM } = {}) =>
  buildInstantPayload({ category: categoryByKey(key), notifications: [notification], language, badge: 2, auctions, now: SWEEP_NOW, viewerTeamId });

test("#8784 overbudt: rytterens navn foerst, tid tilbage og budet, EN og DA", () => {
  const en = auctionPayload(outbidNote());
  assert.equal(en.title, "Anna Berg: you've been outbid, 4 minutes left");
  assert.equal(en.body, "Example Cycling bids 214,000 CZ$.");
  const da = auctionPayload(outbidNote(), { language: "da" });
  assert.equal(da.title, "Anna Berg: du er overbudt, 4 minutter tilbage");
  assert.equal(da.body, "Example Cycling byder 214.000 CZ$.");
  assert.equal(en.tag, "auctions");
  assert.equal(en.badge, 2);
  assert.equal("unread" in en, false);
});

test("#8784 alle fem sprog starter med rytteren og har to korte knapper", () => {
  for (const language of ["en", "da", "fr", "es", "nl"]) {
    const p = auctionPayload(outbidNote(), { language });
    assert.ok(p.title.startsWith("Anna Berg"), `${language}: ${p.title}`);
    assert.match(p.title, /4/, language);
    assert.doesNotMatch(p.title + p.body, /[{}]|push\./, `${language}: ingen raa noegler`);
    assert.deepEqual(p.actions.map((a) => a.action), ["bid", "open"]);
    for (const a of p.actions) assert.ok(a.title.length > 0 && !a.title.includes("push."), `${language}: ${a.title}`);
  }
});

test("#8784 knapperne aabner kun auktionen: intet beloeb, intet bud i linket", () => {
  const p = auctionPayload(outbidNote());
  assert.deepEqual(p.actions, [
    { action: "bid", title: "Bid again", url: `/auctions?auction=${AUCTION_ID}&bid=1` },
    { action: "open", title: "Open auction", url: `/auctions?auction=${AUCTION_ID}` },
  ]);
  assert.equal(p.url, `/auctions?auction=${AUCTION_ID}`, "telefoner uden knapper aabner auktionen");
  for (const url of [p.url, ...p.actions.map((a) => a.url)]) assert.doesNotMatch(url, /214|amount/);
  assert.equal(auctionUrl("a&b=c"), "/auctions?auction=a%26b%3Dc");
});

test("#8784 auktionen er slut eller ukendt: ingen tid og ingen knapper, men stadig et link", () => {
  const ended = new Map([[AUCTION_ID, { id: AUCTION_ID, calculated_end: "2026-10-13T11:59:59.000Z" }]]);
  for (const auctions of [ended, new Map()]) {
    const p = auctionPayload(outbidNote(), { auctions });
    assert.equal(p.title, "Anna Berg: you've been outbid");
    assert.equal("actions" in p, false);
    assert.equal(p.url, `/auctions?auction=${AUCTION_ID}`);
  }
});

test("#8784 (kontrol 18/12): annulleret, afsluttet, foerer igen eller ukendt hold: ingen tid og ingen 'Byd igen'", () => {
  const cases = [
    ["annulleret", openAuction({ status: "cancelled" }), MY_TEAM],
    ["afsluttet", openAuction({ status: "completed" }), MY_TEAM],
    ["foerer igen", openAuction({ current_bidder_id: MY_TEAM }), MY_TEAM],
    ["ukendt hold", openAuction(), null],
    ["ingen aktuel budgiver", openAuction({ current_bidder_id: null }), MY_TEAM],
  ];
  for (const [label, auction, viewerTeamId] of cases) {
    const p = auctionPayload(outbidNote(), { auctions: new Map([[AUCTION_ID, auction]]), viewerTeamId });
    assert.equal(p.title, "Anna Berg: you've been outbid", label);
    assert.equal("actions" in p, false, label);
    assert.equal(p.url, `/auctions?auction=${AUCTION_ID}`, label);
  }
  // Forlaenget og stadig overbudt: tid og knapper.
  const extended = auctionPayload(outbidNote(), { auctions: new Map([[AUCTION_ID, openAuction({ status: "extended" })]]) });
  assert.equal(extended.actions.length, 2);
  assert.equal(canBidAgain(openAuction(), MY_TEAM), true);
});

test("#8784 et autobud der holdt foeringen kaldes aldrig overbudt og faar ingen knapper", () => {
  const raised = outbidNote({
    type: "auction_proxy_outbid",
    metadata: { titleCode: "notif.autoBidRaised.title", messageCode: "notif.autoBidRaised.message", messageParams: { riderName: "Anna Berg", amount: 220000 } },
  });
  const p = auctionPayload(raised);
  assert.ok(p.title.startsWith("Anna Berg: "), p.title);
  assert.doesNotMatch(p.title, /you've been outbid/);
  assert.equal("actions" in p, false);

  const exhausted = auctionPayload(outbidNote({
    type: "auction_proxy_outbid",
    metadata: { titleCode: "notif.autoBidExhausted.title", messageCode: "notif.autoBidExhausted.message", messageParams: { riderName: "Anna Berg" } },
  }));
  assert.equal(exhausted.title, "Anna Berg: you've been outbid, 4 minutes left");
  assert.equal(exhausted.actions.length, 2);
  assert.doesNotMatch(exhausted.body, /NaN|undefined/);
});

test("#8784 vundet auktion og oenskeliste: rytteren foerst, egen tekst, link til auktionen", () => {
  const won = auctionPayload(freshNote("w1", "auction_won", {
    related_id: AUCTION_ID,
    metadata: { titleCode: "notif.auction.wonTitle", messageParams: { rider: "Anna Berg" } },
  }));
  assert.ok(won.title.startsWith("Anna Berg: "), won.title);
  assert.equal("actions" in won, false);
  const watch = auctionPayload(freshNote("w2", "watchlist_rider_auction", {
    related_id: AUCTION_ID, metadata: { messageParams: { riderName: "Bo Dahl" } },
  }), { key: "watchlist", auctions: new Map() });
  assert.equal(watch.title, "Bo Dahl: T w2");
  assert.equal(watch.tag, "watchlist");
  assert.equal(watch.url, `/auctions?auction=${AUCTION_ID}`);
  const nameless = auctionPayload(freshNote("w3", "auction_won"));
  assert.equal(nameless.title, "T w3", "uden navn: beskedens egen titel");
  assert.equal(nameless.url, "/auctions");
});

test("#8784 formatTimeLeft: minutter, sekunder under et minut, null naar tiden er gaaet", () => {
  assert.equal(formatTimeLeft("2026-10-13T12:04:59.000Z", SWEEP_NOW, "en"), "4 minutes");
  assert.equal(formatTimeLeft("2026-10-13T12:00:40.000Z", SWEEP_NOW, "en"), "40 seconds");
  assert.equal(formatTimeLeft("2026-10-13T12:00:00.000Z", SWEEP_NOW, "en"), null);
  assert.equal(formatTimeLeft(null, SWEEP_NOW, "en"), null);
});

test("#9580 tiden skrives helt ud paa alle fem sprog: ingen 'min.', 'sek.' eller andre forkortelser", () => {
  const ends = ["2026-10-13T12:04:59.000Z", "2026-10-13T12:00:40.000Z", "2026-10-13T12:00:01.000Z", "2026-10-13T17:30:00.000Z", "2026-10-16T13:00:00.000Z"];
  assert.equal(formatTimeLeft(ends[0], SWEEP_NOW, "da"), "4 minutter");
  assert.equal(formatTimeLeft(ends[1], SWEEP_NOW, "da"), "40 sekunder");
  assert.equal(formatTimeLeft(ends[2], SWEEP_NOW, "en"), "1 second");
  assert.equal(formatTimeLeft(ends[3], SWEEP_NOW, "en"), "5 hours");
  assert.equal(formatTimeLeft(ends[3], SWEEP_NOW, "da"), "5 timer");
  assert.equal(formatTimeLeft(ends[4], SWEEP_NOW, "en"), "3 days");
  for (const language of ["en", "da", "fr", "es", "nl"]) {
    for (const end of ends) {
      const text = formatTimeLeft(end, SWEEP_NOW, language);
      assert.doesNotMatch(text, /\.|(^|\s)(min|sek|sec|seg|s|h|t|d|u)(\s|$)/i, `${language}: ${text}`);
    }
  }
});

test("#9580 oenskeliste og autobud der holdt: en aaben auktion viser tiden tilbage, en vundet goer ikke", () => {
  const inFiveHours = new Map([[AUCTION_ID, openAuction({ calculated_end: "2026-10-13T17:30:00.000Z" })]]);
  const watchNote = freshNote("w2", "watchlist_rider_auction", { related_id: AUCTION_ID, metadata: { messageParams: { riderName: "Bo Dahl" } } });
  assert.equal(auctionPayload(watchNote, { key: "watchlist", auctions: inFiveHours }).title, "Bo Dahl: T w2, 5 hours left");
  assert.equal(auctionPayload(watchNote, { key: "watchlist", auctions: inFiveHours, language: "da" }).title, "Bo Dahl: T w2, 5 timer tilbage");
  const raised = outbidNote({
    type: "auction_proxy_outbid",
    metadata: { titleCode: "notif.autoBidRaised.title", messageCode: "notif.autoBidRaised.message", messageParams: { riderName: "Anna Berg", amount: 220000 } },
  });
  assert.match(auctionPayload(raised).title, /^Anna Berg: .+, 4 minutes left$/);
  for (const language of ["en", "da", "fr", "es", "nl"]) {
    const p = auctionPayload(watchNote, { key: "watchlist", auctions: inFiveHours, language });
    assert.doesNotMatch(p.title, /[{}]|push\./, `${language}: ${p.title}`);
  }
  // Lukket eller ukendt auktion: ingen tid, kun rytteren og titlen.
  for (const auctions of [new Map([[AUCTION_ID, openAuction({ status: "completed" })]]), new Map()]) {
    assert.equal(auctionPayload(watchNote, { key: "watchlist", auctions }).title, "Bo Dahl: T w2");
  }
  const won = auctionPayload(freshNote("w1", "auction_won", {
    related_id: AUCTION_ID, metadata: { titleCode: "notif.auction.wonTitle", messageParams: { rider: "Anna Berg" } },
  }), { auctions: new Map([[AUCTION_ID, openAuction({ status: "completed" })]]) });
  assert.doesNotMatch(won.title, /left/);
});

// Faelles-fake'en kender ikke PostgREST' .or(); her laegges den til paa de to
// tabeller, "Skal handles" laeser, saa selve getPendingInboxItems koeres.
function withOr(supabase, rows, { fail = false } = {}) {
  return {
    ...supabase,
    from(table) {
      if (table !== "transfer_offers" && table !== "swap_offers") return supabase.from(table);
      let filter = "";
      const q = {
        select: () => q,
        or: (value) => { filter = value; return q; },
        in: () => q,
        order: async () => fail
          ? { data: null, error: new Error("nede") }
          : { data: (rows[table] ?? []).filter((r) => Object.entries(r).some(([k, v]) => filter.includes(`${k}.eq.${v}`))), error: null },
      };
      return q;
    },
  };
}

test("#8784 sweep: ikonets tal er 'Skal handles', ikke ulaeste; fejler opslaget, sendes beskeden stadig", async () => {
  const build = () => {
    const state = baseState({ notifications: [outbidNote(), freshNote("x1", "race_result"), freshNote("x2", "race_result")] });
    state.teams = [{ id: "team-1", user_id: "u1" }];
    state.auctions = [{ id: AUCTION_ID, calculated_end: "2026-10-13T12:00:40.000Z", status: "active", current_bidder_id: "team-2" }];
    return state;
  };
  const offers = { transfer_offers: [
    { id: "t1", status: "pending", seller_team_id: "team-1", buyer_team_id: "team-2" },
    { id: "t2", status: "pending", seller_team_id: "team-2", buyer_team_id: "team-1" },
    { id: "t3", status: "pending", seller_team_id: "team-3", buyer_team_id: "team-2" },
  ] };
  const a = sentRecorder();
  await runPushSweep({ supabase: withOr(createFakeSupabase(build()), offers), now: SWEEP_NOW, env: makeVapidEnv(), send: a.send });
  const push = a.calls.find((c) => c.payload.tag === "auctions");
  assert.equal(push.payload.badge, 1, "ét tilbud venter paa spillerens svar; de ulaeste taeller ikke");
  assert.equal(push.payload.title, "Anna Berg: you've been outbid, 40 seconds left");

  const b = sentRecorder();
  await runPushSweep({ supabase: withOr(createFakeSupabase(build()), offers, { fail: true }), now: SWEEP_NOW, env: makeVapidEnv(), send: b.send });
  const failed = b.calls.find((c) => c.payload.tag === "auctions");
  assert.equal(failed.payload.badge, null, "ukendt tal: ikonet roeres ikke");
});
