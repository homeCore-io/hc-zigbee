<!-- A network Zigbee adapter, drawn: a small box with its antennas, its network
     socket and a light that says how it is. One drawing for every maker; the
     number of antennas follows the number of radios it has. -->
<script>
	let { state = 'idle', radios = 1, link = 'ethernet', size = 96 } = $props();
	const antennas = $derived(Math.max(1, Math.min(3, radios)));
	const xs = $derived(antennas === 1 ? [84] : antennas === 2 ? [70, 88] : [60, 76, 92]);
</script>

<svg class={['adapter', state]} width={size} height={size * 0.8} viewBox="0 0 120 96" fill="none" aria-hidden="true">
	{#each xs as x, i (x)}
		<g class="ant" style:--i={i}>
			<path d="M{x} 46V14" stroke="currentColor" stroke-width="3.500" stroke-linecap="round" />
			<circle cx={x} cy="12" r="3.200" fill="currentColor" />
			<path class="wave w1" d="M{x - 7} 8a10 10 0 0 1 14 0" />
			<path class="wave w2" d="M{x - 12} 3.500a17 17 0 0 1 24 0" />
		</g>
	{/each}
	<rect class="body" x="10" y="44" width="100" height="40" rx="9" />
	<rect class="shine" x="10" y="44" width="100" height="13" rx="9" />
	{#if link === 'wifi'}
		<path class="port" d="M24 70a8 8 0 0 1 12 0M27.500 73.500a3.500 3.500 0 0 1 5 0M30 77v.01" stroke-width="2" stroke-linecap="round" />
	{:else}
		<rect class="socket" x="20" y="60" width="20" height="16" rx="2.500" />
		<path class="port" d="M25 60v-3h10v3" stroke-width="2" />
	{/if}
	<circle class="led" cx="94" cy="68" r="4.500" />
	<path class="feet" d="M26 86v3M94 86v3" stroke-width="3" stroke-linecap="round" />
</svg>

<style>
	.adapter {
		color: var(--ink-2);
		flex: none;
	}
	.body {
		fill: var(--surface-2);
		stroke: var(--line-strong);
		stroke-width: 1.500;
	}
	.shine {
		fill: var(--tint);
		opacity: 0.5;
	}
	.socket {
		fill: var(--bg);
		stroke: var(--line-strong);
		stroke-width: 1.500;
	}
	.port,
	.feet {
		stroke: var(--ink-muted);
	}
	.led {
		fill: var(--track-off);
	}
	.wave {
		stroke: var(--accent);
		stroke-width: 2;
		stroke-linecap: round;
		opacity: 0;
	}
	.good .led {
		fill: var(--state-good);
		animation: led 2.400s ease-in-out infinite;
	}
	.bad .led {
		fill: var(--state-bad);
	}
	.good .wave,
	.scan .wave {
		animation: wave 2.400s ease-out infinite;
		animation-delay: calc(var(--i) * 0.300s);
	}
	.good .w2,
	.scan .w2 {
		animation-delay: calc(var(--i) * 0.300s + 0.400s);
	}
	.scan .led {
		fill: var(--accent);
		animation: led 1s ease-in-out infinite;
	}
	@keyframes wave {
		0% {
			opacity: 0;
		}
		30% {
			opacity: 0.9;
		}
		100% {
			opacity: 0;
		}
	}
	@keyframes led {
		50% {
			opacity: 0.35;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.wave,
		.led {
			animation: none !important;
		}
		.good .wave {
			opacity: 0.6;
		}
	}
</style>
