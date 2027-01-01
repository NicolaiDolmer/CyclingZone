// #9006: what the frozen tests give when the GC rating switch is on. The frozen numbers
// stay untouched and apply while it is off, so "off" is checked against the code from
// before #9006. Only GC and what follows from it may differ.
import { GC_RATING_WITHOUT_DESCENDING } from "../weights/gcRatingSwitch9006.ts";

/** The expected value for the switch as it stands. */
export function forSwitch9006<T>(off: T, on: T): T {
  return GC_RATING_WITHOUT_DESCENDING ? on : off;
}

export const ON_9006 = {
  ratingGoldenGc: { "golden-04": 63, "golden-05": 66, "golden-06": 48, "golden-08": 57, "golden-09": 55, "golden-10": 76 } as Record<string, number>,
  developmentXpTypes: "85dd49abb629edf8158ac5ed69ca4083d2930307a2ec41703aae0f223cf8b2f4",
  typePrognosis: "35cccded6b76277fffbbc27a8220ef3ebf4da06f6827c5369210eb84200816b6",
  seasonCourseTrend: {
    under30: "c134ffed0c7773907ce4046ff3ece541ef6325bc7123927a5e48a0ca95708da1",
    from30: "fd300b2a93fcae832bc52ce5aa70f1cc1e834ed11609d0cc26c6884f41400b8e",
  } as Record<string, string>,
  peakBoard: "034939c5c06d3ce41762479977e9483a20f627a8c7cae9c71994b73c4958f308",
  peakBoardSeason5: "34ea5ed6c0382cd6ba8706b2db0f34ea32e68b0ad05fa6780d2130d788d390d4",
};

/** The frozen rating for one rider and role (ratingGolden.5321.json). */
export function goldenRating9006(rider: { id: string; ratings: Record<string, number> }, role: string): number {
  const off = rider.ratings[role]!;
  return role === "gc" ? forSwitch9006(off, ON_9006.ratingGoldenGc[rider.id] ?? off) : off;
}
