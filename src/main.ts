#!/usr/bin/env node
// hc-zigbee: homeCore starts it as `node out/main.js <config.toml>`.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "./config.js";
import { ZigbeePlugin } from "./plugin.js";

const configPath = process.argv[2];
if (!configPath) {
  console.error("usage: hc-zigbee <config.toml>");
  process.exit(2);
}

const pkg = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "package.json"), "utf8")) as { version: string };

let config;
try {
  config = loadConfig(configPath);
} catch (e) {
  console.error(`hc-zigbee: ${configPath}: ${(e as Error).message}`);
  process.exit(1);
}

new ZigbeePlugin(config, pkg.version).start();
