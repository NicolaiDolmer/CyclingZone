// #9465 · Telefonens menu og dens fejlbesked findes kun på telefonbredde. Bliver
// vinduet bredere, lukkes de, så de ikke holder på bundkanten uden at kunne ses.
import { useEffect } from "react";
import { DESKTOP_NAV_QUERY } from "../../lib/phoneNav.ts";

export function useCloseOnDesktop(onClose: () => void): void {
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return undefined;
    const query = window.matchMedia(DESKTOP_NAV_QUERY);
    const onChange = () => { if (query.matches) onClose(); };
    onChange();
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, [onClose]);
}
