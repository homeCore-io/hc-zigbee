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
	['sensor', 'Sensors', ['temperature_sensor', 'contact_sensor', 'motion_sensor', 'occupancy_sensor', 'water_sensor', 'smoke_sensor', 'sensor']],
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

// ---- the Devices screen ----

/** Which family (a chip on Devices) a homeCore kind belongs to. */
export const familyOf = (kind) => FAMILIES.find(([, , kinds]) => kinds.includes(kind))?.[0] ?? 'other';

const KIND_WORDS = {
	light: 'Light',
	switch: 'Plug or switch',
	temperature_sensor: 'Temperature sensor',
	contact_sensor: 'Door or window sensor',
	motion_sensor: 'Motion sensor',
	occupancy_sensor: 'Motion sensor',
	water_sensor: 'Leak sensor',
	smoke_sensor: 'Smoke sensor',
	cover: 'Cover',
	lock: 'Lock',
	remote: 'Remote',
	thermostat: 'Thermostat',
	fan: 'Fan',
	sensor: 'Sensor'
};
export const kindWords = (kind) => KIND_WORDS[kind] ?? 'Device';

const n = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const round = (v, places = 0) => String(Math.round(v * 10 ** places) / 10 ** places);

/** A temperature in the person's unit, from °C. */
export function temp(hc, c) {
	const v = n(c);
	if (v === undefined) return '';
	return (hc?.units?.show?.(v, '°C')?.text ?? `${round(v, 1)} °C`).replace(/^-/, '−');
}

/** A color temperature in a word a person uses. */
export const warmth = (k) => (n(k) === undefined ? '' : k < 3000 ? 'warm white' : k < 4500 ? 'white' : 'cool white');

/**
 * What a device says now, for its card and its row: the big words, the small
 * ones beside them, and a tone ('on', 'off', 'good', 'bad', or '' for a
 * reading). A device that is not answering says only that.
 */
export function nowOf(d, hc) {
	const a = d.attributes ?? {};
	if (!d.available) return { big: 'Not answering', small: '', tone: 'bad' };
	if (a.water_detected === true) return { big: 'Wet', small: '', tone: 'bad' };
	if (a.water_detected === false) return { big: 'Dry', small: '', tone: 'good' };
	if (a.smoke === true) return { big: 'Smoke', small: '', tone: 'bad' };
	if (a.smoke === false) return { big: 'Clear', small: '', tone: 'good' };
	if (typeof a.open === 'boolean' && d.device_type !== 'cover') return { big: a.open ? 'Open' : 'Closed', small: '', tone: a.open ? 'on' : 'off' };
	if (n(a.position) !== undefined) return { big: `${round(a.position)}%`, small: a.position === 0 ? 'closed' : 'open', tone: a.position > 0 ? 'on' : 'off' };
	if (typeof a.locked === 'boolean') return { big: a.locked ? 'Locked' : 'Unlocked', small: '', tone: a.locked ? 'good' : 'on' };
	const moving = a.motion ?? a.occupied;
	if (typeof moving === 'boolean') return { big: moving ? 'Movement' : 'Still', small: '', tone: moving ? 'on' : 'off' };
	if (n(a.temperature) !== undefined && typeof a.on !== 'boolean') return { big: temp(hc, a.temperature), small: n(a.humidity) !== undefined ? `${round(a.humidity)}% humidity` : '', tone: '' };
	if (typeof a.on === 'boolean') {
		if (n(a.power_w) !== undefined) return { big: a.on ? `${round(a.power_w, a.power_w < 10 ? 1 : 0)} W` : 'Off', small: n(a.energy_kwh) !== undefined ? `${round(a.energy_kwh, 1)} kWh in all` : '', tone: a.on ? 'on' : 'off' };
		if (!a.on) return { big: 'Off', small: '', tone: 'off' };
		return { big: n(a.brightness_pct) !== undefined ? `${round(a.brightness_pct)}%` : 'On', small: warmth(a.color_temp), tone: 'on' };
	}
	if (n(a.humidity) !== undefined) return { big: `${round(a.humidity)}%`, small: 'humidity', tone: '' };
	if (d.device_type === 'remote' || 'action' in a) return { big: a.action ? String(a.action).replaceAll('_', ' ') : 'Waiting', small: a.action ? 'pressed' : 'for a press', tone: a.action ? 'on' : 'off' };
	return { big: 'Reporting', small: '', tone: '' };
}

/** The reading a card charts over the last day, if its kind has one. */
export function chartOf(d) {
	const a = d.attributes ?? {};
	if (n(a.power_w) !== undefined) return 'power_w';
	if (n(a.temperature) !== undefined && typeof a.on !== 'boolean') return 'temperature';
	if (typeof a.open === 'boolean' && d.device_type !== 'cover') return 'open';
	return '';
}

/**
 * A line through `points` ({ at, value }) in a box `width` by `height`:
 * the path for the line and the one that fills under it. '' for fewer than
 * two numbers. A flat run is drawn in the middle.
 */
export function spark(points, width = 240, height = 36) {
	const list = (points ?? []).map((p) => ({ t: Date.parse(p.at), v: n(p.value) })).filter((p) => Number.isFinite(p.t) && p.v !== undefined);
	if (list.length < 2) return { line: '', fill: '' };
	const t0 = list[0].t;
	const span = list.at(-1).t - t0 || 1;
	const lo = Math.min(...list.map((p) => p.v));
	const range = Math.max(...list.map((p) => p.v)) - lo;
	const y = (v) => (range ? height - 2 - ((v - lo) / range) * (height - 4) : height / 2);
	const pts = list.map((p) => `${round(((p.t - t0) / span) * width, 1)},${round(y(p.v), 1)}`);
	const line = `M${pts.join('L')}`;
	return { line, fill: `${line}L${width},${height}L0,${height}Z` };
}

