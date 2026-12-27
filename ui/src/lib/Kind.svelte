<!-- A device kind's symbol, drawn in the color it is given. -->
<script>
	let { kind = 'sensor', size = 22 } = $props();
	// One 24 by 24 line drawing per kind; several kinds share one.
	const DRAWINGS = {
		light: 'M9 18h6M10 21h4M12 3a6 6 0 0 0-3.6 10.8c.6.5 1 1.2 1.1 2.2h5c.1-1 .5-1.7 1.1-2.200A6 6 0 0 0 12 3z',
		switch: 'M9 3v5M15 3v5M7 8h10v3a5 5 0 0 1-10 0zM12 16v5',
		temperature_sensor: 'M12 4a2 2 0 0 1 2 2v7.500a4 4 0 1 1-4 0V6a2 2 0 0 1 2-2zM12 10v7',
		contact_sensor: 'M6 21V4h12v17M4 21h16M14.5 12.500v.01',
		motion_sensor: 'M13 4.500a1.5 1.5 0 1 0 0 .01M9 21l2.5-6-2-3 1.5-4 3 2 2.5 1M11 8L8 9.5 7 13M13.5 15l1.5 6',
		water_sensor: 'M12 3c3 4 6 7 6 10.500a6 6 0 0 1-12 0C6 10 9 7 12 3z',
		smoke_sensor: 'M4 15h16M6 15a6 6 0 0 1 12 0M9 19v.01M12 19v.01M15 19v.01',
		cover: 'M4 4h16M6 4v14h12V4M6 9h12M6 13.500h12M12 18v3',
		lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
		remote: 'M8 3h8v18H8zM12 7.500v.01M12 12v.01M12 16.500v.01',
		thermostat: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 8v4l2.5 2.5',
		fan: 'M12 12c0-4 1-7 3.5-7s2.5 4-3.5 7zM12 12c4 0 7 1 7 3.500s-4 2.5-7-3.500zM12 12c0 4-1 7-3.5 7S6 15 12 12zM12 12c-4 0-7-1-7-3.500S9 6 12 12z',
		router: 'M12 20v.01M8.5 16.500a5 5 0 0 1 7 0M5.5 13.500a9 9 0 0 1 13 0M2.5 10.500a13 13 0 0 1 19 0',
		sensor: 'M12 12v.01M8.5 8.500a5 5 0 0 0 0 7M15.5 8.500a5 5 0 0 1 0 7M5.5 5.500a9 9 0 0 0 0 13M18.5 5.500a9 9 0 0 1 0 13'
	};
	const d = $derived(DRAWINGS[kind === 'occupancy_sensor' ? 'motion_sensor' : kind] ?? DRAWINGS.sensor);
</script>

<svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path {d} /></svg>
