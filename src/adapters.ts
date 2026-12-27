// Network Zigbee adapters: finding them, checking one answers, and reading an
// adapter's own status where its maker documents a way to.
//
// Every network adapter is a serial radio behind a TCP port, and most
// announce themselves over mDNS with the chip they carry (`radio_type`), which
// is how Zigbee2MQTT itself finds one given `mdns://<service>`. That much is
// the same for all of them and is all this needs to set one up.
//
// What differs is the adapter's own state (firmware, temperature, which mode
// a radio is in). A *driver* reads that from a maker's documented API:
//
//   smlight   SLZB-OS, HTTP. API v3 on 3.5.0 and newer, v2 before it.
//   generic   no API: what mDNS said, and a link to the adapter's own page.
//
// A maker whose only interface is its web page's private protocol (the SONOFF
// Dongle Max) stays generic on purpose: nothing here is built on an
// interface its maker has not written down.

import { createHash, randomBytes } from "node:crypto";
import { connect } from "node:net";
import { Bonjour } from "bonjour-service";
import mdns from "multicast-dns";

/** What Zigbee2MQTT 2.x takes as `serial.adapter`, with "auto" for leaving it out. */
export const ADAPTER_TYPES = ["auto", "ember", "zstack", "zoh", "deconz", "zigate", "zboss", "ezsp"] as const;
export type AdapterType = (typeof ADAPTER_TYPES)[number];

/** The `radio_type` an adapter announces, as Zigbee2MQTT's adapter name. */
export function adapterTypeOf(radio: string | undefined): AdapterType | null {
  const r = (radio ?? "").trim().toLowerCase();
  if (r === "znp") return "zstack";
  if (r === "ezsp") return "ember";
  return (ADAPTER_TYPES as readonly string[]).includes(r) && r !== "auto" ? (r as AdapterType) : null;
}

export type Maker = "smlight" | "sonoff" | "other";

export interface FoundAdapter {
  /** As it names itself, e.g. "SONOFF Dongle-M_EB7C". */
  name: string;
  maker: Maker;
  /** Its mDNS service type, e.g. "zigbee-coordinator" or "slzb-06". */
  service: string;
  host: string;
  /** Its IPv4 address when it gave one. */
  ip: string | null;
  port: number;
  /** The chip family as Zigbee2MQTT names it; null when it announced one Zigbee2MQTT does not know. */
  type: AdapterType | null;
  /** What it announced, for the screen to show when `type` is null. */
  radio: string;
  serial: string | null;
  /** `tcp://<ip or host>:<port>`: what to save as the adapter's address. */
  address: string;
}

const makerOf = (service: string, name: string): Maker =>
  /^slzb/i.test(service) || /smlight|slzb/i.test(name) ? "smlight" : /sonoff|dongle-/i.test(name) ? "sonoff" : "other";

/** One announced service as an adapter, or null when it is not one. */
export function foundFrom(s: { name?: string; type?: string; host?: string; port?: number; addresses?: string[]; txt?: Record<string, unknown> }): FoundAdapter | null {
  const radio = typeof s.txt?.radio_type === "string" ? s.txt.radio_type : "";
  if (!radio || !s.port || !s.host) return null;
  const ip = (s.addresses ?? []).find((a) => /^\d+\.\d+\.\d+\.\d+$/.test(a)) ?? null;
  const name = s.name || (typeof s.txt?.name === "string" ? s.txt.name : "") || s.host;
  const service = s.type ?? "";
  const serial = typeof s.txt?.serial_number === "string" ? s.txt.serial_number : null;
  return { name, maker: makerOf(service, name), service, host: s.host, ip, port: s.port, type: adapterTypeOf(radio), radio, serial, address: `tcp://${ip ?? s.host}:${s.port}` };
}

/**
 * The Zigbee adapters announcing themselves on this machine's network, after
 * listening for `ms`. Needs multicast, so a runtime in a bridged container
 * network finds none: that is an empty list, not an error.
 */
