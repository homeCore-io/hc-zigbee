import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { commandFor, devicesOf, localIdOf, signalWord, stateOf, type Z2mDevice } from "../src/expose.js";
// @ts-expect-error plain JavaScript, development only
import { startStandin } from "../standin/standin.mjs";

const idFor = (local: string) => `zigbee.${local}`;
const capture = JSON.parse(readFileSync(new URL("../standin/capture.json", import.meta.url), "utf8"));
const real: Z2mDevice[] = capture["bridge/devices"];

async function standinDevices(): Promise<Z2mDevice[]> {
  const s = await startStandin();
  await s.close();
  return s.devices;
}
const named = (list: Z2mDevice[], name: string) => list.find((d) => d.friendly_name === name)!;

describe("a real sensor, as Zigbee2MQTT 2.14 describes it", () => {
  const z = real.find((d) => d.type !== "Coordinator")!;
  const [d, ...rest] = devicesOf(z, idFor);

  it("is one device, named by its permanent address and not its friendly name", () => {
    expect(rest).toEqual([]);
    expect(d.id).toBe(`zigbee.${localIdOf(z.ieee_address)}`);
    expect(d.id).toMatch(/^zigbee\.[0-9a-f]{16}$/);
    expect(d.kind).toBe("temperature_sensor");
  });

  it("reports in homeCore's names and units", () => {
    const s = stateOf(d, z, { battery: 100, humidity: 40.53, linkquality: 66, temperature: 21.51, voltage: 3300 });
    expect(s).toMatchObject({ battery_pct: 100, humidity: 40.53, temperature: 21.51, voltage: 3.3, signal: "fair", link_quality: 66 });
    expect(d.schema.attributes.voltage).toMatchObject({ unit: "V", category: "diagnostic", writable: false });
    expect(d.schema.attributes.battery_pct.category).toBe("diagnostic");
  });

  it("says what it is", () => {
    const s = stateOf(d, z, {});
    expect(s.vendor).toBe("SONOFF");
    expect(s.product).toContain("SNZB-02");
    expect(s.zigbee_address).toBe(z.ieee_address);
    expect(s.zigbee_role).toBe("End device");
  });

  it("leaves out what a message does not mention", () => {
    expect(stateOf(d, z, { temperature: 20 })).not.toHaveProperty("humidity");
  });

  it("takes no commands", () => {
    expect(commandFor(d, { temperature: 30 }).error).toMatch(/cannot be set/);
  });
});

it("the coordinator is not a device", () => {
  expect(devicesOf(real.find((d) => d.type === "Coordinator")!, idFor)).toEqual([]);
});

describe("a color light", async () => {
  const z = named(await standinDevices(), "Kitchen strip");
  const [d] = devicesOf(z, idFor);

  it("has the shared light attributes, and kelvin limits from its mired ones", () => {
    expect(d.kind).toBe("light");
    expect(Object.keys(d.schema.attributes)).toEqual(expect.arrayContaining(["on", "brightness_pct", "color_temp", "color_xy", "power_on_behavior", "signal"]));
    expect(d.schema.attributes.color_temp).toMatchObject({ min: 2000, max: 6667, unit: "K" });
    expect(d.schema.actions?.map((a) => a.id)).toEqual(["toggle"]);
  });

  it("reads white, and no color while it is white", () => {
    const s = stateOf(d, z, { state: "ON", brightness: 152, color_mode: "color_temp", color_temp: 370, color: { x: 0.45, y: 0.41 } });
    expect(s).toMatchObject({ on: true, brightness_pct: 60, color_temp: 2703, color_xy: null });
  });

  it("reads a color, and no warmth while it is colored", () => {
    const s = stateOf(d, z, { state: "ON", brightness: 254, color_mode: "xy", color_temp: 370, color: { x: 0.2, y: 0.3 } });
    expect(s).toMatchObject({ brightness_pct: 100, color_temp: null, color_xy: { x: 0.2, y: 0.3 } });
  });

  it("never reports a lit light at 0%", () => {
    expect(stateOf(d, z, { brightness: 1 }).brightness_pct).toBe(1);
  });

  it("turns homeCore's command into Zigbee2MQTT's", () => {
    expect(commandFor(d, { on: true, brightness_pct: 50, transition_ms: 1500, _hc: { command_id: "x" }, correlation_id: "y" }).set).toEqual({ state: "ON", brightness: 127, transition: 1.5 });
    expect(commandFor(d, { color_temp: 2700 }).set).toEqual({ color_temp: 370 });
    expect(commandFor(d, { color_temp: 10000 }).set).toEqual({ color_temp: 150 });
    expect(commandFor(d, { color_xy: { x: 0.3, y: 0.3 } }).set).toEqual({ color: { x: 0.3, y: 0.3 } });
    expect(commandFor(d, { brightness_pct: 0 }).set).toEqual({ state: "OFF" });
    expect(commandFor(d, { action: "toggle" }).set).toEqual({ state: "TOGGLE" });
    expect(commandFor(d, { power_on_behavior: "on" }).set).toEqual({ power_on_behavior: "on" });
  });

  it("says what is wrong with a command it cannot send", () => {
    expect(commandFor(d, { brightness_pct: 140 }).error).toMatch(/0 to 100/);
    expect(commandFor(d, { power_on_behavior: "sometimes" }).error).toMatch(/one of off, on/);
    expect(commandFor(d, { action: "explode" }).error).toMatch(/no action/);
    expect(commandFor(d, { transition_ms: 500 }).error).toMatch(/goes with a change/);
    expect(commandFor(d, { on: true, signal: "good" }).ignored).toEqual(["signal"]);
  });
});

