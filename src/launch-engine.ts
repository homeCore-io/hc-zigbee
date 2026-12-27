// Runs Zigbee2MQTT so that it cannot outlive the plugin.
//
//   node launch-engine.js <zigbee2mqtt/index.js>
//
// Its stdin is a pipe from the plugin. When the plugin goes, however it goes
// (a SIGKILL included), the pipe closes and this stops Zigbee2MQTT, which
// would otherwise keep the adapter and make the next start fight an orphan
// for it. Zigbee2MQTT saves its network's state on SIGTERM.

import { pathToFileURL } from "node:url";

const [entry] = process.argv.slice(2);
if (!entry) {
  console.error("usage: launch-engine <zigbee2mqtt/index.js>");
  process.exit(2);
}

process.stdin.on("end", () => {
  process.kill(process.pid, "SIGTERM");
  setTimeout(() => process.exit(0), 10_000).unref();
});
process.stdin.resume();

// As if it had been run directly.
// What it writes (the network key, its database, backups) is for this user only.
process.umask(0o077);
process.argv = [process.argv[0], entry];
const loaded = (await import(pathToFileURL(entry).href)) as { start?: unknown; default?: { start?: unknown } };
// Run directly, Zigbee2MQTT's index.js starts itself; loaded from here it only
// hands back its start function.
const start = loaded.start ?? loaded.default?.start;
if (typeof start === "function") await (start as () => Promise<void>)();
