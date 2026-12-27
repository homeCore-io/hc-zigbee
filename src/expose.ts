// A Zigbee2MQTT device, as homeCore devices.
//
// Zigbee2MQTT describes what every device can do in its `exposes` list: each
// feature's name, type, unit, range and whether it can be set. That list is
// all this file reads, so a model Zigbee2MQTT learns tomorrow needs nothing
// here. Features homeCore has a shared name for (`brightness_pct`,
// `color_temp` in kelvin, `open`, `battery_pct`, …) are converted to it;
// the rest pass through under Zigbee2MQTT's own name, label and unit.

import { commandFields } from "homecore-plugin-sdk";

export interface Expose {
  type: string;
  name?: string;
  property?: string;
  label?: string;
  description?: string;
  /** Bits: 1 it reports, 2 it can be set, 4 it can be asked. */
  access?: number;
  unit?: string;
  category?: "config" | "diagnostic";
  value_min?: number;
  value_max?: number;
  value_step?: number;
  value_on?: unknown;
  value_off?: unknown;
  values?: unknown[];
  features?: Expose[];
  endpoint?: string;
}

/** One entry of Zigbee2MQTT's `bridge/devices`. */
export interface Z2mDevice {
  ieee_address: string;
  friendly_name: string;
  type: string;
  supported?: boolean;
  disabled?: boolean;
  interview_completed?: boolean;
  interview_state?: string;
  power_source?: string;
  model_id?: string;
  manufacturer?: string;
  software_build_id?: string;
  date_code?: string;
  definition?: { model?: string; vendor?: string; description?: string; exposes?: Expose[]; supports_ota?: boolean } | null;
}

export interface StateLabel { label: string; verb?: string }
export interface AttrSchema {
  kind: "bool" | "integer" | "float" | "string" | "enum" | "color_xy" | "color_rgb" | "color_temp" | "json";
  writable: boolean;
  display_name?: string;
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  options?: { value: string; label?: string }[];
  category?: "diagnostic" | "config";
  states?: { when_true: StateLabel; when_false: StateLabel };
}
export interface ActionSpec { id: string; label: string; sentence?: string }
export interface Schema { attributes: Record<string, AttrSchema>; actions?: ActionSpec[] }

/** Zigbee2MQTT's state for one device: property → value. */
export type Z2mState = Record<string, unknown>;
/** What goes to `<friendly name>/set`. */
export type SetPayload = Record<string, unknown>;

/** One homeCore attribute of a device, and how it reads and writes. */
interface Field {
  key: string;
  schema: AttrSchema;
  /** The Zigbee2MQTT properties it is worked out from. */
  from: string[];
  /** Its value from the device's whole state; undefined when the state does not say. */
  read(state: Z2mState): unknown;
  /** Adds what sets it to `out`; returns why not, when the value is wrong. */
  write?(value: unknown, out: SetPayload): string | void;
}

export interface Device {
  /** `zigbee.<local>`. */
  id: string;
  /** The Zigbee address of the device it is, or is part of. */
  ieee: string;
  name: string;
  /** homeCore's device_type. */
  kind: string;
  schema: Schema;
  /** The property `{"action": …}` commands set, and what each sends. */
  actions: Record<string, SetPayload>;
  fields: Field[];
  /** True on the one device per Zigbee device that carries what belongs to it as a whole. */
  main: boolean;
}

export type IdFor = (local: string) => string;

const ACCESS_SET = 2;
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const round = (v: number, places: number) => Math.round(v * 10 ** places) / 10 ** places;
const title = (s: string) => s.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

/** `0x00124B002502F089` → `00124b002502f089`: the device's permanent identity. */
export function localIdOf(ieee: string): string {
  return ieee.toLowerCase().replace(/^0x/, "").replace(/[^a-z0-9]/g, "");
}

/** Link quality (0 to 255) in homeCore's words. */
export function signalWord(lqi: unknown): string {
  if (!isNum(lqi)) return "unknown";
  return lqi >= 120 ? "good" : lqi >= 60 ? "fair" : "poor";
}

// ── Shared names ────────────────────────────────────────────────────────────

