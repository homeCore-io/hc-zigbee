// The Zigbee network as the map draws it: who is on it, and who hears whom.
// Who is on it comes from Zigbee2MQTT's device list and is always current.
// Who hears whom comes from a scan (`bridge/request/networkmap`), which asks
// every router for its neighbors: slow, and it loads the network, so it is
// run on request and kept.

/**
 * One radio link from a scan: `to` hears `from` at `lqi`. Zigbee2MQTT reads
 * each router's neighbor table and reports one link per entry, with the
 * neighbor as the source and the router asked as the target.
 */
export interface Link {
  from: string;
  to: string;
  /** 0 to 255, as the hearing side measured it. */
  lqi: number;
  /** What `from` is to `to`: its parent, its child, or a neighboring router. */
  relation: "parent" | "child" | "sibling" | "other";
}

export interface Scan {
  /** When the scan finished, ISO. */
  at: string;
  links: Link[];
  /** Routers that did not answer the scan, by address. */
  failed: string[];
}

// Zigbee's neighbor table, the neighbor's part: 0 parent, 1 child, 2 sibling,
// 3 none, 4 previous child. Checked against Zigbee2MQTT 2.14.4: a sensor on
// the coordinator comes back as source sensor, target coordinator, 1.
const RELATION: Link["relation"][] = ["parent", "child", "sibling", "other", "other"];

const address = (v: unknown): string | null => {
  if (typeof v === "string" && /^0x[0-9a-f]{16}$/i.test(v)) return v.toLowerCase();
  if (v && typeof v === "object") return address((v as { ieeeAddr?: unknown }).ieeeAddr);
  return null;
};

/**
 * A scan from Zigbee2MQTT's raw network map (`{ nodes, links }`). Links
 * between addresses it does not know are kept: the caller draws only the
 * ones whose ends it has. Throws when the answer is not a map at all.
 */
export function scanFrom(value: unknown, at: Date = new Date()): Scan {
  const v = value as { nodes?: unknown; links?: unknown } | null;
  if (!v || !Array.isArray(v.links) || !Array.isArray(v.nodes)) throw new Error("Zigbee2MQTT's answer was not a network map (no nodes or links in it)");
  const best = new Map<string, Link>();
  for (const raw of v.links as Record<string, unknown>[]) {
    const from = address(raw?.source) ?? address(raw?.sourceIeeeAddr);
    const to = address(raw?.target) ?? address(raw?.targetIeeeAddr);
    const lqi = typeof raw?.lqi === "number" ? raw.lqi : typeof raw?.linkquality === "number" ? raw.linkquality : null;
    if (!from || !to || from === to || lqi === null) continue;
    const relation = RELATION[typeof raw.relationship === "number" ? raw.relationship : 3] ?? "other";
    const link: Link = { from, to, lqi: Math.max(0, Math.min(255, Math.round(lqi))), relation };
    // Each side reports the other; one line per pair, the better-known one:
    // a parent or child link over a neighbor's, then the stronger.
    const key = [from, to].sort().join(" ");
    const had = best.get(key);
    const rank = (l: Link) => (l.relation === "parent" || l.relation === "child" ? 2 : l.relation === "sibling" ? 1 : 0);
    if (!had || rank(link) > rank(had) || (rank(link) === rank(had) && link.lqi > had.lqi)) best.set(key, link);
  }
  const failed = (v.nodes as Record<string, unknown>[])
    .filter((n) => Array.isArray(n?.failed) && (n.failed as unknown[]).length > 0)
    .map((n) => address(n.ieeeAddr))
    .filter((a): a is string => !!a);
  return { at: at.toISOString(), links: [...best.values()], failed };
}

/** A scan read back from the file it was kept in; null when it is not one. */
export function scanFromFile(text: string): Scan | null {
  try {
    const s = JSON.parse(text) as Scan;
    if (typeof s?.at !== "string" || !Array.isArray(s.links)) return null;
    const links = s.links.filter((l) => address(l?.from) && address(l?.to) && typeof l?.lqi === "number");
    return { at: s.at, links, failed: Array.isArray(s.failed) ? s.failed.filter((a) => typeof a === "string") : [] };
  } catch {
    return null;
  }
}

/**
 * Which node each device reaches the coordinator through, from a scan's
 * parent and child links: `{ device address: parent address }`. A device the
 * scan did not place is left out (the map draws it to the coordinator with
 * its own last signal).
 */
export function parentsOf(scan: Scan | null, known: Set<string>, coordinator: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!scan) return out;
  const seen = new Map<string, number>();
  for (const l of scan.links) {
    if (!known.has(l.from) || !known.has(l.to)) continue;
    const pair = l.relation === "child" ? [l.from, l.to] : l.relation === "parent" ? [l.to, l.from] : null;
    if (!pair) continue;
    const [child, parent] = pair;
    if (child === coordinator) continue;
    if ((seen.get(child) ?? -1) >= l.lqi) continue;
    seen.set(child, l.lqi);
    out[child] = parent;
  }
  return out;
}
