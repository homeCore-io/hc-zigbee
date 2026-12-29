#!/usr/bin/env node
// A Zigbee2MQTT stand-in: its web socket, with virtual devices, so hc-zigbee
// is never tested against a real Zigbee network. Development only; not part
// of the artifact.
//
//   node standin/standin.mjs [--port 8099] [--token SECRET] [--availability]
//
// It starts from what a real Zigbee2MQTT 2.14 sent on connect (capture.json:
// bridge info with its settings schema, one SONOFF sensor) and adds a color
// light, a metering plug, a door sensor, a remote and a two-gang switch.
// `<name>/set` changes a device the way the real thing would, and the usual
// `bridge/request/…` are answered. Change a reading while it runs with a JSON
// line on stdin:
//
//   {"device": "Front door", "contact": false}
//   {"device": "Desk remote", "action": "on"}
//   {"device": "Hall plug", "availability": "offline"}
//   {"device": "Hall plug", "refuse": true}        the next set fails, as a device out of reach does
//   {"join": "door"}                              a new door sensor pairs

import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { WebSocketServer } from "ws";

const num = (name, property, unit, extra = {}) => ({ access: 1, label: name[0].toUpperCase() + name.slice(1), name, property, type: "numeric", unit, ...extra });
const LQI = num("linkquality", "linkquality", "lqi", { category: "diagnostic", value_max: 255, value_min: 0 });
const onOff = (property = "state", endpoint) => ({ access: 7, label: "State", name: "state", property, type: "binary", value_off: "OFF", value_on: "ON", value_toggle: "TOGGLE", ...(endpoint ? { endpoint } : {}) });

const EXTRA = [
  {
    ieee_address: "0x0017880100000001", friendly_name: "Kitchen strip", type: "Router", power_source: "Mains (single phase)",
    manufacturer: "Signify", model_id: "LCL001", software_build_id: "1.93.11",
    definition: {
      vendor: "Philips", model: "8718699703424", description: "Hue white and color ambiance LightStrip plus", supports_ota: true,
      exposes: [{
        type: "light", features: [
          onOff(),
          { access: 7, label: "Brightness", name: "brightness", property: "brightness", type: "numeric", value_max: 254, value_min: 0 },
          { access: 7, label: "Color temp", name: "color_temp", property: "color_temp", type: "numeric", unit: "mired", value_max: 500, value_min: 150 },
          { access: 7, label: "Color (X/Y)", name: "color_xy", property: "color", type: "composite", features: [{ name: "x", property: "x", type: "numeric" }, { name: "y", property: "y", type: "numeric" }] },
          { access: 7, label: "Color (HS)", name: "color_hs", property: "color", type: "composite", features: [] },
        ],
      }, { access: 7, label: "Power-on behavior", name: "power_on_behavior", property: "power_on_behavior", type: "enum", values: ["off", "on", "toggle", "previous"], category: "config" }, LQI],
    },
    state: { state: "ON", brightness: 152, color_mode: "color_temp", color_temp: 370, color: { x: 0.45, y: 0.41 }, power_on_behavior: "previous", linkquality: 221 },
  },
  {
    ieee_address: "0x00124b0000000002", friendly_name: "Hall plug", type: "Router", power_source: "Mains (single phase)",
    manufacturer: "SONOFF", model_id: "S31ZB",
    definition: {
      vendor: "SONOFF", model: "S31ZB", description: "Zigbee smart plug (US version)",
      exposes: [{ type: "switch", features: [onOff()] }, num("power", "power", "W"), num("energy", "energy", "kWh"), num("voltage", "voltage", "V"), num("current", "current", "A"), LQI],
    },
    state: { state: "OFF", power: 0, energy: 12.5, voltage: 121, current: 0, linkquality: 168 },
  },
  {
    ieee_address: "0x00158d0000000003", friendly_name: "Front door", type: "EndDevice", power_source: "Battery",
    manufacturer: "LUMI", model_id: "lumi.sensor_magnet.aq2",
    definition: {
      vendor: "Aqara", model: "MCCGQ11LM", description: "Door and window sensor",
      exposes: [
        num("battery", "battery", "%", { category: "diagnostic", value_max: 100, value_min: 0 }),
        { access: 1, label: "Contact", name: "contact", property: "contact", type: "binary", value_off: true, value_on: false },
        num("device_temperature", "device_temperature", "°C", { category: "diagnostic" }), LQI,
      ],
    },
    state: { contact: true, battery: 97, device_temperature: 22, linkquality: 118 },
  },
  {
    ieee_address: "0x000b57fffe000004", friendly_name: "Desk remote", type: "EndDevice", power_source: "Battery",
    manufacturer: "IKEA of Sweden", model_id: "Remote Control N2",
    definition: {
      vendor: "IKEA", model: "E2001/E2002", description: "STYRBAR remote control",
      exposes: [
        num("battery", "battery", "%", { category: "diagnostic", value_max: 100, value_min: 0 }),
        { access: 1, label: "Action", name: "action", property: "action", type: "enum", values: ["on", "off", "brightness_move_up", "brightness_stop", "arrow_left_click", "arrow_right_click"] }, LQI,
      ],
    },
    state: { battery: 74, linkquality: 131 },
  },
  {
    ieee_address: "0xa4c1380000000005", friendly_name: "Garage switch", type: "Router", power_source: "Mains (single phase)",
    manufacturer: "_TZ3000_test", model_id: "TS0012",
    definition: {
      vendor: "Tuya", model: "TS0012", description: "Smart light switch, 2 gang",
      exposes: [{ type: "switch", endpoint: "left", features: [onOff("state_left", "left")] }, { type: "switch", endpoint: "right", features: [onOff("state_right", "right")] }, LQI],
    },
    state: { state_left: "OFF", state_right: "ON", linkquality: 140 },
  },
];

