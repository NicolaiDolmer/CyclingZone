// #8784 · Spor 10 forslag A (ejer-ja 5/12): et kort oeverst i indbakken, der
// tilbyder push til spillere, der ikke har det paa denne enhed.
//
// Indbakken har ingen gold primary i forvejen (PageHeader-handlingerne er
// secondary/danger), saa kortets "Slaa push til" er sidens ene gold primary.
// Hairline + rounded-cz + kort-baggrund, ingen skygge, stroke-ikon.
//
// Reglerne er rene og testede (shouldShowInboxCard i pushSupport.ts). Config og
// abonnement hentes foerst, naar de synkrone regler har sagt ja, saa spillere
// med push slaaet til eller blokeret aldrig koster et API-kald.
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Button from "../../components/ui/Button.jsx";
import { BellIcon } from "../../components/ui/icons/index.jsx";
import {
  pushSupportState,
  readInboxCardState,
  readPushEnv,
  shouldShowInboxCard,
  writeInboxCardDismissed,
} from "./pushSupport.ts";

function safeStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function inboxCardContext(subscribed: boolean) {
  const env = readPushEnv(window);
  return {
    now: Date.now(),
    support: pushSupportState(env),
    permission: env.permission,
    card: readInboxCardState(safeStorage()),
    subscribed,
  };
}

export interface PushInboxCardViewProps {
  phase: "ask" | "busy" | "done";
  onAccept: () => void;
  onLater: () => void;
}

/** Ren visning (ogsaa brugt af skaermbilledet til PR'en). */
export function PushInboxCardView({ phase, onAccept, onLater }: PushInboxCardViewProps) {
  const { t } = useTranslation("common");
  return (
    <section
      aria-label={t("push.offer.regionAriaLabel")}
      data-testid="push-inbox-card"
      className="mb-4 flex flex-wrap items-start gap-x-3 gap-y-3 rounded-cz border border-cz-border bg-cz-card px-4 py-3"
    >
      <BellIcon size={16} className="mt-0.5 shrink-0 text-cz-3" aria-hidden="true" />
      <div className="min-w-[14rem] flex-1" aria-live="polite">
        {phase === "done" ? (
          <p className="text-sm leading-snug text-cz-1">{t("push.offer.done")}</p>
        ) : (
          <>
            <p className="text-sm font-medium leading-snug text-cz-1">{t("push.inboxCard.title")}</p>
            <p className="mt-1 text-sm leading-snug text-cz-2">{t("push.inboxCard.body")}</p>
          </>
        )}
      </div>
      {phase !== "done" && (
        <div className="flex w-full shrink-0 items-center justify-end gap-2 sm:w-auto sm:self-center">
          <Button size="sm" variant="ghost" onClick={onLater} disabled={phase === "busy"} data-testid="push-inbox-later">
            {t("push.offer.later")}
          </Button>
          <Button size="sm" variant="primary" onClick={onAccept} loading={phase === "busy"} disabled={phase === "busy"} data-testid="push-inbox-accept">
            {t("push.enable")}
          </Button>
        </div>
      )}
    </section>
  );
}

export default function PushInboxCard() {
  const [publicKey, setPublicKey] = useState<string | null>(null);
  const [phase, setPhase] = useState<"ask" | "busy" | "done" | "hidden">("hidden");
  const logged = useRef(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        if (typeof window === "undefined") return;
        if (!shouldShowInboxCard(inboxCardContext(false))) return;
        const { fetchPushConfig, getDeviceSubscription } = await import("./pushApi.ts");
        const [config, sub] = await Promise.all([fetchPushConfig(), getDeviceSubscription()]);
        if (!alive || !config?.enabled || !config.publicKey) return;
        if (!shouldShowInboxCard(inboxCardContext(Boolean(sub)))) return;
        setPublicKey(config.publicKey);
        setPhase("ask");
      } catch {
        // Kortet er en bonus; indbakken virker uden.
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (phase !== "ask" || logged.current) return;
    logged.current = true;
    import("./pushTelemetry.ts")
      .then(({ logPushOptInOffered, logPushOptInShown }) => {
        logPushOptInOffered("inbox");
        logPushOptInShown("inbox");
      })
      .catch(() => {});
  }, [phase]);

  if (phase === "hidden" || !publicKey) return null;

  async function handleAccept() {
    if (!publicKey) return;
    setPhase("busy");
    const [{ enablePushOnThisDevice }, { logPushEnableResult }] = await Promise.all([
      import("./pushApi.ts"),
      import("./pushTelemetry.ts"),
    ]);
    const outcome = await enablePushOnThisDevice(publicKey);
    logPushEnableResult("inbox", outcome);
    if (outcome === "ok") {
      setPhase("done");
      window.setTimeout(() => setPhase("hidden"), 4000);
      return;
    }
    // Browserens dialog lukket eller blokeret, eller push virker ikke her:
    // taeller som et "ikke nu", saa kortet ikke spoerger igen med det samme.
    writeInboxCardDismissed(safeStorage());
    setPhase("hidden");
  }

  function handleLater() {
    writeInboxCardDismissed(safeStorage());
    import("./pushTelemetry.ts")
      .then(({ logPushOptInAnswered }) => logPushOptInAnswered("inbox", "not_now"))
      .catch(() => {});
    setPhase("hidden");
  }

  return <PushInboxCardView phase={phase} onAccept={handleAccept} onLater={handleLater} />;
}
