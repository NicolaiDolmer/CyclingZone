# Taktikknappen sagde "2 of 3 done", selv om taktikken var gemt (#9951)

**Symptom:** En spiller havde gemt sin taktik, men knappen på løbssiden viste stadig et uafsluttet punkt.

**Rodårsag:** Tælleren læste kun den gamle tabel (`race_stage_roles`) og krævede en indsats, der afveg fra normal.
Gem i etapeplanen skriver `race_team_orders`, og et bevidst "normal" til alle talte aldrig. Samme side havde allerede
den rigtige regel (`v6PlanState`, brugt i etapestriben), så to flader svarede forskelligt på samme spørgsmål.

**Fix:** Knappen bruger `tacticsButtonState` oven på `v6PlanState`. Intet tal. Ukendt tilstand vises neutralt.

**Læring:** Når en ny kilde til et valg indføres, så søg alle læsere af den gamle ("er det sat?"), ikke kun skrivestien.
Status om "gemt" skal komme fra én regel.

**Fund i review:** Første rettelse krævede rollen `captain` og viste derfor "Vælg en kaptajn" til hold, der lovligt
ledes af en spurtkaptajn alene (#6321). Knappen følger nu serverens gate (`special_roles_allowed`). Læring: "mangler"
skal bruge samme regel som serverens validering (`validateSelection`), ikke en kortere kopi.

**Ejer 27/12:** et hold, der ikke stiller op, får knappen "Vælg ryttere" til Hold, så længe udtagelsen er åben. Første
udgave fjernede knappen og regnede frameldte som lukket, selv om panelet og `PUT /selection` lader dem melde sig til
igen før låsning (#7153). Læring: reglen for "er der noget at gøre" skal læses i skrivestien, ikke gættes af tilstanden.

**Fund i kontrol:** "Vælg ryttere" førte til et slukket panel, når "Træn nu" havde låst alle ryttere, for den lås ligger pr.
rytter (`trainNowLock`) og ikke i `lineup_locked`. Knappen kræver nu mindst én rytter, der kan vælges til eller fra.
Læring: spejl panelets regel for det enkelte felt, ikke kun panelets overordnede låse.
