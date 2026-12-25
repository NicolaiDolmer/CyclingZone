// Every check number the public log may hold. The list lives here, in the part that comes from
// main, so the code under test cannot invent one. docs/SEASON_CUTOVER_REHEARSAL.md explains them.
const RANGES = `A01-A14 B01-B02 B04-B07 B09-B15 C01-C04 D01-D03 E01-E01 F01-F02 G01-G04 H01-H03 H05-H07 I01-I02 I10-I16 J01-J17 K01-K09 K10-K13 K20-K28
  L01-L06 L11-L22 M01-M12 M20-M22 M30-M35 N01-N11 O01-O22 P01-P01 P10-P22 Q01-Q03 R01-R05 R10-R22 S01-S12 T01-T14 U01-U03 U11-U22
  V01-V03 V10-V22 W01-W02 W04-W07 X01-X01 X47-X49`;

export const CHECKS = new Set(RANGES.split(/\s+/).flatMap((range) => {
  const [letter, from, to] = [range[0], Number(range.slice(1, 3)), Number(range.slice(5, 7))];
  return Array.from({ length: to - from + 1 }, (_, index) => `${letter}${String(from + index).padStart(2, '0')}`);
}));
