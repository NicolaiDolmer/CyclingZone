// #6590 · Rene beslutninger for push-opt-in (testet i pushSupport.test.ts).
//
// Spec §3.1: browserens tilladelses-dialog vises ALDRIG ved indlaesning. Vi
// spoerger kun i kontekst (lige efter et bud paa en auktion der slutter i dag)
// og fra Notifikationer-sektionen paa profilsiden, og foerst naar spilleren
// trykker ja i vores egen UI kaldes Notification.requestPermission().
// iOS: web push virker kun i den installerede app, saa der viser vi
// install-vejledningen i stedet for en knap der ikke kan virke.
import { isIosDevice, isStandalone } from "../installPrompt.ts";

// #9238: raekkefoelgen er tabellens paa indstillingssiden (wireframe B).
export const PUSH_CATEGORY_KEYS = ["auctions", "watchlist", "transfers", "deadlines", "races", "academy", "board"] as const;
export type PushCategoryKey = (typeof PUSH_CATEGORY_KEYS)[number];
export type PushCategories = Record<PushCategoryKey, boolean>;

export type PushSupport = "ok" | "unsupported" | "ios-install" | "denied";

export interface PushEnv {
  hasServiceWorker: boolean;
  hasPushManager: boolean;
  hasNotification: boolean;
  permission: NotificationPermission | null;
  isIos: boolean;
  standalone: boolean;
}

export function pushSupportState(env: PushEnv): PushSupport {
  if (env.isIos && !env.standalone) return "ios-install";
  if (!env.hasServiceWorker || !env.hasPushManager || !env.hasNotification) return "unsupported";
  if (env.permission === "denied") return "denied";
  return "ok";
}

export function readPushEnv(win: Window): PushEnv {
  const nav = win.navigator;
  const NotificationApi = (win as Window & { Notification?: typeof Notification }).Notification;
  return {
    hasServiceWorker: "serviceWorker" in nav,
    hasPushManager: "PushManager" in win,
    hasNotification: typeof NotificationApi === "function",
    permission: typeof NotificationApi === "function" ? NotificationApi.permission : null,
    isIos: isIosDevice(nav.userAgent ?? "", nav.maxTouchPoints ?? 0),
    standalone: isStandalone(win),
  };
}

