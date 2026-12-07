// #6590 + #9238 · Den samlede Notifikationer-side paa profilens fane.
//
// Én tabel: emne x kanal (Push, Mail). Indbakken faar altid alt og har derfor
// ingen kolonne. Push-kolonnen, enheds-raekken og stille timer vises kun naar
// push er slaaet til for spilleren (app_config.push_enabled + VAPID, svaret fra
// GET /api/push/config); mail-raekkerne vises altid. Samme kort-anatomi som de
// andre sektioner paa fanen (Card p-5, text-sm-overskrift, text-xs-undertekst,
// Toggle). Knapperne er secondary/ghost: fanen har ingen gold primary (TASTE).
// Browserens tilladelses-dialog vises KUN efter et tryk paa knappen.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Card, CheckIcon, Toggle } from "../../components/ui";
import {
  disablePushOnThisDevice,
  enablePushOnThisDevice,
  fetchEmailPrefs,
  fetchPushConfig,
  getDeviceSubscription,
  saveEmailPrefs,
  savePushPrefs,
  sendTestPush,
  syncDeviceSubscription,
  type EmailPrefs,
  type EmailType,
  type PushConfig,
} from "./pushApi.ts";
import { logPushEnableResult, logPushSettingsViewed, logPushTurnedOff } from "./pushTelemetry.ts";
import { PUSH_CATEGORY_KEYS, pushSupportState, readPushEnv, type PushCategoryKey, type PushSupport } from "./pushSupport.ts";

/** Mail-raekker: én raekke kan daekke flere mailtyper (alle til eller alle fra). */
export const EMAIL_ROWS: ReadonlyArray<{ key: string; types: readonly EmailType[] }> = [
  { key: "summary", types: ["race_digest"] },
  { key: "news", types: ["welcome", "day1", "winback"] },
];

/** Nyt paa siden (#9238): faar et lille "Ny"-maerke. */
const NEW_CATEGORIES: ReadonlySet<PushCategoryKey> = new Set(["watchlist", "transfers", "board"]);

export type TestState = "idle" | "sending" | "sent" | "no_device" | "error";

export interface PushNotificationsCardViewProps {
  pushEnabled: boolean;
  support: PushSupport;
  subscribed: boolean;
  categories: PushConfig["categories"];
  quietHours: boolean;
  emailPrefs: EmailPrefs | null;
  busy: boolean;
  saving: string | null;
  testState: TestState;
  error: boolean;
  onEnable: () => void;
  onDisable: () => void;
  onSendTest: () => void;
  onToggleCategory: (key: PushCategoryKey, value: boolean) => void;
  onToggleQuietHours: (value: boolean) => void;
  onToggleEmail: (types: readonly EmailType[], value: boolean) => void;
}

function NewTag() {
  const { t } = useTranslation("common");
  return (
    <span className="ml-2 align-middle rounded-cz border border-cz-accent px-1.5 py-px text-xs font-semibold uppercase tracking-wide text-cz-accent-t">
      {t("push.new")}
    </span>
  );
}

const ROW = "grid grid-cols-[minmax(0,1fr)_3.25rem_3.25rem] items-center gap-x-2 py-2.5 border-t border-cz-border";
const DASH = <span className="justify-self-center text-cz-3 text-sm" aria-hidden="true">–</span>;

