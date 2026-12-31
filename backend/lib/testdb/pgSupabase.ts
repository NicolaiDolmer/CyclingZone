// #8875: a Supabase client for tests that runs every call as SQL on a real database, the way PostgREST
// does: JSON in, JSON out, one statement per call, at most 1000 rows. So the code under test meets real
// triggers, locks, unique keys and types. A shape it does not know throws; it never invents an answer.
import { readFileSync } from "node:fs";
import type { TestDb } from "./openTestDb.ts";

const snapshot = JSON.parse(readFileSync(new URL("../../../database/schema-snapshot.json", import.meta.url), "utf8"));
const foreignKeys = new Map<string, string>(Object.entries(snapshot.foreignKeys));
const MAX_ROWS = 1000;

const quote = (name: string) => {
  if (!/^[a-z_][a-z0-9_]*$/i.test(name)) throw new Error(`pgSupabase: unsupported name ${name}`);
  return `"${name}"`;
};
/** Splits on commas outside parentheses. */
function parts(text: string) {
  const out: string[] = [];
  let depth = 0, from = 0;
  for (let i = 0; i <= text.length; i++) {
    if (text[i] === "(") depth++;
    if (text[i] === ")") depth--;
    if (i === text.length || (text[i] === "," && depth === 0)) { out.push(text.slice(from, i).trim()); from = i + 1; }
  }
  return out.filter(Boolean);
}

type Embed = { name: string; table: string; on: (outer: string, inner: string) => string; many: boolean; inner: boolean; columns: string };
function parseEmbed(table: string, text: string): Embed | null {
  const match = /^(?:(\w+):)?(\w+)(?:!(\w+))?(?:!(\w+))?\((.*)\)$/su.exec(text);
  if (!match) return null;
  const [, alias, target, first, second, columns] = match;
  const inner = first === "inner" || second === "inner";
  const hint = [first, second].find((value) => value && !["inner", "left"].includes(value));
  const name = alias ?? target;
  const own = (column: string) => foreignKeys.get(`${table}.${column}`);
  // The hint, or the target itself, can be this table's own foreign key column.
  for (const column of [hint, target]) {
    if (column && own(column)) return { name, table: String(own(column)), many: false, inner, columns, on: (o, i) => `${i}.id = ${o}.${quote(column)}` };
  }
  const forward = [...foreignKeys].filter(([key, to]) => key.startsWith(`${table}.`) && to === target).map(([key]) => key.split(".")[1]);
  if (forward.length === 1) return { name, table: target, many: false, inner, columns, on: (o, i) => `${i}.id = ${o}.${quote(forward[0])}` };
  const back = [...foreignKeys].filter(([key, to]) => key.startsWith(`${target}.`) && to === table).map(([key]) => key.split(".")[1]);
  if (back.length === 1) return { name, table: target, many: true, inner, columns, on: (o, i) => `${i}.${quote(back[0])} = ${o}.id` };
  throw new Error(`pgSupabase: no single foreign key between ${table} and ${text}`);
}

let aliases = 0;
function projection(table: string, columns: string, alias: string): { fields: string; embeds: Embed[] } {
  const embeds: Embed[] = [];
  const fields = parts(columns).map((part) => {
    const embed = parseEmbed(table, part);
    if (embed) {
      embeds.push(embed);
      const inner = `e${aliases++}`;
      const row = `SELECT ${projection(embed.table, embed.columns, inner).fields} FROM ${quote(embed.table)} ${inner} WHERE ${embed.on(alias, inner)}`;
      return embed.many
        ? `(SELECT coalesce(jsonb_agg(to_jsonb(d)), '[]') FROM (${row}) d) AS ${quote(embed.name)}`
        : `(SELECT to_jsonb(d) FROM (${row}) d) AS ${quote(embed.name)}`;
    }
    if (part === "*") return `${alias}.*`;
    const renamed = /^(\w+):(\w+)$/u.exec(part);
    return renamed ? `${alias}.${quote(renamed[2])} AS ${quote(renamed[1])}` : `${alias}.${quote(part)}`;
  });
  return { fields: fields.join(", "), embeds };
}

