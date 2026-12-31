// Lille WebDriver-klient til Appium (#10064). node:http og ikke fetch: at bygge styreprogrammet
// og starte Safari kan tage længere end fetchs faste ventetid på fem minutter.
import { request } from "node:http";

const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";

/** Det, prøverne har brug for. Appium bruges i natprøven; en anden browser kan sættes ind lokalt. */
export interface Browser {
  goto(url: string): Promise<void>;
  run<T>(fn: (...args: never[]) => T, ...args: unknown[]): Promise<T>;
  tap(css: string): Promise<void>;
  type(css: string, text: string): Promise<void>;
}

function call(method: string, url: string, body: unknown, timeoutMs: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = request(url, { method, headers: payload ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } : {} }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { text += chunk; });
      res.on("error", reject);
      res.on("end", () => {
        try {
          const { value } = JSON.parse(text);
          if ((res.statusCode ?? 500) >= 400) reject(new Error(`${value?.error ?? res.statusCode}: ${value?.message ?? text}`));
          else resolve(value);
        } catch { reject(new Error(`Appium svarede ${res.statusCode}: ${text.slice(0, 300)}`)); }
      });
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`Appium svarede ikke inden ${timeoutMs / 1000} sekunder (${method} ${new URL(url).pathname})`)));
    req.on("error", reject);
    req.end(payload);
  });
}

export class AppiumSafari implements Browser {
  private readonly base: string;
  private constructor(base: string) { this.base = base; }

  static async start(server: string, capabilities: Record<string, unknown>, timeoutMs = 15 * 60_000): Promise<AppiumSafari> {
    const session = await call("POST", `${server}/session`, { capabilities: { alwaysMatch: capabilities, firstMatch: [{}] } }, timeoutMs) as { sessionId: string };
    return new AppiumSafari(`${server}/session/${session.sessionId}`);
  }

  // Mac'en kan gå i stå i et par minutter kort efter start (målt: 121 sekunder på ét svar).
  private send(method: string, path: string, body?: unknown) { return call(method, `${this.base}${path}`, body, 5 * 60_000); }

  private async find(css: string): Promise<string> {
    const found = await this.send("POST", "/element", { using: "css selector", value: css }) as Record<string, string>;
    return found[ELEMENT];
  }

  async goto(url: string) { await this.send("POST", "/url", { url }); }
  async run<T>(fn: (...args: never[]) => T, ...args: unknown[]) {
    return await this.send("POST", "/execute/sync", { script: `return (${fn.toString()}).apply(null, arguments);`, args }) as T;
  }
  async tap(css: string) { await this.touch(css, "click", {}); }
  async type(css: string, text: string) { await this.touch(css, "value", { text }); }

  /**
   * Før et rigtigt tryk lægger Appium sit eget lag over siden og måler, hvor fingeren rammer.
   * Når den måling ikke lykkes, er spillet ikke blevet trykket på, så der måles igen. Alle andre
   * fejl går videre med det samme, og et tryk, der er sendt, gentages aldrig.
   */
  private async touch(css: string, action: string, body: unknown) {
    for (let attempt = 1; ; attempt += 1) {
      try { await this.send("POST", `/element/${await this.find(css)}/${action}`, body); return; }
      catch (error) { if (attempt === 3 || !/calibration overlay/.test((error as Error).message)) throw error; }
    }
  }
  async stop() { await this.send("DELETE", ""); }
}