export function findAdapters(ms = 4000): Promise<FoundAdapter[]> {
  return new Promise((resolve, reject) => {
    const found = new Map<string, FoundAdapter>();
    let bonjour: Bonjour;
    try {
      bonjour = new Bonjour({}, (e: unknown) => reject(e instanceof Error ? e : new Error(String(e))));
    } catch (e) {
      return reject(e instanceof Error ? e : new Error(String(e)));
    }
    const browser = bonjour.find(null, (s) => {
      const a = foundFrom(s);
      if (a) found.set(`${a.host}:${a.port}`, a);
    });
    setTimeout(() => {
      browser.stop();
      bonjour.destroy();
      const list = [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
      // Some adapters (the SONOFF Dongle Max) announce their name without an
      // address. A `.local` name is of no use to a program without an mDNS
      // resolver, so ask for the address the same way the name was heard.
      void Promise.all(list.map(async (a) => (a.ip ? a : withIp(a, await resolveLocal(a.host))))).then(resolve);
    }, ms).unref();
  });
}

const withIp = (a: FoundAdapter, ip: string | null): FoundAdapter => (ip ? { ...a, ip, address: `tcp://${ip}:${a.port}` } : a);

/** The IPv4 address of a `.local` name, asked over mDNS; null when nothing answers in `ms`. */
export function resolveLocal(host: string, ms = 1500): Promise<string | null> {
  return new Promise((resolve) => {
    let m: ReturnType<typeof mdns>;
    try {
      m = mdns();
    } catch {
      return resolve(null);
    }
    const done = (ip: string | null): void => {
      clearTimeout(timer);
      m.destroy();
      resolve(ip);
    };
    const timer = setTimeout(() => done(null), ms);
    m.on("error", () => done(null));
    m.on("response", (res: { answers: { name: string; type: string; data: unknown }[]; additionals?: { name: string; type: string; data: unknown }[] }) => {
      const a = [...res.answers, ...(res.additionals ?? [])].find((r) => r.type === "A" && r.name.toLowerCase() === host.toLowerCase() && typeof r.data === "string");
      if (a) done(a.data as string);
    });
    m.query([{ name: host, type: "A" }]);
  });
}

/** The host and port of a `tcp://host:port` adapter address; null for mdns:// or a serial device. */
export function tcpTarget(address: string): { host: string; port: number } | null {
  const m = /^tcp:\/\/(\[[^\]]+\]|[^:/]+):(\d{1,5})$/i.exec(address.trim());
  return m ? { host: m[1].replace(/^\[|\]$/g, ""), port: Number(m[2]) } : null;
}

/** Whether the adapter's port takes a connection; the reason when it does not. */
export function reachable(host: string, port: number, ms = 3000): Promise<{ ok: true } | { ok: false; why: string }> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const done = (r: { ok: true } | { ok: false; why: string }): void => {
      socket.destroy();
      resolve(r);
    };
    socket.setTimeout(ms, () => done({ ok: false, why: `no answer from ${host}:${port} in ${ms / 1000} s` }));
    socket.once("connect", () => done({ ok: true }));
    socket.once("error", (e: NodeJS.ErrnoException) =>
      done({ ok: false, why: e.code === "ECONNREFUSED" ? `${host} refused the connection on port ${port}` : e.code === "ENOTFOUND" ? `the name ${host} is not known on this network` : `${host}:${port}: ${e.message}` }),
    );
  });
}

// ── An adapter's own status ─────────────────────────────────────────────────

export interface AdapterRadio {
  /** 1, 2 or 3, as the adapter numbers them. */
  n: number;
  chip: string | null;
  /** coordinator, router, thread_rcp, zigbee_hub, thread_br, …; null when it does not say. */
  mode: string | null;
  /** The TCP port a program connects to; null in a mode without one. */
  port: number | null;
  firmware: string | null;
  /** Programs connected to it now; null when it does not say. */
  clients: number | null;
}

export interface AdapterStatus {
  driver: "smlight" | "generic";
  /** Its own name, model and firmware, as far as it says. */
  name: string | null;
  model: string | null;
  firmware: string | null;
  uptime_s: number | null;
  /** Processor temperature, °C. */
  temp_c: number | null;
  link: "ethernet" | "wifi" | "usb" | null;
  /** Mbit/s on Ethernet. */
  link_speed: number | null;
  mac: string | null;
  serial: string | null;
  radios: AdapterRadio[];
  /** Its own web page. */
  page: string | null;
  /** Why its status could not be read, in words for a person; null when it was. */
  problem: string | null;
  /** True when it wants a login this plugin has not been given, or the one given is wrong. */
  needs_login: boolean;
}

export const emptyStatus = (driver: AdapterStatus["driver"], page: string | null): AdapterStatus => ({
  driver, name: null, model: null, firmware: null, uptime_s: null, temp_c: null, link: null, link_speed: null, mac: null, serial: null, radios: [], page, problem: null, needs_login: false,
});

export interface Login {
  user: string;
  password: string;
}

class HttpProblem extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const md5 = (s: string): string => createHash("md5").update(s).digest("hex");

