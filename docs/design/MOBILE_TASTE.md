# Mobil-smag

Forslag til brug på telefon og i Android-appen. Bygger på [TASTE P10, P12, P16, P20 og P21](TASTE.md) og [sideskabelonerne](PAGE_TEMPLATES.md).

- **44 × 44 CSS-px til fingeren.** Mål hele trykfladen på knapper, links, sortering og valg. Ikonet kan være mindre. Giv hvert valg sin egen plads, f.eks. holdlink og sammenligningsfelt i Rangliste.
- **Siden ruller lodret.** Ved 390 px er der nul vandret sidescroll, og alt indhold kan nås. Behold skabelonens sidepadding. Brug siden til lodret rul, så sidste række kan nås med samme bevægelse som første.
- **Vælg form efter opgaven.** Brug et kompakt kort, når spilleren læser ét emne ad gangen, som på Dashboard. Brug tabeller til sammenligning, som i Ryttere og Rangliste. D-047 viser navn plus tre datakolonner som standard. I Fuld tabel står navnet fast, mens tallene kan rulles inde i tabellen. Bevar adgang til alle data og rækkens vigtigste handling.
- **Saml tabelkontrollerne.** Hold filtrering, søgning og kolonnevalg i én titellinje i tabellens ramme efter P21. Mål på f.eks. Rangliste, hvor der højst bør være ca. 44 px mellem fanerne og kolonneoverskrifterne.
- **Gør navne og tal læsbare.** Brug eksisterende typografitrin. Sigt efter ca. 14 px til navne og tabelværdier og mindst 12 px til synlige sekundære etiketter. Giv navnet plads til at bryde mellem ord. Prøv lange navne, store tal og større tekst.
- **Placér hovedhandlingen inden for tommelfingerens rækkevidde.** På Transfers skal rækkens eksisterende handling kunne nås fra mobilens standardvisning. Hold en fast bundhandling fri af bundnavigation og systemets sikre område med layoutets safe-area-insets. Kontrollér sidste række og handlingen med åbent tastatur.
- **Se begge størrelser.** Brug samme data og tilstand i Chromium ved 390 × 844 og 1440 × 900. Vis før/efter, mål trykflader og første række, og prøv lang liste, begge sprog og de eksisterende valg. Tjek sikre områder og tommelfingerens rækkevidde på en fysisk telefon, når ændringen berører bunden af skærmen.
