// #9329 · Preview-efterligning af en fuld auktionsliste (kun bag VITE_PREVIEW_MOCK).
//
// Slukket som standard: preview-seeden har én auktion, og Playwright-suiten
// regner med præcis den. ?auctionRows=40 lægger 40 opdigtede auktioner til (huskes i
// localStorage, ?auctionRows=0 slår det fra), så tabelstandarden (TASTE P25) kan
// ses og måles med nok rækker til at rulle: rækker over folden, fast overskrift,
// fast navn og scrollbarens plads. Ryttere, hold og bud er opdigtede.
import { RIVAL_TEAM, TEST_TEAM } from "./seedData.js";

const STORAGE_KEY = "cz_mock_auction_rows_9329";
const MAX_ROWS = 200;

export function previewAuctionRowCount(): number {
  try {
    const param = new URLSearchParams(window.location.search).get("auctionRows");
    if (param != null) {
      const n = Math.max(0, Math.min(MAX_ROWS, Math.floor(Number(param)) || 0));
      localStorage.setItem(STORAGE_KEY, String(n));
    }
    return Math.max(0, Math.min(MAX_ROWS, Number(localStorage.getItem(STORAGE_KEY)) || 0));
  } catch {
    return 0;
  }
}

const FIRST = ["Emil", "Luca", "Jonas", "Mateo", "Noah", "Felix", "Hugo", "Oskar", "Theo", "Milan", "Anton", "Elias", "Viktor", "Rasmus", "Pablo", "Julien", "Daan", "Sven", "Marco", "Tomas"];
const LAST = ["Lindkvist", "Bergmann", "Morettin", "Castellet", "Verbeeck", "Dufourd", "Novakov", "Halvorsrud", "Okafora", "Reinholt", "Santorre", "Kowalik", "Marchett", "Thorsvik", "Vandenbroek", "Alvarsson", "Kellermann", "Brandtner", "Roussel", "Ferrandis"];
const NATIONS = ["dk", "be", "nl", "fr", "it", "es", "no", "de", "gb", "si", "co", "au"];
const TYPES = ["sprinter", "climber", "gc", "rouleur", "puncheur", "tt", "classics", "domestique"];
const ABILITIES = ["climbing", "time_trial", "flat", "tempo", "sprint", "acceleration", "punch", "endurance", "recovery", "durability", "descending", "cobblestone", "positioning", "aggression", "tactics"];
const RIVALS = [
  { id: RIVAL_TEAM.id, name: RIVAL_TEAM.name },
  { id: "team-preview-harbor", name: "Harbor Wheelers" },
  { id: "team-preview-alpine", name: "Alpine Loop CC" },
  { id: "team-preview-northgate", name: "Northgate Velo" },
];

// Fast frø: samme rækker ved hver indlæsning, så to billeder kan sammenlignes.
function seeded(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

const HOUR = 60 * 60 * 1000;

type PreviewAuction = { id: string; _previewMyBid: number | null } & Record<string, unknown>;

function generate(count: number): PreviewAuction[] {
  const rand = seeded(9329);
  const now = Date.now();
  const rows: PreviewAuction[] = [];
  for (let i = 0; i < count; i += 1) {
    const pick = <V,>(list: V[]) => list[Math.floor(rand() * list.length)];
    const level = 12 + Math.floor(rand() * 20);
    const abilities = Object.fromEntries(ABILITIES.map((key) => [key, Math.max(5, Math.min(40, level + Math.floor(rand() * 13) - 6))]));
    const value = (20 + Math.floor(rand() * 180)) * 10000;
    const seller = i % 9 === 4 ? { id: TEST_TEAM.id, name: TEST_TEAM.name } : i % 3 === 0 ? null : pick(RIVALS);
    // Jeg fører to (små bud, så saldoen rækker), er overbudt på to; resten fører en rival eller ingen.
    const mine = seller?.id !== TEST_TEAM.id && (i === 1 || i === 12);
    const outbid = seller?.id !== TEST_TEAM.id && (i === 3 || i === 17);
    const rival = pick(RIVALS.filter((team) => team.id !== seller?.id));
    const bidder = mine ? { id: TEST_TEAM.id, name: TEST_TEAM.name } : outbid || i % 2 === 0 ? rival : null;
    const price = mine ? 60000 + i * 5000 : Math.round((value * (0.4 + rand() * 0.9)) / 5000) * 5000;
    // Blandede sluttider: under en time (rød), under to (gul), i dag og om flere dage.
    const hours = i % 6 === 0 ? 0.2 + rand() * 0.7 : i % 6 === 1 ? 1.1 + rand() * 0.8 : i % 6 === 2 ? 30 + rand() * 60 : 2 + rand() * 20;
    const id = `auction-preview-${i}`;
    const riderId = `rider-preview-${i}`;
    // Ét langt navn, så navnecellens bredde og telefonens ombrydning kan ses.
    const firstname = i === 6 ? "Maximiliano" : FIRST[i % FIRST.length];
    const lastname = i === 6 ? "Vandenbroek Castellet" : LAST[(i * 7) % LAST.length];
    rows.push({
      id,
      rider_id: riderId,
      seller_team_id: seller?.id ?? null,
      current_bidder_id: bidder?.id ?? null,
      starting_price: price,
      current_price: price,
      min_increment: 5000,
      calculated_end: new Date(now + hours * HOUR).toISOString(),
      status: i % 11 === 5 ? "extended" : "active",
      is_guaranteed_sale: false,
      is_flash: i % 13 === 2,
      is_youth: i % 10 === 8,
      reservation_squad: null,
      rider: {
        id: riderId,
        firstname,
        lastname,
        team_id: seller?.id ?? null,
        nationality_code: pick(NATIONS),
        birthdate: `${1992 + Math.floor(rand() * 14)}-0${1 + Math.floor(rand() * 9)}-1${Math.floor(rand() * 9)}`,
        market_value: value,
        salary: Math.round(value / 10 / 1000) * 1000,
        prize_earnings_bonus: 0,
        is_u25: i % 4 === 1,
        primary_type: pick(TYPES),
        secondary_type: i % 3 === 0 ? pick(TYPES) : null,
        popularity: Math.floor(rand() * 100),
        reputation: Math.floor(rand() * 100),
        rider_derived_abilities: abilities,
      },
      seller,
      seller_team: seller,
      current_bidder: bidder,
      _previewMyBid: mine ? price : outbid ? price - 10000 : null,
    });
  }
  return rows;
}

/** Preview-seedens auktioner plus N opdigtede, når ?auctionRows=N er sat. */
export function previewAuctionRows<T>(base: T[]): T[] {
  const count = previewAuctionRowCount();
  return count > 0 ? [...base, ...(generate(count) as unknown as T[])] : base;
}

/** Mine egne bud på de opdigtede auktioner (giver "Du fører" og "Overbudt"). */
export function previewMyAuctionBids(): { auction_id: string; amount: number }[] {
  return generate(previewAuctionRowCount())
    .filter((row) => row._previewMyBid != null)
    .map((row) => ({ auction_id: row.id, amount: row._previewMyBid as number }));
}
