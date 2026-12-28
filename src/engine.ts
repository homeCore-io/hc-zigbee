// Built-in mode: Zigbee2MQTT run by this plugin.
//
// homeCore delivers Zigbee2MQTT to the runtime as an engine and tells the
// plugin where it is (HC_ENGINE_ZIGBEE2MQTT; the program is in zigbee2mqtt/
// inside). The plugin keeps Zigbee2MQTT's data in its own data folder, writes
// its first configuration, starts it, and starts it again when it stops.
//
// What the plugin owns is given on every start as environment overrides
// (ZIGBEE2MQTT_CONFIG_…), which win over configuration.yaml: the broker and
// its login, the adapter, and the page's port and token. The port listens on
// this machine only and carries no page, only the web socket the plugin
// connects to. Everything else is Zigbee2MQTT's own file, changed through the
// plugin's Settings like a Zigbee2MQTT anyone runs.

import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AdapterType } from "./adapters.js";
import type { Log, LogLevel } from "./link.js";

export const ENGINE_ENV = "HC_ENGINE_ZIGBEE2MQTT";
export { ADAPTER_TYPES, type AdapterType } from "./adapters.js";

export interface EngineSettings {
  /** The engine's folder, as the runtime gave it. */
  engineDir: string;
  /** Zigbee2MQTT's data folder: configuration.yaml, its database, its backups. */
  dataDir: string;
  broker: { host: string; port: number; user: string; password?: string };
  /** The MQTT topics it speaks under: zigbee2mqtt, or a copy's own (zigbee2mqtt-2). */
  baseTopic: string;
  /** Where the adapter is: tcp://192.168.1.50:6638, mdns://slzb-06, or a serial device. */
  adapter: string;
  adapterType: AdapterType;
  /** The loopback port its web socket listens on, and the token that opens it. */
  port: number;
  token: string;
  /** Whether its own page is open to the network, not this machine alone. */
  open?: boolean;
}

/** The adapter's address as Zigbee2MQTT wants it: a bare `host:port` is a network adapter. */
export function adapterPort(address: string): string {
  const a = address.trim();
  if (!a) return "";
  if (/^(tcp|mdns):\/\//i.test(a) || a.startsWith("/")) return a;
  if (/^[a-z]+:\/\//i.test(a)) throw new Error(`[zigbee] adapter "${address}" must be tcp://host:port, mdns://name or a serial device such as /dev/ttyUSB0`);
  if (/^[^\s/:]+:\d{1,5}$/.test(a)) return `tcp://${a}`;
  throw new Error(`[zigbee] adapter "${address}" is not an adapter's address; give one such as 192.168.1.50:6638`);
}

const quote = (s: string): string => JSON.stringify(s);

/**
 * Zigbee2MQTT's first configuration.yaml. A new network gets its own key and
 * ids (GENERATE), availability is on so a dead device shows as one, and the
 * page serves no screens. Written once: after that the file is Zigbee2MQTT's.
 */
export function firstConfig(s: EngineSettings): string {
  return [
    "# Written once by homeCore's Zigbee plugin; Zigbee2MQTT keeps it from here.",
    "# The broker, the adapter and the page's port and token are given by the",
    "# plugin at every start and win over what is written here.",
    "mqtt:",
    `  server: ${quote(`mqtt://${s.broker.host}:${s.broker.port}`)}`,
    `  base_topic: ${s.baseTopic}`,
    "serial:",
    `  port: ${quote(s.adapter)}`,
    ...(s.adapterType === "auto" ? [] : [`  adapter: ${s.adapterType}`]),
    "frontend:",
    "  enabled: true",
    "  host: 127.0.0.1",
    `  port: ${s.port}`,
    "availability:",
    "  enabled: true",
    "homeassistant:",
    "  enabled: false",
    "advanced:",
    "  network_key: GENERATE",
    "  pan_id: GENERATE",
    "  ext_pan_id: GENERATE",
    "  log_output:",
    "    - console",
    "",
  ].join("\n");
}

/**
 * What the plugin sets on every start, over the file. Zigbee2MQTT writes
 * overrides into configuration.yaml whenever it saves its settings, so the
 * broker password and the token end up there too: the file is the plugin's
 * own (mode 600), and so are the backups made from it.
 */
export function engineEnv(s: EngineSettings): Record<string, string> {
  const env: Record<string, string> = {
    ZIGBEE2MQTT_DATA: s.dataDir,
    // No setup page: the plugin wrote the configuration, and a failed start
    // must end the process so it is seen and started again.
    Z2M_ONBOARD_NO_SERVER: "1",
    Z2M_ONBOARD_NO_FAILURE_PAGE: "1",
    ZIGBEE2MQTT_CONFIG_MQTT_SERVER: `mqtt://${s.broker.host}:${s.broker.port}`,
    ZIGBEE2MQTT_CONFIG_MQTT_USER: s.broker.user,
    ZIGBEE2MQTT_CONFIG_MQTT_CLIENT_ID: `${s.broker.user}.zigbee2mqtt`,
    // The only topics homeCore's broker lets this copy use.
    ZIGBEE2MQTT_CONFIG_MQTT_BASE_TOPIC: s.baseTopic,
    ZIGBEE2MQTT_CONFIG_SERIAL_PORT: s.adapter,
    ZIGBEE2MQTT_CONFIG_FRONTEND_HOST: s.open ? "0.0.0.0" : "127.0.0.1",
    ZIGBEE2MQTT_CONFIG_FRONTEND_PORT: String(s.port),
    ZIGBEE2MQTT_CONFIG_FRONTEND_AUTH_TOKEN: s.token,
    // Its page stays served (on this machine only). With the page off,
    // Zigbee2MQTT 2.14 opens its web socket without checking the token at all.
    ZIGBEE2MQTT_CONFIG_FRONTEND_DISABLE_UI_SERVING: "false",
  };
  if (s.broker.password) env.ZIGBEE2MQTT_CONFIG_MQTT_PASSWORD = s.broker.password;
  if (s.adapterType !== "auto") env.ZIGBEE2MQTT_CONFIG_SERIAL_ADAPTER = s.adapterType;
  return env;
}

/** The engine's version, from its own package.json; null when it cannot be read. */
export function engineVersion(engineDir: string): string | null {
  try {
    const v = (JSON.parse(readFileSync(join(engineDir, "zigbee2mqtt", "package.json"), "utf8")) as { version?: unknown }).version;
    return typeof v === "string" ? v : null;
  } catch {
    return null;
  }
}

/**
 * The port and token for Zigbee2MQTT. The token is made once and kept, so a
 * browser that signed in to Zigbee2MQTT's page stays signed in across
 * restarts. Zigbee2MQTT is given it at each start and, as it does with every
 * setting it is given, writes it into its configuration.yaml. The port is
 * any free one, new at each start.
 */
/** Whether a port can be listened on from the network right now. */
export function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = createServer();
    srv.once("error", () => resolve(false));
    srv.listen(port, "0.0.0.0", () => srv.close(() => resolve(true)));
  });
}

