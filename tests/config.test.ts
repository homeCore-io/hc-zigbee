import { describe, expect, it } from "vitest";
import { baseTopicFor, copyMark, dataDirFor, defaultPagePort, parseConfig, socketUrl } from "../src/config.js";
import { CONFIG_SCHEMA, NOT_IN_FORM, CONFIG_DESCRIPTOR } from "../src/settings.js";

describe("the address a person types", () => {
  it.each([
    ["192.168.1.20:8080", "ws://192.168.1.20:8080/api"],
    ["http://z2m.lan:8080", "ws://z2m.lan:8080/api"],
    ["https://z2m.lan/zigbee/", "wss://z2m.lan/zigbee/api"],
    ["ws://host:8099/api", "ws://host:8099/api"],
    ["host:8080/api?token=x", "ws://host:8080/api"],
    ["", ""],
  ])("%s", (typed, url) => expect(socketUrl(typed)).toBe(url));

  it("says so when it is not one", () => {
    expect(() => socketUrl("ftp://x")).toThrow(/http, https, ws or wss/);
    expect(() => socketUrl("http://")).toThrow(/not an address/);
  });
});

describe("config", () => {
  it("defaults to a Zigbee2MQTT of your own, not yet set", () => {
    const c = parseConfig("", "/x/config.toml");
    expect(c.zigbee).toMatchObject({ mode: "own", url: "", token: "" });
    expect(c.homecore.pluginId).toBe("plugin.zigbee");
  });

  it("reads [zigbee]", () => {
    const c = parseConfig('[zigbee]\naddress = "10.1.1.5:8080"\ntoken = "s3"\n', "/x/config.toml");
    expect(c.zigbee).toMatchObject({ url: "ws://10.1.1.5:8080/api", token: "s3" });
  });

  it("refuses what it cannot use", () => {
    expect(() => parseConfig('[zigbee]\nmode = "cloud"\n', "/x/c.toml")).toThrow(/"own" or "builtin"/);
    expect(() => parseConfig("[zigbee]\naddress = 5\n", "/x/c.toml")).toThrow(/address must be a string/);
  });

  it("keeps data beside the versions under a runtime, and beside the config by hand", () => {
    expect(dataDirFor("/r/plugins/plugin.zigbee/0.1.0/config.toml", "plugin.zigbee")).toBe("/r/plugins/plugin.zigbee/data");
    expect(dataDirFor("/etc/hc/zigbee.toml", "plugin.zigbee")).toBe("/etc/hc/data");
    expect(dataDirFor("/etc/hc/zigbee.toml", "plugin.zigbee-2")).toBe("/etc/hc/data-zigbee-2");
  });

  it("gives each copy its own topics and page port", () => {
    expect(copyMark("plugin.zigbee")).toBe("");
    expect(baseTopicFor("plugin.zigbee")).toBe("zigbee2mqtt");
    expect(baseTopicFor("plugin.zigbee-2")).toBe("zigbee2mqtt-2");
    // Named by hand: the whole name marks it, as homeCore's copy_branches does.
    expect(baseTopicFor("plugin.barn")).toBe("zigbee2mqtt-barn");
    expect(baseTopicFor("plugin.zigbee-")).toBe("zigbee2mqtt-zigbee-");
    expect(defaultPagePort("plugin.zigbee")).toBe(8485);
    expect(defaultPagePort("plugin.zigbee-2")).toBe(8486);
    expect(defaultPagePort("plugin.barn")).toBe(8485);
    expect(parseConfig('[homecore]\nplugin_id = "plugin.zigbee-3"\n', "/x/c.toml").zigbee.pagePort).toBe(8487);
    expect(parseConfig('[homecore]\nplugin_id = "plugin.zigbee-3"\n[zigbee]\npage_port = 9000\n', "/x/c.toml").zigbee.pagePort).toBe(9000);
  });

  it("every setting is in the form, or left out on purpose", () => {
    const inSchema = Object.keys(CONFIG_SCHEMA.properties.zigbee.properties);
    const inForm = CONFIG_DESCRIPTOR.sections.flatMap((s) => s.fields.map((f) => f.key.replace("zigbee.", "")));
    expect([...inForm, ...Object.keys(NOT_IN_FORM)].sort()).toEqual(inSchema.sort());
  });
});
