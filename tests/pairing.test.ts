import { describe, expect, it } from "vitest";
import { PAIR_KEEP_MS, PairingLog } from "../src/pairing.js";

describe("PairingLog", () => {
  it("follows a device from found to added", () => {
    const log = new PairingLog();
    log.event("device_joined", undefined, "0x1", "0x1", 1000);
    expect(log.list(1000)[0]).toMatchObject({ stage: "found", first: 1000 });
    log.event("device_interview", "started", "0x1", "0x1", 2000);
    log.event("device_interview", "successful", "0x1", "Aqara TH", 9000);
    expect(log.list(9000)).toEqual([{ address: "0x1", name: "Aqara TH", stage: "added", first: 1000, at: 9000 }]);
  });

  it("says when a device could not be read, and when one left", () => {
    const log = new PairingLog();
    log.event("device_joined", undefined, "0x1", "a", 1);
    log.event("device_interview", "failed", "0x1", "a", 2);
    log.event("device_leave", undefined, "0x2", "b", 3);
    expect(log.list(3).map((e) => [e.address, e.stage])).toEqual([["0x2", "left"], ["0x1", "failed"]]);
  });

  it("leaves out announces and events without an address", () => {
    const log = new PairingLog();
    expect(log.event("device_announce", undefined, "0x1", "a", 1)).toBeNull();
    expect(log.event("device_joined", undefined, null, "a", 1)).toBeNull();
    expect(log.list(1)).toEqual([]);
  });

  it("drops an entry a while after its last change", () => {
    const log = new PairingLog();
    log.event("device_joined", undefined, "0x1", "a", 0);
    expect(log.list(PAIR_KEEP_MS - 1)).toHaveLength(1);
    expect(log.list(PAIR_KEEP_MS)).toHaveLength(0);
  });
});
