// #9447 · Saelgers laaste salg under saldoen (#6181): en linje maa aldrig vise et gammelt
// beloeb efter et skift af konto eller saldo, heller ikke naar loginopslaget er forsinket.
// Kontrol af 5179e7ba: (1) A -> ukendt saldo -> A, og (2) en ny montering paa A, efter et
// opslag for B er gennemfoert. Begge skal vise "ukendt", til et nyt svar for A er kommet.
// #6181 bevares: en fejl inden for samme overgang beholder det sidst kendte beloeb, og
// (kontrol af cf788de4) en ny linje paa A maa aldrig goere en eksisterende A-linje ukendt.
// Kontrol af 2577c811: saldoskiftet udledes af den faelles, bekraeftede saldo (useDataScope),
// ikke af den linje, der tilfaeldigvis renderes sidst. En skjult B-visning (fx menuen i
// sidepanelet med en aeldre saldo) maa derfor aldrig goere en ny A-linje ukendt.
// Kontrol af 1b846040: bliver den faelles saldo B i samme render, som en ny A-linje monteres,
// maa A-linjen aldrig vise A's gamle beloeb, heller ikke efter et fejlet opslag.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, screen } from "@testing-library/react";
import { renderUi } from "./support/render.tsx";

type Waiter = () => void;
const auth = vi.hoisted(() => ({ hold: false, waiting: [] as Array<() => void> }));
const api = vi.hoisted(() => ({ total: 0, fail: false, calls: 0 }));
/** Den faelles, bekraeftede holdlaesning (#8357); proeven styrer saldoen. */
const shared = vi.hoisted(() => ({ balance: null as number | null }));

vi.mock("../../src/data/useDataScope.ts", () => ({
  useDataScope: () => ({
    scope: { viewerId: shared.balance === null ? null : "user-1" },
    team: shared.balance === null ? null : { balance: shared.balance },
    ready: shared.balance !== null,
    teamRefreshing: false,
    error: null,
  }),
}));

vi.mock("../../src/lib/supabase.ts", async (original) => {
  const real = await original<Record<string, unknown>>();
  const session = { access_token: "t", user: { id: "user-1" } };
  const getSession = async () => {
    if (auth.hold) await new Promise<void>((resolve) => { auth.waiting.push(resolve); });
    return { data: { session }, error: null };
  };
  return {
    ...real,
    supabase: { auth: { getSession, onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) } },
    authHeaders: async () => ({ Authorization: "Bearer t" }),
  };
});

vi.mock("../../src/lib/apiFetch.ts", () => ({
  apiFetch: async () => {
    api.calls += 1;
    if (api.fail) return { ok: false, status: 500, data: null };
    const sales = api.total > 0
      ? [{ id: "e1", dealType: "transfer", riders: [], race: null, endsAt: null, daysLeft: 2, amount: api.total }]
      : [];
    return { ok: true, status: 200, data: { sales } };
  },
}));

