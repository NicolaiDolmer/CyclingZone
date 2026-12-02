# Tjekliste til annoncestart

Kladde til ejerens gennemgang. Første forsøg er en Facebook-kampagne i Danmark. Ejeren godkender annoncetekster, billeder, budget og start i Meta Ads Manager.

## 1. Gør kampagnen klar

- [ ] Bekræft, at Cycling Zone-siden, annoncekontoen og betalingsmetoden vises på den rigtige Meta Business-konto, og at ejeren kan pause kampagnen.
- [ ] Vælg ét dansk budskab og ét godkendt billede fra det rigtige spil. Gennemgå forhåndsvisning på mobil. Tekstkladderne ligger i PR-beskrivelsen med engelsk først og dansk under.
- [ ] Brug ét annoncesæt til Danmark med et samlet budget på højst **500 DKK**. Forslag til første kørsel er 7 dage med fast slutdato, ét materiale og ingen automatisk budgetforhøjelse. Ejeren godkender slutdato og opsætning.
- [ ] Sæt destinationen til dansk forside: `https://cyclingzone.org/da?utm_source=facebook&utm_medium=paid&utm_campaign=s6-launch&utm_content=team-tactics-da`. Før en eventuel engelsk version, brug `https://cyclingzone.org/?utm_source=facebook&utm_medium=paid&utm_campaign=s6-launch&utm_content=team-tactics-en`.
- [ ] Behold `facebook`, `paid` og `s6-launch` gennem testen. Giv hvert materiale sin egen `utm_content`. `paid` følger den bindende konvention i [Growth Stack §3.4](GROWTH_STACK.md#34-utm-konventionen-bindende). Oplægget på #8817 nævner også `paid_social`. Hvis et eksisterende rapportfilter bruger den værdi, skal ejeren bekræfte den fælles værdi inden start.
- [ ] Åbn linket i en ren mobil browsersession. Tjek sprog og at parametrene følger med til tilmeldingen. Brug en godkendt testtilmelding til at kontrollere first-touch i `signup_attribution`, eller genbrug det tidligere sporingsbevis, hvis link og rapportfilter er uændrede. Hold testen ude af kampagnerapporten. Bekræft klar-skærmen ved første rigtige tilmelding. [Ejerens startbetingelser](https://github.com/NicolaiDolmer/CyclingZone/issues/8817#issuecomment-7329454571)

## 2. Følg kampagnen

| Måling | Kilde og definition |
|---|---|
| Forbrug og udgående klik | Meta Ads Manager, samme kampagne og datointerval. |
| Tilmelding og holdoprettelse | First-touch-kohorten for den valgte UTM-kampagne. Afstem tilmelding og færdig holdoprettelse separat, så frafald før et spilbart hold kan ses. |
| Første løb | Brug `first_race_with_own_squad` til tragten. Milepælen kan registreres, mens manageren er offline, og bruges separat fra aktivitetsmålet. |
| Pris pr. ny aktiv spiller | Kampagnens akkumulerede forbrug divideret med antal nye konti i kampagnekohorten, der har et menneskehold og opfylder den consent-uafhængige definition af `aktive/7d` i Growth Stack. Kontroller prisen på dag 3 mod ejerens grænse på **50 DKK**. |
| Dag 7 | Brug den eksisterende retention-definition for kampagnens tilmeldingskohorte. Medtag først en kohorte, når den har haft syv hele dage til at modne. |

Se [Analytics Stack](ANALYTICS_STACK.md) og [Growth Stack](GROWTH_STACK.md). Gennemgå tallene dagligt og før opskalering. Hold kontoidentiteter, spillerantal og rå eksport i den private måling.

## 3. Sæt kampagnen på pause

- [ ] Sæt kampagnen på pause ved loftet på **500 DKK**, manglende sporing eller en brudt tilmelding.
- [ ] På dag 3 sættes kampagnen på pause, hvis prisen pr. ny aktiv spiller overstiger **50 DKK**. Orientér ejeren ved pausen. Ved nul målte aktive spillere er prisen udefineret. Forslag til ejerens godkendelse er at pause på dag 3 og kontrollere sporingen og kohorten før genoptagelse.
- [ ] Slå kampagnen fra i Meta Ads Manager under **Kampagner**. Kontrollér leveringsstatus for kampagnen, annoncesættet og annoncen, og kontrollér forbruget igen, når forsinket rapportering er indhentet. Notér tidspunkt og grund i den private kampagnelog.
- [ ] Genoptagelse kræver ejerens ja, en fungerende tilmeldings- og sporingsprøve samt plads under det oprindelige budgetloft.
