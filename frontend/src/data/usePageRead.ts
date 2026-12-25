import { useCallback, useState } from "react";
import { useQuery, type QueryFunction, type QueryKey } from "@tanstack/react-query";
import { ensureFresh, isFresh, patchData, visitStart } from "./pageRead.ts";
import { queryOptions } from "./queryPolicy.ts";
import type { DataRuntime, DataScope } from "./queryRuntime.ts";

/** Én sides svar: det sidst sete med det samme, det friske bagefter. Reglen står i pageRead.ts. */
export function usePageRead<T>({ runtime, scope, queryKey, queryFn }: {
  runtime: DataRuntime; scope: DataScope; queryKey: QueryKey; queryFn: QueryFunction<T>;
}) {
  const { client } = runtime;
  const id = JSON.stringify(queryKey);
  // Nyt besøg eller ny nøgle (kontoskift) = ny grænse for, hvad der er friskt.
  const [visit, setVisit] = useState(() => ({ id, start: visitStart(client, queryKey) }));
  let current = visit;
  if (visit.id !== id) {
    current = { id, start: visitStart(client, queryKey) };
    setVisit(current);
  }
  const { start } = current;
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
  // Nøglen er den samme liste ved hver tegning; `id` er dens indhold.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const refresh = useCallback(async () => { await client.refetchQueries({ queryKey, exact: true }); }, [client, id]);
  // Uden login er der intet at vente på: handlingen melder selv, at spilleren skal logge ind.
  const whenFresh = useCallback(
    (): true | Promise<boolean> => (!signedIn || isFresh(client, queryKey, start) ? true : ensureFresh(client, { queryKey, queryFn }, start)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [client, id, signedIn, start],
  );
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const patch = useCallback((change: (data: T) => T) => patchData(client, queryKey, change), [client, id]);
  const hasData = query.data !== undefined;
  const settled = query.isFetchedAfterMount;
  return {
    data: query.data,
    /** Svaret er hentet til dette besøg. */
    fresh: hasData && query.dataUpdatedAt >= start,
    loading: !scope.ready || (signedIn && !hasData && !settled),
    /** Intet at vise, fordi læsningen fejlede. */
    failed: !hasData && settled,
    /** Det viste er fra sidst, og det friske kunne ikke hentes. */
    // Står, til et svar lykkes, så et nyt forsøg ikke skifter siden frem og tilbage.
    refreshFailed: hasData && query.dataUpdatedAt < start && query.errorUpdatedAt >= start,
    /** Hvornår det viste blev hentet. Skifter ved hver genindlæsning, også når indholdet er ens. */
    readAt: query.dataUpdatedAt,
    refresh,
    whenFresh,
    patch,
  };
}