describe("other kinds", async () => {
  const list = await standinDevices();

  it("a metering plug is a switch with its power", () => {
    const z = named(list, "Hall plug");
    const [d] = devicesOf(z, idFor);
    expect(d.kind).toBe("switch");
    expect(stateOf(d, z, { state: "ON", power: 38.24, energy: 12.5, voltage: 121, current: 0.31 })).toMatchObject({ on: true, power_w: 38.24, energy_kwh: 12.5, voltage: 121, current_a: 0.31 });
  });

  it("a door sensor is open when its contact is not made", () => {
    const z = named(list, "Front door");
    const [d] = devicesOf(z, idFor);
    expect(d.kind).toBe("contact_sensor");
    expect(stateOf(d, z, { contact: true }).open).toBe(false);
    expect(stateOf(d, z, { contact: false }).open).toBe(true);
    expect(d.schema.attributes.device_temperature).toMatchObject({ category: "diagnostic", unit: "°C" });
  });

  it("a remote reports its presses", () => {
    const z = named(list, "Desk remote");
    const [d] = devicesOf(z, idFor);
    expect(d.kind).toBe("remote");
    expect(d.schema.attributes.action.options?.map((o) => o.value)).toContain("arrow_left_click");
    expect(stateOf(d, z, { action: "on" }).action).toBe("on");
  });

  it("a two-gang switch is two devices; the first keeps the Zigbee device's id", () => {
    const z = named(list, "Garage switch");
    const [left, right, ...more] = devicesOf(z, idFor);
    expect(more).toEqual([]);
    expect([left.id, right.id]).toEqual(["zigbee.a4c1380000000005", "zigbee.a4c1380000000005_right"]);
    expect([left.name, right.name]).toEqual(["Garage switch left", "Garage switch right"]);
    const state = { state_left: "OFF", state_right: "ON", linkquality: 140 };
    expect(stateOf(left, z, state)).toMatchObject({ on: false, signal: "good" });
    expect(stateOf(right, z, state)).toEqual({ on: true });
    expect(commandFor(right, { on: false }).set).toEqual({ state_right: "OFF" });
    expect(commandFor(left, { action: "toggle" }).set).toEqual({ state_left: "TOGGLE" });
  });
});

describe("features homeCore has no name for", () => {
  const z: Z2mDevice = {
    ieee_address: "0x00000000000000aa", friendly_name: "Odd one", type: "EndDevice",
    definition: { exposes: [
      { type: "numeric", name: "position", property: "position", access: 1, unit: "steps" },
      { type: "binary", name: "child_lock", property: "child_lock", access: 3, value_on: "LOCK", value_off: "UNLOCK", label: "Child lock", category: "config" },
      { type: "text", name: "note", property: "note", access: 3 },
      { type: "list", name: "schedule", property: "schedule", access: 3 },
    ] },
  };
  const [d] = devicesOf(z, idFor);

  it("pass through under Zigbee2MQTT's own name, label and unit", () => {
    expect(d.schema.attributes.child_lock).toMatchObject({ kind: "bool", writable: true, display_name: "Child lock", category: "config" });
    expect(stateOf(d, z, { child_lock: "LOCK", note: "hi", schedule: [1, 2] })).toMatchObject({ child_lock: true, note: "hi", schedule: [1, 2] });
    expect(commandFor(d, { child_lock: false, note: "x" }).set).toEqual({ child_lock: "UNLOCK", note: "x" });
  });

  it("never take a shared name that means something else", () => {
    expect(d.schema.attributes.position).toBeUndefined();
    expect(d.schema.attributes.position_value).toMatchObject({ unit: "steps" });
  });
});

it("a disabled device gives nothing", () => {
  expect(devicesOf({ ieee_address: "0x01", friendly_name: "x", type: "Router", disabled: true }, idFor)).toEqual([]);
});

it("a device Zigbee2MQTT has not read yet is a bare device that says what it is", () => {
  const z: Z2mDevice = { ieee_address: "0x0000000000000abc", friendly_name: "New thing", type: "EndDevice", interview_state: "IN_PROGRESS", definition: null };
  const [d] = devicesOf(z, idFor);
  expect(d.kind).toBe("sensor");
  expect(stateOf(d, z, {}).zigbee_address).toBe("0x0000000000000abc");
});

it("signal words", () => {
  expect([255, 120, 119, 60, 59, 0, undefined].map(signalWord)).toEqual(["good", "good", "fair", "fair", "poor", "poor", "unknown"]);
});
