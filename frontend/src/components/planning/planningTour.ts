// #8419 · Rundvisningen paa den nye planlaegningsside. "Din foerste dag" (first_squad_selected) sender til /planning og
// starter pageKey "races"; samme noegle som den gamle side, saa en rundvisning, der er set, ikke starter forfra.
// Ankrene findes baade paa computer og telefon: et loeb i listen, Handlinger og vaelgeren Uge · Saeson · Maaned.
const STEPS = [
  ["planning-race", "pickRace"],
  ["planning-actions", "assistant"],
  ["planning-modes", "ahead"],
] as const;

export function planningTourSteps(t: (key: string) => string) {
  return STEPS.map(([anchor, key]) => ({
    target: `[data-tour='${anchor}']`,
    title: t(`tour.${key}.title`),
    body: t(`tour.${key}.body`),
  }));
}
