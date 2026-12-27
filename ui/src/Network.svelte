<svelte:options customElement={{ tag: 'hc-zigbee-network', props: { host: { type: 'Object' } } }} />

<!-- The Network tab: the live map, the device picked on it, what is happening
     now, figures, and the links that need help. Who is on the map is always
     current; the links between devices come from the last scan. -->
<script>
	import Mesh from './lib/Mesh.svelte';
	import { watchNetwork } from './lib/live.svelte.js';
	import { adopt, ago, band, failed, figures, isRouter, pathOf, tree } from './lib/zigbee.js';

	let { host: hc } = $props();
	const me = $host();
	$effect(() => adopt(me, hc));

	let live = $state(null);
	$effect(() => {
		if (!hc) return;
		const w = watchNetwork(hc);
		live = w;
		return () => w.stop();
	});
	const s = $derived(live?.state);
	const net = $derived(s?.net);
	const nodes = $derived(net?.nodes ?? []);
	const admin = $derived(!!(hc?.me.isAdmin || hc?.me.can('plugins:write')));

	let all = $state(true);
	let labels = $state(true);
	let picked = $state(null);
	const t = $derived(tree(nodes, net?.coordinator));
	const byAddress = $derived(new Map(nodes.map((n) => [n.address.toLowerCase(), n])));
	const nameOf = (a) => byAddress.get(a)?.name ?? a;
	const sel = $derived(nodes.find((n) => n.address === picked) ?? null);
	const selPath = $derived(sel ? pathOf(sel.address, t, nameOf) : []);
	const selCarries = $derived(sel ? (t.children.get(sel.address.toLowerCase()) ?? []).map(nameOf) : []);
	const selHears = $derived(
		sel
			? (net?.links ?? [])
					.filter((l) => l.from === sel.address.toLowerCase() || l.to === sel.address.toLowerCase())
					.map((l) => (l.from === sel.address.toLowerCase() ? l.to : l.from))
					.filter((a) => a !== t.parent.get(sel.address.toLowerCase()) && !(t.children.get(sel.address.toLowerCase()) ?? []).includes(a) && byAddress.has(a))
					.map(nameOf)
			: []
	);
	const f = $derived(figures(nodes, t));
	const open = (n) => n.devices[0] && hc.ui.openDevice(n.devices[0].id);

	let busy = $state('');
	let error = $state('');
	let said = $state('');
	async function scan() {
		error = '';
		said = '';
		busy = 'scan';
		const r = await hc.action('scan_network');
		busy = '';
		error = failed(r);
		if (!error) {
			const missed = r.data.scan_failed?.length ?? 0;
			said = missed ? `Scanned. ${missed} ${missed === 1 ? 'router' : 'routers'} did not answer, so some links are missing.` : 'Scanned.';
		}
		void live?.read();
	}
	async function pairThrough(n) {
		error = '';
		busy = 'pair';
		const r = await hc.action('permit_join', { seconds: 240, through: n.address });
		busy = '';
		error = failed(r);
		if (!error) said = `Pairing is open through ${n.name} for 4 minutes. Put the new device in pairing mode near it.`;
	}
	const scanning = $derived(busy === 'scan' || !!net?.scanning);

	const why = (n) => {
		const a = n.address.toLowerCase();
		const p = t.parent.get(a);
		const via = p === t.root ? 'straight to the coordinator' : `through ${nameOf(p)}`;
		if (n.answering === false) return [`${n.name} is not answering`, `It reached the network ${via}.${n.heard_at ? ` Last heard ${ago(n.heard_at, s.now)}.` : ''} Check its battery or power, then move it or a router closer.`];
		return [`${n.name} reaches the network ${via} at signal ${n.link_quality}`, isRouter(n) ? 'A router this weak drops messages for everything behind it. Move it, or add a plug between it and the coordinator.' : 'A mains-powered Zigbee plug or bulb between them gives it a nearer router. Pair it again near that router afterward.'];
	};
	const weakWhy = $derived(f.weak.map((n) => ({ n, title: why(n)[0], help: why(n)[1] })));
</script>

