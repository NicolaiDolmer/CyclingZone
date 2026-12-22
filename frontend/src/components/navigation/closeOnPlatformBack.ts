// #9465: telefonens tilbageknap og tilbage-gestus lukker menuen via browserens
// CloseWatcher, hvor browseren har den (blandt andet Chrome, Edge og Samsung
// Internet). Historikken røres ikke. Andre browsere går en side tilbage som før;
// luk-knappen, Escape og et tryk på laget virker altid.
//
// Menuen har sin egen vagt i stedet for kittets (ui/overlay/Dialog.tsx), fordi intet
// andet vindue kan åbne oven på den: et menupunkt lukker den, før det åbner noget.
import { useEffect, useRef } from "react";

interface CloseWatcherLike {
  onclose: ((event: Event) => void) | null;
  destroy(): void;
}

export function useCloseOnPlatformBack(close: () => void): void {
  const closeRef = useRef(close);
  useEffect(() => { closeRef.current = close; }, [close]);
  useEffect(() => {
    const Watcher = (window as unknown as { CloseWatcher?: new () => CloseWatcherLike }).CloseWatcher;
    if (!Watcher) return undefined;
    let watcher: CloseWatcherLike;
    try {
      watcher = new Watcher();
    } catch {
      return undefined; // browseren tillader ikke flere lige nu: tilbage virker som før
    }
    watcher.onclose = () => closeRef.current();
    return () => {
      watcher.onclose = null;
      watcher.destroy();
    };
  }, []);
}
