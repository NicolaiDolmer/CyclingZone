// #9993: "Hans gamle opgave passer ikke til rollen ..." ved rollen, uden at rykke noget på siden.
//
// Teksten ligger i et lille panel oven på tabellen og åbner af sig selv, når spilleren skifter rollen.
// Bagefter står mærket tilbage under rollen, og et tryk viser teksten igen. Hverken panelet eller mærket
// fylder i layoutet, så de andre ryttere og Gem bliver stående.
import { useRef, useState, type ReactNode } from "react";
import { AnchoredPanel, AlertTriangleIcon as AlertTriangleIconJs } from "../ui/index.js";
import { useDismiss } from "../ui/useDismiss.js";

type IconProps = { size?: number; className?: string; "aria-hidden"?: boolean | "true" };
const AlertTriangleIcon = AlertTriangleIconJs as unknown as (props: IconProps) => ReactNode;
const useDismissTyped = useDismiss as unknown as (ref: { current: HTMLElement | null }, onDismiss: () => void, active: boolean) => void;

/** Rolleknappen med noten under sig. `role` er rollens navn: kun et rolleskift åbner panelet af sig selv. */
export function RoleWithNote9993({ text, role, children }: { text: string | null | undefined; role: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState({ text: text ?? null, role });
  if (seen.text !== (text ?? null) || seen.role !== role) {
    setSeen({ text: text ?? null, role });
    setOpen(!!text && seen.role !== role);
  }
  useDismissTyped(ref, () => setOpen(false), open);
  return (
    <div ref={ref} className="relative w-fit max-w-full">
      {children}
      {text && (
        <button
          type="button"
          data-testid="role-note-mark"
          aria-label={text}
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className="absolute left-0 top-full inline-flex h-5 w-7 items-center justify-center text-cz-2 before:absolute before:-inset-x-2 before:-bottom-2 before:top-0 hover:text-cz-1"
        >
          <AlertTriangleIcon size={13} aria-hidden="true" />
        </button>
      )}
      {text && open && (
        <AnchoredPanel role="status" data-testid="role-note" className="absolute left-0 top-full z-dropdown mt-1 flex w-72 items-start gap-1.5 whitespace-normal rounded-cz border border-cz-border bg-cz-elevated px-3 py-2 text-xs text-cz-1">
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
