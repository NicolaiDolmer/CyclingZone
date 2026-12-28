/**
 * Rate limiters for write-heavy and abuse-prone HTTP routes.
 *
 * Storage: in-process memory store (day-1, single-instance Railway backend).
 * Multi-instance horizontal scaling will require a shared store (Redis or
 * Supabase-backed) — tracked as a follow-up at the time this lands.
 *
 * Key strategy: authenticated user id when available, otherwise client IP.
 * Mount AFTER `requireAuth`/`requireAdmin` so `req.user.id` is present and
 * one bad actor cannot evict legitimate users from the same egress IP.
 *
 * Thresholds and break-glass are documented in docs/ARCHITECTURE.md.
 */

import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { logRateLimited } from "./rateLimitLog.ts";

const DISABLE_FLAG = process.env.RATE_LIMIT_DISABLED === "1";

// `trust proxy = 1` in server.js makes req.ip resolve to the first hop client.
// ipKeyGenerator normalises IPv6 to a /64 subnet prefix, preventing subnet-
// rotation bypass; IPv4 passes through unchanged.
export function userOrIpKey(req) {
  if (req.user?.id) return `u:${req.user.id}`;
  return `ip:${ipKeyGenerator(req.ip)}`;
}

/** Sekunder til kvoten nulstilles. Hele vinduet er for langt: spilleren skal kun vente det, der er tilbage. */
export function retryAfterSeconds(req, windowMs, now = Date.now()) {
  const left = req.rateLimit?.resetTime instanceof Date ? req.rateLimit.resetTime.getTime() - now : windowMs;
  return Math.min(Math.ceil(windowMs / 1000), Math.max(1, Math.ceil(left / 1000)));
}

function buildLimiter({ name, windowMs, max, message, errorCode }) {
  return rateLimit({
    windowMs,
    limit: max,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    keyGenerator: userOrIpKey,
    skip: () => DISABLE_FLAG,
    handler: (req, res) => {
      logRateLimited(name, req);
      const retryAfter = retryAfterSeconds(req, windowMs);
      res.set("Retry-After", String(retryAfter));
      res.status(429).json({
        // `error` kept as legacy DA fallback; `errorCode` resolves via the
        // frontend errors:api.* namespace so EN players see English (#678).
        error: message,
        errorCode,
        code: "rate_limited",
        limiter: name,
        retry_after_seconds: retryAfter,
      });
    },
  });
}

// Auction bids — bursts are expected near auction close (proxy resolution runs
// in-process and does NOT hit this endpoint). 60/min covers heavy human bidding.
export const bidLimiter = buildLimiter({
  name: "bid",
  windowMs: 60_000,
  max: 60,
  message: "For mange bud på kort tid. Prøv igen om et øjeblik.",
  errorCode: "rate_bid",
});

// Auction create / market writes (transfer create/cancel, swaps, loans,
// finance loans, repay, team settings). Manager workflows are bursty but not
// rapid-fire — 30/min is generous without enabling spam.
export const marketWriteLimiter = buildLimiter({
  name: "market-write",
  windowMs: 60_000,
  max: 30,
  message: "For mange markedshandlinger på kort tid. Vent et øjeblik.",
  errorCode: "rate_market",
});

export const comebackDashboardLimiter = buildLimiter({
  name: "comeback-dashboard",
  windowMs: 60_000,
  max: 20,
  message: "Too many requests in a short time. Wait a moment.",
  errorCode: "rate_request",
});

// Board interactions — proposals, signs, requests, bonus accept/decline, DNA.
// User flow is one decision at a time; tight limit catches scripted abuse.
export const boardWriteLimiter = buildLimiter({
  name: "board-write",
  windowMs: 60_000,
  max: 15,
  message: "For mange bestyrelseshandlinger på kort tid. Vent et øjeblik.",
  errorCode: "rate_board",
});

// Admin writes — single admin operator, but season-end / beta-reset flows fire
// multiple endpoints in rapid succession. 120/min keeps room for legitimate ops.
export const adminWriteLimiter = buildLimiter({
  name: "admin-write",
  windowMs: 60_000,
  max: 120,
  message: "For mange admin-handlinger på kort tid. Vent et øjeblik.",
});

// Training choices (#9369): cells, programs, groups, fatigue rules, week plans.
// They shared marketWriteLimiter's 30/min, so a manager adjusting a whole squad
// was stopped mid-way, and the clicks ate the room for buying and selling.
// Highest real pace measured was 41/min; 90 is about twice that.
export const trainingWriteLimiter = buildLimiter({
  name: "training-write",
  windowMs: 60_000,
  max: 90,
  message: "Too many requests in a short time. Wait a moment.",
  errorCode: "rate_request",
});