/** Every name in homeCore's device vocabulary: a pass-through feature may not take one. */
const VOCABULARY = new Set([
  "on", "brightness_pct", "color_temp", "color_xy", "color_rgb", "position", "tilt_pct", "locked", "speed_pct", "open",
  "motion", "person_detected", "vehicle_detected", "animal_detected", "occupied", "water_detected", "smoke", "air_quality",
  "temperature", "humidity", "illuminance", "pressure", "wind_speed", "co2", "setpoint", "heat_setpoint", "cool_setpoint",
  "hvac_mode", "hvac_action", "fan_mode", "power_w", "energy_kwh", "voltage", "current_a", "battery_pct", "battery_low",
  "signal", "volume", "muted", "state", "source", "media_title", "media_artist", "media_album", "media_position",
  "media_duration", "active",
]);

const HVAC_MODES = ["off", "heat", "cool", "auto", "fan_only", "dry"];
const HVAC_ACTIONS: Record<string, string> = { idle: "idle", heat: "heating", cool: "cooling", fan_only: "fan", dry: "drying", off: "off" };

const prop = (e: Expose) => e.property ?? e.name ?? "";
const settable = (e: Expose) => ((e.access ?? 1) & ACCESS_SET) !== 0;

function readBinary(e: Expose, v: unknown): boolean | null | undefined {
  if (v === undefined) return undefined;
  if (v === (e.value_on ?? true)) return true;
  if (v === (e.value_off ?? false)) return false;
  return typeof v === "boolean" ? v : null;
}

function binary(e: Expose, key: string, extra: Partial<AttrSchema> = {}): Field {
  const p = prop(e);
  return {
    key, from: [p],
    schema: { kind: "bool", writable: settable(e), ...extra },
    read: (s) => readBinary(e, s[p]),
    ...(settable(e) ? {
      write: (v, out) => {
        if (typeof v !== "boolean") return `${key} is true or false`;
        out[p] = v ? (e.value_on ?? true) : (e.value_off ?? false);
      },
    } : {}),
  };
}

function numeric(e: Expose, key: string, extra: Partial<AttrSchema> = {}, scale = 1, places = 2): Field {
  const p = prop(e);
  const schema: AttrSchema = {
    kind: "float", writable: settable(e),
    ...(e.unit ? { unit: e.unit } : {}),
    ...(isNum(e.value_min) ? { min: e.value_min * scale } : {}),
    ...(isNum(e.value_max) ? { max: e.value_max * scale } : {}),
    ...(isNum(e.value_step) ? { step: e.value_step * scale } : {}),
    ...extra,
  };
  return {
    key, from: [p], schema,
    read: (s) => (s[p] === undefined ? undefined : isNum(s[p]) ? round((s[p] as number) * scale, places) : null),
    ...(settable(e) ? {
      write: (v, out) => {
        if (!isNum(v)) return `${key} is a number`;
        const raw = v / scale;
        if (isNum(e.value_min) && raw < e.value_min) return `${key} is at least ${e.value_min * scale}`;
        if (isNum(e.value_max) && raw > e.value_max) return `${key} is at most ${e.value_max * scale}`;
        out[p] = raw;
      },
    } : {}),
  };
}

function enumerated(e: Expose, key: string, extra: Partial<AttrSchema> = {}, words?: Record<string, string>): Field {
  const p = prop(e);
  const back = new Map(Object.entries(words ?? {}).map(([theirs, ours]) => [ours, theirs]));
  const values = (e.values ?? []).map(String);
  const ours = (v: string) => (words ? words[v] : v);
  const options = values.map(ours).filter((v): v is string => v !== undefined).map((value) => ({ value, label: title(value) }));
  return {
    key, from: [p],
    schema: { kind: "enum", writable: settable(e), options, ...extra },
    read: (s) => (s[p] === undefined ? undefined : typeof s[p] === "string" ? (ours(s[p] as string) ?? null) : null),
    ...(settable(e) ? {
      write: (v, out) => {
        const theirs = typeof v === "string" ? (words ? back.get(v) : v) : undefined;
        if (theirs === undefined || !values.includes(theirs)) return `${key} is one of ${options.map((o) => o.value).join(", ")}`;
        out[p] = theirs;
      },
    } : {}),
  };
}

