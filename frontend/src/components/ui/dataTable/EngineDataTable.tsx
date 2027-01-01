// #9074 · Vælger tabel-motoren for en side bag `tanstack_table_9074`.
//
// Bruges sådan:
//   const engine = useTanstackTableEngine();
//   ... vis indlæsning, indtil engine.ready ...
//   <EngineDataTable engine={engine} {...samme props som DataTable} />
//
// Reglerne (lib/tanstackTableEngine.ts):
// - Et husket svar vælger motoren straks. Ellers ventes højst FLAG_WAIT_CAP_MS.
// - Tændt: TanStack-modulet hentes, før det vælges, og tegnes direkte (ingen
//   React.lazy/Suspense). En lazy-komponent suspenderer ved første render, selv om
//   modulet er hentet, og fallback'en (den gamle tabel) nåede at tegne rækkerne
//   i ~40 ms (målt 5/12).
// - Når tabellen har tegnet rækker, skifter motoren aldrig mere på den side.
// Kontakten slukket: TanStack-modulet hentes aldrig.
import { useEffect, useLayoutEffect, useRef, useState, type ComponentType, type MutableRefObject } from "react";
import { DataTable as DataTableJs } from "../DataTable.jsx";
import { fetchPlayerFeatureFlags } from "../../../lib/playerFeatureFlags.js";
import { loadWithRetry } from "../../../lib/lazyWithRetry.js";
import { getSession } from "../../../lib/supabase";
import {
  FLAG_WAIT_CAP_MS,
  anyStandardOn,
  decideEngine,
  defaultEngineStorage,
  engineAfterCap,
  readAccountStandardOn,
  readCachedEngine,
  readStandardOn,
  writeAccountStandardOn,
  writeCachedEngine,
  writeStandardOn,
} from "../../../lib/tanstackTableEngine.ts";
import { tableFlagKey, type TableId } from "../../../lib/tableRegistry.ts";

type AnyProps = Record<string, any>;
const DataTable = DataTableJs as unknown as ComponentType<AnyProps>;

let LoadedTanstackDataTable: ComponentType<AnyProps> | null = null;

/** Henter TanStack-tabellen én gang; bagefter tegnes den uden at suspendere. */
export function loadTanstackDataTable(): Promise<void> {
  return loadWithRetry(() =>
    import("./TanstackDataTable.tsx").then((m) => ({ default: m.TanstackDataTable })),
  ).then((m: { default: ComponentType<AnyProps> }) => {
    LoadedTanstackDataTable = m.default;
  });
}

export interface TableEngine {
  /** TanStack er valgt (og hentet). */
  on: boolean;
  /** Motoren er valgt; rækkerne må tegnes. */
  ready: boolean;
  /** Sættes af EngineDataTable, når rækkerne står på skærmen (låser motoren). */
  rowsShown: MutableRefObject<boolean>;
}

/** Når rækker (tabellen eller en sides gamle liste) står på skærmen, skifter motoren først ved næste indlæsning. */
export function useRowsShownLock(engine: Pick<TableEngine, "rowsShown">, shown: boolean): void {
  useLayoutEffect(() => {
    if (shown) engine.rowsShown.current = true; // eslint-disable-line react-hooks/immutability -- #9539: fundet, da #5271 udvidede ESLint til TypeScript
  }, [shown, engine.rowsShown]);
}

export function useTanstackTableEngine(enabled = true): TableEngine {
  // null = ikke valgt endnu. Husket "tændt" vælges først, når modulet er hentet.
  const [engine, setEngine] = useState<boolean | null>(() => {
    if (!enabled) return false;
    const cached = readCachedEngine(defaultEngineStorage());
    return cached === true ? null : cached;
  });
  const rowsShown = useRef(false);
  useEffect(() => {
    if (!enabled) return undefined;
    let current = true;
    const choose = (on: boolean) => {
      if (!current) return;
      setEngine((prev) => decideEngine(prev, on, rowsShown.current));
    };
    // Det nyeste bud vinder: et friskt "slukket" må ikke overhales af et husket
    // "tændt", hvis modulet bliver færdigt med at hente bagefter.
    let latest = 0;
    const chooseLoaded = (on: boolean) => {
      const mine = ++latest;
      if (!on) return choose(false);
      return loadTanstackDataTable().then(
        () => { if (mine === latest) choose(true); },
        () => { if (mine === latest) choose(false); },
      );
    };
    if (readCachedEngine(defaultEngineStorage()) === true) chooseLoaded(true);
    const cap = setTimeout(() => {
      if (current) setEngine((prev) => engineAfterCap(prev));
    }, FLAG_WAIT_CAP_MS);
    fetchPlayerFeatureFlags()
      .then((flags: Record<string, boolean>) => {
        if (!current) return;
        const on = flags.tanstack_table_9074 === true;
        writeCachedEngine(defaultEngineStorage(), on);
        return chooseLoaded(on);
      })
      .catch(() => {
        // catch-ok: fetchPlayerFeatureFlags kaster aldrig; loftet vælger ellers.
      });
    return () => {
      current = false;
      clearTimeout(cap);
    };
  }, [enabled]);
  return { on: engine === true, ready: engine !== null, rowsShown };
}

// ── #9329 · Den færdige tabel bag tabellens EGEN kontakt ─────────────────────

/** Den indloggede konto, læst lokalt. null = ingen eller ukendt konto. */
async function currentUserId(): Promise<string | null> {
  try {
    const { data } = await getSession();
    return data?.session?.user?.id ?? null;
  } catch {
    return null; // catch-ok: ukendt konto = intet huskes, og svaret afgør tabellen som før.
  }
}

