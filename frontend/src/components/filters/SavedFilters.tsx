// #9116 · Gemte filtre på kontoen, delt af Rytterdatabasen, Auktioner og
// Transfermarkedet. Kontrakt (aftalt med TASTE-sporet 4/12):
//   <SavedFilters filters={...} onApply={(filters) => ...} />
// `userId`/`teamId` kan gives af en side, der allerede kender dem; ellers slås
// de op her. `defaults` er sidens standardfiltre: kun afvigelser gemmes, og et
// filter tæller som valgt, når siden står præcis på det.
//
// Ejer 4/12 (billede-go): ét-tryk-chips med bogmærke i en synlig række, "Save"
// som stiplet chip. Gratis spillere ser én låst chip, der åbner et lille vindue
// med "See Pro" (eneste guld-knap) og "Not now" (MOBILE_TASTE, gemte filtre).
// Flytningen fra browseren er stille; kun hvis der ikke er plads, vises en note.
//
// Arv fra #4649/#6286 (SavedFiltersBar): Pro slås op her (useSubscription),
// intet vises mens hold/abonnement indlæses, en opslagsfejl giver "Try again",
// slet er en selvstændig knap, dublet-navne afvises, og loftet forklares.
import { useEffect, useState, type ComponentType, type ReactNode, type KeyboardEvent, type ChangeEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { Button as ButtonBase, Input as InputBase } from "../ui";
import ModalBase from "../ui/Modal.jsx";
import { buttonClass } from "../ui/buttonStyles.js";
import { XIcon, BookmarkIcon, CloudIcon, LockIcon, PlusIcon } from "../ui/icons/index.jsx";
import { useSubscription } from "../../lib/useSubscription.js";
import { useMyTeamId } from "../../hooks/useMyTeamId.js";
import { hasProFeatureAccess, proBenefitPath } from "../../lib/pro/proAccess.ts";
import { isPlayApp } from "../../pwa/playApp.ts";
import { savedFilterNameError, MAX_SAVED_FILTERS } from "../../lib/savedRiderFilters.js";
import { compactFilters, useSavedFilters, type FilterValues, type SaveOutcome } from "../../lib/savedFilters.ts";

// Primitiverne i components/ui er stadig .jsx uden typer (samme greb som RacePeekCard.tsx).
interface ButtonProps { size?: string; variant?: string; onClick?: () => void; disabled?: boolean; children?: ReactNode }
interface InputProps {
  size?: string; autoFocus?: boolean; value: string; maxLength?: number; placeholder?: string; className?: string;
  onChange: (e: ChangeEvent<HTMLInputElement>) => void; onKeyDown?: (e: KeyboardEvent<HTMLInputElement>) => void;
  "aria-label"?: string; "aria-invalid"?: boolean; "aria-describedby"?: string;
}
interface ModalProps { open: boolean; onClose: () => void; title: string; size?: string; children?: ReactNode }
const Button = ButtonBase as unknown as ComponentType<ButtonProps>;
const Input = InputBase as unknown as ComponentType<InputProps>;
const Modal = ModalBase as unknown as ComponentType<ModalProps>;
const SEE_PRO_CLASS = buttonClass({ variant: "primary", size: "md", fullWidth: true });

export interface SavedFiltersProps {
  filters: FilterValues;
  onApply: (filters: FilterValues) => void;
  defaults?: FilterValues | null;
  userId?: string | null;
  teamId?: string | null;
  className?: string;
}

const CHIP =
  "inline-flex min-h-10 sm:min-h-8 whitespace-nowrap rounded-cz border text-xs font-medium transition-colors";
const CHIP_IDLE = "border-cz-border bg-cz-card text-cz-1 hover:border-cz-accent/40";
const CHIP_ON = "border-cz-accent bg-cz-accent/10 text-cz-1";

function useSessionUserId(given: string | null | undefined) {
  const [userId, setUserId] = useState<string | null>(given ?? null);
  useEffect(() => {
    if (given) { setUserId(given); return undefined; }
    let alive = true;
    import("../../lib/supabase.ts")
      .then(({ getSession }) => getSession())
      .then(({ data }) => { if (alive) setUserId(data?.session?.user?.id ?? null); })
      .catch(() => {});
    return () => { alive = false; };
  }, [given]);
  return userId;
}

function sameFilters(a: FilterValues, b: FilterValues) {
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => b[k] === a[k]);
}

