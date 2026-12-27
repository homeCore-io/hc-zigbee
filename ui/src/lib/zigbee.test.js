import { describe, expect, it } from 'vitest';
import { ago, band, changeWords, depths, families, figures, layout, lines, pathOf, tree } from './zigbee.js';

const C = { address: '0xc0' };
const node = (address, role, extra = {}) => ({ address, role, name: address, devices: [], link_quality: 150, answering: true, parent: null, ...extra });
const nodes = [node('0x01', 'Router'), node('0x02', 'Router', { parent: '0x01' }), node('0x03', 'EndDevice', { parent: '0x02', link_quality: 40 }), node('0x04', 'EndDevice', { answering: false })];

describe('the network as a tree', () => {
	const t = tree(nodes, C);
	it('hangs a device with no known parent off the coordinator', () => {
		expect(t.parent.get('0x04')).toBe('0xc0');
		expect(t.parent.get('0x03')).toBe('0x02');
		expect([...depths(t)]).toEqual(expect.arrayContaining([['0x01', 1], ['0x02', 2], ['0x03', 3], ['0x04', 1]]));
	});
	it('cuts a loop from a bad scan', () => {
		const loop = tree([node('0x01', 'Router', { parent: '0x02' }), node('0x02', 'Router', { parent: '0x01' })], C);
		expect([...depths(loop).keys()].sort()).toEqual(['0x01', '0x02', '0xc0']);
	});
	it('names the way to the coordinator', () => {
		expect(pathOf('0x03', t, (a) => a)).toEqual(['0x02', '0x01']);
		expect(pathOf('0x04', t, (a) => a)).toEqual([]);
	});
});

describe('the map', () => {
	it('puts everything inside the frame and holds still', () => {
		const a = layout(nodes, C);
		const b = layout([...nodes].reverse(), C);
		expect(a.at.get('0xc0')).toMatchObject({ x: 500, y: 310 });
		for (const [k, p] of a.at) {
			expect(p.x).toBeGreaterThanOrEqual(0);
			expect(p.x).toBeLessThanOrEqual(1000);
			expect(p.y).toBeGreaterThanOrEqual(0);
			expect(p.y).toBeLessThanOrEqual(620);
			expect(b.at.get(k)).toEqual(p);
		}
		const spots = new Set([...a.at.values()].map((p) => `${Math.round(p.x)},${Math.round(p.y)}`));
		expect(spots.size).toBe(a.at.size);
	});
	it('draws an empty network as the coordinator alone', () => {
		expect(layout([], C).at.size).toBe(1);
	});
	it('gives each device its line, at its own last signal, or the scan’s when it has none', () => {
		const t = tree(nodes, C);
		const scan = [{ from: '0x02', to: '0x01', lqi: 77 }, { from: '0x01', to: '0x04', lqi: 12 }, { from: '0x03', to: '0x01', lqi: 9 }];
		const route = lines(nodes, scan, t, false);
		expect(route).toHaveLength(4);
		expect(route.find((l) => l.from === '0x02')).toMatchObject({ to: '0x01', lqi: 150, route: true });
		const silent = nodes.map((n) => (n.address === '0x02' ? { ...n, link_quality: null } : n));
		expect(lines(silent, scan, t, false).find((l) => l.from === '0x02')).toMatchObject({ lqi: 77 });
		expect(route.find((l) => l.from === '0x03')).toMatchObject({ lqi: 40 });
		expect(route.find((l) => l.from === '0x04')).toMatchObject({ to: '0xc0', lost: true });
		expect(lines(nodes, scan, t, true).filter((l) => !l.route)).toHaveLength(2);
	});
});

it('figures', () => {
	const f = figures(nodes, tree(nodes, C));
	expect(f).toMatchObject({ routers: 2, routersDown: 0, hops: 3 });
	expect(f.weak.map((n) => n.address)).toEqual(['0x03', '0x04']);
});

it('families', () => {
	const kinds = (k) => ({ devices: [{ kind: k }], role: 'EndDevice' });
	expect(families([kinds('light'), kinds('light'), kinds('switch'), kinds('contact_sensor'), kinds('thing')])).toEqual([
		{ id: 'light', label: 'Lights', count: 2 },
		{ id: 'plug', label: 'Plugs and switches', count: 1 },
		{ id: 'sensor', label: 'Sensors', count: 1 },
		{ id: 'other', label: 'Other', count: 1 }
	]);
});

it('words', () => {
	expect([200, 120, 119, 60, 59, null].map(band)).toEqual(['good', 'good', 'fair', 'fair', 'weak', '']);
	expect(ago('2026-01-01T00:00:00Z', Date.parse('2026-01-01T00:00:30Z'))).toBe('30 s ago');
	expect(ago(null)).toBe('');
	expect(changeWords({ on: false, link_quality: 1 }, { on: true, link_quality: 9 })).toBe('turned on');
	expect(changeWords({ open: false }, { open: true, battery_pct: 90 })).toBe('opened');
	expect(changeWords({ action: null }, { action: 'arrow_left_click' })).toBe('pressed arrow left click');
	expect(changeWords({ link_quality: 1 }, { link_quality: 2 })).toBe('');
	expect(changeWords({}, { mode: 'eco' })).toBe('mode eco');
});
