// The plugin's settings as a form: a JSON Schema of [zigbee], and the
// descriptor the app draws (core/crates/hc-types/src/config_descriptor.rs).

/** Settings read from [zigbee] that the form leaves out, and why. */
export const NOT_IN_FORM: Record<string, string> = {
  adapter_page: "Where the adapter's own page is, when it is not at the adapter's address on port 80 (behind a proxy, say).",
};

export const CONFIG_SCHEMA = {
  $schema: "http://json-schema.org/draft-07/schema#",
  title: "hc-zigbee",
  type: "object",
  properties: {
    zigbee: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["own", "builtin"], default: "own" },
        address: { type: "string", default: "" },
        token: { type: "string", default: "" },
        adapter: { type: "string", default: "" },
        page: { type: "boolean", default: false },
        page_port: { type: "integer", minimum: 1024, maximum: 65535, default: 8485 },
        adapter_type: { type: "string", enum: ["auto", "ember", "zstack", "zoh", "deconz", "zigate", "zboss", "ezsp"], default: "auto" },
        adapter_user: { type: "string", default: "" },
        adapter_password: { type: "string", default: "" },
        adapter_page: { type: "string", default: "" },
      },
    },
  },
};

export const CONFIG_DESCRIPTOR = {
  plugin_id: "plugin.zigbee",
  descriptor_version: 1,
  title: "Zigbee",
  sections: [
    {
      id: "mode",
      title: "Where Zigbee2MQTT runs",
      fields: [
        {
          key: "zigbee.mode", kind: "select", label: "Zigbee2MQTT", default: "own",
          options: [{ value: "own", label: "Use my own" }, { value: "builtin", label: "Run it in homeCore" }],
          help: "Use one you already run, or have homeCore run it. Run in homeCore, it needs a Zigbee adapter on the network.",
        },
        {
          key: "zigbee.adapter", kind: "text", label: "Adapter address", default: "", placeholder: "192.168.1.50:6638",
          help: "Run in homeCore only: the address of the network Zigbee adapter.",
        },
        {
          key: "zigbee.adapter_type", kind: "select", label: "Adapter type", default: "auto",
          options: [
            { value: "auto", label: "As the adapter announces" }, { value: "ember", label: "Silicon Labs (ember)" }, { value: "zstack", label: "Texas Instruments (zstack)" },
            { value: "zoh", label: "Zigbee on Host (zoh)" }, { value: "deconz", label: "ConBee (deconz)" }, { value: "zigate", label: "ZiGate" }, { value: "zboss", label: "Nordic (zboss)" },
            { value: "ezsp", label: "Silicon Labs, older firmware (ezsp)" },
          ],
          help: "Run in homeCore only: the adapter's chip. Left as announced, the plugin takes it from what the adapter says about itself on the network.",
        },
        {
          key: "zigbee.adapter_user", kind: "text", label: "Adapter login", default: "",
          help: "Run in homeCore only: the user name of the adapter's own page, if it has one. Used to show the adapter's status (SMLIGHT).",
        },
        {
          key: "zigbee.adapter_password", kind: "secret", secret: true, label: "Adapter password", default: "",
          help: "Run in homeCore only: the password of the adapter's own page.",
        },
        {
          key: "zigbee.page", kind: "toggle", label: "Zigbee2MQTT's own page", default: false,
          help: "Run in homeCore only: open Zigbee2MQTT's own page to your network. An administrator opens it from the plugin's Settings.",
        },
        {
          key: "zigbee.page_port", kind: "number", label: "Page port", default: 8485, min: 1024, max: 65535,
          help: "Run in homeCore only: the port Zigbee2MQTT's page is on.",
        },
      ],
    },
    {
      id: "connection",
      title: "Your Zigbee2MQTT",
      fields: [
        {
          key: "zigbee.address", kind: "text", label: "Address", default: "", placeholder: "192.168.1.20:8080",
          help: "The address you open Zigbee2MQTT's page at. homeCore connects there and manages it from here; your broker is not used.",
        },
        {
          key: "zigbee.token", kind: "secret", secret: true, label: "Token", default: "",
          help: "Only if you set an auth token for Zigbee2MQTT's page.",
        },
      ],
    },
  ],
};
