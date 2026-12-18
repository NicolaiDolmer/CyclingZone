// #9514 · Ens beskeder samles til én linje i Indbakken.
//
// Samlingen sker, når listen VISES, ikke når beskederne skrives. Hver besked
// beholder sin egen række i databasen, så
//   - intet kan gå tabt: rækkerne vises i detaljerne under den samlede linje
//   - "markér læst" og "slet" rammer præcis de rækker, linjen dækker
//   - backendens dedup og samtidige underskrifter er uændrede
//   - beskeder, der allerede ligger der, samles også, og kontakten kan slås fra.
//
// En samlet linje har samme form som bøtterne i groupNotifications.js
// (kind: "aggregate") plus `digest`, så siden tegner den med samme række.
//
// FILEN FINDES TO STEDER og skal være ens: frontend/src/lib/ og backend/lib/.
// Push sætter app-ikonets tal, så backenden skal tælle linjer præcis som
// Indbakken, og i drift findes kun backend/. Derfor ingen imports her. Ret
// frontendens fil og kopiér den; backend/lib/inboxDigestGroups.test.js fejler ellers.

export type InboxRow = {
  id: string;
  type: string;
  related_id?: string | null;
  is_read?: boolean | null;
  created_at: string;
  title?: string | null;
  message?: string | null;
  metadata?: Record<string, unknown> | null;
};

export type InboxDigestOptions = { academy?: boolean };

/** Kontakten for underskrifter med akademiet. Ukendt svar = slukket. */
export const CALM_INBOX_FLAG_KEY = "calm_inbox_9514";

export const INBOX_DIGEST_FLAG_KEYS = [CALM_INBOX_FLAG_KEY] as const;

export function digestOptionsFromFlags(flags: Record<string, unknown> | null | undefined): InboxDigestOptions {
  return { academy: flags?.[CALM_INBOX_FLAG_KEY] === true };
}

export type SignedRider = {
  id: string;
  name: string;
  /** Sidste sæson i kontrakten; null når beskederne ikke siger det. */
  endSeason: number | null;
  signedAt: string;
};

/** `link` er der, hvor spilleren kan handle på beskeden. */
export type AcademyDigest = { kind: "academy_signed"; link: string; riders: SignedRider[] };
export type InboxDigest = AcademyDigest;

export type DigestEntry = {
  kind: "aggregate";
  key: string;
  group: InboxDigest["kind"];
  /** Beskedtypen, som linjens ikon og farve tages fra. */
  type: string;
  related_id: null;
  items: InboxRow[];
  count: number;
  latest_at: string;
  earliest_at: string;
  any_unread: boolean;
  digest: InboxDigest;
};

/** To underskrifter hører sammen, når der højst er så lang tid imellem dem. */
export const ACADEMY_SIGNING_GAP_MS = 60 * 60 * 1000;
/** Kontraktvarslet skrives i samme kald som underskriften. */
const CONTRACT_PAIR_MS = 10 * 60 * 1000;

const ACADEMY_SIGNED_CODE = "notif.academySigned.message";

function at(row: InboxRow): number {
  const ms = Date.parse(row.created_at);
  return Number.isFinite(ms) ? ms : 0;
}

