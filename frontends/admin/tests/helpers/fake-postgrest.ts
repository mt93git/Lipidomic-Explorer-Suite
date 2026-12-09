// A small in-memory stand-in for the PostgREST query builder of supabase-js, for the live read/write adapters.
// It applies filters, ordering (Postgres defaults: ASC puts NULLs last, DESC puts NULLs first), limit and
// maybeSingle to plain rows, so a test sees which row a query really selects. Optional unique checks return
// the 23505 error Postgres would. An optional row cap (maxRows) cuts every answer as PostgREST's max-rows does (1000
// by default), so a read that goes past it must page with range(). With the embeds option, embedded many-to-one
// resources in select() ("alias:table!inner(columns)") are joined on <table>_id = table.id for a table the test gives,
// a filter on "alias.column" applies to the embedded row, and !inner drops a row whose embedded row is missing or
// filtered out; without it, rows come back as the test wrote them (pre-shaped embeds). Only the builder methods the adapters use exist.
type Row = Record<string, unknown>;
type Result = { data: unknown; error: { code: string; message: string } | null; count?: number };
type Unique = (row: Row, others: Row[]) => string | null;

const nil = (value: unknown) => value ?? null;

class Query implements PromiseLike<Result> {
  private filters: ((row: Row) => boolean)[] = [];
  private orders: { column: string; ascending: boolean; nullsFirst: boolean }[] = [];
  private max?: number;
  private window?: { from: number; to: number };
  private single = false;
  private patch?: Row;
  private insertRow?: Row;
  private counted?: { head: boolean };
  private embeds: { alias: string; table: string; inner: boolean }[] = [];
  private embedFilters = new Map<string, ((row: Row) => boolean)[]>();

  constructor(private rows: Row[], private unique?: Unique, private maxRows?: number, private tables?: Record<string, Row[]>) {}

