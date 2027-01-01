type OwnTeamRead<T> = PromiseLike<{ data: T; error: unknown }>;

const FIRST_PAUSE_MS = 800;
const LONGEST_PAUSE_MS = 15_000;

/** Så mange fejl i træk, før spilleren får det at vide; en enkelt retter sig selv på et øjeblik. */
export const ERRORS_BEFORE_MESSAGE = 2;

/**
 * Læser spillerens eget hold, til databasen har svaret. Kun et svar kan betyde "intet hold": en fejl
 * (udløbet session, nettet nede) prøves igen, ellers bliver en spiller med hold bedt om at oprette et nyt.
 * `cancelled` stopper forsøgene og giver undefined; `onError` kaldes ved hver fejl med antallet indtil nu.
 */
export async function readOwnTeam<T>(
  read: () => OwnTeamRead<T>,
  cancelled: () => boolean,
  onError: (errors: number) => void,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
): Promise<T | null | undefined> {
  let errors = 0;
  for (let pause = FIRST_PAUSE_MS; !cancelled(); pause = Math.min(pause * 2, LONGEST_PAUSE_MS)) {
    const answer = await Promise.resolve(read()).catch((error: unknown) => ({ data: null, error: error ?? true }));
    if (cancelled()) return undefined;
    if (!answer.error) return answer.data;
    onError(errors += 1);
    await sleep(pause);
  }
  return undefined;
}
