<svelte:options customElement={{ tag: 'hc-zigbee-page', props: { host: { type: 'Object' } } }} />

<!-- Zigbee's Overview, inside the app's frame: the network live at a glance,
     figures, what needs a look, the coordinator and Zigbee2MQTT, pairing.
     Its devices are on the Devices tab; the full map is the Network tab. -->
<script>
	import Adapter from './lib/Adapter.svelte';
	import Mesh from './lib/Mesh.svelte';
	import { watchNetwork } from './lib/live.svelte.js';
	import Pairing from './lib/Pairing.svelte';
	import { adopt, ago, band, failed, families, isRouter, SIGNAL_BARS, signalBars, signalCounts } from './lib/zigbee.js';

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
	const status = $derived(s?.status);
	const nodes = $derived(net?.nodes ?? []);
	const admin = $derived(!!(hc?.me.isAdmin || hc?.me.can('plugins:write')));
	const here = $derived(`/settings/plugins/${encodeURIComponent(hc?.pluginId ?? '')}`);
	const go = (tab) => hc.ui.navigate(`${here}?tab=${tab}`);
	const open = (n) => (n.devices[0] ? hc.ui.openDevice(n.devices[0].id) : go('devices'));

	const answering = $derived(nodes.filter((n) => n.answering !== false).length);
	const quiet = $derived(nodes.filter((n) => n.answering === false));
	const lowBatteries = $derived(nodes.filter((n) => typeof n.battery_pct === 'number' && n.battery_pct <= 15).sort((a, b) => a.battery_pct - b.battery_pct));
	const batteries = $derived(nodes.filter((n) => typeof n.battery_pct === 'number').sort((a, b) => b.battery_pct - a.battery_pct));
	const unread = $derived(nodes.filter((n) => n.read === 'FAILED' || n.supported === false));
	const fams = $derived(families(nodes));
	const signals = $derived(nodes.map((n) => n.link_quality).filter((v) => typeof v === 'number'));
	// Seven bars, weakest to strongest, each colored by the word for its range.
	const histogram = $derived(signalBars(signals));
	const BAR_BAND = SIGNAL_BARS.map(band);
	const tallest = $derived(Math.max(1, ...histogram));
	const sig = $derived(signalCounts(nodes));
	const messages = $derived(nodes.reduce((a, n) => a + (n.messages ?? 0), 0));
	const busiest = $derived([...nodes].filter((n) => n.answering !== false).sort((a, b) => (b.messages ?? 0) - (a.messages ?? 0))[0]);
	const routers = $derived(nodes.filter(isRouter).length);

	const headline = $derived.by(() => {
		if (!nodes.length) return '';
		const parts = [];
		if (quiet.length === 1) parts.push(`${quiet[0].name} is not answering.`);
		else if (quiet.length > 1) parts.push(`${quiet.length} devices are not answering.`);
		else parts.push('Everything is talking.');
		if (busiest?.messages) parts.push(`The busiest device since the plugin started is ${busiest.name}.`);
		return parts.join(' ');
	});

	// ---- pairing ----
	let busy = $state('');
	let error = $state('');
	const pairingLeft = $derived(status?.pairing_open ? Math.max(0, Math.round(((status.pairing_ends ?? 0) - (s?.now ?? 0)) / 1000)) : 0);
	async function pair(seconds) {
		error = '';
		busy = 'pair';
		const r = await hc.action('permit_join', { seconds });
		busy = '';
		error = failed(r);
		void live?.read();
	}
	async function restart() {
		if (!(await hc.ui.confirm({ title: 'Restart Zigbee2MQTT?', body: 'Devices stay paired. Control pauses for about 20 seconds.', go: 'Restart' }))) return;
		error = '';
		busy = 'restart';
		const r = await hc.action('restart');
		busy = '';
		error = failed(r);
	}

	// ---- the adapter: what Zigbee2MQTT says of it, and what it says of itself ----
	const own = $derived(status?.engine?.own ?? null);
	const CHIPS = { ember: 'Silicon Labs', ezsp: 'Silicon Labs', zstack: 'Texas Instruments', zoh: 'Zigbee on Host', deconz: 'ConBee', zigate: 'ZiGate', zboss: 'Nordic', EmberZNet: 'Silicon Labs', zStack3x0: 'Texas Instruments', zStack30x: 'Texas Instruments', zStack12: 'Texas Instruments' };
	const adapterState = $derived(!status?.connected ? 'idle' : status.adapter_online === false ? 'bad' : 'good');
	const adapterName = $derived(own?.name || own?.model || (status?.coordinator ? `${CHIPS[status.coordinator] ?? status.coordinator} adapter` : 'Zigbee adapter'));
	const adapterSub = $derived([own?.model && own.model !== adapterName ? own.model : null, own?.firmware ? `firmware ${own.firmware}` : null, own?.serial ? `serial ${own.serial}` : null].filter(Boolean).join(' · '));
	const chip = $derived(CHIPS[status?.engine?.adapter_type] ?? CHIPS[status?.coordinator] ?? status?.coordinator ?? null);
	const where = $derived(status?.engine?.host ? `${status.engine.host}:${status.engine.port}` : null);
	const LINKS = { ethernet: 'Ethernet', wifi: 'Wi-Fi', usb: 'USB' };
	const upFor = (s) => {
		const d = Math.floor(s / 86400);
		const h = Math.floor((s % 86400) / 3600);
		const m = Math.floor((s % 3600) / 60);
		return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : `${Math.max(1, m)} min`;
	};
	// The processor's temperature on a dial from 20 to 90 °C; these run warm, and 75 is where to look.
	const temp = $derived(typeof own?.temp_c === 'number' ? own.temp_c : null);
	const tempAt = $derived(temp === null ? 0 : Math.max(0, Math.min(1, (temp - 20) / 70)));
	const tempBand = $derived(temp === null ? '' : temp >= 80 ? 'bad' : temp >= 70 ? 'warn' : 'good');
	const ARC = 2 * Math.PI * 30 * 0.75;
	const mine = (r) => own?.radio === r.n;
	const modeWords = (m) => (m ? m.replaceAll('_', ' ') : 'mode unknown');
	async function restartAdapter() {
		const ok = await hc.ui.confirm({ title: 'Restart the adapter?', body: 'The adapter itself restarts. Zigbee stops for about a minute, then Zigbee2MQTT picks it up again. Devices stay paired.', go: 'Restart' });
		if (!ok) return;
		busy = 'adapter';
		const r = await hc.action('restart_adapter');
		busy = '';
		error = failed(r) && `The adapter was not restarted: ${failed(r)}`;
	}
	const engineFacts = $derived(status ? [['Version', status.version ?? 'Unknown'], ['Address', status.address ?? 'Not set'], ['Availability', status.availability_on ? 'On' : 'Off: a dead device looks the same as a quiet one']] : []);
