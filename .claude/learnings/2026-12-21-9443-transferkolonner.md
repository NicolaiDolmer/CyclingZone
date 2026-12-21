# Transfers · kolonner bag den faste handling (#9443)

Ved 1440 px målte den nye tabel 1258 px i en ramme på 1166 px med 40
mockopslag. Handlingen lå over de sidste evner. Hver enkelt værdi kunne
godt være i sin celle, så en kontrol af cellens indre bredde alene overså fejlen.

I `TransfersPage.jsx` bruger de syv brede kolonner nu tabellens kompakte
afstand på computer med kontakten tændt. `9329-transfers-table.spec.ts`
måler både indre bredde og nabocellernes kanter i overskrift og alle rækker.
Prøven fejlede i alle 41 rækker før rettelsen. Tabellen passer nu i rammen.

Telefonens lagernøgle afhænger også af kolonner, der kun vises på computer.
Behold derfor evnevalget på telefonen som i 4cd56925c. Prøven sammenligner
både de viste kolonner og de gemte valg før og efter tænding.
