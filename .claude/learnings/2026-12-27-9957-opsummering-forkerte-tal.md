# Sæsonopsummeringen viste forkert antal hold og kun eget hold (#9957)

**Symptom:** placeringen stod mod alle managere i divisionen, og "Mest aktive" og
"Største transfer" viste altid beskuerens eget hold.

**Rodårsag:**
- Rangen (`rank_in_division`) er beregnet pr. gruppe, men antallet blev talt pr.
  division og uden AI-hold. To tal med hver sin afgrænsning stod i samme sætning.
- Liga-brede tal blev regnet i browseren fra `finance_transactions`, hvor RLS kun
  giver egne rækker. Resultatet så gyldigt ud, så intet fejlede.

**Fix:** antallet tælles med samme nøgle som rangen (`finishedGroupRows`), og de to
felter er fjernet, indtil serveren regner dem.

**Læring:** tæller og nævner i "nr. X af Y" skal komme fra samme afgrænsning. Et
"størst/mest i hele spillet" må aldrig regnes i klienten fra en RLS-beskyttet tabel.
