<svelte:options customElement={{ tag: 'hc-zigbee-groups', props: { host: { type: 'Object' } } }} />

<!-- Zigbee's groups: each switches its members in one radio message, and is
     a device in homeCore. Here: use a group, see and change who is in it,
     what runs it directly, and the scenes stored in its members. -->
<script>
	import Kind from './lib/Kind.svelte';
	import { adopt, failed, nowOf } from './lib/zigbee.js';

	let { host: hc } = $props();
	const me = $host();
	$effect(() => adopt(me, hc));
	const admin = $derived(!!(hc?.me.isAdmin || hc?.me.can('plugins:write')));

	let data = $state(null);
	let readError = $state('');
	async function read() {
		const r = await hc.query('groups');
		readError = failed(r);
		if (!readError) data = r.data;
	}
	$effect(() => {
		if (!hc) return;
		void read();
		const t = setInterval(() => void read(), 5000);
		return () => clearInterval(t);
	});

	let devices = $state([]);
	$effect(() => hc?.devices.subscribe((list) => (devices = list)));
	const byId = $derived(new Map(devices.map((d) => [d.device_id, d])));
	let unitsTick = $state(0);
	$effect(() => hc?.units?.subscribe?.(() => unitsTick++));

	const WORDS = { light: ['light', 'lights'], switch: ['plug or switch', 'plugs and switches'], cover: ['cover', 'covers'] };
	const groups = $derived(
		(data?.groups ?? []).map((g) => {
			void unitsTick;
			const dev = g.device ? byId.get(g.device.id) : undefined;
			const [one, many] = WORDS[g.device?.kind] ?? ['device', 'devices'];
			return {
				...g,
				dev,
				kind: g.device?.kind ?? 'light',
				count: g.members.length ? `${g.members.length} ${g.members.length === 1 ? one : many}` : 'Empty',
				// A group nobody has used since Zigbee2MQTT started has no state of its own yet.
				now: !dev ? null : dev.available && typeof dev.attributes?.on !== 'boolean' && typeof dev.attributes?.position !== 'number' ? { big: 'Not known', small: 'until it is next used', tone: 'off' } : nowOf(dev, hc),
				a: dev?.attributes ?? {},
				members: g.members.map((m) => {
					const md = m.devices[0] ? byId.get(m.devices[0].id) : undefined;
					return { ...m, kind: m.devices[0]?.kind ?? 'light', md, now: md ? nowOf(md, hc) : null };
				})
			};
		})
	);
	let picked = $state(null);
	const sel = $derived(groups.find((g) => g.id === picked) ?? groups[0] ?? null);
	const canJoin = $derived(sel ? (data?.can_join ?? []).filter((c) => !sel.members.some((m) => m.address === c.address)) : []);

	// ---- doing things: one at a time, and each says how it went ----
	let busy = $state('');
	let said = $state('');
	let error = $state('');
	async function run(key, action, params, done) {
		busy = key;
		said = '';
		error = '';
		const r = await hc.action(action, params);
		busy = '';
		const why = failed(r);
		if (why) error = why;
		else said = done;
		await read();
		return !why;
	}
	async function send(g, body) {
		error = '';
		const why = failed(await hc.command(g.device.id, body));
		if (why) error = `${g.name} did not take that: ${why}`;
	}

	let newName = $state('');
	async function add() {
		const name = newName.trim();
		if (!name) return void (error = 'Give the new group a name first.');
		if (await run('add', 'add_group', { name }, `${name} is made. Add its members below.`)) {
			newName = '';
			picked = data?.groups.find((g) => g.name === name)?.id ?? picked;
		}
	}
	let joining = $state('');
	async function join() {
		const c = canJoin.find((x) => x.address === joining);
		if (!c) return void (error = 'Choose a device to add first.');
		if (await run('join', 'add_to_group', { group: sel.name, address: c.address }, `${c.name} is in ${sel.name}.`)) joining = '';
	}
	const takeOut = (m) => run(`out ${m.address}`, 'remove_from_group', { group: sel.name, address: m.address }, `${m.name} is out of ${sel.name}. It stays paired.`);

	let renaming = $state(false);
	let renameTo = $state('');
	async function rename() {
		const name = renameTo.trim();
		if (!name || name === sel.name) return void (renaming = false);
		if (await run('rename', 'rename_group', { group: sel.name, name }, `Renamed to ${name}.`)) renaming = false;
	}
	async function remove() {
		const ok = await hc.ui.confirm({
			title: `Remove the group ${sel.name}?`,
			body: 'Its members stay paired and keep working one by one.',
			lost: ['The group’s homeCore device, and automations that use it', 'Its scenes', 'Remotes bound to the group stop running it'],
			go: 'Remove group',
			danger: true
		});
		if (ok && (await run('remove', 'remove_group', { group: sel.name }, `${sel.name} is removed.`))) picked = null;
	}

	let sceneName = $state('');
	const recall = (sc) => run(`scene ${sc.id}`, 'group_scene', { group: sel.name, do: 'recall', scene: sc.id }, `${sc.name} is recalled.`);
	const forget = (sc) => run(`scene ${sc.id}`, 'group_scene', { group: sel.name, do: 'remove', scene: sc.id }, `${sc.name} is removed.`);
	async function saveScene() {
		const name = sceneName.trim();
		if (!name) return void (error = 'Give the scene a name first.');
		if (await run('save', 'group_scene', { group: sel.name, do: 'save', name }, `What ${sel.name} is set to now is saved as ${name}.`)) sceneName = '';
	}
	const stop = (e) => e.stopPropagation();