export async function linkSecrets(dataDir: string): Promise<{ port: number; token: string }> {
  const file = join(dataDir, "page-token");
  let token = "";
  try {
    token = readFileSync(file, "utf8").trim();
  } catch {
    // None yet: made below.
  }
  if (!/^[0-9a-f]{48}$/.test(token)) {
    token = randomBytes(24).toString("hex");
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(file, `${token}\n`, { mode: 0o600 });
  }
  return { port: await freePort(), token };
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const a = srv.address();
      srv.close(() => (a && typeof a === "object" ? resolve(a.port) : reject(new Error("no free port on this machine"))));
    });
  });
}

/** A line of Zigbee2MQTT's console log: its level, and the text without its date. */
export function logLine(line: string): { level: LogLevel; text: string } {
  // It colors the level for a terminal.
  const plain = line.replace(/\u001b\[[0-9;]*m/g, "").trim();
  const m = /^\[[^\]]*\]\s*(debug|info|warning|warn|error):\s*(.*)$/i.exec(plain);
  if (!m) return { level: "info", text: plain };
  const l = m[1].toLowerCase();
  return { level: l === "warning" ? "warn" : (l as LogLevel), text: m[2] };
}

const MAX_BACKOFF_MS = 60_000;
/** A run this long was a working one: the next restart is prompt again. */
const HEALTHY_MS = 120_000;

export type EngineState = "stopped" | "starting" | "running" | "failing";

export class Engine {
  private child: ChildProcess | null = null;
  private retry: NodeJS.Timeout | null = null;
  private backoff = 2_000;
  private closed = false;
  private startedAt = 0;
  private fails = 0;
  /** The first error it printed in this run, which is usually why it stopped. */
  private lastTrouble = "";
  state: EngineState = "stopped";
  /** Why it last stopped, for a person; empty while it runs. */
  why = "";

  constructor(private readonly settings: EngineSettings, private readonly log: Log, private readonly onChange: () => void) {}

  get version(): string | null {
    return engineVersion(this.settings.engineDir);
  }

