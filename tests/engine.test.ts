import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.js";
import { portFree, Engine, adapterPort, engineEnv, engineVersion, firstConfig, linkSecrets, logLine, type EngineSettings } from "../src/engine.js";
import { Z2mLink } from "../src/link.js";

const here = dirname(fileURLToPath(import.meta.url));
const ENGINE = join(here, "..", "standin", "engine");
const settings = (over: Partial<EngineSettings> = {}): EngineSettings => ({
  engineDir: ENGINE, dataDir: "/data/z", broker: { host: "10.0.0.2", port: 1883, user: "plugin.zigbee", password: "s3cret" }, baseTopic: "zigbee2mqtt",
  adapter: "tcp://192.168.1.50:6638", adapterType: "ember", port: 41234, token: "t0k3n-secret", ...over,
});

describe("the adapter's address", () => {
  it("takes a bare host and port as a network adapter", () => {
    expect(adapterPort("192.168.1.50:6638")).toBe("tcp://192.168.1.50:6638");
    expect(adapterPort(" tcp://dongle.lan:6638 ")).toBe("tcp://dongle.lan:6638");
    expect(adapterPort("mdns://slzb-06")).toBe("mdns://slzb-06");
    expect(adapterPort("/dev/ttyUSB0")).toBe("/dev/ttyUSB0");
    expect(adapterPort("")).toBe("");
  });
  it("refuses what is not one, saying what is", () => {
    expect(() => adapterPort("http://192.168.1.50")).toThrow(/tcp:\/\/host:port/);
    expect(() => adapterPort("the dongle")).toThrow(/192\.168\.1\.50:6638/);
  });
  it("is read from the plugin's config", () => {
    const c = parseConfig('[zigbee]\nmode = "builtin"\nadapter = "192.168.1.50:6638"\nadapter_type = "ember"\n', "/x/config.toml");
    expect(c.zigbee).toMatchObject({ mode: "builtin", adapter: "tcp://192.168.1.50:6638", adapterType: "ember" });
    expect(() => parseConfig('[zigbee]\nadapter_type = "magic"\n', "/x/config.toml")).toThrow(/adapter_type must be one of/);
  });
});

describe("what Zigbee2MQTT is started with", () => {
  it("writes a first configuration for a new network, without the secrets", () => {
    const text = firstConfig(settings());
    expect(text).toContain('server: "mqtt://10.0.0.2:1883"');
    expect(text).toContain('port: "tcp://192.168.1.50:6638"');
    expect(text).toContain("adapter: ember");
    expect(text).toContain("network_key: GENERATE");
    expect(text).not.toContain("disable_ui_serving");
    expect(text).toMatch(/availability:\n  enabled: true/);
    expect(text).not.toContain("s3cret");
    expect(text).not.toContain("t0k3n-secret");
    expect(firstConfig(settings({ adapterType: "auto" }))).not.toContain("adapter:");
  });
  it("gives what the plugin owns as overrides on every start", () => {
    const env = engineEnv(settings());
    expect(env).toMatchObject({
      ZIGBEE2MQTT_DATA: "/data/z", Z2M_ONBOARD_NO_SERVER: "1",
      ZIGBEE2MQTT_CONFIG_MQTT_SERVER: "mqtt://10.0.0.2:1883", ZIGBEE2MQTT_CONFIG_MQTT_USER: "plugin.zigbee", ZIGBEE2MQTT_CONFIG_MQTT_PASSWORD: "s3cret",
      ZIGBEE2MQTT_CONFIG_SERIAL_PORT: "tcp://192.168.1.50:6638", ZIGBEE2MQTT_CONFIG_SERIAL_ADAPTER: "ember",
      ZIGBEE2MQTT_CONFIG_FRONTEND_HOST: "127.0.0.1", ZIGBEE2MQTT_CONFIG_FRONTEND_PORT: "41234", ZIGBEE2MQTT_CONFIG_FRONTEND_AUTH_TOKEN: "t0k3n-secret", ZIGBEE2MQTT_CONFIG_FRONTEND_DISABLE_UI_SERVING: "false",
    });
    expect(engineEnv(settings({ adapterType: "auto" })).ZIGBEE2MQTT_CONFIG_SERIAL_ADAPTER).toBeUndefined();
    expect(engineEnv(settings({ open: true })).ZIGBEE2MQTT_CONFIG_FRONTEND_HOST).toBe("0.0.0.0");
  });
  it("reads a line of its log", () => {
    expect(logLine("[2026-12-27 10:00:00] error: \tz2m: Error while starting zigbee-herdsman")).toEqual({ level: "error", text: "z2m: Error while starting zigbee-herdsman" });
    expect(logLine("[2026-12-27 10:00:00] warning: \tzh:ember: slow")).toEqual({ level: "warn", text: "zh:ember: slow" });
    expect(logLine("[2026-12-27 12:04:33] \u001b[31merror\u001b[39m: \tzh:adapter:transport: TCP socket error")).toEqual({ level: "error", text: "zh:adapter:transport: TCP socket error" });
    expect(logLine("something else")).toEqual({ level: "info", text: "something else" });
  });
  it("knows the engine's version", () => {
    expect(engineVersion(ENGINE)).toBe("2.14.4");
    expect(engineVersion("/nowhere")).toBeNull();
  });
});

