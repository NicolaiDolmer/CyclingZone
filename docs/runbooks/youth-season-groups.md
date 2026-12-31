# Ungdomsgrupper til en ny sæson (#8931)

Lægger junior- og U23-grupperne om efter sæsonskiftet. Reglerne står i `docs/YOUTH_RULES.md` §2.3.
Alt, der skriver, kræver ejerens ja. Kørslen tager først `lock_youth_seats()`, og det skal ny kode, der ændrer en ungdomsplads, også. Tre ældre veje gør det ikke endnu: `comebackService.js`, `teamProfileEngine.js` og `replace_retired_ai_youth_group`. Derfor tælles pladserne efter kørslen (se nedenfor). Kommandoerne køres fra repoets rod gennem
`infisical run --env=prod --silent -- node backend/scripts/applyYouthSeason8931.mjs`.

## Før

1. Migrationen `2026-12-23-8931-youth-season-groups.sql` er kørt. Den flytter ingen hold.
2. Ungdomskalenderen er skrevet til **alle** nuværende grupper før skiftet. Den kan ikke skrives bagefter. Tjek det før skiftet (kun læsning, se nedenfor): ingen gruppe må have 0 løb.
3. Sæsonskiftet er **helt** færdigt, også efter-tjekket, og alle ungdomsløb i den gamle sæson er kørt.
4. Første ungdomsløb i den nye sæson er ikke begyndt. Efter det tidspunkt afviser databasen både omlægning og tilbagelægning.
5. `balance-internals/youth-level-policy.json` findes på maskinen.
6. Ingen ungdomsrytter på et hold mangler sin kontrakt. En rytter uden `contract_end_season` tælles ikke som startklar, så et managerhold kunne ellers miste pladsen uden grund. Tallet skal være 0.
7. "Deltag" (`youth_join`) er slukket fra før prøvekørslen, til grupperne er lagt om og talt efter. Ellers kan et hold få plads, efter at planen er regnet ud, og så stopper omlægningen med `groups_differ_from_plan`. Er planen først gemt, giver databasen selv ingen nye pladser. Et hold, der allerede venter i køen, tæller i planen som Kør løb, også når truppen står på "Kun træning". Det gælder også, når kontakten er slukket, undtagen til sæson 7: dér er køen tom, og planen læser den slet ikke, så omlægningen ikke afhænger af den nye tabel.

```sql
-- Punkt 2: løb pr. gruppe i den nye sæson. Ingen må være 0.
SELECT d.squad, d.id, count(r.id) AS loeb
  FROM league_divisions d
  LEFT JOIN races r ON r.league_division_id = d.id AND r.squad = d.squad
       AND r.season_id = (SELECT id FROM seasons WHERE number = 7)
 WHERE d.squad IN ('u23', 'junior') AND d.retired_at IS NULL GROUP BY 1, 2 ORDER BY 1, 2;

-- Punkt 6: skal være 0.
SELECT count(*) FROM riders
 WHERE team_id IS NOT NULL AND squad IN ('u23', 'junior') AND is_retired IS NOT TRUE AND contract_end_season IS NULL;
```

## Kørslen

| Trin | Kommando | Hvad der skal ses |
|---|---|---|
| Prøvekørsel | uden argumenter | 24 hold, og alle 24 kan starte, i hver gruppe. Ingen linje med `STOP`. En kode på 12 tegn nederst |
| Ejerens ja | vis ham grupperne, antallet af managerhold, der mister pladsen (for få ryttere og "kun træning" hver for sig), og antallet af nye ryttere pr. trup | ja til netop den kode |
| Skriv | `--apply --owner-go --approve=<kode>` | "Talt efter" viser det samme som prøvekørslen |

Før skiftet viser prøvekørslen antallet både med de kontrakter, der står nu, og hvis alle forlænger. Det er en prognose. Ejeren siger kun ja til en prøvekørsel, der er lavet **efter** skiftet; før skiftet gives der ingen kode.

Lav prøvekørslen til ejeren, når skiftet er helt færdigt. Regn den om, hvis noget i skiftet er kørt igen. Managernes valg af "Train only" læses i samme øjeblik, så den, der har skiftet tilbage til løb inden da, beholder pladsen.

Prøvekørslen efter skiftet spørger databasen om det samme, som omlægningen stopper for. Et stop vises altså, før ejeren bliver spurgt, og der gives ingen kode.

Har tallene ændret sig siden ejerens ja, stopper kørslen, før den skriver. Kør prøvekørslen igen, og få et nyt ja.

## Tæl efter

Kør dette (kun læsning) lige efter kørslen og igen før første ungdomsløb. Hver åben gruppe skal have 24 hold, og hver lukket 0:

```sql
SELECT d.squad, d.id, d.retired_at IS NOT NULL AS lukket, count(t.id) AS hold
  FROM league_divisions d
  LEFT JOIN teams t ON d.id = CASE d.squad WHEN 'u23' THEN t.u23_league_division_id ELSE t.junior_league_division_id END
 WHERE d.squad IN ('u23', 'junior') GROUP BY 1, 2, 3 ORDER BY 1, 2;
```

