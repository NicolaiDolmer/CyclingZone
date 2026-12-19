// #9447: Bedste rolle nu sorteres efter det ord, spilleren ser på sit eget sprog, ikke
// efter rollens nøgle i databasen (samme regel som ryttersiden, #9329). Ens ord får samme
// plads; en rytter uden rolle har ingen plads og står sidst i begge retninger.
export function bestRoleRanks(words: (string | null)[], language?: string): Map<string, number> {
  const unique = [...new Set(words.filter((word): word is string => Boolean(word)))];
  unique.sort(new Intl.Collator(language).compare);
  return new Map(unique.map((word, index) => [word, index + 1]));
}
