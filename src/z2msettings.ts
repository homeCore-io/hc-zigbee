// Zigbee2MQTT's own settings as a form. Zigbee2MQTT publishes its settings
// and a description of them (a JSON Schema) on `bridge/info`; this turns the
// two into sections of fields the Settings screen draws, and turns what a
// person changed back into the options request. A setting Zigbee2MQTT adds
// later shows up without a change here, under its group or "Other".

export interface SettingField {
  /** Dotted path in Zigbee2MQTT's settings: `advanced.log_level`. */
  path: string;
  label: string;
  description: string;
  kind: "toggle" | "number" | "choice" | "text" | "secret" | "list" | "choices";
  /** It may be left empty (null in Zigbee2MQTT). */
  nullable: boolean;
  /** It takes effect only after Zigbee2MQTT restarts. */
  restart: boolean;
  min?: number;
  max?: number;
  choices?: string[];
  /** What it is set to; a secret's is never given. */
  value: unknown;
  default?: unknown;
}
export interface SettingSection { id: string; title: string; lead: string; fields: SettingField[] }

type Node = Record<string, any>;

// Where each setting goes, first match wins; and the sections in order.
const SECTIONS: [id: string, title: string, lead: string, prefixes: string[]][] = [
  ["adapter", "Adapter", "The Zigbee radio: where it is and how Zigbee2MQTT talks to it.", ["serial.", "advanced.transmit_power", "advanced.adapter_"]],
  ["network", "Network", "The radio channel the whole network uses.", ["advanced.channel"]],
  ["availability", "Availability", "How Zigbee2MQTT notices a device that has stopped answering.", ["availability."]],
  ["devices", "Devices", "What is kept and published about every device, and which may join.", ["advanced.last_seen", "advanced.cache_state", "advanced.elapsed", "advanced.output", "passlist", "blocklist"]],
  ["updates", "Firmware updates", "How Zigbee2MQTT checks for and sends device firmware.", ["ota."]],
  ["logging", "Logging", "What Zigbee2MQTT writes to its own log.", ["advanced.log_", "advanced.timestamp_format"]],
  ["broker", "Broker", "The MQTT broker Zigbee2MQTT publishes to. homeCore does not use it; other programs of yours may.", ["mqtt."]],
  ["health", "Health checks", "How often Zigbee2MQTT checks itself.", ["health."]],
  ["homeassistant", "Home Assistant", "Zigbee2MQTT's own Home Assistant integration. homeCore does not need it.", ["homeassistant."]],
  ["page", "Zigbee2MQTT's page", "Its own web page, which is also what homeCore connects through: a wrong value here cuts homeCore off.", ["frontend."]],
  ["other", "Other", "Settings this version of homeCore has no group for.", [""]],
];

// Managed elsewhere (devices, groups), free-form, or too dangerous for a form:
// a new network key or network id means pairing every device again.
const LEFT_OUT = ["devices", "groups", "device_options", "map_options", "advanced.network_key", "advanced.pan_id", "advanced.ext_pan_id", "advanced.log_syslog", "advanced.log_namespaced_levels", "version"];
/** Built in, the plugin gives these at every start, over the file: changing them here would do nothing. */
const MANAGED = ["mqtt.server", "mqtt.user", "mqtt.password", "mqtt.client_id", "serial.port", "serial.adapter", "frontend."];
const SECRET = /(^|[._])(password|auth_token|network_key|key)$/;

const typesOf = (n: Node): string[] => (Array.isArray(n.type) ? n.type : typeof n.type === "string" ? [n.type] : []);
const at = (o: unknown, path: string): unknown => path.split(".").reduce<any>((v, k) => (v && typeof v === "object" ? v[k] : undefined), o);

