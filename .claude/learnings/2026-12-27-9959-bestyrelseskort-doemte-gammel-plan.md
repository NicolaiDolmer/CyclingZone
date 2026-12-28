# #9959: dashboardets bestyrelseskort dømte den gamle plan, mens årsmødet var åbent

## Fejlen
Efter sæsonskiftet viste forsiden "Planen er udløbet" med fire gamle tal, samtidig med at
årsmødekortet bad om underskrift på en ny plan (og kaldte den "næste sæsons").

## Rodårsag
Bestyrelseskortet læser plan-boardet (`/board/status`), årsmødekortet læser forslaget
(`/board/meeting`). To kilder til samme sag, og intet sted afgjorde, hvilken der vinder
mellem sæsonskiftet og underskriften. Teksten "næste sæson" var skrevet ud fra, at forslaget
altid kom før skiftet.

## Rettelsen
`frontend/src/lib/boardAwaitingSignature.js` afgør det ét sted: et åbent forslag vinder over
den gamle plans dom. Teksten nævner sæsonens nummer.

## Forebyggelse
- Spillertekst om en sæson bruger sæsonens nummer, ikke "næste".
- Et kort, der dømmer en plan, skal spørge, om et nyt forslag venter.
