// #9081: hvilken vej skal samtykket synkes ved login? Serveren (posthogServer.ts,
// journeyMilestones.ts) kender kun users.consent_preferences. Den maa aldrig
// sende et event, som klienten ikke selv ville sende. Derfor skal en lokal
// afvisning altid ende i DB, ogsaa naar DB allerede har en aeldre accept (fx en
// afvisning hvor DB-skrivningen fejlede, eller en accept fra en anden enhed foer
// afvisningen her).
//
//   "use-remote": DB-vaerdien gaelder og skrives ned lokalt (som foer).
//   "push-local": den lokale vaerdi skrives til DB (en lokal afvisning, der er
//                 nyere end DB-vaerdien, uanset om DB siger ja eller et aeldre nej).
//   "none": intet at synke.

export type ConsentShape = { analytics?: boolean; updated_at?: string | null } | null | undefined;
export type ConsentSyncAction = "use-remote" | "push-local" | "none";

type ConsentLocks = { request(name: string, run: () => void): Promise<void> };

// Alle faner skal tage samme lås, også når en fane gemmer et direkte valg.
// Kun lageret venter. En tilbagetrækning i hukommelsen gælder straks.
export async function withConsentLock(
  update: (locked: boolean) => void,
  locks?: ConsentLocks | null,
): Promise<void> {
  let started = false;
  try {
    const manager = locks === undefined ? globalThis.navigator?.locks : locks;
    if (manager?.request) {
      await manager.request("cz_consent_v1", () => {
        started = true;
        update(true);
      });
      return;
    }
  } catch (error) {
    // En browser kan afvise låsen. Gentag aldrig en påbegyndt skrivning.
    if (started) throw error;
  }
  update(false);
}

type Choices = { analytics: boolean; marketing: boolean; email_marketing: boolean; updated_at: string | null };
export const optionalCategories = ["analytics", "marketing", "email_marketing"] as const;

// Afslag skrives før låsen, fordi fanen kan lukke i køen. Med en delt nøgle
// kunne et nyt afslag lande mellem en anden fanes getItem og removeItem.
const withdrawalPrefix = "cz_consent_v1:withdraw:";
type WithdrawalStorage = Pick<Storage, "length" | "key" | "getItem">;

export function recordWithdrawals(previous: Choices, next: Choices, storage: Pick<Storage, "setItem">) {
  for (const key of optionalCategories) {
    if (previous[key] && !next[key] && next.updated_at) {
      storage.setItem(`${withdrawalPrefix}${key}:${crypto.randomUUID()}`, next.updated_at);
    }
  }
}

function* pendingWithdrawals(storage: WithdrawalStorage) {
  for (let i = 0; i < storage.length; i++) {
    const name = storage.key(i);
    if (!name?.startsWith(withdrawalPrefix)) continue;
    const category = name.slice(withdrawalPrefix.length).split(":")[0];
    const key = optionalCategories.find(k => k === category);
    if (!key) continue;
    const at = storage.getItem(name);
    if (at !== null) yield { key, name, at };
  }
}

// Kun markører, der fandtes ved klikket, kan afløses. Sammenlign med
// klikkets egen tid, aldrig en nyere tid flettet ind fra en anden kategori.
export function supersededWithdrawals(
  previous: Choices, draft: Choices, replaceAll: boolean, storage: WithdrawalStorage,
) {
  const superseded = new Set<string>();
  for (const { key, name, at } of pendingWithdrawals(storage)) {
    if (!replaceAll && previous[key] === draft[key]) continue;
    if (!at || !draft.updated_at) continue;
    if (Date.parse(draft.updated_at) > Date.parse(at) || (!draft[key] && at === draft.updated_at)) {
      superseded.add(name);
    }
  }
  return superseded;
}

export function withPendingWithdrawals<T extends Choices>(
  stored: T, storage: WithdrawalStorage, superseded?: ReadonlySet<string>,
): T {
  const next = { ...stored };
  for (const { key, name, at } of pendingWithdrawals(storage)) {
    if (superseded?.has(name)) continue;
    next[key] = false;
    next.updated_at = newerTimestamp(at, next.updated_at);
  }
  return next;
}

// Banneret sender hele kladden. Et uændret ja må ikke genindføre et samtykke,
// der er trukket tilbage i en anden fane, mens kladden var åben.
export function mergeConsentDraft<T extends Choices>(previous: T, draft: T, stored: T): T {
  const next = { ...draft };
  for (const key of optionalCategories) {
    if (previous[key] && !stored[key]) next[key] = false;
    if (!next[key] && !stored[key]) next.updated_at = newerTimestamp(next.updated_at, stored.updated_at);
  }
  return next;
}

// En besked fra en anden fane må kun slukke. Kopiér aldrig dens øvrige ja'er.
export function revokeStoredGrants<T extends Choices>(
  incoming: T,
  read: () => T | null,
  write: (value: T) => void,
  locks?: ConsentLocks | null,
): Promise<void> {
  return withConsentLock(() => {
    const stored = read();
    if (!stored) return;
    const denied = optionalCategories.filter((key) => stored[key] && !incoming[key]);
    if (!denied.length) return;
    const next = { ...stored, updated_at: newerTimestamp(incoming.updated_at, stored.updated_at) };
    for (const key of denied) next[key] = false;
    write(next);
  }, locks);
}

export function newerTimestamp(a: string | null, b: string | null) {
  if (!a) return b;
  if (!b) return a;
  return Date.parse(a) >= Date.parse(b) ? a : b;
}

function isNewer(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a) return false;
  if (!b) return true;
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (!Number.isFinite(ta)) return false;
  if (!Number.isFinite(tb)) return true;
  return ta >= tb;
}

function isStrictlyNewer(a: string | null | undefined, b: string | null | undefined): boolean {
  return isNewer(a, b) && !isNewer(b, a);
}

export function resolveConsentSync(local: ConsentShape, remote: ConsentShape): ConsentSyncAction {
  if (!remote) return local ? "push-local" : "none";
  if (!local) return "use-remote";
  if (local.analytics === false) {
    // En lokal afvisning, der er nyere end (eller lige saa ny som) en accept i DB,
    // maa ikke overskrives: den skubbes op, saa serveren ogsaa respekterer den.
    if (remote.analytics === true && isNewer(local.updated_at, remote.updated_at)) return "push-local";
    // #9020 (kontrol 5): heller ikke et AELDRE nej maa erstatte den seneste
    // afvisning. Ellers faar den lokale afvisning DB'ens gamle tidsstempel, og
    // et ja, der er nyere end det men aeldre end tilbagetraekningen, vinder ved
    // naeste synk. Kun strengt nyere, saa en ens vaerdi ikke skubbes i ring.
    if (remote.analytics === false && isStrictlyNewer(local.updated_at, remote.updated_at)) return "push-local";
  }
  return "use-remote";
}