function fieldOf(path: string, n: Node, config: unknown): SettingField | null {
  const types = typesOf(n);
  const nullable = types.includes("null");
  const base = {
    path, label: String(n.title || path.split(".").at(-1)!.replaceAll("_", " ")), description: String(n.description ?? ""),
    nullable, restart: n.requiresRestart === true, value: at(config, path) ?? null, ...(n.default !== undefined ? { default: n.default } : {}),
  };
  if (SECRET.test(path)) return { ...base, kind: "secret", nullable: true, value: null };
  if (types.includes("boolean")) return { ...base, kind: "toggle" };
  if (Array.isArray(n.enum)) return { ...base, kind: "choice", choices: n.enum.map(String) };
  if (types.includes("number") || types.includes("integer")) return { ...base, kind: "number", ...(typeof n.minimum === "number" ? { min: n.minimum } : {}), ...(typeof n.maximum === "number" ? { max: n.maximum } : {}) };
  if (types.includes("string")) return { ...base, kind: "text" };
  if (types.includes("array") && n.items?.type === "string") return Array.isArray(n.items.enum) ? { ...base, kind: "choices", choices: n.items.enum.map(String), value: base.value ?? [] } : { ...base, kind: "list", value: base.value ?? [] };
  return null;
}

/** Zigbee2MQTT's settings as sections of fields, and the settings no form is drawn for. */
export function settingsOf(schema: unknown, config: unknown, builtin = false): { sections: SettingSection[]; skipped: string[] } {
  const found: SettingField[] = [];
  const skipped: string[] = [];
  const walk = (n: Node, prefix: string, inherited: boolean) => {
    for (const [key, child] of Object.entries((n?.properties ?? {}) as Record<string, Node>)) {
      const path = prefix ? `${prefix}.${key}` : key;
      if (LEFT_OUT.includes(path)) continue;
      if (builtin && MANAGED.some((m) => (m.endsWith(".") ? path.startsWith(m) : path === m))) continue;
      const node = inherited && child.requiresRestart === undefined ? { ...child, requiresRestart: true } : child;
      if (typesOf(child).includes("object") && child.properties) { walk(child, path, node.requiresRestart === true); continue; }
      const f = fieldOf(path, node, config);
      if (f) found.push(f); else skipped.push(path);
    }
  };
  walk((schema ?? {}) as Node, "", false);
  const sections = SECTIONS.map(([id, title, lead]) => ({ id, title, lead, fields: [] as SettingField[] }));
  for (const f of found) {
    const i = SECTIONS.findIndex(([, , , prefixes]) => prefixes.some((p) => f.path === p || f.path.startsWith(p)));
    sections[i].fields.push(f);
  }
  return { sections: sections.filter((s) => s.fields.length), skipped };
}

/**
 * What a person changed (`{ "advanced.log_level": "debug" }`) as the nested
 * options Zigbee2MQTT takes. Throws, naming the setting, when a value is not
 * one the setting can have; nothing is sent then.
 */
export function optionsFor(changes: Record<string, unknown>, sections: SettingSection[]): Record<string, unknown> {
  const fields = new Map(sections.flatMap((s) => s.fields).map((f) => [f.path, f]));
  const out: Record<string, any> = {};
  for (const [path, raw] of Object.entries(changes)) {
    const f = fields.get(path);
    if (!f) throw new Error(`Zigbee2MQTT has no setting "${path}" that can be changed here.`);
    let v: unknown = raw;
    const bad = (why: string): never => { throw new Error(`${f.label}: ${why}.`); };
    if (v === null || v === "") {
      if (!f.nullable) bad("it cannot be left empty");
      v = null;
    } else if (f.kind === "toggle") { if (typeof v !== "boolean") bad("it is on or off"); }
    else if (f.kind === "number") {
      if (typeof v !== "number" || !Number.isFinite(v)) bad("it needs a number");
      if (f.min !== undefined && (v as number) < f.min) bad(`it cannot be less than ${f.min}`);
      if (f.max !== undefined && (v as number) > f.max) bad(`it cannot be more than ${f.max}`);
    } else if (f.kind === "choice") { if (!f.choices!.includes(String(v))) bad(`it is one of ${f.choices!.join(", ")}`); }
    else if (f.kind === "choices") { if (!Array.isArray(v) || v.some((x) => !f.choices!.includes(String(x)))) bad(`it is any of ${f.choices!.join(", ")}`); }
    else if (f.kind === "list") { if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) bad("it is a list of words"); }
    else if (typeof v !== "string") bad("it needs text");
    const keys = path.split(".");
    let o = out;
    for (const k of keys.slice(0, -1)) o = o[k] ??= {};
    o[keys.at(-1)!] = v;
  }
  if (!Object.keys(out).length) throw new Error("Nothing was changed.");
  return out;
}