/** The Authorization header answering a Digest challenge (RFC 7616, MD5, qop=auth). */
export function digestHeader(challenge: string, method: string, path: string, login: Login, cnonce = randomBytes(8).toString("hex")): string | null {
  if (!/^digest\s/i.test(challenge)) return null;
  const part = (k: string): string => new RegExp(`${k}="?([^",]+)"?`, "i").exec(challenge)?.[1] ?? "";
  const realm = part("realm");
  const nonce = part("nonce");
  if (!nonce) return null;
  const qop = /(^|[\s,"])auth([\s,"]|$)/.test(part("qop")) ? "auth" : "";
  const opaque = part("opaque");
  const ha1 = md5(`${login.user}:${realm}:${login.password}`);
  const ha2 = md5(`${method}:${path}`);
  const nc = "00000001";
  const response = qop ? md5(`${ha1}:${nonce}:${nc}:${cnonce}:${qop}:${ha2}`) : md5(`${ha1}:${nonce}:${ha2}`);
  return [
    `Digest username="${login.user}"`, `realm="${realm}"`, `nonce="${nonce}"`, `uri="${path}"`, `response="${response}"`,
    ...(qop ? [`qop=${qop}`, `nc=${nc}`, `cnonce="${cnonce}"`] : []),
    ...(opaque ? [`opaque="${opaque}"`] : []),
  ].join(", ");
}

/** GET (or POST) JSON from an adapter, signing in by Digest, or Basic when it asks for that. */
async function http(base: string, path: string, login: Login | null, method: "GET" | "POST" = "GET", ms = 5000): Promise<unknown> {
  const call = (auth?: string): Promise<Response> =>
    fetch(`${base}${path}`, {
      method,
      // SLZB-OS refuses a write that could have come from another site's page without this.
      headers: { accept: "application/json", ...(method === "POST" ? { "X-SLZB-UI": "1", "content-type": "application/json" } : {}), ...(auth ? { authorization: auth } : {}) },
      ...(method === "POST" ? { body: "{}" } : {}),
      signal: AbortSignal.timeout(ms),
    });
  let res = await call();
  if (res.status === 401 && login) {
    const challenge = res.headers.get("www-authenticate") ?? "";
    await res.arrayBuffer().catch(() => undefined);
    const auth = digestHeader(challenge, method, path, login) ?? `Basic ${Buffer.from(`${login.user}:${login.password}`).toString("base64")}`;
    res = await call(auth);
  }
  if (!res.ok) {
    await res.arrayBuffer().catch(() => undefined);
    throw new HttpProblem(res.status, `HTTP ${res.status}`);
  }
  return res.json();
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** SLZB-OS radio firmware comes as a date number (20250321); shown as a date. */
const radioFirmware = (v: unknown): string | null => {
  const s = typeof v === "number" ? String(v) : str(v);
  return s && /^\d{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6)}` : s;
};

/** SLZB-OS 3.5.0 and newer: /api/v3/system, /radios and /network. */
export function smlightV3(system: unknown, radios: unknown, network: unknown, page: string): AdapterStatus {
  const sys = obj(system);
  const net = obj(network);
  const eth = obj(obj(net.status).ethernet);
  const mode = str(net.mode);
  const out = emptyStatus("smlight", page);
  out.name = str(sys.name);
  out.model = str(sys.model);
  out.firmware = str(sys.fw);
  out.uptime_s = num(sys.uptimeMs) === null ? null : Math.round((sys.uptimeMs as number) / 1000);
  out.temp_c = num(sys.temp);
  out.link = mode === "ethernet" || mode === "wifi" || mode === "usb" ? mode : null;
  out.link_speed = out.link === "ethernet" ? num(eth.speed) : null;
  out.mac = str(eth.mac);
  const list = Array.isArray(obj(radios).radios) ? (obj(radios).radios as unknown[]) : [];
  out.radios = list.map((r, i) => {
    const o = obj(r);
    return {
      n: (num(o.idx) ?? i) + 1,
      chip: str(o.chip),
      mode: o.off === true ? "off" : str(o.mode),
      port: num(o.port),
      firmware: radioFirmware(obj(o.fw).semver ?? obj(o.fw).version),
      clients: num(obj(o.socket).clients),
    };
  });
  return out;
}

/** SLZB-OS before 3.5.0: /ha_info and /ha_sensors. */
export function smlightV2(info: unknown, sensors: unknown, page: string): AdapterStatus {
  const i = obj(obj(info).Info);
  const s = obj(obj(sensors).Sensors);
  const out = emptyStatus("smlight", page);
  out.name = str(i.hostname);
  out.model = str(i.model);
  out.firmware = str(i.sw_version);
  out.uptime_s = num(s.uptime);
  out.temp_c = num(s.esp32_temp);
  out.link = i.coord_mode === 0 ? "ethernet" : i.coord_mode === 1 ? "wifi" : i.coord_mode === 2 ? "usb" : null;
  out.mac = str(i.MAC);
  const list = Array.isArray(i.radios) && i.radios.length ? (i.radios as unknown[]) : [i];
  const sockets = [s.socket_uptime, s.socket2_uptime, s.socket3_uptime];
  out.radios = list.map((r, n) => {
    const o = obj(r);
    const up = num(sockets[n]);
    return {
      n: (num(o.chip_index) ?? n) + 1,
      chip: str(o.zb_hw),
      // 0 coordinator, 1 router, 2 Thread, as SLZB-OS has numbered them.
      mode: o.zb_type === 0 ? "coordinator" : o.zb_type === 1 ? "router" : o.zb_type === 2 ? "thread_rcp" : null,
      port: null,
      firmware: radioFirmware(o.zb_version),
      clients: up === null ? null : up > 0 ? 1 : 0,
    };
  });
  return out;
}

/**
 * Whether the thing at `host` is an SLZB-OS adapter, by its unauthenticated
 * health answer (v3) or its info answer (v2, which may want a login: a 401
 * with SLZB-OS's `auth` header counts).
 */
export async function isSmlight(host: string): Promise<boolean> {
  const base = `http://${host}`;
  try {
    const h = obj(await http(base, "/api/v3/health", null, "GET", 3000));
    if (h.ok === true && typeof h.fw === "string") return true;
  } catch {
    // Not v3: an older SLZB-OS, or something else.
  }
  try {
    const res = await fetch(`${base}/ha_info`, { signal: AbortSignal.timeout(3000) });
    const body = res.ok ? obj(await res.json().catch(() => null)) : null;
    await (body ? Promise.resolve() : res.arrayBuffer().catch(() => undefined));
    return res.headers.get("auth") === "enabled" || Boolean(body && body.Info);
  } catch {
    return false;
  }
}

