import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const badges = (src: string) => src.match(/<RiderTypeBadge\b[^>]*>/g) ?? [];

for (const file of ["../ScoutReportsTable.tsx", "../TeamDevelopmentTab.jsx", "../academy-v2/TalentTable.tsx", "../squad/YouthSquadTable.tsx"]) {
  test("#9450 stacked phone badge and desktop text in " + file, () => {
    const src = read(file);
    assert.match(src, /const mobile = useIsMobileViewport\(\)/);
    assert.match(badges(src)[0] ?? "", /appearance=\{mobile \? "badge" : "text"\} stacked=\{mobile\} wrap=\{!mobile\}/);
  });
}

test("#9450 race cards and training fold-outs retain the default badge", () => {
  for (const file of ["../race/RaceSelectionPanel.jsx", "../training/DevelopmentTabXp.tsx"]) {
    const [phone = "", desktop = ""] = badges(read(file));
    assert.doesNotMatch(phone, /appearance|wrap|stacked/);
    assert.match(desktop, file.includes("RaceSelection") ? /appearance="line"/ : /appearance="text"/);
  }
  assert.match(badges(read("../planning/SquadTable.tsx"))[0] ?? "", /appearance="text"/);
});

test("#9447 scout reports show the secondary role too", () => {
  const [tag] = badges(read("../ScoutReportsTable.tsx"));
  assert.match(tag ?? "", /secondaryType=\{r\.rider\.secondary_type\}/);
});

test("#9447 training: the natural column grows to the widest name instead of a fixed 128 px", () => {
  const src = read("../training/DevelopmentTabXp.tsx");
  assert.doesNotMatch(src, /k="natural"[^\n]*w-\[128px\]/, "a fixed width lets French and Spanish run into the age column");
  assert.match(src, /k="natural"[^\n]*style=\{\{ width: natural\.width \}\}/);
  assert.match(src, /function useNaturalColumnWidth/);
});

test("#9447 the badge still has the plain-text appearance the tables rely on", () => {
  const src = read("./RiderTypeBadge.jsx");
  const text = src.slice(src.indexOf('if (appearance === "text")'), src.indexOf("if (stacked)"));
  assert.ok(text.length > 0, "appearance=\"text\" branch is missing");
  assert.doesNotMatch(text, /bg-cz-accent|text-cz-accent/, "the text appearance must not be gold");
});
