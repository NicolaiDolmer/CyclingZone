# Budpanelet på rytterprofilen skubbede siden ned (#9181)

**Symptom:** På en rytter med aktiv auktion reserverede markedsfeltet 132 px under indlæsning, men budpanelet fylder 210-360 px. Panelet kom ~2 s efter profilen og skubbede faner og evner 77-177 px ned (computer: 0,028 CLS alene fra markedet).

**Rodårsag:** `loadActiveAuctionFull` startede først, når rytteren var hentet, og kørte fire kald i træk (bruger → auktion → hold → bud). Derudover var nedtællingens tekst tom i første billede og voksede 14 px et billede senere.

**Rettelse:** Auktionsrækken og salgslisten hentes i samme `Promise.all` som rytteren (de kræver kun id'et), og panelet sættes i samme render som profilen. Holdets eget loft og bud fyldes ind bagefter; de ændrer ikke højden. Nedtællingen beregner sin tekst allerede i første render.

**Fund undervejs (latent fejl):** `RiderBidPanel` sammenlignede `getAuctionLeaderId(auction) === myTeamId`. Før holdet er hentet, er begge `null` for en auktion uden fører, så panelet viste "Du fører" og "Hæv" til alle. Det var skjult, fordi panelet før kom efter holdet. Nu kræver alle hold-sammenligninger et kendt hold-id.

**Forebyggelse:**
- E2E-vagten `9181-rider-bid-panel-layout-shift.spec.ts` fejler, hvis markedsfeltet ændrer højde efter første visning.
- Når data vises tidligere end før, så tjek alle sammenligninger mod state, der endnu kan være `null` (`a === b` med to ukendte værdier er sand).
- Se på "vist"-billedet, ikke kun slutbilledet. Fejlen her sås kun i det første billede.
