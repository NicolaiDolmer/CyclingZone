// Får Safari i gang, ellers én gang til med en frisk telefon (#10064). GitHubs Mac kan gå i stå,
// mens styreprogrammet starter. Det siger intet om spillet, så det må ikke koste en hel nat.

/** Styreappen bygges én gang, før forsøgene. Det var det meste af en start, da hvert forsøg selv byggede. */
export const BUILD_MS = 6 * 60_000;
/** Første forsøg, fra telefonen startes, til Safari svarer hurtigt. Det sidste har mindst lige så længe. */
export const START_MS = 11 * 60_000;
/** Tiden, siderne skal have tilbage, når Safari er i gang. De tager 2-4 minutter. */
export const PAGES_MS = 8 * 60_000;
/** Bygning, to forsøg og siderne skal være færdige inden da. Workflowets egne grænser ligger lige efter. */
export const RUN_MS = 38 * 60_000;

/**
 * Sidste forsøg må bruge al den tid, siderne ikke skal bruge. På en langsom Mac tog den nye telefon
 * alene 7 af de 11 minutter, og kørslen stoppede med 19 ubrugte minutter (målt 31/12).
 */
export const attemptLimit = (attempt: number, leftMs: number) => attempt === 1 ? START_MS : Math.max(START_MS, leftMs - PAGES_MS);

/**
 * `start` prøver én gang. `stop` rydder op efter et forsøg, der ikke lykkedes eller blev for langt.
 * Lykkes intet forsøg, er svaret null, og så er ingen sider tjekket.
 */
export async function startSafari<T>({ start, stop, attempts = 2, attemptMs, log = console.log }: {
  start: (attempt: number) => Promise<T>; stop: (attempt: number) => Promise<void>; attempts?: number; attemptMs: (attempt: number) => number; log?: (line: string) => void;
}): Promise<{ safari: T; attempt: number } | null> {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = attemptMs(attempt);
    const tooLong = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`ikke i gang efter ${Math.round(limit / 60_000)} minutter`)), limit); });
    try { return { safari: await Promise.race([start(attempt), tooLong]), attempt }; }
    catch (error) {
      log(`Safari kom ikke i gang i forsøg ${attempt} af ${attempts}: ${(error as Error).stack ?? error}`);
      await stop(attempt).catch((problem: Error) => log(`Oprydning efter forsøg ${attempt}: ${problem.message.split("\n")[0]}`));
    } finally { clearTimeout(timer); }
  }
  return null;
}
