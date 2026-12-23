// Hver PGlite-database fylder ca. 100-300 MB. Testfiler, der laver en ny database
// pr. test og foerst lukker dem til sidst (eller aldrig), naaede 2-5,5 GB pr. fil,
// og en fuld lokal backend-koersel brugte ca. 21 GB (22/12-2026, #9303).
//
// Brug: `const db = closePgliteAfterTest(new PGlite());` inde i en test eller i en
// hjaelper, testen kalder. Databasen lukkes, naar testen er slut. Brug den IKKE til
// en database, som flere tests deler: den ville vaere lukket for test nummer to.
import { afterEach } from "node:test";

type Closable = { closed: boolean; close(): Promise<void> };

const open = new Set<Closable>();

afterEach(async () => {
  const finished = [...open];
  open.clear();
  // Testen maa gerne selv have lukket databasen undervejs.
  for (const db of finished) if (!db.closed) await db.close();
});

export function closePgliteAfterTest<T extends Closable>(db: T): T {
  open.add(db);
  return db;
}