function passThrough(e: Expose): Field | null {
  const p = prop(e);
  if (!p) return null;
  const key = VOCABULARY.has(p) ? `${p}_value` : p;
  const extra: Partial<AttrSchema> = {
    display_name: e.label ?? title(e.name ?? p),
    ...(e.category ? { category: e.category } : {}),
  };
  switch (e.type) {
    case "binary": return binary(e, key, extra);
    case "numeric": return numeric(e, key, extra);
    case "enum": return enumerated(e, key, extra);
    case "text":
      return {
        key, from: [p], schema: { kind: "string", writable: settable(e), ...extra },
        read: (s) => (s[p] === undefined ? undefined : s[p] === null ? null : String(s[p])),
        ...(settable(e) ? { write: (v, out) => { if (typeof v !== "string") return `${key} is text`; out[p] = v; } } : {}),
      };
    default:
      // composite, list: as Zigbee2MQTT gives it.
      return {
        key, from: [p], schema: { kind: "json", writable: settable(e), ...extra },
        read: (s) => s[p],
        ...(settable(e) ? { write: (v, out) => { out[p] = v; } } : {}),
      };
  }
}

/** Brightness on the device's own scale (usually 0 to 254) as a percentage. */
function brightness(e: Expose, stateProp: string | null): Field {
  const p = prop(e);
  const max = isNum(e.value_max) && e.value_max > 0 ? e.value_max : 254;
  return {
    key: "brightness_pct", from: [p],
    schema: { kind: "float", writable: settable(e), unit: "%", min: 0, max: 100, display_name: "Brightness" },
    // A light that is on never reports 0.
    read: (s) => (s[p] === undefined ? undefined : isNum(s[p]) ? ((s[p] as number) <= 0 ? 0 : Math.max(1, Math.round(((s[p] as number) / max) * 100))) : null),
    write: (v, out) => {
      if (!isNum(v) || v < 0 || v > 100) return "brightness_pct is 0 to 100";
      if (v === 0 && stateProp) out[stateProp] = "OFF";
      else out[p] = Math.max(1, Math.round((v / 100) * max));
    },
  };
}

/** White warmth: Zigbee2MQTT speaks mireds, homeCore kelvin. */
function colorTemp(e: Expose): Field {
  const p = prop(e);
  const kelvin = (m: number) => Math.round(1_000_000 / m);
  return {
    key: "color_temp", from: [p, "color_mode"],
    schema: {
      kind: "color_temp", writable: settable(e), unit: "K", display_name: "Color temperature",
      ...(isNum(e.value_max) && e.value_max > 0 ? { min: kelvin(e.value_max) } : {}),
      ...(isNum(e.value_min) && e.value_min > 0 ? { max: kelvin(e.value_min) } : {}),
    },
    read: (s) => {
      if (s[p] === undefined && s.color_mode === undefined) return undefined;
      // Showing a color: it has no white warmth just now.
      if (typeof s.color_mode === "string" && s.color_mode !== "color_temp") return null;
      return isNum(s[p]) && (s[p] as number) > 0 ? kelvin(s[p] as number) : null;
    },
    write: (v, out) => {
      if (!isNum(v) || v <= 0) return "color_temp is kelvin, such as 2700";
      let m = Math.round(1_000_000 / v);
      if (isNum(e.value_min)) m = Math.max(e.value_min, m);
      if (isNum(e.value_max)) m = Math.min(e.value_max, m);
      out[p] = m;
    },
  };
}

function colorXy(e: Expose): Field {
  const p = prop(e) || "color";
  return {
    key: "color_xy", from: [p, "color_mode"],
    schema: { kind: "color_xy", writable: settable(e), display_name: "Color" },
    read: (s) => {
      if (s[p] === undefined && s.color_mode === undefined) return undefined;
      if (s.color_mode === "color_temp") return null;
      const c = s[p] as { x?: unknown; y?: unknown } | null | undefined;
      return c && isNum(c.x) && isNum(c.y) ? { x: c.x, y: c.y } : null;
    },
    write: (v, out) => {
      const c = v as { x?: unknown; y?: unknown } | null;
      if (!c || !isNum(c.x) || !isNum(c.y) || c.x < 0 || c.x > 1 || c.y < 0 || c.y > 1) return "color_xy is {x, y}, each 0 to 1";
      out[p] = { x: c.x, y: c.y };
    },
  };
}