const OPERATORS: Record<string, string> = { eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=", like: "LIKE", ilike: "ILIKE" };

class Query implements PromiseLike<any> {
  private columns = "*"; private wantsRows = false; private action = "select"; private payload: any; private conflict: any = {};
  private filters: ((alias: string, embeds: Embed[]) => string)[] = [];
  private orders: string[] = []; private from = 0; private size = MAX_ROWS;
  private one: "single" | "maybe" | null = null; private counting = false; private headOnly = false;
  private params: unknown[] = [];
  private db: TestDb; private table: string; private calls: any[];
  constructor(db: TestDb, table: string, calls: any[]) { this.db = db; this.table = table; this.calls = calls; }

  private param(value: unknown) { this.params.push(value); return `$${this.params.length}`; }
  private compare(column: string, op: string, value: any) {
    if (op === "is") {
      if (![null, true, false, "null", "true", "false"].includes(value)) throw new Error(`pgSupabase: is.${value}`);
      return `${column} IS ${String(value).toUpperCase()}`;
    }
    if (op === "in") {
      const list = Array.isArray(value) ? value : String(value).replace(/^\(|\)$/g, "").split(",").filter(Boolean);
      return `${column}::text = ANY(${this.param(list.map(String))}::text[])`;
    }
    if (!OPERATORS[op]) throw new Error(`pgSupabase: unsupported operator ${op}`);
    return `${column} ${OPERATORS[op]} ${this.param(value)}`;
  }
  private where(key: string, op: string, value: any, negate = false) {
    this.filters.push((alias, embeds) => {
      const build = (outer: string, table: string, known: Embed[], path: string[]): string => {
        if (path.length === 1) return this.compare(path[0].includes("->>") ? json(outer, path[0]) : `${outer}.${quote(path[0])}`, op, value);
        const embed = known.find(({ name }) => name === path[0]);
        if (!embed) throw new Error(`pgSupabase: filter on ${key} without the embed`);
        if (!embed.inner) throw new Error(`pgSupabase: filter on ${key} needs !inner`);
        const inner = `f${aliases++}`;
        const nested = parts(embed.columns).map((part) => parseEmbed(embed.table, part)).filter((item): item is Embed => item !== null);
        return `EXISTS (SELECT 1 FROM ${quote(embed.table)} ${inner} WHERE ${embed.on(outer, inner)} AND ${build(inner, embed.table, nested, path.slice(1))})`;
      };
      const sql = build(alias, this.table, embeds, key.split("."));
      return negate ? `NOT (${sql})` : sql;
    });
    return this;
  }
  select(columns = "*", { count, head }: { count?: string; head?: boolean } = {}) {
    this.columns = columns.replace(/\s+/g, " "); this.wantsRows = true; this.counting = Boolean(count); this.headOnly = head === true; return this;
  }
  insert(rows: any) { this.action = "insert"; this.payload = rows; return this; }
  upsert(rows: any, options: any = {}) { this.action = "insert"; this.payload = rows; this.conflict = { ...options, upsert: true }; return this; }
  update(row: any) { this.action = "update"; this.payload = row; return this; }
  delete() { this.action = "delete"; return this; }
  eq(key: string, value: any) { return this.where(key, "eq", value); }
  neq(key: string, value: any) { return this.where(key, "neq", value); }
  gt(key: string, value: any) { return this.where(key, "gt", value); }
  gte(key: string, value: any) { return this.where(key, "gte", value); }
  lt(key: string, value: any) { return this.where(key, "lt", value); }
  lte(key: string, value: any) { return this.where(key, "lte", value); }
  like(key: string, value: any) { return this.where(key, "like", value); }
  ilike(key: string, value: any) { return this.where(key, "ilike", value); }
  is(key: string, value: any) { return this.where(key, "is", value); }
  in(key: string, value: any[]) { return this.where(key, "in", value); }
  not(key: string, op: string, value: any) { return this.where(key, op, value, true); }
  match(row: Record<string, any>) { for (const [key, value] of Object.entries(row)) this.eq(key, value); return this; }
  contains(key: string, value: any) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("pgSupabase: contains() takes an object");
    this.filters.push((alias) => `${alias}.${quote(key)} @> ${this.param(JSON.stringify(value))}::jsonb`);
    return this;
  }
  or(text: string) {
    const tree = (alias: string, item: string): string => {
      const group = /^(and|or)\((.*)\)$/su.exec(item);
      if (group) return `(${parts(group[2]).map((part) => tree(alias, part)).join(group[1] === "and" ? " AND " : " OR ")})`;
      const match = /^(\w+)\.(not\.)?(\w+)\.(.*)$/su.exec(item);
      if (!match) throw new Error(`pgSupabase: unsupported or(${item})`);
      const sql = this.compare(`${alias}.${quote(match[1])}`, match[3], match[4]);
      return match[2] ? `NOT (${sql})` : sql;
    };
    this.filters.push((alias) => tree(alias, `or(${text})`));
    return this;
  }
  order(key: string, { ascending = true, nullsFirst }: { ascending?: boolean; nullsFirst?: boolean } = {}) {
    this.orders.push(`t.${quote(key)} ${ascending ? "ASC" : "DESC"}${nullsFirst === undefined ? "" : nullsFirst ? " NULLS FIRST" : " NULLS LAST"}`); return this;
  }
  limit(size: number) { this.size = Math.min(size, MAX_ROWS); return this; }
  range(first: number, last: number) { this.from = first; this.size = Math.min(last - first + 1, MAX_ROWS); return this; }
  abortSignal() { return this; }
  returns() { return this; }
  single() { this.one = "single"; return this; }
  maybeSingle() { this.one = "maybe"; return this; }

  private sql() {
    const table = quote(this.table);
    const { fields, embeds } = projection(this.table, this.columns, "t");
    const conditions = this.filters.map((filter) => filter("t", embeds));
    for (const embed of embeds.filter((item) => item.inner)) {
      const inner = `i${aliases++}`;
      conditions.push(`EXISTS (SELECT 1 FROM ${quote(embed.table)} ${inner} WHERE ${embed.on("t", inner)})`);
    }
    const where = conditions.length ? ` WHERE ${conditions.join(" AND ")}` : "";
    const output = (source: string) => `SELECT coalesce(json_agg(to_json(r)), '[]') AS data FROM (${source}) r`;
    if (this.action === "select") {
      const count = this.counting ? `, (SELECT count(*)::int FROM ${table} t${where}) AS total` : "";
      const order = this.orders.length ? ` ORDER BY ${this.orders.join(", ")}` : "";
      return `SELECT coalesce(json_agg(to_json(r)), '[]') AS data${count} FROM (SELECT ${fields} FROM ${table} t${where}${order} LIMIT ${this.size} OFFSET ${this.from}) r`;
    }
    if (this.action === "delete") return `WITH t AS (DELETE FROM ${table} t${where} RETURNING *) ${output(`SELECT ${fields} FROM t`)}`;
    if (this.action === "update") {
      const keys = Object.keys(this.payload).filter((key) => this.payload[key] !== undefined).map(quote);
      const body = this.param(JSON.stringify(this.payload));
      return `WITH t AS (UPDATE ${table} t SET ${keys.map((key) => `${key} = p.${key}`).join(", ")} FROM jsonb_populate_record(NULL::${table}, ${body}::jsonb) p${where} RETURNING t.*) ${output(`SELECT ${fields} FROM t`)}`;
    }
    const rows = Array.isArray(this.payload) ? this.payload : [this.payload];
    const keys = [...new Set(rows.flatMap((row: any) => Object.keys(row).filter((key) => row[key] !== undefined)))].map(quote);
    let conflict = "";
    if (this.conflict.upsert) {
      const target = String(this.conflict.onConflict ?? "id").split(",").map((key) => quote(key.trim()));
      const set = keys.filter((key) => !target.includes(key)).map((key) => `${key} = EXCLUDED.${key}`);
      conflict = ` ON CONFLICT (${target.join(", ")}) DO ${this.conflict.ignoreDuplicates || !set.length ? "NOTHING" : `UPDATE SET ${set.join(", ")}`}`;
    }
    return `WITH t AS (INSERT INTO ${table} (${keys.join(", ")}) SELECT ${keys.join(", ")} FROM jsonb_populate_recordset(NULL::${table}, ${this.param(JSON.stringify(rows))}::jsonb)${conflict} RETURNING *) ${output(`SELECT ${fields} FROM t`)}`;
  }
  private async run() {
    const sql = this.sql();
    this.calls.push({ action: this.action, table: this.table });
    try {
      const { rows: [{ data, total }] } = await this.db.query(sql, this.params);
      const count = this.counting ? total ?? data.length : null;
      if (this.headOnly) return { data: null, count, error: null };
      if (!this.one) return { data: this.action === "select" || this.wantsRows ? data : null, count, error: null };
      if (data.length > 1 || (this.one === "single" && data.length === 0)) {
        return { data: null, count, error: { code: "PGRST116", message: `The result contains ${data.length} rows (${this.table})` } };
      }
      return { data: data[0] ?? null, count, error: null };
    } catch (error) {
      return { data: null, count: null, error: problem(error) };
    }
  }
  then<A, B>(resolve?: ((value: any) => A | PromiseLike<A>) | null, reject?: ((reason: any) => B | PromiseLike<B>) | null) {
    return this.run().then(resolve, reject);
  }
}
const json = (alias: string, path: string) => { const [column, key] = path.split("->>"); return `${alias}.${quote(column)} ->> '${quote(key).slice(1, -1)}'`; };
const problem = (error: any) => ({ code: error.code, message: error.message, details: error.detail ?? null, hint: error.hint ?? null });

