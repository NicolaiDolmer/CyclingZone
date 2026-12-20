// #6584 · En side om køb (Pro, Founder, handelsbetingelser). Play-appen viser den aldrig, heller
// ikke når adressen kommer fra en mail, et opslag eller en gammel patch note: den går til dashboardet.
import type { ReactNode } from "react";
import { Navigate } from "react-router";
import { isPlayApp } from "../../pwa/playApp.ts";

export default function PurchaseRoute({ children }: { children: ReactNode }) {
  return isPlayApp() ? <Navigate to="/dashboard" replace /> : children;
}
