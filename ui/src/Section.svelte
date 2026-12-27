<svelte:options customElement={{ tag: 'hc-zigbee-section', props: { host: { type: 'Object' }, deviceId: { type: 'String', attribute: 'device-id' } } }} />

<!-- The Zigbee part of a device's own page, under the app's controls: its
     radio and place on the network, the options its model offers, what it
     works with directly, how often it reports, and its upkeep. -->
<script>
	import { adopt, ago, band, bars, failed, pathWords, reportWords, span, spark } from './lib/zigbee.js';

	let { host: hc, deviceId } = $props();
	const me = $host();
	$effect(() => adopt(me, hc));
	const admin = $derived(!!(hc?.me.isAdmin || hc?.me.can('plugins:write')));

	let d = $state(null);
	let readError = $state('');
	let now = $state(Date.now());
	async function read() {
		const r = await hc.query('device', { id: deviceId });
		readError = failed(r);
		if (!readError) d = r.data;
	}
	$effect(() => {
		if (!hc || !deviceId) return;
		void read();
		const t = setInterval(() => {
			now = Date.now();
			void read();
		}, 5000);
		return () => clearInterval(t);
	});

	// Its signal over the last day.
	let signal = $state([]);
	$effect(() => {
		if (!hc || !deviceId) return;
		void hc.devices.history(deviceId, 'link_quality', { from: new Date(Date.now() - 86400000).toISOString(), limit: 400 }).then((r) => {
			// Without it the figure still shows; the line is only extra.
			if (r.ok) signal = r.data;
		});
	});
	const line = $derived(spark(d?.link_quality == null ? signal : [...signal, { at: new Date(now).toISOString(), value: d.link_quality }], 240, 32));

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
		else said = typeof done === 'function' ? done(r.data) : done;
		void read();
		return !why;
	}
	const asleep = $derived(d?.battery_pct != null ? ' Press its button first so it is awake.' : '');

	// ---- options ----
	const shown = (o) => o.value ?? '';
	const setOption = (o, value) => run(`option ${o.key}`, 'set_device_options', { address: d.address, options: { [o.key]: value } }, (data) => (data?.restart_required ? `${o.label} is saved. It takes effect after Zigbee2MQTT restarts.` : `${o.label} is saved.`));
	function typed(o, e) {
		const text = e.currentTarget.value.trim();
		if (o.kind !== 'number') return void setOption(o, text);
		const v = Number(text);
		if (text === '' || !Number.isFinite(v)) return void (error = `${o.label} needs a number.`);
		void setOption(o, v);
	}

	// ---- works directly with ----
	let target = $state('');
	const targets = $derived(d ? [...d.bind_to.devices.map((x) => ({ value: x.address, label: x.name })), ...d.bind_to.groups.map((g) => ({ value: g, label: `Group: ${g}` }))] : []);
	async function bind() {
		const t = targets.find((x) => x.value === target);
		if (!t) return void (error = 'Choose what it should work with first.');
		if (await run('bind', 'bind', { from: d.address, to: t.value }, (data) => (data?.failed?.length ? `Bound to ${t.label}, except ${data.failed.join(', ')}.` : `${d.name} now works ${t.label} directly.`))) target = '';
	}
	const unbind = (b) => run(`unbind ${b.from} ${b.to}`, 'unbind', { from: b.from, to: b.to, clusters: b.clusters, from_endpoint: b.from_endpoint }, `${b.from_name} no longer works ${b.to_name} directly.`);

	// ---- reporting ----
	let editing = $state('');
	let form = $state({ min: 0, max: 3600, change: 0 });
	const keyOf = (r) => `${r.endpoint} ${r.cluster} ${r.attribute}`;
	function edit(r) {
		editing = keyOf(r);
		form = { min: r.min, max: r.max, change: r.change ?? 0 };
	}
	async function saveReporting(r) {
		if (await run('report', 'set_reporting', { address: d.address, endpoint: r.endpoint, cluster: r.cluster, attribute: r.attribute, min: Number(form.min), max: Number(form.max), change: Number(form.change) }, `${r.label} reporting is saved.`)) editing = '';
	}

	// ---- firmware ----
	const fw = $derived(d?.firmware_update ?? null);
	async function update() {
		const ok = await hc.ui.confirm({
			title: `Update ${d.name}'s firmware?`,
			body: 'It takes from ten minutes to over an hour. The device may not answer while it runs, and must keep its power. Progress shows here.',
			go: 'Update'
		});
		if (ok) await run('update', 'update_firmware', { address: d.address }, `The update of ${d.name} has started.`);
	}

	// ---- upkeep ----
	async function remove(force) {
		const ok = await hc.ui.confirm({
			title: `Remove ${d.name} from the Zigbee network?`,
			body: force ? 'It is removed from Zigbee2MQTT without being told to leave. If it is only out of reach it may try to rejoin.' : 'The device is told to leave, and has to be paired again to come back.',
			lost: ['Its homeCore device and history', 'Its bindings and its place in groups'],
			go: 'Remove',
			danger: true
		});
		if (ok) await run('remove', 'remove_device', { address: d.address, force }, `${d.name} is removed.`);
	}
