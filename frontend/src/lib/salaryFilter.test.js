import { test } from "node:test";
import assert from "node:assert/strict";
import { SALARY_RATE_PRODUCTION } from "./marketValues.js";
import { buildSalaryFilterOr } from "./salaryFilter.js";

// #1827: løn-filteret skal ramme den VISTE løn (frossen ELLER estimat), så free
// agents (salary == NULL i prod for ~785/793) ikke længere droppes stille af et
// rå `salary.lte`-filter. buildSalaryFilterOr bygger den PostgREST-or-streng der
// OR'er en frossen-løn-gren og en estimat-gren (market_value-interval).

test("buildSalaryFilterOr — intet løn-filter → null", () => {
  assert.equal(buildSalaryFilterOr({}), null);
  assert.equal(buildSalaryFilterOr({ min_salary: "", max_salary: "" }), null);
});

test("buildSalaryFilterOr — kun max_salary: estimat-grenen tillader NULL-løn via market_value", () => {
  // #3989: value-bound = round(5000 / SALARY_RATE_PRODUCTION)
  const bound = Math.round(5000 / SALARY_RATE_PRODUCTION);
  const or = buildSalaryFilterOr({ max_salary: "5000" });
  assert.equal(
    or,
    `and(salary.not.is.null,salary.lte.5000),and(salary.is.null,current_production_value.lte.${bound})`,
  );
  // Den kritiske rettelse: en gren matcher EKSPLICIT salary.is.null (free agents),
  // som det gamle `salary.lte`-filter ekskluderede.
  assert.ok(or.includes("salary.is.null"));
});

test("buildSalaryFilterOr — kun min_salary", () => {
  const or = buildSalaryFilterOr({ min_salary: "1000" });
  const bound = Math.round(1000 / SALARY_RATE_PRODUCTION);
  assert.equal(
    or,
    `and(salary.not.is.null,salary.gte.1000),and(salary.is.null,current_production_value.gte.${bound})`,
  );
});

test("buildSalaryFilterOr — tosidet interval AND'er begge grænser i hver gren", () => {
  const lo = Math.round(1000 / SALARY_RATE_PRODUCTION);
  const hi = Math.round(5000 / SALARY_RATE_PRODUCTION);
  const or = buildSalaryFilterOr({ min_salary: "1000", max_salary: "5000" });
  assert.equal(
    or,
    "and(salary.not.is.null,salary.gte.1000,salary.lte.5000)," +
      `and(salary.is.null,current_production_value.gte.${lo},current_production_value.lte.${hi})`,
  );
});

test("buildSalaryFilterOr — frossen-grenen kræver salary.not.is.null (matcher kun rigtige kontrakter)", () => {
  const or = buildSalaryFilterOr({ max_salary: "100" });
  assert.ok(or.startsWith("and(salary.not.is.null,"));
});

test("med kendt sæson hører en udløbet kontrakt uden hold til skønnet, ikke til den gemte løn", () => {
  const bound = Math.round(5000 / SALARY_RATE_PRODUCTION);
  assert.equal(buildSalaryFilterOr({ max_salary: "5000" }, 6),
    "and(salary.not.is.null,or(team_id.not.is.null,contract_end_season.gte.6),salary.lte.5000)," +
    "and(or(salary.is.null,and(team_id.is.null,or(contract_end_season.is.null,contract_end_season.lt.6)))," +
    `current_production_value.lte.${bound})`);
});
