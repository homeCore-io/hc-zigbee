import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { optionsFor, settingsOf } from "../src/z2msettings.js";

const info = JSON.parse(readFileSync(new URL("../standin/capture.json", import.meta.url), "utf8"))["bridge/info"];
const { sections, skipped } = settingsOf(info.config_schema, info.config);
const field = (path: string) => sections.flatMap((s) => s.fields).find((f) => f.path === path);

describe("Zigbee2MQTT's settings as a form", () => {
  it("groups a real Zigbee2MQTT's settings", () => {
    expect(sections.map((s) => s.id)).toEqual(["adapter", "network", "availability", "devices", "updates", "logging", "broker", "health", "homeassistant", "page", "other"]);
    expect(sections.at(-1)!.fields.map((f) => f.path)).toEqual(["advanced.enable_external_js"]);
    expect(sections.find((s) => s.id === "network")!.fields.map((f) => f.path)).toEqual(["advanced.channel"]);
  });

  it("reads each kind of setting with what it is set to", () => {
    expect(field("advanced.channel")).toMatchObject({ kind: "number", min: 11, max: 26, value: 11, restart: true, nullable: false });
    expect(field("advanced.log_level")).toMatchObject({ kind: "choice", value: "info", restart: false, choices: ["error", "warning", "info", "debug"] });
    expect(field("availability.enabled")).toMatchObject({ kind: "toggle", value: false, restart: true });
    expect(field("availability.active.timeout")).toMatchObject({ kind: "number", value: 10, restart: true });
    expect(field("advanced.log_output")).toMatchObject({ kind: "choices", value: ["console", "file"] });
    expect(field("passlist")).toMatchObject({ kind: "list", value: [] });
    expect(field("advanced.transmit_power")).toMatchObject({ kind: "number", nullable: true, value: null });
    expect(field("serial.port")).toMatchObject({ kind: "text", value: "/dev/ttyACM0" });
  });

  it("never gives a secret, and leaves out what a form must not change", () => {
    expect(field("mqtt.password")).toMatchObject({ kind: "secret", value: null });
    expect(field("frontend.auth_token")).toMatchObject({ kind: "secret", value: null });
    for (const p of ["advanced.network_key", "advanced.pan_id", "advanced.ext_pan_id", "devices", "groups"]) expect(field(p)).toBeUndefined();
    expect(skipped).not.toContain("advanced.network_key");
  });

  it("turns changes into the options Zigbee2MQTT takes", () => {
    expect(optionsFor({ "advanced.log_level": "debug", "availability.enabled": true, "availability.active.timeout": 15, "advanced.transmit_power": null, passlist: ["0x01"] }, sections))
      .toEqual({ advanced: { log_level: "debug", transmit_power: null }, availability: { enabled: true, active: { timeout: 15 } }, passlist: ["0x01"] });
  });

  it("refuses a value a setting cannot have, naming the setting", () => {
    expect(() => optionsFor({ "advanced.channel": 30 }, sections)).toThrow(/Zigbee channel: it cannot be more than 26/);
    expect(() => optionsFor({ "advanced.channel": null }, sections)).toThrow(/cannot be left empty/);
    expect(() => optionsFor({ "advanced.log_level": "loud" }, sections)).toThrow(/Log level: it is one of/);
    expect(() => optionsFor({ "advanced.network_key": "x" }, sections)).toThrow(/no setting/);
    expect(() => optionsFor({ "availability.enabled": "yes" }, sections)).toThrow(/on or off/);
    expect(() => optionsFor({}, sections)).toThrow(/Nothing was changed/);
  });

  it("leaves out what the plugin owns when it runs Zigbee2MQTT itself", () => {
    const paths = (builtin: boolean) => settingsOf(info.config_schema, info.config, builtin).sections.flatMap((x) => x.fields.map((f) => f.path));
    expect(paths(false)).toEqual(expect.arrayContaining(["mqtt.server", "serial.port", "frontend.port"]));
    const mine = paths(true);
    for (const p of ["mqtt.server", "mqtt.user", "serial.port", "serial.adapter", "frontend.port", "frontend.enabled"]) expect(mine).not.toContain(p);
    expect(mine).toEqual(expect.arrayContaining(["mqtt.base_topic", "advanced.channel", "availability.enabled"]));
  });
});
