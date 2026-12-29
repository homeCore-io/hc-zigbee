<!-- Pairing as it happens, for the Overview and Devices pages: that it is open
     and for how long, that nothing has tried to join yet, and each device
     that did, step by step: found, being read, added, or what went wrong. -->
<script>
	import { ago, clock, pairRows } from './zigbee.js';

	let { status, now, admin = false, busy = false, onstop, onopen } = $props();
	const open = $derived(status?.pairing_open === true);
	const rows = $derived(pairRows(status, now));
	const left = $derived(open ? (status.pairing_ends ?? 0) - now : 0);
	const waited = $derived(open && status.pairing_opened ? Math.max(0, now - status.pairing_opened) : 0);
	const added = $derived(rows.filter((r) => r.step === 2).length);
	const STEPS = ['Found', 'Read', 'Added'];
</script>

{#if open || rows.length}
	<section class={['pairing', { open }]} role="status" aria-live="polite">
		<header>
			<span class={['beacon', { still: !open }]} aria-hidden="true"><i></i><i></i><i></i></span>
			<span class="head">
				{#if open}
					<strong>Pairing is open for {clock(left)}</strong>
					<span class="hc-small">Put the new device in pairing mode, usually by holding its button for 5 seconds, close to the adapter or a plugged-in Zigbee device.</span>
				{:else}
					<strong>Pairing is closed</strong>
					<span class="hc-small">{added ? `${added} ${added === 1 ? 'device was' : 'devices were'} added.` : 'No device was added.'} These stay here for a few minutes.</span>
				{/if}
			</span>
			{#if admin && open}<button class="hc-btn" disabled={busy} onclick={onstop}>Stop pairing</button>{/if}
			{#if admin && !open && onopen}<button class="hc-btn" disabled={busy} onclick={onopen}>Pair another</button>{/if}
		</header>

		{#if open && !rows.length}
			<p class="listening">
				<span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>
				<span
					><strong>Listening. No device has tried to join yet{waited > 5000 ? ` (${clock(waited)})` : ''}.</strong>
					{#if waited > 60_000}<span class="hc-small">If the device’s light stopped blinking, it left pairing mode: hold its button again. Some need a reset first (hold 10 seconds), or their install code.</span>{/if}</span
				>
			</p>
		{/if}

		{#if rows.length}
			<ul>
				{#each rows as r (r.address)}
					<li class={r.tone}>
						<span class="who">
							<strong>{r.what}</strong>
							<span class="hc-small">{r.name} · {ago(r.at, now)}</span>
						</span>
						<ol class="track" aria-label="How far it got">
							{#each STEPS as label, i (label)}
								<li class={[i < r.step || (i === r.step && r.tone === 'good') ? 'done' : i === r.step ? 'at' : '']}><i></i>{label}</li>
							{/each}
						</ol>
						<span class="words">{r.words}</span>
					</li>
				{/each}
			</ul>
		{/if}
	</section>
{/if}

<style>
	.pairing {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
		padding: var(--space-3) var(--space-4);
		border-radius: var(--r-l);
		border: 1px solid var(--line);
		background: var(--surface);
	}
	.pairing.open {
		border-color: var(--accent);
		background: color-mix(in srgb, var(--accent) 10%, var(--surface));
	}
	header {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: var(--space-3);
	}
	.head {
		display: flex;
		flex-direction: column;
		flex: 1 1 260px;
		min-width: 0;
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
	.beacon.still i {
		background: var(--ink-muted);
	}
	.beacon.still i + i {
		display: none;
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
	.listening {
		display: flex;
		align-items: flex-start;
		gap: var(--space-3);
		margin: 0;
		padding: var(--space-3);
		border-radius: var(--r-m);
		background: var(--surface);
	}
	.listening > span:last-child {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}
	.dots {
		display: flex;
		gap: 4px;
		padding-top: 7px;
	}
	.dots i {
		width: 6px;
		height: 6px;
		border-radius: 50%;
		background: var(--accent);
		animation: blink 1.2s ease-in-out infinite;
	}
	.dots i + i {
		animation-delay: 0.2s;
	}
	.dots i + i + i {
		animation-delay: 0.4s;
	}
	@keyframes blink {
		0%,
		100% {
			opacity: 0.25;
		}
		50% {
			opacity: 1;
		}
	}
	ul,
	ol {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	ul {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}
	ul > li {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		gap: var(--space-2) var(--space-4);
		align-items: center;
		padding: var(--space-3);
		border-radius: var(--r-m);
		background: var(--surface);
		border-left: 4px solid var(--tone, var(--accent));
	}
	ul > li.good {
		--tone: var(--state-good);
	}
	ul > li.warn {
		--tone: var(--state-on);
	}
	ul > li.bad {
		--tone: var(--state-bad);
	}
	ul > li.off {
		--tone: var(--ink-muted);
	}
	.who {
		display: flex;
		flex-direction: column;
		min-width: 0;
	}
	.words {
		grid-column: 1 / -1;
		font-size: 14px;
	}
	li.bad .words {
		color: var(--state-bad-ink);
	}
	.track {
		display: flex;
		gap: var(--space-3);
		font-size: 13px;
		font-weight: 600;
		color: var(--ink-muted);
	}
	.track li {
		display: flex;
		align-items: center;
		gap: 6px;
	}
	.track i {
		width: 10px;
		height: 10px;
		border-radius: 50%;
		border: 2px solid currentColor;
	}
	.track li.done {
		color: var(--state-good-ink);
	}
	.track li.done i {
		background: var(--state-good);
		border-color: var(--state-good);
	}
	.track li.at {
		color: var(--tone, var(--accent));
	}
	ul > li.now .track li.at i {
		animation: blink 1.2s ease-in-out infinite;
		background: currentColor;
	}
	ul > li.off .track {
		display: none;
	}
	@media (max-width: 560px) {
		ul > li {
			grid-template-columns: minmax(0, 1fr);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.beacon i + i,
		.dots i,
		ul > li.now .track li.at i {
			animation: none;
		}
	}
</style>
