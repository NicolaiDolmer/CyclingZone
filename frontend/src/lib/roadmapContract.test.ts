import test from "node:test";
import assert from "node:assert/strict";
import { categoryCounts, itemCategories, resolveRoadmapCategory, roadmapCategoryLabel } from "./roadmapVoting.js";
import { parseHorizon, horizonRank, isFoldedHorizon, splitIdeaDeck } from "./roadmapModel.ts";
import { ROADMAP_CATEGORIES, validRoadmapPlan } from "./roadmapAdminModel.ts";
import { formatRoadmapHorizon } from "../components/roadmap/roadmapFormat.ts";

test("admin and player category filters share the taxonomy, including legacy items", () => {
  assert.equal(ROADMAP_CATEGORIES.length, 19);
  assert.equal(resolveRoadmapCategory({ engine: "youth" }), "academy");
  assert.equal(resolveRoadmapCategory({ engine: "races", category: "race_film" }), "races");
  assert.deepEqual(categoryCounts([
    { engine: "races", category: "race_film" },
    { engine: "training", category: "form" },
    { engine: "club", category: "growth" },
  ]), [{ key: "races", count: 1 }, { key: "form", count: 1 }]);
});

test("ISO dates and weeks are stable and real calendar dates", () => {
  assert.deepEqual(parseHorizon("2026-W49"), {
    kind: "week", week: 49, start: "2026-11-30", end: "2026-12-06",
  });
  assert.equal(parseHorizon("2025-W53").kind, "unscheduled");
  assert.equal(parseHorizon("2026-02-29").kind, "unscheduled");
  assert.equal(parseHorizon("2028-02-29").kind, "date");
  assert.equal(parseHorizon("next_week").kind, "unscheduled");
  assert.ok(horizonRank("2026-W49") < horizonRank("2026-12-01"));
  assert.ok(horizonRank("season_6_start") < horizonRank("season_6"));
  assert.equal(formatRoadmapHorizon("2026-W49", "da"), "Uge 49 (30/11-6/12)");
});

test("a month (#9136) parses, sorts after its own weeks and reads in all five languages", () => {
  assert.deepEqual(parseHorizon("2026-12"), { kind: "month", year: 2026, month: 12 });
  for (const bad of ["2026-00", "2026-13", "2026-1", "2026-12-"]) assert.equal(parseHorizon(bad).kind, "unscheduled", bad);
  const order = ["2026-W49", "2026-12-24", "2026-W53", "2026-12", "2027-W02", "2027-01", "2027-02", "season_7", "q1_2027", "y2027", "unscheduled"];
  assert.deepEqual([...order].reverse().sort((a, b) => horizonRank(a) - horizonRank(b)), order);
  assert.equal(isFoldedHorizon("2026-12"), false);
  assert.deepEqual(["en", "da", "es", "fr", "nl"].map((l) => formatRoadmapHorizon("2026-12", l)),
    ["December 2026", "December 2026", "Diciembre de 2026", "Décembre 2026", "December 2026"]);
  assert.equal(formatRoadmapHorizon("2027-01", "da-DK"), "Januar 2027");
});

test("headings and categories stay translated in all five languages", () => {
  assert.equal(formatRoadmapHorizon("season_6", "fr"), "Saison 6");
  assert.equal(formatRoadmapHorizon("season_6_start", "es"), "Inicio de la temporada 6");
  assert.equal(formatRoadmapHorizon("2026-W49", "nl-NL"), "Week 49 (30/11-6/12)");
  assert.equal(formatRoadmapHorizon("season_6", "de"), "Season 6");
  assert.equal(roadmapCategoryLabel("academy", "fr"), "Académie et jeunes");
  assert.equal(roadmapCategoryLabel("academy", "da-DK"), "Akademi & ungdom");
  assert.equal(roadmapCategoryLabel("academy", "de"), "Academy & youth");
  for (const category of ROADMAP_CATEGORIES) {
    for (const lang of ["da", "en", "es", "fr", "nl"]) {
      assert.ok(roadmapCategoryLabel(category.key, lang), `${category.key} mangler ${lang}`);
    }
  }
});

test("planned needs an issue and a fixed horizon", () => {
  assert.equal(validRoadmapPlan("planned", 8584, "2026-W49"), true);
  assert.equal(validRoadmapPlan("planned", 8584, "season_6_start"), true);
  assert.equal(validRoadmapPlan("planned", 9136, "2026-12"), true);
  assert.equal(validRoadmapPlan("planned", null, "season_6"), false);
  assert.equal(validRoadmapPlan("planned", 8584, "unscheduled"), false);
  assert.equal(validRoadmapPlan("planned", 8584, "next_week"), false);
  assert.equal(validRoadmapPlan("active", null, "unscheduled"), true);
});

test("an item counts in its main category and at most two extra ones", () => {
  assert.deepEqual(
    itemCategories({ category: "help", engine: "club", secondary_categories: ["races", "help", "growth", "races", "tech", "market"] }),
    ["help", "races", "tech"],
  );
  assert.deepEqual(itemCategories({ category: "app", engine: "club" }), ["navigation"]);
});

test("vote deck: newest first, ideas with ten or more votes behind a button", () => {
  const idea = (id: string, created_at: string) => ({ id, created_at, sort_order: 0, status: "active" }) as never;
  const ideas = [idea("old", "2026-01-01"), idea("popular", "2026-03-01"), idea("new", "2026-02-01")];
  const counts = new Map([["popular", 10], ["old", 9]]);
  const ids = (list: { id: string }[]) => list.map((i) => i.id);
  const fresh = splitIdeaDeck(ideas, counts, new Map(), true);
  assert.deepEqual([ids(fresh.first), ids(fresh.rest)], [["new", "old"], ["popular"]]);
  const dontKnow = (item_id: string) => ({ item_id, idea_score: null, importance_score: null });
  const done = splitIdeaDeck(ideas, counts, new Map([["new", dontKnow("new")], ["old", dontKnow("old")]]), true);
  assert.deepEqual([ids(done.first), ids(done.rest)], [["new", "old", "popular"], []]);
  assert.deepEqual(ids(splitIdeaDeck(ideas, null, new Map(), true).first), ["popular", "new", "old"]);
  const all = new Map(["new", "old", "popular"].map((id) => [id, dontKnow(id)]));
  assert.deepEqual(ids(splitIdeaDeck(ideas, counts, all, true, new Set(["popular"])).first), ["new", "old", "popular"]);
});
