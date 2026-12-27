// Runs Zigbee2MQTT so that it cannot outlive the plugin.
//
//   node launch-engine.js <zigbee2mqtt/index.js>
//
// Its stdin is a pipe from the plugin. When the plugin goes, however it goes
// (a SIGKILL included), the pipe closes and this stops Zigbee2MQTT, which
// would otherwise keep the adapter and make the next start fight an orphan
// for it. Zigbee2MQTT saves its network's state on SIGTERM.

import { createRequire } from "node:module";
import { dirname, join } from "node:path";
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
keepSecretsOffDisk(entry);
const loaded = (await import(pathToFileURL(entry).href)) as { start?: unknown; default?: { start?: unknown } };
// Run directly, Zigbee2MQTT's index.js starts itself; loaded from here it only
// hands back its start function.
const start = loaded.start ?? loaded.default?.start;
if (typeof start === "function") await (start as () => Promise<void>)();

/**
 * Zigbee2MQTT writes every setting it was given by environment variable into
 * configuration.yaml whenever it saves, and reads its settings back from that
 * file, which would put the page's token and the broker password on disk (and
 * in every backup). This leaves both out of what it writes and hands them to
 * it when it reads, so they exist in memory only, given again at each start.
 */
function keepSecretsOffDisk(entryFile: string): void {
  type Doc = { frontend?: Record<string, unknown>; mqtt?: Record<string, unknown> };
  type Yaml = { default?: { read?: (file: string) => unknown; writeIfChanged?: (file: string, content: unknown) => void } };
  const ours = (file: string): boolean => file.endsWith("configuration.yaml");
  try {
    const yaml = createRequire(entryFile)(join(dirname(entryFile), "dist", "util", "yaml.js")) as Yaml;
    const write = yaml.default?.writeIfChanged;
    const read = yaml.default?.read;
    if (!yaml.default || typeof write !== "function" || typeof read !== "function") throw new Error("it has no read and writeIfChanged");
    yaml.default.writeIfChanged = (file, content) => {
      if (!content || typeof content !== "object" || !ours(file)) return write(file, content);
      const c = content as Doc;
      const copy: Doc = { ...c, ...(c.frontend ? { frontend: { ...c.frontend } } : {}), ...(c.mqtt ? { mqtt: { ...c.mqtt } } : {}) };
      delete copy.frontend?.auth_token;
      delete copy.mqtt?.password;
      return write(file, copy);
    };
    yaml.default.read = (file) => {
      const got = read(file);
      if (!got || typeof got !== "object" || !ours(file)) return got;
      const doc = got as Doc;
      const token = process.env.ZIGBEE2MQTT_CONFIG_FRONTEND_AUTH_TOKEN;
      const password = process.env.ZIGBEE2MQTT_CONFIG_MQTT_PASSWORD;
      if (token) doc.frontend = { ...doc.frontend, auth_token: token };
      if (password) doc.mqtt = { ...doc.mqtt, password };
      return doc;
    };
  } catch (e) {
    // Said as an error so the plugin shows it: the secrets still work, but may be written.
    console.error(`error: homeCore could not keep the page token and broker password out of configuration.yaml (${e instanceof Error ? e.message : String(e)}); this Zigbee2MQTT reads and writes its settings in a way the plugin does not know`);
  }
}
