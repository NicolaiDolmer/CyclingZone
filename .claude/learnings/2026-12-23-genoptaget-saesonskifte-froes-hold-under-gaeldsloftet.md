# Et genoptaget sæsonskifte frøs hold under gældsloftet (#9566)

**Symptom:** Generalprøven G6 stoppede skiftet hårdt midt i sæsonstarten og lod det køre videre. Nogle hold fik frosset deres handler og en besked om gæld, selv om de var under loftet. Uden stop skete det ikke.

**Rodårsag:** Gældsloftet måles uden sæsonens rente. Renten blev taget fra det, kørslen selv lige havde lagt på. En genkørsel lægger intet på, så renten talte med som gæld.

**Rettelse:** Lånet husker sæsonens rente (`loans.last_interest_amount`), og genkørslen læser den. Beskeden sendes nu, før frysningen gemmes, så et stop imellem dem ikke taber beskeden.

**Lær af det:** "Skriver ikke to gange" er ikke nok. Et trin, der kan køres igen, må ikke bygge på, hvad netop denne kørsel gjorde. Gem markøren for "færdig" til sidst, efter alt det, den dækker. Sammenlign hele resultatet af et stoppet og et helt forløb.
