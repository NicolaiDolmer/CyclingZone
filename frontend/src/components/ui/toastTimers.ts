// Ét ur pr. besked i hjørnet (#9701). Uret startes, når beskeden kommer, og
// ryddes kun, når beskeden forsvinder fra listen, eller viewporten forlades.
// Kalderne laver en ny liste og en ny onExpire ved hver render, så ingen af
// delene må starte et ur forfra.
export function createToastTimers() {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  let expire: ((id: string) => void) | undefined;

  return {
    sync(ids: readonly string[], duration: number, onExpire?: (id: string) => void) {
      expire = onExpire;
      const present = new Set(ids);
      for (const [id, timer] of timers) {
        if (present.has(id)) continue;
        clearTimeout(timer);
        timers.delete(id);
      }
      for (const id of present) {
        if (timers.has(id)) continue;
        timers.set(id, setTimeout(() => expire?.(id), duration));
      }
    },
    clear() {
      timers.forEach((timer) => clearTimeout(timer));
      timers.clear();
    },
  };
}