/** Ren visning (ogsaa brugt af skaermbillederne til PR'en). */
export function PushNotificationsCardView({
  pushEnabled,
  support,
  subscribed,
  categories,
  quietHours,
  emailPrefs,
  busy,
  saving,
  testState,
  error,
  onEnable,
  onDisable,
  onSendTest,
  onToggleCategory,
  onToggleQuietHours,
  onToggleEmail,
}: PushNotificationsCardViewProps) {
  const { t } = useTranslation("common");
  const note = !pushEnabled
    ? null
    : support === "ios-install"
      ? t("push.iosInstall")
      : support === "unsupported"
        ? t("push.unsupported")
        : support === "denied"
          ? t("push.denied")
          : null;
  const showEmail = emailPrefs !== null;
  const testMessage =
    testState === "sent" ? t("push.testSent") : testState === "no_device" ? t("push.testNoDevice") : testState === "error" ? t("push.error") : null;

  return (
    <Card id="settings-push" className="p-5 mb-4" data-testid="push-settings">
      <h2 className="text-cz-1 font-semibold text-sm mb-1">{t("push.title")}</h2>
      <p className="text-cz-3 text-xs mb-4 leading-relaxed">{t("push.subtitle")}</p>

      {note && <p className="text-cz-2 text-xs leading-relaxed bg-cz-subtle border border-cz-border rounded-cz p-3 mb-3">{note}</p>}

      {pushEnabled && support === "ok" && !subscribed && (
        <div className="mb-3">
          <Button variant="secondary" size="sm" onClick={onEnable} loading={busy} disabled={busy} data-testid="push-enable">
            {t("push.enable")}
          </Button>
        </div>
      )}

      {pushEnabled && support === "ok" && subscribed && (
        <div className="mb-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="flex items-center gap-2 text-cz-1 text-sm">
              <CheckIcon size={14} className="text-cz-success shrink-0" aria-hidden="true" />
              {t("push.statusOn")}
            </p>
            <div className="flex items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={onSendTest}
                loading={testState === "sending"}
                disabled={testState === "sending"}
                data-testid="push-test"
              >
                {t("push.sendTest")}
              </Button>
              <Button variant="ghost" size="sm" onClick={onDisable} disabled={busy} data-testid="push-disable">
                {t("push.disable")}
              </Button>
            </div>
          </div>
          {testMessage && (
            <p role="status" className={`text-xs mt-2 ${testState === "sent" ? "text-cz-2" : "text-cz-danger"}`} data-testid="push-test-result">
              {testMessage}
            </p>
          )}
        </div>
      )}

      <div role="table" aria-label={t("push.title")} data-testid="notification-matrix">
        <div role="row" className="grid grid-cols-[minmax(0,1fr)_3.25rem_3.25rem] gap-x-2 pb-2 text-cz-3 text-xs font-medium">
          <span role="columnheader">{t("push.colTopic")}</span>
          <span role="columnheader" className="justify-self-center">{pushEnabled ? t("push.colPush") : ""}</span>
          <span role="columnheader" className="justify-self-center">{showEmail ? t("push.colEmail") : ""}</span>
        </div>

        {pushEnabled &&
          PUSH_CATEGORY_KEYS.map((key) => (
            <div role="row" key={key} className={ROW}>
              <div role="cell" className="min-w-0">
                <p className="text-cz-1 text-sm">
                  {t(`push.category.${key}.label`)}
                  {NEW_CATEGORIES.has(key) && <NewTag />}
                </p>
                <p className="text-cz-3 text-xs leading-snug">{t(`push.category.${key}.desc`)}</p>
              </div>
              <div role="cell" className="justify-self-center">
                <Toggle
                  id={`push-category-${key}`}
                  label={null}
                  aria-label={`${t("push.colPush")}: ${t(`push.category.${key}.label`)}`}
                  checked={categories[key]}
                  disabled={saving !== null}
                  onChange={(e: { target: { checked: boolean } }) => onToggleCategory(key, e.target.checked)}
                />
              </div>
              <div role="cell" className="justify-self-center">{DASH}</div>
            </div>
          ))}

        {showEmail &&
          EMAIL_ROWS.map((row) => {
            const checked = row.types.every((type) => emailPrefs[type]);
            return (
              <div role="row" key={row.key} className={ROW}>
                <div role="cell" className="min-w-0">
                  <p className="text-cz-1 text-sm">{t(`push.email.${row.key}`)}</p>
                  {row.key === "summary" && <p className="text-cz-3 text-xs leading-snug">{t("push.emailDesc.summary")}</p>}
                </div>
                <div role="cell" className="justify-self-center">{pushEnabled ? DASH : null}</div>
                <div role="cell" className="justify-self-center">
                  <Toggle
                    id={`email-${row.key}`}
                    label={null}
                    aria-label={`${t("push.colEmail")}: ${t(`push.email.${row.key}`)}`}
                    checked={checked}
                    disabled={saving !== null}
                    onChange={(e: { target: { checked: boolean } }) => onToggleEmail(row.types, e.target.checked)}
                  />
                </div>
              </div>
            );
          })}

        {pushEnabled && (
          <div role="row" className={ROW}>
            <div role="cell" className="min-w-0">
              <p className="text-cz-1 text-sm">
                {t("push.quietHours")} <span className="tabular-nums">{t("push.quietHoursRange")}</span>
                <NewTag />
              </p>
              <p className="text-cz-3 text-xs leading-snug">{t("push.quietHoursHint")}</p>
            </div>
            <div role="cell" className="justify-self-center">
              <Toggle
                id="push-quiet-hours"
                label={null}
                aria-label={t("push.quietHours")}
                checked={quietHours}
                disabled={saving !== null}
                onChange={(e: { target: { checked: boolean } }) => onToggleQuietHours(e.target.checked)}
              />
            </div>
            <div role="cell" className="justify-self-center">{showEmail ? DASH : null}</div>
          </div>
        )}
      </div>

      {error && (
        <p role="alert" className="text-cz-danger text-xs mt-3">
          {t("push.error")}
        </p>
      )}
    </Card>
  );
}