let LoadedStandardDataTable: ComponentType<AnyProps> | null = null;
let standardLoading: Promise<void> | null = null;

/** Henter den færdige tabel én gang (et husket svar og det friske deler samme hentning). */
function loadStandardDataTable(): Promise<void> {
  standardLoading ??= loadWithRetry(() =>
    import("./StandardDataTable.tsx").then((m) => ({ default: m.StandardDataTable as unknown as ComponentType<AnyProps> })),
  ).then(
    (m: { default: ComponentType<AnyProps> }) => {
      LoadedStandardDataTable = m.default;
    },
    (err: unknown) => {
      standardLoading = null;
      throw err;
    },
  );
  return standardLoading;
}

export interface StandardTableEngine extends TableEngine {
  /** Tabellens egen kontakt er tændt, og den færdige tabel er hentet. */
  standard: boolean;
  /** Motoren, som den er uden tabellens egen kontakt. Til en side, hvor telefonen skal være som før. */
  before: TableEngine;
}

/**
 * Motoren for en tabel med egen kontakt (`table_<id>_9329`).
 *
 * Slukket kontakt = præcis som før: rytterdatabasen og Trup følger den fælles
 * `tanstack_table_9074` (`shared: true`); alle andre tegner den nuværende tabel uden
 * at vente på noget.
 *
 * #9516: et husket "tændt" på ENHEDEN tænder aldrig den færdige tabel; det henter kun
 * modulet i forvejen. Enheden kan deles af flere spillere.
 * #9329 (24/12): et husket "tændt" for KONTOEN tænder den straks. Ellers fik en spiller
 * med kontakten tændt den gamle tabel, hver gang svaret tog over FLAG_WAIT_CAP_MS.
 * Slukkes kontakten, slettes mindet, når svaret kommer, og næste indlæsning viser den
 * gamle. Står rækkerne på skærmen, skifter tabellen aldrig.
 */
export function useTableEngine(id: TableId, { shared = false }: { shared?: boolean } = {}): StandardTableEngine {
  const base = useTanstackTableEngine(shared);
  const { rowsShown } = base;
  const [standard, setStandard] = useState<boolean | null>(() => (anyStandardOn(defaultEngineStorage(), id) ? null : false));
  useEffect(() => {
    let current = true;
    let answered = false;
    const storage = defaultEngineStorage();
    const onDevice = readStandardOn(storage, id);
    const choose = (on: boolean) => {
      if (current) setStandard((prev) => decideEngine(prev, on, rowsShown.current));
    };
    const account = currentUserId();
    const remembered = account.then((userId) => readAccountStandardOn(storage, id, userId));
    void remembered.then((on) => {
      if (!current || answered) return;
      // Kontoen har ikke tabellen, og enheden venter ikke på et svar: tegn som før med det samme.
      if (!on) return onDevice ? undefined : choose(false);
      return loadStandardDataTable().then(
        () => { if (!answered) choose(true); },
        () => {
          // catch-ok: det friske svar henter igen; ellers vælger loftet den nuværende tabel.
        },
      );
    });
    // Enhedens minde er kun en forhåndshentning: valget venter på kontoen eller svaret.
    if (onDevice) {
      loadStandardDataTable().catch(() => {
        // catch-ok: det friske svar henter igen, hvis kontakten er tændt.
      });
    }
    const cap = setTimeout(() => {
      if (current) setStandard((prev) => engineAfterCap(prev));
    }, FLAG_WAIT_CAP_MS);
    void fetchPlayerFeatureFlags().then(async (flags: Record<string, boolean>) => {
      const known = typeof flags[tableFlagKey(id)] === "boolean";
      // Kontakterne kunne ikke læses: har kontoen tabellen, beholdes både den og mindet.
      if (!known && (await remembered)) return;
      answered = true;
      const on = flags[tableFlagKey(id)] === true;
      writeStandardOn(storage, id, on);
      // Svaret huskes kun, hvis det er samme konto før og efter kaldet.
      void Promise.all([account, currentUserId()]).then(([before, after]) => {
        if (known && before === after) writeAccountStandardOn(storage, id, before, on);
      });
      // Svaret er gemt, også når spilleren er gået videre; kun en åben side skal tegnes.
      if (!current) return;
      if (!on) return choose(false);
      return loadStandardDataTable().then(
        () => choose(true),
        () => choose(false),
      );
    });
    return () => {
      current = false;
      clearTimeout(cap);
    };
  }, [id, rowsShown]);
  if (standard === true) return { ...base, on: true, ready: true, standard: true, before: base };
  return { ...base, ready: standard === false && base.ready, standard: false, before: base };
}

export function EngineDataTable({
  engine,
  hiddenColumns = null,
  standardProps = undefined,
  ...props
}: {
  engine: TableEngine & { standard?: boolean };
  hiddenColumns?: Iterable<string> | null;
  /** #9329: det, kun den færdige tabel bruger (tableId, phoneDefaults, legacyColumns ...). */
  standardProps?: AnyProps;
} & AnyProps) {
  const hasRows = Array.isArray(props.rows) && props.rows.length > 0;
  // Låsen sættes i samme commit, som rækkerne tegnes i (før browseren maler).
  useRowsShownLock(engine, hasRows);
  const Standard = engine.standard ? LoadedStandardDataTable : null;
  if (Standard) return <Standard {...props} {...standardProps} />;
  const Tanstack = engine.on ? LoadedTanstackDataTable : null;
  if (!Tanstack) return <DataTable {...props} />;
  return <Tanstack {...props} hiddenColumns={hiddenColumns} />;
}
