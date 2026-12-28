import { useCallback, useState } from "react";
import { useQuery, type QueryFunction, type QueryKey } from "@tanstack/react-query";
import { answeredAt, ensureFresh, failedAt, isFresh, patchData, visitStart } from "./pageRead.ts";
import { queryOptions } from "./queryPolicy.ts";
import type { DataRuntime, DataScope } from "./queryRuntime.ts";

/** Én sides svar: det sidst sete med det samme, det friske bagefter. Reglen står i pageRead.ts. */
export function usePageRead<T>({ runtime, scope, queryKey, queryFn }: {
  runtime: DataRuntime; scope: DataScope; queryKey: QueryKey; queryFn: QueryFunction<T>;
}) {
  const { client } = runtime;
  const id = JSON.stringify(queryKey);
  // Nyt besøg eller ny nøgle (kontoskift) = ny grænse for, hvad der er friskt. Nøglen og læsningen
  // følger besøget, så de er de samme fra tegning til tegning.
  const [visit, setVisit] = useState(() => ({ id, start: visitStart(client, queryKey), read: { queryKey, queryFn } }));
  let current = visit;
  if (visit.id !== id) {
    current = { id, start: visitStart(client, queryKey), read: { queryKey, queryFn } };
    setVisit(current);
  }
  const { start, read } = current;
  const signedIn = scope.ready && scope.viewerId !== null;
  const query = useQuery<T>({
    ...queryOptions("live"),
    // Uden forbindelse skal læsningen fejle, så siden kan sige det; ellers venter biblioteket i stilhed.
    networkMode: "always",
    // Som siden altid har gjort: den henter, når den åbnes, ikke når fanen får fokus.
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchOnMount: () => (isFresh(client, queryKey, start) ? false : "always"),
    queryKey,
    queryFn,
    enabled: signedIn,
  }, client);
  const refresh = useCallback(async () => { await client.refetchQueries({ queryKey: read.queryKey, exact: true }); }, [client, read]);
  // Uden login er der intet at vente på: handlingen melder selv, at spilleren skal logge ind.
  const whenFresh = useCallback(
    (): true | Promise<boolean> => (!signedIn || isFresh(client, read.queryKey, start) ? true : ensureFresh(client, read, start)),
    [client, read, signedIn, start],
  );
  const patch = useCallback((change: (data: T) => T) => patchData(client, read.queryKey, change), [client, read]);
  const hasData = query.data !== undefined;
  const settled = query.isFetchedAfterMount;
  // `isFetching` læses ved hver tegning: den skifter, når en læsning slutter, også når svaret er magen til.
  const { isFetching } = query;
  const answered = answeredAt(client, queryKey);
  return {
    data: query.data,
    /** Svaret er hentet til dette besøg. */
    fresh: hasData && answered >= start,
    loading: !scope.ready || (signedIn && !hasData && !settled),
    /** Intet at vise, fordi læsningen fejlede. */
    failed: !hasData && settled,
    /** Det viste er fra sidst, og det friske kunne ikke hentes. */
    // Står, til et svar lykkes, så et nyt forsøg ikke skifter siden frem og tilbage.
    refreshFailed: hasData && answered < start && failedAt(client, queryKey) >= start,
    /** Der hentes lige nu, også når spilleren selv prøver igen. */
    reading: isFetching,
    /** Løbenummeret på det viste svar. Skifter ved hver genindlæsning, også når indholdet er ens. */
    readAt: answered,
    refresh,
    whenFresh,
    patch,
  };
}
