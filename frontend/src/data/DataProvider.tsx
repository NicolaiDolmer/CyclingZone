import { lazy, Suspense, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { appRuntime } from "./useDataScope.ts";

// #6494: the QueryClient provider for migrated pages. Every page that reads through
// frontend/src/data renders inside it; all of them share the one browser runtime, so a
// cache entry survives navigation between migrated pages. It wraps the page (not the app)
// while the migration is page by page, so pages that are not migrated never load Query.

// Devtools only in development: `import.meta.env.DEV` is a build-time constant, so the
// production build drops the dynamic import entirely. scripts/check-bundle-budget.mjs fails
// if devtools ever reach a production bundle.
const QueryDevtools = import.meta.env.DEV
  ? lazy(() => import("@tanstack/react-query-devtools").then((m) => ({ default: m.ReactQueryDevtools })))
  : null;

export function DataProvider({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={appRuntime().client}>
      {children}
      {QueryDevtools && (
        <Suspense fallback={null}>
          <QueryDevtools initialIsOpen={false} buttonPosition="bottom-left" />
        </Suspense>
      )}
    </QueryClientProvider>
  );
}
