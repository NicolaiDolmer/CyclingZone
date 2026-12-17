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
import { groupNotifications } from "./groupNotifications.js";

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

export type InboxDigestOptions = { academy?: boolean; season?: boolean };

/** Kontakten for underskrifter med akademiet. Ukendt svar = slukket. */
export const CALM_INBOX_FLAG_KEY = "calm_inbox_9514";
/** Kontakten for sæsonskiftets beskeder. Ukendt svar = slukket. */
export const SEASON_DIGEST_FLAG_KEY = "season_digest_9514";

export function digestOptionsFromFlags(flags: Record<string, unknown> | null | undefined): InboxDigestOptions {
  return { academy: flags?.[CALM_INBOX_FLAG_KEY] === true, season: flags?.[SEASON_DIGEST_FLAG_KEY] === true };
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

/** Et tal, der ikke står i beskederne, er null, og sætningen udelades. */
export type SeasonDigest = {
  kind: "season_change";
  link: string;
  ended: number;
  started: number;
  rank: number | null;
  rankOrdinal: string | null;
  poolSize: number | null;
  division: number | null;
  nextDivision: number | null;
  sponsorAmount: number | null;
  ridersLeft: number;
  contractsExpiring: number;
  squadPromotions: unknown;
};
/** Bestyrelsens årsmøde: kræver spillerens svar. */
export type BoardDigest = { kind: "board_meeting"; link: string; days: number };
export type MissingSquad = { squad: "senior" | "u23" | "junior"; count: number; min: number };
/** Hold med for få ryttere til at stille til start. */
export type SquadDigest = { kind: "squad_missing"; link: string; squads: MissingSquad[] };
export type InboxDigest = AcademyDigest | SeasonDigest | BoardDigest | SquadDigest;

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

type PlainEntry =
  | { kind: "single"; notification: InboxRow }
  | { kind: "aggregate"; key: string; latest_at: string; items: InboxRow[]; digest?: undefined };
export type InboxEntry = PlainEntry | DigestEntry;

/** To underskrifter hører sammen, når der højst er så lang tid imellem dem. */
export const ACADEMY_SIGNING_GAP_MS = 60 * 60 * 1000;
/** Kontraktvarslet skrives i samme kald som underskriften. */
const CONTRACT_PAIR_MS = 10 * 60 * 1000;

/** Skiftets beskeder skrives samlet; rækker længere væk hører ikke til det. */
export const SEASON_CHANGE_WINDOW_MS = 6 * 60 * 60 * 1000;

/** Bestyrelsens og puljernes beskeder fra selve skiftet, som ikke kræver svar. */
const SEASON_BOARD_CODES = new Set([
  "notif.divisionPromoted.message",
  "notif.divisionRelegated.message",
  "notif.poolReseeded.message",
  "notif.boardSeasonReport.messageGain",
  "notif.boardSeasonReport.messageLoss",
  "notif.boardMidReview.message",
  "notif.boardPlanExpired.message",
]);
const BOARD_MEETING_CODES = new Set(["notif.boardMandateOpened.messageWithChairman", "notif.boardMandateOpened.messageNoChairman"]);
const SQUADS = ["senior", "u23", "junior"] as const;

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
    const contract = contracts.find((candidate) => !usedContracts.has(candidate.id)
      && candidate.related_id === row.related_id
      && Math.abs(at(candidate) - at(row)) <= CONTRACT_PAIR_MS);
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

function titleNumber(row: InboxRow): number | null {
  const value = row.metadata?.titleParams;
  return value && typeof value === "object" ? wholeNumber((value as Record<string, unknown>).number) : null;
}

/** Navnene i en samlet kontraktbesked; null når rækken ikke er en samlet liste. */
function rosterNames(row: InboxRow): string[] | null {
  const roster = params(row).contractRiders;
  return Array.isArray(roster) ? roster.map((rider) => text(rider?.rider) ?? "") : null;
}

/**
 * (a) Sæsonskiftet: "sæsonen er begyndt" er ankeret, og skiftets øvrige
 * beskeder lægges under den. Alene bliver den stående som en almindelig besked.
 */
function seasonDigests(rows: InboxRow[]): DigestEntry[] {
  const out: DigestEntry[] = [];
  const used = new Set<string>();
  for (const anchor of rows.filter((row) => row.type === "season_started")) {
    const started = titleNumber(anchor);
    if (started === null || used.has(anchor.id)) continue;
    const ended = started - 1;
    const near = (row: InboxRow) => Math.abs(at(row) - at(anchor)) <= SEASON_CHANGE_WINDOW_MS;
    const endedRow = rows.find((row) => row.type === "season_ended" && titleNumber(row) === ended);
    const free = rows.filter((row) => !used.has(row.id) && near(row));
    const released = free.filter((row) => row.type === "contract_expired_release" && rosterNames(row) && params(row).season === ended);
    const expiring = free.filter((row) => row.type === "contract_expiring" && rosterNames(row) && params(row).season === started);
    const retired = free.filter((row) => row.type === "rider_retired");
    const board = free.filter((row) => row.type === "board_update" && SEASON_BOARD_CODES.has(String(row.metadata?.messageCode)));
    const members = [anchor, ...(endedRow ? [endedRow] : []), ...released, ...expiring, ...retired, ...board];
    if (members.length < 2) continue;
    for (const row of members) used.add(row.id);

    const result = endedRow ? params(endedRow) : {};
    const moved = board.find((row) => /division(Promoted|Relegated)/.test(String(row.metadata?.messageCode)));
    const releasedNames = released.flatMap((row) => rosterNames(row) ?? []);
    const retiredElsewhere = retired.filter((row) => {
      const title = row.metadata?.titleParams as Record<string, unknown> | undefined;
      const name = text(title?.name) ?? text(params(row).name);
      return !name || !releasedNames.includes(name);
    });
    out.push(makeEntry({
      kind: "season_change",
      link: "/seasons",
      ended,
      started,
      rank: wholeNumber(result.rank),
      rankOrdinal: text(result.rankOrdinal),
      poolSize: wholeNumber(result.poolSize),
      division: wholeNumber(result.division),
      nextDivision: wholeNumber(result.nextDivision) ?? (moved ? wholeNumber(params(moved).division) : null),
      sponsorAmount: typeof params(anchor).amount === "number" ? (params(anchor).amount as number) : null,
      ridersLeft: releasedNames.length + retiredElsewhere.length,
      contractsExpiring: expiring.reduce((sum, row) => sum + (rosterNames(row)?.length ?? 0), 0),
      squadPromotions: anchor.metadata?.squadPromotions,
    }, "season_started", members));
  }
  return out;
}

/** (b) Årsmødet: én linje pr. indkaldelse, med den fulde besked i detaljerne. */
function boardDigests(rows: InboxRow[]): DigestEntry[] {
  return rows.flatMap((row) => {
    const days = wholeNumber(params(row).days);
    if (row.type !== "board_update" || !BOARD_MEETING_CODES.has(String(row.metadata?.messageCode)) || days === null || days < 1) return [];
    return [makeEntry({ kind: "board_meeting", link: "/board", days }, "board_update", [row])];
  });
}

/** (c) Hvad holdet mangler: én linje pr. sæson, uanset hvor mange trupper det gælder. */
function squadDigests(rows: InboxRow[]): DigestEntry[] {
  const bySeason = new Map<number, InboxRow[]>();
  for (const row of rows) {
    const season = wholeNumber(row.metadata?.seasonNumber);
    const { count, min } = params(row);
    if (row.type !== "squad_below_minimum" || season === null) continue;
    if (wholeNumber(count) === null || wholeNumber(min) === null || (count as number) >= (min as number)) continue;
    if (!SQUADS.some((squad) => squad === row.metadata?.squad)) continue;
    bySeason.set(season, [...(bySeason.get(season) ?? []), row]);
  }
  return [...bySeason.values()].map((own) => {
    const squads = SQUADS.flatMap((squad) => {
      const latest = own.filter((row) => row.metadata?.squad === squad).sort((a, b) => at(b) - at(a))[0];
      return latest ? [{ squad, count: params(latest).count as number, min: params(latest).min as number }] : [];
    });
    return makeEntry({ kind: "squad_missing", link: "/team?tab=contracts", squads }, "squad_below_minimum", own);
  });
}

function digestEntries(rows: InboxRow[], options: InboxDigestOptions): DigestEntry[] {
  return [
    ...(options.academy ? academyDigests(rows) : []),
    ...(options.season ? [...seasonDigests(rows), ...boardDigests(rows), ...squadDigests(rows)] : []),
  ];
}

function latestAt(entry: InboxEntry): number {
  return Date.parse(entry.kind === "single" ? entry.notification.created_at : entry.latest_at) || 0;
}

/**
 * Indbakkens linjer, nyeste først. `visible` er sidens filter: en samlet linje
 * vises hel, så snart én af dens beskeder hører til filteret, så antal og navne
 * altid er rigtige.
 */
export function buildInboxEntries(
  rows: InboxRow[],
  options: InboxDigestOptions = {},
  visible: (row: InboxRow) => boolean = () => true,
): InboxEntry[] {
  const digests = digestEntries(rows ?? [], options);
  const folded = new Set(digests.flatMap((entry) => entry.items.map((item) => item.id)));
  const rest = (rows ?? []).filter((row) => !folded.has(row.id) && visible(row));
  const plain = groupNotifications(rest) as unknown as PlainEntry[];
  if (digests.length === 0) return plain;
  return [...plain, ...digests.filter((entry) => entry.items.some(visible))].sort((a, b) => latestAt(b) - latestAt(a));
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
