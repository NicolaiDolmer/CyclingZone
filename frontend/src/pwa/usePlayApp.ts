// #6584 · isPlayApp() til en side, der hydreres fra server-HTML (forsiden). Serveren kender ikke
// appen, så første render skal svare "nej" som HTML'en gør; React retter det straks derefter, før
// siden tegnes igen. Alle andre steder bruges isPlayApp() direkte.
import { useSyncExternalStore } from "react";
import { isPlayApp } from "./playApp.ts";

const subscribe = () => () => {};

export function usePlayApp(): boolean {
  return useSyncExternalStore(subscribe, isPlayApp, () => false);
}