const OCCUPANCY = { states: { when_true: { label: "Occupied" }, when_false: { label: "Clear" } } };
const CONTACT = { states: { when_true: { label: "Open" }, when_false: { label: "Closed" } } };
const LEAK = { states: { when_true: { label: "Wet" }, when_false: { label: "Dry" } } };

/** A feature outside any light, switch or other typed group. */
function generic(e: Expose): Field[] {
  const p = prop(e);
  switch (e.name) {
    case "battery": return [numeric(e, "battery_pct", { unit: "%", min: 0, max: 100, display_name: "Battery", category: "diagnostic" }, 1, 0)];
    case "battery_low": return [binary(e, "battery_low", { display_name: "Battery low", category: "diagnostic" })];
    case "temperature": return [numeric(e, "temperature", { unit: "°C" })];
    case "humidity": return [numeric(e, "humidity", { unit: "%" })];
    case "pressure": return [numeric(e, "pressure", { unit: e.unit ?? "hPa" })];
    case "illuminance": return [numeric(e, "illuminance", { unit: e.unit ?? "lx" })];
    case "co2": return [numeric(e, "co2", { unit: "ppm" })];
    case "occupancy":
    case "presence": return [binary(e, "occupied", OCCUPANCY)];
    // `contact` is true while the magnet is there: closed.
    case "contact": return [binary({ ...e, value_on: false, value_off: true }, "open", CONTACT)];
    case "water_leak": return [binary(e, "water_detected", LEAK)];
    case "smoke": return [binary(e, "smoke")];
    case "power": return [numeric(e, "power_w", { unit: "W" })];
    case "energy": return [numeric(e, "energy_kwh", { unit: "kWh" }, 1, 3)];
    case "current": return [numeric(e, "current_a", { unit: "A" }, 1, 3)];
    // A battery sensor's voltage arrives in millivolts.
    case "voltage": return [numeric(e, "voltage", { unit: "V", ...(e.category ? { category: e.category } : {}) }, e.unit === "mV" ? 0.001 : 1, 3)];
    case "linkquality":
      return [
        {
          key: "signal", from: [p],
          schema: { kind: "enum", writable: false, display_name: "Signal", category: "diagnostic", options: ["good", "fair", "poor", "unknown"].map((value) => ({ value, label: title(value) })) },
          read: (s) => (s[p] === undefined ? undefined : signalWord(s[p])),
        },
        numeric(e, "link_quality", { display_name: "Link quality", category: "diagnostic", unit: "lqi" }, 1, 0),
      ];
    case "state":
      if (e.type === "binary") return [binary(e, "on")];
      break;
    case "action":
      // A remote's button: what was pressed. The plugin clears it after each
      // press, so the same button twice is two changes.
      if (e.type === "enum") return [enumerated(e, "action", { display_name: "Last press" })];
      break;
  }
  const f = passThrough(e);
  return f ? [f] : [];
}

const KINDS: Record<string, string> = { light: "light", switch: "switch", cover: "cover", lock: "lock", climate: "thermostat", fan: "fan" };

interface Built { fields: Field[]; actions: Record<string, SetPayload>; specs: ActionSpec[] }

