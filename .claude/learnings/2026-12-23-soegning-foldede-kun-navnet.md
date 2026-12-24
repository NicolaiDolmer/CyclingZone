# Navnesøgningen foldede kun navnet, ikke det spilleren skrev

- **Hvad:** "López" i søgefeltet fandt ikke "Lopez" (#6782). Navne med æ, ð, ș, ț og ķ kunne ikke findes uden specialtegn.
- **Årsag:** Databasens søgning udvidede kun rene a-z-bogstaver til klasser. Et bogstav med accent i søgeteksten blev
  taget bogstaveligt. Klasserne var skrevet i hånden og dækkede kun de bogstaver, navnelisterne brugte dengang.
- **Hvorfor det ikke blev set:** De to søgninger (siden og databasen) havde hver sine prøver, og kun siden foldede begge veje.
- **Forebyggelse:** Én fælles tabel af navne og søgeord prøves nu mod begge. Når navnelisterne får nye bogstaver (#8746),
  skal de ind i klasserne i begge filer; landekatalogets prøve fejler, hvis et navn ikke kan findes uden specialtegn.