  start(): void {
    const s = this.settings;
    // Only this plugin may read it: Zigbee2MQTT keeps the network key here.
    mkdirSync(s.dataDir, { recursive: true, mode: 0o700 });
    chmodSync(s.dataDir, 0o700);
    const file = join(s.dataDir, "configuration.yaml");
    if (!existsSync(file)) {
      writeFileSync(file, firstConfig(s), { mode: 0o600 });
      this.log("info", `Wrote Zigbee2MQTT's first configuration to ${file}: a new network with its own key, on the adapter at ${s.adapter}`);
    }
    this.run();
  }

  private run(): void {
    if (this.closed) return;
    const s = this.settings;
    const entry = join(s.engineDir, "zigbee2mqtt", "index.js");
    if (!existsSync(entry)) {
      this.fail(`the engine homeCore delivered has no ${entry}`);
      return;
    }
    this.state = "starting";
    this.startedAt = Date.now();
    this.lastTrouble = "";
    // Beside this file once built; from the source (the tests), in out/.
    const here = dirname(fileURLToPath(import.meta.url));
    const launcher = [join(here, "launch-engine.js"), join(here, "..", "out", "launch-engine.js")].find((f) => existsSync(f)) ?? join(here, "launch-engine.js");
    const child = spawn(process.execPath, [launcher, entry], {
      cwd: join(s.engineDir, "zigbee2mqtt"),
      env: { ...process.env, ...engineEnv(s) },
      // stdin is the pipe the launcher watches: when this plugin goes, however
      // it goes, the pipe closes and Zigbee2MQTT stops with it.
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child = child;
    this.log("info", `Starting Zigbee2MQTT ${this.version ?? ""} (process ${child.pid ?? "?"}) on the adapter at ${s.adapter}`);
    const lines = (stream: NodeJS.ReadableStream | null, fallback: LogLevel) => {
      let rest = "";
      stream?.on("data", (chunk: Buffer) => {
        const parts = (rest + chunk.toString("utf8")).split("\n");
        rest = parts.pop() ?? "";
        for (const raw of parts) {
          if (!raw.trim()) continue;
          const { level, text } = logLine(raw);
          const labelled = text !== raw.trim() || /^\[[^\]]*\]/.test(raw.trim());
          const at = !labelled && fallback === "error" ? "error" : level;
          // The first error of a run is the cause; what follows it is the
          // same failure said again, then a stack trace.
          if (!this.lastTrouble && (labelled ? at === "error" : /\bError\b/.test(text))) this.lastTrouble = text;
          this.log(at, `Zigbee2MQTT: ${text}`);
        }
      });
    };
    lines(child.stdout, "info");
    lines(child.stderr, "error");
    child.once("error", (e) => this.ended(`it could not be started: ${e.message}`));
    child.once("exit", (code, signal) => this.ended(signal ? `it was stopped by ${signal}` : `it exited with code ${code}`));
    this.onChange();
  }

  private ended(how: string): void {
    if (!this.child) return;
    this.child = null;
    if (this.closed) {
      this.state = "stopped";
      return;
    }
    if (Date.now() - this.startedAt >= HEALTHY_MS) {
      this.backoff = 2_000;
      this.fails = 0;
    }
    this.fail(this.lastTrouble ? `${how}, after saying: ${this.lastTrouble}` : how);
  }

  private fail(why: string): void {
    this.fails += 1;
    this.state = "failing";
    this.why = why;
    const wait = this.backoff;
    this.backoff = Math.min(this.backoff * 2, MAX_BACKOFF_MS);
    this.log(this.fails >= 3 ? "error" : "warn", `Zigbee2MQTT stopped: ${why}. Zigbee devices cannot be reached until it runs; starting it again in ${Math.round(wait / 1000)} s (attempt ${this.fails + 1})`);
    this.onChange();
    this.retry = setTimeout(() => {
      this.retry = null;
      this.run();
    }, wait);
  }

  /** The plugin reached it: it runs. */
  reached(): void {
    if (this.state === "running") return;
    this.state = "running";
    this.why = "";
    this.onChange();
  }

  /** Stop it and do not start it again. Resolves when it has gone. */
  stop(): Promise<void> {
    this.closed = true;
    if (this.retry) clearTimeout(this.retry);
    const child = this.child;
    if (!child) return Promise.resolve();
    return new Promise((resolve) => {
      const hard = setTimeout(() => child.kill("SIGKILL"), 10_000);
      child.once("exit", () => {
        clearTimeout(hard);
        resolve();
      });
      // Zigbee2MQTT saves its network's state on SIGTERM.
      child.kill("SIGTERM");
    });
  }
}
