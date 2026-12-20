# Tvangssalg og aktive auktioner (#9618 F4)

Udvælgelsen overså auktioner, og salget krediterede før ejerskiftet.
I PGlite afviste triggeren fra #9390 en sen auktion, mens kreditten blev stående.

Begge kandidatveje bruger nu `getActiveAuctionRiderIds`. Salget kræver, at
opdateringen rammer præcis én rytter hos sælgeren, før den bogfører kredit.
Prøv både en allerede aktiv auktion og en, der starter efter udvælgelsen.
Kontrollér saldo og posteringer ved afvisning og genkørsel. De to kald er
stadig separate, så et nedbrud efter flytning kan efterlade en manglende kredit.