/** A typed group (a light, a switch, a cover, …): its features under the shared names. */
function specific(e: Expose): Built {
  const fields: Field[] = [];
  const actions: Record<string, SetPayload> = {};
  const specs: ActionSpec[] = [];
  const features = e.features ?? [];
  const stateOf = features.find((f) => f.name === "state");
  const stateProp = stateOf ? prop(stateOf) : null;
  for (const f of features) {
    const n = f.name;
    if (e.type === "light" || e.type === "switch" || e.type === "fan") {
      if (n === "state") {
        fields.push(binary(f, "on"));
        if (settable(f)) {
          actions.toggle = { [prop(f)]: "TOGGLE" };
          specs.push({ id: "toggle", label: "Toggle", sentence: "toggle {device}" });
        }
        continue;
      }
      if (e.type === "light" && n === "brightness") { fields.push(brightness(f, stateProp)); continue; }
      if (e.type === "light" && n === "color_temp") { fields.push(colorTemp(f)); continue; }
      if (e.type === "light" && n === "color_xy") { fields.push(colorXy(f)); continue; }
      // Hue and saturation is the same color said another way; xy is the one homeCore keeps.
      if (e.type === "light" && n === "color_hs") continue;
      if (e.type === "fan" && n === "mode") { fields.push(enumerated(f, "fan_mode", { display_name: "Fan mode" })); continue; }
    }
    if (e.type === "cover") {
      if (n === "state") {
        for (const [id, label, word] of [["open", "Open", "OPEN"], ["close", "Close", "CLOSE"], ["stop", "Stop", "STOP"]] as const) {
          if (!(f.values ?? [word]).includes(word)) continue;
          actions[id] = { [prop(f)]: word };
          specs.push({ id, label, sentence: `${id} {device}` });
        }
        continue;
      }
      if (n === "position") { fields.push(numeric(f, "position", { unit: "%", min: 0, max: 100 }, 1, 0)); continue; }
      if (n === "tilt") { fields.push(numeric(f, "tilt_pct", { unit: "%", min: 0, max: 100, display_name: "Tilt" }, 1, 0)); continue; }
    }
    if (e.type === "lock" && n === "state") {
      fields.push(binary({ ...f, value_on: f.value_on ?? "LOCK", value_off: f.value_off ?? "UNLOCK" }, "locked"));
      continue;
    }
    if (e.type === "climate") {
      if (n === "local_temperature") { fields.push(numeric(f, "temperature", { unit: "°C" })); continue; }
      if (n === "current_heating_setpoint") { fields.push(numeric(f, "setpoint", { unit: "°C" })); continue; }
      if (n === "occupied_heating_setpoint") { fields.push(numeric(f, "heat_setpoint", { unit: "°C" })); continue; }
      if (n === "occupied_cooling_setpoint") { fields.push(numeric(f, "cool_setpoint", { unit: "°C" })); continue; }
      if (n === "system_mode") { fields.push(enumerated(f, "hvac_mode", {}, Object.fromEntries(HVAC_MODES.map((m) => [m, m])))); continue; }
      if (n === "running_state") { fields.push(enumerated(f, "hvac_action", {}, HVAC_ACTIONS)); continue; }
      if (n === "fan_mode") { fields.push(enumerated(f, "fan_mode", { display_name: "Fan mode" })); continue; }
    }
    const p = passThrough(f);
    if (p) fields.push(p);
  }
  return { fields, actions, specs };
}

/** What a device with no typed group is, from what it reports. */
function kindFromFields(keys: Set<string>): string {
  if (keys.has("open")) return "contact_sensor";
  if (keys.has("occupied")) return "occupancy_sensor";
  if (keys.has("water_detected")) return "water_sensor";
  if (keys.has("smoke")) return "smoke_alarm";
  if (keys.has("on")) return "switch";
  if (keys.has("action")) return "remote";
  if (keys.has("temperature")) return "temperature_sensor";
  if (keys.has("humidity")) return "humidity_sensor";
  if (keys.has("illuminance")) return "light_sensor";
  if (keys.has("pressure")) return "pressure_sensor";
  return "sensor";
}

const diag = (display_name: string): AttrSchema => ({ kind: "string", writable: false, display_name, category: "diagnostic" });

/** What is true of the Zigbee device as a whole, on its main homeCore device. */
const ABOUT: [string, string, (z: Z2mDevice) => string | null][] = [
  ["vendor", "Vendor", (z) => z.definition?.vendor ?? z.manufacturer ?? null],
  ["product", "Product", (z) => [z.definition?.model ?? z.model_id, z.definition?.description].filter(Boolean).join(", ") || null],
  ["firmware_version", "Firmware", (z) => z.software_build_id ?? z.date_code ?? null],
  ["zigbee_address", "Zigbee address", (z) => z.ieee_address],
  ["zigbee_role", "Zigbee role", (z) => (z.type === "Router" ? "Router" : z.type === "EndDevice" ? "End device" : z.type)],
  ["power_source", "Power", (z) => z.power_source ?? null],
];

