// The plugin's config file: homeCore's [homecore] table, and its own [zigbee].
//
//   [zigbee]
//   mode    = "own"                  # "own": a Zigbee2MQTT you run. "builtin": homeCore runs it.
//   address = "192.168.1.20:8080"    # where you open Zigbee2MQTT's page; ws:// or wss:// may be given
//   token   = ""                     # only if frontend.auth_token is set in Zigbee2MQTT
//   adapter      = "192.168.1.50:6638"   # built in: where the Zigbee adapter is (network adapters)
//   page         = false                 # built in: open Zigbee2MQTT's own page to the network
//   page_port    = 8485                  # built in: the port that page is on (a copy's default is one up: 8486, 8487)
//   adapter_user = ""                    # built in: the login of the adapter's own page, to show its status (SMLIGHT)
//   adapter_password = ""
//   adapter_page = ""                    # built in: where the adapter's own page is, when not at its address on port 80
//   adapter_type = "auto"                # built in: ember, zstack, deconz, zigate or zboss if it is not found by itself

import { readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parse } from "smol-toml";
import { ADAPTER_TYPES, adapterPort, type AdapterType } from "./engine.js";

export const PLUGIN_ID = "plugin.zigbee";

export interface HomecoreSettings {
  brokerHost: string;
  brokerPort: number;
  pluginId: string;
  password?: string;
}

export interface ZigbeeSettings {
  mode: "own" | "builtin";
  /** The web socket to connect to, without the token; empty until an address is set. */
  url: string;
  token: string;
  /** Built in: the adapter as Zigbee2MQTT wants it (tcp://host:port); empty until set. */
  adapter: string;
  adapterType: AdapterType;
  /** Built in: the login of the adapter's own page, for reading its status; empty when it has none. */
  adapterUser: string;
  adapterPassword: string;
  /** Built in: `host` or `host:port` of the adapter's own page when it is not the adapter's address on port 80. */
  adapterPage: string;
  /** Built in: whether Zigbee2MQTT's own page is open to the network, and its port. */
  page: boolean;
  pagePort: number;
  dataDir: string;
}

export interface Config {
  path: string;
  homecore: HomecoreSettings;
  zigbee: ZigbeeSettings;
}

/** `<root>/plugins/<id>/data` under a runtime (it outlives versions); `data/` beside a config run by hand. */
export function dataDirFor(configPath: string, pluginId: string): string {
  const versionDir = dirname(resolve(configPath));
  const pluginDir = dirname(versionDir);
  if (basename(pluginDir) === pluginId) return join(pluginDir, "data");
  return join(versionDir, pluginId === PLUGIN_ID ? "data" : `data-${pluginId.replace(/^plugin\./, "")}`);
}

/**
 * The web socket for an address as a person types it: `host:8080`,
 * `http://host:8080/z2m`, `wss://host/api`. Zigbee2MQTT serves it at `api`
 * under its page's base path.
 */
export function socketUrl(address: string): string {
  const a = address.trim();
  if (!a) return "";
  const withScheme = /^[a-z]+:\/\//i.test(a) ? a : `ws://${a}`;
  let u: URL;
  try {
    u = new URL(withScheme);
  } catch {
    throw new Error(`[zigbee] address "${address}" is not an address; give the one you open Zigbee2MQTT's page at, such as 192.168.1.20:8080`);
  }
  if (u.protocol === "http:") u.protocol = "ws:";
  else if (u.protocol === "https:") u.protocol = "wss:";
  else if (u.protocol !== "ws:" && u.protocol !== "wss:") throw new Error(`[zigbee] address "${address}" must be http, https, ws or wss`);
  if (!/\/api\/?$/.test(u.pathname)) u.pathname = `${u.pathname.replace(/\/$/, "")}/api`;
  u.search = "";
  u.hash = "";
  return u.toString();
}

function adapterTypeOf(v: unknown): AdapterType {
  if (v === undefined || v === "") return "auto";
  if (!(ADAPTER_TYPES as readonly unknown[]).includes(v)) throw new Error(`[zigbee] adapter_type must be one of ${ADAPTER_TYPES.join(", ")}`);
  return v as AdapterType;
}

