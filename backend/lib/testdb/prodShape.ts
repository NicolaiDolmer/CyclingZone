// #8875: every table and column prod has, built from the generated types (database.types.ts), so a test
// can run the real code against the whole schema. The types hold names, null and defaults, not the exact
// SQL types; those are read from the column name. Rules and triggers come from the migrations a test loads.
import { readFileSync } from "node:fs";
import type { TestDb } from "./openTestDb.ts";

const TYPES = readFileSync(new URL("../../../frontend/src/types/database.types.ts", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const TIMES = new Set(["calculated_end", "actual_end", "requested_start", "bid_time"]);

function sqlType(name: string, type: string) {
  if (type.includes("Json")) return "jsonb";
  if (type.includes("boolean")) return "boolean";
  const list = type.includes("[]") ? "[]" : "";
  if (type.includes("number")) return (list ? "integer" : "numeric") + list;
  if (/(^|_)ids?$/.test(name)) return `uuid${list}`;
  if (/_at$/.test(name) || TIMES.has(name)) return "timestamptz";
  if (/date$/.test(name)) return "date";
  return `text${list}`;
}
function fallback(name: string, type: string) {
  if (type === "uuid") return name === "id" ? "gen_random_uuid()" : null;
  if (type === "timestamptz") return "now()";
  if (type === "boolean") return "false";
  if (type === "numeric") return "0";
  return type === "jsonb" ? "'{}'" : null;
}

/** Adds what is missing; tables and columns the test has made itself keep their exact types. */
export async function addProdShape(db: TestDb) {
  const tables = TYPES.slice(TYPES.indexOf("\n  public: {"), TYPES.indexOf("\n    Views: {", TYPES.indexOf("\n  public: {")));
  const statements: string[] = [];
  for (const [, table, body] of tables.matchAll(/\n {6}(\w+): \{\n([\s\S]*?)\n {6}\}/g)) {
    const block = (title: string) => new RegExp(`\\n? {8}${title}: \\{\\n([\\s\\S]*?)\\n {8}\\}`).exec(body)?.[1] ?? "";
    const optional = new Set([...block("Insert").matchAll(/^ {10}(\w+)\?:/gm)].map((match) => match[1]));
    const columns = [...block("Row").matchAll(/^ {10}(\w+): (.+)$/gm)].map(([, name, type]) => {
      const sql = sqlType(name, type);
      const value = optional.has(name) && (!type.includes("null") || name === "created_at") ? fallback(name, sql) : null;
      return { name, definition: `"${name}" ${sql}${value ? ` DEFAULT ${value}` : ""}` };
    });
    const key = columns.some(({ name }) => name === "id") ? ", PRIMARY KEY (id)" : "";
    statements.push(`CREATE TABLE IF NOT EXISTS public."${table}" (${columns.map(({ definition }) => definition).join(", ")}${key});`);
    statements.push(`ALTER TABLE public."${table}" ${columns.map(({ definition }) => `ADD COLUMN IF NOT EXISTS ${definition}`).join(", ")};`);
  }
  // Tables the test made itself often lack the id default that prod's inserts rely on.
  statements.push(`DO $$ DECLARE c record; BEGIN FOR c IN SELECT table_name FROM information_schema.columns WHERE table_schema = 'public'
    AND column_name = 'id' AND data_type = 'uuid' AND column_default IS NULL AND table_name IN (SELECT tablename FROM pg_tables WHERE schemaname = 'public')
    LOOP EXECUTE format('ALTER TABLE public.%I ALTER COLUMN id SET DEFAULT gen_random_uuid()', c.table_name); END LOOP; END $$;`);
  const expected = tables.match(/^ {8}Row: \{$/gm)?.length ?? 0;
  if (!expected || statements.length !== 2 * expected + 1) throw new Error(`prodShape: read ${(statements.length - 1) / 2} of ${expected} tables`);
  await db.exec(`SET client_min_messages = warning; ${statements.join("\n")}`);
}
