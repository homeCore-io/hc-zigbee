<!-- The Zigbee network, drawn: the coordinator in the middle, every device a
     hop further out on the line it reaches it through. A line's color is its
     signal; its dashes move while a message crosses it. Positions come from
     who is on the network, so nothing jumps as readings change. -->
<script>
	import { band, isRouter, layout, lines } from './zigbee.js';

	let { nodes = [], links = [], coordinator = null, pulses = {}, selected = null, onselect = null, all = true, labels = true, compact = false } = $props();

	const W = 1000;
	const H = $derived(compact ? 560 : 620);
	const map = $derived(layout(nodes, coordinator, { width: W, height: H, pad: compact ? 50 : 84 }));
	const at = (a) => map.at.get(a) ?? map.at.get(map.tree.root);
	const drawn = $derived(lines(nodes, links, map.tree, all).map((l) => ({ ...l, a: at(l.from), b: at(l.to) })));
	const placed = $derived(
		nodes.map((n) => {
			const p = at(n.address.toLowerCase());
			return { n, p, t: label(n, p) };
		})
	);
	const hub = $derived(map.at.get(map.tree.root));
	const live = (a) => !!pulses[a];
	function r(n) {
		return isRouter(n) ? 17 : 11;
	}
	// A label sits on the side its lines do not: above when the devices it
	// connects to are mostly below it. With lines both ways it goes below,
	// pushed to the side the lower lines leave free.
	function label(n, p) {
		const a = n.address.toLowerCase();
		const ends = [map.tree.parent.get(a), ...(map.tree.children.get(a) ?? [])].map((x) => map.at.get(x)).filter(Boolean);
		const dy = ends.map((e) => Math.sign(Math.round(e.y - p.y)));
		const pull = dy.reduce((x, y) => x + y, 0);
		const under = pull === 0 ? p.y >= H / 2 || dy.some((v) => v > 0) : pull < 0;
		const lower = ends.filter((e) => Math.round(e.y - p.y) > 0);
		const side = pull === 0 && under && lower.length ? -Math.sign(lower.reduce((x, e) => x + (e.x - p.x), 0)) : 0;
		const gap = r(n);
		return { x: side * (gap + 6), anchor: side < 0 ? 'end' : side > 0 ? 'start' : 'middle', name: under ? gap + 20 : -gap - 22, sub: under ? gap + 35 : -gap - 8 };
	}

	function pick(n, e) {
		if (!onselect) return;
		if (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return;
		e.preventDefault();
		onselect(n.address);
	}
</script>

<svg class={[{ compact }]} viewBox="0 0 {W} {H}" role="group" aria-label="Map of the Zigbee network: {nodes.length} devices around the coordinator">
	<defs>
		<radialGradient id="glow"><stop offset="0" stop-color="var(--state-good)" stop-opacity="0.16" /><stop offset="1" stop-color="var(--state-good)" stop-opacity="0" /></radialGradient>
	</defs>
	<ellipse cx={W / 2} cy={H / 2} rx={W * 0.36} ry={H * 0.44} fill="url(#glow)" />

	{#each drawn as l (l.from + l.to)}
		<line class={['link', l.lost ? 'lost' : band(l.lqi) || 'unknown', { extra: !l.route, live: l.route && live(l.from) }]}
			x1={l.a.x}
			y1={l.a.y}
			x2={l.b.x}
			y2={l.b.y}
		
		
		
		/>
	{/each}

	{#each placed as { n, p, t } (n.address)}
		<g class={['node', isRouter(n) ? 'router' : 'end', { lost: n.answering === false, picked: selected === n.address, live: live(n.address.toLowerCase()) }]}
		
		
		
		
			transform="translate({p.x} {p.y})"
			role={onselect ? 'button' : undefined}
			tabindex={onselect ? 0 : undefined}
			aria-label="{n.name}, {isRouter(n) ? 'router' : 'battery device'}, {n.answering === false ? 'not answering' : n.link_quality == null ? 'signal unknown' : `signal ${n.link_quality}`}"
			aria-pressed={onselect ? selected === n.address : undefined}
			onclick={(e) => pick(n, e)}
			onkeydown={(e) => pick(n, e)}
		>
			<circle class="ring" r={r(n) + 7} />
			<circle class="dot" r={r(n)} />
			{#if labels}
				<text x={t.x} y={t.name} style:text-anchor={t.anchor} class="name">{n.name}</text>
				<text x={t.x} y={t.sub} style:text-anchor={t.anchor} class="sub">{n.answering === false ? 'not answering' : n.link_quality == null ? '' : `signal ${n.link_quality}`}</text>
			{/if}
		</g>
	{/each}

	{#if hub}
		<g class="node hub" transform="translate({hub.x} {hub.y})">
			<circle class="dot" r="23" />
			{#if labels}<text y="-32" class="name strong">Coordinator</text>{/if}
		</g>
	{/if}
</svg>

<style>
	svg {
		display: block;
		width: 100%;
		height: auto;
	}
	.link {
		stroke-width: 2.2;
		stroke-linecap: round;
		stroke: var(--ink-3);
		opacity: 0.75;
	}
	.link.good {
		stroke: var(--state-good);
	}
	.link.fair {
		stroke: var(--accent);
	}
	.link.weak,
	.link.lost {
		stroke: var(--state-bad);
	}
	.link.lost {
		stroke-dasharray: 7 7;
	}
	.link.extra {
		stroke-width: 1.2;
		stroke-dasharray: 3 7;
		opacity: 0.4;
	}
	.link.live {
		stroke-width: 3;
		stroke-dasharray: 6 8;
		opacity: 1;
		animation: flow 0.7s linear infinite;
	}
	@keyframes flow {
		to {
			stroke-dashoffset: -28;
		}
	}
	.dot {
		stroke-width: 2.6;
		fill: var(--surface);
	}
	.router .dot {
		stroke: var(--state-good);
		fill: color-mix(in srgb, var(--state-good) 22%, var(--surface));
	}
	.end .dot {
		stroke: var(--state-media);
		fill: color-mix(in srgb, var(--state-media) 22%, var(--surface));
	}
	.hub .dot {
		stroke: var(--accent);
		fill: color-mix(in srgb, var(--accent) 30%, var(--surface));
	}
	.lost .dot {
		stroke: var(--state-bad);
		fill: color-mix(in srgb, var(--state-bad) 22%, var(--surface));
	}
	.ring {
		fill: none;
		stroke: transparent;
		stroke-width: 2;
	}
	.picked .ring {
		stroke: var(--accent);
	}
	.live .ring {
		stroke: var(--state-good);
		animation: ping 1.2s ease-out infinite;
	}
	@keyframes ping {
		from {
			opacity: 0.9;
			transform: scale(0.8);
		}
		to {
			opacity: 0;
			transform: scale(1.7);
		}
	}
	g[role='button'] {
		cursor: pointer;
		outline: none;
	}
	g[role='button']:focus-visible .ring {
		stroke: var(--ink);
	}
	text {
		text-anchor: middle;
		fill: var(--ink);
		font-size: 15px;
	}
	.sub {
		fill: var(--ink-muted);
		font-size: 13px;
	}
	.strong {
		font-weight: 650;
	}
	.compact text {
		font-size: 20px;
	}
	.compact .sub {
		display: none;
	}
	@media (prefers-reduced-motion: reduce) {
		.link.live,
		.live .ring {
			animation: none;
		}
	}
</style>
