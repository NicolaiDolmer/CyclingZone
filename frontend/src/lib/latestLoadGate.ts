// #9213 · Kun det nyeste svar må vises, når flere indlæsninger af det samme
// (fx rytterprofilens auktion: første visning, realtime, efter et bud) løber
// samtidig. "Nyeste" er den, der startede sin hentning sidst, ikke den, der
// blev færdig sidst: en indlæsning kan tage sit nummer, før den hentede data
// sendes videre (`take`), så en nyere hentning, der starter imens, vinder.
//
// En overhalet indlæsning venter på den nyere og giver dens svar videre, så
// den, der venter på feltet, først fortsætter, når det rigtige svar står der.

export type LatestLoadGate = {
  /** Tag et nummer nu, i det øjeblik data hentes. */
  take(): number;
  /**
   * Kør `work`; er indlæsningen stadig den nyeste, når den er færdig, gives
   * svaret til `apply`. `seq` er et nummer fra `take`; uden tages et nyt.
   */
  run<T>(seq: number | undefined, work: () => Promise<T>, apply: (value: T) => void): Promise<T>;
};

export function createLatestLoadGate(): LatestLoadGate {
  let current = 0;
  let latest: Promise<unknown> | null = null;
  return {
    take: () => ++current,
    run<T>(seq: number | undefined, work: () => Promise<T>, apply: (value: T) => void): Promise<T> {
      const mine = seq ?? ++current;
      const isLatest = () => mine === current;
      // Kroppen læser først `run` efter sit første await, og da er den tildelt.
      // Navngivet funktion frem for en IIFE: TypeScript kontrollerer en IIFE, som om den
      // kører færdig straks, og ville så melde `run` som ikke tildelt (TS2454).
      const settle = async (): Promise<T> => {
        const value = await work();
        if (isLatest()) {
          apply(value);
          return value;
        }
        // Den nyere er måske ikke startet endnu (nummeret er taget, kaldet
        // ikke); så gives eget svar videre uden at vise det.
        const newer = latest;
        return newer && newer !== run ? (newer as Promise<T>) : value;
      };
      const run = settle();
      if (isLatest()) latest = run;
      return run;
    },
  };
}
