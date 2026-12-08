# Rytterprofilen hoppede efter visning (CLS, #9181)

**Symptom:** Rytterprofiler har appens højeste CLS i Clarity (enkelte /riders/:id op til 3,9 på telefon, 1,9 på computer).

**Rodårsager (målt i lab med preview-build, mocks og langsomt net):**
1. Holdets trup (skifter-baren) hentes først, når rytteren er hentet. Baren dukkede op 77 px høj over hele profilen efter visning.
2. Mestertrøjen og talentmærket i hovedet (44-48 px hver på telefon) kommer fra globale opslag med kald i kæde (kontakter, sæson, tabel). Trøjens kæde var tre kald i træk.
3. Trøje-opslaget blev nulstillet ved hver `SIGNED_IN`. Supabase sender også `SIGNED_IN`, når fanen får fokus igen, så trøjerne forsvandt og kom igen og flyttede siden ved hvert fanebesøg. Det samme var allerede rettet i TalentMark, men ikke i ChampionJersey.

**Rettelse:**
- Skifter-baren står med holdnavnet fra start (uden naboer), mens truppen hentes.
- Profilen venter på trøje og mærke højst 1 s efter, at rytteren er hentet.
- Trøjens kontakt og sæson hentes samtidig.
- Trøjen nulstilles kun ved ny viewer. Trøje og mærke bruger nu begge den fælles `onViewerChange` (`lib/viewerChange.ts`, #7439) i stedet for hver sin kopi.

**Vagt:** `frontend/tests/e2e/9181-rider-profile-layout-shift.spec.ts` (sen trup og sene mærker; indholdets CLS ≤ 0,02). Unit-pin i `ChampionJersey.test.ts`.

**Læring:** Et globalt opslag, der nulstilles ved auth-hændelser, skal sammenligne viewer-id, ikke hændelsestype. Brug `onViewerChange`; hjælperen fandtes siden #7439, men trøjen havde sin egen lytter, og den gled fra.

**Ikke forklaret:** Felttallet på 3,9 er ikke genskabt i lab. Fokusskift (punkt 3) er det bedste bud på gentagne hop over et langt besøg. Felttallene skal måles igen i Clarity efter merge.
