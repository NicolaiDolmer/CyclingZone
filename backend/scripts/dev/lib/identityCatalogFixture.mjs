// backend/scripts/dev/lib/identityCatalogFixture.mjs
// #9431: katalog-fixturen lagt sammen med det, repoets egne seed-kilder skriver paa race_pool.
//
// HVORFOR. lib/__fixtures__/racePoolCatalog.prod.json er hentet, foer prod fik loebstyper,
// signaturer (#6857) og de faste ruter (#8259): felterne findes, men er tomme i alle raekker.
// En offline koersel maaler derfor en kalender, prod ikke laengere kan bygge. I stedet for et
// nyt prod-udtraek laegges seed-kilderne oveni, saa testkataloget kun siger det, repoet selv
// kan vise:
//
//   database/seed/race_identity.json       loebstype, signatur og monumenternes ruter (#6857)
//   lib/iconicRoutes8259.js                de faste ruter for ikoniske endagsloeb (#8259)
//
// HVAD DER IKKE ER MED (kan kun ses i prod): raekker oprettet, omdoebt eller pensioneret efter
// fixturens dato, loebstyper rettet i haanden i databasen, og puljernes aktuelle antal managers.
// Derfor erstatter en groen offline koersel aldrig toerkoerslen mod prod.
import { readFileSync } from "node:fs";
import { iconicRouteSeedEntries8259 } from "../../../lib/iconicRoutes8259.js";

const FIXTURE = new URL("../../../lib/__fixtures__/racePoolCatalog.prod.json", import.meta.url);
const IDENTITY_SEED = new URL("../../../../database/seed/race_identity.json", import.meta.url);

/** @param {URL} url */
const readJson = (url) => JSON.parse(readFileSync(url, "utf8"));

/**
 * Fixturen ({ pools, catalog, ... }) med identitetsfelterne fra seed-kilderne.
 * Kaster, hvis en seed-raekke peger paa et loeb, fixturen ikke har: saa er de to gledet fra
 * hinanden, og et stille hul ville give en groen test paa et forkert katalog.
 * @returns {any}
 */
export function loadIdentityCatalogFixture() {
  const fixture = readJson(FIXTURE);
  /** @type {Map<string, any>} */
  const byExternalId = new Map(fixture.catalog.map((/** @type {any} */ c) => [c.external_id, { ...c }]));
  const rowFor = (/** @type {string} */ externalId, /** @type {string} */ source) => {
    const row = byExternalId.get(externalId);
    if (!row) throw new Error(`${source}: ${externalId} findes ikke i katalog-fixturen`);
    return row;
  };
  for (const e of readJson(IDENTITY_SEED).entries) {
    Object.assign(rowFor(e.external_id, "race_identity.json"), {
      race_identity_type: e.race_identity_type, signature: e.signature, authored_route: e.authored_route,
    });
  }
  // Samme raekkefoelge som migrationerne: #8259 skriver kun ruten og koerte efter #6857.
  for (const e of iconicRouteSeedEntries8259()) rowFor(e.external_id, "iconicRoutes8259.js").authored_route = e.authored_route;
  return { ...fixture, catalog: [...byExternalId.values()] };
}
