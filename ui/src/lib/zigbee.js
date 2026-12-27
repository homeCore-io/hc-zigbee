// What the Zigbee screens share: reading the plugin, words for signal and
// time, and where each device sits on the map. Pure where it can be, so it is
// tested.

/** Give a shadow root the app's parts (host.theme.sheet) beside its own. */
export function adopt(el, host) {
	const root = el?.shadowRoot;
	if (!root || !host) return;
	const sheet = host.theme.sheet;
	if (!root.adoptedStyleSheets.includes(sheet)) root.adoptedStyleSheets = [sheet, ...root.adoptedStyleSheets];
}

/** Why a query or action failed; '' when it did not. */
export function failed(r) {
	if (!r) return 'No answer';
	if (!r.ok) return r.error || 'It failed';
	if (r.data?.status === 'error') return r.data.error ?? 'It failed';
	return '';
}

/** "just now", "8 s ago", "8 min ago", "8 h ago", "3 d ago". */
export function ago(iso, now = Date.now()) {
	const t = typeof iso === 'number' ? iso : Date.parse(iso ?? '');
	if (!Number.isFinite(t)) return '';
	const s = Math.max(0, Math.round((now - t) / 1000));
	if (s < 2) return 'just now';
	if (s < 60) return `${s} s ago`;
	if (s < 3600) return `${Math.round(s / 60)} min ago`;
	if (s < 86400) return `${Math.round(s / 3600)} h ago`;
	return `${Math.round(s / 86400)} d ago`;
}

export const GOOD = 120;
export const FAIR = 60;
/** A link's or device's signal (0 to 255) in a word: good, fair, weak; '' when unknown. */
export const band = (lqi) => (typeof lqi !== 'number' ? '' : lqi >= GOOD ? 'good' : lqi >= FAIR ? 'fair' : 'weak');

export const isRouter = (n) => n.role === 'Router';
/** What a node is, for its symbol: a homeCore kind, or its Zigbee role. */
export const kindOf = (n) => n.devices?.[0]?.kind ?? (isRouter(n) ? 'router' : 'sensor');

/** The kinds the figures group devices into, with their words. */
export const FAMILIES = [
	['light', 'Lights', ['light']],
	['plug', 'Plugs and switches', ['switch']],
	['sensor', 'Sensors', ['temperature_sensor', 'contact_sensor', 'motion_sensor', 'water_sensor', 'smoke_sensor', 'sensor']],
	['cover', 'Covers and locks', ['cover', 'lock']],
	['remote', 'Remotes', ['remote']],
	['climate', 'Climate', ['thermostat', 'fan']]
];
export function families(nodes) {
	const out = FAMILIES.map(([id, label, kinds]) => ({ id, label, count: nodes.filter((n) => kinds.includes(kindOf(n))).length }));
	const rest = nodes.length - out.reduce((a, f) => a + f.count, 0);
	if (rest > 0) out.push({ id: 'other', label: 'Other', count: rest });
	return out.filter((f) => f.count > 0);
}

/**
 * The network as a tree from the coordinator: each node's parent is the one
 * the last scan found, else the coordinator (a device no scan has placed is
 * drawn straight to it). A loop in a bad scan is cut at the coordinator.
 */
export function tree(nodes, coordinator) {
	const root = coordinator?.address ?? 'coordinator';
	const known = new Set(nodes.map((n) => n.address.toLowerCase()));
	const parent = new Map();
	for (const n of nodes) {
		const p = n.parent?.toLowerCase();
		parent.set(n.address.toLowerCase(), p && known.has(p) && p !== n.address.toLowerCase() ? p : root);
	}
	// Cut loops: walk up from each; one that never reaches the root hangs off it.
	for (const a of known) {
		const seen = new Set([a]);
		let at = parent.get(a);
		while (at !== root) {
			if (seen.has(at)) {
				parent.set(a, root);
				break;
			}
			seen.add(at);
			at = parent.get(at) ?? root;
		}
	}
	const children = new Map([[root, []]]);
	for (const a of [...known].sort()) {
		const p = parent.get(a);
		if (!children.has(p)) children.set(p, []);
		children.get(p).push(a);
	}
	return { root, parent, children };
}

/** How many hops each node is from the coordinator. */
export function depths(t) {
	const d = new Map([[t.root, 0]]);
	const walk = (a) => {
		for (const c of t.children.get(a) ?? []) {
			d.set(c, d.get(a) + 1);
			walk(c);
		}
	};
	walk(t.root);
	return d;
}

/**
 * Where everything sits: the coordinator in the middle, each hop a ring
 * further out, every branch given the share of the circle its leaves need.
 * Positions depend only on who is on the network and who their parent is,
 * so the map holds still while readings change.
 */
