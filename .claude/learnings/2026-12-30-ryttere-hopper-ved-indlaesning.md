# Ryttere hoppede, mens rytterne blev hentet (#9156)

**Symptom:** Tabellen viste seks korte linjer, mens den hentede. Når rytterne kom, voksede den med flere skærmhøjder, og filterlinjen skød tabellen ned.

**Rodårsag:** Pladsholderen var en fast tegning uden forhold til det antal rækker og den filterlinje, siden endte med at vise.

**Rettelse:** Pladsholderen har samme rækkehøjde og antal rækker som den færdige side, når antallet er kendt, eller når der ikke er valgt filtre. Filterlinjens plads holdes også fri.

**Forebyggelse:** `9156-layout-shift-guard.spec.ts` måler hoppet på telefon og computer og fejler, hvis pladsen forsvinder igen.

**Lære:** En pladsholder skal regnes ud fra det, der kommer, ikke tegnes for sig.