/** Where Zigbee2MQTT's own page is served when it is opened to the network. */
export const DEFAULT_PAGE_PORT = 8485;

/**
 * What a copy of the plugin adds to the package's name: `-2` for
 * plugin.zigbee-2, `-barn` for a copy named plugin.barn, nothing for the
 * first. homeCore marks a copy's MQTT topics the same way
 * (hc_api::topic_access::copy_branches), so the two must agree.
 */
export function copyMark(pluginId: string): string {
  if (pluginId === PLUGIN_ID) return "";
  const base = PLUGIN_ID.replace(/^plugin\./, "");
  const instance = pluginId.replace(/^plugin\./, "");
  const rest = instance.startsWith(`${base}-`) ? instance.slice(base.length) : "";
  return rest.length > 1 ? rest : `-${instance}`;
}

/** The MQTT topics a built-in Zigbee2MQTT speaks under: each copy has its own, which homeCore's broker gives it alone. */
export function baseTopicFor(pluginId: string): string {
  return `zigbee2mqtt${copyMark(pluginId)}`;
}

/** A copy's page port when none is set: 8486 for the second, 8487 for the third, so two networks' pages never start on one port. */
export function defaultPagePort(pluginId: string): number {
  const n = /^-(\d{1,2})$/.exec(copyMark(pluginId));
  return DEFAULT_PAGE_PORT + (n ? Number(n[1]) - 1 : 0);
}

export function parseConfig(text: string, path: string): Config {
  const doc = parse(text) as Record<string, unknown>;
  const hc = (doc.homecore ?? {}) as Record<string, unknown>;
  const z = (doc.zigbee ?? {}) as Record<string, unknown>;
  const pluginId = typeof hc.plugin_id === "string" && hc.plugin_id ? hc.plugin_id : PLUGIN_ID;
  const mode = z.mode === undefined ? "own" : z.mode;
  if (mode !== "own" && mode !== "builtin") throw new Error('[zigbee] mode must be "own" or "builtin"');
  for (const k of ["address", "token", "adapter", "adapter_type", "adapter_user", "adapter_password", "adapter_page"]) if (z[k] !== undefined && typeof z[k] !== "string") throw new Error(`[zigbee] ${k} must be a string`);
  if (z.page !== undefined && typeof z.page !== "boolean") throw new Error("[zigbee] page must be true or false");
  const pagePort = z.page_port === undefined ? defaultPagePort(pluginId) : z.page_port;
  if (typeof pagePort !== "number" || !Number.isInteger(pagePort) || pagePort < 1024 || pagePort > 65535) throw new Error("[zigbee] page_port must be a port from 1024 to 65535");
  return {
    path,
    homecore: {
      brokerHost: typeof hc.broker_host === "string" ? hc.broker_host : (process.env.HC_BROKER_HOST ?? "127.0.0.1"),
      brokerPort: typeof hc.broker_port === "number" ? hc.broker_port : Number(process.env.HC_BROKER_PORT ?? 1883),
      pluginId,
      password: typeof hc.password === "string" ? hc.password : process.env.HC_PLUGIN_PASSWORD,
    },
    zigbee: {
      mode,
      url: socketUrl((z.address as string | undefined) ?? ""),
      token: (z.token as string | undefined) ?? "",
      adapter: adapterPort((z.adapter as string | undefined) ?? ""),
      adapterType: adapterTypeOf(z.adapter_type),
      adapterUser: (z.adapter_user as string | undefined) ?? "",
      adapterPassword: (z.adapter_password as string | undefined) ?? "",
      adapterPage: ((z.adapter_page as string | undefined) ?? "").trim().replace(/^https?:\/\//i, "").replace(/\/+$/, ""),
      page: z.page === true,
      pagePort,
      dataDir: dataDirFor(path, pluginId),
    },
  };
}

export function loadConfig(path: string): Config {
  return parseConfig(readFileSync(path, "utf8"), path);
}
