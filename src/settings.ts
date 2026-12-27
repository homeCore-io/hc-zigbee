// The plugin's settings as a form: a JSON Schema of [zigbee], and the
// descriptor the app draws (core/crates/hc-types/src/config_descriptor.rs).

/** Settings read from [zigbee] that the form leaves out, and why. */
export const NOT_IN_FORM: Record<string, string> = {
  mode: "only \"own\" works until homeCore can run Zigbee2MQTT itself",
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
