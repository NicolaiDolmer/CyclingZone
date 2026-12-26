// Ejer 25/12 (Refs #8355): et rollevalg gælder resten af løbet som standard. Ville det tage kaptajnens
// rolle på de næste etaper, spørger rollevælgeren først "Kun denne etape" eller "Resten af løbet".
type Cells = Record<string, { race_role?: string | null } | undefined>;

/**
 * Rytteren, der ville miste kaptajnrollen, hvis `riderId` fik `role` på den åbne etape og løbet ud,
 * ellers null. Også null i endagsløb og på sidste etape: dér er de to svar det samme.
 */
export function captainLosingRole({ matrix, riderId, role, activeStage, editableStages, activeRiderIds }: {
  matrix: Record<number, Cells | undefined>;
  riderId: string;
  role: string;
  activeStage: number;
  editableStages: readonly number[];
  /** Ryttere, der stadig er med. En udgået kaptajn mister ikke noget. */
  activeRiderIds?: ReadonlySet<string>;
}): string | null {
  const stages = editableStages.filter((sn) => sn >= activeStage);
  if (stages.length < 2) return null;
  for (const sn of stages) {
    for (const [id, cell] of Object.entries(matrix[sn] ?? {})) {
      if (cell?.race_role === "captain" && activeRiderIds?.has(id) !== false && (id === String(riderId)) !== (role === "captain")) return id;
    }
  }
  return null;
}
