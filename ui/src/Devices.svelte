<svelte:options customElement={{ tag: 'hc-zigbee-devices', props: { host: { type: 'Object' } } }} />

<!-- Zigbee's devices, on its page's Devices tab: a card for each that shows
     what its kind of device says and can be used in place, or the same list
     as a table. Pairing is here too: open it, and name what just joined. -->
<script>
	import { untrack } from 'svelte';
	import Kind from './lib/Kind.svelte';
	import { watchNetwork } from './lib/live.svelte.js';
	import { adopt, ago, band, bars, batteryOf, chartOf, clock, failed, familyOf, isRouter, kindWords, lowBattery, nowOf, rank, spark, times } from './lib/zigbee.js';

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
	const admin = $derived(!!(hc?.me.isAdmin || hc?.me.can('plugins:write')));

	let devices = $state([]);
	$effect(() => hc?.devices.subscribe((list) => (devices = list)));
	const label = (d) => hc.devices.label(d);
	let unitsTick = $state(0);
	$effect(() => hc?.units?.subscribe?.(() => unitsTick++));

	// Which Zigbee device (its signal, battery, model, when it was heard) each
	// homeCore device is part of.
	const nodeOf = $derived(new Map((net?.nodes ?? []).flatMap((n) => n.devices.map((d) => [d.id, n]))));

	// ---- the last day of the reading a card charts ----
	const DAY = 86400000;
	let hist = $state({});
	const asked = new Map();
	const wanted = $derived(devices.map((d) => `${d.device_id} ${chartOf(d)}`).join(','));
	function readHistory() {
		for (const d of untrack(() => devices)) {
			const attribute = chartOf(d);
			if (!attribute || Date.now() - (asked.get(d.device_id) ?? 0) < 5 * 60000) continue;
			asked.set(d.device_id, Date.now());
			void hc.devices.history(d.device_id, attribute, { from: new Date(Date.now() - DAY).toISOString(), limit: 400 }).then((r) => {
				// A failed read leaves the card without its chart and is asked again at the next round.
				if (!r.ok) return void asked.delete(d.device_id);
				hist = { ...hist, [d.device_id]: r.data };
			});
		}
	}
	$effect(() => {
		if (!hc || !wanted) return;
		readHistory();
		const t = setInterval(readHistory, 60000);
		return () => clearInterval(t);
	});
	/** The day's readings with the one it says now on the end, so the line reaches the present. */
	function points(d) {
		const attribute = chartOf(d);
		const kept = hist[d.device_id];
		if (!attribute || !kept) return [];
		return [...kept, { at: new Date(s?.now ?? Date.now()).toISOString(), value: d.attributes[attribute] }];
	}

	// ---- one row per device ----
	const all = $derived(
		devices.map((d) => {
			void unitsTick;
			const node = nodeOf.get(d.device_id);
			const pts = points(d);
			const chart = chartOf(d);
			const battery = batteryOf(d, node);
			return {
				d,
				node,
				id: d.device_id,
				name: label(d),
				kind: d.device_type,
				family: familyOf(d.device_type),
				model: [node?.vendor, node?.model].filter(Boolean).join(' ') || d.model || '',
				now: nowOf(d, hc),
				quiet: !d.available,
				unread: !!node && node.read !== 'SUCCESSFUL',
				update: node?.firmware_update?.state === 'available' ? 'ready' : node?.firmware_update?.state === 'updating' ? 'updating' : '',
				progress: node?.firmware_update?.progress ?? null,
				battery,
				low: lowBattery(d, node),
				lqi: node?.link_quality ?? null,
				heard: node?.heard_at ?? node?.last_seen ?? null,
				// A group is a device with no radio of its own.
				group: !!net && !node,
				router: !!node && isRouter(node),
				rank: rank(d, node),
				line: chart === 'open' ? null : spark(pts),
				opened: chart === 'open' && hist[d.device_id] ? times(pts) : null,
				a: d.attributes ?? {}
			};
		})
	);

	// ---- the app's list tools ----
	let tools = $state();
	let chose = $state(0);
	const CHIPS = [
		{ id: 'light', label: 'Lights' },
		{ id: 'plug', label: 'Plugs and switches' },
		{ id: 'sensor', label: 'Sensors' },
		{ id: 'cover', label: 'Covers and locks' },
		{ id: 'remote', label: 'Remotes' },
		{ id: 'climate', label: 'Climate' },
		{ id: 'other', label: 'Other' },
		{ id: 'groups', label: 'Groups' },
		{ id: 'routers', label: 'Routers' },
		{ id: 'update', label: 'Update ready' },
		{ id: 'quiet', label: 'Not answering', bad: true },
		{ id: 'low', label: 'Low battery', bad: true },
		{ id: 'weak', label: 'Weak signal', bad: true }
	];
	const SORTS = [
		{ id: 'trouble', label: 'Trouble first' },
		{ id: 'name', label: 'Name' },
		{ id: 'room', label: 'Room' },
		{ id: 'heard', label: 'Last heard' },
		{ id: 'battery', label: 'Battery' },
		{ id: 'signal', label: 'Signal' },
		{ id: 'model', label: 'Model' }
	];
	$effect(() => {
		if (!tools) return;
		tools.chips = CHIPS;
		tools.sorts = SORTS;
		untrack(() => chose++);
	});
	const family = (id) => (r) => r.family === id;
	const rows = $derived.by(() => {
		void chose;
		// An app from before the list tools: the whole list, trouble first.
		if (typeof tools?.view !== 'function') return [...all].sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));
		return tools.view(all, {
			text: (r) => [r.name, kindWords(r.kind), r.d.room, r.model, r.node?.description, r.node?.address],
			chips: {
				light: family('light'),
				plug: family('plug'),
				sensor: family('sensor'),
				cover: family('cover'),
				remote: family('remote'),
				climate: family('climate'),
				other: family('other'),
				groups: (r) => r.group,
				routers: (r) => r.router,
				update: (r) => r.update === 'ready',
				quiet: (r) => r.quiet,
				low: (r) => r.low,
				weak: (r) => band(r.lqi) === 'weak'
			},
			sorts: {
				trouble: (r) => r.rank,
				name: (r) => r.name,
				room: (r) => r.d.room,
				heard: (r) => (r.heard ? -Date.parse(r.heard) || undefined : undefined),
				battery: (r) => r.battery,
				signal: (r) => (r.lqi === null ? undefined : -r.lqi),
				model: (r) => r.model
			},
			name: (r) => r.name
		}).rows;
	});

	// Cards or a table, as this browser last chose.
	const VIEW_KEY = 'hc-zigbee-devices-view';
	let view = $state('cards');
	$effect(() => {
		try {
			if (localStorage.getItem(VIEW_KEY) === 'table') view = 'table';
		} catch {
			// Storage is off in this browser: cards, and the choice lasts until the page closes.
		}
	});
	function show(v) {
		view = v;
		try {
			localStorage.setItem(VIEW_KEY, v);
		} catch {
			// As above.
		}
	}

	// ---- using a device in place ----
	let problems = $state({});
	async function send(r, body) {
		const res = await hc.command(r.id, body);
		const why = failed(res);
		problems = { ...problems, [r.id]: why ? `It did not take that: ${why}` : '' };
	}
	const open = (r) => hc.ui.openDevice(r.id);
	const stop = (e) => e.stopPropagation();

	// ---- pairing ----
	let busy = $state('');
	let error = $state('');
	const left = $derived(status?.pairing_open ? (status.pairing_ends ?? 0) - (s?.now ?? 0) : 0);
	async function pair(seconds) {
		busy = 'pair';
		const r = await hc.action('permit_join', { seconds });
		busy = '';
		error = failed(r) && `Pairing did not ${seconds ? 'open' : 'close'}: ${failed(r)}`;
		void live?.read();
	}

	// A device that joins only with its install code: the code first, then pairing.
	let coding = $state(false);
	let code = $state('');
	async function addCode() {
		const value = code.trim();
		if (value.length < 8) return void (error = 'Type the install code as printed on the device or its box.');
		busy = 'code';
		const r = await hc.action('add_install_code', { code: value });
		busy = '';
		error = failed(r) && `The install code was not taken: ${failed(r)}`;
		if (!error) {
			code = '';
			coding = false;
		}
		void live?.read();
	}

	// ---- what just joined: give it a name and a room ----
	let dismissed = $state([]);
	let names = $state({});
	let rooms = $state({});
	let areas = $state([]);
	const joined = $derived((net?.nodes ?? []).filter((n) => n.joined_at && !dismissed.includes(n.address)));
	const anyJoined = $derived(joined.length > 0);
	$effect(() => {
		if (!hc || !anyJoined) return;
		// The house's rooms, for the picker. Without them the name can still be saved.
		void hc
			.fetch('/areas')
			.then(async (r) => (areas = r.ok ? await r.json() : []))
			.catch(() => (areas = []));
	});
	// Zigbee2MQTT names a new device by its address until someone names it.
	const unnamed = (n) => /^0x[0-9a-f]{16}$/i.test(n.name);
	const nameFor = (n) => names[n.address] ?? (unnamed(n) ? (n.description ?? '') : n.name);
	async function saveJoined(n) {
		const name = nameFor(n).trim();
		if (!name) return void (error = 'Give the new device a name first.');
		busy = n.address;
		error = '';
		if (name !== n.name) {
			const r = await hc.action('rename_device', { address: n.address, name });
			if (failed(r)) {
				busy = '';
				return void (error = `${n.name} was not renamed: ${failed(r)}`);
			}
		}
		const area = rooms[n.address];
		if (area) {
			for (const d of n.devices) {
				try {
					const r = await hc.fetch(`/devices/${encodeURIComponent(d.id)}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ area }) });
					if (!r.ok) throw new Error(`HTTP ${r.status}`);
				} catch (e) {
					busy = '';
					return void (error = `${name} is named, but its room was not saved (${e?.message || 'it failed'}). Set the room on the device's own page.`);
				}
			}
		}
		busy = '';
		dismissed = [...dismissed, n.address];
		void live?.read();
	}
</script>

{#snippet meter(r)}
	{#if r.group}
		<span class="foot"><span>Zigbee group</span></span>
	{:else}
		<span class="foot">
			<span class="sig" title={r.lqi === null ? 'Signal not measured yet' : `Signal ${r.lqi} of 255`}>
				<span class="sbars" aria-hidden="true">{#each [1, 2, 3, 4] as i (i)}<i class={[band(r.lqi), { lit: i <= bars(r.lqi) }]}></i>{/each}</span>
				{r.lqi ?? 'Not measured'}
			</span>
			<span class={{ low: r.low }}>{r.battery === undefined ? 'Mains' : r.low ? `Battery ${Math.round(r.battery)}%, change soon` : `Battery ${Math.round(r.battery)}%`}</span>
			<span class="when">{r.heard ? ago(r.heard, s?.now) : 'Not heard yet'}</span>
		</span>
	{/if}
{/snippet}

<div class="page">
	{#if s?.error && !net}
		<div class="hc-notice bad" role="alert"><span class="hc-notice-text">The plugin didn’t answer: {s.error}<span class="hc-small">Trying again every 5 seconds.</span></span></div>
	{/if}
	{#if error}<div class="hc-notice bad" role="alert"><span class="hc-notice-text">{error}</span></div>{/if}

	{#if status?.pairing_open}
		<div class="pairing" role="status">
			<span class="beacon" aria-hidden="true"><i></i><i></i><i></i></span>
			<span class="hc-notice-text"
				><strong>Pairing is open for {clock(left)}</strong><span class="hc-small">Put the new device in pairing mode, usually by holding its button for 5 seconds. It shows here when it joins.</span></span
			>
			{#if admin}<button class="hc-btn" disabled={busy === 'pair'} onclick={() => pair(0)}>Stop pairing</button>{/if}
		</div>
	{/if}

	{#each joined as n (n.address)}
		<form
			class="joined"
			onsubmit={(e) => {
				e.preventDefault();
				void saveJoined(n);
			}}
		>
			<span class="jicon"><Kind kind={n.devices[0]?.kind ?? 'sensor'} /></span>
			<span class="hc-notice-text"
				><strong>Just joined: {n.description ?? ([n.vendor, n.model].filter(Boolean).join(' ') || 'a new device')}</strong><span class="hc-small"
					>{n.read === 'SUCCESSFUL'
						? n.supported
							? `Recognized${n.devices.length ? `. In homeCore as ${n.devices.map((d) => kindWords(d.kind).toLowerCase()).join(' and ')}.` : '.'}`
							: 'Paired, but Zigbee2MQTT does not know this model, so nothing is known about what it can do.'
						: n.read === 'FAILED'
							? 'Zigbee2MQTT could not read what it can do. Wake it and pair it again close to the coordinator.'
							: 'Zigbee2MQTT is reading what it can do.'}</span
				></span
			>
			{#if admin}
				<input class="hc-input" aria-label="Name" placeholder="Name" value={nameFor(n)} oninput={(e) => (names[n.address] = e.currentTarget.value)} />
				{#if areas.length && n.devices.length}
					<select class="hc-select" aria-label="Room" value={rooms[n.address] ?? ''} onchange={(e) => (rooms[n.address] = e.currentTarget.value)}>
						<option value="">No room yet</option>
						{#each areas as a (a.id)}<option value={a.slug ?? a.name}>{a.name}</option>{/each}
					</select>
				{/if}
				<button class="hc-btn go" disabled={busy === n.address}>Save</button>
			{/if}
			<button type="button" class="hc-btn quiet" onclick={() => (dismissed = [...dismissed, n.address])}>Not now</button>
		</form>
	{/each}

	{#if coding && admin && !status?.pairing_open}
		<form
			class="code"
			onsubmit={(e) => {
				e.preventDefault();
				void addCode();
			}}
		>
			<span class="hc-notice-text"><strong>Add with an install code</strong><span class="hc-small">Some devices join only after their code is given. It is printed on the device or its box, often beside a QR code. Pairing opens once it is taken.</span></span>
			<input class="hc-input" aria-label="Install code" placeholder="Install code" autocomplete="off" bind:value={code} />
			<button class="hc-btn go" disabled={busy === 'code'}>{busy === 'code' ? 'Adding' : 'Add and open pairing'}</button>
		</form>
	{/if}

	<hc-list-tools bind:this={tools} placeholder="Find a device" onchange={() => chose++}>
		<span class="hc-seg" role="group" aria-label="How to show the devices">
			<button type="button" aria-pressed={view === 'cards'} onclick={() => show('cards')}>Cards</button>
			<button type="button" aria-pressed={view === 'table'} onclick={() => show('table')}>Table</button>
		</span>
		{#if admin && !status?.pairing_open}
			<button class="hc-btn" aria-expanded={coding} disabled={!status?.connected} onclick={() => (coding = !coding)}>Add with an install code</button>
			<button class="hc-btn go" disabled={busy === 'pair' || !status?.connected} onclick={() => pair(240)}>Add a device</button>
		{/if}
	</hc-list-tools>

	{#if !all.length}
		<div class="hc-panel">
			<div class="hc-empty">
				{#if !net && !s?.error}
					<span>Asking the plugin</span>
				{:else if net && !net.connected}
					<strong>Zigbee2MQTT is not connected</strong><span>Its devices show here once it is. Overview says what is wrong.</span>
				{:else}
					<strong>No devices yet</strong>
					<span>{admin ? 'Press Add a device, then put the device in pairing mode.' : 'An admin pairs devices here.'}</span>
				{/if}
			</div>
		</div>
	{:else if view === 'cards'}
		<div class="cards">
			{#each rows as r (r.id)}
				<!-- The name is the button; a click anywhere on the card reaches it too. -->
				<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
				<div class={['card', r.family, { quiet: r.quiet, lit: r.now.tone === 'on' }]} onclick={() => open(r)}>
					<div class="head">
						<span class="icon"><Kind kind={r.kind} /></span>
						<span class="who">
							<button class="name">{r.name}</button>
							<span class="hc-small">{r.group ? 'Group' : r.model || kindWords(r.kind)}{r.d.room ? ` · ${r.d.room}` : ''}</span>
						</span>
						{#if r.unread}<span class="hc-state bad">Not read</span>{/if}
						{#if r.update === 'ready'}<span class="tag">Update ready</span>{:else if r.update === 'updating'}<span class="tag">Updating{r.progress != null ? ` ${Math.round(r.progress)}%` : ''}</span>{/if}
					</div>

					<div class="now">
						<span class={['big', r.now.tone]}>{r.now.big}</span>
						{#if r.now.small}<span class="hc-small">{r.now.small}</span>{/if}
					</div>

					{#if r.quiet}
						<p class="hc-small say">{r.heard ? `Last heard ${ago(r.heard, s?.now)}.` : 'Not heard since the plugin started.'} {r.battery === undefined ? 'Check that it has power.' : 'Check its battery.'}</p>
					{:else}
						{#if r.line?.line}
							<svg class="spark" viewBox="0 0 240 36" preserveAspectRatio="none" aria-hidden="true"><path class="area" d={r.line.fill} /><path class="stroke" d={r.line.line} /></svg>
						{/if}
						{#if r.opened !== null}<p class="hc-small say">{r.opened === 0 ? 'Not opened in the last day' : `Opened ${r.opened} ${r.opened === 1 ? 'time' : 'times'} in the last day`}</p>{/if}
						{#if typeof r.a.on === 'boolean' || r.kind === 'cover'}
							<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
							<div class="use" onclick={stop}>
								{#if typeof r.a.brightness_pct === 'number'}
									<input
										class="level"
										type="range"
										min="1"
										max="100"
										aria-label="Brightness of {r.name}"
										value={r.a.brightness_pct}
										style:--at="{r.a.on ? r.a.brightness_pct : 0}%"
										onchange={(e) => send(r, { brightness_pct: Number(e.currentTarget.value) })}
									/>
								{/if}
								{#if r.kind === 'cover'}
									<span class="acts">
										<button class="hc-btn" onclick={() => send(r, { action: 'open' })}>Open</button>
										<button class="hc-btn" onclick={() => send(r, { action: 'stop' })}>Stop</button>
										<button class="hc-btn" onclick={() => send(r, { action: 'close' })}>Close</button>
									</span>
								{:else}
									<input type="checkbox" class="hc-switch" aria-label="{r.name} on" checked={r.a.on} onchange={(e) => send(r, { on: e.currentTarget.checked })} />
								{/if}
							</div>
						{/if}
						{#if problems[r.id]}<p class="hc-small say low" role="alert">{problems[r.id]}</p>{/if}
					{/if}
					{@render meter(r)}
				</div>
			{/each}
		</div>
	{:else if rows.length}
		<section class="hc-panel">
			<table class="hc-data hc-table">
				<thead>
					<tr
						><th scope="col" data-sort="name">Device</th><th scope="col">Now</th><th scope="col" data-sort="battery">Battery</th><th scope="col" data-sort="signal">Signal</th><th scope="col" data-sort="model">Model</th><th
							scope="col"
							class="end"
							data-sort="heard">Last heard</th
						></tr
					>
				</thead>
				<tbody>
					{#each rows as r (r.id)}
						<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
						<tr onclick={() => open(r)}>
							<td class="dev"><button class="name">{r.name}</button><span class="hc-small">{[r.group ? 'Group' : kindWords(r.kind), r.d.room, r.router ? 'Router' : ''].filter(Boolean).join(' · ')}</span></td>
							<td>{#if r.now.tone}<span class="hc-state {r.now.tone}">{r.now.big}</span>{:else}{r.now.big}{/if}{#if r.now.small}<span class="hc-small"> {r.now.small}</span>{/if}</td>
							<td>{#if r.group}{:else if r.battery === undefined}<span class="hc-small">Mains</span>{:else}<span class={{ low: r.low }}>{r.low ? `${Math.round(r.battery)}%, change soon` : `${Math.round(r.battery)}%`}</span>{/if}</td>
							<td
								>{#if r.group}{:else if r.lqi === null}<span class="hc-small">Not measured</span>{:else}<span class="sig"
										><span class="sbars" aria-hidden="true">{#each [1, 2, 3, 4] as i (i)}<i class={[band(r.lqi), { lit: i <= bars(r.lqi) }]}></i>{/each}</span>{r.lqi}</span
									>{/if}</td
							>
							<td><span class="hc-small">{r.group ? 'Zigbee group' : r.model || 'Not known'}</span></td>
							<td class={['end', 'heard', { low: r.quiet }]}>{r.group ? '' : r.heard ? ago(r.heard, s?.now) : 'Not yet'}</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</section>
	{/if}
</div>

<style>
	.page {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
	}
	.hc-notice-text .hc-small,
	.who .hc-small,
	.dev .hc-small {
		display: block;
	}

	/* ---- pairing, and what just joined ---- */
	.pairing,
	.joined {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: var(--space-3);
		padding: var(--space-3) var(--space-4);
		border-radius: var(--r-l);
		border: 1px solid var(--accent);
		background: color-mix(in srgb, var(--accent) 10%, var(--surface));
	}
	.joined {
		background: var(--surface);
	}
	.pairing .hc-notice-text,
	.joined .hc-notice-text {
		flex: 1 1 260px;
		min-width: 0;
	}
	.joined .hc-input {
		flex: 1 1 160px;
		max-width: 240px;
	}
	.joined .hc-select {
		flex: 0 1 180px;
	}
	.beacon {
		position: relative;
		flex: none;
		width: 36px;
		height: 36px;
	}
	.beacon i {
		position: absolute;
		inset: 12px;
		border-radius: 50%;
		background: var(--accent);
	}
	.beacon i + i {
		background: none;
		border: 2px solid var(--accent);
		animation: ring 2.4s ease-out infinite;
	}
	.beacon i + i + i {
		animation-delay: 1.2s;
	}
	@keyframes ring {
		from {
			transform: scale(1);
			opacity: 0.9;
		}
		to {
			transform: scale(3);
			opacity: 0;
		}
	}
	.jicon,
	.icon {
		display: flex;
		align-items: center;
		justify-content: center;
		flex: none;
		width: 40px;
		height: 40px;
		border-radius: var(--r-m);
		background: color-mix(in srgb, var(--tint, var(--ink-muted)) 16%, var(--surface));
		color: var(--tint, var(--ink-2));
	}
	.jicon {
		--tint: var(--state-good);
	}

	/* ---- cards ---- */
	.cards {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(250px, 1fr));
		gap: var(--space-3);
	}
	.card {
		--tint: var(--ink-muted);
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		min-width: 0;
		padding: var(--space-4);
		border-radius: var(--r-l);
		border: 1px solid var(--line);
		background: var(--surface);
		box-shadow: var(--shadow);
		cursor: pointer;
		transition: border-color var(--quick);
	}
	.card:hover {
		border-color: var(--ink-muted);
	}
	.card.light {
		--tint: var(--accent);
	}
	.card.plug,
	.card.cover {
		--tint: var(--state-good);
	}
	.card.sensor,
	.card.remote,
	.card.climate {
		--tint: var(--state-media);
	}
	/* Something on glows from its corner, in its kind's color. */
	.card.lit {
		border-color: color-mix(in srgb, var(--tint) 45%, var(--line));
		background: radial-gradient(120% 90% at 0% 0%, color-mix(in srgb, var(--tint) 14%, var(--surface)), var(--surface) 60%);
	}
	.card.quiet {
		--tint: var(--state-bad);
		border-color: color-mix(in srgb, var(--state-bad) 50%, var(--line));
		background: radial-gradient(120% 90% at 0% 0%, color-mix(in srgb, var(--state-bad) 12%, var(--surface)), var(--surface) 60%);
	}
	.head {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: var(--space-2) var(--space-3);
		min-width: 0;
	}
	.who {
		flex: 1 1 130px;
		min-width: 0;
	}
	.name {
		display: block;
		max-width: 100%;
		padding: 0;
		border: 0;
		background: none;
		color: inherit;
		font: inherit;
		font-weight: 600;
		text-align: left;
		overflow-wrap: anywhere;
		cursor: pointer;
	}
	.now {
		display: flex;
		align-items: baseline;
		flex-wrap: wrap;
		gap: var(--space-2);
	}
	.big {
		font-size: 28px;
		line-height: 34px;
		font-weight: 700;
		font-variant-numeric: tabular-nums;
	}
	.big.off {
		color: var(--ink-muted);
	}
	.big.bad {
		color: var(--state-bad-ink);
	}
	.say {
		margin: 0;
	}
	.tag {
		flex: none;
		padding: 1px 8px;
		border-radius: var(--r-pill);
		border: 1px solid var(--accent);
		font-size: var(--text-small);
		white-space: nowrap;
	}
	.code {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: var(--space-3);
		padding: var(--space-3) var(--space-4);
		border-radius: var(--r-l);
		border: 1px solid var(--line);
		background: var(--surface);
	}
	.code .hc-notice-text {
		flex: 1 1 260px;
	}
	.code .hc-input {
		flex: 1 1 220px;
		min-width: 0;
	}
	.spark {
		display: block;
		width: 100%;
		height: 36px;
	}
	.spark .stroke {
		fill: none;
		stroke: var(--tint);
		stroke-width: 1.5;
		vector-effect: non-scaling-stroke;
	}
	.spark .area {
		fill: color-mix(in srgb, var(--tint) 16%, transparent);
	}
	.use {
		display: flex;
		align-items: center;
		justify-content: flex-end;
		gap: var(--space-3);
		cursor: default;
	}
	.acts {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
		margin-right: auto;
	}
	/* The brightness bar: a range drawn as the bar it fills. */
	.level {
		appearance: none;
		-webkit-appearance: none;
		flex: 1;
		min-width: 0;
		height: 20px;
		margin: 0;
		background: none;
		cursor: pointer;
	}
	.level::-webkit-slider-runnable-track {
		height: 8px;
		border-radius: var(--r-pill);
		background: linear-gradient(to right, var(--tint) var(--at), var(--track-off) var(--at));
	}
	.level::-moz-range-track {
		height: 8px;
		border-radius: var(--r-pill);
		background: linear-gradient(to right, var(--tint) var(--at), var(--track-off) var(--at));
	}
	.level::-webkit-slider-thumb {
		appearance: none;
		-webkit-appearance: none;
		width: 16px;
		height: 16px;
		margin-top: -4px;
		border-radius: 50%;
		border: 0;
		background: var(--ink);
	}
	.level::-moz-range-thumb {
		width: 16px;
		height: 16px;
		border-radius: 50%;
		border: 0;
		background: var(--ink);
	}
	.foot {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
		margin-top: auto;
		padding-top: var(--space-3);
		border-top: 1px solid var(--line);
		font-size: var(--text-small);
		color: var(--ink-muted);
	}
	.when {
		white-space: nowrap;
	}
	.sig {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		font-variant-numeric: tabular-nums;
	}
	.sbars {
		display: inline-flex;
		gap: 2px;
		flex: none;
	}
	.sbars i {
		width: 4px;
		height: 12px;
		border-radius: 1px; /* style-guard: data */
		background: var(--track-off);
	}
	.sbars i.lit.good {
		background: var(--state-good);
	}
	.sbars i.lit.fair {
		background: var(--accent);
	}
	.sbars i.lit.weak {
		background: var(--state-bad);
	}
	.low {
		color: var(--state-bad-ink);
		font-weight: 600;
	}

	/* ---- the table ---- */
	.hc-panel {
		overflow: hidden;
	}
	tbody tr {
		cursor: pointer;
	}
	tbody tr:hover {
		background: var(--surface-2);
	}
	.heard {
		font-size: var(--text-small);
		color: var(--ink-muted);
		white-space: nowrap;
	}
	.heard.low {
		color: var(--state-bad-ink);
	}
	@media (max-width: 640px) {
		.hc-table tbody tr {
			padding: var(--space-3) var(--space-4);
		}
		.cards {
			grid-template-columns: 1fr;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.beacon i + i {
			animation: none;
			opacity: 0.4;
		}
	}
</style>
