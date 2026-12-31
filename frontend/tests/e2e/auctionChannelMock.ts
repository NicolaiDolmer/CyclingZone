import type { Page, WebSocketRoute } from "@playwright/test";
import { expect } from "./e2e-base.js";
import { TEST_USER } from "./fixtures.js";

type Binding = { id: number; table: string };
type Join = { socket: WebSocketRoute; joinRef: string; bindings: Binding[]; acknowledge: () => void };

export async function mockAuctionChannel(page: Page, now: Date, { holdJoin = false, channel = "auctions-live" } = {}) {
  const topicName = `realtime:${channel}`;
  let current: Join | undefined;
  let bindingId = 0;
  let delta = 0;
  await page.routeWebSocket(/realtime\/v1\/websocket/, socket => {
    socket.onClose(() => { if (current?.socket === socket) current = undefined; });
    socket.onMessage(message => {
      if (typeof message !== "string") return;
      const [joinRef, ref, topic, event, payload] = JSON.parse(message);
      if (event === "phx_join") {
        const bindings = (payload.config?.postgres_changes ?? []).map((filter: { table: string }) => ({ ...filter, id: ++bindingId }));
        let replied = false;
        const acknowledge = () => {
          if (replied) return;
          replied = true;
          socket.send(JSON.stringify([joinRef, ref, topic, "phx_reply", { status: "ok", response: { postgres_changes: bindings } }]));
        };
        if (topic === topicName) {
          current = { socket, joinRef, bindings, acknowledge };
          if (holdJoin && payload.config?.postgres_changes_options?.wait === true) return;
        }
        acknowledge();
      } else if (event === "heartbeat" || event === "phx_leave") {
        if (event === "phx_leave" && topic === topicName && current?.socket === socket) current = undefined;
        socket.send(JSON.stringify([joinRef, ref, topic, "phx_reply", { status: "ok", response: {} }]));
      }
    });
  });
  await page.addInitScript(({ user, topic }) => {
    const token = `${btoa(JSON.stringify({ alg: "HS256", typ: "JWT" }))}.${btoa(JSON.stringify({ exp: 1893456000, role: "authenticated" }))}.fixture-signature`;
    localStorage.setItem("sb-cycling-zone-e2e-auth-token", JSON.stringify({ access_token: token, refresh_token: "e2e-refresh-token", token_type: "bearer", expires_at: 1893456000, user }));
    const received = { join: 0, delta: 0 };
    Reflect.set(window, "__auctionSocketReceived", received);
    // Record after the SDK's message handler returns, even with the page clock paused.
    const tasks = new MessageChannel();
    tasks.port1.onmessage = ({ data }) => Object.assign(received, data);
    const Native = window.WebSocket;
    window.WebSocket = class extends Native {
      constructor(...args: ConstructorParameters<typeof WebSocket>) {
        super(...args);
        this.addEventListener("message", ({ data }) => {
          if (typeof data !== "string" || !data.startsWith("[")) return;
          const [, , name, event, payload] = JSON.parse(data);
          if (name !== topic) return;
          if (event === "phx_reply" && payload.response?.postgres_changes?.length) {
            tasks.port2.postMessage({ join: payload.response.postgres_changes[0].id });
          }
          if (event === "postgres_changes") tasks.port2.postMessage({ delta: payload.testSequence });
        });
      }
    };
  }, { user: TEST_USER, topic: topicName });

  const observed = (field: "join" | "delta") => page.evaluate(name => Reflect.get(window, "__auctionSocketReceived")[name] as number, field);
  async function confirmedJoin() {
    let confirmed: Join | undefined;
    await expect.poll(async () => {
      const join = current;
      if (join && await observed("join") === join.bindings[0]?.id && join === current) confirmed = join;
      return !!confirmed;
    }).toBe(true);
    return confirmed!;
  }
  return {
    async confirm(beforeReply?: () => void) {
      await expect.poll(() => !!current).toBe(true);
      beforeReply?.();
      current!.acknowledge();
      await confirmedJoin();
    },
    async disconnect() {
      const { socket } = await confirmedJoin();
      current = undefined;
      await socket.close({ code: 1012, reason: "service restart" });
    },
    async waitForLeave() {
      await expect.poll(() => current === undefined).toBe(true);
    },
    async send(type: "INSERT" | "UPDATE", record: Record<string, unknown>, table = "auctions") {
      const { socket, joinRef, bindings } = await confirmedJoin();
      const binding = bindings.find(change => change.table === table);
      expect(binding).toBeDefined();
      const testSequence = ++delta;
      socket.send(JSON.stringify([joinRef, null, topicName, "postgres_changes", { ids: [binding!.id], testSequence, data: {
        schema: "public", table, type, commit_timestamp: now.toISOString(), columns: [], old_record: {}, record,
      } }]));
      await expect.poll(() => observed("delta")).toBe(testSequence);
    },
  };
}