export function layout(nodes, coordinator, { width = 1000, height = 620, pad = 70 } = {}) {
	const t = tree(nodes, coordinator);
	const leaves = new Map();
	const count = (a) => {
		const kids = t.children.get(a) ?? [];
		const n = kids.length ? kids.reduce((s, k) => s + count(k), 0) : 1;
		leaves.set(a, n);
		return n;
	};
	count(t.root);
	const d = depths(t);
	const deepest = Math.max(1, ...d.values());
	const cx = width / 2;
	const cy = height / 2;
	const rx = (width / 2 - pad) / deepest;
	const ry = (height / 2 - pad) / deepest;
	const at = new Map([[t.root, { x: cx, y: cy, angle: 0 }]]);
	const place = (a, from, to) => {
		const kids = t.children.get(a) ?? [];
		const total = kids.reduce((s, k) => s + leaves.get(k), 0);
		let start = from;
		for (const k of kids) {
			const span = ((to - from) * leaves.get(k)) / total;
			const angle = start + span / 2;
			const depth = d.get(k);
			at.set(k, { x: cx + Math.cos(angle) * rx * depth, y: cy + Math.sin(angle) * ry * depth, angle });
			place(k, start, start + span);
			start += span;
		}
	};
	// Start at the top, so a network of one hangs above the coordinator.
	place(t.root, -Math.PI / 2, (3 * Math.PI) / 2);
	return { at, tree: t, depths: d };
}

/**
 * The lines to draw. Each node's own line to its parent carries the signal
 * the device last reported (it is newer than any scan), else the scan's. `all` adds the
 * other links routers hear, which carry nothing unless a route changes.
 */
export function lines(nodes, links, t, all) {
	const byPair = new Map(links.map((l) => [[l.from, l.to].sort().join(' '), l]));
	const out = [];
	const drawn = new Set();
	for (const n of nodes) {
		const a = n.address.toLowerCase();
		const p = t.parent.get(a);
		const key = [a, p].sort().join(' ');
		drawn.add(key);
		const scanned = byPair.get(key);
		out.push({ from: a, to: p, lqi: n.link_quality ?? scanned?.lqi ?? null, route: true, lost: n.answering === false });
	}
	if (all) for (const [key, l] of byPair) if (!drawn.has(key)) out.push({ from: l.from, to: l.to, lqi: l.lqi, route: false, lost: false });
	return out;
}

/** The names from a node up to the coordinator, nearest first. */
export function pathOf(address, t, nameOf) {
	const out = [];
	let at = t.parent.get(address.toLowerCase());
	while (at && at !== t.root && out.length < 16) {
		out.push(nameOf(at));
		at = t.parent.get(at);
	}
	return out;
}

/** Figures under the map. */
export function figures(nodes, t) {
	const d = depths(t);
	const routers = nodes.filter(isRouter);
	const weak = nodes.filter((n) => n.answering === false || band(n.link_quality) === 'weak');
	return {
		routers: routers.length,
		routersDown: routers.filter((n) => n.answering === false).length,
		weak,
		hops: Math.max(0, ...nodes.map((n) => d.get(n.address.toLowerCase()) ?? 1))
	};
}

/** One device's change worth a line in "Happening now": the attribute that moved, in words. */
export function changeWords(before, after) {
	const SKIP = new Set(['link_quality', 'signal', 'last_seen', 'vendor', 'product', 'firmware_version', 'zigbee_address', 'zigbee_role', 'power_source']);
	const WORDS = {
		on: (v) => (v ? 'turned on' : 'turned off'),
		open: (v) => (v ? 'opened' : 'closed'),
		occupied: (v) => (v ? 'motion' : 'clear'),
		water_detected: (v) => (v ? 'water detected' : 'dry'),
		locked: (v) => (v ? 'locked' : 'unlocked'),
		action: (v) => (v ? `pressed ${String(v).replaceAll('_', ' ')}` : ''),
		brightness_pct: (v) => `brightness ${v}%`,
		temperature: (v) => `${v} °C`,
		humidity: (v) => `humidity ${v}%`,
		power_w: (v) => `power ${v} W`,
		battery_pct: (v) => `battery ${v}%`
	};
	const order = ['action', 'on', 'open', 'occupied', 'water_detected', 'locked', 'brightness_pct', 'power_w', 'temperature', 'humidity', 'battery_pct'];
	const moved = Object.keys(after ?? {}).filter((k) => !SKIP.has(k) && JSON.stringify(after[k]) !== JSON.stringify(before?.[k]) && after[k] !== null);
	if (!moved.length) return '';
	const k = order.find((o) => moved.includes(o)) ?? moved[0];
	const said = WORDS[k] ? WORDS[k](after[k]) : `${k.replaceAll('_', ' ')} ${typeof after[k] === 'object' ? 'changed' : after[k]}`;
	return said;
}
