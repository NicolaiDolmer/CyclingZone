import type { CSSProperties, ReactNode } from "react";

type Props = {
  rows: number;
  mobile: boolean;
  standard: boolean;
};

export default function RidersTableSkeleton({ rows, mobile, standard }: Props) {
  // The standard table has 33 px rows (45 px for touch). The previous
  // table has 26 px of cell padding and a 1 px rule. Its Scout control
  // on a phone or touch screen needs 44 px of content height.
  const rowHeight = mobile ? 71 : standard ? 33 : 51;
  const touchRowHeight = standard ? 45 : 71;
  const style = {
    "--riders-row-height": `${rowHeight}px`,
    "--riders-touch-row-height": `${touchRowHeight}px`,
  } as CSSProperties;

  return (
    <div aria-hidden="true" data-testid="riders-table-loading" style={style} className="-my-4">
      {Array.from({ length: rows }, (_, index) => (
        <div
          key={index}
          className="grid min-h-[var(--riders-row-height)] grid-cols-[2fr_1fr_1fr_1fr] items-center gap-3 border-b border-cz-border last:border-b-0
            [content-visibility:auto] [contain-intrinsic-block-size:calc(var(--riders-row-height)_-_1px)]
            pointer-coarse:min-h-[var(--riders-touch-row-height)] pointer-coarse:[contain-intrinsic-block-size:calc(var(--riders-touch-row-height)_-_1px)]"
        >
          <span className="cz-skeleton-static h-3 w-3/4 max-w-36 rounded-cz" />
          <span className="cz-skeleton-static h-3 w-1/2 max-w-10 justify-self-end rounded-cz" />
          <span className="cz-skeleton-static h-3 w-1/2 max-w-10 justify-self-end rounded-cz" />
          <span className="cz-skeleton-static h-3 w-1/2 max-w-10 justify-self-end rounded-cz" />
        </div>
      ))}
    </div>
  );
}

export function SavedRiderFiltersSlot({ children, reserve }: { children: ReactNode; reserve: boolean }) {
  return (
    <div data-testid="riders-saved-filter-slot">
      <div className="peer empty:hidden">{children}</div>
      {reserve && (
        <div
          aria-hidden="true"
          className="hidden min-h-[57px] items-center border-b border-cz-border px-3
            peer-empty:flex sm:min-h-[49px] sm:px-4"
        >
          <span className="cz-skeleton-static h-3 w-24 rounded-cz" />
        </div>
      )}
    </div>
  );
}
