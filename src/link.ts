// The connection to Zigbee2MQTT: its web socket, the one its own page uses.
//
// On connect Zigbee2MQTT sends everything it knows (bridge state and info,
// every device, every device's last state), then each change as it happens.
// Messages are `{topic, payload}` with the topic as on MQTT, less the base
// topic. Requests go out as `bridge/request/…` and are answered on
// `bridge/response/…` carrying the request's `transaction`.

import WebSocket from "ws";

export type LogLevel = "debug" | "info" | "warn" | "error";
export type Log = (level: LogLevel, message: string) => void;

export interface LinkEvents {
  /** Connected: messages follow. */
  onUp(): void;
  /** The connection is gone; it is being made again. `why` is for a person. */
  onDown(why: string): void;
  onMessage(topic: string, payload: unknown): void;
}

export interface Reply { status: "ok" | "error"; data?: unknown; error?: string }

const QUIET_MS = 90_000;
const MAX_BACKOFF_MS = 30_000;

export class Z2mLink {
  private ws: WebSocket | null = null;
  private retry: NodeJS.Timeout | null = null;
  private watchdog: NodeJS.Timeout | null = null;
  private backoff = 1_000;
  private closed = false;
  private up = false;
  private n = 0;
  /** Why the last attempt failed, said once per reason, not once per attempt. */
  private lastWhy = "";
  private readonly waiting = new Map<string, { resolve(r: Reply): void; reject(e: Error): void; timer: NodeJS.Timeout }>();

  constructor(private readonly url: string, private readonly token: string, private readonly log: Log, private readonly events: LinkEvents) {}

  get connected(): boolean {
    return this.up;
  }

  connect(): void {
    if (this.closed || this.ws) return;
    const u = new URL(this.url);
    if (this.token) u.searchParams.set("token", this.token);
    const ws = new WebSocket(u, { handshakeTimeout: 10_000 });
    this.ws = ws;
    ws.on("open", () => {
      this.up = true;
      this.backoff = 1_000;
      this.lastWhy = "";
      this.log("info", `connected to Zigbee2MQTT at ${this.url}; reading its devices`);
      this.heard();
      this.events.onUp();
    });
    ws.on("message", (data) => {
      this.heard();
      let m: { topic?: unknown; payload?: unknown };
      try {
        m = JSON.parse(String(data));
      } catch {
        this.log("warn", `Zigbee2MQTT sent something that is not JSON (${String(data).slice(0, 80)}); ignored`);
        return;
      }
      if (typeof m.topic !== "string") return;
      if (m.topic.startsWith("bridge/response/")) this.answered(m.payload);
      this.events.onMessage(m.topic, m.payload);
    });
    ws.on("pong", () => this.heard());
    ws.on("unexpected-response", (_req, res) => {
      this.dropped(ws, res.statusCode === 401 || res.statusCode === 403
        ? "Zigbee2MQTT refused the token"
        : `the address answered ${res.statusCode}, which is not Zigbee2MQTT's web socket`);
      ws.terminate();
    });
    ws.on("error", (e) => this.dropped(ws, e.message));
    ws.on("close", () => this.dropped(ws, "the connection closed"));
  }

  /** Something arrived: the connection is alive. Silence for long enough means it is not. */
  private heard(): void {
    if (this.watchdog) clearTimeout(this.watchdog);
    this.watchdog = setTimeout(() => {
      const ws = this.ws;
      if (!ws) return;
      // Zigbee2MQTT's health report comes every few minutes at most; ask before giving up.
      if (ws.readyState === WebSocket.OPEN) {
        ws.ping();
        this.watchdog = setTimeout(() => {
          this.log("warn", `Zigbee2MQTT at ${this.url} has sent nothing for ${Math.round((QUIET_MS + 15_000) / 1000)} s and did not answer a ping; connecting again`);
          ws.terminate();
        }, 15_000);
        this.watchdog.unref?.();
      }
    }, QUIET_MS);
    this.watchdog.unref?.();
  }

  private dropped(ws: WebSocket, why: string): void {
    if (this.ws !== ws) return;
    this.ws = null;
    if (this.watchdog) clearTimeout(this.watchdog);
    const was = this.up;
    this.up = false;
    for (const [, w] of this.waiting) {
      clearTimeout(w.timer);
      w.reject(new Error("the connection to Zigbee2MQTT dropped before it answered"));
    }
    this.waiting.clear();
    if (this.closed) return;
    if (was || why !== this.lastWhy) {
      this.log("warn", `${was ? "lost the connection to" : "cannot reach"} Zigbee2MQTT at ${this.url}: ${why}; trying again in ${Math.round(this.backoff / 1000)} s, and every ${MAX_BACKOFF_MS / 1000} s at most after that`);
    }
    this.lastWhy = why;
    this.events.onDown(why);
    this.retry = setTimeout(() => {
      this.retry = null;
      this.connect();
    }, this.backoff);
    this.retry.unref?.();
    this.backoff = Math.min(MAX_BACKOFF_MS, this.backoff * 2);
  }

  private answered(payload: unknown): void {
    const p = (payload ?? {}) as { transaction?: unknown; status?: unknown; data?: unknown; error?: unknown };
    const w = typeof p.transaction === "string" ? this.waiting.get(p.transaction) : undefined;
    if (!w) return;
    this.waiting.delete(p.transaction as string);
    clearTimeout(w.timer);
    w.resolve({ status: p.status === "ok" ? "ok" : "error", data: p.data, error: typeof p.error === "string" ? p.error : undefined });
  }

  /** Send one message. False when there is no connection to send it on. */
  send(topic: string, payload: unknown): boolean {
    if (!this.ws || !this.up || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify({ topic, payload }));
    return true;
  }

  /** `bridge/request/<what>`, and Zigbee2MQTT's answer. Rejects when it says no, does not answer, or is not connected. */
  request(what: string, payload: Record<string, unknown> = {}, timeoutMs = 20_000): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const transaction = `hc-${Date.now().toString(36)}-${++this.n}`;
      const timer = setTimeout(() => {
        this.waiting.delete(transaction);
        reject(new Error(`Zigbee2MQTT did not answer ${what} within ${Math.round(timeoutMs / 1000)} s`));
      }, timeoutMs);
      timer.unref?.();
      this.waiting.set(transaction, {
        timer, reject,
        resolve: (r) => (r.status === "ok" ? resolve(r.data) : reject(new Error(r.error ?? `Zigbee2MQTT refused ${what}`))),
      });
      if (!this.send(`bridge/request/${what}`, { ...payload, transaction })) {
        this.waiting.delete(transaction);
        clearTimeout(timer);
        reject(new Error("Zigbee2MQTT is not connected"));
      }
    });
  }

  close(): void {
    this.closed = true;
    if (this.retry) clearTimeout(this.retry);
    if (this.watchdog) clearTimeout(this.watchdog);
    this.ws?.close();
    this.ws = null;
    this.up = false;
  }
}
