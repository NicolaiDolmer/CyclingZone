# 9049: forsidens top 5, tiden gik i rundture, ikke i SQL

- Sentry CYCLINGZONE-BF (skyggestien over 1500 ms) faldt fra 13 hændelser på 10 dage til 1 på 7 dage efter #8215 (RPC + ordnet indeks, 26/11).
- Prod-EXPLAIN 3/12: skygge-RPC'ens SQL kører på 4 ms. Sentry-spans: RPC-kaldet p50 70 ms / p95 139 ms; endpointet p50 350 ms / p95 618 ms (5 dage).
- Resten er rundture: kildevalget slog "genopbygning færdig" og koe-alder op efter hinanden (hver ca. 70-160 ms) før selve RPC'en. Nu hentes de to samtidig.
- Læring: mål span for span i Sentry (`search_traces` grupperet på `span.description`) før indeks eller timeout røres. "Skyggestien" var her den live læsevej (3.220 kald mod 10 på den gamle RPC), ikke en sammenligning der kunne slettes.
