// #8914: S6's kalender som traenings-lukningen ser den — pr. pulje den danske
// kalenderdato og loebsdagene med en etape den dato (race_stage_schedule.game_day).
// Laest read-only fra prod 30/11 (saeson 6 er laast). Puljer med identisk kalender er
// samlet; navne og id'er er erstattet af aliaser (offentligt repo). Ingen loebsnavne.
//
// Bruges af trainingCalendarGuard8914.test.js: vagten skal give 0 brud paa S6 efter
// #8915 (design A), og S6 FOER design A (uden dato-loftet) skal give brud.

const DATES = [
  "2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06",
  "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13",
  "2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20",
  "2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26",
];

// Én liste pr. dato i DATES-raekkefoelge; null = ingen etape den dato.
const CALENDARS = {
  seniorA: [[2, 5], [8, 11], [14, 17], [19, 21, 23], [25, 27, 29], [32, 34], [37, 39], [41, 43, 44], [46, 47, 48, 49], [50, 51, 52, 53, 54], [56, 58, 59], [62, 64], [66, 68, 69], [71, 72, 73, 74], [76, 78, 79], [81, 83, 84], [86, 87, 88, 89], [91, 92, 93, 94], [97, 99], [102, 104], [107, 109], [111, 113, 114], [116, 117, 118, 119], [121, 123, 124], [126, 127, 128, 129], [131, 133, 134], [135, 136, 137, 139]],
  seniorB: [[2, 5], [8, 11], [14, 17], [20, 23], [26, 29], [32, 34], [36, 38, 39], [42, 44], [47, 49], [52, 54], [57, 59], [62, 64], [67, 69], [71, 72, 74], [77, 79], [82, 84], [85, 87, 89], [91, 93, 94], [97, 99], [101, 103, 104], [107, 109], [112, 114], [117, 119], [122, 124], [126, 128, 129], [131, 133, 134], [135, 136, 137, 139]],
  seniorC: [[2, 5], [8, 11], [14, 17], [19, 21, 23], [26, 29], [32, 34], [37, 39], [42, 44], [46, 49], [52, 54], [56, 57, 59], [62, 64], [67, 69], [72, 74], [77, 79], [81, 84], [87, 89], [91, 92, 94], [97, 99], [102, 104], [107, 109], [112, 114], [116, 119], [121, 123, 124], [127, 129], [132, 134], [135, 136, 138]],
  seniorD: [[2, 5], [8, 11], [14, 17], [19, 21, 23], [26, 29], [32, 34], [37, 39], [42, 44], [46, 49], [52, 54], [56, 57, 59], [62, 64], [67, 69], [72, 74], [77, 79], [82, 84], [87, 89], [92, 94], [96, 98, 99], [102, 104], [107, 109], [112, 114], [117, 119], [122, 124], [126, 128, 129], [132, 134], [136, 138]],
  u23: [[2], [11], [17], [23], [25], [32, 34], [37, 39], [43, 44], [46, 48], [50, 52, 54], [58], [62, 64], [66, 69], [71, 72, 74], [79], null, [86, 88], [92], [99], [102], [107], [113], [116, 119], null, [126, 128], [134], [135, 139]],
  junior: [[2], null, null, [23], [25, 27], [34], [37, 39], [41, 43, 44], [46, 48], [52, 54], [56], [62, 64], [68], [71], [79], null, [88], null, [99], [102], [107], null, [116], null, [126], [134], [135]],
};

// Antal puljer pr. kalender i S6 (seniorens 11 puljer + 6 U23-grupper + 6 junior-grupper).
const POOLS = [
  ["seniorA", 1, "senior"], ["seniorB", 2, "senior"], ["seniorC", 4, "senior"], ["seniorD", 4, "senior"],
  ["u23", 6, "u23"], ["junior", 6, "junior"],
];

export const S6_RACE_DAYS_PER_SEASON = 140;

/** Vagtens divisioner for hele S6 (alias pr. pulje). */
export function s6GuardDivisions() {
  const out = [];
  for (const [calendar, count, squad] of POOLS) {
    for (let i = 1; i <= count; i += 1) {
      out.push({
        divisionId: `${calendar}-${i}`,
        requireTrainingEveryDate: squad === "senior",
        dates: CALENDARS[calendar]
          .map((gameDays, idx) => (gameDays ? { date: DATES[idx], gameDays } : null))
          .filter(Boolean),
      });
    }
  }
  return out;
}
