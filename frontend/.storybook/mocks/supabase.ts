// Storybook-attrap for src/lib/supabase.ts (#9065 komponent 2).
// Kataloget må aldrig tale med den rigtige database: navnecellens trøje og
// talentmærke læser tabeller, og historierne skal vise dem med faste testdata.
// Kun eq, limit og range filtrerer (de kald, navnecellen bruger). Ethvert andet
// kædekald (in, gte, insert ...) ignoreres uden filtrering i stedet
// for at kaste; en ukendt tabel svarer tomt.
import { CATALOG_TABLES } from "./catalogData.ts";

type Row = Record<string, unknown>;
type Result = { data: Row[] | Row | null; error: null };

function query(table: string) {
  let rows: Row[] = [...(CATALOG_TABLES[table] ?? [])];
  let single = false;
  const known: Record<string, unknown> = {
    eq: (column: string, value: unknown) => { rows = rows.filter((r) => r[column] === value); return chain; },
    limit: (n: number) => { rows = rows.slice(0, n); return chain; },
    range: (from: number, to: number) => { rows = rows.slice(from, to + 1); return chain; },
    maybeSingle: () => { single = true; return chain; },
    then: (resolve: (value: Result) => unknown, reject: (error: unknown) => unknown) =>
      Promise.resolve({ data: single ? rows[0] ?? null : rows, error: null }).then(resolve, reject),
  };
  const chain: object = new Proxy({}, {
    get: (_target, prop) => {
      if (typeof prop !== "string") return undefined;
      return prop in known ? known[prop] : () => chain;
    },
  });
  return chain;
}

const session = { user: { id: "storybook-viewer" } };

export const supabase = {
  from: query,
  auth: {
    getSession: async () => ({ data: { session }, error: null }),
    getUser: async () => ({ data: { user: session.user }, error: null }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
  },
};

export const getSession = () => supabase.auth.getSession();
export const signIn = async () => ({ data: null, error: null });
export const signUp = async () => ({ data: null, error: null });
export const signOut = async () => ({ error: null });
export async function authHeaders() { return {}; }