/** VAPID-noeglen (base64url) som Uint8Array til PushManager.subscribe. */
export function urlBase64ToUint8Array(value: string): Uint8Array<ArrayBuffer> {
  const padded = value + "=".repeat((4 - (value.length % 4)) % 4);
  const raw = atob(padded.replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** Er abonnementet lavet med den noegle serveren bruger nu? (Noegle-rotation.) */
export function sameServerKey(current: ArrayBuffer | null | undefined, publicKey: string): boolean {
  if (!current) return false;
  const a = new Uint8Array(current);
  const b = urlBase64ToUint8Array(publicKey);
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Slutter auktionen senere i dag, i spillerens egen kalenderdag? */
export function endsToday(endIso: string | null | undefined, now: Date = new Date()): boolean {
  if (!endIso) return false;
  const end = new Date(endIso);
  if (Number.isNaN(end.getTime()) || end.getTime() <= now.getTime()) return false;
  return (
    end.getFullYear() === now.getFullYear() && end.getMonth() === now.getMonth() && end.getDate() === now.getDate()
  );
}

// ── Kontekst-tilbuddet: hoejst én gang, og aldrig igen efter "Ikke nu" ────────

export const OFFER_STORAGE_KEY = "cz.pushOffer.v1";

export interface OfferState {
  answeredAt: number | null;
}

export function readOfferState(storage: Storage | null): OfferState {
  try {
    const raw = storage?.getItem(OFFER_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as Partial<OfferState>) : null;
    return { answeredAt: typeof parsed?.answeredAt === "number" ? parsed.answeredAt : null };
  } catch {
    return { answeredAt: null };
  }
}

export function writeOfferAnswered(storage: Storage | null, now: number = Date.now()): void {
  try {
    storage?.setItem(OFFER_STORAGE_KEY, JSON.stringify({ answeredAt: now }));
  } catch {
    // Privat vindue/blokeret storage: i vaerste fald spoerges der igen ved naeste bud.
  }
}

export interface OfferContext {
  auctionEnd: string | null | undefined;
  now: Date;
  support: PushSupport;
  permission: NotificationPermission | null;
  offer: OfferState;
  subscribed: boolean;
}

/**
 * Skal tilbuddet vises efter dette bud? Kun naar auktionen slutter i dag, push
 * kan virke her (ikke iOS i browseren), spilleren ikke allerede har svaret (ja
 * eller nej, her eller i browseren) og enheden ikke allerede abonnerer.
 */
export function shouldOfferAfterBid(ctx: OfferContext): boolean {
  if (ctx.support !== "ok") return false;
  if (ctx.permission !== "default") return false;
  if (ctx.offer.answeredAt != null) return false;
  if (ctx.subscribed) return false;
  return endsToday(ctx.auctionEnd, ctx.now);
}

// ── Maaling (#8784): rene hjaelpere til pushTelemetry.ts ─────────────────────

export type PushPlatform = "android" | "ios" | "desktop";

/** Groft enhedsniveau: nok til at se om push lever paa telefonen, intet mere. */
export function pushPlatform(userAgent: string, isIos: boolean): PushPlatform {
  if (isIos) return "ios";
  if (/Android/i.test(userAgent)) return "android";
  return "desktop";
}

/**
 * enablePushOnThisDevice() svarer "denied" baade naar spilleren lukker
 * browserens dialog og naar han blokerer. Tilladelsen bagefter skiller dem ad:
 * "default" = lukket uden svar (kan spoerges igen), "denied" = blokeret.
 */
export function optInOutcome(
  result: "ok" | "denied" | "unsupported" | "error",
  permissionAfter: NotificationPermission | null,
): "accepted" | "browser_dismissed" | "browser_blocked" | "unsupported" | "error" {
  if (result === "ok") return "accepted";
  if (result === "unsupported") return "unsupported";
  if (result === "error") return "error";
  return permissionAfter === "denied" ? "browser_blocked" : "browser_dismissed";
}

// ── Indbakkekortet (#8784, spor 10 forslag A, ejer-ja 5/12) ──────────────────
//
// Et kort oeverst i indbakken til spillere, der ikke har push paa denne enhed.
// "Ikke nu" giver 14 dages pause, og efter 3 gange spoerger kortet ikke mere.
// Browserens egen dialog lukket eller blokeret taeller som et "ikke nu".

export const INBOX_CARD_STORAGE_KEY = "cz.pushInboxCard.v1";
export const INBOX_CARD_PAUSE_MS = 14 * 24 * 60 * 60 * 1000;
export const INBOX_CARD_MAX_DISMISSALS = 3;

export interface InboxCardState {
  dismissals: number;
  lastDismissedAt: number | null;
}

export function readInboxCardState(storage: Storage | null): InboxCardState {
  try {
    const raw = storage?.getItem(INBOX_CARD_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as Partial<InboxCardState>) : null;
    const dismissals = typeof parsed?.dismissals === "number" && parsed.dismissals > 0 ? Math.floor(parsed.dismissals) : 0;
    const lastDismissedAt = typeof parsed?.lastDismissedAt === "number" ? parsed.lastDismissedAt : null;
    return { dismissals, lastDismissedAt };
  } catch {
    return { dismissals: 0, lastDismissedAt: null };
  }
}

export function writeInboxCardDismissed(storage: Storage | null, now: number = Date.now()): void {
  try {
    const prev = readInboxCardState(storage);
    storage?.setItem(INBOX_CARD_STORAGE_KEY, JSON.stringify({ dismissals: prev.dismissals + 1, lastDismissedAt: now }));
  } catch {
    // Blokeret storage: kortet kommer igen naeste gang, hvilket er det mindst skadelige.
  }
}

export interface InboxCardContext {
  now: number;
  support: PushSupport;
  permission: NotificationPermission | null;
  card: InboxCardState;
  subscribed: boolean;
}

/**
 * Skal kortet vises? Kun naar push kan virke her (ikke iOS i browseren, ikke
 * blokeret), browseren endnu ikke er spurgt, enheden ikke abonnerer, og
 * spilleren hverken har sagt "ikke nu" 3 gange eller inden for 14 dage.
 */
export function shouldShowInboxCard(ctx: InboxCardContext): boolean {
  if (ctx.support !== "ok") return false;
  if (ctx.permission !== "default") return false;
  if (ctx.subscribed) return false;
  if (ctx.card.dismissals >= INBOX_CARD_MAX_DISMISSALS) return false;
  if (ctx.card.lastDismissedAt != null && ctx.now - ctx.card.lastDismissedAt < INBOX_CARD_PAUSE_MS) return false;
  return true;
}

/**
 * #8784 · "offered" logges kun, naar banneret faktisk blev monteret. Et ekstra
 * bud, mens banneret allerede staar, maa ikke taelle et tilbud uden et "shown".
 */
export async function logOfferedIfMounted(mount: () => Promise<boolean>, logOffered: () => void): Promise<boolean> {
  const mounted = await mount();
  if (mounted) logOffered();
  return mounted;
}
