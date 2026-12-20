// #9085 · Tabelrammen (ui/dataTable/TableFrame.tsx via TanstackDataTable, #9074/#9329).
//
// Kun synlig adfærd: roller, navne, fokus, tastatur, rul og den målte højde.
// Ingen klassenavne, så prøverne overlever en omskrivning af stylingen
// (filerne ændres i en anden PR, #9476).
//
// jsdom regner ikke layout. Rammen måler bredder (scrollWidth/clientWidth), og
// dem sætter prøverne selv, hvor de betyder noget. jsdom har ingen
// ResizeObserver, så rammen måler kun ved montering.
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, within } from "@testing-library/react";
import { TanstackDataTable, type TasteColumn } from "../../src/components/ui/dataTable/TanstackDataTable.tsx";
import { renderUi } from "./support/render.tsx";
import { setViewport } from "./support/viewport.ts";

interface Rider { id: string; name: string; age: number; value: number }
const RIDERS: Rider[] = [
  { id: "r1", name: "Alba", age: 24, value: 900 },
  { id: "r2", name: "Bruno", age: 31, value: 450 },
  { id: "r3", name: "Cleo", age: 19, value: 1200 },
];

const columns = (): TasteColumn[] => [
  { key: "name", header: "Rider", sortKey: "name", render: (r: Rider) => <a href={`/riders/${r.id}`}>{r.name}</a> },
  { key: "age", header: "Age", sortKey: "age", numeric: true, render: (r: Rider) => <a href={`/riders/${r.id}?tab=age`}>{r.age}</a> },
  { key: "value", header: "Value", sortKey: "value", numeric: true, render: (r: Rider) => r.value },
];

function renderTable(props: Partial<Parameters<typeof TanstackDataTable>[0]> = {}) {
  return renderUi(
    <TanstackDataTable label="Riders" columns={columns()} rows={RIDERS} rowKey={(r: Rider) => r.id} {...props} />,
  );
}

/** Rammens rulleflade: regionen, der bærer tabellens navn. */
const frame = () => screen.getByRole("region", { name: "Riders" });
/** Skinnen er pynt for skærmlæsere (aria-hidden) og findes kun på sin data-markør. */
const rail = () => document.querySelector<HTMLElement>("[data-table-rail]");

/** Lad rammen være bredere end sin flade (tabellen kan rulles vandret). */
function tableWiderThanFrame(scrollWidth: number, clientWidth: number) {
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(function (this: HTMLElement) {
    return this.getAttribute("role") === "region" ? scrollWidth : 0;
  });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
    return this.getAttribute("role") === "region" ? clientWidth : 0;
  });
}

/** Browsere med "single-axis scroll container" (Chrome/Edge 156+) får side-formen. */
function browserSupportsSingleAxis(yes: boolean) {
  vi.spyOn(CSS, "supports").mockImplementation((...args: unknown[]) =>
    yes && String(args[0]).includes("single-axis-scroll-container"));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Tabellen i rammen", () => {
  it("rammen er en navngivet region, der kan nås med tastaturet; tabellen har samme navn", async () => {
    const { user } = renderTable();
    await user.tab();
    expect(frame()).toHaveFocus();
    const table = within(frame()).getByRole("table", { name: "Riders" });
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Rider", "Age", "Value"]);
    expect(within(table).getAllByRole("row")).toHaveLength(4);
  });

  it("skærmlæsere får antal rækker: overskrift + datarækker, og 1 + tom-rækken når listen er tom", () => {
    const { unmount } = renderTable();
    expect(screen.getByRole("table")).toHaveAttribute("aria-rowcount", "4");
    unmount();

    renderTable({ rows: [], empty: <p>No riders match.</p> });
    expect(screen.getByRole("table")).toHaveAttribute("aria-rowcount", "2");
    expect(screen.getByText("No riders match.")).toBeVisible();
  });

  it("sortering: et tryk på en overskrift beder siden sortere, og den aktive kolonne er markeret", async () => {
    const onSort = vi.fn();
    const { user } = renderTable({ sort: "value", sortDir: "desc", onSort });
    const [rider, , value] = screen.getAllByRole("columnheader");
    expect(value).toHaveAttribute("aria-sort", "descending");
    expect(rider).not.toHaveAttribute("aria-sort"); // kun den aktive kolonne bærer aria-sort

    await user.click(within(rider).getByRole("button"));
    expect(onSort).toHaveBeenCalledWith("name");
  });

  it("kolonner valgt fra i kolonnevælgeren vises ikke", () => {
    renderTable({ hiddenColumns: ["age"] });
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Rider", "Value"]);
    expect(screen.queryByText("31")).not.toBeInTheDocument();
  });

  it("pil op/ned flytter fokus i samme kolonne; Home/End til første/sidste række", async () => {
    const { user } = renderTable();
    screen.getByRole("link", { name: "24" }).focus();

    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("link", { name: "31" })).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("link", { name: "19" })).toHaveFocus();
    await user.keyboard("{ArrowDown}"); // sidste række: bliver stående
    expect(screen.getByRole("link", { name: "19" })).toHaveFocus();
    await user.keyboard("{Home}");
    expect(screen.getByRole("link", { name: "24" })).toHaveFocus();
    await user.keyboard("{End}");
    expect(screen.getByRole("link", { name: "19" })).toHaveFocus();
    await user.keyboard("{ArrowUp}");
    expect(screen.getByRole("link", { name: "31" })).toHaveFocus();
  });
});

describe("Rammens form", () => {
  it("uden single-axis (Safari, Firefox), høj skærm: rammen er en boks med en loftshøjde, der kan rulle", () => {
    browserSupportsSingleAxis(false);
    setViewport({ width: 1280, height: 900 });
    renderTable();
    expect(frame().style.maxHeight).toMatch(/^max\(240px, calc\(100dvh - \d+px - var\(--cz-mobile-nav-offset, 0px\)\)\)$/);
    expect(rail()).toBeNull();
  });

  it("uden single-axis, lav skærm (telefon på tværs): ingen loftshøjde, siden ruller", () => {
    browserSupportsSingleAxis(false);
    setViewport({ width: 900, height: 420 });
    renderTable();
    expect(frame().style.maxHeight).toBe("");
  });

  it("med single-axis og en tabel der er bredere end rammen: en skinne i tabellens bredde under tabellen", () => {
    browserSupportsSingleAxis(true);
    tableWiderThanFrame(1400, 800);
    renderTable();

    const track = rail();
    expect(track).not.toBeNull();
    expect(track).toHaveAttribute("aria-hidden", "true");
    expect(track).toHaveAttribute("tabindex", "-1");
    expect((track!.firstElementChild as HTMLElement).style.width).toBe("1400px");
    expect(frame().style.maxHeight).toBe("");
  });

  it("med single-axis, men tabellen passer: ingen skinne", () => {
    browserSupportsSingleAxis(true);
    tableWiderThanFrame(800, 800);
    renderTable();
    expect(rail()).toBeNull();
  });

  it("skinnen og tabellen ruller i takt begge veje", () => {
    browserSupportsSingleAxis(true);
    tableWiderThanFrame(1400, 800);
    renderTable();
    const table = frame();
    const track = rail()!;

    table.scrollLeft = 250;
    fireEvent.scroll(table);
    expect(track.scrollLeft).toBe(250);
    // Browseren sender et scroll-event for den flytning, rammen selv lavede (ekkoet).
    fireEvent.scroll(track);
    expect(table.scrollLeft).toBe(250);

    track.scrollLeft = 90;
    fireEvent.scroll(track);
    expect(table.scrollLeft).toBe(90);
  });
});