/** Loginopslaget svarer foerst, naar proeven siger til. */
function holdLogin(): void { auth.hold = true; }
async function releaseLogin(): Promise<void> {
  auth.hold = false;
  const waiting: Waiter[] = auth.waiting.splice(0);
  await act(async () => { for (const resolve of waiting) resolve(); });
}
/** Lad alle ventende svar lande. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}

async function load() {
  const { useLockedSalesStatus } = await import("../../src/components/finance/LockedSaleEscrows.tsx");
  function Line({ id, balance }: { id: string; balance: number | null }) {
    const { data, known } = useLockedSalesStatus(balance);
    return <p data-testid={id}>{known ? String(data.total) : "unknown"}</p>;
  }
  function Screen({ menu, dashboard, extra = [] }: {
    menu: number | null; dashboard?: number | null; extra?: Array<[string, number | null]>;
  }) {
    return (
      <>
        <Line id="menu" balance={menu} />
        {dashboard !== undefined ? <Line id="dashboard" balance={dashboard} /> : null}
        {extra.map(([id, balance]) => <Line key={id} id={id} balance={balance} />)}
      </>
    );
  }
  return Screen;
}

beforeEach(() => {
  vi.resetModules();
  auth.hold = false;
  auth.waiting.length = 0;
  api.total = 0;
  api.fail = false;
  api.calls = 0;
  shared.balance = 500000;
});

describe("Laaste salg: et skift viser aldrig det gamle beloeb (forsinket loginopslag)", () => {
  it("A -> ukendt saldo -> A: ukendt, til det nye svar for A er kommet; en fejl derefter beholder det", async () => {
    const Screen = await load();
    api.total = 75000;
    const view = renderUi(<Screen menu={500000} />);
    await settle();
    expect(screen.getByTestId("menu")).toHaveTextContent("75000");

    holdLogin();
    api.total = 30000;
    view.rerender(<Screen menu={null} />);
    expect(screen.getByTestId("menu")).toHaveTextContent("unknown");
    view.rerender(<Screen menu={500000} />);
    await settle();
    expect(screen.getByTestId("menu"), "A's gamle 75000 maa ikke vises igen").toHaveTextContent("unknown");

    await releaseLogin();
    await settle();
    expect(screen.getByTestId("menu")).toHaveTextContent("30000");

    // #6181: en fejl inden for samme overgang beholder det sidst kendte beloeb.
    api.fail = true;
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await settle();
    expect(screen.getByTestId("menu")).toHaveTextContent("30000");
  });

  it("ny montering paa A efter et gennemfoert opslag for B: ukendt, til det nye svar for A er kommet", async () => {
    const Screen = await load();
    api.total = 75000;
    const view = renderUi(<Screen menu={500000} dashboard={500000} />);
    await settle();
    expect(screen.getByTestId("dashboard")).toHaveTextContent("75000");

    // Dashboardet lukkes; den faelles saldo og menuen gaar til B, og opslaget for B gennemfoeres.
    api.total = 10000;
    shared.balance = 425000;
    view.rerender(<Screen menu={425000} />);
    await settle();
    expect(screen.getByTestId("menu")).toHaveTextContent("10000");

    // En ny linje monteres paa A (fx dashboardet med en aeldre saldo), mens loginopslaget venter.
    holdLogin();
    api.total = 20000;
    view.rerender(<Screen menu={425000} dashboard={500000} />);
    await settle();
    expect(screen.getByTestId("dashboard"), "A's gamle 75000 maa ikke vises").toHaveTextContent("unknown");
    expect(screen.getByTestId("menu"), "B's svar er uroert").toHaveTextContent("10000");

    await releaseLogin();
    await settle();
    expect(screen.getByTestId("dashboard")).toHaveTextContent("20000");
  });

  it("en ny montering paa samme noegle starter med det kendte svar (siden hopper ikke)", async () => {
    const Screen = await load();
    api.total = 75000;
    const view = renderUi(<Screen menu={500000} />);
    await settle();
    holdLogin();
    view.rerender(<Screen menu={500000} dashboard={500000} />);
    expect(screen.getByTestId("dashboard")).toHaveTextContent("75000");
    await releaseLogin();
    await settle();
    expect(screen.getByTestId("dashboard")).toHaveTextContent("75000");
  });
  it("A og B aktive, ny A-linje og et fejlet opslag: begge A-linjer viser det kendte beloeb (#6181)", async () => {
    const Screen = await load();
    api.total = 75000;
    const view = renderUi(<Screen menu={500000} />);
    await settle();
    expect(screen.getByTestId("menu")).toHaveTextContent("75000");

    // En linje paa B (en visning med en anden saldo end den bekraeftede A) er aktiv samtidig.
    api.total = 10000;
    view.rerender(<Screen menu={500000} extra={[["lineB", 425000]]} />);
    await settle();
    expect(screen.getByTestId("lineB")).toHaveTextContent("10000");
    expect(screen.getByTestId("menu")).toHaveTextContent("75000");

    // En ny A-linje monteres, mens loginopslaget venter; opslaget fejler bagefter.
    holdLogin();
    api.fail = true;
    view.rerender(<Screen menu={500000} extra={[["lineB", 425000], ["newA", 500000]]} />);
    expect(screen.getByTestId("newA"), "den bekraeftede saldo er stadig A").toHaveTextContent("75000");
    await settle();
    expect(screen.getByTestId("menu"), "den eksisterende A-linje er uroert").toHaveTextContent("75000");

    await releaseLogin();
    await settle();
    expect(screen.getByTestId("menu"), "fejlen fjerner ikke det kendte beloeb").toHaveTextContent("75000");
    expect(screen.getByTestId("newA"), "fejlen fjerner ikke det kendte beloeb").toHaveTextContent("75000");
    expect(screen.getByTestId("lineB")).toHaveTextContent("10000");

    // Naeste gyldige svar gaar til begge A-linjer.
    api.fail = false;
    api.total = 20000;
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await settle();
    expect(screen.getByTestId("newA")).toHaveTextContent("20000");
    expect(screen.getByTestId("menu")).toHaveTextContent("20000");
  });

  it("kontrol af 2577c811: en skjult B-visning renderet efter A goer ikke en ny A-linje ukendt efter en netvaerksfejl", async () => {
    const Screen = await load();
    api.total = 75000;
    // Menuen (A, bekraeftet) og en skjult visning med en aeldre saldo (B) renderes samtidig;
    // B renderes sidst.
    const view = renderUi(<Screen menu={500000} extra={[["hiddenB", 425000]]} />);
    await settle();
    expect(screen.getByTestId("menu")).toHaveTextContent("75000");
    expect(screen.getByTestId("hiddenB")).toHaveTextContent("75000");

    // B-visningen renderes igen (fx en ny render af sidepanelet), og en ny A-linje monteres,
    // mens netvaerket fejler.
    holdLogin();
    api.fail = true;
    view.rerender(<Screen menu={500000} extra={[["hiddenB", 425000], ["newA", 500000]]} />);
    expect(screen.getByTestId("newA"), "den bekraeftede saldo er A, ikke B").toHaveTextContent("75000");
    await releaseLogin();
    await settle();
    expect(screen.getByTestId("newA"), "efter netvaerksfejlen staar A-linjen ikke tom").toHaveTextContent("75000");
    expect(screen.getByTestId("menu")).toHaveTextContent("75000");
  });

  it("kontrol af 1b846040: den faelles saldo bliver B i samme render, som en ny A-linje monteres", async () => {
    const Screen = await load();
    api.total = 75000;
    const view = renderUi(<Screen menu={500000} />);
    await settle();
    expect(screen.getByTestId("menu")).toHaveTextContent("75000");

    // Den faelles saldo er nu bekraeftet som B; i samme render monteres en linje med A.
    holdLogin();
    api.fail = true;
    shared.balance = 425000;
    view.rerender(<Screen menu={500000} extra={[["newA", 500000]]} />);
    expect(screen.getByTestId("newA"), "A's gamle 75000 maa ikke vises under B").toHaveTextContent("unknown");
    await releaseLogin();
    await settle();
    expect(screen.getByTestId("newA"), "heller ikke efter et fejlet opslag").toHaveTextContent("unknown");

    // En ny besked henter altid friskt (fokus inden for delevinduet genbruger det fejlede kald, B1).
    api.fail = false;
    api.total = 20000;
    await act(async () => { window.dispatchEvent(new Event("cz:locked-sales-refresh")); });
    await settle();
    expect(screen.getByTestId("newA")).toHaveTextContent("20000");
  });
});
