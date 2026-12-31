# #9020 · CLS-hoppet blev tilskrevet startsiden

Web Vitals samler CLS over dokumentets levetid. Det anonyme events `route` beskriver dokumentets indgangsside, så et senere hop i SPA'en kunne pege på en side, der allerede var forladt.

Brug starttidspunktet for det største hop i CLS-metrikkens egne entries. Slå det op mod rute-skabeloner med relative tidspunkter fra Reacts commits. Historikken kan begynde før samtykke, fordi den kun ligger i RAM. Ved afsendelse gælder det aktuelle samtykke, og et hop uden dækkende historik får intet ekstra felt.

Node-prøverne dækker feltlisten og bortfald af historik. Vitest dækker samtykke, skift mellem planlægningssiderne og tilbage-navigation. Transportprøven skal køres i en rigtig browser af Claude.
