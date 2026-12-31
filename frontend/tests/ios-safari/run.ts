// Natprøven i rigtig Safari på en simuleret iPhone (#10064). Kører kun på macOS med Xcode.
//
//   node tests/ios-safari/run.ts [--fault all] [--only Forside]
//
// Kræver: spillet bygget med prøveadresserne (se .github/workflows/ios-safari-nightly.yml)
// og `npm ci` i denne mappe.
import { execFileSync, spawn } from "node:child_process";
import { createWriteStream, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { checkPages, report, waitUntilResponsive } from "./check-pages.ts";
import { parseFault } from "./faults.ts";
import { startServer } from "./mock-server.ts";
import { PAGES } from "./pages.ts";
import { pickPhone } from "./simulator.ts";
import { AppiumSafari } from "./webdriver.ts";

const HERE = import.meta.dirname;
const OUT = path.resolve(HERE, "../../test-results/ios-safari");
const PORT = 4173;
const APPIUM = "http://127.0.0.1:4723";
const arg = (name: string) => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1]; };

async function waitForAppium(): Promise<void> {
  for (let i = 0; i < 120; i += 1) {
    if (await fetch(`${APPIUM}/status`).then((r) => r.ok, () => false)) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("Appium startede ikke");
}

mkdirSync(OUT, { recursive: true });
const only = arg("--only");
const pages = only ? PAGES.filter((page) => page.name === only) : PAGES;
if (!pages.length) throw new Error(`Ingen side hedder "${only}"`);

const phone = pickPhone(JSON.parse(execFileSync("xcrun", ["simctl", "list", "devices", "available", "-j"], { encoding: "utf8" })));
const device = `${phone.name}, iOS ${phone.version}`;
console.log(`Starter ${device}`);
execFileSync("xcrun", ["simctl", "bootstatus", phone.udid, "-b"], { stdio: "ignore", timeout: 10 * 60_000 });

const server = await startServer({ port: PORT, fault: parseFault(arg("--fault")) });
const appium = spawn(process.execPath, [path.join(HERE, "node_modules/appium/index.js"), "--address", "127.0.0.1", "--log-no-colors"], { cwd: HERE, env: { ...process.env, APPIUM_HOME: HERE } });
const appiumLog = createWriteStream(path.join(OUT, "appium.log"));
appium.stdout.pipe(appiumLog, { end: false });
appium.stderr.pipe(appiumLog, { end: false });

let safari: AppiumSafari | null = null;
let failed = true;
try {
  await waitForAppium();
  console.log("Starter Safari");
  safari = await AppiumSafari.start(APPIUM, {
    platformName: "iOS",
    browserName: "Safari",
    "appium:automationName": "XCUITest",
    "appium:udid": phone.udid,
    "appium:platformVersion": phone.version,
    "appium:deviceName": phone.name,
    // Telefonen er allerede startet uden vindue. Uden denne genstarter Appium den for at vise et.
    "appium:isHeadless": true,
    "appium:simulatorStartupTimeout": 10 * 60_000,
    // Rigtige tryk på skærmen, ikke et kald i siden: ellers opdages en dækket knap ikke.
    "appium:nativeWebTap": true,
    // Ellers lægger iPhones "Save Password?" sig oven på alle sider efter login og fanger trykkene.
    "appium:autoFillPasswords": false,
    "appium:safariInitialUrl": `http://127.0.0.1:${PORT}/robots.txt`,
    "appium:wdaLaunchTimeout": 10 * 60_000,
    "appium:webviewConnectTimeout": 60_000,
    "appium:newCommandTimeout": 300,
  });
  // Billedet er hele telefonen, så Safaris egne linjer kan ses.
  const screenshot = async (name: string) => { execFileSync("xcrun", ["simctl", "io", phone.udid, "screenshot", path.join(OUT, `${name}.png`)], { stdio: "ignore", timeout: 60_000 }); };
  await waitUntilResponsive(safari, `http://127.0.0.1:${PORT}/login`);
  console.log("Safari er klar");
  const results = await checkPages({ browser: safari, base: `http://127.0.0.1:${PORT}`, pages, screenshot });
  writeFileSync(path.join(OUT, "resultat.md"), report(results, device));
  failed = results.some((r) => r.problems.length > 0);
} catch (error) {
  console.error(error);
  writeFileSync(path.join(OUT, "resultat.md"), "**Safari kom ikke i gang.** Det er maskinen eller Appium, ikke spillet. Se appium.log.\n");
} finally {
  await safari?.stop().catch(() => {});
  appium.kill();
  server.closeAllConnections();
  server.close();
}
process.exit(failed ? 1 : 0);
