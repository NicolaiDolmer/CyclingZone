// #8419: rollen vaelges paa kort, der siger, hvad rollen goer i netop dette terraen, som paa den gamle
// planlaegningsside (RoleCard, samme tekster). Tabellen ruller vandret og ville klippe et panel inde i
// raekken, saa kortene ligger i en portal: ved knappen paa computer, som et ark fra bunden paa telefon.
// Placeringen er JS som resten af spillet (overlayPlacement.ts forklarer hvorfor ikke CSS-ankre).
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDownIcon, Portal, useModalA11y, XIcon } from "./primitives.ts";
import { clampLeft, EDGE } from "../ui/overlayPlacement.ts";
import { roleHint } from "../../lib/roleHint.js";
import type { RoleKey } from "../../lib/planningWorkbench.ts";

type Props = {
  name: string;
  value: RoleKey;
  roles: RoleKey[];
  /** Loebets terraen. Null, naar ingen terraentype fylder mest: saa vises rollerne uden forklaring. */
  terrain: string | null;
  onChange: (role: RoleKey) => void;
  className?: string;
};

const PHONE = "(max-width: 639px)";
const GAP = 4;

export default function RolePicker({ name, value, roles, terrain, onChange, className = "" }: Props) {
  const { t } = useTranslation("planning");
  const anchor = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      <button
        ref={anchor}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${t("squad.roleFor", { name })}: ${t(`role.${value}`)}`}
        onClick={() => setOpen((was) => !was)}
        data-testid="planning-role"
        className={`inline-flex items-center justify-between gap-1 whitespace-nowrap rounded-cz border border-cz-border bg-cz-card text-xs text-cz-1 transition-colors hover:border-cz-border-strong ${className}`}
      >
        {t(`role.${value}`)}
        <ChevronDownIcon size={12} className="shrink-0 text-cz-3" aria-hidden="true" />
      </button>
      {open && (
        <RolePanel
          anchor={anchor}
          title={t("squad.roleFor", { name })}
          value={value}
          roles={roles}
          terrain={terrain}
          onClose={close}
          onPick={(role) => {
            onChange(role);
            close();
          }}
        />
      )}
    </>
  );
}

function RolePanel({ anchor, title, value, roles, terrain, onClose, onPick }: {
  anchor: { current: HTMLButtonElement | null };
  title: string;
  value: RoleKey;
  roles: RoleKey[];
  terrain: string | null;
  onClose: () => void;
  onPick: (role: RoleKey) => void;
}) {
  const { t } = useTranslation("planning");
  const { t: tr } = useTranslation("races");
  const panel = useModalA11y(onClose, true);
  const [phone] = useState(() => window.matchMedia(PHONE).matches);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (phone) return undefined;
    const place = () => {
      const from = anchor.current?.getBoundingClientRect();
      const el = panel.current;
      if (!from || !el) return;
      const below = from.bottom + GAP;
      const fits = below + el.offsetHeight <= window.innerHeight - EDGE;
      setAt({
        left: clampLeft(from.left, el.offsetWidth, window.innerWidth),
        top: fits ? below : Math.max(EDGE, from.top - GAP - el.offsetHeight),
      });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [anchor, panel, phone]);

  // Et klik udenfor lukker. Knappen selv taeller ikke med: den lukker med sit eget klik.
  useEffect(() => {
    const onPointer = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!panel.current?.contains(target) && !anchor.current?.contains(target)) onClose();
    };
    document.addEventListener("mousedown", onPointer);
    return () => document.removeEventListener("mousedown", onPointer);
  }, [anchor, panel, onClose]);

  const cards = (
    <div className="grid grid-cols-2 gap-1.5">
      {roles.map((role) => {
        const hint = terrain ? roleHint(role, terrain) : null;
        const active = role === value;
        return (
          <button
            key={role}
            type="button"
            aria-pressed={active}
            onClick={() => onPick(role)}
            className={`min-h-11 rounded-cz border px-3 py-2 text-left align-top transition-colors ${
              active ? "border-cz-accent bg-cz-accent/10" : "border-cz-border bg-cz-card hover:border-cz-accent/50 hover:bg-cz-subtle"
            }`}
          >
            <span className={`block text-xs font-semibold ${active ? "text-cz-accent-t" : "text-cz-1"}`}>{t(`role.${role}`)}</span>
            {hint && <span className="mt-0.5 block text-2xs leading-snug text-cz-3">{tr(hint.descKey)}</span>}
          </button>
        );
      })}
    </div>
  );

  if (!phone) {
    return (
      <Portal>
        <div
          ref={panel}
          tabIndex={-1}
          role="dialog"
          aria-label={title}
          data-testid="planning-role-panel"
          style={{ left: at?.left ?? 0, top: at?.top ?? 0, visibility: at ? "visible" : "hidden" }}
          className="fixed z-overlay max-h-[calc(100dvh-1rem)] w-88 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-cz border border-cz-border bg-cz-elevated p-2 shadow-overlay outline-hidden"
        >
          {cards}
        </div>
      </Portal>
    );
  }
  return (
    <Portal>
      <div className="fixed inset-0 z-modal flex items-end justify-center">
        <div className="cz-overlay-backdrop absolute inset-0 bg-black/60" aria-hidden="true" onClick={onClose} />
        <div
          ref={panel}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-label={title}
          data-testid="planning-role-panel"
          className="cz-overlay-panel relative max-h-[85dvh] w-full max-w-lg overflow-y-auto rounded-t-cz border-x border-t border-cz-border bg-cz-card px-3 pb-4 pt-3 shadow-overlay outline-hidden"
        >
          <div className="flex items-center justify-between pb-1 ps-1">
            <p className="text-sm font-semibold text-cz-1">{title}</p>
            <button
              type="button"
              onClick={onClose}
              aria-label={t("common:actions.close")}
              className="inline-flex h-11 w-11 items-center justify-center rounded-cz text-cz-3 transition-colors hover:bg-cz-subtle hover:text-cz-1"
            >
              <XIcon size={18} aria-hidden="true" />
            </button>
          </div>
          {cards}
        </div>
      </div>
    </Portal>
  );
}
