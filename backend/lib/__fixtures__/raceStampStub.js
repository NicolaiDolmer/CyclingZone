import assert from "node:assert/strict";

/** Et races-bord i hukommelsen med ét startstempel: raekken og hvad der blev skrevet. */
export function racesStub(column, { stamp = null, stagesCompleted = 0, missingColumn = false, readError = null } = {}) {
  const row = { [column]: stamp, stages_completed: stagesCompleted };
  const writes = [];
  return {
    row,
    writes,
    from(table) {
      assert.equal(table, "races");
      const read = async () => {
        if (missingColumn) return { data: null, error: { code: "42703", message: `column races.${column} does not exist` } };
        return readError ? { data: null, error: readError } : { data: { ...row }, error: null };
      };
      return {
        select: () => ({ eq: () => ({ maybeSingle: read }) }),
        update: (patch) => {
          const chain = {
            eq: () => chain,
            is: () => chain,
            then: (resolve) => {
              writes.push(patch);
              if (row[column] === null && row.stages_completed === 0) Object.assign(row, patch);
              resolve({ error: null });
            },
          };
          return chain;
        },
      };
    },
  };
}
