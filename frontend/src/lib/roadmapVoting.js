// Roadmap-voting (#954): ren logik for /roadmap-stemmer, holdt ude af
// RoadmapPage så den kan unit-testes med node:test (uden React/Supabase).
// Dual-akse 1-6 uden neutralt midtpunkt — beslutning fra brainstorm 2/6.

// 'club' = 5. kort (Klub & verden) ud over de fire doctrine-motorer — board,
// renommé, stab, museum og social bor dér (ejer-godkendt 11/6).
export const ENGINE_ORDER = ["races", "training", "youth", "market", "club"];

import { ROADMAP_CATEGORIES, roadmapLanguage } from "./roadmapCategories.ts";
export { ROADMAP_CATEGORIES };

export const PUBLIC_ROADMAP_CATEGORIES = ROADMAP_CATEGORIES.filter((category) => !category.internal);
export const PUBLIC_ROADMAP_CATEGORY_FILTER = "category.is.null,category.neq.growth";
const CATEGORY_BY_KEY = new Map(ROADMAP_CATEGORIES.map((category) => [category.key, category]));
const LEGACY_CATEGORY = new Map([
  ["race_film", "races"], ["race_engine", "races"], ["scouting", "market"],
  ["messages", "social"], ["onboarding", "help"], ["dashboard", "navigation"], ["youth", "academy"],
  // Nøgler fra før 1/12, som en række kan have, indtil migrationen er kørt.
  ["app", "navigation"], ["board_sponsors", "board"], ["staff", "club"],
]);

export function isCategoryKey(value) {
  return CATEGORY_BY_KEY.has(value);
}

/**
 * @param {{ category?: string | null, engine?: string }} item
 * @returns {string}
 */
export function resolveRoadmapCategory({ category, engine }) {
  if (category && isCategoryKey(category)) return category;
  return LEGACY_CATEGORY.get(category ?? "") ?? LEGACY_CATEGORY.get(engine ?? "") ?? (engine && isCategoryKey(engine) ? engine : "club");
}

/**
 * @param {string | null | undefined} key
 * @param {string | undefined} language
 * @returns {string}
 */
export function roadmapCategoryLabel(key, language) {
  const category = CATEGORY_BY_KEY.get(key ?? "");
  if (!category) return "";
  const lang = roadmapLanguage(language);
  return (lang === "da" ? category.label : category[lang]) ?? category.en;
}

export function roadmapCategoryEngine(key) {
  return CATEGORY_BY_KEY.get(key)?.engine;
}

export const MAX_SECONDARY_CATEGORIES = 2;

/**
 * Hovedkategorien først, derefter gyldige ekstra kategorier uden dubletter.
 * @param {{ category?: string | null, engine?: string, secondary_categories?: string[] | null }} item
 * @returns {string[]}
 */
export function itemCategories(item) {
  const primary = resolveRoadmapCategory(item);
  const extra = (item.secondary_categories ?? [])
    .filter((key) => key !== primary && key !== "growth" && isCategoryKey(key));
  return [primary, ...new Set(extra)].slice(0, 1 + MAX_SECONDARY_CATEGORIES);
}

/**
 * Læg de ekstra kategorier på punkterne. Mangler kolonnen endnu, er rows tom.
 * @param {any[]} items
 * @param {{ id: string, secondary_categories?: string[] | null }[] | null | undefined} rows
 */
export function mergeSecondaryCategories(items, rows) {
  const byId = new Map((rows ?? []).map((r) => [r.id, r.secondary_categories ?? []]));
  return items.map((item) => ({ ...item, secondary_categories: byId.get(item.id) ?? [] }));
}

