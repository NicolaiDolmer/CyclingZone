// #9447 · Landefeltet: Enter og "Udført" (telefonen fjerner kun fokus) vælger det ene fund.
import { useState } from "react";
import { expect, it } from "vitest";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import SearchSelect from "../../src/components/ui/SearchSelect.tsx";

const OPTIONS = [
  { value: "", label: "Alle lande" },
  { value: "ci", label: "C\u00f4te d\u2019Ivoire" },
  { value: "dk", label: "Danmark" },
  { value: "ne", label: "Niger" },
  { value: "ng", label: "Nigeria" },
];

function setup() {
  const picked: string[] = [];
  function Field() {
    const [value, setValue] = useState("");
    const pick = (next: string) => {
      picked.push(next);
      setValue(next);
    };
    return <SearchSelect value={value} options={OPTIONS} onChange={pick} ariaLabel="Land" emptyLabel="Ingen" locale="da" />;
  }
  render(<Field />);
  const field = screen.getByRole<HTMLInputElement>("combobox");
  const type = async (keys: string) => {
    const user = userEvent.setup();
    await user.click(field);
    await user.clear(field);
    await user.keyboard(keys);
  };
  return { field, picked, type, done: () => act(async () => field.blur()) };
}

it("vælger ikke, mens man stadig skriver", async () => {
  const { field, picked, type } = setup();
  await type("danma");
  expect(field.value).toBe("danma");
  expect(picked).toEqual([]);
});

it.each([["danm", "dk"], ["cote d'iv", "ci"], ["niger", "ne"]])("%s vælges med Enter og med Udført", async (text, code) => {
  const enter = setup();
  await enter.type(`${text}{Enter}`);
  expect(enter.picked).toEqual([code]);
  document.body.replaceChildren();

  const done = setup();
  await done.type(text);
  await done.done();
  expect(done.picked).toEqual([code]);
});

it("gætter ikke, når flere passer, og Escape fortryder", async () => {
  const { field, picked, type, done } = setup();
  await type("nig");
  await done();
  await type("danm{Escape}");
  await done();
  expect(picked).toEqual([]);
  expect(field.value).toBe("Alle lande");
});

it("pilene går forud for fundet: Enter vælger den fremhævede, Udført gætter ikke", async () => {
  const { picked, type, done } = setup();
  await type("niger{ArrowDown}");
  await done();
  expect(picked).toEqual([]);
  await type("niger{ArrowDown}{Enter}");
  expect(picked).toEqual(["ng"]);
});