/**
 * #6584: skal tabellens "Gemte filtre"-knap skjules? Kun i Play-appen for en spiller uden Pro,
 * og mens svaret mangler, så knappen aldrig åbner et tomt ark. Uden for appen slås intet op
 * (teamId = null), så nettets sider laver ingen ekstra forespørgsel. Fejler opslaget, vises
 * knappen, fordi arket så har "Prøv igen" (samme regel som SavedFilters selv).
 */
export function useHideSavedFilters(teamId: string | null | undefined): boolean {
  const play = isPlayApp();
  const { isPro, isFounder, loading, error } = useSubscription(play ? teamId ?? null : null);
  if (!play) return false;
  if (!teamId || loading) return true;
  if (error) return false;
  return !hasProFeatureAccess({ isPro, isFounder });
}

export default function SavedFilters({ filters, onApply, defaults = null, userId: givenUserId, teamId: givenTeamId, className = "" }: SavedFiltersProps) {
  const { t } = useTranslation("pro");
  const { teamId: lookedUpTeamId, resolved: teamResolved } = useMyTeamId();
  const teamId = givenTeamId ?? (teamResolved ? lookedUpTeamId : null);
  const userId = useSessionUserId(givenUserId);
  const { isPro, isFounder, loading: subLoading, error: subError, reload: reloadSub } = useSubscription(teamId);
  const pro = Boolean(teamId) && !subLoading && !subError && hasProFeatureAccess({ isPro, isFounder });
  const saved = useSavedFilters({ userId, enabled: pro, canWrite: pro });
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const [saveError, setSaveError] = useState<Exclude<SaveOutcome, "saved"> | null>(null);
  const [upsellOpen, setUpsellOpen] = useState(false);

  // Holdet er ikke kendt endnu, eller abonnementet indlæses: vis intet.
  if (!teamId || subLoading) return null;

  // #6584: i Play-appen ser en spiller uden Pro intet om Pro. Fejler opslaget, kan spilleren have
  // Pro, så "Prøv igen" bliver, men uden at nævne Pro.
  if (!pro && !subError && isPlayApp()) return null;

  if (subError) {
    return (
      <div className={`flex items-center justify-between gap-3 flex-wrap rounded-cz border border-cz-border bg-cz-card px-3 py-2 ${className}`}>
        <span className="text-xs text-cz-2">{t(isPlayApp() ? "savedFilters.title" : "savedFilters.statusError")}</span>
        <Button size="sm" variant="secondary" onClick={reloadSub}>{t("savedFilters.retry")}</Button>
      </div>
    );
  }

  if (!pro) {
    return (
      <div className={`flex flex-wrap items-center gap-2 ${className}`}>
        <button
          type="button"
          onClick={() => setUpsellOpen(true)}
          className={`${CHIP} ${CHIP_IDLE} items-center gap-1.5 px-2.5 text-cz-2`}
        >
          <LockIcon size={13} aria-hidden="true" />
          {t("savedFilters.lockedChip")}
        </button>
        <Modal
          open={upsellOpen}
          onClose={() => setUpsellOpen(false)}
          title={t("savedFilters.title")}
          size="sm"
        >
          <p className="text-sm text-cz-2 mb-4">{t("savedFilters.upsellSheet")}</p>
          <div className="flex flex-col gap-2">
            <Link to={proBenefitPath("filters")} className={SEE_PRO_CLASS}>
              {t("savedFilters.seePro")}
            </Link>
            <Button variant="ghost" onClick={() => setUpsellOpen(false)}>{t("savedFilters.notNow")}</Button>
          </div>
        </Modal>
      </div>
    );
  }

  if (saved.status === "idle" || saved.status === "loading") return null;

  const items = saved.items;
  const current = compactFilters(filters, defaults);
  const nameError = naming && name.trim() ? savedFilterNameError(items, name) : null;
  const atLimit = items.length >= MAX_SAVED_FILTERS;

  async function handleSave() {
    if (savedFilterNameError(items, name)) return;
    const out = await saved.save(name.trim(), current);
    if (out === "saved") {
      setName("");
      setNaming(false);
      setSaveError(null);
    } else {
      setSaveError(out);
    }
  }

  function handleCancel() {
    setNaming(false);
    setName("");
    setSaveError(null);
  }

  const shownError = nameError === "duplicate" || saveError === "duplicate"
    ? t("savedFilters.duplicate")
    : saveError === "limit"
      ? t("savedFilters.limit", { max: MAX_SAVED_FILTERS })
      : saveError === "failed" ? t("savedFilters.saveFailed") : null;

  return (
    <div className={`flex flex-col gap-2 ${className}`} data-testid="saved-filters">
      {/* Telefon: én vandret rullende række (MOBILE_TASTE); computer: brydes. */}
      <div className="-mx-1 flex flex-nowrap items-center gap-2 overflow-x-auto px-1 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0 scrollbar-none [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden [&>*]:shrink-0">
        {saved.status === "server" && items.length > 0 && (
          <span className="hidden sm:inline-flex items-center gap-1.5 text-2xs text-cz-3">
            <CloudIcon size={12} aria-hidden="true" />
            {t("savedFilters.savedOnAccount")}
          </span>
        )}
        {items.map((f) => {
          const on = sameFilters(compactFilters(f.filters, defaults), current);
          return (
            <span key={f.id} className={`${CHIP} items-stretch ${on ? CHIP_ON : CHIP_IDLE}`}>
              <button
                type="button"
                onClick={() => onApply(f.filters)}
                aria-pressed={on}
                className="inline-flex items-center gap-1.5 px-2.5 rounded-l-cz"
              >
                <BookmarkIcon size={13} aria-hidden="true" className="text-cz-accent-t" />
                {f.name}
              </button>
              <button
                type="button"
                onClick={() => { void saved.remove(f.id); }}
                aria-label={t("savedFilters.removeNamed", { name: f.name })}
                title={t("savedFilters.remove")}
                className="inline-flex min-w-10 sm:min-w-8 items-center justify-center border-l border-cz-border rounded-r-cz text-cz-3 hover:text-cz-danger transition-colors"
              >
                <XIcon size={13} aria-hidden="true" />
              </button>
            </span>
          );
        })}

        {naming ? (
          <span className="inline-flex flex-wrap items-center gap-1.5">
            <Input
              size="sm"
              autoFocus
              value={name}
              maxLength={50}
              onChange={(e) => { setName(e.target.value); setSaveError(null); }}
              placeholder={t("savedFilters.namePlaceholder")}
              aria-label={t("savedFilters.namePlaceholder")}
              aria-invalid={Boolean(shownError) || undefined}
              aria-describedby={shownError ? "saved-filter-name-error" : undefined}
              onKeyDown={(e) => { if (e.key === "Enter") void handleSave(); if (e.key === "Escape") handleCancel(); }}
              className="w-40"
            />
            <Button size="sm" variant="secondary" onClick={() => void handleSave()} disabled={!name.trim() || Boolean(nameError)}>
              {t("savedFilters.saveConfirm")}
            </Button>
            <Button size="sm" variant="ghost" onClick={handleCancel}>
              {t("savedFilters.cancel")}
            </Button>
          </span>
        ) : atLimit ? (
          <span className="text-2xs text-cz-3">{t("savedFilters.limit", { max: MAX_SAVED_FILTERS })}</span>
        ) : (
          <button
            type="button"
            onClick={() => setNaming(true)}
            className={`${CHIP} items-center gap-1.5 border-dashed border-cz-border px-2.5 text-cz-2 hover:text-cz-1`}
          >
            <PlusIcon size={12} aria-hidden="true" />
            {t("savedFilters.save")}
          </button>
        )}
      </div>
      {shownError && (
        <span id="saved-filter-name-error" role="status" className="text-2xs text-cz-danger">{shownError}</span>
      )}
      {saved.leftover > 0 && (
        <p role="status" className="flex items-center gap-2 rounded-cz border border-cz-border bg-cz-card px-3 py-2 text-xs text-cz-2">
          <CloudIcon size={13} aria-hidden="true" className="shrink-0" />
          {t("savedFilters.leftover", { count: saved.leftover, max: MAX_SAVED_FILTERS })}
        </p>
      )}
    </div>
  );
}