export function pgSupabase(db: TestDb, calls: any[] = []) {
  return {
    calls,
    from: (table: string) => new Query(db, table, calls),
    async rpc(name: string, args: Record<string, unknown> = {}) {
      calls.push({ action: "rpc", table: name, args });
      try {
        const keys = Object.keys(args).filter((key) => args[key] !== undefined);
        // PostgREST finds the function by its argument names and gives the values their declared types.
        const { rows: [found] } = await db.query(`SELECT p.proretset AS many, p.proretset OR t.typtype = 'c' AS rows,
            (SELECT json_object_agg(a.name, format_type(a.type, NULL)) FROM unnest(p.proargnames, coalesce(p.proallargtypes, p.proargtypes::oid[])) a(name, type)) AS types
          FROM pg_proc p JOIN pg_type t ON t.oid = p.prorettype WHERE p.pronamespace = 'public'::regnamespace AND p.proname = $1
            AND coalesce(p.proargnames, '{}') @> $2::text[] ORDER BY p.pronargs LIMIT 1`, [name, keys]);
        if (!found) return { data: null, error: { code: "PGRST202", message: `Could not find the function public.${name}` } };
        const call = `public.${quote(name)}(${keys.map((key) => `${quote(key)} => a.${quote(key)}`).join(", ")})`;
        const input = keys.length ? ` FROM jsonb_to_record($1::jsonb) AS a(${keys.map((key) => `${quote(key)} ${found.types[key]}`).join(", ")})` : "";
        const params = keys.length ? [JSON.stringify(args)] : [];
        const sql = found.rows
          ? `SELECT ${found.many ? "coalesce(json_agg(to_json(r)), '[]')" : "json_agg(to_json(r)) -> 0"} AS data FROM (SELECT f.*${input ? `${input}, ` : " FROM "}${call} f) r`
          : `SELECT to_json(${call}) AS data${input}`;
        const { rows: [{ data }] } = await db.query(sql, params);
        return { data, error: null };
      } catch (error) {
        return { data: null, error: problem(error) };
      }
    },
  };
}
