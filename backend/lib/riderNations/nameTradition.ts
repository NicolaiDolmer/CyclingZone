// #8746: en navnetradition er for- og efternavne, der hører sammen. Et land peger på en
// eller flere traditioner, så en flamsk rytter aldrig får et vallonsk efternavn.

export interface NameTradition {
  readonly first: readonly string[];
  readonly last: readonly string[];
}

/** Listerne skrives som komma-adskilt tekst, så flerdelte navne ("Juan Pablo", "van den Berg") er lette at læse. */
export function tradition(first: string, last: string): NameTradition {
  const split = (text: string): readonly string[] =>
    Object.freeze(text.split(",").map((name) => name.trim()).filter(Boolean));
  return Object.freeze({ first: split(first), last: split(last) });
}
