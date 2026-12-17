// #9085 · Dialogen (ui/Modal.jsx + hooks/useModalA11y.js, #1073): navn til
// skærmlæsere, fokus ind og tilbage, fokusfælde, Escape og baggrund lukker,
// og siden bag ruller ikke, mens dialogen er åben.
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { screen } from "@testing-library/react";
import { Modal } from "./support/kit.ts";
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
    document.body.style.overflow = "auto";
    const { user } = await openDialog();
    expect(document.body.style.overflow).toBe("hidden");
    await user.keyboard("{Escape}");
    expect(document.body.style.overflow).toBe("auto");
    document.body.style.overflow = "";
  });
});