</script>

<div class="page">
	{#if readError && !data}
		<div class="hc-notice bad" role="alert"><span class="hc-notice-text">The plugin didn’t answer: {readError}<span class="hc-small">Trying again every 5 seconds.</span></span></div>
	{/if}
	{#if data && !data.connected}
		<div class="hc-notice bad"><span class="hc-notice-text">Zigbee2MQTT is not connected<span class="hc-small">Groups show as they were last known. Nothing here can be changed until the connection is back.</span></span></div>
	{/if}
	{#if error}<div class="hc-notice bad" role="alert"><span class="hc-notice-text">{error}</span></div>{/if}

	<div class="bar">
		<p class="hc-small lead">A group switches its members in one radio message, so they change together and at once. Each is a device in homeCore, for rooms, scenes and automations.</p>
		{#if admin}
			<form
				class="new"
				onsubmit={(e) => {
					e.preventDefault();
					void add();
				}}
			>
				<input class="hc-input" aria-label="New group's name" placeholder="New group's name" bind:value={newName} />
				<button class="hc-btn go" disabled={busy !== '' || !data?.connected}>{busy === 'add' ? 'Making' : 'New group'}</button>
			</form>
		{/if}
	</div>

	{#if !data}
		{#if !readError}<div class="hc-panel"><div class="hc-empty">Asking the plugin</div></div>{/if}
	{:else if !groups.length}
		<div class="hc-panel">
			<div class="hc-empty"><strong>No groups yet</strong><span>{admin ? 'Name one above, then add lights, plugs or covers to it.' : 'An admin makes groups here.'}</span></div>
		</div>
	{:else}
		<div class="cards">
			{#each groups as g (g.id)}
				<!-- The name is the button; a click anywhere on the card reaches it too. -->
				<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
				<div class={['card', g.kind, { picked: sel?.id === g.id, lit: g.now?.tone === 'on' }]} onclick={() => (picked = g.id)}>
					<div class="head">
						<span class="icon"><Kind kind={g.kind} /></span>
						<span class="who"><button class="name" aria-pressed={sel?.id === g.id}>{g.name}</button><span class="hc-small">{g.count}{g.dev?.room ? ` · ${g.dev.room}` : ''}</span></span>
						{#if g.dev && g.kind !== 'cover'}
							<input type="checkbox" class="hc-switch" aria-label="{g.name} on" checked={g.a.on === true} disabled={!g.dev.available} onclick={stop} onchange={(e) => send(g, { on: e.currentTarget.checked })} />
						{/if}
					</div>
					<div class="now">
						{#if g.now}
							<span class={['big', g.now.tone]}>{g.now.big}</span>{#if g.now.small}<span class="hc-small">{g.now.small}</span>{/if}
						{:else}
							<span class="big off">{g.members.length ? 'Not a device' : 'Empty'}</span><span class="hc-small">{g.members.length ? 'nothing in it can be switched' : 'add a member'}</span>
						{/if}
					</div>
					{#if g.dev && typeof g.a.brightness_pct === 'number'}
						<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
						<span class="use" onclick={stop}
							><input class="level" type="range" min="1" max="100" aria-label="Brightness of {g.name}" value={g.a.brightness_pct} style:--at="{g.a.on ? g.a.brightness_pct : 0}%" onchange={(e) => send(g, { brightness_pct: Number(e.currentTarget.value) })} /></span
						>
					{/if}
					<div class="foot">
						<span class="dots" aria-hidden="true">{#each g.members.slice(0, 6) as m (m.address)}<i class={{ on: m.now?.tone === 'on' }}><Kind kind={m.kind} size={14} /></i>{/each}</span>
						<span class="by">{g.controlled_by.length ? `Run by ${g.controlled_by.map((c) => c.name).join(', ')}` : ''}</span>
					</div>
				</div>
			{/each}
		</div>

		{#if sel}
			<section class="hc-panel detail">
				<div class="hc-panel-head">
					{#if renaming}
						<form
							class="new"
							onsubmit={(e) => {
								e.preventDefault();
								void rename();
							}}
						>
							<input class="hc-input" aria-label="Group's name" bind:value={renameTo} />
							<button class="hc-btn go" disabled={busy !== ''}>Save</button><button type="button" class="hc-btn quiet" onclick={() => (renaming = false)}>Cancel</button>
						</form>
					{:else}
						<h2>{sel.name}</h2>
						<span class="acts">
							{#if admin}<button
									class="hc-btn quiet small"
									onclick={() => {
										renameTo = sel.name;
										renaming = true;
									}}>Rename</button
								>{/if}
							{#if sel.device}<button class="hc-btn small" onclick={() => hc.ui.openDevice(sel.device.id)}>Open its device</button>{/if}
						</span>
					{/if}
				</div>
				{#if said}<p class="hc-small said" role="status">{said}</p>{/if}

				<div class="members">
					{#each sel.members as m (m.address)}
						<div class={['tile', m.kind, { lit: m.now?.tone === 'on' }]}>
							<span class="icon small"><Kind kind={m.kind} size={18} /></span>
							<span class="who"
								><button class="name" onclick={() => m.devices[0] && hc.ui.openDevice(m.devices[0].id)}>{m.name}</button><span class="hc-small"
									>{m.now ? [m.now.big, m.now.small].filter(Boolean).join(' · ') : (m.model ?? 'Not a homeCore device')}</span
								></span
							>
							{#if admin}<button class="hc-btn quiet small" disabled={busy !== '' || !data.connected} onclick={() => takeOut(m)}>Take out</button>{/if}
						</div>
					{/each}
					{#if admin}
						<div class="tile add">
							{#if canJoin.length}
								<select class="hc-select" aria-label="Device to add to {sel.name}" bind:value={joining}>
									<option value="">Add a member</option>
									{#each canJoin as c (c.address)}<option value={c.address}>{c.name}</option>{/each}
								</select>
								<button class="hc-btn" disabled={busy !== '' || !data.connected} onclick={join}>{busy === 'join' ? 'Adding' : 'Add'}</button>
							{:else}
								<span class="hc-small">Every light, plug, switch and cover is already in it.</span>
							{/if}
						</div>
					{/if}
				</div>

				<ul class="hc-list">
					<li class="hc-item">
						<span class="hc-item-body">Controlled by<span class="hc-small">Remotes bound to this group keep working when homeCore is down. Bind one from the remote's own page.</span></span>
						{#if sel.controlled_by.length}
							<span class="wire">
								{#each sel.controlled_by as c (c.address)}<span class="end"><Kind kind="remote" size={16} />{c.name}</span>{/each}
								<svg class="dash" viewBox="0 0 80 8" preserveAspectRatio="none" aria-hidden="true"><line x1="0" y1="4" x2="80" y2="4" /></svg>
								<span class="end"><Kind kind={sel.kind} size={16} />{sel.name}</span>
							</span>
						{:else}
							<span class="hc-small">Nothing yet</span>
						{/if}
					</li>
					<li class="hc-item">
						<span class="hc-item-body">Scenes stored in the members<span class="hc-small">Recalled by the group in one message.</span></span>
						<span class="scenes">
							{#each sel.scenes as sc (sc.id)}
								<span class="scene"
									><button class="hc-chip" disabled={busy !== '' || !admin || !data.connected} onclick={() => recall(sc)}>{sc.name}</button
									>{#if admin}<button class="x" aria-label="Remove the scene {sc.name}" disabled={busy !== ''} onclick={() => forget(sc)}>×</button>{/if}</span
								>
							{/each}
							{#if !sel.scenes.length}<span class="hc-small">None yet</span>{/if}
						</span>
					</li>
					{#if admin && sel.members.length}
						<li class="hc-item">
							<span class="hc-item-body">Save what it is set to now<span class="hc-small">Set the members as you want them, then save that as a scene.</span></span>
							<form
								class="new"
								onsubmit={(e) => {
									e.preventDefault();
									void saveScene();
								}}
							>
								<input class="hc-input" aria-label="Scene's name" placeholder="Scene's name" bind:value={sceneName} />
								<button class="hc-btn" disabled={busy !== '' || !data.connected}>{busy === 'save' ? 'Saving' : 'Save scene'}</button>
							</form>
						</li>
					{/if}
					{#if admin}
						<li class="hc-item">
							<span class="hc-item-body">Remove this group<span class="hc-small">Its members stay paired.</span></span>
							<button class="hc-btn small danger" disabled={busy !== '' || !data.connected} onclick={remove}>Remove group</button>
						</li>
					{/if}
				</ul>
			</section>
		{/if}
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
	.hc-item-body .hc-small {
		display: block;
	}
	.bar {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: var(--space-3);
	}
	.lead {
		flex: 1 1 320px;
		margin: 0;
	}
	.new {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
	}
	.new .hc-input {
		flex: 1 1 160px;
		min-width: 0;
	}
	.cards {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
		gap: var(--space-3);
	}
	.card,
	.tile {
		--tint: var(--accent);
		min-width: 0;
		border-radius: var(--r-l);
		border: 1px solid var(--line);
		background: var(--surface);
	}
	.card {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		padding: var(--space-4);
		box-shadow: var(--shadow);
		cursor: pointer;
		transition: border-color var(--quick);
	}
	.switch {
		--tint: var(--state-good);
	}
	.cover {
		--tint: var(--state-good);
	}
	.card:hover {
		border-color: var(--ink-muted);
	}
	.lit {
		border-color: color-mix(in srgb, var(--tint) 45%, var(--line));
		background: radial-gradient(120% 90% at 0% 0%, color-mix(in srgb, var(--tint) 14%, var(--surface)), var(--surface) 60%);
	}
	.card.picked {
		border-color: var(--tint);
		box-shadow: 0 0 0 1px var(--tint);
	}
	.head {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		min-width: 0;
	}
	.icon {
		display: flex;
		align-items: center;
		justify-content: center;
		flex: none;
		width: 40px;
		height: 40px;
		border-radius: var(--r-m);
		background: color-mix(in srgb, var(--tint) 16%, var(--surface));
		color: var(--tint);
	}
	.icon.small {
		width: 32px;
		height: 32px;
	}
	.who {
		flex: 1;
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
	.use {
		display: flex;
	}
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
		font-size: var(--text-small);
		color: var(--ink-muted);
	}
	.dots {
		display: inline-flex;
	}
	.dots i {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 26px;
		height: 26px;
		margin-right: -6px;
		border-radius: 50%;
		border: 2px solid var(--surface);
		background: var(--surface-2);
		color: var(--ink-muted);
	}
	.dots i.on {
		background: color-mix(in srgb, var(--tint) 24%, var(--surface));
		color: var(--tint);
	}
	.by {
		text-align: right;
		overflow-wrap: anywhere;
	}

	/* ---- the picked group ---- */
	.detail {
		overflow: hidden;
	}
	.acts,
	.scenes {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: var(--space-2);
	}
	.said {
		margin: 0;
		padding: var(--space-2) var(--space-4) 0;
	}
	.members {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
		gap: var(--space-3);
		padding: var(--space-4);
	}
	.tile {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		padding: var(--space-3);
	}
	.tile.add {
		border-style: dashed;
		background: none;
	}
	.tile.add .hc-select {
		flex: 1;
		min-width: 0;
	}
	.hc-list {
		border-top: 1px solid var(--line);
	}
	.hc-item {
		flex-wrap: wrap;
	}
	.hc-item-body {
		flex: 1 1 220px;
	}
	.wire {
		display: inline-flex;
		align-items: center;
		flex-wrap: wrap;
		gap: var(--space-2);
	}
	.end {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-1) var(--space-3);
		border-radius: var(--r-m);
		border: 1px solid var(--line);
		background: var(--surface-2);
		font-size: var(--text-note);
	}
	.dash {
		width: 64px;
		height: 8px;
	}
	.dash line {
		stroke: var(--state-good);
		stroke-width: 2;
		stroke-dasharray: 5 5;
		vector-effect: non-scaling-stroke;
		animation: flow 1.2s linear infinite;
	}
	@keyframes flow {
		to {
			stroke-dashoffset: -10;
		}
	}
	.scene {
		display: inline-flex;
		align-items: center;
	}
	.x {
		width: 24px;
		height: 24px;
		padding: 0;
		border: 0;
		border-radius: 50%;
		background: none;
		color: var(--ink-muted);
		font: inherit;
		cursor: pointer;
	}
	.x:hover {
		color: var(--state-bad-ink);
	}
	@media (max-width: 640px) {
		.cards,
		.members {
			grid-template-columns: 1fr;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.dash line {
			animation: none;
		}
	}
</style>