## "Deltag" tændes bagefter

Kontakten tændes kun med ejerens ja, og først når kørslen står som `applied`, hver åben gruppe er talt op til 24, og siden, hjælpeteksten og patch noten er live. Fra den første plads er givet, kan grupperne ikke længere lægges tilbage. Regn med, at det sker inden for 5 minutter: hold, der mistede pladsen ved omlægningen og siden har fået ryttere nok, tilmeldes af køen, når kontakten står på `on` (ikke på `beta`).

Slukkes den igen, står køen stille. Ventende tilmeldinger bliver liggende og fortsætter, når den tændes, også i en ny sæson. Mens den er slukket, kan managerne hverken tilmelde sig, se eller fortryde en tilmelding.

## Åbn en lukket gruppe midt i sæsonen

Bruges, når pladserne til managere er ved at slippe op. Kræver ejerens ja. Kommandoen køres som ovenfor, med `backend/scripts/openYouthGroup8931.mjs`:

| Trin | Kommando | Hvad der skal ses |
|---|---|---|
| Prøvekørsel | `--squad=junior` eller `--squad=u23` | 24 computerhold, antal nye ryttere, løb tilbage. Ingen linje med `STOP`. En kode på 12 tegn nederst |
| Ejerens ja | vis ham gruppen og de tre tal | ja til netop den kode |
| Skriv | `--squad=<trup> --apply --owner-go --approve=<kode>` | "Åbnet: 24 hold" |

Kør den, når dagens sidste ungdomsløb er slut. Begynder et af gruppens løb mellem prøvekørslen og skrivningen, bliver det også taget ud. Koden ændrer sig ikke af det. Tæl efter med forespørgslen ovenfor.

Afbrydes kørslen, er gruppen urørt. Lav en ny prøvekørsel, og få et nyt ja. De ryttere, der blev færdige, tæller med. De påbegyndte gøres færdige i næste kørsel, så der ikke laves nye i deres sted; prøvekørslen skriver, hvor mange det er. Det virker også fra en anden maskine.

Stopper den med `teams_changed`, `team_cannot_start`, `group_not_empty` eller `groups_changing`, har noget ændret sig imens. Gruppen er urørt. Lav en ny prøvekørsel. `no_races_left` betyder, at gruppen ikke har flere løb i sæsonen; vent til sæsonskiftet.

En åben gruppe kan ikke lukkes igen med scriptet. Den kan blive stående med computerhold til næste sæsonskifte.

## Hvis noget går galt

| Situation | Gør dette |
|---|---|
| "der er allerede en kørsel for sæsonen" i prøvekørslen | En tidligere kørsel er ikke afsluttet. Gør den færdig med `--resume`, eller opgiv den med `--abandon`. Er grupperne allerede lagt om, er det kun en oplysning |
| Afbrudt undervejs | `--resume --owner-go`. Den kan køres fra en anden maskine. Den bruger den gemte plan og opdager ikke, at en manager imens er skiftet til "Kun træning". Er der gået timer: opgiv, og lav en ny plan |
| `previous_youth_races_unfinished` | Et ungdomsløb i en tidligere sæson er ikke kørt færdigt, og dets gruppe har hold. Kør løbet færdigt, og lav en ny prøvekørsel. Løb i grupper uden hold tæller ikke |
| `youth_season_started` | Første ungdomsløb er begyndt. Grupperne kan ikke længere lægges om eller tilbage i denne sæson |
| `season_not_active` | Sæsonskiftet er ikke færdigt |
| `manual_entries` | En manager har selv udtaget i en gruppe, holdet forlader. Vis ejeren antallet. Kun med hans ja: opgiv, og kør igen med `--release-manual` |
| `group_without_races` eller "har ingen løb i sæsonen" | En valgt gruppe mangler sin kalender. Intet er flyttet. Vis ejeren det; kalenderen kan ikke skrives efter skiftet |
| `seat_changed`, `groups_differ_from_plan`, `team_cannot_start` eller hold, der ikke kan starte | Intet er flyttet. `--abandon --owner-go`, og begynd forfra med en ny prøvekørsel |
| Kørslen er opgivet, mens rytterne blev skrevet | De nye ryttere bliver på computerholdene. De halvfærdige har ingen kontrakt og tælles aldrig med som startklare. Evnerne skrives før kontrakten, så en halvfærdig rytter kan godt blive udtaget til et løb. En ny kørsel laver nye. Oprydning kræver ejerens ja |
| Grupperne skal tilbage | `--restore --owner-go` før første ungdomsløb. Pladser, udtagelser og lukkede grupper bliver præcis som før. De nye ryttere bliver på computerholdene |
| `groups_differ_from_plan` ved `--restore` | En plads er givet eller byttet siden omlægningen, fx med "Deltag". Intet er rørt. Tænd derfor først "Deltag" (`youth_join`), når grupperne er talt efter og godkendt af ejeren. Derefter kan de ikke lægges tilbage, når det første hold har fået en plads |

Kørslen står i tabellen `youth_season_runs`, som kun serveren kan læse.
