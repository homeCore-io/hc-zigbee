import { describe, expect, it } from 'vitest';
import { pairRows, signalBars, signalCounts, ago, band, changeWords, depths, families, figures, layout, lines, pathOf, tree } from './zigbee.js';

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

import { bars, chartOf, clock, familyOf, nowOf, rank, spark, times } from './zigbee.js';

describe('the Devices screen', () => {
	const dev = (device_type, attributes, available = true) => ({ device_id: 'zigbee.x', device_type, attributes, available });

	it('says what each kind of device says now', () => {
		expect(nowOf(dev('light', { on: true, brightness_pct: 60, color_temp: 2700 }))).toEqual({ big: '60%', small: 'warm white', tone: 'on' });
		expect(nowOf(dev('light', { on: false, brightness_pct: 60 }))).toMatchObject({ big: 'Off', tone: 'off' });
		expect(nowOf(dev('switch', { on: true, power_w: 412.4, energy_kwh: 3.14 }))).toEqual({ big: '412 W', small: '3.1 kWh in all', tone: 'on' });
		expect(nowOf(dev('temperature_sensor', { temperature: 21.46, humidity: 41.2 }))).toEqual({ big: '21.5 °C', small: '41% humidity', tone: '' });
		expect(nowOf(dev('contact_sensor', { open: false }))).toMatchObject({ big: 'Closed', tone: 'off' });
		expect(nowOf(dev('water_sensor', { water_detected: true }))).toMatchObject({ big: 'Wet', tone: 'bad' });
		expect(nowOf(dev('cover', { position: 70, open: true }))).toMatchObject({ big: '70%', small: 'open' });
		expect(nowOf(dev('remote', { action: null }))).toMatchObject({ big: 'Waiting' });
		expect(nowOf(dev('remote', { action: 'brightness_up' }))).toMatchObject({ big: 'brightness up' });
	});

	it('says only that a device is not answering', () => {
		expect(nowOf(dev('light', { on: true }, false))).toEqual({ big: 'Not answering', small: '', tone: 'bad' });
	});

	it('charts power, temperature and openings', () => {
		expect(chartOf(dev('switch', { on: true, power_w: 4 }))).toBe('power_w');
		expect(chartOf(dev('temperature_sensor', { temperature: 20 }))).toBe('temperature');
		expect(chartOf(dev('contact_sensor', { open: true }))).toBe('open');
		expect(chartOf(dev('light', { on: true }))).toBe('');
	});

	it('draws a line through readings and none through one', () => {
		const p = [{ at: '2026-12-27T00:00:00Z', value: 10 }, { at: '2026-12-27T12:00:00Z', value: 20 }, { at: '2026-12-28T00:00:00Z', value: 10 }];
		expect(spark(p, 100, 20).line).toBe('M0,18L50,2L100,18');
		expect(spark(p, 100, 20).fill).toBe('M0,18L50,2L100,18L100,20L0,20Z');
		expect(spark(p.slice(0, 1)).line).toBe('');
		expect(spark([{ at: '2026-12-27T00:00:00Z', value: 5 }, { at: '2026-12-27T01:00:00Z', value: 5 }], 100, 20).line).toBe('M0,10L100,10');
	});

	it('counts openings, not readings', () => {
		expect(times([{ value: false }, { value: true }, { value: true }, { value: false }, { value: true }])).toBe(2);
	});

	it('puts trouble first', () => {
		const ok = { read: 'SUCCESSFUL', link_quality: 200 };
		expect(rank(dev('light', {}, false), ok)).toBe(0);
		expect(rank(dev('light', {}), { read: 'FAILED' })).toBe(1);
		expect(rank(dev('sensor', { battery_pct: 8 }), ok)).toBe(2);
		expect(rank(dev('sensor', {}), { read: 'SUCCESSFUL', link_quality: 30 })).toBe(3);
		expect(rank(dev('sensor', { battery_pct: 80 }), ok)).toBe(4);
	});

	it('has the small words right', () => {
		expect(clock(192000)).toBe('3:12');
		expect(clock(-5)).toBe('0:00');
		expect([bars(null), bars(30), bars(66), bars(140), bars(221)]).toEqual([0, 1, 2, 3, 4]);
		expect(familyOf('contact_sensor')).toBe('sensor');
		expect(familyOf('whatever')).toBe('other');
	});
});

import { pathWords, reportWords, span } from './zigbee.js';

describe("a device's own section", () => {
	it('says seconds as a person does', () => {
		expect([span(3), span(60), span(90), span(3600), span(62000), span(undefined)]).toEqual(['3 s', '1 min', '1.5 min', '1 hour', '17.2 hours', '']);
	});
	it('says how it reaches the coordinator', () => {
		expect(pathWords({ placed: false, path: [] })).toMatch(/^Not placed yet/);
		expect(pathWords({ placed: true, path: [] })).toBe('Straight to the coordinator');
		expect(pathWords({ placed: true, path: ['Hall plug', 'Kitchen strip'] })).toBe('Through Hall plug, then Kitchen strip');
	});
	it('says how often a value is reported', () => {
		expect(reportWords({ min: 3, max: 3600, change: 1 })).toBe('No more than every 3 s, at least every 1 hour, when it changes by 1');
		expect(reportWords({ min: 0, max: 3600, change: 0 })).toBe('At least every 1 hour, on any change');
		expect(reportWords({ min: 0, max: 65535, change: null })).toBe('Not reported on its own');
	});
});

it('counts every device in a signal band, those with no reading too', () => {
	expect(signalCounts([{ link_quality: 200 }, { link_quality: 130 }, { link_quality: 80 }, { link_quality: null }])).toEqual({ good: 2, fair: 1, weak: 0, unknown: 1 });
});

describe('pairRows', () => {
	const at = 1_000_000;
	const one = (stage, more = {}) => ({ pairing_open: true, pairing: [{ address: '0x1', name: '0x1', model: 'Aqara TH', stage, at, first: at, kinds: [], ...more }] });
	it('says how far a joining device got', () => {
		expect(pairRows(one('found'), at + 1000)[0]).toMatchObject({ step: 0, tone: 'now' });
		expect(pairRows(one('reading'), at + 1000)[0]).toMatchObject({ step: 1, tone: 'now' });
		expect(pairRows(one('added', { kinds: ['temperature_sensor'] }), at)[0]).toMatchObject({ step: 2, tone: 'good' });
		expect(pairRows(one('failed'), at)[0]).toMatchObject({ step: 1, tone: 'bad' });
		expect(pairRows(one('left'), at)[0].tone).toBe('off');
	});
	it('warns when a device being read has gone quiet', () => {
		const r = pairRows(one('reading'), at + 60_000)[0];
		expect(r.tone).toBe('warn');
		expect(r.words).toMatch(/Keep it awake/);
	});
	it('keeps recent ones a few minutes after pairing closes, then drops them', () => {
		const closed = { ...one('added'), pairing_open: false };
		expect(pairRows(closed, at + 60_000)).toHaveLength(1);
		expect(pairRows(closed, at + 6 * 60_000)).toHaveLength(0);
	});
});

it('puts each reading in a bar of its own band', () => {
	// 59 is weak, 60 and 119 fair, 120 and 255 good.
	expect(signalBars([0, 59, 60, 119, 120, 255])).toEqual([1, 1, 1, 1, 1, 0, 1]);
});