  // { count: "exact", head: true }: the number of matching rows in `count`, and no rows when head is set.
  select(columns?: string, options?: { count?: "exact"; head?: boolean }) {
    if (options?.count) this.counted = { head: options.head === true };
    if (this.tables) for (const [, alias, table, inner] of (columns ?? "").matchAll(/(?:(\w+):)?(\w+)(!inner)?\(/g)) this.embeds.push({ alias: alias ?? table, table, inner: Boolean(inner) });
    return this;
  }
  // A filter on "alias.column" goes to that embedded resource.
  private where(column: string, test: (value: unknown) => boolean) {
    const dot = this.tables ? column.indexOf(".") : -1;
    if (dot < 0) this.filters.push(row => test(row[column]));
    else this.embedFilters.set(column.slice(0, dot), [...this.embedFilters.get(column.slice(0, dot)) ?? [], row => test(row[column.slice(dot + 1)])]);
    return this;
  }
  eq(column: string, value: unknown) { return this.where(column, found => found === value); }
  is(column: string, value: null) { return this.where(column, found => nil(found) === value); }
  in(column: string, values: unknown[]) { this.filters.push(row => values.includes(row[column])); return this; }
  // contains("requested_for", ["lipidomics"]): an array column holding every value (Postgres @>).
  contains(column: string, values: unknown[]) { return this.where(column, found => Array.isArray(found) && values.every(value => found.includes(value))); }
  gte(column: string, value: string | number) { return this.where(column, found => found !== null && found !== undefined && (found as string | number) >= value); }
  gt(column: string, value: string | number) { return this.where(column, found => found !== null && found !== undefined && (found as string | number) > value); }
  // or("day.is.null,received_on.gte.2099-03-03"): one of the simple clauses (is.null, not.is.null, eq, gte) holds; any other clause
  // (and(...), ->> paths) matches nothing here.
  or(expression: string) {
    const clauses: string[] = [];
    let depth = 0, start = 0;
    for (let i = 0; i <= expression.length; i++) {
      const char = expression[i];
      if (char === "(") depth++;
      else if (char === ")") depth--;
      else if ((char === "," && depth === 0) || i === expression.length) { clauses.push(expression.slice(start, i)); start = i + 1; }
    }
    const tests = clauses.map(clause => /^(\w+)\.(not\.is|is|eq|gte)\.(.*)$/.exec(clause)).map(match => (row: Row) => {
      if (!match) return false;
      const [, column, operator, value] = match;
      const found = nil(row[column]);
      if (operator === "is") return value === "null" && found === null;
      if (operator === "not.is") return value === "null" && found !== null;
      if (operator === "eq") return found !== null && String(found) === value;
      return found !== null && String(found) >= value;
    });
    this.filters.push(row => tests.some(test => test(row)));
    return this;
  }
  not(column: string, operator: string, value: null) {
    if (operator !== "is") throw new Error(`fake-postgrest: not.${operator} is not implemented`);
    this.filters.push(row => nil(row[column]) !== value);
    return this;
  }
  order(column: string, options: { ascending?: boolean; nullsFirst?: boolean } = {}) {
    const ascending = options.ascending ?? true;
    this.orders.push({ column, ascending, nullsFirst: options.nullsFirst ?? !ascending });
    return this;
  }
  limit(count: number) { this.max = count; return this; }
  range(from: number, to: number) { this.window = { from, to }; return this; }
  maybeSingle() { this.single = true; return this; }
  insert(row: Row) { this.insertRow = row; return this; }
  update(patch: Row) { this.patch = patch; return this; }

  private run(): Result {
    if (this.insertRow) {
      const row = { id: crypto.randomUUID(), client_id: null, archived_at: null, ...this.insertRow };
      const conflict = this.unique?.(row, this.rows);
      if (conflict) return { data: null, error: { code: "23505", message: `duplicate key value violates unique constraint "${conflict}"` } };
      this.rows.push(row);
      return { data: null, error: null };
    }
    let rows = this.rows.filter(row => this.filters.every(filter => filter(row)));
    if (this.embeds.length && !this.patch) rows = rows.flatMap(row => {
      const joined: Row = { ...row };
      for (const { alias, table, inner } of this.embeds) {
        if (!this.tables?.[table]) continue; // a resource the test did not give as a table keeps its rows as written
        const tests = this.embedFilters.get(alias) ?? [];
        const other = (this.tables?.[table] ?? []).find(item => item.id === row[`${table}_id`] && tests.every(test => test(item))) ?? null;
        if (!other && inner) return [];
        joined[alias] = other;
      }
      return [joined];
    });
    if (this.patch) {
      for (const row of rows) {
        const next = { ...row, ...this.patch };
        const conflict = this.unique?.(next, this.rows.filter(other => other !== row));
        if (conflict) return { data: null, error: { code: "23505", message: `duplicate key value violates unique constraint "${conflict}"` } };
        Object.assign(row, this.patch);
      }
      return { data: null, error: null };
    }
    rows = [...rows].sort((a, b) => {
      for (const { column, ascending, nullsFirst } of this.orders) {
        const x = nil(a[column]) as string | number | null;
        const y = nil(b[column]) as string | number | null;
        if (x === y) continue;
        if (x === null) return nullsFirst ? -1 : 1;
        if (y === null) return nullsFirst ? 1 : -1;
        return (x < y ? -1 : 1) * (ascending ? 1 : -1);
      }
      return 0;
    });
    if (this.window) rows = rows.slice(this.window.from, this.window.to + 1);
    if (this.max !== undefined) rows = rows.slice(0, this.max);
    const total = rows.length;
    if (this.maxRows !== undefined) rows = rows.slice(0, this.maxRows);
    if (this.counted) return { data: this.counted.head ? null : rows, error: null, count: total };
    if (!this.single) return { data: rows, error: null };
    if (rows.length > 1) return { data: null, error: { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned" } };
    return { data: rows[0] ?? null, error: null };
  }

  then<A = Result, B = never>(resolve?: ((value: Result) => A | PromiseLike<A>) | null, reject?: ((reason: unknown) => B | PromiseLike<B>) | null) {
    return Promise.resolve(this.run()).then(resolve, reject);
  }
}

// rpc: clinical_holds (0071) answers the rows of a "clinical_field_hold" table of the test ([] when none).
export function fakePostgrest(tables: Record<string, Row[]>, unique: Record<string, Unique> = {}, options: { maxRows?: number; embeds?: boolean } = {}) {
  return {
    from: (table: string) => new Query((tables[table] ??= []), unique[table], options.maxRows, options.embeds ? tables : undefined),
    rpc: async (fn: string) => fn === "clinical_holds"
      ? { data: (tables.clinical_field_hold ?? []).map(row => ({ patient_id: row.patient_id, field: row.field })), error: null }
      : { data: null, error: { code: "PGRST202", message: `fake: no function ${fn}` } },
  };
}