describe("running it", () => {
  const dirs: string[] = [];
  const engines: Engine[] = [];
  afterEach(async () => {
    await Promise.all(engines.splice(0).map((e) => e.stop()));
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const scratch = () => {
    const d = mkdtempSync(join(tmpdir(), "hc-zigbee-engine-"));
    dirs.push(d);
    return d;
  };

  it("keeps one token across starts", async () => {
    const d = scratch();
    const first = await linkSecrets(d);
    expect(first.port).toBeGreaterThan(1024);
    expect(first.token).toHaveLength(48);
    expect((await linkSecrets(d)).token).toBe(first.token);
  });

  it("starts the engine, is reached on its port with its token, and stops it", async () => {
    const d = scratch();
    const { port, token } = await linkSecrets(d);
    const said: string[] = [];
    const engine = new Engine(settings({ dataDir: join(d, "zigbee2mqtt"), port, token }), (_l, m) => said.push(m), () => {});
    engines.push(engine);
    engine.start();
    expect(readFileSync(join(d, "zigbee2mqtt", "configuration.yaml"), "utf8")).toContain("network_key: GENERATE");
    const devices = await new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`not reached: ${said.join(" | ")}`)), 15_000);
      const link = new Z2mLink(`ws://127.0.0.1:${port}/api`, token, () => {}, {
        onUp: () => engine.reached(),
        onDown: () => {},
        onMessage: (topic, payload) => {
          if (topic !== "bridge/devices") return;
          clearTimeout(timer);
          link.close();
          resolve(payload);
        },
      });
      link.connect();
    });
    expect(Array.isArray(devices)).toBe(true);
    expect(engine.state).toBe("running");
    expect(said.some((m) => m.includes("Zigbee2MQTT: z2m: Zigbee2MQTT started!"))).toBe(true);
    await engine.stop();
    expect(engine.state).toBe("stopped");
  }, 20_000);

  it("says why when the adapter cannot be opened, and tries again", async () => {
    const d = scratch();
    const said: { level: string; message: string }[] = [];
    const engine = new Engine(settings({ dataDir: join(d, "zigbee2mqtt"), adapter: "tcp://refused:6638", port: 1, token: "t" }), (level, message) => said.push({ level, message }), () => {});
    engines.push(engine);
    engine.start();
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("it never failed")), 10_000);
      const poll = setInterval(() => {
        if (engine.state !== "failing") return;
        clearTimeout(timer);
        clearInterval(poll);
        resolve();
      }, 50);
    });
    expect(engine.why).toContain("exited with code 1");
    expect(engine.why).toContain("Error while opening socket to tcp://refused:6638");
    expect(said.some((s) => s.level === "warn" && /starting it again in 2 s/.test(s.message))).toBe(true);
  }, 15_000);
});

describe("a copy of the plugin", () => {
  it("speaks under its own topics, in the first file and at every start", () => {
    const s = settings({ baseTopic: "zigbee2mqtt-2" });
    expect(firstConfig(s)).toContain("base_topic: zigbee2mqtt-2");
    expect(engineEnv(s).ZIGBEE2MQTT_CONFIG_MQTT_BASE_TOPIC).toBe("zigbee2mqtt-2");
    expect(engineEnv(settings()).ZIGBEE2MQTT_CONFIG_MQTT_BASE_TOPIC).toBe("zigbee2mqtt");
  });

  it("sees a page port another program holds", async () => {
    const { createServer } = await import("node:net");
    const srv = createServer();
    const port = await new Promise<number>((r) => srv.listen(0, "0.0.0.0", () => r((srv.address() as { port: number }).port)));
    expect(await portFree(port)).toBe(false);
    await new Promise((r) => srv.close(r));
    expect(await portFree(port)).toBe(true);
  });
});
