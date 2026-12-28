<svelte:options customElement={{ tag: 'hc-zigbee-settings', props: { host: { type: 'Object' } } }} />

<!-- Zigbee's settings: how homeCore reaches Zigbee2MQTT, and all of
     Zigbee2MQTT's own settings in groups, read from what it publishes about
     itself. Each group saves on its own; a change that needs a restart says
     so, and the restart is one button. -->
<script>
	import Adapter from './lib/Adapter.svelte';
	import { adopt, failed } from './lib/zigbee.js';

	let { host: hc } = $props();
	const me = $host();
	$effect(() => adopt(me, hc));
	const admin = $derived(!!(hc?.me.isAdmin || hc?.me.can('plugins:write')));

	// ---- what Zigbee2MQTT says about itself ----
	let z = $state(null);
	let readError = $state('');
	let status = $state(null);
	async function read() {
		const [r, st] = await Promise.all([hc.query('z2m_settings'), hc.query('status')]);
		readError = failed(r);
		if (!readError) z = r.data;
		if (!failed(st)) status = st.data;
	}
	$effect(() => {
		if (!hc) return;
		void read();
		const t = setInterval(() => void read(), 5000);
		return () => clearInterval(t);
	});

	// ---- the plugin's own settings: where Zigbee2MQTT is ----
	let address = $state('');
	let token = $state('');
	let savedAddress = $state('');
	let hasToken = $state(false);
	let mode = $state('own');
	let savedMode = $state('own');
	let adapter = $state('');
	let savedAdapter = $state('');
	let adapterType = $state('auto');
	let savedAdapterType = $state('auto');
	// Zigbee2MQTT's own page, opened to the network or kept to the plugin.
	let page = $state(false);
	let savedPage = $state(false);
	let pagePort = $state(8485);
	let savedPagePort = $state(8485);
	let portUnset = $state(false);
	$effect(() => {
		if (portUnset && engine?.page_port_default) {
			portUnset = false;
			savedPagePort = pagePort = engine.page_port_default;
		}
	});
	let pageToken = $state('');
	let configError = $state('');
	const ADAPTERS = [
		['auto', 'As the adapter announces'],
		['ember', 'Silicon Labs (ember)'],
		['zstack', 'Texas Instruments (zstack)'],
		['zoh', 'Zigbee on Host (zoh)'],
		['deconz', 'ConBee (deconz)'],
		['zigate', 'ZiGate'],
		['zboss', 'Nordic (zboss)'],
		['ezsp', 'Silicon Labs, older firmware (ezsp)']
	];
	const CHIP = { ember: 'Silicon Labs', ezsp: 'Silicon Labs', zstack: 'Texas Instruments', zoh: 'Zigbee on Host', deconz: 'ConBee', zigate: 'ZiGate', zboss: 'Nordic' };
	const MAKER = { smlight: 'SMLIGHT', sonoff: 'SONOFF', other: 'Zigbee adapter' };

	// ---- adapters announcing themselves on the network ----
	let found = $state(null);
	let scanning = $state(false);
	let scanError = $state('');
	let checked = $state(null);
	const bare = (a) => a.trim().replace(/^tcp:\/\//i, '');
	const using = (a) => bare(adapter) === bare(a.address) || bare(adapter) === `${a.host}:${a.port}`;
	async function scan() {
		if (scanning) return;
		scanning = true;
		scanError = '';
		const r = await hc.query('find_adapters');
		scanning = false;
		scanError = failed(r) || '';
		if (!scanError) found = r.data.adapters ?? [];
	}
	function use(a) {
		adapter = bare(a.address);
		if (a.type) adapterType = a.type;
		checked = null;
	}
	async function check() {
		busy = 'check';
		checked = null;
		const r = await hc.query('check_adapter', { address: adapter.trim() });
		busy = '';
		checked = failed(r) ? { ok: false, why: failed(r) } : r.data;
	}
	// The adapter's own login, for the ones that show their status (SMLIGHT).
	let adapterUser = $state('');
	let savedAdapterUser = $state('');
	let adapterPassword = $state('');
	let hasAdapterPassword = $state(false);
	const wantsLogin = $derived(engine?.own?.driver === 'smlight' || (found ?? []).some((a) => a.maker === 'smlight' && using(a)) || !!savedAdapterUser);
	const engine = $derived(status?.engine ?? null);
	const engineWords = $derived(
		!engine
			? ''
			: !engine.delivered
				? 'Zigbee2MQTT was not delivered: update homeCore and the runtime'
				: engine.state === 'running'
					? `Running${engine.version ? `, Zigbee2MQTT ${engine.version}` : ''}`
					: engine.state === 'starting'
						? 'Starting'
						: engine.state === 'failing'
							? `Keeps stopping: ${engine.problem}`
							: 'Not started'
	);
	async function readConfig() {
		const c = await hc.config.get();
		if (!c.ok) return void (configError = `Could not read the plugin's settings: ${c.error}`);
		configError = '';
		let cfg = c.data && typeof c.data === 'object' ? c.data.zigbee : null;
		if (!cfg || typeof cfg !== 'object') {
			// A plugin run outside homeCore keeps its own file, which comes as text:
			// what it says it is running on is the same thing.
			const st = await hc.query('status');
			const e = failed(st) ? null : st.data?.engine;
			cfg = e ? { mode: 'builtin', adapter: e.adapter ?? '', adapter_type: e.adapter_type, page: !!e.page || !!e.page_port_taken, page_port: e.page_port } : {};
		}
		savedAddress = address = String(cfg.address ?? '');
		hasToken = !!cfg.token;
		savedMode = mode = cfg.mode === 'builtin' ? 'builtin' : 'own';
		savedAdapter = adapter = String(cfg.adapter ?? '').replace(/^tcp:\/\//i, '');
		savedAdapterType = adapterType = String(cfg.adapter_type ?? 'auto');
		savedPage = page = cfg.page === true;
		// With no port saved, a copy's default is its own (8486 for the second), which the plugin reports.
		portUnset = cfg.page_port === undefined;
		savedPagePort = pagePort = Number(cfg.page_port ?? 8485);
		savedAdapterUser = adapterUser = String(cfg.adapter_user ?? '');
		hasAdapterPassword = !!cfg.adapter_password;
	}
	$effect(() => {
		if (hc && admin) void readConfig();
	});

	const GROUPS = [
		['Set up', ['connection', 'adapter', 'network']],
		['Behavior', ['availability', 'devices', 'updates', 'logging']],
		['More', ['backup', 'broker', 'health', 'homeassistant', 'page', 'other']]
	];
	const TINT = { connection: 'a', adapter: 'g', network: 'g', availability: 'g', devices: 'm', updates: 'm', logging: 'm', broker: 'g', health: 'g', homeassistant: 'm', page: 'a', other: 'm', backup: 'a' };
	const sections = $derived([{ id: 'connection', title: 'Connection', lead: 'How homeCore reaches Zigbee.', fields: [] }, ...(z?.sections ?? []), { id: 'backup', title: 'Backup', lead: 'A copy of Zigbee2MQTT’s data, kept on the homeCore machine.', fields: [] }]);
	const rail = $derived(GROUPS.map(([title, ids]) => ({ title, items: ids.map((id) => sections.find((s) => s.id === id)).filter(Boolean) })).filter((g) => g.items.length));
	let picked = $state('connection');
	const sel = $derived(sections.find((s) => s.id === picked) ?? sections[0]);

	// ---- changes, kept per setting until its group is saved ----
	let changes = $state({});
	const changed = (f) => f.path in changes;
	const shown = (f) => (changed(f) ? changes[f.path] : f.value);
	const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
	function set(f, value) {
		const next = { ...changes };
		// Back to what it is set to is no change; a secret left empty is none either.
		if (f.kind === 'secret' ? value === '' : same(value, f.value)) delete next[f.path];
		else next[f.path] = value;
		changes = next;
		problems = { ...problems, [f.path]: '' };
	}
	let problems = $state({});
	function typedNumber(f, text) {
		const t = text.trim();
		if (t === '') return set(f, null);
		const v = Number(t);
		if (!Number.isFinite(v)) {
			changes = { ...changes, [f.path]: t };
			return void (problems = { ...problems, [f.path]: 'This needs a number.' });
		}
		set(f, v);
	}
	const lines = (text) =>
		text
			.split('\n')
			.map((l) => l.trim())
			.filter(Boolean);
	const toggleChoice = (f, c) => set(f, (shown(f) ?? []).includes(c) ? shown(f).filter((x) => x !== c) : [...(shown(f) ?? []), c]);
	const pending = (s) => s.fields.filter(changed);
	const count = (s) =>
		s.id !== 'connection'
			? pending(s).length
			: Number(mode !== savedMode || (mode === 'own' ? address.trim() !== savedAddress || token !== '' : adapter.trim() !== savedAdapter || adapterType !== savedAdapterType || adapterUser.trim() !== savedAdapterUser || adapterPassword !== '' || page !== savedPage || (page && Number(pagePort) !== savedPagePort)));
	const words = (v) => (v === null || v === undefined || v === '' ? 'not set' : Array.isArray(v) ? v.join(', ') || 'none' : typeof v === 'boolean' ? (v ? 'on' : 'off') : String(v));

	let busy = $state('');
	let said = $state('');
	let error = $state('');
	async function save(s) {
		const mine = pending(s);
		const bad = mine.find((f) => problems[f.path]);
		if (bad) return void (error = `${bad.label}: ${problems[bad.path]}`);
		busy = 'save';
		said = '';
		error = '';
		const r = await hc.action('set_z2m_settings', { changes: Object.fromEntries(mine.map((f) => [f.path, $state.snapshot(changes)[f.path]])) });
		busy = '';
		const why = failed(r);
		if (why) {
			// The plugin names the setting it refused: put it beside that field.
			const at = mine.find((f) => why.includes(`${f.label}:`));
			if (at) problems = { ...problems, [at.path]: why.slice(why.indexOf(`${at.label}:`) + at.label.length + 1).trim() };
			return void (error = `${s.title} was not saved: ${why}`);
		}
		const next = { ...changes };
		for (const f of mine) delete next[f.path];
		changes = next;
		said = r.data?.restart_required ? `${s.title} is saved. It takes effect after Zigbee2MQTT restarts.` : `${s.title} is saved.`;
		await read();
	}
	function undo(s) {
		const next = { ...changes };
		for (const f of s.fields) delete next[f.path];
		changes = next;
		problems = {};
		error = '';
	}
	async function restart() {
		const ok = await hc.ui.confirm({ title: 'Restart Zigbee2MQTT now?', body: 'Devices stay paired. Nothing Zigbee can be controlled for about 20 seconds.', go: 'Restart' });
		if (!ok) return;
		busy = 'restart';
		said = '';
		error = '';
		const r = await hc.action('restart');
		busy = '';
		error = failed(r) && `Zigbee2MQTT did not restart: ${failed(r)}`;
		if (!error) said = 'Zigbee2MQTT is restarting. This page fills in again when it is back.';
		await read();
	}
	async function saveConnection() {
		const a = address.trim();
		const builtin = mode === 'builtin';
		if (!builtin && !a) return void (error = 'Give the address you open Zigbee2MQTT’s page at.');
		if (builtin && !adapter.trim()) return void (error = 'Give the address of the Zigbee adapter, such as 192.168.1.50:6638.');
		// Zigbee2MQTT cannot tell a network adapter's chip: it is announced, or chosen here.
		if (builtin && adapterType === 'auto' && !/^mdns:/i.test(adapter.trim()) && !/^\//.test(adapter.trim()) && !(found ?? []).some((f) => using(f) && f.type))
			return void (error = 'Choose the adapter type: this adapter is not announcing its chip on the network, and Zigbee2MQTT cannot tell it for a network adapter.');
		const port = Number(pagePort);
		if (builtin && page && !(Number.isInteger(port) && port >= 1024 && port <= 65535)) return void (error = 'Give the page a port from 1024 to 65535.');
		if (builtin && savedMode !== 'builtin') {
			const ok = await hc.ui.confirm({
				title: 'Run Zigbee2MQTT in homeCore?',
				body: 'homeCore starts its own Zigbee2MQTT on the adapter, as a new network: devices paired to another Zigbee2MQTT stay there until they are paired here. An adapter can serve only one Zigbee2MQTT at a time, so stop any other that uses it first.',
				go: 'Run it here'
			});
			if (!ok) return;
		}
		busy = 'save';
		said = '';
		error = '';
		const w = await hc.config.patch('zigbee', builtin ? { mode, adapter: adapter.trim(), adapter_type: adapterType, adapter_user: adapterUser.trim(), ...(adapterPassword ? { adapter_password: adapterPassword } : {}), page, page_port: page ? port : savedPagePort } : { mode, address: a, ...(token ? { token } : {}) });
		if (!w.ok) {
			busy = '';
			return void (error = `The address was not saved: ${w.error}`);
		}
		const r = await hc.config.restartPlugin();
		busy = '';
		if (!r.ok) return void (error = `The address is saved, but the plugin did not restart to use it (${r.error}). Restart it from the top of this page.`);
		token = '';
		adapterPassword = '';
		said = builtin ? 'Saved. The plugin is restarting and starts Zigbee2MQTT on that adapter; the first start takes up to a minute.' : 'Saved. The plugin is restarting and connects to that address.';
		await readConfig();
	}

	$effect(() => {
		if (hc && picked === 'connection' && mode === 'builtin' && found === null && !scanning) void scan();
	});

	// ---- backups ----
	let kept = $state(null);
	let keptError = $state('');
	async function readBackups() {
		const r = await hc.query('backups');
		keptError = failed(r);
		if (!keptError) kept = r.data;
	}
	$effect(() => {
		if (hc && picked === 'backup') void readBackups();
	});
	async function showToken() {
		busy = 'token';
		error = '';
		const r = await hc.action('page_token');
		busy = '';
		error = failed(r) && `The token could not be read: ${failed(r)}`;
		if (!error) pageToken = r.data.token;
	}
	// Zigbee2MQTT's page takes the token in its address and signs in with it.
	async function openPage() {
		busy = 'open';
		error = '';
		const r = await hc.action('page_token');
		busy = '';
		error = failed(r) && `Zigbee2MQTT’s page could not be opened: ${failed(r)}`;
		if (error) return;
		if (!r.data.host) return void (error = `The plugin could not tell its own address; open port ${r.data.port} of the machine it runs on and paste the token.`);
		window.open(`http://${r.data.host}:${r.data.port}/?token=${encodeURIComponent(r.data.token)}`, '_blank', 'noopener,noreferrer');
	}
	async function copyToken() {
		try {
			await navigator.clipboard.writeText(pageToken);
			said = 'Token copied.';
		} catch {
			error = 'The browser did not allow copying; select the token and copy it by hand.';
		}
	}
	async function backup() {
		busy = 'backup';
		said = '';
		error = '';
		const r = await hc.action('backup');
		busy = '';
		error = failed(r) && `The backup was not made: ${failed(r)}`;
		if (!error) {
			kept = r.data;
			said = `Backed up as ${r.data.name}.`;
		}
	}
	const size = (bytes) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);
	const when = (iso) => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

	// The 2.4 GHz band: Zigbee's channels beside the three Wi-Fi channels most routers use.
	const CHANNELS = Array.from({ length: 16 }, (_, i) => 11 + i);
	const WIFI = [
		{ name: 'Wi-Fi 1', from: 11, to: 14 },
		{ name: 'Wi-Fi 6', from: 16, to: 19 },
		{ name: 'Wi-Fi 11', from: 21, to: 24 }
	];
	const PREFERRED = [11, 15, 20, 25];
	const ch = $derived(sel?.fields.find((f) => f.path === 'advanced.channel'));
</script>

{#snippet field(f)}
	<li class={['hc-item', 'set', { changed: changed(f) }]}>
		<span class="hc-item-body"
			>{f.label}{#if f.restart}<span class="tag">Needs a restart</span>{/if}
			{#if f.description && f.description.toLowerCase() !== f.label.toLowerCase()}<span class="hc-small">{f.description}</span>{/if}
			{#if changed(f) && f.kind !== 'secret'}<span class="hc-small was">Now {words(f.value)}</span>{/if}
			{#if problems[f.path]}<span class="hc-small low" role="alert">{problems[f.path]}</span>{/if}
		</span>
		<span class="ctl">
			{#if f.kind === 'toggle'}
				<input type="checkbox" class="hc-switch" aria-label={f.label} checked={shown(f) === true} disabled={!admin} onchange={(e) => set(f, e.currentTarget.checked)} />
			{:else if f.kind === 'choice' && f.choices.length <= 4}
				<span class="hc-seg" role="group" aria-label={f.label}>
					{#each f.choices as c (c)}<button type="button" aria-pressed={shown(f) === c} disabled={!admin} onclick={() => set(f, c)}>{c.replaceAll('_', ' ')}</button>{/each}
				</span>
			{:else if f.kind === 'choice'}
				<select class="hc-select" aria-label={f.label} value={shown(f) ?? ''} disabled={!admin} onchange={(e) => set(f, e.currentTarget.value || null)}>
					{#if f.nullable || shown(f) == null}<option value="">Not set</option>{/if}
					{#each f.choices as c (c)}<option value={c}>{c.replaceAll('_', ' ')}</option>{/each}
				</select>
			{:else if f.kind === 'choices'}
				<span class="many" role="group" aria-label={f.label}>
					{#each f.choices as c (c)}<button type="button" class={['hc-chip', { on: (shown(f) ?? []).includes(c) }]} aria-pressed={(shown(f) ?? []).includes(c)} disabled={!admin} onclick={() => toggleChoice(f, c)}>{c}</button>{/each}
				</span>
			{:else if f.kind === 'list'}
				<textarea class="hc-input area" aria-label={f.label} rows="3" placeholder="One per line" disabled={!admin} value={(shown(f) ?? []).join('\n')} onchange={(e) => set(f, lines(e.currentTarget.value))}></textarea>
			{:else if f.kind === 'secret'}
				<input class="hc-input" type="password" autocomplete="new-password" aria-label={f.label} placeholder="Unchanged" disabled={!admin} value={changes[f.path] ?? ''} onchange={(e) => set(f, e.currentTarget.value)} />
			{:else if f.kind === 'number'}
				<input
					class="hc-input num"
					inputmode="decimal"
					aria-label={f.label}
					placeholder={f.nullable ? 'Not set' : ''}
					disabled={!admin}
					value={shown(f) ?? ''}
					onchange={(e) => typedNumber(f, e.currentTarget.value)}
				/>
			{:else}
				<input class="hc-input" aria-label={f.label} placeholder={f.nullable ? 'Not set' : ''} disabled={!admin} value={shown(f) ?? ''} onchange={(e) => set(f, e.currentTarget.value.trim() || (f.nullable ? null : ''))} />
			{/if}
		</span>
	</li>
{/snippet}

<div class="page">
	{#if readError && !z}
		<div class="hc-notice bad" role="alert"><span class="hc-notice-text">The plugin didn’t answer: {readError}<span class="hc-small">Trying again every 5 seconds.</span></span></div>
	{/if}
	{#if z?.restart_required}
		<div class="restart" role="status">
			<span class="hc-notice-text"><strong>Saved changes are waiting for a restart</strong><span class="hc-small">Devices stay paired. Nothing Zigbee can be controlled for about 20 seconds while Zigbee2MQTT restarts.</span></span>
			{#if admin}<button class="hc-btn go" disabled={busy !== ''} onclick={restart}>{busy === 'restart' ? 'Restarting' : 'Restart now'}</button>{/if}
		</div>
	{/if}
	{#if error}<div class="hc-notice bad" role="alert"><span class="hc-notice-text">{error}</span></div>{/if}
	{#if said}<p class="hc-small said" role="status">{said}</p>{/if}

	<div class="cols">
		<nav class="rail" aria-label="Settings groups">
			{#each rail as g (g.title)}
				<span class="hc-eyebrow">{g.title}</span>
				{#each g.items as s (s.id)}
					<button type="button" class={['go', { on: sel?.id === s.id }]} aria-current={sel?.id === s.id ? 'true' : undefined} onclick={() => (picked = s.id)}>
						<i class={['dot', TINT[s.id] ?? 'm']} aria-hidden="true"></i>{s.title}{#if count(s)}<span class="n">{count(s)}</span>{/if}
					</button>
				{/each}
			{/each}
		</nav>

		{#if sel}
			<section class="hc-panel">
				<div class="hc-panel-head">
					<h2>{sel.title}</h2>
					<span class="hc-small">{sel.lead}</span>
				</div>

				{#if sel.id === 'connection'}
					<div class="modes">
						<button type="button" class={['mode', { on: mode === 'own' }]} aria-pressed={mode === 'own'} disabled={!admin} onclick={() => (mode = 'own')}>
							<strong>Use my own</strong><span class="hc-small">homeCore connects to a Zigbee2MQTT you run and manages it from here.</span>
							{#if savedMode === 'own'}<span class={['hc-state', status?.connected ? 'good' : 'bad']}>{status?.connected ? `Connected${status.version ? `, Zigbee2MQTT ${status.version}` : ''}` : status ? `Not connected${status.problem ? `: ${status.problem}` : ''}` : 'Asking the plugin'}</span>{/if}
						</button>
						<button type="button" class={['mode', { on: mode === 'builtin' }]} aria-pressed={mode === 'builtin'} disabled={!admin} onclick={() => (mode = 'builtin')}>
							<strong>Run it here</strong><span class="hc-small">homeCore runs Zigbee2MQTT itself, on a Zigbee adapter on your network, and keeps it updated when you say.</span>
							{#if savedMode === 'builtin' && engine}<span class={['hc-state', engine.state === 'running' ? 'good' : engine.state === 'starting' ? '' : 'bad']}>{engineWords}</span>{/if}
						</button>
					</div>
					{#if configError}<div class="hc-notice bad" role="alert"><span class="hc-notice-text">{configError}</span></div>{/if}
					<form
						onsubmit={(e) => {
							e.preventDefault();
							void saveConnection();
						}}
					>
						{#if mode === 'builtin'}
							<div class="finder">
								<div class="finder-head">
									<span><strong>On your network</strong><span class="hc-small">{scanning ? 'Listening for adapters announcing themselves' : found === null ? 'Not looked yet' : found.length ? `${found.length} ${found.length === 1 ? 'adapter' : 'adapters'} announcing ${found.length === 1 ? 'itself' : 'themselves'}` : 'None heard'}</span></span>
									<button type="button" class="hc-btn small quiet" disabled={scanning} onclick={scan}>{scanning ? 'Looking' : 'Look again'}</button>
								</div>
								{#if scanError}<div class="hc-notice bad" role="alert"><span class="hc-notice-text">The network could not be searched: {scanError}</span></div>{/if}
								{#if scanning && !found?.length}
									<div class="finding" role="status"><Adapter state="scan" size={88} /><span class="hc-small">Adapters answer within a few seconds.</span></div>
								{:else if found?.length}
									<ul class="found">
										{#each found as a (a.address)}
											<li>
												<button type="button" class={['card', { on: using(a) }]} aria-pressed={using(a)} disabled={!admin} onclick={() => use(a)}>
													<Adapter state={using(a) && engine?.state === 'running' ? 'good' : 'idle'} size={72} />
													<span class="card-b">
														<strong>{a.name}</strong>
														<span class="hc-small">{MAKER[a.maker]} · {a.type ? CHIP[a.type] : `${a.radio} radio`}</span>
														<span class="hc-small mono">{bare(a.address)}</span>
														{#if a.serial}<span class="hc-small">Serial {a.serial}</span>{/if}
													</span>
													<span class={['hc-state', 'tag', using(a) ? 'good' : 'off']}>{using(a) ? (savedAdapter && bare(savedAdapter) === bare(adapter) ? 'In use' : 'Chosen') : 'Use this'}</span>
												</button>
												{#if !a.type}<span class="hc-small low">It announces a {a.radio} radio, which Zigbee2MQTT does not list; choose the type below.</span>{/if}
											</li>
										{/each}
									</ul>
								{:else if found}
									<div class="hc-empty"><strong>No adapter announced itself</strong><span>Enter its address below. An adapter is only heard when this plugin’s runtime is on the same network as it and uses the host’s network, and when the adapter has mDNS turned on.</span></div>
								{/if}
							</div>
							<ul class="hc-list">
								<li class="hc-item set">
									<span class="hc-item-body"
										>Adapter address<span class="hc-small">The network address of your Zigbee adapter, such as 192.168.1.50:6638. A wired adapter is steadier than one on Wi-Fi.</span>
										{#if checked}<span class={['hc-small', checked.ok ? 'fine' : 'low']} role="status">{checked.ok ? (checked.in_use ? 'Zigbee2MQTT is connected to it now.' : 'It answers.') : `It does not answer: ${checked.why}.`}</span>{/if}
									</span>
									<span class="ctl tok"
										><input class="hc-input" aria-label="Adapter address" placeholder="192.168.1.50:6638" disabled={!admin} bind:value={adapter} oninput={() => (checked = null)} />
										<button type="button" class="hc-btn small quiet" disabled={busy !== '' || !adapter.trim()} onclick={check}>{busy === 'check' ? 'Checking' : 'Check'}</button></span
									>
								</li>
								<li class="hc-item set">
									<span class="hc-item-body">Adapter type<span class="hc-small">The adapter’s chip. Picking an adapter above sets it. SONOFF Dongle Max and SMLIGHT M models are Silicon Labs; most other SMLIGHT models are Texas Instruments.</span></span>
									<span class="ctl"
										><select class="hc-select" aria-label="Adapter type" disabled={!admin} bind:value={adapterType}
											>{#each ADAPTERS as [value, label] (value)}<option {value}>{label}</option>{/each}</select
										></span
									>
								</li>
								{#if wantsLogin}
									<li class="hc-item set">
										<span class="hc-item-body">Adapter login<span class="hc-small">The user name of the adapter’s own page, if you set a password there. homeCore uses it only to show the adapter’s status on Overview.</span></span>
										<span class="ctl"><input class="hc-input" aria-label="Adapter login" placeholder="admin" autocomplete="off" disabled={!admin} bind:value={adapterUser} /></span>
									</li>
									<li class="hc-item set">
										<span class="hc-item-body">Adapter password<span class="hc-small">{hasAdapterPassword ? 'One is saved; type a new one to replace it.' : 'None is saved.'}</span></span>
										<span class="ctl"><input class="hc-input" type="password" autocomplete="new-password" aria-label="Adapter password" placeholder={hasAdapterPassword ? 'Unchanged' : 'None'} disabled={!admin} bind:value={adapterPassword} /></span>
									</li>
								{/if}
								<li class="hc-item set">
									<span class="hc-item-body">Zigbee2MQTT’s own page<span class="hc-small">Everything is here in homeCore, but its own page can be opened to your network too. Once saved, an administrator opens it from here.</span></span>
									<span class="ctl"><input type="checkbox" class="hc-switch" aria-label="Open Zigbee2MQTT’s own page" disabled={!admin} bind:checked={page} /></span>
								</li>
								{#if page}
									<li class="hc-item set">
										<span class="hc-item-body">Page port<span class="hc-small">The port its page is on. If the plugin runs in a container, that port must be published too.</span></span>
										<span class="ctl"><input class="hc-input" type="number" min="1024" max="65535" aria-label="Page port" disabled={!admin} bind:value={pagePort} /></span>
									</li>
								{/if}
								{#if savedPage && page && engine?.page_port_taken}
									<li class="hc-item set">
										<span class="hc-item-body"
											>Page not open<span class="hc-small">Port {engine.page_port} is in use by another program on that machine, so the page was not opened. Zigbee itself runs as usual. Choose another port and save.</span></span
										>
									</li>
								{/if}
								{#if savedPage && page && engine?.page}
									<li class="hc-item set">
										<span class="hc-item-body"
											>Open it<span class="hc-small"
												>{engine.page.host ? `It is at http://${engine.page.host}:${engine.page.port}.` : `It is on port ${engine.page.port} of the machine the plugin runs on.`}
												{admin ? 'Open signs you in, with nothing to type. Show token is for signing in elsewhere; anyone holding it can change the Zigbee network.' : 'An administrator can open it.'}</span
											></span
										>
										{#if admin}
											<span class="ctl tok">
												{#if pageToken}
													<input class="hc-input" readonly aria-label="Token for Zigbee2MQTT’s page" value={pageToken} onfocus={(e) => e.currentTarget.select()} />
													<button type="button" class="hc-btn small" onclick={copyToken}>Copy</button>
												{:else}
													<button type="button" class="hc-btn small quiet" disabled={busy !== ''} onclick={showToken}>{busy === 'token' ? 'Reading' : 'Show token'}</button>
												{/if}
												<button type="button" class="hc-btn small go" disabled={busy !== ''} onclick={openPage}>{busy === 'open' ? 'Opening' : 'Open'}</button>
											</span>
										{/if}
									</li>
								{/if}
							</ul>
						{:else}
						<ul class="hc-list">
							<li class="hc-item set">
								<span class="hc-item-body">Address<span class="hc-small">The address you open Zigbee2MQTT’s page at, such as 192.168.1.20:8080. homeCore connects there; your broker is not used.</span></span>
								<span class="ctl"><input class="hc-input" aria-label="Address" placeholder="192.168.1.20:8080" disabled={!admin} bind:value={address} /></span>
							</li>
							<li class="hc-item set">
								<span class="hc-item-body">Token<span class="hc-small">Only if you set an auth token for Zigbee2MQTT’s page. {hasToken ? 'One is saved; type a new one to replace it.' : 'None is saved.'}</span></span>
								<span class="ctl"><input class="hc-input" type="password" autocomplete="new-password" aria-label="Token" placeholder={hasToken ? 'Unchanged' : 'None'} disabled={!admin} bind:value={token} /></span>
							</li>
						</ul>
						{/if}
						{#if admin}
							<div class="foot">
								<span class="hc-small">{mode === 'builtin' ? 'Saving restarts the plugin, which starts Zigbee2MQTT on the adapter.' : 'Saving restarts the plugin so it connects to the new address.'}</span>
								<button class="hc-btn go" disabled={busy !== '' || !count(sel)}>{busy === 'save' ? 'Saving' : 'Save'}</button>
							</div>
						{/if}
					</form>
				{:else if sel.id === 'backup'}
					<div class="band">
						<p class="hc-small">
							A backup holds Zigbee2MQTT's settings, the network's key and every paired device: with it a new Zigbee2MQTT on the same adapter picks the network up without pairing anything again. The newest
							five are kept{kept?.folder ? ` in ${kept.folder}` : ''}. Keep that folder private: the key in it opens the network.
						</p>
					</div>
					{#if keptError}<div class="hc-notice bad" role="alert"><span class="hc-notice-text">The plugin didn’t answer about backups: {keptError}</span></div>{/if}
					{#if kept?.backups.length}
						<ul class="hc-list">
							{#each kept.backups as b (b.name)}
								<li class="hc-item"><span class="hc-item-body">{when(b.at)}<span class="hc-small">{b.name} · {size(b.bytes)}</span></span></li>
							{/each}
						</ul>
					{:else if kept}
						<div class="hc-empty"><strong>No backup yet</strong><span>Take one before changing the adapter or the channel.</span></div>
					{/if}
					{#if admin}
						<div class="foot">
							<span class="hc-small">Takes up to a minute. Devices keep working meanwhile.</span>
							<button class="hc-btn go" disabled={busy !== '' || !z?.connected} onclick={backup}>{busy === 'backup' ? 'Backing up' : 'Back up now'}</button>
						</div>
					{/if}
				{:else}
					{#if z && !z.connected}
						<div class="hc-notice bad"><span class="hc-notice-text">Zigbee2MQTT is not connected<span class="hc-small">These are its settings as last known. They can be changed once it is back.</span></span></div>
					{/if}
					{#if sel.id === 'network'}
						{#if ch}
							<div class="band">
								<div class="wifi" aria-hidden="true">
									{#each WIFI as w (w.name)}<span style:grid-column="{w.from - 10} / {w.to - 9}">{w.name}</span>{/each}
								</div>
								<div class="chs" role="group" aria-label="Zigbee channel">
									{#each CHANNELS as c (c)}
										<button type="button" class={{ now: ch.value === c, pick: shown(ch) === c, pref: PREFERRED.includes(c) }} aria-pressed={shown(ch) === c} disabled={!admin} onclick={() => set(ch, c)}>{c}</button>
									{/each}
								</div>
								<p class="hc-small">
									The network is on channel {ch.value}{changed(ch) ? `; channel ${shown(ch)} is chosen and not saved yet` : ''}. Channels under a busy Wi-Fi channel lose messages; 15, 20 and 25 sit between the usual three. Changing channel restarts Zigbee2MQTT, and a few devices
									may need pairing again.
								</p>
							</div>
						{/if}
						<p class="hc-small note">The network's key and id are not shown or changed here: a new one means pairing every device again.</p>
					{/if}
					<ul class="hc-list">
						<!-- The channel is chosen on the band above. -->
						{#each sel.fields.filter((f) => f.path !== 'advanced.channel') as f (f.path)}{@render field(f)}{/each}
					</ul>
					{#if admin}
						<div class="foot">
							<span class="hc-small"
								>{pending(sel).length
									? `${pending(sel).length} ${pending(sel).length === 1 ? 'change' : 'changes'} not saved${pending(sel).some((f) => f.restart) ? ', and a restart is needed after' : ''}`
									: 'Nothing changed'}</span
							>
							<span class="acts">
								{#if pending(sel).length}<button type="button" class="hc-btn quiet" disabled={busy !== ''} onclick={() => undo(sel)}>Undo</button>{/if}
								<button class="hc-btn go" disabled={busy !== '' || !pending(sel).length || !z?.connected} onclick={() => save(sel)}>{busy === 'save' ? 'Saving' : 'Save'}</button>
							</span>
						</div>
					{/if}
				{/if}
			</section>
		{/if}
	</div>
	{#if z?.skipped?.length}<p class="hc-small">Not on this page, because they have no simple form: {z.skipped.join(', ')}. Change those in Zigbee2MQTT's own file.</p>{/if}
</div>

<style>
	.finder {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
		padding: var(--space-4);
		border-bottom: 1px solid var(--line);
	}
	.finder-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
	}
	.finder-head > span {
		display: flex;
		flex-direction: column;
	}
	.finding {
		display: flex;
		align-items: center;
		gap: var(--space-4);
		padding: var(--space-2) 0;
	}
	.found {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(min(100%, 300px), 1fr));
		gap: var(--space-3);
	}
	.found li {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}
	.card {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		width: 100%;
		padding: var(--space-3);
		text-align: left;
		font: inherit;
		color: inherit;
		background: var(--surface-2);
		border: 1px solid var(--line);
		border-radius: var(--r-l);
		cursor: pointer;
	}
	.card:hover:not(:disabled) {
		border-color: var(--line-strong);
	}
	.card.on {
		border-color: var(--accent);
		background: var(--tint);
	}
	.card-b {
		display: flex;
		flex-direction: column;
		flex: 1;
		min-width: 0;
	}
	.card-b strong {
		overflow-wrap: anywhere;
	}
	.mono {
		font-variant-numeric: tabular-nums;
	}
	.fine {
		color: var(--state-good-ink);
	}
	.tok {
		display: flex;
		gap: 8px;
		align-items: center;
	}
	.page {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
	}
	.hc-notice-text .hc-small,
	.hc-item-body .hc-small {
		display: block;
	}
	.restart {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: var(--space-3);
		padding: var(--space-3) var(--space-4);
		border-radius: var(--r-l);
		border: 1px solid var(--accent);
		background: color-mix(in srgb, var(--accent) 10%, var(--surface));
	}
	.restart .hc-notice-text {
		flex: 1 1 260px;
	}
	.said {
		margin: 0;
	}
	.cols {
		display: grid;
		grid-template-columns: 200px minmax(0, 1fr);
		gap: var(--space-4);
		align-items: start;
	}
	.rail {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}
	.rail .hc-eyebrow {
		margin: var(--space-3) 0 var(--space-1) var(--space-3);
	}
	.rail .hc-eyebrow:first-child {
		margin-top: 0;
	}
	.rail .go {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		min-height: var(--control);
		padding: 0 var(--space-3);
		border: 0;
		border-radius: var(--r-m);
		background: none;
		color: var(--ink-2);
		font: inherit;
		text-align: left;
		cursor: pointer;
	}
	.rail .go:hover {
		background: var(--surface-2);
	}
	.rail .go.on {
		background: var(--surface-2);
		color: var(--ink);
		font-weight: 600;
	}
	.dot {
		flex: none;
		width: 10px;
		height: 10px;
		border-radius: 3px; /* style-guard: data */
		background: var(--state-media);
	}
	.dot.a {
		background: var(--accent);
	}
	.dot.g {
		background: var(--state-good);
	}
	.n {
		margin-left: auto;
		min-width: 20px;
		padding: 0 6px;
		border-radius: var(--r-pill);
		background: var(--accent);
		color: var(--bg);
		font-size: var(--text-small);
		font-weight: 700;
		text-align: center;
	}
	.hc-panel {
		overflow: hidden;
	}
	.modes {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
		gap: var(--space-3);
		padding: var(--space-4);
	}
	.mode {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: var(--space-2);
		padding: var(--space-4);
		border-radius: var(--r-l);
		border: 1px solid var(--line);
	}
	.mode.on {
		border-color: var(--accent);
		background: radial-gradient(120% 90% at 0% 0%, color-mix(in srgb, var(--accent) 12%, var(--surface)), var(--surface) 60%);
	}
	button.mode {
		font: inherit;
		color: inherit;
		text-align: left;
		background: var(--surface);
		cursor: pointer;
	}
	button.mode:disabled {
		cursor: default;
	}
	button.mode:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 2px;
	}
	.set {
		flex-wrap: wrap;
		align-items: flex-start;
	}
	.set.changed {
		box-shadow: inset 3px 0 0 var(--accent);
	}
	.hc-item-body {
		flex: 1 1 260px;
	}
	.ctl {
		display: flex;
		justify-content: flex-end;
		flex: 0 1 260px;
		min-width: 0;
	}
	.ctl .hc-input,
	.ctl .hc-select {
		width: 100%;
	}
	.ctl .num {
		max-width: 140px;
	}
	.area {
		height: auto;
		padding: var(--space-2) var(--space-3);
		font: inherit;
		resize: vertical;
	}
	.many {
		display: flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		gap: var(--space-2);
	}
	.tag {
		margin-left: var(--space-2);
		padding: 1px 8px;
		border-radius: var(--r-pill);
		border: 1px solid var(--line-strong);
		font-size: var(--text-small);
		color: var(--ink-muted);
		white-space: nowrap;
	}
	.was {
		color: var(--ink-2);
		font-weight: 600;
	}
	.low {
		color: var(--state-bad-ink);
		font-weight: 600;
	}
	.foot {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: var(--space-3);
		padding: var(--space-3) var(--space-4);
		border-top: 1px solid var(--line);
	}
	.acts {
		display: flex;
		gap: var(--space-2);
	}
	.note {
		margin: 0;
		padding: 0 var(--space-4) var(--space-3);
	}

	/* ---- the band: Zigbee's channels under the usual Wi-Fi ones ---- */
	.band {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		padding: var(--space-4);
	}
	.wifi,
	.chs {
		display: grid;
		grid-template-columns: repeat(16, minmax(0, 1fr));
		gap: 3px;
	}
	.wifi span {
		padding: 2px 0;
		border-radius: var(--r-s) var(--r-s) 0 0;
		background: color-mix(in srgb, var(--state-bad) 22%, transparent);
		color: var(--ink-2);
		font-size: var(--text-small);
		text-align: center;
		white-space: nowrap;
		overflow: hidden;
	}
	.chs button {
		min-width: 0;
		height: var(--control);
		padding: 0;
		border-radius: var(--r-s);
		border: 1px solid var(--line);
		background: var(--surface-2);
		color: var(--ink-2);
		font: inherit;
		font-variant-numeric: tabular-nums;
		cursor: pointer;
	}
	.chs button.pref {
		border-color: var(--state-good);
		color: var(--ink);
	}
	.chs button.now {
		box-shadow: inset 0 -3px 0 var(--state-good);
	}
	.chs button.pick {
		background: var(--accent);
		border-color: var(--accent);
		color: var(--bg);
		font-weight: 700;
	}
	.band p {
		margin: 0;
	}

	@media (max-width: 760px) {
		.cols {
			grid-template-columns: minmax(0, 1fr);
		}
		/* The groups in a row that scrolls, in place of the column. */
		.rail {
			flex-direction: row;
			overflow-x: auto;
			padding-bottom: var(--space-1);
		}
		.rail .hc-eyebrow {
			display: none;
		}
		.rail .go {
			flex: none;
			white-space: nowrap;
		}
		.ctl {
			flex-basis: 100%;
			justify-content: flex-start;
		}
		.chs {
			grid-template-columns: repeat(8, minmax(0, 1fr));
		}
		.wifi {
			display: none;
		}
	}
</style>
