// #9392: en udtagelse er ændret et sted uden for datalaget (dagsboardet, planlægningen, sæsonmatrixen).
// Datalaget lytter og glemmer sine huskede udtagelser, så løbssiden aldrig viser truppen fra før gemmet.
// Filen har ingen afhængigheder, så en side kan melde ændringen uden at hente datalaget.
const CHANGES = /\/api\/races\/(?:(?:selection|withdrawals)\/bulk|distribution\/[^?]+|[^/]+\/(?:selection|selection\/auto|withdrawal))(?:\?|$)/;
/** Ændrer kaldet en udtagelse? Assistentens forslag (`auto/propose`) læser kun. */
export function changesSelection(url: string, method: string | undefined): boolean {
  return Boolean(method) && method !== "GET" && CHANGES.test(url);
}

function signal() {
  const listeners = new Set<() => void>();
  return {
    on: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    send: () => { for (const listener of listeners) listener(); },
  };
}

const selection = signal();
export const onSelectionChanged = selection.on;
export const selectionChanged = selection.send;

// #8009: spilleren gemmer noget. Meldes, både når kaldet sendes, og når svaret er her, så en side,
// der er hentet på forhånd imens, aldrig vises med det gamle.
const write = signal();
export const onWrite = write.on;
export const written = write.send;
