# Windows-linjeskift i TeamPage-testen

Tre tests i `TeamPage.metaLine.test.ts` stoppede før deres egentlige tjek på Windows. `metaLineBlock()` søgte efter en afslutning med et bogstaveligt LF, mens Git havde tjekket `TeamPage.jsx` ud med CRLF.

Normalisér linjeskiftene, når testen læser kildefilen. Samme fem tests består nu med begge formater. Kontrollen af linkene og de øvrige assertions er bevaret.

Når en test søger efter markører på tværs af linjer i en indlæst fil, skal den kunne læse både LF og CRLF. [Refs #9038](https://github.com/NicolaiDolmer/CyclingZone/issues/9038)
