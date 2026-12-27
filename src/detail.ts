// One Zigbee device in full, for its section on the device's page: the
// options its model offers with what they are set to, what it works with
// directly (bindings), how often it reports, and what a person fixing it
// wants to see. All read from what Zigbee2MQTT already published; nothing
// here asks the device anything.
import type { Z2mDevice } from "./expose.js";

export interface OptionSpec {
  key: string;
  label: string;
  description: string;
  kind: "toggle" | "number" | "choice" | "text";
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  choices?: string[];
  /** A toggle's two values as Zigbee2MQTT wants them. */
  on?: unknown;
  off?: unknown;
  /** What it is set to; null when left as the model's default. */
  value: unknown;
}

export interface Binding {
  /** The device the binding is on, and which of its endpoints. */
  from: string;
  from_name: string;
  from_endpoint: string;
  to_kind: "device" | "group";
  /** A device's address or a group's name: what unbinding names. */
  to: string;
  to_name: string;
  to_endpoint: number | null;
  clusters: string[];
  what: string;
}

export interface Reporting {
  endpoint: string;
  cluster: string;
  attribute: string;
  label: string;
  /** Seconds: never more often than `min`, at least every `max`. */
  min: number;
  max: number;
  change: number | null;
}

export interface Group { id: number; friendly_name: string; members?: { ieee_address: string; endpoint: number }[]; scenes?: { id: number; name: string }[] }

type Endpoint = {
  bindings?: { cluster?: string; target?: { type?: string; ieee_address?: string; endpoint?: number; id?: number } }[];
  configured_reportings?: { cluster?: string; attribute?: string | number; minimum_report_interval?: number; maximum_report_interval?: number; reportable_change?: number }[];
  clusters?: { input?: string[]; output?: string[] };
};
type Full = Z2mDevice & { endpoints?: Record<string, Endpoint>; network_address?: number };

const CLUSTER_WORDS: Record<string, string> = {
  genOnOff: "on and off",
  genLevelCtrl: "brightness",
  lightingColorCtrl: "color",
  genScenes: "scenes",
  closuresWindowCovering: "open and close",
};
/** The clusters a person binds; the rest are how a device reports and are not shown as bindings. */
export const BINDABLE = Object.keys(CLUSTER_WORDS);

const REPORT_WORDS: Record<string, string> = {
  "msTemperatureMeasurement measuredValue": "Temperature",
  "msRelativeHumidity measuredValue": "Humidity",
  "msPressureMeasurement measuredValue": "Pressure",
  "msIlluminanceMeasurement measuredValue": "Light level",
  "msOccupancySensing occupancy": "Occupancy",
  "genPowerCfg batteryPercentageRemaining": "Battery",
  "genPowerCfg batteryVoltage": "Battery voltage",
  "genOnOff onOff": "On or off",
  "genLevelCtrl currentLevel": "Brightness",
  "lightingColorCtrl colorTemperature": "Color temperature",
  "lightingColorCtrl currentX": "Color (x)",
  "lightingColorCtrl currentY": "Color (y)",
  "haElectricalMeasurement activePower": "Power",
  "haElectricalMeasurement rmsVoltage": "Voltage",
  "haElectricalMeasurement rmsCurrent": "Current",
  "seMetering currentSummDelivered": "Energy",
  "closuresWindowCovering currentPositionLiftPercentage": "Position",
};

const sentence = (words: string[]): string => {
  const s = words.join(", ");
  return s ? s[0].toUpperCase() + s.slice(1) : "";
};

/** The options a model offers, with what each is set to in Zigbee2MQTT's settings. */
export function optionsOf(z: Z2mDevice, set: Record<string, unknown> = {}): { options: OptionSpec[]; skipped: number } {
  const list = ((z.definition as { options?: Record<string, any>[] } | null | undefined)?.options ?? []) as Record<string, any>[];
  const options: OptionSpec[] = [];
  let skipped = 0;
  for (const o of list) {
    const key = typeof o.property === "string" ? o.property : typeof o.name === "string" ? o.name : "";
    const base = { key, label: String(o.label ?? key), description: String(o.description ?? ""), value: set[key] ?? null };
    if (!key) skipped++;
    else if (o.type === "binary") options.push({ ...base, kind: "toggle", on: o.value_on ?? true, off: o.value_off ?? false });
    else if (o.type === "numeric") options.push({ ...base, kind: "number", ...(typeof o.value_min === "number" ? { min: o.value_min } : {}), ...(typeof o.value_max === "number" ? { max: o.value_max } : {}), ...(typeof o.value_step === "number" ? { step: o.value_step } : {}), ...(typeof o.unit === "string" ? { unit: o.unit } : {}) });
    else if (o.type === "enum" && Array.isArray(o.values)) options.push({ ...base, kind: "choice", choices: o.values.map(String) });
    else if (o.type === "text") options.push({ ...base, kind: "text" });
    // Lists and nested options have no form here yet; they are counted so the screen can say so.
    else skipped++;
  }
  return { options, skipped };
}

