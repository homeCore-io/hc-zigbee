import { describe, expect, it } from "vitest";
import { parentsOf, scanFrom, scanFromFile } from "../src/network.js";

const A = "0x00000000000000a0"; // coordinator
const B = "0x00000000000000b0"; // router
const C = "0x00000000000000c0"; // end device
const link = (from: string, to: string, lqi: number, relationship: number) => ({ source: { ieeeAddr: from }, target: { ieeeAddr: to }, lqi, relationship });

describe("a scan of the network", () => {
  const raw = { nodes: [{ ieeeAddr: A }, { ieeeAddr: B, failed: ["lqi"] }, { ieeeAddr: C }], links: [link(B, A, 200, 1), link(A, B, 180, 0), link(C, B, 90, 1), link(B, "0x00000000000000B0", 5, 2), { lqi: 4 }] };
  const scan = scanFrom(raw, new Date("2026-12-26T03:10:00Z"));

  it("keeps one line per pair of devices, the stronger report", () => {
    expect(scan.links).toEqual([
      { from: B, to: A, lqi: 200, relation: "child" },
      { from: C, to: B, lqi: 90, relation: "child" },
    ]);
    expect(scan.at).toBe("2026-12-26T03:10:00.000Z");
  });

  it("names the routers that did not answer", () => {
    expect(scan.failed).toEqual([B]);
  });

  it("says which device each one goes through", () => {
    expect(parentsOf(scan, new Set([A, B, C]), A)).toEqual({ [B]: A, [C]: B });
    expect(parentsOf(scan, new Set([A, B]), A)).toEqual({ [B]: A });
    expect(parentsOf(null, new Set([A]), A)).toEqual({});
  });

  it("is read back from its file, and a file that is not one is no scan", () => {
    expect(scanFromFile(JSON.stringify(scan))).toEqual(scan);
    expect(scanFromFile("{")).toBeNull();
    expect(scanFromFile('{"links": 4}')).toBeNull();
  });

  it("refuses an answer that is not a map", () => {
    expect(() => scanFrom({ value: "digraph" })).toThrow(/not a network map/);
    expect(() => scanFrom(null)).toThrow(/not a network map/);
  });

  it("prefers a parent link to a neighbor's stronger one", () => {
    const s = scanFrom({ nodes: [], links: [link(B, A, 250, 2), link(A, B, 100, 0)] });
    expect(s.links).toEqual([{ from: A, to: B, lqi: 100, relation: "parent" }]);
  });

  it("reads Zigbee2MQTT's own answer: the coordinator lists a sensor as its child", () => {
    // The shape Zigbee2MQTT 2.14.4 sent for one sensor on the coordinator.
    const real = {
      nodes: [
        { ieeeAddr: A, friendlyName: "Coordinator", networkAddress: 0, type: "Coordinator", failed: [] },
        { ieeeAddr: C, friendlyName: "Sensor", networkAddress: 63599, type: "EndDevice", modelID: "SNZB-02P", lastSeen: 1 },
      ],
      links: [
        {
          source: { ieeeAddr: C, networkAddress: 63599 }, target: { ieeeAddr: A, networkAddress: 0 },
          sourceIeeeAddr: C, sourceNwkAddr: 63599, targetIeeeAddr: A,
          lqi: 106, linkquality: 106, relationship: 1, depth: 1, deviceType: 2, permitJoining: 2, rxOnWhenIdle: 0, routes: [],
        },
      ],
    };
    const s = scanFrom(real);
    expect(s.links).toEqual([{ from: C, to: A, lqi: 106, relation: "child" }]);
    expect(s.failed).toEqual([]);
    expect(parentsOf(s, new Set([A, C]), A)).toEqual({ [C]: A });
  });
});
