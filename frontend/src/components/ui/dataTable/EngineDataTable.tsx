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
import {
  FLAG_WAIT_CAP_MS,
  decideEngine,
  defaultEngineStorage,
  engineAfterCap,
  readCachedEngine,
  readStandardOn,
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

let LoadedStandardDataTable: ComponentType<AnyProps> | null = null;

function loadStandardDataTable(): Promise<void> {
  return loadWithRetry(() =>
    import("./StandardDataTable.tsx").then((m) => ({ default: m.StandardDataTable as unknown as ComponentType<AnyProps> })),
  ).then((m: { default: ComponentType<AnyProps> }) => {
    LoadedStandardDataTable = m.default;
  });
}

export interface StandardTableEngine extends TableEngine {
  /** Tabellens egen kontakt er tændt, og den færdige tabel er hentet. */
  standard: boolean;
}

/**
 * Motoren for en tabel med egen kontakt (`table_<id>_9329`).
 *
 * Slukket kontakt = præcis som før: rytterdatabasen og Trup følger den fælles
 * `tanstack_table_9074` (`shared: true`); alle andre tegner den nuværende tabel uden
 * at vente på noget. Tændt huskes på enheden, så næste besøg går direkte til den
 * færdige tabel; første gang skiftes kun, hvis rækkerne ikke allerede står der.
 */
export function useTableEngine(id: TableId, { shared = false }: { shared?: boolean } = {}): StandardTableEngine {
  const base = useTanstackTableEngine(shared);
  const { rowsShown } = base;
  const [standard, setStandard] = useState<boolean | null>(() => (readStandardOn(defaultEngineStorage(), id) ? null : false));
  useEffect(() => {
    let current = true;
    // Et friskt "slukket" må ikke overhales af et husket "tændt", der henter færdig bagefter.
    let answer: boolean | null = null;
    const choose = (on: boolean) => {
      if (current) setStandard((prev) => decideEngine(prev, on, rowsShown.current));
    };
    const load = () =>
      loadStandardDataTable().then(
        () => choose(answer !== false),
        () => choose(false),
      );
    if (readStandardOn(defaultEngineStorage(), id)) void load();
    const cap = setTimeout(() => {
      if (current) setStandard((prev) => engineAfterCap(prev));
    }, FLAG_WAIT_CAP_MS);
    void fetchPlayerFeatureFlags().then((flags: Record<string, boolean>) => {
      if (!current) return;
      answer = flags[tableFlagKey(id)] === true;
      writeStandardOn(defaultEngineStorage(), id, answer);
      if (answer) void load();
      else choose(false);
    });
    return () => {
      current = false;
      clearTimeout(cap);
    };
  }, [id, rowsShown]);
  if (standard === true) return { ...base, on: true, ready: true, standard: true };
  return { ...base, ready: standard === false && base.ready, standard: false };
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
  useLayoutEffect(() => {
    if (hasRows) engine.rowsShown.current = true;
  }, [hasRows, engine.rowsShown]);
  const Standard = engine.standard ? LoadedStandardDataTable : null;
  if (Standard) return <Standard {...props} {...standardProps} />;
  const Tanstack = engine.on ? LoadedTanstackDataTable : null;
  if (!Tanstack) return <DataTable {...props} />;
  return <Tanstack {...props} hiddenColumns={hiddenColumns} />;
}