function params(row: InboxRow): Record<string, unknown> {
  const value = row.metadata?.messageParams;
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function wholeNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

function makeEntry(digest: InboxDigest, type: string, rows: InboxRow[]): DigestEntry {
  const items = [...rows].sort((a, b) => at(b) - at(a));
  const earliest = items[items.length - 1];
  return {
    kind: "aggregate",
    // Den ældste række er fast, også når en ny underskrift kommer til, så en
    // udfoldet linje bliver ved med at være foldet ud.
    key: `${digest.kind}|${earliest.id}`,
    group: digest.kind,
    type,
    related_id: null,
    items,
    count: items.length,
    latest_at: items[0].created_at,
    earliest_at: earliest.created_at,
    any_unread: items.some((item) => !item.is_read),
    digest,
  };
}

/**
 * Underskrifter med akademiet inden for kort tid, sammen med varslet om at
 * samme rytters kontrakt udløber i sæsonen. Kan rytterens navn ikke læses ud af
 * beskederne (ældre rækker), bliver underskriften stående som sin egen linje.
 */
function academyDigests(rows: InboxRow[]): DigestEntry[] {
  const contracts = rows.filter((row) => row.type === "contract_expiring" && row.related_id);
  const usedContracts = new Set<string>();
  const signings: { rider: SignedRider; rows: InboxRow[] }[] = [];
  const signed = rows
    .filter((row) => row.type === "academy_signed" && row.related_id && row.metadata?.messageCode === ACADEMY_SIGNED_CODE)
    .sort((a, b) => at(a) - at(b));
  for (const row of signed) {
    // Kun varslet fra selve underskriften: samme rytter og samme udløbssæson,
    // det tidsmæssigt nærmeste. Mangler underskriften sin udløbssæson (ældre
    // rækker), parres kun, når der er præcis ét muligt varsel; ellers kunne et
    // senere varsel (fx ved oprykning) blive slugt og slettet med linjen.
    const endSeason = wholeNumber(row.metadata?.contractEndSeason);
    const candidates = contracts
      .filter((candidate) => !usedContracts.has(candidate.id)
        && candidate.related_id === row.related_id
        && Math.abs(at(candidate) - at(row)) <= CONTRACT_PAIR_MS
        && (endSeason == null || wholeNumber(params(candidate).season) === endSeason))
      .sort((a, b) => Math.abs(at(a) - at(row)) - Math.abs(at(b) - at(row)));
    const contract = endSeason == null && candidates.length > 1 ? undefined : candidates[0];
    const name = text(row.metadata?.riderName) ?? (contract ? text(params(contract).rider) : null);
    if (!name) continue;
    if (contract) usedContracts.add(contract.id);
    signings.push({
      rider: {
        id: String(row.related_id),
        name,
        endSeason: wholeNumber(row.metadata?.contractEndSeason) ?? (contract ? wholeNumber(params(contract).season) : null),
        signedAt: row.created_at,
      },
      rows: contract ? [row, contract] : [row],
    });
  }

  const clusters: (typeof signings)[] = [];
  for (const signing of signings) {
    const last = clusters[clusters.length - 1];
    const previous = last?.[last.length - 1];
    if (previous && at(signing.rows[0]) - at(previous.rows[0]) <= ACADEMY_SIGNING_GAP_MS) last.push(signing);
    else clusters.push([signing]);
  }
  return clusters
    .map((cluster) => ({ cluster, rows: cluster.flatMap((signing) => signing.rows) }))
    .filter((entry) => entry.rows.length > 1)
    .map(({ cluster, rows: own }) =>
      makeEntry({ kind: "academy_signed", link: "/team?tab=contracts", riders: cluster.map((signing) => signing.rider) }, "academy_signed", own));
}

export function digestEntries(rows: InboxRow[], options: InboxDigestOptions): DigestEntry[] {
  return options.academy ? academyDigests(rows) : [];
}

/** Antal beskeder, som spilleren ser dem: en samlet linje tæller som én. */
export function countInboxMessages(rows: InboxRow[], options: InboxDigestOptions = {}): { total: number; unread: number } {
  const digests = digestEntries(rows ?? [], options);
  const folded = new Set(digests.flatMap((entry) => entry.items.map((item) => item.id)));
  const rest = (rows ?? []).filter((row) => !folded.has(row.id));
  return {
    total: rest.length + digests.length,
    unread: rest.filter((row) => !row.is_read).length + digests.filter((entry) => entry.any_unread).length,
  };
}

/** Samme udsnit, som Indbakken henter. */
export const INBOX_LIMIT = 200;

/** Ulæste linjer ud fra alle ulæste rækker; dem uden for udsnittet tælles hver for sig. */
export function unreadAsMessages(unreadRows: number, rows: InboxRow[], options: InboxDigestOptions): number {
  const unreadInRows = rows.filter((row) => !row.is_read).length;
  return Math.max(0, unreadRows - unreadInRows) + countInboxMessages(rows, options).unread;
}