<div class="page">
	{#if s?.error && !net}
		<div class="hc-notice bad" role="alert"><span class="hc-notice-text">The plugin didn’t answer: {s.error}<span class="hc-small">Trying again every 5 seconds.</span></span></div>
	{/if}
	{#if error}<div class="hc-notice bad" role="alert"><span class="hc-notice-text">{error}</span></div>{/if}
	{#if net && !net.connected}
		<div class="hc-notice bad"><span class="hc-notice-text">Zigbee2MQTT is not connected<span class="hc-small">The map shows the network as it was last known. Nothing on it updates until the connection is back.</span></span></div>
	{/if}

	<div class="top">
		<section class="hc-panel map">
			<div class="hc-panel-head">
				<h2><span class={['livetag', { off: !net?.connected }]}><i></i>{net?.connected ? 'Live' : 'Paused'}</span> Network map</h2>
				<span class="tools">
					<span class="hc-seg" role="group" aria-label="Which links to draw">
						<button type="button" aria-pressed={all} onclick={() => (all = true)}>All links</button>
						<button type="button" aria-pressed={!all} onclick={() => (all = false)}>Routes only</button>
					</span>
					<label class="names"><input type="checkbox" class="hc-switch" bind:checked={labels} />Names</label>
				</span>
			</div>
			{#if !net}
				<div class="hc-empty">Asking the plugin</div>
			{:else if !nodes.length}
				<div class="hc-empty"><strong>No devices yet</strong>Pair a device from Overview and it appears here.</div>
			{:else}
				<div class="canvas">
					<Mesh {nodes} links={net.links} coordinator={net.coordinator} pulses={s.pulses} selected={picked} onselect={(a) => (picked = picked === a ? null : a)} {all} {labels} />
				</div>
				<p class="key hc-small">
					<span><i class="k hub"></i>Coordinator</span><span><i class="k router"></i>Router, always on</span><span><i class="k end"></i>Battery device</span>
					<span><i class="k l good"></i>Strong link</span><span><i class="k l fair"></i>Fair</span><span><i class="k l weak"></i>Weak or lost</span><span><i class="k l flow"></i>Moving: a message right now</span>
				</p>
			{/if}
			<div class="hc-panel-body foot">
				<span class="hc-small"
					>Signal, messages and who is answering update as they happen, at no cost to the network. {net?.scanned_at
						? `Which device hears which comes from a scan, last run ${ago(net.scanned_at, s.now)}.`
						: 'Which device goes through which router is not known until a scan: for now every device is drawn straight to the coordinator.'}</span
				>
				{#if said}<span class="hc-small" role="status">{said}</span>{/if}
				{#if admin}<span><button class="hc-btn small" disabled={scanning || !net?.connected} onclick={scan}>{scanning ? 'Scanning, up to a few minutes' : 'Scan now'}</button></span>{/if}
			</div>
		</section>

		<div class="side">
			{#if sel}
				<section class="hc-panel picked">
					<div class="hc-panel-head">
						<h2>{sel.name}</h2>
						{#if sel.devices[0]}<button class="hc-btn small" onclick={() => open(sel)}>Open</button>{/if}
					</div>
					<dl class="hc-kv">
						<dt>Is</dt>
						<dd>{[sel.vendor, sel.model].filter(Boolean).join(' ') || 'Unknown model'}</dd>
						<dt>Role</dt>
						<dd>{isRouter(sel) ? 'Router, passes messages on' : 'Battery device, sleeps between reports'}</dd>
						<dt>Reaches it</dt>
						<dd>{selPath.length ? `Through ${selPath.join(', then ')}` : 'Straight to the coordinator'}{typeof sel.link_quality === 'number' ? `, signal ${sel.link_quality} (${band(sel.link_quality)})` : ''}</dd>
						{#if selCarries.length}<dt>Carries</dt><dd>{selCarries.join(', ')}</dd>{/if}
						{#if selHears.length}<dt>Also hears</dt><dd>{selHears.join(', ')}</dd>{/if}
						<dt>Last heard</dt>
						<dd>{sel.heard_at ? ago(sel.heard_at, s.now) : 'Not since the plugin started'}{sel.messages ? `, ${sel.messages} ${sel.messages === 1 ? 'message' : 'messages'} since` : ''}</dd>
						{#if typeof sel.battery_pct === 'number'}<dt>Battery</dt><dd>{sel.battery_pct}%</dd>{/if}
					</dl>
					{#if admin && isRouter(sel) && net.connected}
						<ul class="hc-list foot">
							<li class="hc-item"><span class="hc-item-body">Pair a new device through this router<span class="hc-small">For a device that is far from the coordinator.</span></span><button class="hc-btn small" disabled={busy === 'pair'} onclick={() => pairThrough(sel)}>Pair here</button></li>
						</ul>
					{/if}
				</section>
			{:else if nodes.length}
				<section class="hc-panel"><div class="hc-panel-body"><span class="hc-small">Pick a device on the map to see how it reaches the coordinator and what it carries.</span></div></section>
			{/if}

			<section class="hc-panel">
				<div class="hc-panel-head"><h2>Happening now</h2><span class={['livetag', { off: !net?.connected }]}><i></i>{net?.connected ? 'Live' : 'Paused'}</span></div>
				{#if s?.feed.length}
					<ul class="hc-list">
						{#each s.feed as e (e.key)}
							<li class="hc-item"><button class="row" onclick={() => (picked = e.address)}><span class="hc-item-body">{e.name}<span class="hc-small">{e.words}</span></span><span class="hc-small hc-num when">{ago(e.at, s.now).replace(' ago', '')}</span></button></li>
						{/each}
					</ul>
				{:else}
					<div class="hc-panel-body"><span class="hc-small">Nothing has changed since this page opened. A switch pressed or a door opened shows here as it happens.</span></div>
				{/if}
			</section>
		</div>
	</div>

	{#if nodes.length}
		<div class="hc-stats four">
			<div class="hc-stat"><span class="hc-eyebrow">Channel</span><span class="hc-stat-value hc-num">{net.coordinator?.channel ?? 'Unknown'}</span><span class="hc-small">{typeof net.coordinator?.channel === 'number' ? `${2405 + 5 * (net.coordinator.channel - 11)} MHz` : ''}</span></div>
			<div class="hc-stat"><span class="hc-eyebrow">Routers</span><span class="hc-stat-value hc-num">{f.routers}</span><span class="hc-small">{f.routers === 0 ? 'every device talks straight to the coordinator' : f.routersDown ? `${f.routersDown} not answering` : 'all answering'}</span></div>
			<div class="hc-stat"><span class="hc-eyebrow">Weak links</span><span class={['hc-stat-value hc-num', { badnum: f.weak.length > 0 }]}>{f.weak.length}</span><span class="hc-small">{f.weak.length ? f.weak.map((n) => n.name).join(', ') : 'none'}</span></div>
			<div class="hc-stat"><span class="hc-eyebrow">Longest path</span><span class="hc-stat-value hc-num">{f.hops} {f.hops === 1 ? 'hop' : 'hops'}</span><span class="hc-small">{net.scanned_at ? 'from the last scan' : 'not known until a scan'}</span></div>
		</div>
	{/if}

	{#if f.weak.length}
		<section class="hc-panel">
			<div class="hc-panel-head"><h2>Weak links</h2><span class="hc-small">What would help</span></div>
			<ul class="hc-list">
				{#each weakWhy as { n, title, help } (n.address)}
					<li class="hc-item"><span class="hc-item-icon bad" aria-hidden="true">!</span><span class="hc-item-body">{title}<span class="hc-small">{help}</span></span><button class="hc-btn small" onclick={() => (picked = n.address)}>Show</button></li>
				{/each}
			</ul>
		</section>
	{/if}
</div>

<style>
	.page {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
	}
	.hc-panel {
		overflow: hidden;
	}
	.hc-notice-text .hc-small,
	.hc-item-body .hc-small,
	.hc-stat .hc-small {
		display: block;
	}
	.top {
		display: grid;
		grid-template-columns: minmax(0, 3fr) minmax(260px, 1fr);
		gap: var(--space-4);
		align-items: start;
	}
	.side {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
		min-width: 0;
	}
	.hc-panel-head h2 {
		display: flex;
		align-items: center;
		gap: var(--space-3);
	}
	.tools {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-3);
	}
	.names {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		font-size: var(--text-small);
		cursor: pointer;
	}
	.canvas {
		margin: var(--space-3);
		border-radius: var(--r-l);
		background: radial-gradient(80% 90% at 50% 50%, color-mix(in srgb, var(--state-good) 9%, var(--bg)), var(--bg));
		border: 1px solid var(--line);
	}
	.key {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-1) var(--space-4);
		margin: 0;
		padding: 0 var(--space-4) var(--space-3);
	}
	.k {
		display: inline-block;
		width: 10px;
		height: 10px;
		border-radius: 50%;
		margin-right: 6px;
		vertical-align: -1px;
	}
	.k.hub {
		background: var(--accent);
	}
	.k.router {
		background: var(--state-good);
	}
	.k.end {
		background: var(--state-media);
	}
	.k.l {
		width: 16px;
		height: 3px;
		/* style-guard: data */
		border-radius: 2px;
		vertical-align: 3px;
	}
	.k.good {
		background: var(--state-good);
	}
	.k.fair {
		background: var(--accent);
	}
	.k.weak {
		background: var(--state-bad);
	}
	.k.flow {
		background: repeating-linear-gradient(90deg, var(--ink) 0 4px, transparent 4px 7px);
	}
	.foot {
		border-top: 1px solid var(--line);
	}
	.hc-panel-body.foot {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		align-items: flex-start;
	}
	.picked {
		border-color: var(--accent);
	}
	.livetag {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		font-size: var(--text-label);
		font-weight: 700;
		letter-spacing: 0.08em;
		text-transform: uppercase;
		color: var(--state-good-ink);
	}
	.livetag i {
		width: 8px;
		height: 8px;
		border-radius: 50%;
		background: currentColor;
		animation: beat 1.6s ease-in-out infinite;
	}
	.livetag.off {
		color: var(--ink-muted);
	}
	.livetag.off i {
		animation: none;
	}
	@keyframes beat {
		50% {
			opacity: 0.25;
		}
	}
	.row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		width: 100%;
		min-height: var(--target);
		padding: 0;
		border: 0;
		background: none;
		color: inherit;
		font: inherit;
		text-align: left;
		cursor: pointer;
	}
	.when {
		flex: none;
		white-space: nowrap;
	}
	.four {
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 200px), 1fr));
	}
	.badnum {
		color: var(--state-bad-ink, var(--state-bad));
	}
	.hc-item-icon.bad {
		color: var(--state-bad-ink, var(--state-bad));
		background: var(--state-bad-bg);
	}
	@media (max-width: 900px) {
		.top {
			grid-template-columns: 1fr;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.livetag i {
			animation: none;
		}
	}
</style>