/** An SLZB-OS adapter's status. Never throws: what went wrong is in `problem`. */
export async function readSmlight(host: string, login: Login | null): Promise<AdapterStatus> {
  const base = `http://${host}`;
  const page = `${base}/`;
  const failed = (e: unknown): AdapterStatus => {
    const out = emptyStatus("smlight", page);
    if (e instanceof HttpProblem && (e.status === 401 || e.status === 403)) {
      out.needs_login = true;
      out.problem = login ? "it refused the login saved for it" : "it asks for its web page's login";
    } else if (e instanceof HttpProblem && e.status === 429) {
      out.needs_login = true;
      out.problem = "it is refusing sign-ins for a minute after several wrong ones";
    } else {
      out.problem = e instanceof Error ? (e.name === "TimeoutError" ? "it did not answer in time" : e.message) : String(e);
    }
    return out;
  };
  let v3 = false;
  try {
    v3 = obj(await http(base, "/api/v3/health", null, "GET", 3000)).ok === true;
  } catch {
    v3 = false;
  }
  try {
    // One request at a time: SLZB-OS answers one, and asks for no more than one a second.
    if (v3) {
      const system = await http(base, "/api/v3/system", login);
      const radios = await http(base, "/api/v3/radios", login);
      const network = await http(base, "/api/v3/network", login);
      return smlightV3(system, radios, network, page);
    }
    const info = await http(base, "/ha_info", login);
    const sensors = await http(base, "/ha_sensors", login);
    return smlightV2(info, sensors, page);
  } catch (e) {
    return failed(e);
  }
}

/** Restart an SLZB-OS adapter. Its radio drops every connection, Zigbee2MQTT's included. */
export async function restartSmlight(host: string, login: Login | null): Promise<void> {
  const base = `http://${host}`;
  let v3 = false;
  try {
    v3 = obj(await http(base, "/api/v3/health", null, "GET", 3000)).ok === true;
  } catch {
    v3 = false;
  }
  if (v3) await http(base, "/api/v3/system/reboot", login, "POST");
  else await http(base, "/api2?action=4&cmd=3", login);
}

/** Whether anything answers HTTP at `host`, for a link to the adapter's own page. */
export async function hasPage(host: string): Promise<boolean> {
  try {
    const res = await fetch(`http://${host}/`, { signal: AbortSignal.timeout(3000), redirect: "manual" });
    await res.arrayBuffer().catch(() => undefined);
    return res.status < 500;
  } catch {
    return false;
  }
}
