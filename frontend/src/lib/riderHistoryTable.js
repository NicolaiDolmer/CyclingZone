// Historik-fanens rækkemodel (#2000): normalisér buildRiderHistory-events
// (GET /api/riders/:id/history — auction/transfer/swap) + auktionsbud fra
// bid-timelinen (GET /api/riders/:id/bid-timeline) til ÉN kronologisk tabel.
//
// Bud-rækker dækker kun rytterens SENESTE auktion — det er alt endpointet
// udstiller, og ældre auktioners bud er bevidst ikke offentlig historik.
// Afviste/pending transferbud er private (privacy-kontrakten i backend/lib/
// riderHistory.js) og optræder aldrig her.
//
// BEVIDST SCOPE ift. handoff-prototypens rækketyper: prototypen viser også
// Resultat/Scouting/Interesse/Kontrakt/Oprindelse-rækker. Resultater lever i
// Resultater-fanen og scouting-/interesse-events i Interesse-fanen (dubletter
// på tværs af faner giver støj); Kontrakt- og Oprindelse-events har intet
// datalag endnu (kontraktændringer logges ikke historisk) — de kan tilføjes
// når/hvis et event-lag findes, frem for at opfinde rækker.

// #9117: karrierevejen — akademi (første hold), oprykning, frigivelse,
// fair play-sanktion, karrierestop og fri-agent-kontrakt er egne rækker.
export const CAREER_KINDS = ["academy", "promotion", "release", "sanction", "retirement", "signing"];
export const HISTORY_KINDS = ["auction", "bid", "transfer", "swap", ...CAREER_KINDS];

// Beløbet pr. kind — null → "—" i tabellen.
export function historyRowAmount(row) {
  switch (row?.kind) {
    case "auction": return row.price ?? null;
    case "bid": return row.amount ?? null;
    case "transfer": return row.price ?? null;
    case "swap": return row.cash_adjustment || null; // 0 = intet mellemværende → "—"
    case "academy": return row.price ?? null; // #9117: akademiets signeringsgebyr
    default: return null;
  }
}

/**
 * @param {{ events?: any[] | null, bidTimeline?: any }} [input]
 * @returns {any[]}
 */
export function buildHistoryRows({ events = [], bidTimeline = null } = {}) {
  const rows = [];
  for (const e of events || []) {
    if (!e || typeof e !== "object") continue;
    // #3708: en gennemført auktion uden bud er ikke en handel — bare støj i
    // rytterens offentlige historik (samme princip som TeamTransferHistoryTab
    // /#2400, blot uden toggle her: denne fane er ikke ejerens egen, og der er
    // ingen grund til at kunne slå "ingen bud"-rækker til igen).
    if (e.type === "auction" && e.no_sale) continue;
    const kind = e.type;
    if (!HISTORY_KINDS.includes(kind)) continue;
    rows.push({ ...e, kind });
  }
  for (const b of bidTimeline?.bid_timeline ?? []) {
    if (!b || typeof b !== "object") continue;
    rows.push({
      kind: "bid",
      date: b.bid_time ?? null,
      amount: b.amount ?? null,
      team_id: b.team_id ?? null,
      team_name: b.team_name ?? null,
      is_proxy: Boolean(b.is_proxy),
    });
  }
  // Nyeste først; rækker uden dato sidst (drop aldrig ægte events).
  return rows.sort((a, b) => {
    const ta = a.date ? new Date(a.date).getTime() : -Infinity;
    const tb = b.date ? new Date(b.date).getTime() : -Infinity;
    return tb - ta;
  });
}

// #9117: rytterens hold-forløb (ældste først) bygget af de samme rækker.
// Hvert ophold: { team, via, start, end, state }. state = "team" | "free" |
// "retired". via = hvordan han kom dertil (academy/auction/transfer/swap/
// signing/release/sanction/retirement/origin). "origin" = holdet han kørte for,
// før historikken begynder (fx sælgeren i den første handel), uden startdato.
// Det sidste ophold har end = null (= nu), medmindre han er stoppet.
/**
 * @typedef {{ team: any, ai?: boolean, via: string, start: string | null, end: string | null, state: "team" | "free" | "retired" }} CareerStint
 * @param {any[]} [rows]
 * @returns {CareerStint[]}
 */
export function buildCareerPath(rows = []) {
  const ordered = (rows || [])
    .filter((r) => r && r.kind !== "bid" && r.date)
    .slice()
    .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

  /** @type {CareerStint[]} */
  const stints = [];
  /** @type {CareerStint | null} */
  let current = null;
  const sameTeam = (a, b) => Boolean(a?.id && b?.id && a.id === b.id);

  /** @param {any} team */
  function ensureOrigin(team) {
    if (current || !team) return;
    current = { team, via: "origin", start: null, end: null, state: "team" };
  }
  /** @param {{ team?: any, ai?: boolean, state?: "team" | "free" | "retired", via: string, date: string }} arg */
  function move({ team = null, ai = false, state = "team", via, date }) {
    if (current && state === "team" && current.state === "team" && sameTeam(current.team, team)) return;
    if (current && state === current.state && state !== "team") return;
    if (current) { current.end = date; stints.push(current); }
    current = { team, via, start: date, end: null, state, ...(ai ? { ai: true } : {}) };
  }

  for (const r of ordered) {
    switch (r.kind) {
      case "academy":
        move({ team: r.team, via: "academy", date: r.date });
        break;
      case "promotion":
        ensureOrigin(r.team);
        break;
      case "auction":
      case "transfer": {
        // Handlen venter på vinduet: rytteren kører stadig for sælgeren.
        if (r.status === "window_pending") break;
        if (r.no_sale) break;
        // Garanteret salg uden bud: banken overtager rytteren. Auktionen har
        // ingen vinder, men han har forladt sælgeren (samme tekst som rækken).
        if (r.kind === "auction" && r.is_guaranteed_sale && !r.buyer?.id) {
          ensureOrigin(r.seller);
          move({ team: null, ai: true, via: "auction", date: r.date });
          break;
        }
        if (!r.buyer?.id) break;
        if (r.seller_is_buyer || sameTeam(r.seller, r.buyer)) break;
        ensureOrigin(r.seller);
        move({ team: r.buyer, via: r.kind, date: r.date });
        break;
      }
      case "swap": {
        if (r.status === "window_pending") break;
        const from = r.rider_role === "requested" ? r.receiving_team : r.proposing_team;
        const to = r.rider_role === "requested" ? r.proposing_team : r.receiving_team;
        if (!to?.id) break;
        ensureOrigin(from);
        move({ team: to, via: "swap", date: r.date });
        break;
      }
      case "signing":
        move({ team: r.team, via: "signing", date: r.date });
        break;
      case "release":
      case "sanction":
        ensureOrigin(r.team);
        move({ state: "free", via: r.kind, date: r.date });
        break;
      case "retirement":
        ensureOrigin(r.team);
        move({ state: "retired", via: "retirement", date: r.date });
        break;
      default:
        break;
    }
  }
  if (current) stints.push(current);
  return stints;
}
