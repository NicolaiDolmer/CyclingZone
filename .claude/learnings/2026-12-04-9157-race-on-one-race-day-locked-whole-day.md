# 2026-12-04: Én løbsdag låste hele dagens træning (#9157)

**Symptom:** På Daglig træning (I dag, R5) kunne en rytter, der kørte løb på én af datoens fem løbsdage og trænede de fire andre, ikke få ændret træning eller indsats. Rækken viste kun "Løb" (computer), kortet havde ingen vælger (telefon), og "Ændr i dag" manglede i menuen.

**Rodårsag:** `TodayR5.tsx` brugte `row.racing` (rytteren har et løb på datoen) som lås for hele rækken. Spillets regel er pr. løbsdag (realisme-reglen 18/9, Måde B: 5 løbsdage pr. dato, ét løb ELLER træning pr. løbsdag), og motoren træner allerede de frie løbsdage (`dailyTrainingEngine.js`: `racedRiderIds` pr. `raceDay`). Skærmen brugte dato-begrebet, hvor motoren brugte løbsdags-begrebet. Holdlinjen (`teamLine`) og gruppens indsats sprang samme ryttere over.

**Hvorfor slap det igennem:** Render-testens løbsrytter havde aldrig et felt-billede (ingen `raceSlots`), og modeltestens løbsrytter havde fem træningsfelter. Ingen test spurgte "løb på ét felt, træning på resten".

**Rettelse:** `canSetTrainingToday(row)` i `todayR5Model.ts`: ikke i løb, eller i løb på kun nogle af dagens felter (`trainsBesideRace`). Bruges af rækken, telefonkortet, menuen, gruppens indsats og holdlinjen. Løbsfeltet er stadig `STAGE` og kan ikke ændres; en rytter med løb på alle felter har stadig ingen vælger.

**Forebyggelse:** Tests for begge tilfælde (ét løbsfelt / alle løbsfelter) på computer, telefon og i holdlinjen. Regel: et "racing"-flag pr. dato må aldrig låse en hel dato i træningens UI; lås pr. felt (`fields[slot] === STAGE`).
