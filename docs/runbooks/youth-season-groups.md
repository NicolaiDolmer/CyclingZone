# Ungdomsgrupper til en ny sæson (#8931)

Lægger junior- og U23-grupperne om efter sæsonskiftet. Reglerne står i `docs/YOUTH_RULES.md` §2.3.
Alt, der skriver, kræver ejerens ja. Al kode, der ændrer en ungdomsplads, tager først `lock_youth_seats()`. Kommandoerne køres fra repoets rod gennem
`infisical run --env=prod --silent -- node backend/scripts/applyYouthSeason8931.mjs`.

## Før

1. Migrationen `2026-12-23-8931-youth-season-groups.sql` er kørt. Den flytter ingen hold.
2. Ungdomskalenderen er skrevet til **alle** nuværende grupper før skiftet. Den kan ikke skrives bagefter.
3. Sæsonskiftet er **helt** færdigt, også efter-tjekket, og alle ungdomsløb i den gamle sæson er kørt.
4. Første ungdomsløb i den nye sæson er ikke begyndt. Efter det tidspunkt afviser databasen både omlægning og tilbagelægning.
5. `balance-internals/youth-level-policy.json` findes på maskinen.

## Kørslen

| Trin | Kommando | Hvad der skal ses |
|---|---|---|
| Prøvekørsel | uden argumenter | 24 hold, og alle 24 kan starte, i hver gruppe. En kode på 12 tegn nederst |
| Ejerens ja | vis ham grupperne, antallet af managerhold, der mister pladsen (for få ryttere og "kun træning" hver for sig), og antallet af nye ryttere pr. trup | ja til netop den kode |
| Skriv | `--apply --owner-go --approve=<kode>` | "Talt efter" viser det samme som prøvekørslen |

Før skiftet viser prøvekørslen antallet både med de kontrakter, der står nu, og hvis alle forlænger. Det er en prognose. Ejeren siger kun ja til en prøvekørsel, der er lavet **efter** skiftet; før skiftet gives der ingen kode.

Lav prøvekørslen til ejeren, når skiftet er helt færdigt. Regn den om, hvis noget i skiftet er kørt igen. Managernes valg af "Train only" læses i samme øjeblik, så den, der har skiftet tilbage til løb inden da, beholder pladsen.

Har tallene ændret sig siden ejerens ja, stopper kørslen, før den skriver. Kør prøvekørslen igen, og få et nyt ja.

## Hvis noget går galt

| Situation | Gør dette |
|---|---|
| Afbrudt undervejs | `--resume --owner-go`. Den kan køres fra en anden maskine |
| `manual_entries` | En manager har selv udtaget i en gruppe, holdet forlader. Vis ejeren antallet. Kun med hans ja: opgiv, og kør igen med `--release-manual` |
| `group_without_races` eller "har ingen løb i sæsonen" | En valgt gruppe mangler sin kalender. Intet er flyttet. Vis ejeren det; kalenderen kan ikke skrives efter skiftet |
| `seat_changed`, `groups_differ_from_plan`, `team_cannot_start` eller hold, der ikke kan starte | Intet er flyttet. `--abandon --owner-go`, og begynd forfra med en ny prøvekørsel |
| Grupperne skal tilbage | `--restore --owner-go` før første ungdomsløb. Pladser, udtagelser og lukkede grupper bliver præcis som før. De nye ryttere bliver på computerholdene |
| `groups_differ_from_plan` ved `--restore` | En plads er givet eller byttet siden omlægningen, fx med "Deltag". Intet er rørt. Hold derfor "Deltag" slukket, så længe grupperne skal kunne lægges tilbage |

Kørslen står i tabellen `youth_season_runs`, som kun serveren kan læse.
