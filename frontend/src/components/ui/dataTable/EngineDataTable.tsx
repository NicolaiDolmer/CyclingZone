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
  writeCachedEngine,
} from "../../../lib/tanstackTableEngine.ts";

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

export function useTanstackTableEngine(): TableEngine {
  // null = ikke valgt endnu. Husket "tændt" vælges først, når modulet er hentet.
  const [engine, setEngine] = useState<boolean | null>(() => {
    const cached = readCachedEngine(defaultEngineStorage());
    return cached === true ? null : cached;
  });
  const rowsShown = useRef(false);
  useEffect(() => {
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
  }, []);
  return { on: engine === true, ready: engine !== null, rowsShown };
}

export function EngineDataTable({
  engine,
  hiddenColumns = null,
  ...props
}: { engine: TableEngine; hiddenColumns?: Iterable<string> | null } & AnyProps) {
  const hasRows = Array.isArray(props.rows) && props.rows.length > 0;
  // Låsen sættes i samme commit, som rækkerne tegnes i (før browseren maler).
  useLayoutEffect(() => {
    // eslint-disable-next-line react-hooks/immutability -- #9539: fundet, da #5271 udvidede ESLint til TypeScript
    if (hasRows) engine.rowsShown.current = true;
  }, [hasRows, engine.rowsShown]);
  const Tanstack = engine.on ? LoadedTanstackDataTable : null;
  if (!Tanstack) return <DataTable {...props} />;
  return <Tanstack {...props} hiddenColumns={hiddenColumns} />;
}
