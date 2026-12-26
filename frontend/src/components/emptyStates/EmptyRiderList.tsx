// #9447 (ejer 22/12, Fælles 5): rigtige ryttere under linjen på en tom side.
// Computer: handlingen står først. Telefon: handlingen står sidst, under
// tommelfingeren, og den sidste talkolonne står som en linje under værdien, så
// intet ruller vandret.
import type { ComponentType, ReactNode } from "react";
import NationCell from "../rider/NationCell";
import RiderNameCellJsx from "../rider/RiderNameCell.jsx";
import { useIsMobileViewport } from "../../hooks/useMediaQuery";

const RiderNameCell = RiderNameCellJsx as unknown as ComponentType<{
  id: string;
  firstname?: string | null;
  lastname?: string | null;
  wrap?: boolean;
}>;

export interface EmptyListRider {
  id: string;
  firstname: string | null;
  lastname: string | null;
  nationality_code: string | null;
}

export interface EmptyListRow {
  key: string;
  rider: EmptyListRider;
  age: number | null;
  type?: ReactNode;
  value: ReactNode;
  extra?: ReactNode;
  action?: ReactNode;
}

interface Props {
  label: string;
  rows: EmptyListRow[];
  riderHeader: string;
  ageHeader: string;
  /** Rytterens type i sin egen kolonne, kun på computer (ejer 22/12). */
  typeHeader?: string;
  valueHeader: string;
  extraHeader?: string;
  /** Kolonne med en handling pr. række; udelades, når rækken kun har navnet som link. */
  actionHeader?: { wide: string; phone: string };
  footer?: ReactNode;
}

const HEAD = "py-1.5 px-2 text-2xs font-normal text-cz-3";
const CELL = "px-2 py-1 align-middle";

export default function EmptyRiderList({
  label,
  rows,
  riderHeader,
  ageHeader,
  typeHeader,
  valueHeader,
  extraHeader,
  actionHeader,
  footer,
}: Props) {
  const isMobile = useIsMobileViewport();
  const typeShown = !isMobile && !!typeHeader;
  const extraShown = !isMobile && !!extraHeader;
  const extraBelow = isMobile && !!extraHeader;
  const actionCell = (row: EmptyListRow) => (
    <td className={`${CELL} w-px text-center`}>{row.action}</td>
  );
  return (
    <div className="border-t border-cz-border" data-empty-list="">
      <table aria-label={label} data-sort-exempt="kort forslagsliste i fast rækkefølge" className="w-full text-[13px] text-cz-1">
        <thead>
          <tr>
            {actionHeader && !isMobile && (
              <th scope="col" className={`${HEAD} w-px`}>
                <span className="sr-only">{actionHeader.wide}</span>
              </th>
            )}
            <th scope="col" className={`${HEAD} text-left`}>{riderHeader}</th>
            <th scope="col" className={`${HEAD} text-right`}>{ageHeader}</th>
            {typeShown && <th scope="col" className={`${HEAD} text-left`}>{typeHeader}</th>}
            {/* Ønsket bredde på telefon: pladsen gives kun, når navnene kan undvære den. */}
            <th scope="col" className={`${HEAD} ${extraBelow ? "w-[92px]" : ""} text-right`}>
              {valueHeader}
              {extraBelow && <span className="block text-3xs">{extraHeader}</span>}
            </th>
            {extraShown && <th scope="col" className={`${HEAD} text-right`}>{extraHeader}</th>}
            {actionHeader && isMobile && (
              <th scope="col" className={`${HEAD} w-px text-center`}>{actionHeader.phone}</th>
            )}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key} className={`border-t border-cz-border ${isMobile ? "h-12" : "h-[33px]"}`}>
              {actionHeader && !isMobile && actionCell(row)}
              <td className={CELL}>
                <span className="flex items-center gap-2">
                  <NationCell code={row.rider.nationality_code} flagOnly />
                  <RiderNameCell
                    id={row.rider.id}
                    firstname={row.rider.firstname}
                    lastname={row.rider.lastname}
                    wrap={isMobile}
                  />
                </span>
              </td>
              <td className={`${CELL} text-right font-data tabular-nums text-cz-2`}>{row.age ?? "—"}</td>
              {typeShown && <td className={CELL}>{row.type}</td>}
              <td className={`${CELL} text-right font-data font-semibold tabular-nums`}>
                {row.value}
                {extraBelow && <span className="block font-normal leading-tight">{row.extra}</span>}
              </td>
              {extraShown && <td className={`${CELL} text-right`}>{row.extra}</td>}
              {actionHeader && isMobile && actionCell(row)}
            </tr>
          ))}
        </tbody>
      </table>
      {footer && (
        <p className="border-t border-cz-border bg-cz-subtle px-3 py-2 text-center text-2xs text-cz-3">{footer}</p>
      )}
    </div>
  );
}