export default function PushNotificationsCard() {
  const [config, setConfig] = useState<PushConfig | null>(null);
  const [emailPrefs, setEmailPrefs] = useState<EmailPrefs | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [support, setSupport] = useState<PushSupport>("unsupported");
  const [subscribed, setSubscribed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState<string | null>(null);
  const [testState, setTestState] = useState<TestState>("idle");
  const [error, setError] = useState(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      const [cfg, mail] = await Promise.all([fetchPushConfig(), fetchEmailPrefs()]);
      if (!alive) return;
      setEmailPrefs(mail);
      if (cfg?.enabled && cfg.publicKey) {
        const state = pushSupportState(readPushEnv(window));
        const sub = state === "ok" ? await getDeviceSubscription() : null;
        // Samme enhed kan skifte konto: knyt endpointet til den der er logget ind nu.
        const synced = sub ? await syncDeviceSubscription(sub, cfg.publicKey) : false;
        // Registreringen kan aendre standardvalgene (foerste enhed = ny abonnent): vis det, serveren nu bruger.
        const effective = synced ? ((await fetchPushConfig()) ?? cfg) : cfg;
        if (!alive) return;
        logPushSettingsViewed(state, synced);
        setSupport(state);
        setSubscribed(synced);
        setConfig(effective);
      }
      setLoaded(true);
    })();
    return () => {
      alive = false;
    };
  }, []);

  const pushEnabled = Boolean(config?.enabled && config.publicKey);
  if (!loaded || (!pushEnabled && !emailPrefs)) return null;

  async function handleEnable() {
    if (!config?.publicKey) return;
    setBusy(true);
    setError(false);
    const outcome = await enablePushOnThisDevice(config.publicKey);
    logPushEnableResult("profile", outcome);
    setBusy(false);
    if (outcome === "ok") {
      setSubscribed(true);
      // Foerste enhed goer spilleren til ny abonnent (nye standardvalg): hent de valg, serveren nu bruger.
      const fresh = await fetchPushConfig();
      if (fresh?.enabled) setConfig(fresh);
    } else if (outcome === "denied") setSupport(pushSupportState(readPushEnv(window)));
    else if (outcome === "unsupported") setSupport("unsupported");
    else setError(true);
  }

  async function handleDisable() {
    setBusy(true);
    setError(false);
    const ok = await disablePushOnThisDevice();
    setBusy(false);
    if (ok) {
      logPushTurnedOff("profile");
      setSubscribed(false);
      setTestState("idle");
    } else setError(true);
  }

  async function handleSendTest() {
    setTestState("sending");
    const result = await sendTestPush();
    setTestState(result === "ok" ? "sent" : result);
  }

  async function handleToggle(key: PushCategoryKey, value: boolean) {
    if (!config) return;
    if (saving) return; // én gemning ad gangen: endpointene laeser og erstatter hele valg-objektet
    const previous = config.categories;
    setConfig({ ...config, categories: { ...previous, [key]: value } });
    setSaving(`push:${key}`);
    setError(false);
    const saved = await savePushPrefs({ categories: { [key]: value } });
    setSaving(null);
    if (saved) setConfig((c) => (c ? { ...c, categories: saved.categories, quietHours: saved.quietHours } : c));
    else {
      setConfig((c) => (c ? { ...c, categories: previous } : c));
      setError(true);
    }
  }

  async function handleQuietHours(value: boolean) {
    if (!config) return;
    if (saving) return; // én gemning ad gangen: endpointene laeser og erstatter hele valg-objektet
    const previous = config.quietHours;
    setConfig({ ...config, quietHours: value });
    setSaving("quiet");
    setError(false);
    const saved = await savePushPrefs({ quietHours: value });
    setSaving(null);
    if (saved) setConfig((c) => (c ? { ...c, quietHours: saved.quietHours } : c));
    else {
      setConfig((c) => (c ? { ...c, quietHours: previous } : c));
      setError(true);
    }
  }

  async function handleEmail(types: readonly EmailType[], value: boolean) {
    if (!emailPrefs) return;
    if (saving) return; // én gemning ad gangen: endpointene laeser og erstatter hele valg-objektet
    const previous = emailPrefs;
    const patch = Object.fromEntries(types.map((type) => [type, value])) as Partial<EmailPrefs>;
    const row = EMAIL_ROWS.find((r) => r.types === types)?.key ?? types.join(",");
    setEmailPrefs({ ...previous, ...patch });
    setSaving(`email:${row}`);
    setError(false);
    const saved = await saveEmailPrefs(patch);
    setSaving(null);
    if (saved) setEmailPrefs(saved);
    else {
      setEmailPrefs(previous);
      setError(true);
    }
  }

  return (
    <PushNotificationsCardView
      pushEnabled={pushEnabled}
      support={support}
      subscribed={subscribed}
      categories={config?.categories ?? ({} as PushConfig["categories"])}
      quietHours={config?.quietHours ?? true}
      emailPrefs={emailPrefs}
      busy={busy}
      saving={saving}
      testState={testState}
      error={error}
      onEnable={handleEnable}
      onDisable={handleDisable}
      onSendTest={handleSendTest}
      onToggleCategory={handleToggle}
      onToggleQuietHours={handleQuietHours}
      onToggleEmail={handleEmail}
    />
  );
}
