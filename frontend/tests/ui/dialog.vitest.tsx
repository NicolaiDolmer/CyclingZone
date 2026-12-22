// #9085 · Dialogen (ui/Modal.jsx, #1073, på React Aria siden #8737): navn til
// skærmlæsere, fokus ind og tilbage, fokusfælde, Escape og baggrund lukker,
// siden bag er inaktiv og ruller ikke, vindue i vindue, og de håndbyggede
// vinduer (hooks/useModalA11y.js) kan stadig ligge ovenpå.
import { useState, type ComponentType, type ReactNode, type RefObject } from "react";
import { describe, expect, it, vi } from "vitest";
import { act, screen, waitFor } from "@testing-library/react";
import { createPortal } from "react-dom";
import { Modal } from "./support/kit.ts";
import { useModalA11y } from "../../src/hooks/useModalA11y.js";
import { Dialog } from "../../src/components/ui/overlay/Dialog.tsx";
import SearchSelect from "../../src/components/ui/SearchSelect.tsx";
import OverbidToastJs from "../../src/components/OverbidToast.jsx";
import { renderUi } from "./support/render.tsx";

function Harness({ withFooter = true }: { withFooter?: boolean }) {
  const [open, setOpen] = useState(false);
  const [closed, setClosed] = useState(0);
  const close = () => { setOpen(false); setClosed((n) => n + 1); };
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Open dialog</button>
      <span data-testid="closed">{closed}</span>
      <Modal
        open={open}
        onClose={close}
        title="Sell rider"
        description="The rider leaves your squad."
        closeLabel="Close"
        footer={withFooter ? <><button type="button">Cancel</button><button type="button">Confirm</button></> : undefined}
      >
        <label>Price <input name="price" /></label>
      </Modal>
    </>
  );
}

async function openDialog() {
  const view = renderUi(<Harness />);
  const opener = screen.getByRole("button", { name: "Open dialog" });
  await view.user.click(opener);
  return { ...view, opener, dialog: screen.getByRole("dialog") };
}

describe("Modal", () => {
  it("lukket: intet i dokumentet", () => {
    renderUi(<Harness />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("åben: en modal dialog, navngivet af titlen", async () => {
    const { dialog } = await openDialog();
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAccessibleName("Sell rider");
    expect(dialog).toHaveTextContent("The rider leaves your squad.");
  });

  it("fokus flytter ind i dialogen ved åbning og tilbage til knappen ved lukning", async () => {
    const { user, opener, dialog } = await openDialog();
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Close" }));

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(document.activeElement).toBe(opener);
  });

  it("Tab og Shift+Tab bliver i dialogen (fokusfælde)", async () => {
    const { user, dialog } = await openDialog();
    const close = screen.getByRole("button", { name: "Close" });
    const confirm = screen.getByRole("button", { name: "Confirm" });

    await user.tab(); // pris
    await user.tab(); // Cancel
    await user.tab(); // Confirm
    expect(document.activeElement).toBe(confirm);
    await user.tab(); // rundt til første
    expect(document.activeElement).toBe(close);
    await user.tab({ shift: true }); // baglæns rundt til sidste
    expect(document.activeElement).toBe(confirm);
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
  });

  it("Escape, lukkeknappen og baggrunden lukker hver især", async () => {
    const { user } = await openDialog();
    await user.keyboard("{Escape}");
    expect(screen.getByTestId("closed")).toHaveTextContent("1");

    await user.click(screen.getByRole("button", { name: "Open dialog" }));
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.getByTestId("closed")).toHaveTextContent("2");

    await user.click(screen.getByRole("button", { name: "Open dialog" }));
    const backdrop = screen.getByRole("dialog").previousElementSibling as HTMLElement;
    await user.click(backdrop);
    expect(screen.getByTestId("closed")).toHaveTextContent("3");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("et klik inde i dialogen lukker den ikke", async () => {
    const { user } = await openDialog();
    await user.click(screen.getByRole("textbox", { name: "Price" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByTestId("closed")).toHaveTextContent("0");
  });

  it("siden bag ruller ikke, mens dialogen er åben, og kan rulle igen bagefter", async () => {
    const root = document.documentElement;
    root.style.overflow = "auto";
    const { user } = await openDialog();
    expect(root.style.overflow).toBe("hidden");
    await user.keyboard("{Escape}");
    expect(root.style.overflow).toBe("auto");
    root.style.overflow = "";
  });

  it("siden bag er inaktiv, mens dialogen er åben, og aktiv igen bagefter", async () => {
    const { user, opener, dialog } = await openDialog();
    const behind = () => opener.closest("[inert], [aria-hidden=true]");
    expect(behind()).not.toBeNull();
    expect(dialog.closest("[inert], [aria-hidden=true]")).toBeNull();
    const backdrop = dialog.previousElementSibling as HTMLElement;
    expect(backdrop.closest("[inert]")).toBeNull();
    await user.keyboard("{Escape}");
    expect(behind()).toBeNull();
  });

  it("Escape virker også, når fokus er faldet til siden", async () => {
    const { user } = await openDialog();
    (document.activeElement as HTMLElement).blur();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByTestId("closed")).toHaveTextContent("1");
  });
});

function Nested() {
  const [outer, setOuter] = useState(false);
  const [inner, setInner] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOuter(true)}>Open outer</button>
      <Modal open={outer} onClose={() => setOuter(false)} title="Outer" closeLabel="Close outer">
        <button type="button" onClick={() => setInner(true)}>Open inner</button>
        <Modal open={inner} onClose={() => setInner(false)} title="Inner" closeLabel="Close inner">
          <button type="button">Inner action</button>
        </Modal>
      </Modal>
    </>
  );
}

describe("Modal i Modal", () => {
  it("Escape lukker kun det øverste, og fokus går et trin tilbage ad gangen", async () => {
    const { user } = renderUi(<Nested />);
    const opener = screen.getByRole("button", { name: "Open outer" });
    await user.click(opener);
    const innerOpener = screen.getByRole("button", { name: "Open inner" });
    await user.click(innerOpener);

    const inner = screen.getByRole("dialog", { name: "Inner" });
    expect(inner).toContainElement(document.activeElement as HTMLElement);
    for (let i = 0; i < 3; i++) {
      await user.tab();
      expect(inner).toContainElement(document.activeElement as HTMLElement);
    }

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Inner" })).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Outer" })).toBeInTheDocument();
    expect(document.activeElement).toBe(innerOpener);

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(document.activeElement).toBe(opener);
  });

  it("tryk på det øverste mørke lag lukker kun det øverste", async () => {
    const { user } = renderUi(<Nested />);
    await user.click(screen.getByRole("button", { name: "Open outer" }));
    await user.click(screen.getByRole("button", { name: "Open inner" }));
    await user.click(screen.getByRole("dialog", { name: "Inner" }).previousElementSibling as HTMLElement);
    expect(screen.queryByRole("dialog", { name: "Inner" })).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Outer" })).toBeInTheDocument();
  });
});

