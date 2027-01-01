import assert from "node:assert/strict";
import test from "node:test";
import { groupsTableSections, sortGroupsRows, type GroupsTableRow } from "./groupsTableModel.ts";
import { buildLibrary } from "./programR5Model.ts";

const rider = (id: string, firstname: string, lastname: string, type = "sprinter") =>
  ({ id, firstname, lastname, name: `${firstname} ${lastname}`, nation: "dk", type });
const riders = [
  rider("a", "Aron", "Bizimana", "brostensrytter"), rider("b", "Axel", "Baron"), rider("c", "Kobe", "Brughmans"),
  rider("d", "Jan", "Kučera", "tt"), rider("e", "Gijs", "Brughmans"),
];
const library = (groups: Parameters<typeof buildLibrary>[0]["groups"]) => buildLibrary({
  catalog: [], groups, riders, ownPlanIds: new Set(["a", "d"]), assigned: { a: "cobbles_rider", d: "time_trial" },
});
const fixed = (id: string) => id === "c";

test("uden grupper: ét afsnit med alle ryttere og det, de faktisk kører", () => {
  const sections = groupsTableSections(library([]), riders, fixed);
  assert.equal(sections.length, 1);
  assert.equal(sections[0].groupId, null);
  assert.deepEqual(Object.fromEntries(sections[0].rows.map((r) => [r.id, r.plan])),
    { a: "own", d: "own", b: "assistant", c: "fixed", e: "assistant" });
});

test("med grupper: grupperne først, rytterne uden gruppe sidst, og ingen rytter mangler eller står to gange", () => {
  const group = (id: string, members: { riderId: string; followsGroup: boolean }[]) =>
    ({ id, name: id, programKey: null, members }) as unknown as Parameters<typeof buildLibrary>[0]["groups"][number];
  const sections = groupsTableSections(library([
    group("g1", [{ riderId: "d", followsGroup: false }, { riderId: "c", followsGroup: true }]), group("g2", []),
  ]), riders, fixed);
  assert.deepEqual(sections.map((s) => s.groupId), ["g1", "g2", null]);
  assert.deepEqual(sections[0].rows.map((r) => [r.id, r.plan, r.programKey]), [["d", "own", "time_trial"], ["c", "follows", null]]);
  assert.equal(sections[1].rows.length, 0);
  assert.deepEqual(sections.flatMap((s) => s.rows.map((r) => r.id)).sort(), ["a", "b", "c", "d", "e"]);
});

test("er alle i en gruppe, vises 'uden gruppe' ikke", () => {
  const all = { id: "g", name: "g", programKey: null, members: riders.map((r) => ({ riderId: r.id, followsGroup: true })) };
  const sections = groupsTableSections(library([all as unknown as Parameters<typeof buildLibrary>[0]["groups"][number]]), riders, fixed);
  assert.deepEqual(sections.map((s) => s.groupId), ["g"]);
});

test("sortering: efternavn og så fornavn; ens værdier står efter navn i begge retninger", () => {
  const rows = groupsTableSections(library([]), riders, fixed)[0].rows;
  const text = { type: (r: GroupsTableRow) => r.type ?? "", program: (r: GroupsTableRow) => r.plan };
  const ids = (sort: "name" | "type" | "program", dir: "asc" | "desc") => sortGroupsRows(rows, sort, dir, text, "da").map((r) => r.id).join("");
  assert.equal(ids("name", "asc"), "baecd");
  assert.equal(ids("name", "desc"), "dceab");
  assert.equal(ids("type", "asc"), "abecd");
  assert.equal(ids("type", "desc"), "dbeca");
  assert.equal(ids("program", "asc"), "becad");
});
