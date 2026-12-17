// #9447 (ejer 17/12, via primær session): push-tilbuddet i indbakken er nu én
// stille knap "Slaa push til" til hoejre i filterraekken oeverst i listens ramme
// paa fanen Mine. Kortet med forklaring og gold knap (#8784 spor 10 A) er vaek:
// det brod PT L29 (ingen bannere), og forklaringen staar allerede i Indstillinger
// (Profil, Notifikationer: PushNotificationsCard), som ikke roeres her.
//
// Reglerne er de samme rene, testede regler som kortets (shouldShowInboxCard i
// pushSupport.ts) og laeser SAMME lagrede tilstand (cz.pushInboxCard.v1), saa et
// "Ikke nu" fra det gamle kort stadig respekteres: 14 dages pause, og efter 3
// gange spoerger indbakken ikke mere. Knappen vises ikke, naar push er slaaet
// til, blokeret, eller ikke kan virke her (fx iOS i browseren).
//
// Config og abonnement hentes foerst, naar de synkrone regler har sagt ja, saa
// spillere med push slaaet til eller blokeret aldrig koster et API-kald.
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Button from "../../components/ui/Button.jsx";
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

export type PushInboxPhase = "hidden" | "ask" | "busy";

/**
 * Afgoer om knappen skal vises, og slaar push til ved tryk. Delt mellem
 * computer-pladsen (TableTitleBar `trailing`) og telefon-pladsen, saa begge
 * viser samme tilstand og kun eet API-kald koeres.
 */
export function usePushInboxOffer(onEnabled?: () => void) {
  const [publicKey, setPublicKey] = useState<string | null>(null);
  const [phase, setPhase] = useState<PushInboxPhase>("hidden");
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
        // Knappen er en bonus; indbakken virker uden.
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

  async function enable() {
    if (!publicKey || phase !== "ask") return;
    setPhase("busy");
    try {
      const [{ enablePushOnThisDevice }, { logPushEnableResult }] = await Promise.all([
        import("./pushApi.ts"),
        import("./pushTelemetry.ts"),
      ]);
      const outcome = await enablePushOnThisDevice(publicKey);
      logPushEnableResult("inbox", outcome);
      if (outcome === "ok") {
        // Push er slaaet til: knappen forsvinder, og siden giver en kvittering.
        setPhase("hidden");
        onEnabled?.();
        return;
      }
    } catch {
      // Falder igennem til "ikke nu" nedenfor.
    }
    // Browserens dialog lukket eller blokeret, eller push virker ikke her:
    // taeller som et "ikke nu", saa knappen ikke spoerger igen med det samme.
    writeInboxCardDismissed(safeStorage());
    setPhase("hidden");
  }

  return { visible: phase !== "hidden" && Boolean(publicKey), busy: phase === "busy", enable };
}

export interface PushInboxButtonProps {
  busy: boolean;
  onClick: () => void;
  testId?: string;
}

/** Ren visning: stille knap (secondary sm), aldrig gold. */
export default function PushInboxButton({ busy, onClick, testId = "push-inbox-enable" }: PushInboxButtonProps) {
  const { t } = useTranslation("common");
  return (
    <Button size="sm" variant="secondary" onClick={onClick} loading={busy} disabled={busy} data-testid={testId}>
      {t("push.enable")}
    </Button>
  );
}
