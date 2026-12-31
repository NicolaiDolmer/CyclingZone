// Får Safari i gang, ellers én gang til med en frisk telefon (#10064). GitHubs Mac kan gå i stå,
// mens styreprogrammet starter. Det siger intet om spillet, så det må ikke koste en hel nat.

/** Styreappen bygges én gang, før forsøgene. Det var det meste af en start, da hvert forsøg selv byggede. */
export const BUILD_MS = 10 * 60_000;
/** Ét forsøg fra telefonen startes, til Safari svarer hurtigt. */
export const START_MS = 9 * 60_000;
/** Bygning, to forsøg og siderne skal være færdige inden da. Workflowets egne grænser ligger lige efter. */
export const RUN_MS = 38 * 60_000;

/**
 * `start` prøver én gang. `stop` rydder op efter et forsøg, der ikke lykkedes eller blev for langt.
 * Lykkes intet forsøg, er svaret null, og så er ingen sider tjekket.
 */
export async function startSafari<T>({ start, stop, attempts = 2, attemptMs = START_MS, log = console.log }: {
  start: (attempt: number) => Promise<T>; stop: (attempt: number) => Promise<void>; attempts?: number; attemptMs?: number; log?: (line: string) => void;
}): Promise<{ safari: T; attempt: number } | null> {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tooLong = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`ikke i gang efter ${Math.round(attemptMs / 60_000)} minutter`)), attemptMs); });
    try { return { safari: await Promise.race([start(attempt), tooLong]), attempt }; }
    catch (error) {
      log(`Safari kom ikke i gang i forsøg ${attempt} af ${attempts}: ${(error as Error).stack ?? error}`);
      await stop(attempt).catch((problem: Error) => log(`Oprydning efter forsøg ${attempt}: ${problem.message.split("\n")[0]}`));
    } finally { clearTimeout(timer); }
  }
  return null;
}
