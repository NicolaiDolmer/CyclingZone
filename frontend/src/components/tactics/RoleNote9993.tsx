// #9993: "Hans gamle opgave passer ikke til rollen ..." ved rollen, uden at rykke noget på siden.
//
// Teksten ligger i et lille panel hen over rytterens egne tal og åbner af sig selv, når spilleren skifter
// rollen. Bagefter står mærket tilbage på rolleknappens hjørne, og et tryk viser teksten igen. Hverken
// panelet eller mærket fylder i layoutet eller dækker en knap, så de andre ryttere og Gem bliver stående.
import { useRef, useState, type ReactNode } from "react";
import { AnchoredPanel, AlertTriangleIcon as AlertTriangleIconJs } from "../ui/index.js";
import { useDismiss } from "../ui/useDismiss.js";

type IconProps = { size?: number; className?: string; "aria-hidden"?: boolean | "true" };
const AlertTriangleIcon = AlertTriangleIconJs as unknown as (props: IconProps) => ReactNode;
const useDismissTyped = useDismiss as unknown as (ref: { current: HTMLElement | null }, onDismiss: () => void, active: boolean) => void;

/**
 * Rolleknappen med noten ved siden af. Kun et rolleskift på den viste etape åbner panelet af sig selv:
 * `role` er rollens navn, `stage` etapen (roller kan være forskellige fra etape til etape).
 */
export function RoleWithNote9993({ text, role, stage, children }: { text: string | null | undefined; role: string; stage: number | null | undefined; children: ReactNode }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState({ text: text ?? null, role, stage });
  if (seen.text !== (text ?? null) || seen.role !== role || seen.stage !== stage) {
    setSeen({ text: text ?? null, role, stage });
    setOpen(!!text && seen.stage === stage && (seen.role !== role || open));
  }
  useDismissTyped(ref, () => setOpen(false), open);
  return (
    <div ref={ref} className="relative w-fit max-w-full">
      {/* Et tryk på rollen åbner vælgeren: noten er læst. */}
      <div className="contents" onClickCapture={() => setOpen(false)}>{children}</div>
      {text && (
        <button
          type="button"
          data-testid="role-note-mark"
          aria-label={text}
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className="absolute -right-2 -top-2 inline-flex h-5! min-h-0! w-5 items-center justify-center rounded-cz border border-cz-border bg-cz-elevated p-0! text-cz-2 before:absolute before:-right-3 before:-top-2 before:bottom-0 before:left-0 hover:text-cz-1"
        >
          <AlertTriangleIcon size={13} aria-hidden="true" />
        </button>
      )}
      {text && open && (
        <AnchoredPanel role="status" data-testid="role-note" onClick={() => setOpen(false)} className="absolute left-full top-0 z-dropdown ms-4 flex w-60 items-start gap-1.5 whitespace-normal rounded-cz border border-cz-border bg-cz-elevated px-3 py-2 text-xs text-cz-1">
          <AlertTriangleIcon size={13} aria-hidden="true" className="mt-0.5 shrink-0 text-cz-2" />
          <span>{text}</span>
        </AnchoredPanel>
      )}
    </div>
  );
}

/** Mærket i en lukket række på telefon, ved rollens navn. Teksten står i rytterens ark. */
export function RoleNoteMark9993({ text }: { text: string | null | undefined }) {
  if (!text) return null;
  return <span role="img" aria-label={text} title={text} className="inline-flex text-cz-2"><AlertTriangleIcon size={11} aria-hidden="true" /></span>;
}
