// #8784 · Maaling af push-tragten (spor 10, forslag 1, dirigent-go 5/12).
//
// Foer dette vidste vi kun, hvem der HAVDE et abonnement. Om tilbuddet blev
// vist, om bundpladsen blokerede det, og om spilleren sagde nej i vores UI
// eller i browserens dialog, laa kun i localStorage. Disse events lukker det
// hul, saa vi kan se hvor tragten laekker foer vi aendrer opt-in-flowet.
//
// Baerer KUN {context, platform, outcome/support/permission/subscribed}:
// aldrig endpoint, noegler eller id'er. Gaar gennem logEvent(), saa samme
// samtykke-gate som alle andre player_events gaelder.
import { logEvent } from "../../lib/logEvent.js";
import { isIosDevice } from "../installPrompt.ts";
import type { EnableOutcome } from "./pushApi.ts";
import { optInOutcome, pushPlatform, type PushPlatform, type PushSupport } from "./pushSupport.ts";

export type PushOptInContext = "auction_bid" | "profile" | "inbox";
export type PushOptInOutcome = "accepted" | "not_now" | "browser_dismissed" | "browser_blocked" | "unsupported" | "error";

function currentPlatform(): PushPlatform {
  try {
    const nav = window.navigator;
    return pushPlatform(nav.userAgent ?? "", isIosDevice(nav.userAgent ?? "", nav.maxTouchPoints ?? 0));
  } catch {
    return "desktop";
  }
}

function currentPermission(): NotificationPermission | null {
  try {
    return typeof Notification === "function" ? Notification.permission : null;
  } catch {
    return null;
  }
}

/** Kontekst-tilbuddet blev besluttet (alle regler sagde ja). */
export function logPushOptInOffered(context: PushOptInContext): void {
  logEvent("push_optin_offered", { context, platform: currentPlatform() });
}

/** Tilbuddet blev faktisk vist (bundpladsen blev givet). offered - shown = blokeret af andre bannere. */
export function logPushOptInShown(context: PushOptInContext): void {
  logEvent("push_optin_shown", { context, platform: currentPlatform() });
}

export function logPushOptInAnswered(context: PushOptInContext, outcome: PushOptInOutcome): void {
  logEvent("push_optin_answered", { context, outcome, platform: currentPlatform() });
}

/** Spilleren tryk "Turn on push" og browseren svarede: maaler resultatet af selve kaldet. */
export function logPushEnableResult(context: PushOptInContext, result: EnableOutcome): void {
  logPushOptInAnswered(context, optInOutcome(result, currentPermission()));
}

/** Notifikations-fanen blev aabnet: hvor mange KAN slaa push til, hvor mange er blokeret. */
export function logPushSettingsViewed(support: PushSupport, subscribed: boolean): void {
  logEvent("push_settings_viewed", { support, subscribed, permission: currentPermission(), platform: currentPlatform() });
}

export function logPushTurnedOff(context: PushOptInContext): void {
  logEvent("push_turned_off", { context, platform: currentPlatform() });
}
