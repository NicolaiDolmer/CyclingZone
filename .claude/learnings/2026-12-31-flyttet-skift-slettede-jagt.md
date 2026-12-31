# Et flyttet skift slettede en gemt jagt på point (#7417, slukket)

**Hvad:** To toppe i samme grusstykke skifter samme sted og er ét sted i "Vælg hvornår". En jagt på point mellem dem står ikke i felterne, men motoren kører den. Flyttede man skiftet, forsvandt jagten fra planen uden besked. Fundet af Codex på #10101, før kontakten var tændt.

**Årsag:** `changeWhen` byggede planen kun af det, felterne viser. Værnet mod at miste en jagt fandtes kun, når man vælger en opgave (`keepExact` i `tacticsV6cModel.ts`).

**Rettelse:** Ville et nyt skift fjerne en jagt, kan det ikke vælges, og siden siger hvorfor.

**Forebyg:** En ny vej til at ændre en gemt plan skal have de samme værn som den gamle. Skriv en prøve med et led, som felterne ikke viser.

**Også:** To serverprøver fejlede først på GitHub, fordi de læser `api.js` som tekst. Ændres `backend/routes/api.js`, så kør alle prøver, der nævner den: `grep -l "api\.js" -r backend/lib backend/routes`.