// What the page the player is looking at needs (#9369): reads and small clicks
// the page can do without. Kept apart from presencePulseLimiter so
// calls the app makes by itself in many open tabs cannot empty the page.
export const pageLimiter = buildLimiter({
  name: "page",
  windowMs: 60_000,
  max: 120,
  message: "Too many requests in a short time. Wait a moment.",
  errorCode: "rate_request",
});

// Lookups and small clicks an action depends on (#9369): the price that must be on
// screen before "Extend" can be pressed, and marking a notification read. Open tabs
// can empty pageLimiter by themselves, so these have a pool of their own.
export const actionLookupLimiter = buildLimiter({
  name: "action-lookup",
  windowMs: 60_000,
  max: 120,
  message: "Too many requests in a short time. Wait a moment.",
  errorCode: "rate_request",
});

// Private forum switches (#9936): category on/off and mark all read. Only the
// player sees them, so they must not use up forumWriteLimiter's room for posts.
export const forumActionLimiter = buildLimiter({
  name: "forum-action",
  windowMs: 600_000,
  max: 60,
  message: "Too many forum actions in a short time. Try again shortly.",
  errorCode: "rate_forum",
});

// Calls the app makes by itself: presence, login-streak, achievements/check,
// rider-view, seen markers, reminders. Generous ceiling, but it caps a runaway tab.
export const presencePulseLimiter = buildLimiter({
  name: "presence-pulse",
  windowMs: 60_000,
  max: 120,
  message: "For mange forespørgsler på kort tid. Vent et øjeblik.",
  errorCode: "rate_request",
});

// In-game feedback/bug-report submissions (#2602). Low-frequency, deliberate
// action (not a UI poll) — 5/10min is generous for genuine use and still caps
// scripted spam of the (unauthenticated-adjacent, service-role-inserted) table.
// #2602: `message` is English (not the Danish "legacy fallback" other limiters
// carry) — this endpoint has no pre-i18n callers to stay backwards-compatible
// with, and an EN-first raw string avoids a new backend i18n-leak (Refs #1068).
export const feedbackLimiter = buildLimiter({
  name: "feedback",
  windowMs: 600_000,
  max: 5,
  message: "Too many submissions in a short time. Try again shortly.",
  errorCode: "rate_feedback",
});

// Forum writes (#3199) — posts/replies/reports/votes. Deliberate, low-frequency
// player actions; 10/5min allows an active thread participant while capping
// copy-paste spam floods of the shared, all-players-visible surface.
// EN `message` for the same reason as feedbackLimiter (#1068: no pre-i18n callers).
export const forumWriteLimiter = buildLimiter({
  name: "forum-write",
  windowMs: 300_000,
  max: 10,
  message: "Too many forum actions in a short time. Try again shortly.",
  errorCode: "rate_forum",
});

// Billing writes (#4446) — checkout-session og selvbetjenings-portal. Begge
// kalder Alunta, så et hammer-loop koster os et eksternt kald pr. request og
// ikke bare DB-tid. Det er en bevidst ét-klik-handling: 10 pr. 10 min rummer
// rigeligt en fejlet betaling der prøves igen, og lukker scriptet.
// EN `message` af samme grund som feedbackLimiter (#1068: ingen pre-i18n-kaldere).
export const billingLimiter = buildLimiter({
  name: "billing",
  windowMs: 600_000,
  max: 10,
  message: "Too many billing actions in a short time. Try again shortly.",
  errorCode: "rate_billing",
});

// Direct messages between managers (#3200) — 30 pr. 10 min. En almindelig
// samtale er et par beskeder ad gangen; loftet rummer en livlig
// forhandling om et transfertilbud og lukker et spam-script. Bevidst
// LØSERE end forumWriteLimiter (10/5min): forummet er en delt flade hvor
// støj rammer alle, mens en DM kun rammer én modtager, som selv kan blokere.
// EN `message` af samme grund som feedbackLimiter (#1068: ingen pre-i18n-kaldere).
export const dmSendLimiter = buildLimiter({
  name: "dm-send",
  windowMs: 600_000,
  max: 30,
  message: "Too many messages in a short time. Try again shortly.",
  errorCode: "rate_dm",
});

// DM-sidehandlinger (blokér, anmeld, skjul, markér læst). Adskilt fra
// dmSendLimiter, så en spiller der bliver spammet ikke også får spærret
// sin egen blokér-knap af sit eget klikkeri.
export const dmActionLimiter = buildLimiter({
  name: "dm-action",
  windowMs: 600_000,
  max: 60,
  message: "Too many actions in a short time. Try again shortly.",
  errorCode: "rate_dm",
});

// Internal export for tests so they can exercise the same factory without
// hard-coding production thresholds.
export const __testing__ = { buildLimiter, userOrIpKey };
