# Tvangssalg og aktive auktioner (#9618 F4)

Udvælgelsen overså auktioner, og salget krediterede før ejerskiftet.
I PGlite afviste triggeren fra #9390 en sen auktion, mens kreditten blev stående.

Begge kandidatveje bruger nu `getActiveAuctionRiderIds`. Salget kræver, at
opdateringen rammer præcis én rytter hos sælgeren, før den bogfører kredit.
Prøv både en allerede aktiv auktion og en, der starter efter udvælgelsen.
Kontrollér saldo og posteringer ved afvisning og genkørsel.

Review af #9638 afdækkede den modsatte fejl ved to separate kald. Da PGlite
afviste salgsposten, var rytteren allerede væk fra sælgerens trup og kunne
ikke findes ved genkørsel. `squad_auto_sale_atomic` samler derfor flytning
og bogføring i én transaktion. Prøven afviser indsættelsen i finansloggen,
kontrollerer ejerskab og saldo, fjerner fejlen og genkører samme vindue.
