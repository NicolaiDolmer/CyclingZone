// Natprøven i rigtig Safari på en simuleret iPhone (#10064). Kører kun på macOS med Xcode.
//
//   node tests/ios-safari/run.ts [--fault all] [--only Forside]
//
// Kræver: spillet bygget med prøveadresserne (se .github/workflows/ios-safari-nightly.yml)
// og `npm ci` i denne mappe.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, openSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { checkPages, NOT_STARTED, passed, report, status, waitUntilResponsive, type PageResult } from "./check-pages.ts";
import { parseFault, withStartFault } from "./faults.ts";
import { startServer } from "./mock-server.ts";
import { PAGES } from "./pages.ts";
import { pickPhone } from "./simulator.ts";
import { attemptLimit, BUILD_MS, RUN_MS, startSafari } from "./start.ts";
import { AppiumSafari } from "./webdriver.ts";

const HERE = import.meta.dirname;
const OUT = path.resolve(HERE, "../../test-results/ios-safari");
const PORT = 4173;
const endsAt = Date.now() + RUN_MS;
const arg = (name: string) => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1]; };
const simctl = (args: string[], timeout: number) => execFileSync("xcrun", ["simctl", ...args], { encoding: "utf8", timeout, stdio: ["ignore", "pipe", "ignore"] });

/**
 * Bygger appen, der styrer telefonen, én gang for alle forsøg. Byggede Appium den selv, fortsatte
 * bygningen efter et afbrudt forsøg, og på GitHubs Mac kom det næste forsøg så aldrig i gang (målt 31/12).
 */
function buildDriver(): string {
  const project = path.join(HERE, "node_modules/appium-xcuitest-driver/node_modules/appium-webdriveragent/WebDriverAgent.xcodeproj");
  const out = path.join(tmpdir(), "cz-ios-safari-driver");
  const log = openSync(path.join(OUT, "driver-build.log"), "w");
  execFileSync("xcodebuild", [
    "build-for-testing", "-quiet", "-project", project, "-scheme", "WebDriverAgentRunner", "-sdk", "iphonesimulator",
    "-destination", "generic/platform=iOS Simulator", "-derivedDataPath", out,
    "ARCHS=arm64", "CODE_SIGN_IDENTITY=", "CODE_SIGNING_REQUIRED=NO", "COMPILER_INDEX_STORE_ENABLE=NO", "GCC_TREAT_WARNINGS_AS_ERRORS=0",
  ], { timeout: BUILD_MS, stdio: ["ignore", log, log] });
  const app = path.join(out, "Build/Products/Debug-iphonesimulator/WebDriverAgentRunner-Runner.app");
  if (!existsSync(app)) throw new Error(`Styreappen blev ikke bygget: ${app}`);
  return app;
}