</script>

{#if d?.group}
	<section class="zb">
		<h3 class="hc-section-title">Zigbee group</h3>
		<p class="hc-small">
			{d.group.members.length ? `Switches ${d.group.members.join(', ')} in one radio message, so they change together.` : 'Nothing is in this group.'}
		</p>
		<div><button class="hc-btn small" onclick={() => hc.ui.navigate(`/settings/plugins/${encodeURIComponent(hc.pluginId)}?tab=groups`)}>Manage the group</button></div>
	</section>
{:else if d || readError}
	<section class="zb">
		<h3 class="hc-section-title">Zigbee</h3>
		{#if readError && !d}
			<div class="hc-notice bad" role="alert"><span class="hc-notice-text">The plugin didn’t answer about this device: {readError}<span class="hc-small">Trying again every 5 seconds.</span></span></div>
		{/if}
		{#if d}
			{#if !d.connected}
				<div class="hc-notice bad"><span class="hc-notice-text">Zigbee2MQTT is not connected<span class="hc-small">This shows the device as it was last known. Nothing here can be changed until the connection is back.</span></span></div>
			{/if}

			<div class="radio">
				<div class="fig">
					<span class="hc-eyebrow">Signal</span>
					<span class="val"
						><span class="sbars" aria-hidden="true">{#each [1, 2, 3, 4] as i (i)}<i class={[band(d.link_quality), { lit: i <= bars(d.link_quality) }]}></i>{/each}</span>{d.link_quality ?? 'Not measured'}{#if d.link_quality != null}<span class="hc-small"> of 255</span>{/if}</span
					>
					{#if line.line}<svg class={['spark', band(d.link_quality)]} viewBox="0 0 240 32" preserveAspectRatio="none" aria-hidden="true"><path class="area" d={line.fill} /><path class="stroke" d={line.line} /></svg><span class="hc-small">Last 24 hours</span>{/if}
				</div>
				<dl class="hc-kv">
					<div><dt>Reaches the network</dt><dd>{pathWords(d)}</dd></div>
					<div><dt>Role</dt><dd>{d.role === 'Router' ? 'Router: passes messages on for others' : 'End device'}{d.power_source ? ` · ${d.power_source}` : ''}</dd></div>
					<div><dt>Last heard</dt><dd class={{ low: d.answering === false }}>{d.answering === false ? 'Not answering' : d.heard_at ? ago(d.heard_at, now) : 'Not since the plugin started'}</dd></div>
					<div><dt>Model</dt><dd>{[d.vendor, d.model].filter(Boolean).join(' ') || 'Not known'}</dd></div>
					{#if d.firmware}<div><dt>Firmware</dt><dd>{d.firmware}{d.firmware_date ? ` (${d.firmware_date})` : ''}</dd></div>{/if}
				</dl>
			</div>

			{#if error}<div class="hc-notice bad" role="alert"><span class="hc-notice-text">{error}</span></div>{/if}
			{#if said}<p class="hc-small said" role="status">{said}</p>{/if}

			{#if fw}
				<h4 class="hc-eyebrow">Firmware</h4>
				<ul class="hc-list">
					<li class="hc-item">
						<span class="hc-item-body"
							>{fw.state === 'updating' ? 'Updating now' : fw.state === 'available' ? 'An update is ready' : 'No update known'}<span class="hc-small"
								>{fw.state === 'updating'
									? `${fw.progress != null ? `${Math.round(fw.progress)}% sent` : 'Starting'}${fw.remaining_s != null ? `, about ${span(fw.remaining_s)} left` : ''}. Leave it powered.`
									: fw.state === 'available'
										? `It runs ${d.firmware ?? 'older firmware'}; newer firmware is published for it.`
										: `It runs ${d.firmware ?? 'firmware of an unknown version'}. Checking asks its maker's list.${asleep}`}</span
							>
							{#if fw.state === 'updating'}<span class="bar" role="progressbar" aria-label="Firmware sent" aria-valuemin="0" aria-valuemax="100" aria-valuenow={Math.round(fw.progress ?? 0)}><i style:width="{fw.progress ?? 0}%"></i></span>{/if}
						</span>
						{#if admin && fw.state !== 'updating'}
							<span class="acts">
								<button class="hc-btn small" disabled={busy !== '' || !d.connected} onclick={() => run('check', 'check_firmware', { address: d.address }, (data) => (data?.update_available ? `Newer firmware is ready for ${d.name}.` : `${d.name} has the newest firmware.`))}
									>{busy === 'check' ? 'Checking' : 'Check'}</button
								>
								{#if fw.state === 'available'}<button class="hc-btn small go" disabled={busy !== '' || !d.connected} onclick={update}>Update</button>{/if}
							</span>
						{/if}
					</li>
				</ul>
			{/if}

			{#if d.options.length}
				<h4 class="hc-eyebrow">Options</h4>
				<ul class="hc-list">
					{#each d.options as o (o.key)}
						<li class="hc-item opt">
							<span class="hc-item-body">{o.label}{#if o.description}<span class="hc-small">{o.description}</span>{/if}</span>
							{#if o.kind === 'toggle'}
								<!-- Three choices, not a switch: one left alone follows the model's default, which may be on. -->
								<select class="hc-select" aria-label={o.label} value={o.value == null ? '' : o.value === o.on ? 'on' : 'off'} disabled={!admin || !d.connected || busy !== ''} onchange={(e) => setOption(o, e.currentTarget.value === 'on' ? o.on : o.off)}>
									{#if o.value == null}<option value="">Model’s default</option>{/if}
									<option value="on">On</option>
									<option value="off">Off</option>
								</select>
							{:else if o.kind === 'choice'}
								<select class="hc-select" aria-label={o.label} value={shown(o)} disabled={!admin || !d.connected || busy !== ''} onchange={(e) => setOption(o, e.currentTarget.value)}>
									{#if o.value == null}<option value="">Model’s default</option>{/if}
									{#each o.choices as c (c)}<option value={c}>{c.replaceAll('_', ' ')}</option>{/each}
								</select>
							{:else}
								<span class="num"
									><input
										class="hc-input"
										aria-label={o.label}
										inputmode={o.kind === 'number' ? 'decimal' : undefined}
										placeholder="Default"
										value={shown(o)}
										disabled={!admin || !d.connected || busy !== ''}
										onchange={(e) => typed(o, e)}
									/>{#if o.unit}<span class="hc-small">{o.unit}</span>{/if}</span
								>
							{/if}
						</li>
					{/each}
				</ul>
				{#if d.options_skipped}<p class="hc-small">{d.options_skipped === 1 ? 'One more option is' : `${d.options_skipped} more options are`} set in Zigbee2MQTT itself: this page has no form for that kind yet.</p>{/if}
				{#if d.restart_required}<p class="hc-small">Zigbee2MQTT has settings that take effect after it restarts. Restart it from the plugin's Overview.</p>{/if}
			{/if}

			{#if d.bindings.length || d.can_bind.length}
				<h4 class="hc-eyebrow">Works directly with</h4>
				<p class="hc-small">These keep working when homeCore or Zigbee2MQTT is down.</p>
				{#if d.bindings.length}
					<ul class="hc-list">
						{#each d.bindings as b (b.from + b.from_endpoint + b.to_kind + b.to)}
							<li class="hc-item">
								<span class="hc-item-body">{b.from_name} <span aria-hidden="true">→</span><span class="sr">controls</span> {b.to_kind === 'group' ? `the group ${b.to_name}` : b.to_name}<span class="hc-small">{b.what}</span></span>
								{#if admin}<button class="hc-btn quiet small" disabled={busy !== '' || !d.connected} onclick={() => unbind(b)}>Remove</button>{/if}
							</li>
						{/each}
					</ul>
				{/if}
				{#if admin && d.can_bind.length}
					<div class="add">
						<select class="hc-select" aria-label="What it should work with" bind:value={target}>
							<option value="">Choose a device or group</option>
							{#each targets as t (t.value)}<option value={t.value}>{t.label}</option>{/each}
						</select>
						<button class="hc-btn" disabled={busy !== '' || !d.connected} onclick={bind}>{busy === 'bind' ? 'Binding' : 'Add'}</button>
					</div>
					{#if asleep}<p class="hc-small">{asleep.trim()}</p>{/if}
				{/if}
			{/if}

			{#if d.reporting.length}
				<h4 class="hc-eyebrow">Reporting</h4>
				<ul class="hc-list">
					{#each d.reporting as r (keyOf(r))}
						<li class="hc-item rep">
							<span class="hc-item-body">{r.label}<span class="hc-small">{reportWords(r)}</span></span>
							{#if admin && editing !== keyOf(r)}<button class="hc-btn quiet small" disabled={busy !== '' || !d.connected} onclick={() => edit(r)}>Edit</button>{/if}
							{#if editing === keyOf(r)}
								<form
									class="times"
									onsubmit={(e) => {
										e.preventDefault();
										void saveReporting(r);
									}}
								>
									<label class="hc-field"><span>No more than every (s)</span><input class="hc-input" inputmode="numeric" bind:value={form.min} /></label>
									<label class="hc-field"><span>At least every (s)</span><input class="hc-input" inputmode="numeric" bind:value={form.max} /></label>
									<label class="hc-field"><span>When it changes by</span><input class="hc-input" inputmode="decimal" bind:value={form.change} /></label>
									<span class="acts"><button class="hc-btn go" disabled={busy !== ''}>{busy === 'report' ? 'Saving' : 'Save'}</button><button type="button" class="hc-btn quiet" onclick={() => (editing = '')}>Cancel</button></span>
									<span class="hc-small">The change is in the device's own scale, as Zigbee2MQTT set it.{asleep}</span>
								</form>
							{/if}
						</li>
					{/each}
				</ul>
			{/if}

			{#if admin}
				<h4 class="hc-eyebrow">Upkeep</h4>
				<ul class="hc-list">
					<li class="hc-item">
						<span class="hc-item-body">Read the device again<span class="hc-small">Asks it what it is and what it can do. Use after a firmware update.{asleep}</span></span>
						<button class="hc-btn small" disabled={busy !== '' || !d.connected} onclick={() => run('read', 'read_device_again', { address: d.address }, `${d.name} was read again.`)}>{busy === 'read' ? 'Reading' : 'Read again'}</button>
					</li>
					<li class="hc-item">
						<span class="hc-item-body">Set it up again<span class="hc-small">Sends its reporting setup again.{asleep}</span></span>
						<button class="hc-btn small" disabled={busy !== '' || !d.connected} onclick={() => run('setup', 'set_up_device', { address: d.address }, `${d.name} was set up again.`)}>{busy === 'setup' ? 'Setting up' : 'Set up again'}</button>
					</li>
					<li class="hc-item">
						<span class="hc-item-body">Remove from the Zigbee network<span class="hc-small">The device is told to leave. Its homeCore device and history go too.</span></span>
						<span class="acts">
							<button class="hc-btn small danger" disabled={busy !== '' || !d.connected} onclick={() => remove(false)}>Remove</button>
							{#if d.answering === false}<button class="hc-btn small quiet danger" disabled={busy !== '' || !d.connected} onclick={() => remove(true)}>Remove though it does not answer</button>{/if}
						</span>
					</li>
				</ul>
			{/if}

			<details>
				<summary>For experts</summary>
				<dl class="hc-kv">
					<div><dt>Zigbee address</dt><dd class="mono">{d.address}</dd></div>
					{#each d.endpoints as e (e.endpoint)}
						<div><dt>Endpoint {e.endpoint}</dt><dd>{e.input.length ? `Takes ${e.input.join(', ')}` : 'Takes nothing'}{e.output.length ? `. Sends ${e.output.join(', ')}` : ''}</dd></div>
					{/each}
				</dl>
				<p class="hc-small">What Zigbee2MQTT last published for it:</p>
				<pre class="mono">{JSON.stringify(d.raw, null, 1)}</pre>
			</details>
		{/if}
	</section>
{/if}

<style>
	.zb {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
		min-width: 0;
	}
	h3,
	h4 {
		margin: 0;
	}
	h4 {
		margin-top: var(--space-2);
	}
	.hc-notice-text .hc-small,
	.hc-item-body .hc-small {
		display: block;
	}
	.radio {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
		padding: var(--space-4);
		border-radius: var(--r-l);
		border: 1px solid var(--line);
		background: var(--surface);
	}
	.hc-kv {
		padding: 0;
	}
	.hc-kv > div {
		display: contents;
	}
	.fig {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}
	.val {
		display: flex;
		align-items: baseline;
		gap: var(--space-2);
		font-size: 20px;
		font-weight: 700;
		font-variant-numeric: tabular-nums;
	}
	.sbars {
		display: inline-flex;
		align-self: center;
		gap: 2px;
	}
	.sbars i {
		width: 5px;
		height: 14px;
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
	.spark {
		--tint: var(--state-good);
		display: block;
		width: 100%;
		height: 32px;
	}
	.spark.fair {
		--tint: var(--accent);
	}
	.spark.weak {
		--tint: var(--state-bad);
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
	.bar {
		display: block;
		height: 8px;
		margin-top: var(--space-2);
		border-radius: var(--r-pill);
		background: var(--track-off);
		overflow: hidden;
	}
	.bar i {
		display: block;
		height: 100%;
		border-radius: var(--r-pill);
		background: var(--accent);
		transition: width 1s linear;
	}
	.low {
		color: var(--state-bad-ink);
		font-weight: 600;
	}
	.said {
		margin: 0;
		color: var(--state-good-ink, var(--ink-2));
	}
	.hc-item {
		flex-wrap: wrap;
	}
	.hc-item-body {
		flex: 1 1 200px;
	}
	.opt .hc-select,
	.num {
		flex: 0 1 150px;
	}
	.num {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
	}
	.num .hc-input {
		min-width: 0;
		width: 100%;
	}
	.add,
	.acts {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
	}
	.add .hc-select {
		flex: 1 1 180px;
		min-width: 0;
	}
	.times {
		display: flex;
		flex-wrap: wrap;
		align-items: flex-end;
		gap: var(--space-2);
		flex-basis: 100%;
	}
	.times .hc-field {
		flex: 1 1 110px;
	}
	.times .hc-small {
		flex-basis: 100%;
	}
	summary {
		cursor: pointer;
		font-weight: 600;
	}
	.mono {
		font-family: var(--font-num);
		font-size: var(--text-small);
		overflow-wrap: anywhere;
	}
	pre.mono {
		margin: 0;
		padding: var(--space-3);
		border-radius: var(--r-m);
		background: var(--surface-2);
		white-space: pre-wrap;
	}
	.sr {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
	}
</style>
