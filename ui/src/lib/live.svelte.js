// The network as the screens read it, kept current: the plugin's own view
// (who is on it, the last scan) asked again every few seconds, and each
// device's changes as homeCore hears them, which is what makes the map move.
import { changeWords, failed } from './zigbee.js';

const PULSE_MS = 2600;

export function watchNetwork(hc) {
	const s = $state({ net: null, error: '', pulses: {}, feed: [], now: Date.now(), status: null, statusError: '' });
	// Which Zigbee device each homeCore device belongs to.
	let owner = new Map();
	let before = new Map();
	let timers = [];

	async function read() {
		const [n, st] = await Promise.all([hc.query('network'), hc.query('status')]);
		s.error = failed(n);
		if (!s.error) {
			s.net = n.data;
			owner = new Map(n.data.nodes.flatMap((x) => x.devices.map((d) => [d.id, x])));
		}
		s.statusError = failed(st);
		if (!s.statusError) s.status = st.data;
	}

	function heard(list) {
		const first = before.size === 0;
		for (const d of list) {
			const node = owner.get(d.device_id);
			// Compared as text: the app may hand the same object again, changed.
			const text = JSON.stringify(d.attributes ?? {});
			const wasText = before.get(d.device_id);
			before.set(d.device_id, text);
			if (!node || first || wasText === undefined || wasText === text) continue;
			const words = changeWords(JSON.parse(wasText), d.attributes);
			const a = node.address.toLowerCase();
			s.pulses = { ...s.pulses, [a]: Date.now() };
			timers.push(
				setTimeout(() => {
					if (Date.now() - (s.pulses[a] ?? 0) < PULSE_MS - 50) return;
					const { [a]: _gone, ...rest } = s.pulses;
					s.pulses = rest;
				}, PULSE_MS)
			);
			if (words) s.feed = [{ key: `${d.device_id}${Date.now()}`, id: d.device_id, address: node.address, name: hc.devices.label(d), kind: d.device_type, words, at: Date.now() }, ...s.feed].slice(0, 8);
		}
	}

	void read();
	const poll = setInterval(() => void read(), 5000);
	// While pairing is open, or a device that tried to join is still being
	// shown, a joining device should show within a second or two.
	const quick = setInterval(() => {
		if (s.status?.pairing_open || s.status?.pairing?.some((e) => e.stage === 'found' || e.stage === 'reading')) void read();
	}, 1500);
	const clock = setInterval(() => (s.now = Date.now()), 1000);
	const off = hc.devices.subscribe(heard);
	return {
		state: s,
		read,
		stop() {
			clearInterval(poll);
			clearInterval(quick);
			clearInterval(clock);
			timers.forEach(clearTimeout);
			off?.();
		}
	};
}