async function waitForAppium(address: string): Promise<void> {
  for (let i = 0; i < 120; i += 1) {
    if (await fetch(`${address}/status`).then((r) => r.ok, () => false)) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("Appium startede ikke");
}

const only = arg("--only");
const pages = only ? PAGES.filter((page) => page.name === only) : PAGES;
if (!pages.length) throw new Error(`Ingen side hedder "${only}"`);
const fault = parseFault(arg("--fault"));

// Resultatet skrives fra starten og efter hver side, så det også er rigtigt, hvis kørslen bliver stoppet.
mkdirSync(OUT, { recursive: true });
const write = (line: string, text: string) => { writeFileSync(path.join(OUT, "status.txt"), `${line}\n`); writeFileSync(path.join(OUT, "resultat.md"), text); };
write(NOT_STARTED, `**${NOT_STARTED[0].toUpperCase()}${NOT_STARTED.slice(1)}.** Det er maskinen, styreprogrammet eller prøvedataene, ikke en side i spillet. Se driver-build.log og appium.log.\n`);

console.log("Bygger styreappen");
const driverApp = buildDriver();
const server = await startServer({ port: PORT, fault });
const appiumLog = createWriteStream(path.join(OUT, "appium.log"));
let appium: ChildProcess | null = null;
let udid = "";

async function start(attempt: number, blocked: boolean): Promise<{ browser: AppiumSafari; device: string; udid: string }> {
  const phone = pickPhone(JSON.parse(simctl(["list", "devices", "available", "-j"], 2 * 60_000)));
  // Andet forsøg får en helt ny telefon. Den første kan være den, der er gået i stå.
  const own = attempt === 1 ? phone.udid : simctl(["create", `Natprøve ${attempt}`, phone.type, phone.runtime], 2 * 60_000).trim();
  udid = own;
  const device = `${phone.name}, iOS ${phone.version}`;
  console.log(`Starter ${device} (forsøg ${attempt})`);
  // En helt ny telefon er længere om sin første start (målt: 7 minutter).
  simctl(["bootstatus", own, "-b"], (attempt === 1 ? 8 : 12) * 60_000);

  // Egne porte til hvert forsøg. Styreappen på den første telefon må ikke svare i stedet for den nye.
  const port = 4722 + attempt;
  const address = `http://127.0.0.1:${port}`;
  appium = spawn(process.execPath, [path.join(HERE, "node_modules/appium/index.js"), "--address", "127.0.0.1", "--port", String(port), "--keep-alive-timeout", String(RUN_MS / 1000), "--log-no-colors", "--log-timestamp"], { cwd: HERE, env: { ...process.env, APPIUM_HOME: HERE } });
  appium.stdout?.pipe(appiumLog, { end: false });
  appium.stderr?.pipe(appiumLog, { end: false });
  await waitForAppium(address);
  console.log("Starter Safari");
  const browser = await AppiumSafari.start(address, {
    platformName: "iOS",
    browserName: "Safari",
    "appium:automationName": "XCUITest",
    "appium:udid": own,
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
    "appium:wdaLocalPort": 8099 + attempt,
    "appium:usePreinstalledWDA": true,
    "appium:prebuiltWDAPath": driverApp,
    "appium:wdaLaunchTimeout": 5 * 60_000,
    "appium:webviewConnectTimeout": 60_000,
    "appium:newCommandTimeout": 300,
    // Forsøgets egen grænse i start.ts stopper et kald, der hænger.
  }, blocked ? 5_000 : RUN_MS);
  await waitUntilResponsive(browser, `http://127.0.0.1:${PORT}/login`);
  return { browser, device, udid: own };
}

async function stopAppium(): Promise<void> {
  const running = appium;
  appium = null;
  if (!running || running.exitCode !== null || running.signalCode !== null) return;
  const gone = new Promise<void>((resolve) => running.once("exit", () => resolve()));
  running.kill();
  const force = setTimeout(() => running.kill("SIGKILL"), 15_000);
  await gone;
  clearTimeout(force);
}

async function stop(): Promise<void> {
  await stopAppium();
  if (udid) simctl(["shutdown", udid], 60_000);
}

let green = false;
const ready = await startSafari({ start: withStartFault(fault, start), stop, attemptMs: (attempt) => attemptLimit(attempt, endsAt - Date.now()) });
if (ready) {
  console.log("Safari er klar");
  const { safari: { browser, device, udid: phone }, attempt } = ready;
  const note = attempt > 1 ? "Safari kom først i gang i andet forsøg, på en ny simuleret telefon." : "";
  const save = (results: readonly PageResult[]) => write(status(results, pages), report(results, device, pages, note));
  save([]);
  // Billedet er hele telefonen, så Safaris egne linjer kan ses.
  const screenshot = async (name: string) => { simctl(["io", phone, "screenshot", path.join(OUT, `${name}.png`)], 60_000); };
  const results = await checkPages({ browser, base: `http://127.0.0.1:${PORT}`, pages, screenshot, save, endsAt: fault === "out-of-time" ? Date.now() + 10_000 : endsAt });
  green = passed(results, pages);
}
await stopAppium();
server.closeAllConnections();
server.close();
process.exit(green ? 0 : 1);
