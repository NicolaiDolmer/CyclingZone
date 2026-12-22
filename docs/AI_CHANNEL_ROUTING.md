# AI-kanaler og opgaveansvar

Læs ved kanalvalg. Roller/claims: [AGENT_ARCHITECTURE.md](AGENT_ARCHITECTURE.md). Mandat: [AGENTS.md](../AGENTS.md). Resultatansvar/pilot: [CODEX_WORKFLOWS.md](CODEX_WORKFLOWS.md). Opdateret 30/11/2026, Refs #605 #1341 #5467 #8944.

Claude Code og Codex kan begge eje et helt godkendt forløb: undersøgelse, design, implementation, verifikation, reviewkoordinering og release efter mandat. Vælg efter faktisk adgang og opgavens behov; et ekstra kanalskift kræves ikke af opgavetypen alene. Ejeren skal ikke transportere prompts mellem agenter.

| Behov | Kanal og ansvar | Grænse |
|---|---|---|
| Arbejde i repoet, fejlundersøgelse, tests, deploykontrol | Claude Code eller Codex med den nødvendige adgang | Isoleret worktree, samme SSOT'er og gates |
| Produktvalg, strategi, design | Ejerens valgte samtale; coding-agenten kan fremskaffe kode- og runtimebevis | Ejeren beslutter; nye spillerfeatures kræver godkendt design/testplan |
| Uafhængigt PR-review | Frisk read-only reviewer i tilgængelig runtime | Krav + diff + testbevis; implementeren godkender ikke sig selv |
| Beslutning fra telefonen | Mobil-chat med beslutningspakke og preview/billeder | UI-go kræver visuelt bevis, ikke kun tekst |
| Spec eller audit i cloud | Cloud-session med afgrænset adgang og delt GitHub-handoff | Ingen antagelse om prod-login, lokale filer eller ret til merge/prod-skrivning |
| Dokumenter og regneark | Kanal med relevante dokumentværktøjer, fx Cowork eller Codex | Adgang og filplacering verificeres; repo-edits følger git-disciplin |
| Asynkront arbejde | Eksplicit bestilt opgave/automation med resultat og stopgrænser | Tavshed er ikke godkendelse; ingen ny monitor uden bestilling |

**Arbejdsform besluttet 24/9:** specs kan forberedes i cloud dagen før; lokal implementering følger den færdige godkendte spec. UI-kort bærer preview-link og desktop-/mobilbilleder, så ejeren kan give go fra telefonen. Denne mulighed består; den kræver ikke et nyt kanal-hop, hvis den valgte hovedsession allerede har design og mandat.

## Codex' rolle (ejer 30/11, #8944)

**Standard:** Codex er uafhængig reviewer på GitHub. Tungt byg går til Claude-sessioner og bølger. Ejeren bruger Codex til byg, når ejeren vil (fx når Claude mangler tokens).

Når Codex får en byggeopgave: prompten har en prioriteret liste, tidsgrænse (ca. 1 time pr. opgave) og stopregel; status som PR-kommentar hvert 30. min; ikke klar efter 90 min = push draft, skriv hvad der mangler, næste opgave. Claude reviewer og merger Codex' PR'er efter de almindelige merge-regler.

## Model og effort pr. opgave (ejer 30/11, #8944)

Risiko styrer model og indsats. `model` sættes eksplicit i hvert Agent- og Workflow-kald, ellers arves hovedsessionens model.

| Model | Bruges til |
|---|---|
| **Fable** | **Kun** irreversible beslutninger der rammer mange spillere, eller når Opus på ekstra høj indsats ikke er nok. Opus laver en bevispakke først. Én dom pr. motorpakke |
| **Opus** | Byg og review af motor, økonomi, træning, data og al spillertekst · dommer · dirigent og prioritering |
| **Sonnet** | Almindeligt byg, tests og rutine-review. Er resultatet ikke godt nok, følges rækkefølgen herunder |
| **Haiku** | Kun læsning |

| Indsats | Bruges til |
|---|---|
| Ekstra høj (`xhigh`) | Svære opgaver på over 30 minutter (ejer 22/12). `wave.js` tager kun lav, mellem og høj |
| Høj | Motor, økonomi, datareparationer, Fable-domme · dirigenten, når den selv træffer en beslutning om motor, økonomi eller data |
| Mellem | Standard, også dirigenten |
| Lav | Mekaniske opgaver |
| Max | Kun efter ejerens ja |

**Er resultatet ikke godt nok (ejer 22/12):** 1. ret opgaveteksten · 2. hæv indsatsen ét trin på samme model · 3. skift først derefter model. Motor, økonomi og data starter fortsat på Opus/høj.

Fable-reglen afløser "Fable-dommer før merge på motor, træning og penge" (ejer 10/11). Kravet om en uafhængig dommer består (AGENTS.md regel 40); dommeren er normalt Opus. Reglen går forud for ældre "Fable"-noter i planer og SSOT'er.

**Haiku** får desuden kun opgaver med fast skema, automatisk efterkontrol og ingen skriveadgang (#6058). Kandidater: i18n-paritet · klassificering af loglinjer · feedback-sweep (kategori, sprog, issue-match) · done-flip-kandidater · CI-fejllog til fejlende test · patch-note-punkt mod merget PR · frys-probe i bølgen. Aldrig spillertekst, prod-skrivning, review eller beslutningskort.

**Bølger:** `wave.js` tvinger Opus/høj på motor, migrationer/RLS, penge og sikkerhed ud fra filerne. For træning, data og spillertekst sætter orkestratoren selv `model: "opus"`.

**Fart uden kvalitetstab:** færdiggør før nyt · design godkendt før byg · regler som gates, ikke prosa · subagenter til brede læsninger · korte prompter der peger på SSOT.

## Handoff og værktøjer

Behold én hovedsession som ansvarlig, indtil resultatet er verificeret eller et konkret handoff er nødvendigt. Delt handoff ligger på GitHub: mål, låste beslutninger, SHA/PR, verifikation og næste handling. Lokale caches er regenererbare.

Model og indsats vælges efter tabellen ovenfor; ældre matricer er ikke et mandat. Bølger bruger de godkendte indgange og fælles kapacitetsgrænser. Skills bruges efter konkret behov; deres proces må ikke genåbne allerede givne godkendelser.

Historiske kanalmatricer findes i git-historikken. De tidligere forbud mod coding-agenter til strategi, review og deploykontrol gælder ikke som generelle regler.
