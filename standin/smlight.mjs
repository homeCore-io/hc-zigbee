#!/usr/bin/env node
// A stand-in for an SMLIGHT SLZB-OS adapter's HTTP API, for building against
// without the hardware. Answers what the plugin reads, in the shapes SMLIGHT's
// manual gives (API v3, or v2 with --v2), and nothing else. It has no radio.
//
//   node standin/smlight.mjs [--port 8098] [--v2] [--login admin:secret]
//                            [--mode coordinator|router|thread_rcp|zigbee_hub]
//                            [--radio-port 6638] [--radios 1|2]
//
// With --login every request but /api/v3/health must sign in (Digest, as the
// adapter asks; Basic is taken too).

import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const port = Number(arg("port", "8098"));
const v2 = process.argv.includes("--v2");
const login = arg("login", "");
const mode = arg("mode", "coordinator");
const radioPort = Number(arg("radio-port", "6638"));
const radioCount = Number(arg("radios", "1"));
const started = Date.now();
const md5 = (s) => createHash("md5").update(s).digest("hex");
const nonce = randomBytes(12).toString("hex");

const radio = (idx) => ({
  idx, chip: idx === 0 ? "EFR32MG24" : "CC2652P7", family: idx === 0 ? "efr32" : "cc26x2", flashKb: 1536, ramKb: 256, baud: 115200,
  port: radioPort + idx * 1000, hwFlow: false, disabled: false, off: false, disableSupported: true,
  mode: idx === 0 ? mode : "thread_rcp", modes: ["coordinator", "router", "thread_rcp", "zigbee_hub", "thread_br"],
  fw: { version: 20250321, channel: "release", zs: false, oneMode: false, semver: null }, update: true, nvmErase: true,
  socket: { clients: idx === 0 ? 1 : 0, since: Math.round(started / 1000), sinceMs: Date.now() - started },
});
const temp = () => Math.round((44 + 4 * Math.sin(Date.now() / 60_000)) * 10) / 10;

const answers = {
  "/api/v3/health": () => ({ ok: true, fw: "v3.5.0" }),
  "/api/v3/system": () => ({
    model: radioCount > 1 ? "SLZB-MR1" : "SLZB-06M", devType: 27, hwRev: 104, name: "slzb-standin", fw: "v3.5.0", build: 20261126,
    chip: { model: "ESP32", cores: 2, mhz: 240, flash: 16777216 }, flags: { u: false, mr: radioCount > 1, ult: false, zhb: false, usb: false, lte: false, otbr: false, ble: false, rf: false },
    radios: radioCount, uptimeMs: Date.now() - started, time: Math.round(Date.now() / 1000), temp: temp(),
    mem: { ram: { total: 327680, free: 180000, min: 150000, largest: 110000 }, fs: { total: 1048576, used: 90000 } },
    reset: { reason: "poweron", crash: false, crashes: 0, safeMode: false, otbrCrash: false }, ota: { partition: "app1", state: "valid" },
  }),
  "/api/v3/radios": () => ({ radios: Array.from({ length: radioCount }, (_, i) => radio(i)), sockets: { usePackets: false } }),
  "/api/v3/network": () => ({
    mode: "ethernet", modes: ["ethernet", "wifi", "usb"], keepWeb: false, mdns: true, mdnsForced: false,
    ethernet: { available: true, dhcp: true, ip: "" }, wifi: { ssid: "", passwordSet: false, dhcp: true },
    status: { ethernet: { connected: true, mac: "AA:BB:CC:00:00:01", ip: "192.168.1.50", speed: 100, fullDuplex: true }, wifi: { mode: "off", connected: false, joining: false }, ap: { on: false } },
  }),
  "/ha_info": () => ({
    Info: {
      MAC: "AA:BB:CC:00:00:01", model: "SLZB-06", hostname: "slzb-standin", device_ip: "192.168.1.50", sw_version: "v2.9.8", hw_version: "v1.2", fw_channel: "release",
      coord_mode: 0, ram_total: 320, fs_total: 1024, zb_hw: "CC2652P", zb_version: 20240710, zb_type: mode === "router" ? 1 : 0, zb_channel: 11,
      radios: [{ chip_index: 0, zb_hw: "CC2652P", zb_version: 20240710, zb_type: mode === "router" ? 1 : 0 }],
    },
  }),
  "/ha_sensors": () => ({ Sensors: { esp32_temp: temp(), zb_temp: temp() - 3, uptime: Math.round((Date.now() - started) / 1000), socket_uptime: 120, ram_usage: 140, fs_used: 88, ethernet: true, wifi_connected: false, disable_leds: false, night_mode: false } }),
};

function signedIn(req) {
  if (!login) return true;
  const [user, password] = login.split(":");
  const h = req.headers.authorization ?? "";
  if (/^basic /i.test(h)) return Buffer.from(h.slice(6), "base64").toString() === login;
  if (!/^digest /i.test(h)) return false;
  const part = (k) => new RegExp(`${k}="?([^",]+)"?`).exec(h)?.[1] ?? "";
  const ha1 = md5(`${user}:slzb:${password}`);
  const ha2 = md5(`${req.method}:${part("uri")}`);
  return part("username") === user && part("nonce") === nonce && part("response") === md5(`${ha1}:${nonce}:${part("nc")}:${part("cnonce")}:auth:${ha2}`);
}

createServer((req, res) => {
  const path = (req.url ?? "/").split("?")[0];
  const send = (status, body, headers = {}) => {
    res.writeHead(status, { "content-type": "application/json", ...(login ? { auth: "enabled" } : {}), ...headers });
    res.end(JSON.stringify(body));
  };
  if (v2 && path.startsWith("/api/v3/")) return send(404, { error: "not found" });
  if (!v2 && path.startsWith("/ha_")) return send(404, { error: "not found" });
  if (path !== "/api/v3/health" && !signedIn(req)) {
    return send(401, { error: { code: "auth_required" } }, { "www-authenticate": `Digest realm="slzb", qop="auth", nonce="${nonce}"` });
  }
  if (req.method === "POST" && path === "/api/v3/system/reboot") {
    if (req.headers["x-slzb-ui"] !== "1") return send(403, { error: { code: "cross_site" } });
    console.log("reboot asked");
    return send(200, { ok: true });
  }
  if (path === "/" ) return send(200, { page: "SLZB-OS stand-in" });
  const answer = answers[path];
  return answer ? send(200, answer()) : send(404, { error: "not found" });
}).listen(port, "127.0.0.1", () => console.log(`SMLIGHT stand-in (${v2 ? "API v2" : "API v3"}${login ? ", with a login" : ""}) on 127.0.0.1:${port}`));