</script>

<div class="page">
	{#if s?.statusError && !status}
		<div class="hc-notice bad" role="alert"><span class="hc-notice-text">The plugin didn’t answer: {s.statusError}<span class="hc-small">Trying again every 5 seconds.</span></span></div>
	{/if}
	{#if error}<div class="hc-notice bad" role="alert"><span class="hc-notice-text">{error}</span></div>{/if}

	{#if status && !status.address}
		<section class="hc-panel hero empty">
			<div class="lead">
				<h2 class="big">Connect Zigbee2MQTT</h2>
				<p class="hc-small">Give the address where you open Zigbee2MQTT’s own page, and its devices appear here.</p>
				{#if admin}<div class="acts"><button class="hc-btn go" onclick={() => go('settings')}>Open Settings</button></div>{/if}
			</div>
		</section>
	{:else}
		<section class="hc-panel hero">
			<div class="lead">
				<span class={['livetag', { off: !status?.connected }]}><i></i>{status?.connected ? 'Live' : status ? 'Not connected' : 'Asking'}</span>
				{#if nodes.length}
					<h2 class="big"><b>{answering} of {nodes.length}</b> devices answering</h2>
					<p class="hc-small">{headline}</p>
				{:else if status?.connected}
					<h2 class="big">No devices yet</h2>
					<p class="hc-small">Start pairing, then put the new device in pairing mode. It appears here as soon as Zigbee2MQTT has read it.</p>
				{:else if status}
					<h2 class="big">Zigbee2MQTT is not reachable</h2>
					<p class="hc-small">{status.problem ?? 'Trying to connect.'} The plugin keeps trying, every 30 seconds at most.</p>
				{:else}
					<h2 class="big">Asking the plugin</h2>
				{/if}
				<div class="acts">
					{#if admin && status?.connected}
						{#if status.pairing_open}
							<button class="hc-btn go" disabled={busy === 'pair'} onclick={() => pair(0)}>Stop pairing ({pairingLeft} s)</button>
						{:else}
							<button class="hc-btn go" disabled={busy === 'pair'} onclick={() => pair(240)}>Start pairing</button>
						{/if}
					{/if}
					<button class="hc-btn" onclick={() => go('network')}>Open the live map</button>
					<button class="hc-btn" onclick={() => go('devices')}>All devices</button>
				</div>
			</div>
			{#if nodes.length}
				<button class="mini" onclick={() => go('network')} aria-label="Open the live map">
					<Mesh {nodes} links={net.links} coordinator={net.coordinator} pulses={s.pulses} all={false} labels={false} compact />
				</button>
			{/if}
		</section>
		<Pairing {status} now={s?.now ?? Date.now()} {admin} busy={busy === 'pair'} onstop={() => pair(0)} onopen={() => pair(240)} />
	{/if}

	{#if nodes.length}
		<div class="hc-stats four">
			<div class="hc-stat">
				<span class="hc-eyebrow">Devices</span>
				<span class="hc-stat-value">{nodes.length}</span>
				<span class="bar" aria-hidden="true">{#each fams as f (f.id)}<i class="f-{f.id}" style:flex={f.count}></i>{/each}</span>
				<span class="legend">{#each fams as f (f.id)}<span><i class="f-{f.id}"></i>{f.label} {f.count}</span>{/each}</span>
			</div>
			<div class="hc-stat">
				<span class="hc-eyebrow">Signal</span>
				<span class="hc-stat-value sig">{#if sig.good}<span>{sig.good} good</span>{/if}{#if sig.fair}<span class="fair">{sig.fair} fair</span>{/if}{#if sig.weak}<span class="bad">{sig.weak} weak</span>{/if}{#if !signals.length}<span>No readings yet</span>{/if}</span>
				<span class="histo" aria-hidden="true">{#each histogram as n, i (i)}<i class={[BAR_BAND[i]]} style:height="{n ? 18 + (n / tallest) * 82 : 6}%"></i>{/each}</span>
				<span class="hc-small">{nodes.length} {nodes.length === 1 ? 'device' : 'devices'}, weakest to strongest{sig.unknown && signals.length ? `. ${sig.unknown} ${sig.unknown === 1 ? 'has' : 'have'} sent no reading yet` : ''}</span>
			</div>
			<div class="hc-stat">
				<span class="hc-eyebrow">Batteries</span>
				{#if batteries.length}
					<span class="hc-stat-value">{batteries.length - lowBatteries.length} fine{#if lowBatteries.length}<small class="bad"> · {lowBatteries.length} low</small>{/if}</span>
					<span class="cells" aria-hidden="true">{#each batteries as n (n.address)}<i class={[{ low: n.battery_pct <= 15 }]} title="{n.name} {n.battery_pct}%"><b style:width="{Math.max(8, n.battery_pct)}%"></b></i>{/each}</span>
					<span class="hc-small">{lowBatteries.length ? `${lowBatteries[0].name} is at ${lowBatteries[0].battery_pct}%` : `lowest is ${batteries.at(-1).name} at ${batteries.at(-1).battery_pct}%`}</span>
				{:else}
					<span class="hc-stat-value">None</span>
					<span class="hc-small">no device here reports a battery</span>
				{/if}
			</div>
			<div class="hc-stat">
				<span class="hc-eyebrow">Messages</span>
				<span class="hc-stat-value hc-num">{messages.toLocaleString()}</span>
				<span class="hc-small">since the plugin started {ago(net.since, s.now)}</span>
				{#if s.feed[0]}<span class="hc-small">last: {s.feed[0].name} {s.feed[0].words}</span>{/if}
			</div>
		</div>
	{/if}

	{#if quiet.length || lowBatteries.length || unread.length || (status?.connected && status.adapter_online === false) || status?.restart_required}
		<section class="hc-panel">
			<div class="hc-panel-head"><h2>Needs a look</h2></div>
			<ul class="hc-list">
				{#if status?.connected && status.adapter_online === false}
					<li class="hc-item"><span class="hc-item-icon bad" aria-hidden="true">!</span><span class="hc-item-body">Zigbee2MQTT has lost its adapter<span class="hc-small">Nothing on the network can be reached until it is back. Check the adapter’s cable or its address in Zigbee2MQTT.</span></span></li>
				{/if}
				{#each quiet as n (n.address)}
					<li class="hc-item">
						<span class="hc-item-icon bad" aria-hidden="true">!</span>
						<span class="hc-item-body">{n.name} is not answering<span class="hc-small">{n.heard_at ? `Last heard ${ago(n.heard_at, s.now)}.` : 'Not heard since the plugin started.'}{typeof n.battery_pct === 'number' ? ` Battery was ${n.battery_pct}%.` : ''}{typeof n.link_quality === 'number' ? ` Signal was ${n.link_quality}.` : ''}</span></span>
						<button class="hc-btn small" onclick={() => open(n)}>Open</button>
					</li>
				{/each}
				{#each lowBatteries as n (n.address)}
					<li class="hc-item"><span class="hc-item-icon warn" aria-hidden="true">!</span><span class="hc-item-body">{n.name}’s battery is at {n.battery_pct}%<span class="hc-small">Change it soon.</span></span><button class="hc-btn small" onclick={() => open(n)}>Open</button></li>
				{/each}
				{#each unread as n (n.address)}
					<li class="hc-item"><span class="hc-item-icon warn" aria-hidden="true">?</span><span class="hc-item-body">{n.name} {n.supported === false ? 'is a model Zigbee2MQTT does not know' : 'could not be read after pairing'}<span class="hc-small">{n.supported === false ? 'It is paired, but nothing is known about what it can do.' : 'Wake it (press its button) and pair it again close to the coordinator.'}</span></span></li>
				{/each}
				{#if status?.restart_required}
					<li class="hc-item"><span class="hc-item-icon" aria-hidden="true">i</span><span class="hc-item-body">Zigbee2MQTT has settings waiting on a restart<span class="hc-small">They take effect the next time it starts.</span></span>{#if admin}<button class="hc-btn small" disabled={busy === 'restart'} onclick={restart}>Restart</button>{/if}</li>
				{/if}
			</ul>
		</section>
	{/if}

	<div class="pair">
		<section class="hc-panel">
			<div class="hc-panel-head">
				<h2>Adapter</h2>
				<span class="hc-state tag {!status ? 'info' : !status.connected ? 'off' : status.adapter_online === false ? 'bad' : 'good'}">{!status ? 'Asking' : !status.connected ? 'Unknown' : status.adapter_online === false ? 'Lost' : 'Connected'}</span>
			</div>
			{#if status}
				<div class="adapter">
					<Adapter state={adapterState} radios={own?.radios?.length || 1} link={own?.link ?? 'ethernet'} size={104} />
					<div class="who">
						<strong>{adapterName}</strong>
						{#if adapterSub}<span class="hc-small">{adapterSub}</span>{/if}
						<span class="chips">
							{#if chip}<span class="hc-chip">{chip}</span>{/if}
							{#if status.coordinator_firmware}<span class="hc-chip">Radio firmware {status.coordinator_firmware}</span>{/if}
							<span class="hc-chip">Channel {status.channel ?? '?'}</span>
							{#if own?.link}<span class="hc-chip">{LINKS[own.link]}{own.link_speed ? ` ${own.link_speed} Mbit` : ''}</span>{/if}
							{#if where}<span class="hc-chip mono">{where}</span>{/if}
						</span>
					</div>
					{#if temp !== null}
						<div class={['dial', tempBand]} role="img" aria-label="Adapter temperature {temp} degrees Celsius">
							<svg viewBox="0 0 72 72" width="84" height="84" aria-hidden="true">
								<circle class="track" cx="36" cy="36" r="30" stroke-dasharray="{ARC} 999" transform="rotate(135 36 36)" />
								<circle class="fill" cx="36" cy="36" r="30" stroke-dasharray="{ARC * tempAt} 999" transform="rotate(135 36 36)" />
							</svg>
							<span class="dial-v">{Math.round(temp)}°</span>
							<span class="dial-k">processor</span>
						</div>
					{/if}
				</div>
				{#if own?.radios?.length > 1 || (own?.radios?.length === 1 && own.radios[0].chip)}
					<ul class="radios" aria-label="The adapter's radios">
						{#each own.radios as r (r.n)}
							<li class={['radio', { mine: mine(r), wrong: mine(r) && r.mode && r.mode !== 'coordinator' }]}>
								<span class="rn">{r.n}</span>
								<span class="rb"><strong>{r.chip ?? `Radio ${r.n}`}</strong><span class="hc-small">{modeWords(r.mode)}{r.port ? ` · port ${r.port}` : ''}{r.firmware ? ` · ${r.firmware}` : ''}</span></span>
								{#if mine(r)}<span class="hc-state tag {r.mode && r.mode !== 'coordinator' ? 'bad' : 'good'}">Zigbee2MQTT</span>{/if}
							</li>
						{/each}
					</ul>
				{/if}
				<dl class="hc-kv">
					<dt>Network</dt>
					<dd>{routers} {routers === 1 ? 'router' : 'routers'}, {nodes.length - routers} battery {nodes.length - routers === 1 ? 'device' : 'devices'}</dd>
					{#if typeof own?.uptime_s === 'number'}<dt>Running for</dt><dd>{upFor(own.uptime_s)}</dd>{/if}
				</dl>
				{#if own?.problem}
					<div class="hc-notice" role="status"><span class="hc-notice-text">The adapter’s own status is not shown: {own.problem}.{own.needs_login ? ' Enter its login in Settings.' : ''}</span>{#if own.needs_login && admin}<button class="hc-btn small" onclick={() => go('settings')}>Settings</button>{/if}</div>
				{/if}
				{#if own?.page || (own?.driver === 'smlight' && admin)}
					<ul class="hc-list foot">
						{#if own.page}
							<li class="hc-item"><span class="hc-item-body">The adapter’s own page<span class="hc-small">Its firmware, modes and network settings are changed there.</span></span><a class="hc-btn small" href={own.page} target="_blank" rel="noopener noreferrer">Open</a></li>
						{/if}
						{#if own.driver === 'smlight' && admin && !own.needs_login}
							<li class="hc-item"><span class="hc-item-body">Restart the adapter<span class="hc-small">Zigbee stops for about a minute. Devices stay paired.</span></span><button class="hc-btn small" disabled={busy === 'adapter'} onclick={restartAdapter}>Restart</button></li>
						{/if}
					</ul>
				{/if}
			{:else}<div class="hc-panel-body"><span class="hc-small">Asking the plugin</span></div>{/if}
		</section>
		<section class="hc-panel">
			<div class="hc-panel-head">
				<h2>Zigbee2MQTT</h2>
				<span class="hc-state tag {!status ? 'info' : status.connected ? 'good' : 'bad'}">{!status ? 'Asking' : status.connected ? 'Connected' : 'Not connected'}</span>
			</div>
			{#if engineFacts.length}
				<dl class="hc-kv">{#each engineFacts as [k, v] (k)}<dt>{k}</dt><dd>{v}</dd>{/each}</dl>
				{#if admin && status?.connected}
					<ul class="hc-list foot">
						<li class="hc-item"><span class="hc-item-body">Restart Zigbee2MQTT<span class="hc-small">Devices stay paired. Control pauses for about 20 seconds.</span></span><button class="hc-btn small" disabled={busy === 'restart'} onclick={restart}>Restart</button></li>
					</ul>
				{/if}
			{:else}<div class="hc-panel-body"><span class="hc-small">Asking the plugin</span></div>{/if}
		</section>
	</div>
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
	.hero {
		display: grid;
		grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
		gap: var(--space-4);
		align-items: center;
		padding: var(--space-6);
		background:
			radial-gradient(120% 140% at 100% 0%, color-mix(in srgb, var(--state-good) 14%, transparent), transparent 60%),
			radial-gradient(90% 120% at 0% 100%, color-mix(in srgb, var(--accent) 12%, transparent), transparent 55%), var(--surface);
	}
	.hero.empty {
		grid-template-columns: 1fr;
	}
	.lead {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
		align-items: flex-start;
	}
	.big {
		margin: 0;
		font-size: clamp(1.5rem, 1rem + 2vw, 2.3rem);
		line-height: 1.15;
	}
	.big b {
		color: var(--state-good-ink);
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
	.acts {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
	}
	.mini {
		padding: 0;
		border: 1px solid var(--line);
		border-radius: var(--r-l);
		background: color-mix(in srgb, var(--bg) 70%, transparent);
		cursor: pointer;
		overflow: hidden;
	}
	.mini:hover {
		border-color: var(--line-strong);
	}
	.four {
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr));
	}
	.hc-stat small {
		font-size: var(--text-small);
		font-weight: 500;
		color: var(--ink-muted);
	}
	.sig {
		display: flex;
		flex-wrap: wrap;
		gap: 0 var(--space-3);
	}
	.sig .fair {
		color: var(--state-on);
	}
	.sig .bad {
		color: var(--state-bad-ink, var(--state-bad));
	}
	.hc-stat small.bad {
		color: var(--state-bad-ink, var(--state-bad));
	}
	.bar {
		display: flex;
		gap: 2px;
		height: 10px;
		border-radius: var(--r-pill);
		overflow: hidden;
		margin: var(--space-2) 0;
	}
	.legend {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-1) var(--space-3);
		font-size: var(--text-small);
		color: var(--ink-2);
	}
	.legend i {
		display: inline-block;
		width: 8px;
		height: 8px;
		/* style-guard: data */
		border-radius: 2px;
		margin-right: 6px;
	}
	.f-light {
		background: var(--accent);
	}
	.f-plug {
		background: var(--state-good);
	}
	.f-sensor {
		background: var(--state-media);
	}
	.f-cover {
		background: var(--state-info);
	}
	.f-remote {
		background: var(--state-bad);
	}
	.f-climate,
	.f-other {
		background: var(--ink-3);
	}
	.histo {
		display: flex;
		align-items: flex-end;
		gap: 4px;
		height: 44px;
		margin: var(--space-2) 0 var(--space-1);
	}
	.histo i {
		flex: 1;
		/* style-guard: data */
		border-radius: 3px 3px 0 0;
		background: var(--state-good);
	}
	.histo i.fair {
		background: var(--accent);
	}
	.histo i.weak {
		background: var(--state-bad);
	}
	.cells {
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
		margin: var(--space-2) 0;
	}
	.cells i {
		width: 22px;
		height: 10px;
		border: 1.5px solid var(--state-good);
		/* style-guard: data */
		border-radius: 3px;
		padding: 1px;
	}
	.cells b {
		display: block;
		height: 100%;
		/* style-guard: data */
		border-radius: 1px;
		background: var(--state-good);
	}
	.cells i.low {
		border-color: var(--state-bad);
	}
	.cells i.low b {
		background: var(--state-bad);
	}
	.hc-item-icon.bad {
		color: var(--state-bad-ink, var(--state-bad));
		background: var(--state-bad-bg);
	}
	.hc-item-icon.warn {
		color: var(--accent);
	}
	.foot {
		border-top: 1px solid var(--line);
	}
	.adapter {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-4);
		padding: var(--space-4);
	}
	.who {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		flex: 1 1 180px;
		min-width: 0;
	}
	.who strong {
		font-size: 15px;
		overflow-wrap: anywhere;
	}
	.chips {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
		margin-top: var(--space-2);
	}
	.mono {
		font-variant-numeric: tabular-nums;
	}
	.dial {
		position: relative;
		display: grid;
		place-items: center;
		width: 84px;
		height: 84px;
		flex: none;
	}
	.dial svg {
		position: absolute;
		inset: 0;
	}
	.dial circle {
		fill: none;
		stroke-width: 6;
		stroke-linecap: round;
	}
	.dial .track {
		stroke: var(--track-off);
	}
	.dial .fill {
		stroke: var(--state-good);
		transition: stroke-dasharray var(--quick, 200ms);
	}
	.dial.warn .fill {
		stroke: var(--accent);
	}
	.dial.bad .fill {
		stroke: var(--state-bad);
	}
	.dial-v {
		font-size: 20px;
		font-weight: 600;
		line-height: 1;
		margin-top: 4px;
	}
	.dial-k {
		position: absolute;
		bottom: -2px;
		font-size: 11px;
		color: var(--ink-muted);
	}
	.hc-chip {
		white-space: nowrap;
	}
	.radios {
		list-style: none;
		margin: 0;
		padding: 0 var(--space-4) var(--space-3);
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr));
		gap: var(--space-2);
	}
	.radio {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-3);
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--line);
		border-radius: var(--r-m);
		background: var(--surface-2);
	}
	.radio.mine {
		border-color: var(--state-good);
	}
	.radio.wrong {
		border-color: var(--state-bad);
	}
	.rn {
		display: grid;
		place-items: center;
		width: 24px;
		height: 24px;
		border-radius: var(--r-pill);
		background: var(--tint);
		font-size: 12px;
		font-weight: 600;
		flex: none;
	}
	.rb {
		display: flex;
		flex-direction: column;
		flex: 1 1 150px;
		min-width: 0;
	}
	.rb strong {
		font-size: 13px;
	}
	.pair {
		display: grid;
		grid-template-columns: minmax(0, 1.7fr) minmax(0, 1fr);
		gap: var(--space-4);
		align-items: start;
	}
	@media (max-width: 980px) {
		.pair {
			grid-template-columns: minmax(0, 1fr);
		}
	}
	@media (max-width: 720px) {
		.hero {
			grid-template-columns: 1fr;
			padding: var(--space-4);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.livetag i {
			animation: none;
		}
	}
</style>
