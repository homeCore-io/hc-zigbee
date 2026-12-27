import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { adapterTypeOf, digestHeader, foundFrom, isSmlight, reachable, readSmlight, restartSmlight, tcpTarget } from "../src/adapters.js";

const running: ChildProcess[] = [];
afterEach(() => {
  for (const p of running.splice(0)) p.kill();
});

/** Start the SMLIGHT stand-in on a free port and wait until it listens. */
async function standin(...args: string[]): Promise<string> {
  const port = await new Promise<number>((resolve) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => resolve(p));
    });
  });
  const child = spawn(process.execPath, [join(__dirname, "..", "standin", "smlight.mjs"), "--port", String(port), ...args], { stdio: ["ignore", "pipe", "inherit"] });
  running.push(child);
  await new Promise<void>((resolve) => child.stdout!.once("data", () => resolve()));
  return `127.0.0.1:${port}`;
}

describe("finding an adapter", () => {
  it("reads what a SONOFF Dongle Max announces", () => {
    const a = foundFrom({ name: "SONOFF Dongle-M_EB7C", type: "zigbee-coordinator", host: "dongle-m.local", port: 6638, addresses: ["192.168.1.60"], txt: { serial_number: "123", baud_rate: "115200", radio_type: "ezsp" } });
    expect(a).toMatchObject({ maker: "sonoff", type: "ember", radio: "ezsp", serial: "123", address: "tcp://192.168.1.60:6638", service: "zigbee-coordinator" });
  });
  it("reads what an SMLIGHT adapter announces, by name when it gives no address", () => {
    const a = foundFrom({ name: "slzb-06", type: "slzb-06", host: "slzb-06.local", port: 6638, txt: { radio_type: "znp" } });
    expect(a).toMatchObject({ maker: "smlight", type: "zstack", address: "tcp://slzb-06.local:6638", ip: null });
  });
  it("is not an adapter without a radio type, and keeps a radio Zigbee2MQTT does not know", () => {
    expect(foundFrom({ name: "printer", type: "http", host: "p.local", port: 80, txt: {} })).toBeNull();
    expect(foundFrom({ name: "x", type: "x", host: "x.local", port: 1, txt: { radio_type: "future" } })).toMatchObject({ type: null, radio: "future" });
  });
  it("names radio types as Zigbee2MQTT does", () => {
    expect([adapterTypeOf("znp"), adapterTypeOf("ezsp"), adapterTypeOf("zoh"), adapterTypeOf("ember"), adapterTypeOf("auto"), adapterTypeOf(undefined)]).toEqual(["zstack", "ember", "zoh", "ember", null, null]);
  });
  it("takes a network address apart", () => {
    expect(tcpTarget("tcp://192.168.1.50:6638")).toEqual({ host: "192.168.1.50", port: 6638 });
    expect(tcpTarget("mdns://slzb-06")).toBeNull();
    expect(tcpTarget("/dev/ttyUSB0")).toBeNull();
  });
  it("says whether a port answers", async () => {
    const at = await standin();
    const [host, port] = at.split(":");
    expect(await reachable(host, Number(port))).toEqual({ ok: true });
    const no = await reachable("127.0.0.1", 1);
    expect(no.ok).toBe(false);
    expect(no).toMatchObject({ why: expect.stringContaining("refused") });
  });
});

describe("an SMLIGHT adapter's status", () => {
  it("is read from API v3", async () => {
    const at = await standin();
    expect(await isSmlight(at)).toBe(true);
    const s = await readSmlight(at, null);
    expect(s).toMatchObject({ driver: "smlight", model: "SLZB-06M", firmware: "v3.5.0", link: "ethernet", link_speed: 100, mac: "AA:BB:CC:00:00:01", problem: null, needs_login: false });
    expect(s.temp_c).toBeGreaterThan(30);
    expect(s.uptime_s).toBeGreaterThanOrEqual(0);
    expect(s.radios).toEqual([{ n: 1, chip: "EFR32MG24", mode: "coordinator", port: 6638, firmware: "2025-03-21", clients: 1 }]);
  });
  it("lists every radio of a model with two, with their ports and modes", async () => {
    const s = await readSmlight(await standin("--radios", "2", "--mode", "router"), null);
    expect(s.radios.map((r) => [r.n, r.mode, r.port])).toEqual([[1, "router", 6638], [2, "thread_rcp", 7638]]);
  });
  it("is read from API v2 on older firmware", async () => {
    const at = await standin("--v2");
    expect(await isSmlight(at)).toBe(true);
    const s = await readSmlight(at, null);
    expect(s).toMatchObject({ model: "SLZB-06", firmware: "v2.9.8", link: "ethernet", problem: null });
    expect(s.radios[0]).toMatchObject({ n: 1, chip: "CC2652P", firmware: "2024-07-10", clients: 1 });
  });
  it("signs in when the adapter asks, and says so when it has no login or a wrong one", async () => {
    const at = await standin("--login", "admin:s3cret-pass");
    expect(await readSmlight(at, { user: "admin", password: "s3cret-pass" })).toMatchObject({ model: "SLZB-06M", problem: null });
    expect(await readSmlight(at, null)).toMatchObject({ needs_login: true, problem: "it asks for its web page's login", model: null });
    expect(await readSmlight(at, { user: "admin", password: "wrong" })).toMatchObject({ needs_login: true, problem: "it refused the login saved for it" });
  });
  it("knows a v2 adapter that wants a login is still an SMLIGHT one", async () => {
    expect(await isSmlight(await standin("--v2", "--login", "admin:pw"))).toBe(true);
  });
  it("is not taken for one when nothing SMLIGHT answers", async () => {
    expect(await isSmlight("127.0.0.1:1")).toBe(false);
  });
  it("says why when the adapter does not answer", async () => {
    const s = await readSmlight("127.0.0.1:1", null);
    expect(s.problem).toBeTruthy();
    expect(s.needs_login).toBe(false);
  });
  it("restarts it, signed in", async () => {
    const at = await standin("--login", "admin:pw");
    await expect(restartSmlight(at, { user: "admin", password: "pw" })).resolves.toBeUndefined();
    await expect(restartSmlight(at, null)).rejects.toThrow();
  });
  it("answers a Digest challenge as RFC 7616 lays out", () => {
    const h = digestHeader('Digest realm="slzb", qop="auth", nonce="abc"', "GET", "/api/v3/system", { user: "admin", password: "pw" }, "0a4f113b");
    expect(h).toContain('username="admin"');
    expect(h).toContain("qop=auth");
    expect(h).toContain('uri="/api/v3/system"');
    expect(digestHeader("Basic realm=x", "GET", "/", { user: "a", password: "b" })).toBeNull();
  });
});
