// #9447: efterligner browserens push-API (Notification, serviceWorker,
// PushManager) i en init-script, så indbakkens push-knap kan prøves og
// fotograferes ens i alle tre Playwright-projekter, også iPhone-projektet
// (som installeret app: navigator.standalone = true).
//
// Bruges af 9447-inbox-push-button.spec.ts og 9447-inbox.shots.ts.
import type { Page } from "@playwright/test";

export type PushFake = {
  /** Notification.permission ved sidens start. */
  permission: "default" | "granted" | "denied";
  /** Svaret i browserens dialog, når spilleren trykker på knappen. */
  answer?: "granted" | "denied" | "default";
  /** Enheden abonnerer allerede. */
  subscribed?: boolean;
  /** Tidligere "Ikke nu" fra det gamle indbakkekort (cz.pushInboxCard.v1). */
  dismissals?: { dismissals: number; daysAgo: number } | null;
  /**
   * Prøvens faste ur i ms (AGENTS.md hard rule 16). Kræves sammen med
   * `dismissals`, så "for X dage siden" aldrig regnes fra vægur-tiden.
   */
  now?: number;
};

export async function installPushFake(page: Page, fake: PushFake) {
  if (fake.dismissals && typeof fake.now !== "number") {
    throw new Error("installPushFake: dismissals kræver et fast `now` (AGENTS.md hard rule 16)");
  }
  await page.addInitScript((cfg) => {
    const fakeSub = {
      endpoint: "https://push.example.invalid/e2e",
      options: { applicationServerKey: null },
      toJSON: () => ({ endpoint: "https://push.example.invalid/e2e", keys: { p256dh: "x", auth: "y" } }),
      unsubscribe: async () => true,
    };
    const state = { permission: cfg.permission, sub: cfg.subscribed ? fakeSub : null };
    class FakeNotification {
      static get permission() {
        return state.permission;
      }
      static async requestPermission() {
        state.permission = cfg.answer ?? "granted";
        return state.permission;
      }
    }
    Object.defineProperty(window, "Notification", { value: FakeNotification, configurable: true, writable: true });
    if (!("PushManager" in window)) {
      Object.defineProperty(window, "PushManager", { value: function PushManager() {}, configurable: true });
    }
    const reg = {
      scope: "/",
      pushManager: {
        getSubscription: async () => state.sub,
        subscribe: async () => {
          state.sub = fakeSub;
          return fakeSub;
        },
      },
    };
    const sw = {
      controller: null,
      ready: Promise.resolve(reg),
      getRegistration: async () => reg,
      getRegistrations: async () => [reg],
      register: async () => reg,
      addEventListener() {},
      removeEventListener() {},
    };
    Object.defineProperty(navigator, "serviceWorker", { value: sw, configurable: true });
    Object.defineProperty(navigator, "standalone", { value: true, configurable: true });
    if (cfg.dismissals) {
      window.localStorage.setItem(
        "cz.pushInboxCard.v1",
        JSON.stringify({
          dismissals: cfg.dismissals.dismissals,
          lastDismissedAt: (cfg.now as number) - cfg.dismissals.daysAgo * 24 * 60 * 60 * 1000,
        }),
      );
    }
  }, { ...fake, dismissals: fake.dismissals ?? null, now: fake.now ?? null });
}