/** How many times a true/false reading became true in `points`. */
export function times(points) {
	let count = 0;
	let was;
	for (const p of points ?? []) {
		if (p.value === true && was !== true) count++;
		was = p.value;
	}
	return count;
}

/** Trouble first: not answering, then not read, then low battery, then weak, then the rest. */
export function rank(d, node) {
	if (!d.available) return 0;
	if (node && node.read !== 'SUCCESSFUL') return 1;
	if (lowBattery(d, node)) return 2;
	if (band(node?.link_quality) === 'weak') return 3;
	return 4;
}
export const batteryOf = (d, node) => n(d.attributes?.battery_pct) ?? n(node?.battery_pct);
export const lowBattery = (d, node) => d.attributes?.battery_low === true || (batteryOf(d, node) ?? 100) <= 15;

/** Time left, as a clock: "3:12". */
export function clock(ms) {
	const s = Math.max(0, Math.round(ms / 1000));
	return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** How many of four signal bars are lit for a 0 to 255 signal. */
export const bars = (lqi) => (n(lqi) === undefined ? 0 : lqi >= 180 ? 4 : lqi >= GOOD ? 3 : lqi >= FAIR ? 2 : 1);

// ---- a device's own section ----

/** Seconds as a person says them: "3 s", "5 min", "1 hour", "18 hours". */
export function span(seconds) {
	const s = n(seconds);
	if (s === undefined) return '';
	if (s < 60) return `${round(s)} s`;
	if (s < 3600) return `${round(s / 60, s % 60 ? 1 : 0)} min`;
	const h = round(s / 3600, s % 3600 ? 1 : 0);
	return `${h} ${h === '1' ? 'hour' : 'hours'}`;
}

/** How a device reaches the coordinator, in words. */
export function pathWords(detail) {
	if (!detail.placed) return 'Not placed yet: scan the network on the Network tab';
	return detail.path?.length ? `Through ${detail.path.join(', then ')}` : 'Straight to the coordinator';
}

/** How often a value is reported, in words. */
export function reportWords(r) {
	if (r.max >= 65535) return 'Not reported on its own';
	const often = r.min > 0 ? `No more than every ${span(r.min)}, at least every ${span(r.max)}` : `At least every ${span(r.max)}`;
	return r.change ? `${often}, when it changes by ${r.change}` : `${often}, on any change`;
}

/**
 * How many devices are in each signal band, with those that have sent no
 * reading counted too, so the figures add up to the device count.
 */
export function signalCounts(nodes) {
	const n = { good: 0, fair: 0, weak: 0, unknown: 0 };
	for (const x of nodes) n[band(x.link_quality) || 'unknown']++;
	return n;
}

/** How long a device that tried to join stays on the pairing panel once pairing has closed. */
export const PAIR_SHOWN_MS = 5 * 60_000;

/** A device mid-read that has said nothing for this long has likely gone back to sleep. */
export const PAIR_SLOW_MS = 45_000;

/**
 * The devices that tried to join, as the pairing panel draws them: how far
 * each got (0 found, 1 being read, 2 added), whether that went wrong, and
 * what to tell the person. While pairing is open all that the plugin still
 * holds are shown; after it closes, only the recent ones.
 */
export function pairRows(status, now = Date.now()) {
	const open = status?.pairing_open === true;
	return (status?.pairing ?? [])
		.filter((e) => open || now - e.at < PAIR_SHOWN_MS)
		.map((e) => {
			const what = e.description || e.model || 'A new device';
			const kinds = (e.kinds ?? []).map((k) => kindWords(k).toLowerCase());
			const slow = now - e.at > PAIR_SLOW_MS;
			const row = { address: e.address, name: e.name, what, at: e.at, step: 0, tone: 'now', words: '' };
			if (e.stage === 'found') {
				row.words = slow ? 'It joined, but Zigbee2MQTT has not started reading it. Press its button to wake it.' : 'It joined. Zigbee2MQTT reads what it can do next.';
				row.tone = slow ? 'warn' : 'now';
			} else if (e.stage === 'reading') {
				row.step = 1;
				row.words = slow ? 'Still being read. Keep it awake: press its button every few seconds, close to the adapter.' : 'Zigbee2MQTT is reading what it can do. This takes up to a minute.';
				row.tone = slow ? 'warn' : 'now';
			} else if (e.stage === 'added') {
				row.step = 2;
				row.tone = e.supported === false ? 'warn' : 'good';
				row.words =
					e.supported === false
						? 'Paired, but Zigbee2MQTT does not know this model, so nothing is known about what it can do.'
						: kinds.length
							? `Added to homeCore as ${kinds.join(' and ')}.`
							: 'Added. Its homeCore device appears in a moment.';
			} else if (e.stage === 'failed') {
				row.step = 1;
				row.tone = 'bad';
				row.words = 'Zigbee2MQTT could not read what it can do. Wake it and pair it again close to the adapter.';
			} else {
				row.tone = 'off';
				row.words = 'It left the network.';
			}
			return row;
		});
}

/** Where the signal chart's seven bars begin: two weak, two fair, three good, so a bar's color is its devices' word. */
export const SIGNAL_BARS = [0, FAIR / 2, FAIR, (FAIR + GOOD) / 2, GOOD, 165, 210];

/** How many readings fall in each of the chart's bars. */
export function signalBars(values) {
	const bars = SIGNAL_BARS.map(() => 0);
	for (const v of values) bars[SIGNAL_BARS.findLastIndex((from) => v >= from)]++;
	return bars;
}