/** The homeCore devices one Zigbee2MQTT device gives. None for the coordinator or a device still being read. */
export function devicesOf(z: Z2mDevice, idFor: IdFor): Device[] {
  if (z.type === "Coordinator" || z.disabled) return [];
  const exposes = z.definition?.exposes ?? [];
  const local = localIdOf(z.ieee_address);
  const typed = exposes.filter((e) => KINDS[e.type] && e.features);
  const loose = exposes.filter((e) => !(KINDS[e.type] && e.features));

  const parts: { suffix: string; label: string; kind: string | null; built: Built; endpoint?: string }[] = [];
  if (typed.length <= 1) {
    const built = typed[0] ? specific(typed[0]) : { fields: [], actions: {}, specs: [] };
    parts.push({ suffix: "", label: "", kind: typed[0] ? KINDS[typed[0].type] : null, built });
  } else {
    // Several switches or lights in one box: a homeCore device each. The first
    // keeps the Zigbee device's own id, and everything that is not one gang's.
    typed.forEach((e, i) => {
      const ep = e.endpoint ?? String(i + 1);
      parts.push({ suffix: i === 0 ? "" : `_${ep.toLowerCase().replace(/[^a-z0-9]/g, "")}`, label: ` ${ep}`, kind: KINDS[e.type], built: specific(e), endpoint: e.endpoint });
    });
  }
  for (const e of loose) {
    const home = (e.endpoint && parts.find((p) => p.endpoint === e.endpoint)) || parts[0];
    home.built.fields.push(...generic(e));
  }

  return parts.map((p, i) => {
    const fields: Field[] = [];
    const seen = new Set<string>();
    // A name two features both map to: the first keeps it.
    for (const f of p.built.fields) if (!seen.has(f.key)) { seen.add(f.key); fields.push(f); }
    const attributes: Record<string, AttrSchema> = {};
    for (const f of fields) attributes[f.key] = f.schema;
    if (i === 0) for (const [key, label] of ABOUT) attributes[key] = diag(label);
    const schema: Schema = { attributes, ...(p.built.specs.length ? { actions: p.built.specs } : {}) };
    return {
      id: idFor(`${local}${p.suffix}`), ieee: z.ieee_address, name: `${z.friendly_name}${p.label}`,
      kind: p.kind ?? kindFromFields(seen), schema, actions: p.built.actions, fields, main: i === 0,
    };
  });
}

/** A device's homeCore state from the Zigbee device's whole state. Attributes the state does not mention are left out. */
export function stateOf(device: Device, z: Z2mDevice, state: Z2mState): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of device.fields) {
    const v = f.read(state);
    if (v !== undefined) out[f.key] = v;
  }
  if (device.main) for (const [key, , read] of ABOUT) out[key] = read(z);
  return out;
}

export interface Plan { set: SetPayload; ignored: string[]; error?: string }

/** What a homeCore command sends to Zigbee2MQTT. */
export function commandFor(device: Device, payload: Record<string, unknown>): Plan {
  const set: SetPayload = {};
  const ignored: string[] = [];
  const byKey = new Map(device.fields.map((f) => [f.key, f]));
  // Without homeCore's own notes on the command, which are not something to set.
  for (const [key, value] of Object.entries(commandFields(payload))) {
    if (key === "action") {
      const a = typeof value === "string" ? device.actions[value] : undefined;
      if (!a) return { set, ignored, error: `${device.name} has no action ${JSON.stringify(value)}${Object.keys(device.actions).length ? `; it has ${Object.keys(device.actions).join(", ")}` : ""}` };
      Object.assign(set, a);
      continue;
    }
    if (key === "transition_ms") {
      if (device.kind !== "light") { ignored.push(key); continue; }
      if (!isNum(value) || value < 0) return { set, ignored, error: "transition_ms is milliseconds, 0 or more" };
      set.transition = value / 1000;
      continue;
    }
    const f = byKey.get(key);
    if (!f?.write) { ignored.push(key); continue; }
    const why = f.write(value, set);
    if (why) return { set, ignored, error: why };
  }
  // Only a fade time: nothing for it to fade.
  if (Object.keys(set).length === 1 && "transition" in set) return { set: {}, ignored, error: "transition_ms goes with a change, such as brightness_pct" };
  if (Object.keys(set).length === 0) return { set, ignored, error: ignored.length ? `${device.name} cannot be set: ${ignored.join(", ")}` : "The command is empty" };
  return { set, ignored };
}
