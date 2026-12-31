# Ejer-alarm-routing (#9031)

**Ejer-beslutning 3/12:** Discord pinger KUN ejeren, når spillerne rammes: spillet nede eller fejler bredt, løb/resultater kører ikke, penge/køb fejler, data i fare. Alt andet pinger ikke, men forsvinder heller ikke.

## Hvor går resten hen

| Afsender | Digest-vej |
|---|---|
| Workflows og scripts (GitHub Actions) | Kommentar med skjult markør `<!-- owner-alert-digest -->` på digest-issuet **#9056** (må ikke lukkes). |
| Backend (Railway, intet GitHub-token) | Logline `[ops-digest] ...`; Railway-logvagten (`railway-log-watch`, tærskel 1) samler den i sit daglige issue (`claude:todo`). |
| Lokalt merge-tog | STALL-linjen i konsollen plus kommentar på #9056. Har main serverændringer, som Railway ikke har registreret efter 20 minutter, får merge-sessionen også linjen fra merge-vagten (#8665). |

**Sessionsstart:** hooken `scripts/hooks/session-owner-alert-digest.sh` viser digest-kommentarerne fra de seneste 48 timer ("EJER-ADVARSLER"), ved siden af ISSUE-FLOW. Intet nyt hook-system.

**Projektet (ejer 31/12):** Discord er til ejeren, #9056 er til Claude. Kortene i projektet læser #9056 hver dag, undersøger det nye og viser ejeren kun det, der kræver et valg.

## Sådan gør du en alarm alvorlig (eller ikke)

- Backend: kun payloads markeret med `markOwnerAlert(...)` (`backend/lib/ownerAlertRouting.js`) når Discord. `sendOpsWebhook`/`sendOpsWebhookNoMention` sender alt andet til `[ops-digest]`. Ny alarm = digest, medmindre den opfylder kriteriet ovenfor.
- Workflows: ny Discord-webhook i `.github/workflows/` fejler `scripts/owner-alert-routing.test.mjs`. Skriv i stedet `gh issue comment 9056` med markøren.

## Kortlægning (før → efter)

| Kilde | Udløser | Hyppighed | Spillerne rammes? | Før | Efter |
|---|---|---|---|---|---|
| `db-watchdog` (workflow + `scripts/ops/db-watchdog.mjs`) | DB/PostgREST/backend nede, 5xx-bølge | hvert 15. min, alarm ved skift | Ja | ping | **ping** (down, recovered, api5xx) |
| `db-watchdog` genstart / langsom forespørgsel | Postgres genstartet, tung query | ved fund | Nej | ping | digest |
| Backend `outageMonitor` | PostgREST svarer ikke i 10 min | ved udfald | Ja | ping | **ping** |
| Backend `stallWatchdog` | løb/finalisering/præmier sidder fast uden exception | ved fund | Ja | ping | **ping** |
| Backend `balanceDriftWatch` | balancer stemmer ikke med transaktioner | ved fund | Ja (penge) | ping | **ping** |
| Backend `cronHeartbeat` | cron-job har misset check-in | ved fund | Uklart (stall-vagten dækker løb) | ping | digest |
| Backend `trainingSlotHealthWatch` | spillere brænder træningsdage, der ikke kan rykke sig | ved fund | Ja (ejer 4/12) | ping | **ping** |
| Backend `trainingDateClose` afstemning | træningspoint stemmer ikke efter afregning | ved fund | Ja (ejer 4/12) | ping | **ping** |
| Backend `actionTimingMonitor`, træningsdato-varsel, sæson-count, bot-token, DM-/webhook-/race-notify-outbox | ydelse, træning, Discord-levering | ved fund | Nej (eller dækket af andre vagter) | ping | digest |
| Mail-alarmer (`emailOpsAlert`, `emailHealthReport`, `resendWebhook`) | mail-loop, klage, dagsrapport | dagligt/ved fund | Nej | besked | digest |
| `race-truth-guard` | publicerede resultater afviger fra sandheden | hver time 9-19 | Ja (ejer 4/12: forkerte resultater) | besked | **ping** + tracking-issue |
| `routine-run-watch` | en fast opgave i Claude-projektet mangler, fejlede eller var delvis to gange i træk, eller vagten kunne ikke måle | to tjek dagligt | Nej | | digest |
| `deploy-verify` efterkontrol rød | cron-bevis/release checks røde efter grøn deploy | ved merge | Nej | besked | digest |
| `cron-proof` rødt | cron-bevis rødt | ved merge | Nej | besked | digest |
| `drift-monitor` fejlet | daglig drift-monitor fejlede | dagligt ved fejl | Nej | besked | digest |
| `weekly-engine-drift`, `weekly-steering-report` | ugerapporter | ugentligt | Nej | besked | digest |
| `supabase-log-watch`, `supabase-advisor-sweep`, `railway-log-watch` | fund i logs/advisors | dagligt/ugentligt | Nej | besked + `claude:todo`-issue | kun `claude:todo`-issue (fandtes allerede) |
| `merge-queue.ps1` STALL | merge-toget står stille | ved stall | Nej | besked | konsol + digest |

Resterende Discord-beskeder til spillerne (resultater, DM) er spillerfunktioner og røres ikke her.

### Databasevagtens reserve (#7659)
GitHub planlægger et kvartersinterval, men kan springe kørsler over. Efter ejerens aktivering køres
`node scripts/ops/db-watchdog-reserve.mjs --dispatch` hvert femte minut fra én separat, altid tændt
scheduler med gh-adgang til Actions på CyclingZone (læs kørsler og start workflow). Uden argument
er det en tørkørsel. Brug en fast, gennemgået checkout. Fejl ved opslag skal alarmeres hos scheduleren.
Reserven starter kun main-workflowet, når der i sidste kvarter hverken er en vellykket eller igangværende
kørsel. Kontrollér både Actions-historik og Sentry-monitorens manglende check-ins efter aktivering.
Stop reserven ved at deaktivere dens tidsplan. GitHub-planen fortsætter.
Mindst ti HTTP 522 på mindst to forskellige stier i målevinduet bruger samme api5xx-alarm,
også ved første måling eller lav samlet fejlandel. Der sendes ingen stinavne.

### Genoptagelse efter mistet svar (#7659)
Statistikjobbet genforsøger hver fejlet UTC-dato separat én gang ved forbigående fejl.
SQL-funktionen låser datoen og beskytter afsluttede dage. Oprydning af identity_events bruger den
samme skæringsdato ved genforsøget. Træningsvarslet gentager kun sin læsning før eventuelle alarmer.
Ugeranglisten afventer næste planlagte kørsel ved fejl, da to overlappende kald kan overskrive samme reference.
Holdopslag i requireAuth på GET har en fælles frist på otte sekunder for opslag og genforsøg.
Et afbrudt opslag følger det eksisterende 503-svar team_lookup_failed.
