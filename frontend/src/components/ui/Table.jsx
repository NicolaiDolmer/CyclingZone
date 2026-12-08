import { cellClass } from "./tableStyles.js";
import { useTranslation } from "react-i18next";
import { SortIndicator, SORT_BUTTON, ariaSortFor } from "./SortableTh.jsx";

export function Table({ className = "", children, ...rest }) {
  return (
    <div className="overflow-x-auto">
      <table className={`w-full border-collapse ${className}`} {...rest}>
        {children}
      </table>
    </div>
  );
}

export function Tr({ className = "", children, ...rest }) {
  return (
    <tr className={`group transition-colors duration-150 hover:bg-cz-subtle ${className}`} {...rest}>
      {children}
    </tr>
  );
}

// Th — statisk header som standard. Angiv sortKey + sort + sortDir + onSort for
// at gøre den til en klikbar, sorterbar header med samme retnings-indikator og
// aria-sort som den kanoniske SortableTh (så en <Table>-baseret tabel kan
// sortere uden at skifte til rå <table>/<SortTh>). Uden onSort er adfærden
// uændret — eksisterende ikke-sorterbare headers rører intet.
/**
 * @param {{ numeric?: boolean, sticky?: boolean, sortKey?: any, sort?: any, sortDir?: any,
 *   onSort?: any, className?: string, children?: any, [key: string]: any }} props
 */
export function Th({ numeric = false, sticky = false, sortKey, sort, sortDir, onSort, className = "", children, ...rest }) {
  const { t } = useTranslation("common");
  const sortable = typeof onSort === "function" && sortKey != null;
  const active = sortable && sort === sortKey;
  const stickyCls = sticky ? "sticky left-0 z-sticky" : "";
  // #9065: sortable-table-mønstret. Klikket ejes af en <button> i <th> (tastatur),
  // aria-sort står kun på den aktive kolonne, og kun den viser en pil.
  return (
    <th
      className={`${cellClass({ numeric, header: true })} bg-cz-subtle ${stickyCls} ${className}`}
      aria-sort={sortable ? ariaSortFor(active, sortDir) : undefined}
      {...rest}
    >
      {sortable ? (
        <button
          type="button"
          onClick={() => onSort(sortKey)}
          aria-description={t("table.sortable")}
          className={`${SORT_BUTTON} ${active ? "text-cz-1" : "hover:text-cz-2"}`}
        >
          {children}
          <SortIndicator active={active} dir={sortDir} />
        </button>
      ) : (
        children
      )}
    </th>
  );
}

export function Td({ numeric = false, sticky = false, className = "", children, ...rest }) {
  const stickyCls = sticky ? "sticky left-0 z-sticky bg-cz-card group-hover:bg-cz-subtle" : "";
  return (
    <td className={`${cellClass({ numeric })} ${stickyCls} ${className}`} {...rest}>
      {children}
    </td>
  );
}

export function JerseyDot({ color = "#888", title, className = "" }) {
  return (
    <span
      aria-hidden={title ? undefined : "true"}
      aria-label={title}
      title={title}
      className={`inline-block h-2.5 w-2.5 rounded-cz-pill ring-1 ring-cz-border ${className}`}
      style={{ backgroundColor: color }}
    />
  );
}
