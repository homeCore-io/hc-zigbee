import { afterEach, describe, expect, it } from "vitest";
import { Z2mLink } from "../src/link.js";
// @ts-expect-error plain JavaScript, development only
import { startStandin } from "../standin/standin.mjs";

let standin: Awaited<ReturnType<typeof startStandin>> | null = null;
let link: Z2mLink | null = null;
afterEach(async () => {
  link?.close();
  await standin?.close();
  link = standin = null;
});

interface Seen { topics: Map<string, unknown[]>; logs: string[]; ups: number; downs: string[] }
function open(url: string, token = ""): Seen {
  const seen: Seen = { topics: new Map(), logs: [], ups: 0, downs: [] };
  link = new Z2mLink(url, token, (level, m) => seen.logs.push(`${level}: ${m}`), {
    onUp: () => seen.ups++,
    onDown: (why) => seen.downs.push(why),
    onMessage: (t, p) => seen.topics.set(t, [...(seen.topics.get(t) ?? []), p]),
  });
  link.connect();
  return seen;
}
async function until(what: () => unknown, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe("the link to Zigbee2MQTT", () => {
  it("gets the bridge, the devices and every device's state on connect", async () => {
    standin = await startStandin();
    const seen = open(standin.url);
    await until(() => seen.topics.has("Garage switch"));
    expect(seen.ups).toBe(1);
    expect((seen.topics.get("bridge/info")![0] as any).version).toMatch(/^2\./);
    expect((seen.topics.get("bridge/devices")![0] as unknown[]).length).toBe(7);
    expect(seen.topics.get("Sonoff TH")![0]).toMatchObject({ temperature: expect.any(Number) });
  });

  it("gets a request's own answer, and its refusal as an error", async () => {
    standin = await startStandin();
    const seen = open(standin.url);
    await until(() => seen.ups);
    await expect(link!.request("permit_join", { time: 60 })).resolves.toEqual({ time: 60 });
    await expect(link!.request("device/rename", { from: "nobody", to: "x" })).rejects.toThrow(/does not exist/);
    await expect(link!.request("something/else", {}, 500)).rejects.toThrow(/does not answer/);
  });

  it("sets a device", async () => {
    standin = await startStandin();
    const seen = open(standin.url);
    await until(() => seen.topics.has("Hall plug"));
    expect(link!.send("Hall plug/set", { state: "ON" })).toBe(true);
    await until(() => (seen.topics.get("Hall plug")!.at(-1) as any).state === "ON");
  });

  it("connects again after a drop, and fails what was waiting", async () => {
    standin = await startStandin();
    const seen = open(standin.url);
    await until(() => seen.ups === 1);
    const pending = link!.request("no/answer", {}, 60_000).catch((e: Error) => e.message);
    // The stand-in answers everything, so drop before it can: terminate at once.
    standin.drop();
    await until(() => seen.downs.length === 1);
    expect(link!.connected).toBe(false);
    expect(link!.send("Hall plug/set", { state: "ON" })).toBe(false);
    await pending;
    await until(() => seen.ups === 2, 5000);
    expect(seen.logs.some((l) => /lost the connection.*trying again/.test(l))).toBe(true);
  });

  it("says a refused token is a refused token", async () => {
    standin = await startStandin({ token: "right" });
    const seen = open(standin.url, "wrong");
    await until(() => seen.downs.length >= 1);
    expect(seen.downs[0]).toMatch(/refused the token/);
    expect(seen.ups).toBe(0);
  });

  it("connects with the right token", async () => {
    standin = await startStandin({ token: "right" });
    const seen = open(standin.url, "right");
    await until(() => seen.ups === 1);
  });

  it("keeps trying, and says why once, when nothing is there", async () => {
    const seen = open("ws://127.0.0.1:1/api");
    await until(() => seen.downs.length >= 2, 6000);
    expect(seen.logs.filter((l) => /cannot reach/.test(l)).length).toBe(1);
  });
});
