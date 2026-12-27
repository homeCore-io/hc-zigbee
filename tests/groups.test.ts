import { describe, expect, it } from "vitest";
import { devicesOf, type Z2mDevice } from "../src/expose.js";
import { groupAsDevice, groupable } from "../src/groups.js";

const state = (property = "state", endpoint?: string) => ({ access: 7, name: "state", property, type: "binary", value_on: "ON", value_off: "OFF", value_toggle: "TOGGLE", ...(endpoint ? { endpoint } : {}) });
const bulb = { ieee_address: "0x01", friendly_name: "Bulb", type: "Router", definition: { exposes: [{ type: "light", features: [state(), { access: 7, name: "brightness", property: "brightness", type: "numeric", value_min: 0, value_max: 254 }] }] } } as Z2mDevice;
const strip = { ieee_address: "0x02", friendly_name: "Strip", type: "Router", definition: { exposes: [{ type: "light", features: [state(), { access: 7, name: "color_temp", property: "color_temp", type: "numeric", unit: "mired", value_min: 150, value_max: 500 }] }] } } as Z2mDevice;
const gang = { ieee_address: "0x03", friendly_name: "Gang", type: "Router", definition: { exposes: [{ type: "switch", endpoint: "left", features: [state("state_left", "left")] }, { type: "switch", endpoint: "right", features: [state("state_right", "right")] }] } } as Z2mDevice;
const sensor = { ieee_address: "0x04", friendly_name: "Sensor", type: "EndDevice", definition: { exposes: [{ type: "numeric", name: "temperature", property: "temperature", access: 1 }] } } as Z2mDevice;
const all = new Map([bulb, strip, gang, sensor].map((z) => [z.ieee_address, z]));
const member = (z: Z2mDevice) => ({ ieee_address: z.ieee_address, endpoint: 1 });
const idFor = (local: string) => `zigbee.${local}`;

describe("a Zigbee group as a homeCore device", () => {
  it("is a light with every feature any member light has", () => {
    const z = groupAsDevice({ id: 3, friendly_name: "Kitchen lights", members: [member(bulb), member(strip), member(gang)] }, all)!;
    expect(z.definition?.exposes?.[0].type).toBe("light");
    const [d] = devicesOf(z, idFor);
    expect(d).toMatchObject({ id: "zigbee.group3", name: "Kitchen lights", kind: "light" });
    expect(Object.keys(d.schema.attributes)).toEqual(expect.arrayContaining(["on", "brightness_pct", "color_temp"]));
    expect(z.definition?.description).toBe("3 devices switched together");
  });

  it("uses the plain state for a group of switch gangs", () => {
    const z = groupAsDevice({ id: 4, friendly_name: "Garage", members: [member(gang)] }, all)!;
    const [d] = devicesOf(z, idFor);
    expect(d.kind).toBe("switch");
    expect(d.fields.find((f) => f.key === "on")?.from).toEqual(["state"]);
  });

  it("is no device when nothing in it can be switched", () => {
    expect(groupAsDevice({ id: 5, friendly_name: "Empty", members: [] }, all)).toBeNull();
    expect(groupAsDevice({ id: 6, friendly_name: "Sensors", members: [member(sensor)] }, all)).toBeNull();
    expect(groupAsDevice({ id: 7, friendly_name: "Gone", members: [{ ieee_address: "0x99", endpoint: 1 }] }, all)).toBeNull();
  });

  it("lets only switchable devices join", () => {
    expect([bulb, gang, sensor].map(groupable)).toEqual([true, true, false]);
  });
});