/** Start the stand-in. Returns `{port, url, close(), say(line), devices}`. */
export async function startStandin({ port = 0, token = "", availability = false, quiet = true } = {}) {
  const here = dirname(fileURLToPath(import.meta.url));
  const capture = JSON.parse(readFileSync(join(here, "capture.json"), "utf8"));
  const info = structuredClone(capture["bridge/info"]);
  info.config.availability.enabled = availability;
  const captured = capture["bridge/devices"];
  const devices = [...structuredClone(captured), ...EXTRA.map(({ state: _s, ...d }) => ({ disabled: false, interview_completed: true, interview_state: "SUCCESSFUL", interviewing: false, supported: true, network_address: 1, endpoints: {}, ...structuredClone(d) }))];
  // What the added devices' radios look like: endpoints, what they report and what they are bound to.
  const coordinator = devices.find((d) => d.type === "Coordinator").ieee_address;
  const toCoordinator = (cluster) => ({ cluster, target: { type: "endpoint", ieee_address: coordinator, endpoint: 1 } });
  const report = (cluster, attribute, min, max, change) => ({ cluster, attribute, minimum_report_interval: min, maximum_report_interval: max, reportable_change: change });
  const named = (name) => devices.find((d) => d.friendly_name === name);
  named("Kitchen strip").endpoints = { 11: { clusters: { input: ["genBasic", "genOnOff", "genLevelCtrl", "lightingColorCtrl", "genScenes"], output: ["genOta"] }, scenes: [], bindings: ["genOnOff", "genLevelCtrl", "lightingColorCtrl"].map(toCoordinator), configured_reportings: [report("genOnOff", "onOff", 0, 3600, 0), report("genLevelCtrl", "currentLevel", 3, 3600, 1), report("lightingColorCtrl", "colorTemperature", 3, 3600, 1)] } };
  named("Kitchen strip").definition.options = [
    { access: 2, label: "Transition", name: "transition", property: "transition", type: "numeric", value_min: 0, value_step: 0.1, unit: "s", description: "Controls the transition time (in seconds) of on/off, brightness, color temperature (if applicable) and color (if applicable) changes. Defaults to `0` (no transition)." },
    { access: 2, label: "Color sync", name: "color_sync", property: "color_sync", type: "binary", value_on: true, value_off: false, description: "When enabled colors will be synced, e.g. if the light supports both color x/y and color temperature a conversion from color x/y to color temperature will be done when setting the x/y color (default true)." },
    { access: 2, label: "State action", name: "state_action", property: "state_action", type: "binary", value_on: true, value_off: false, description: "State actions will also be published as 'action' when true (default false)." },
  ];
  named("Hall plug").endpoints = { 1: { clusters: { input: ["genBasic", "genOnOff", "haElectricalMeasurement", "seMetering"], output: ["genOta"] }, scenes: [], bindings: ["genOnOff", "haElectricalMeasurement"].map(toCoordinator), configured_reportings: [report("genOnOff", "onOff", 0, 3600, 0), report("haElectricalMeasurement", "activePower", 10, 3600, 5)] } };
  named("Desk remote").endpoints = { 1: { clusters: { input: ["genBasic", "genPowerCfg"], output: ["genOnOff", "genLevelCtrl", "genScenes", "genOta"] }, scenes: [], bindings: [toCoordinator("genPowerCfg"), ...["genOnOff", "genLevelCtrl"].map((cluster) => ({ cluster, target: { type: "endpoint", ieee_address: named("Kitchen strip").ieee_address, endpoint: 11 } }))], configured_reportings: [report("genPowerCfg", "batteryPercentageRemaining", 3600, 62000, 0)] } };
  named("Desk remote").definition.options = [{ access: 2, label: "Simulated brightness", name: "simulated_brightness", property: "simulated_brightness", type: "composite", description: "Simulate a brightness value.", features: [] }];
  const groups = [{ id: 1, friendly_name: "Kitchen lights", members: [{ ieee_address: named("Kitchen strip").ieee_address, endpoint: 11 }], scenes: [{ id: 1, name: "Evening" }] }];
  const groupStates = new Map([[1, { state: "ON", brightness: 152, color_temp: 370 }]]);
  const sensor = captured.find((d) => d.type !== "Coordinator");
  const states = new Map([[sensor.ieee_address, structuredClone(capture[sensor.friendly_name] ?? {})], ...EXTRA.map((d) => [d.ieee_address, structuredClone(d.state)])]);
  const online = new Map(devices.map((d) => [d.ieee_address, true]));
  const refuse = new Set();
  const say = (...a) => { if (!quiet) console.log(...a); };

  const http = createServer((_req, res) => { res.writeHead(404); res.end(); });
  const wss = new WebSocketServer({ noServer: true });
  http.on("upgrade", (req, socket, head) => {
    const u = new URL(req.url ?? "/", "http://x");
    if (!u.pathname.endsWith("/api")) { socket.write("HTTP/1.1 404 Not Found\r\n\r\n"); return socket.destroy(); }
    if (token && u.searchParams.get("token") !== token) { socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n"); return socket.destroy(); }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws));
  });

  const all = (topic, payload) => { const m = JSON.stringify({ topic, payload }); for (const c of wss.clients) if (c.readyState === 1) c.send(m); };
  const byName = (name) => devices.find((d) => d.friendly_name === name && d.type !== "Coordinator");
  const find = (id) => devices.find((d) => d.type !== "Coordinator" && (d.ieee_address === id || d.friendly_name === id));
  const publish = (d) => all(d.friendly_name, states.get(d.ieee_address) ?? {});

  function set(d, payload) {
    if (refuse.delete(d.ieee_address) || online.get(d.ieee_address) === false) {
      return all("bridge/logging", { level: "error", message: `z2m: Publish 'set' 'state' to '${d.friendly_name}' failed: 'ZCL command 0x${d.ieee_address.slice(2)}/1 genOnOff.on({}) failed (Delivery failed)'`, namespace: "z2m" });
    }
    const s = states.get(d.ieee_address) ?? {};
    for (const [k, v] of Object.entries(payload)) {
      if (k === "transition") continue;
      if (/^state/.test(k) && v === "TOGGLE") s[k] = s[k] === "ON" ? "OFF" : "ON";
      else if (k === "brightness") { s.brightness = v; s.state = "ON"; }
      else if (k === "color_temp") { s.color_temp = v; s.color_mode = "color_temp"; s.state = "ON"; }
      else if (k === "color") { s.color = v; s.color_mode = "xy"; s.state = "ON"; }
      else s[k] = v;
    }
    if (typeof s.power === "number" && "state" in payload) s.power = s.state === "ON" ? 38 : 0;
    states.set(d.ieee_address, s);
    publish(d);
  }

  function request(what, p) {
    const reply = (data, error) => all(`bridge/response/${what}`, { data: data ?? {}, status: error ? "error" : "ok", ...(error ? { error } : {}), ...(p.transaction !== undefined ? { transaction: p.transaction } : {}) });
    if (what === "permit_join") {
      info.permit_join = p.time > 0;
      if (p.time > 0) info.permit_join_end = Date.now() + p.time * 1000; else delete info.permit_join_end;
      all("bridge/info", info);
      return reply({ time: p.time });
    }
    if (what === "health_check") return reply({ healthy: true });
    if (what === "restart") {
      info.restart_required = false;
      reply({});
      // As a restart does: every client is dropped and connects again.
      return setTimeout(() => { for (const c of wss.clients) c.terminate(); }, 300);
    }
    if (what === "options") {
      const schemaAt = (path) => path.reduce((n, k) => n?.properties?.[k], info.config_schema);
      let restart = false;
      const merge = (into, from, path) => {
        for (const [k, v] of Object.entries(from)) {
          const node = schemaAt([...path, k]);
          if (v && typeof v === "object" && !Array.isArray(v) && node?.properties) merge(into[k] ??= {}, v, [...path, k]);
          else {
            // A secret is taken and never said again, as Zigbee2MQTT does.
            if (/(password|auth_token)$/.test(k)) delete into[k]; else if (v === null) delete into[k]; else into[k] = v;
            if (node?.requiresRestart || path.some((_, i) => schemaAt(path.slice(0, i + 1))?.requiresRestart)) restart = true;
          }
        }
      };
      merge(info.config, p.options ?? {}, []);
      if (restart) info.restart_required = true;
      all("bridge/info", info);
      return reply({ restart_required: restart });
    }
    if (what === "device/rename") {
      const d = find(p.from);
      if (!d) return reply({}, `Device '${p.from}' does not exist`);
      if (byName(p.to)) return reply({}, `friendly_name '${p.to}' is already in use`);
      d.friendly_name = p.to;
      all("bridge/devices", devices);
      reply({ from: p.from, to: p.to, homeassistant_rename: false });
      return publish(d);
    }
    if (what === "device/remove") {
      const d = find(p.id);
      if (!d) return reply({}, `Device '${p.id}' does not exist`);
      if (online.get(d.ieee_address) === false && !p.force) return reply({}, `Failed to remove device '${d.friendly_name}' (no response)`);
      devices.splice(devices.indexOf(d), 1);
      states.delete(d.ieee_address);
      all("bridge/devices", devices);
      return reply({ id: p.id, block: false, force: !!p.force });
    }
    if (what.startsWith("group/")) {
      const g = groups.find((x) => x.friendly_name === (p.group ?? p.id ?? p.from) || x.id === (p.group ?? p.id ?? p.from));
      const done = (data) => { all("bridge/groups", groups); return reply(data); };
      if (what === "group/add") {
        if (groups.some((x) => x.friendly_name === p.friendly_name)) return reply({}, `friendly_name '${p.friendly_name}' is already in use`);
        const id = p.id ?? Math.max(0, ...groups.map((x) => x.id)) + 1;
        groups.push({ id, friendly_name: p.friendly_name, members: [], scenes: [] });
        return done({ id, friendly_name: p.friendly_name });
      }
      if (!g) return reply({}, `Group '${p.group ?? p.id ?? p.from}' does not exist`);
      if (what === "group/remove") { groups.splice(groups.indexOf(g), 1); return done({ id: p.id, force: !!p.force }); }
      if (what === "group/rename") {
        if (groups.some((x) => x.friendly_name === p.to)) return reply({}, `friendly_name '${p.to}' is already in use`);
        g.friendly_name = p.to;
        return done({ from: p.from, to: p.to, homeassistant_rename: false });
      }
      if (what === "group/members/add" || what === "group/members/remove") {
        const d = find(p.device);
        if (!d) return reply({}, `Device '${p.device}' does not exist`);
        if (online.get(d.ieee_address) === false) return reply({}, `Failed to ${what.endsWith("add") ? "add" : "remove"} '${d.friendly_name}' ${what.endsWith("add") ? "to" : "from"} '${g.friendly_name}' (Delivery failed)`);
        g.members = g.members.filter((m) => m.ieee_address !== d.ieee_address);
        if (what.endsWith("add")) g.members.push({ ieee_address: d.ieee_address, endpoint: Number(Object.keys(d.endpoints)[0] ?? 1) });
        return done({ device: p.device, endpoint: p.endpoint ?? "default", group: p.group });
      }
    }
    if (what === "install_code/add") return typeof p.value === "string" && p.value.length >= 8 ? reply({ value: p.value }) : reply({}, "Invalid install code");
    // Not a real archive: the bytes "PK" and a note, enough to be kept as a file.
    if (what === "backup") return setTimeout(() => reply({ zip: Buffer.from("PK stand-in backup of Zigbee2MQTT data").toString("base64") }), 400);
    if (what === "device/ota_update/check" || what === "device/ota_update/update") {
      const d = find(p.id);
      if (!d) return reply({}, `Device '${p.id}' does not exist`);
      if (!d.definition?.supports_ota) return reply({}, `Device '${d.friendly_name}' does not support OTA updates`);
      if (online.get(d.ieee_address) === false) return reply({}, `Failed to check if update available for '${d.friendly_name}' (Device didn't respond to OTA request)`);
      const st = states.get(d.ieee_address) ?? {};
      const say = (update) => { st.update = { installed_version: 16777227, latest_version: 16779010, ...update }; states.set(d.ieee_address, st); publish(d); };
      if (what.endsWith("check")) {
        const available = d.software_build_id !== "1.122.2";
        say({ state: available ? "available" : "idle", ...(available ? {} : { installed_version: 16779010 }) });
        return reply({ id: p.id, update_available: available });
      }
      // An update in twelve seconds: progress as Zigbee2MQTT publishes it, then the new version.
      let progress = 0;
      const tick = setInterval(() => {
        progress += 10;
        if (progress < 100) return say({ state: "updating", progress, remaining: Math.round((100 - progress) * 0.12) });
        clearInterval(tick);
        const from = { software_build_id: d.software_build_id, date_code: d.date_code };
        d.software_build_id = "1.122.2";
        all("bridge/devices", devices);
        say({ state: "idle", installed_version: 16779010 });
        reply({ id: p.id, from, to: { software_build_id: d.software_build_id } });
      }, 1200);
      return say({ state: "updating", progress: 0, remaining: 12 });
    }
    if (what === "device/options") {
      const d = find(p.id);
      if (!d) return reply({}, `Device '${p.id}' does not exist`);
      const from = { ...(info.config.devices[d.ieee_address] ?? {}) };
      info.config.devices[d.ieee_address] = { friendly_name: d.friendly_name, ...from, ...p.options };
      all("bridge/info", info);
      return reply({ from, to: info.config.devices[d.ieee_address], id: p.id, restart_required: false });
    }
    if (what === "device/interview" || what === "device/configure") {
      const d = find(p.id);
      if (!d) return reply({}, `Device '${p.id}' does not exist`);
      if (online.get(d.ieee_address) === false) return reply({}, what === "device/interview" ? `interview of '${d.friendly_name}' (${d.ieee_address}) failed: Error: Interview failed because can not get node descriptor` : `Failed to configure (Delivery failed for '${d.network_address}')`);
      return setTimeout(() => reply({ id: p.id }), 600);
    }
    if (what === "device/bind" || what === "device/unbind") {
      const from = find(p.from);
      if (!from) return reply({}, `Source device '${p.from}' does not exist`);
      const to = find(p.to);
      const group = to ? null : groups.find((g) => g.friendly_name === p.to);
      if (!to && !group) return reply({}, `Target device or group '${p.to}' does not exist`);
      if (online.get(from.ieee_address) === false) return reply({}, `Failed to ${what.slice(7)} cluster 'genOnOff' from '${from.friendly_name}' to '${p.to}' (Delivery failed)`);
      const ep = from.endpoints[String(p.from_endpoint ?? Object.keys(from.endpoints)[0] ?? 1)] ??= { bindings: [], clusters: { input: [], output: [] }, configured_reportings: [], scenes: [] };
      const can = ["genScenes", "genOnOff", "genLevelCtrl", "lightingColorCtrl", "closuresWindowCovering"].filter((c) => ep.clusters.output.includes(c) || ep.clusters.input.includes(c));
      const clusters = (p.clusters ?? can).filter((c) => can.includes(c));
      if (!clusters.length) return reply({}, `Nothing to ${what.slice(7)}`);
      const same = (b) => (to ? b.target.type === "endpoint" && b.target.ieee_address === to.ieee_address : b.target.type === "group" && b.target.id === group.id);
      ep.bindings = ep.bindings.filter((b) => !(same(b) && clusters.includes(b.cluster)));
      if (what === "device/bind") for (const cluster of clusters) ep.bindings.push({ cluster, target: to ? { type: "endpoint", ieee_address: to.ieee_address, endpoint: 1 } : { type: "group", id: group.id } });
      all("bridge/devices", devices);
      return reply({ from: p.from, from_endpoint: p.from_endpoint ?? "default", to: p.to, clusters, failed: [] });
    }
    if (what === "device/reporting/configure") {
      const d = find(p.id);
      if (!d) return reply({}, `Device '${p.id}' does not exist`);
      const r = Object.values(d.endpoints).flatMap((e) => e.configured_reportings ?? []).find((x) => x.cluster === p.cluster && x.attribute === p.attribute);
      if (!r) return reply({}, `Device '${d.friendly_name}' does not report ${p.attribute}`);
      Object.assign(r, { minimum_report_interval: p.minimum_report_interval, maximum_report_interval: p.maximum_report_interval, ...(p.reportable_change !== undefined ? { reportable_change: p.reportable_change } : {}) });
      all("bridge/devices", devices);
      return reply({ ...p });
    }
    if (what === "networkmap") {
      // As a raw map: every router reports who it hears, one link per
      // neighbor: source the neighbor, target the router asked, relationship
      // the neighbor's part (0 parent, 1 child, 2 sibling). The plug and the
      // strip are routers; the battery devices hang off one of them.
      const coord = devices.find((d) => d.type === "Coordinator");
      const at = (name) => devices.find((d) => d.friendly_name === name);
      const node = (d) => ({ ieeeAddr: d.ieee_address, friendlyName: d.friendly_name, type: d.type, networkAddress: d.network_address ?? 0, failed: online.get(d.ieee_address) === false ? ["lqi"] : [] });
      const link = (from, to, lqi, relationship) => from && to ? [{ source: { ieeeAddr: from.ieee_address, networkAddress: 0 }, target: { ieeeAddr: to.ieee_address, networkAddress: 0 }, sourceIeeeAddr: from.ieee_address, targetIeeeAddr: to.ieee_address, lqi, linkquality: lqi, relationship, depth: 1, routes: [] }] : [];
      const [strip, plug, gang, door, remote] = ["Kitchen strip", "Hall plug", "Garage switch", "Front door", "Desk remote"].map(at);
      const links = [
        ...link(strip, coord, 221, 1), ...link(coord, strip, 214, 0),
        ...link(plug, coord, 168, 1), ...link(gang, plug, 140, 1),
        ...link(door, plug, 118, 1), ...link(remote, strip, 131, 1),
        ...link(sensor, coord, 66, 1), ...link(strip, plug, 96, 2),
      ];
      return setTimeout(() => reply({ type: "raw", routes: false, value: { nodes: devices.map(node), links } }), p.type === "raw" ? 150 : 0);
    }
    reply({}, `the stand-in does not answer ${what}`);
  }

  wss.on("connection", (ws) => {
    const send = (topic, payload) => ws.send(JSON.stringify({ topic, payload }));
    send("bridge/state", { state: "online" });
    send("bridge/info", info);
    send("bridge/devices", devices);
    send("bridge/groups", groups);
    for (const g of groups) send(g.friendly_name, groupStates.get(g.id) ?? {});
    for (const d of devices) {
      if (d.type === "Coordinator") continue;
      send(d.friendly_name, states.get(d.ieee_address) ?? {});
      if (availability) send(`${d.friendly_name}/availability`, { state: online.get(d.ieee_address) ? "online" : "offline" });
    }
    ws.on("message", (raw) => {
      let m;
      try { m = JSON.parse(String(raw)); } catch { return; }
      say("<", m.topic, JSON.stringify(m.payload));
      if (typeof m.topic !== "string") return;
      if (m.topic.startsWith("bridge/request/")) return request(m.topic.slice(15), m.payload ?? {});
      if (m.topic.endsWith("/set")) {
        const d = byName(m.topic.slice(0, -4));
        if (d) set(d, m.payload ?? {});
        const g = d ? null : groups.find((x) => x.friendly_name === m.topic.slice(0, -4));
        if (g) {
          // A group: its scenes are kept with it; anything else goes to every member, and the group says its own state.
          const { scene_store, scene_remove, scene_recall, ...rest } = m.payload ?? {};
          if (scene_store) g.scenes = [...g.scenes.filter((x) => x.id !== scene_store.ID), { id: scene_store.ID, name: scene_store.name }];
          if (scene_remove !== undefined) g.scenes = g.scenes.filter((x) => x.id !== scene_remove);
          if (scene_store || scene_remove !== undefined) all("bridge/groups", groups);
          const change = scene_recall !== undefined ? { state: "ON", brightness: 90 } : rest;
          if (Object.keys(change).length) {
            for (const mem of g.members) { const md = devices.find((x) => x.ieee_address === mem.ieee_address); if (md && online.get(md.ieee_address) !== false) set(md, change); }
            groupStates.set(g.id, { ...(groupStates.get(g.id) ?? {}), ...change, ...(change.brightness !== undefined ? { state: "ON" } : {}) });
            all(g.friendly_name, groupStates.get(g.id));
          }
        }
      }
    });
  });

  /** A new door sensor pairs: joined, read, then in the device list, as Zigbee2MQTT does it. */
  let joins = 0;
  function pair(model, ms = 1500, fail = false) {
    const ieee = `0x00158d00099${String(100 + joins++).padStart(5, "0")}`;
    const like = devices.find((d) => d.friendly_name === "Front door");
    const d = { ...structuredClone(like), ieee_address: ieee, friendly_name: ieee, network_address: 40000 + joins, interview_completed: false, interview_state: "IN_PROGRESS" };
    if (model !== "door") d.definition = { ...d.definition, description: model };
    const data = { friendly_name: ieee, ieee_address: ieee };
    all("bridge/event", { type: "device_joined", data });
    all("bridge/event", { type: "device_interview", data: { ...data, status: "started" } });
    devices.push(d);
    online.set(ieee, true);
    all("bridge/devices", devices);
    setTimeout(() => {
      if (fail) {
        d.interview_state = "FAILED";
        all("bridge/event", { type: "device_interview", data: { ...data, status: "failed" } });
        return all("bridge/devices", devices);
      }
      d.interview_completed = true;
      d.interview_state = "SUCCESSFUL";
      all("bridge/event", { type: "device_interview", data: { ...data, status: "successful", supported: true, definition: d.definition } });
      all("bridge/devices", devices);
      states.set(ieee, { contact: true, battery: 100, linkquality: 150 });
      all(ieee, states.get(ieee));
    }, ms);
  }

  /** A JSON line as on stdin (`{"join":"door","ms":20000,"fail":true}` pairs slowly and fails): a reading changes, a device drops off, the next set fails. */
  function line(text) {
    const m = JSON.parse(text);
    if (m.join) return pair(String(m.join), m.ms, m.fail === true);
    const d = byName(m.device);
    if (!d) throw new Error(`no device called ${m.device}`);
    const { device: _d, availability: a, refuse: r, ...patch } = m;
    if (r) refuse.add(d.ieee_address);
    if (a) {
      online.set(d.ieee_address, a === "online");
      all(`${d.friendly_name}/availability`, { state: a });
    }
    if (Object.keys(patch).length) {
      const s = { ...(states.get(d.ieee_address) ?? {}), ...patch };
      // A press is published once and not kept, as Zigbee2MQTT does.
      all(d.friendly_name, s);
      delete s.action;
      states.set(d.ieee_address, s);
    }
  }

  await new Promise((resolve) => http.listen(port, "127.0.0.1", resolve));
  const at = http.address().port;
  return {
    port: at, url: `ws://127.0.0.1:${at}/api`, devices, say: line,
    /** Drop every client, as a restart does. */
    drop: () => { for (const c of wss.clients) c.terminate(); },
    close: () => new Promise((resolve) => { for (const c of wss.clients) c.terminate(); wss.close(); http.close(() => resolve()); }),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
  const s = await startStandin({ port: Number(arg("--port") ?? 8099), token: arg("--token") ?? "", availability: process.argv.includes("--availability"), quiet: false });
  console.log(`Zigbee2MQTT stand-in on ${s.url} with ${s.devices.length - 1} devices. JSON lines on stdin change readings; {"join":"door"} pairs a new sensor.`);
  process.stdin.setEncoding("utf8");
  let buffer = "";
  process.stdin.on("data", (chunk) => {
    buffer += chunk;
    for (let i; (i = buffer.indexOf("\n")) >= 0; buffer = buffer.slice(i + 1)) {
      const text = buffer.slice(0, i).trim();
      if (!text) continue;
      try { s.say(text); } catch (e) { console.error(`not done: ${e.message}`); }
    }
  });
}