/** Et håndbygget vindue, som rytterkortet og højreklik-menuen: egen portal + useModalA11y. */
function HandBuilt({ onClose }: { onClose: () => void }) {
  const ref = useModalA11y(onClose, true);
  return createPortal(
    <div>
      <div ref={ref} role="dialog" aria-modal="true" aria-label="Rider card" tabIndex={-1}>
        <button type="button">Card action</button>
      </div>
    </div>,
    document.body,
  );
}

function OnTop() {
  const [open, setOpen] = useState(false);
  const [card, setCard] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Open shared</button>
      <Modal open={open} onClose={() => setOpen(false)} title="Shared" closeLabel="Close shared">
        <button type="button" onClick={() => setCard(true)}>Show card</button>
        {card && <HandBuilt onClose={() => setCard(false)} />}
      </Modal>
    </>
  );
}

describe("håndbygget vindue oven på Modal", () => {
  it("kan bruges, lukkes alene med Escape og giver fokus tilbage", async () => {
    const { user } = renderUi(<OnTop />);
    await user.click(screen.getByRole("button", { name: "Open shared" }));
    const show = screen.getByRole("button", { name: "Show card" });
    await user.click(show);

    const action = screen.getByRole("button", { name: "Card action" });
    expect(action.closest("[inert], [aria-hidden=true]")).toBeNull();
    expect(document.activeElement).toBe(action);

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Rider card" })).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Shared" })).toBeInTheDocument();
    expect(document.activeElement).toBe(show);

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

function Variants({ onClose, toast }: { onClose?: () => void; toast?: boolean }) {
  return (
    <>
      {toast && <div className="z-toast"><button type="button">Toast action</button></div>}
      <Modal open onClose={onClose} title="Variant">
        <button type="button">Plain</button>
        <button type="button" autoFocus>Keep</button>
      </Modal>
    </>
  );
}

describe("Modal, særlige tilfælde", () => {
  it("uden onClose: hverken Escape eller tryk udenfor lukker", async () => {
    const { user } = renderUi(<Variants />);
    const dialog = screen.getByRole("dialog");
    await user.keyboard("{Escape}");
    await user.click(dialog.previousElementSibling as HTMLElement);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Close" })).not.toBeInTheDocument();
  });

  it("autoFocus i vinduet beholder fokus", () => {
    renderUi(<Variants onClose={() => {}} />);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Keep" }));
  });

  it("Escape fra et banner over vinduet lukker vinduet", async () => {
    let closed = 0;
    const { user } = renderUi(<Variants onClose={() => { closed++; }} toast />);
    screen.getByText("Toast action").focus();
    await user.keyboard("{Escape}");
    expect(closed).toBe(1);
  });

  it("tilbage-gestus virker igen, når kalderen har afvist at lukke", () => {
    const watchers: { onclose: (() => void) | null }[] = [];
    vi.stubGlobal("CloseWatcher", class {
      onclose: (() => void) | null = null;
      constructor() { watchers.push(this); }
      destroy() { this.onclose = null; }
    });
    let asked = 0;
    renderUi(<Variants onClose={() => { asked++; }} />);
    act(() => watchers.at(-1)?.onclose?.());
    act(() => watchers.at(-1)?.onclose?.());
    expect(asked).toBe(2);
    vi.unstubAllGlobals();
  });

  it("z-toast-laget bag vinduet kan stadig bruges", () => {
    renderUi(<Variants onClose={() => {}} toast />);
    const action = screen.getByText("Toast action");
    expect(action.closest("[inert], [aria-hidden=true]")).toBeNull();
  });
});

interface OverbidToastProps { toasts: { id: string; riderName: string; amount: number }[]; onDismiss: (id: string) => void }
const OverbidToast = OverbidToastJs as unknown as ComponentType<OverbidToastProps>;

/** Auktionssiden: man bliver overbudt, mens et vindue er åbent. */
function OutbidWhileOpen({ kit = false }: { kit?: boolean }) {
  const [open, setOpen] = useState(true);
  const [toasts, setToasts] = useState<OverbidToastProps["toasts"]>([]);
  const outbid = () => setToasts([{ id: "a", riderName: "Test Rider", amount: 1000 }]);
  const body = <button type="button" onClick={outbid}>Get outbid</button>;
  return (
    <>
      <p>Page behind</p>
      <OverbidToast toasts={toasts} onDismiss={() => setToasts([])} />
      {kit
        ? <Dialog isOpen={open} onOpenChange={setOpen} title="Bid">{body}</Dialog>
        : <Modal open={open} onClose={() => setOpen(false)} title="Bid">{body}</Modal>}
    </>
  );
}

describe("besked, der dukker op, mens et vindue er åbent", () => {
  it.each([["Modal", false], ["Dialog", true]])("%s: beskeden kan lukkes, og vinduet bliver stående", async (_name, kit) => {
    const { user } = renderUi(<OutbidWhileOpen kit={kit} />);
    await user.click(screen.getByRole("button", { name: "Get outbid" }));
    const toast = screen.getByTestId("overbid-toast-stack");
    // Lad React Arias egen overvågning af nye elementer køre færdig.
    await act(async () => { await Promise.resolve(); });
    expect(toast.closest("[inert], [aria-hidden=true]")).toBeNull();
    expect(screen.getByText("Page behind").closest("[inert], [aria-hidden=true]")).not.toBeNull();

    await user.click(toast.querySelector("button") as HTMLElement);
    expect(screen.queryByTestId("overbid-toast-stack")).not.toBeInTheDocument();
    const dialog = screen.getByRole("dialog", { name: "Bid" });
    await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement));
  });
});