/**
 * What works with what directly: this device's own bindings, and the other
 * devices bound to it. Bindings to the coordinator are how a device reports
 * to Zigbee2MQTT and are left out.
 */
export function bindingsOf(z: Z2mDevice, all: Iterable<Z2mDevice>, groups: Group[]): Binding[] {
  const devices = [...all] as Full[];
  const byAddress = new Map(devices.map((d) => [d.ieee_address, d]));
  const out: Binding[] = [];
  for (const d of devices) {
    if (d.type === "Coordinator") continue;
    for (const [ep, e] of Object.entries(d.endpoints ?? {})) {
      const byTarget = new Map<string, Binding>();
      for (const b of e.bindings ?? []) {
        const t = b.target;
        if (!t || typeof b.cluster !== "string" || !BINDABLE.includes(b.cluster)) continue;
        let to: Pick<Binding, "to_kind" | "to" | "to_name" | "to_endpoint">;
        if (t.type === "group" && typeof t.id === "number") {
          const g = groups.find((x) => x.id === t.id);
          to = { to_kind: "group", to: g?.friendly_name ?? String(t.id), to_name: g?.friendly_name ?? `Group ${t.id}`, to_endpoint: null };
        } else if (t.type === "endpoint" && typeof t.ieee_address === "string") {
          const target = byAddress.get(t.ieee_address);
          if (target?.type === "Coordinator") continue;
          to = { to_kind: "device", to: t.ieee_address, to_name: target?.friendly_name ?? t.ieee_address, to_endpoint: typeof t.endpoint === "number" ? t.endpoint : null };
        } else continue;
        // Only what touches this device: bound from it, or bound to it.
        if (d.ieee_address !== z.ieee_address && !(to.to_kind === "device" && to.to === z.ieee_address)) continue;
        const key = `${to.to_kind} ${to.to} ${to.to_endpoint}`;
        const had = byTarget.get(key);
        if (had) had.clusters.push(b.cluster);
        else byTarget.set(key, { from: d.ieee_address, from_name: d.friendly_name, from_endpoint: ep, ...to, clusters: [b.cluster], what: "" });
      }
      for (const b of byTarget.values()) out.push({ ...b, what: sentence(b.clusters.map((c) => CLUSTER_WORDS[c])) });
    }
  }
  return out;
}

/** How often the device sends each value, as Zigbee2MQTT set it up. */
export function reportingOf(z: Z2mDevice): Reporting[] {
  const out: Reporting[] = [];
  for (const [endpoint, e] of Object.entries((z as Full).endpoints ?? {})) {
    for (const r of e.configured_reportings ?? []) {
      if (typeof r.cluster !== "string" || r.attribute === undefined) continue;
      const attribute = String(r.attribute);
      out.push({
        endpoint, cluster: r.cluster, attribute,
        label: REPORT_WORDS[`${r.cluster} ${attribute}`] ?? `${attribute} (${r.cluster})`,
        min: r.minimum_report_interval ?? 0, max: r.maximum_report_interval ?? 0,
        change: typeof r.reportable_change === "number" ? r.reportable_change : null,
      });
    }
  }
  return out;
}

/** The endpoints and their clusters, for the experts' corner. */
export function endpointsOf(z: Z2mDevice): { endpoint: string; input: string[]; output: string[] }[] {
  return Object.entries((z as Full).endpoints ?? {}).map(([endpoint, e]) => ({ endpoint, input: e.clusters?.input ?? [], output: e.clusters?.output ?? [] }));
}

/** Which clusters of `from` could be bound to something: the bindable ones it sends. */
export function bindableOf(z: Z2mDevice): string[] {
  const seen = new Set<string>();
  for (const e of Object.values((z as Full).endpoints ?? {})) for (const c of e.clusters?.output ?? []) if (BINDABLE.includes(c)) seen.add(c);
  return [...seen];
}
export const clusterWords = (c: string): string => CLUSTER_WORDS[c] ?? c;
