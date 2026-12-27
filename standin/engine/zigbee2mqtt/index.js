// A stand-in for the Zigbee2MQTT engine, in the engine's layout: the plugin
// starts zigbee2mqtt/index.js with ZIGBEE2MQTT_DATA and the ZIGBEE2MQTT_CONFIG_
// overrides, as it does the real one. It answers like the stand-in
// (../../standin.mjs) on the port and token it is given.
//
// Like the real index.js, it starts itself only when run directly and
// otherwise hands back `start`. An adapter address with "refused" in it fails
// the way a missing adapter does: a complaint, then exit 1.
const { existsSync } = require("node:fs");
const { join } = require("node:path");

async function start() {
  const stamp = () => `[${new Date().toISOString().replace("T", " ").slice(0, 19)}]`;
  const data = process.env.ZIGBEE2MQTT_DATA;
  if (!data || !existsSync(join(data, "configuration.yaml"))) {
    console.log(`${stamp()} error: \tz2m: No configuration.yaml in ${data}`);
    process.exit(1);
  }
  const port = process.env.ZIGBEE2MQTT_CONFIG_SERIAL_PORT ?? "";
  console.log(`${stamp()} info: \tz2m: Starting Zigbee2MQTT version 2.14.4 (stand-in)`);
  if (port.includes("refused")) {
    console.log(`${stamp()} error: \tz2m: Error while starting zigbee-herdsman: Error while opening socket to ${port}`);
    process.exit(1);
  }
  const { startStandin } = await import("../../standin.mjs");
  const s = await startStandin({
    port: Number(process.env.ZIGBEE2MQTT_CONFIG_FRONTEND_PORT),
    token: process.env.ZIGBEE2MQTT_CONFIG_FRONTEND_AUTH_TOKEN ?? "",
    availability: true,
  });
  console.log(`${stamp()} info: \tz2m: Zigbee2MQTT started!`);
  process.on("SIGTERM", async () => {
    console.log(`${stamp()} info: \tz2m: Stopping Zigbee2MQTT...`);
    await s.close?.();
    process.exit(0);
  });
}

if (require.main === module) start();
else module.exports = { start };