function HandBuiltWindow({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const ref = useModalA11y(onClose, true) as RefObject<HTMLDivElement | null>;
  return <div ref={ref} tabIndex={-1} role="dialog" aria-label="Filters">{children}</div>;
}

/** Et vindue med en søgbar liste. Vinduet kan være af alle tre slags. */
function WindowWithSearch({ kind }: { kind: "hook" | "Modal" | "Dialog" }) {
  const [open, setOpen] = useState(true);
  const close = () => setOpen(false);
  const list = (
    <SearchSelect
      value="dk"
      options={[{ value: "", label: "All countries" }, { value: "dk", label: "Denmark" }]}
      onChange={() => {}}
      ariaLabel="Country"
      emptyLabel="No match"
      locale="en"
      variant="field"
    />
  );
  if (kind === "hook") return open ? <HandBuiltWindow onClose={close}>{list}</HandBuiltWindow> : null;
  return kind === "Modal"
    ? <Modal open={open} onClose={close} title="Filters">{list}</Modal>
    : <Dialog isOpen={open} onOpenChange={setOpen} title="Filters">{list}</Dialog>;
}

describe("søgbar liste i et vindue (#9447)", () => {
  it.each([
    ["hook", "valgt land"], ["hook", "tomt felt"],
    ["Modal", "valgt land"], ["Modal", "tomt felt"],
    ["Dialog", "valgt land"], ["Dialog", "tomt felt"],
  ] as const)("%s, %s: Escape lukker først listen og derefter vinduet", async (kind, text) => {
    const { user } = renderUi(<WindowWithSearch kind={kind} />);
    const field = screen.getByRole("combobox", { name: "Country" });
    await user.click(field);
    if (text === "tomt felt") await user.clear(field);
    expect(field).toHaveAttribute("aria-expanded", "true");

    // Uden preventDefault ville browserens CloseWatcher også lukke vinduet.
    let consumed: boolean | undefined;
    const watch = (event: KeyboardEvent) => { queueMicrotask(() => { consumed = event.defaultPrevented; }); };
    window.addEventListener("keydown", watch, { capture: true, once: true });
    await user.keyboard("{Escape}");
    expect(field).toHaveAttribute("aria-expanded", "false");
    expect(field).toBeInTheDocument();
    expect(consumed).toBe(true);

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("combobox")).not.toBeInTheDocument());
  });
});
