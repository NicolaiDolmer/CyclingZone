// #9392: en udtagelse er ændret et sted uden for datalaget (dagsboardet, planlægningen, sæsonmatrixen).
// Datalaget lytter og glemmer sine huskede udtagelser, så løbssiden aldrig viser truppen fra før gemmet.
// Filen har ingen afhængigheder, så en side kan melde ændringen uden at hente datalaget.
const CHANGES = /\/api\/races\/(?:(?:selection|withdrawals)\/bulk|distribution\/[^?]+|[^/]+\/(?:selection|selection\/auto|withdrawal))(?:\?|$)/;
/** Ændrer kaldet en udtagelse? Assistentens forslag (`auto/propose`) læser kun. */
export function changesSelection(url: string, method: string | undefined): boolean {
  return Boolean(method) && method !== "GET" && CHANGES.test(url);
}

const listeners = new Set<() => void>();

export function onSelectionChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function selectionChanged(): void {
  for (const listener of listeners) listener();
}
