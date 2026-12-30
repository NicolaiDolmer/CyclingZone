import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { EDGE, clampLeft, fitPanelShift, panelSide, panelMaxWidth } from "./overlayPlacement.ts";

const rect = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height, right: left + width, bottom: top + height });
const phone360 = { width: 360, height: 780 };

test("#9159: ejerens fund - hoejrestillet 'Vis stats'-panel ved venstre kant spejles til knappens venstre kant", () => {
  // Knappen sidder 16-150 px; panelet (288 px, right-0) startede paa -122 px.
  const anchor = rect(16, 200, 134, 36);
  const panel = rect(150 - 288, 244, 288, 400);
  const dx = fitPanelShift(panel, anchor, phone360);
  assert.equal(panel.left + dx, 16);
});

test("#9159: venstrestillet panel ved hoejre kant spejles til knappens hoejre kant", () => {
  const anchor = rect(250, 100, 90, 36);
  const panel = rect(250, 140, 200, 120);
  const dx = fitPanelShift(panel, anchor, phone360);
  assert.equal(panel.left + dx + panel.width, 340);
});

test("#9159: passer spejlingen heller ikke, klemmes panelet ind med EDGE px luft", () => {
  const anchor = rect(150, 100, 60, 36);
  const panel = rect(150, 140, 300, 120); // for bredt til begge sider af ankeret
  const dx = fitPanelShift(panel, anchor, phone360);
  assert.equal(panel.left + dx + panel.width, 360 - EDGE);
});

test("#9159: et panel, der allerede passer, flyttes ikke", () => {
  assert.equal(fitPanelShift(rect(20, 0, 200, 100), rect(20, 0, 80, 30), phone360), 0);
});

test("#9159: uden anker klemmes der direkte", () => {
  assert.equal(fitPanelShift(rect(-50, 0, 200, 100), null, phone360), EDGE + 50);
});

test("panelMaxWidth og clampLeft holder EDGE px fra begge kanter", () => {
  assert.equal(panelMaxWidth(360), 360 - 2 * EDGE);
  assert.equal(clampLeft(-10, 100, 360), EDGE);
  assert.equal(clampLeft(300, 100, 360), 360 - 100 - EDGE);
});

test("#9159: alle kendte ankrede paneler bruger den faelles regel (AnchoredPanel)", () => {
  const files = [
    "../StatsToggle.jsx",
    "../DashboardCustomizeMenu.jsx",
    "../planning/BulkActions.tsx",
    "../planning/RaceWorkbench.tsx",
    "../racehub/AddRiderPopover.jsx",
    "../racehub/RaceColumn.jsx",
    "../tactics/mobile/TacticsPhoneBoard.tsx",
    "../tactics/TacticsControls.tsx",
    "../training/r5/GroupsTabV2.tsx",
    "../training/r5/ProgramR5.tsx",
    "./Menu.jsx",
  ];
  for (const f of files) {
    const src = readFileSync(new URL(f, import.meta.url), "utf8");
    assert.match(src, /<AnchoredPanel\b/, `${f} skal bruge AnchoredPanel (#9159)`);
  }
});

test("en høj menu åbner under knappen, når den kan være der, ellers på den side med mest plads", () => {
  assert.deepEqual(panelSide(357, { top: 100, bottom: 128 }, 800), { up: false, maxHeight: 656 });
  assert.deepEqual(panelSide(357, { top: 530, bottom: 558 }, 800), { up: true, maxHeight: 514 });
  // For høj til begge sider: den større side, og menuen ruller indeni.
  assert.deepEqual(panelSide(600, { top: 200, bottom: 228 }, 500), { up: false, maxHeight: 256 });
  assert.deepEqual(panelSide(600, { top: 300, bottom: 328 }, 500), { up: true, maxHeight: 284 });
});