export function categoryCounts(items) {
  const counts = new Map();
  for (const item of items) {
    for (const key of itemCategories(item)) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return PUBLIC_ROADMAP_CATEGORIES
    .filter(({ key }) => counts.has(key))
    .map(({ key }) => ({ key, count: counts.get(key) }));
}

// Delt kolonne-liste for roadmap_items-læsning (RoadmapPage og admin-fanen).
// #6150: admin-formularen er flyttet fra /roadmap til /admin/growth (spor 3).
// #5673: created_at tilføjet — kilden til roadmap-siden og -menupunktets nye
// ulæst-prik (lib/roadmapUnread.ts: roadmap_items.created_at > sidst set).
// #6150 (roadmap-hub): horizon (Next/Later) og beta-koblingens tre felter.
export const ROADMAP_ITEM_COLUMNS = "id, engine, category, sort_order, title_en, title_da, approved, status, horizon, beta_since, beta_soon, live_soon, created_at, shipped_at";

export const SCORE_MIN = 1;
export const SCORE_MAX = 6;
export const SCALE = [1, 2, 3, 4, 5, 6];

export function itemTitle(item, language) {
  return language?.startsWith("da") ? item.title_da : item.title_en;
}

/**
 * @template {{ engine: string, sort_order: number, title_en: string }} T
 * @param {T[] | null | undefined} items
 */
export function groupItemsByEngine(items) {
  /** @type {Record<string, T[]>} */
  const grouped = Object.fromEntries(ENGINE_ORDER.map((engine) => [engine, []]));
  for (const item of items ?? []) {
    // Ukendte engines droppes frem for at vælte siden.
    if (grouped[item.engine]) grouped[item.engine].push(item);
  }
  for (const list of Object.values(grouped)) {
    list.sort((a, b) => a.sort_order - b.sort_order || a.title_en.localeCompare(b.title_en));
  }
  return grouped;
}

export function isValidScore(value) {
  return Number.isInteger(value) && value >= SCORE_MIN && value <= SCORE_MAX;
}

export function buildVotePayload({ itemId, userId, ideaScore, importanceScore }) {
  if (!itemId || !userId) throw new Error("itemId and userId are required");
  if (!isValidScore(ideaScore) || !isValidScore(importanceScore)) {
    throw new Error(`scores must be integers ${SCORE_MIN}-${SCORE_MAX}`);
  }
  return {
    item_id: itemId,
    user_id: userId,
    idea_score: ideaScore,
    importance_score: importanceScore,
    updated_at: new Date().toISOString(),
  };
}

// #6150: planlagte punkter har kun "Important to you?". idea_score sendes
// ikke med, så en eksisterende idea_score (fra da punktet var en idé) bevares.
export function buildImportancePayload({ itemId, userId, importanceScore }) {
  if (!itemId || !userId) throw new Error("itemId and userId are required");
  if (!isValidScore(importanceScore)) throw new Error(`score must be an integer ${SCORE_MIN}-${SCORE_MAX}`);
  return { item_id: itemId, user_id: userId, importance_score: importanceScore, updated_at: new Date().toISOString() };
}

// #7788: Ved ikke er en række uden tal. Den gælder hele punktet, så begge felter
// sendes som null, også en idea_score fra da punktet var en idé.
export function buildDontKnowPayload({ itemId, userId, now }) {
  if (!itemId || !userId) throw new Error("itemId and userId are required");
  return { item_id: itemId, user_id: userId, idea_score: null, importance_score: null, updated_at: now.toISOString() };
}

export function isDontKnow(vote) {
  return Boolean(vote) && vote.importance_score == null && vote.idea_score == null;
}

// #7792: "You voted" på et leveret punkt. Kun en stemme med et tal tæller; et Ved ikke er
// et svar, men ikke en stemme.
export function hasScoredVote(vote) {
  return Boolean(vote) && (vote.importance_score != null || vote.idea_score != null);
}

// Privacy (#1599): når userId er sat, filtreres til KUN den brugers egne
// stemmer FØR Map'en bygges. Forsvars-lag 2 oven på query-filteret — så en
// admin-RLS-undtagelse (OR is_admin()) der lækker andres rows ikke kan skrive
// fremmede scores ind i brugerens sliders. Uden userId = uændret (unit-tests).
export function votesByItemId(votes, userId) {
  const rows = userId
    ? (votes ?? []).filter((vote) => vote.user_id === userId)
    : (votes ?? []);
  return new Map(rows.map((vote) => [vote.item_id, vote]));
}
