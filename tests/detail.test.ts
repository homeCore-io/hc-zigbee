import { describe, expect, it } from "vitest";
import { bindableOf, bindingsOf, optionsOf, reportingOf } from "../src/detail.js";
import type { Z2mDevice } from "../src/expose.js";

const C = "0x00000000000000a0";
const coord = { ieee_address: C, friendly_name: "Coordinator", type: "Coordinator" } as Z2mDevice;
const to = (ieee_address: string, endpoint = 1) => ({ type: "endpoint", ieee_address, endpoint });
const light = {
  ieee_address: "0x01", friendly_name: "Strip", type: "Router",
  definition: {
    options: [
      { name: "transition", property: "transition", label: "Transition", type: "numeric", value_min: 0, value_step: 0.1, unit: "s", description: "Fade" },
      { name: "color_sync", property: "color_sync", label: "Color sync", type: "binary", value_on: true, value_off: false },
      { name: "mode", property: "mode", label: "Mode", type: "enum", values: ["a", "b"] },
      { name: "nested", property: "nested", type: "composite", features: [] },
    ],
  },
  endpoints: {
    11: {
      clusters: { input: ["genOnOff", "genLevelCtrl"], output: ["genOta"] },
      bindings: [{ cluster: "genOnOff", target: to(C) }],
      configured_reportings: [{ cluster: "genLevelCtrl", attribute: "currentLevel", minimum_report_interval: 3, maximum_report_interval: 3600, reportable_change: 1 }, { cluster: "manuSpecific", attribute: "thing", minimum_report_interval: 1, maximum_report_interval: 2 }],
    },
  },
} as unknown as Z2mDevice;
const remote = {
  ieee_address: "0x02", friendly_name: "Remote", type: "EndDevice",
  endpoints: {
    1: {
      clusters: { input: ["genPowerCfg"], output: ["genOnOff", "genLevelCtrl", "genOta"] },
      bindings: [
        { cluster: "genPowerCfg", target: to(C) },
        { cluster: "genOnOff", target: to("0x01", 11) }, { cluster: "genLevelCtrl", target: to("0x01", 11) },
        { cluster: "genOnOff", target: { type: "group", id: 7 } },
      ],
    },
  },
} as unknown as Z2mDevice;
const all = [coord, light, remote];
const groups = [{ id: 7, friendly_name: "Kitchen lights" }];

describe("one device in full", () => {
  it("lists the options its model offers with what they are set to", () => {
    const { options, skipped } = optionsOf(light, { transition: 0.4, friendly_name: "Strip" });
    expect(options.map((o) => [o.key, o.kind, o.value])).toEqual([["transition", "number", 0.4], ["color_sync", "toggle", null], ["mode", "choice", null]]);
    expect(options[0]).toMatchObject({ min: 0, step: 0.1, unit: "s", description: "Fade" });
    expect(options[1]).toMatchObject({ on: true, off: false });
    expect(skipped).toBe(1);
    expect(optionsOf(remote)).toEqual({ options: [], skipped: 0 });
  });

  it("shows what a remote works with directly, one line per target, without its reports to the coordinator", () => {
    expect(bindingsOf(remote, all, groups)).toEqual([
      { from: "0x02", from_name: "Remote", from_endpoint: "1", to_kind: "device", to: "0x01", to_name: "Strip", to_endpoint: 11, clusters: ["genOnOff", "genLevelCtrl"], what: "On and off, brightness" },
      { from: "0x02", from_name: "Remote", from_endpoint: "1", to_kind: "group", to: "Kitchen lights", to_name: "Kitchen lights", to_endpoint: null, clusters: ["genOnOff"], what: "On and off" },
    ]);
  });

  it("shows a light what is bound to it, and not the remote's other bindings", () => {
    const b = bindingsOf(light, all, groups);
    expect(b).toHaveLength(1);
    expect(b[0]).toMatchObject({ from_name: "Remote", to: "0x01" });
  });

  it("names a group it does not know by its number", () => {
    expect(bindingsOf(remote, all, [])[1]).toMatchObject({ to: "7", to_name: "Group 7" });
  });

  it("says how often it reports, in words where it knows them", () => {
    expect(reportingOf(light)).toEqual([
      { endpoint: "11", cluster: "genLevelCtrl", attribute: "currentLevel", label: "Brightness", min: 3, max: 3600, change: 1 },
      { endpoint: "11", cluster: "manuSpecific", attribute: "thing", label: "thing (manuSpecific)", min: 1, max: 2, change: null },
    ]);
    expect(reportingOf(coord)).toEqual([]);
  });

  it("knows which devices can be bound to something", () => {
    expect(bindableOf(remote)).toEqual(["genOnOff", "genLevelCtrl"]);
    expect(bindableOf(light)).toEqual([]);
  });
});
