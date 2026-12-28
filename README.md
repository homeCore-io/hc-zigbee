# hc-zigbee

Zigbee devices in [homeCore](https://github.com/homeCore-io/homeCore), through
[Zigbee2MQTT](https://www.zigbee2mqtt.io).

![The Overview: who is answering, signal, batteries and the adapter](docs/overview.png)

Use the Zigbee2MQTT you already run, or let homeCore run one for you against a
network adapter such as a SONOFF Dongle Max or an SMLIGHT SLZB-06. Either way
you pair devices, manage groups, change every Zigbee2MQTT setting and watch
the network from homeCore, without opening Zigbee2MQTT's own page.

![The Network tab: a live map of the mesh](docs/network.png)

Setting it up is in the docs: https://homecore.io/docs/plugins/zigbee

## How it works

```
homeCore ── MQTT ── hc-zigbee ── web socket ── Zigbee2MQTT ── adapter ── devices
                    (this plugin)              (yours, or one
                                                homeCore runs)
```

- **Zigbee2MQTT** does the Zigbee work: pairing, each device's state, and what
  every model can do.
- **hc-zigbee** connects to the web socket Zigbee2MQTT's own page uses. It gets
  every device and its last state on connect, then each change as it happens.
  Your MQTT broker is not used, and nothing changes in your Zigbee2MQTT.
- **Built in** (`mode = "builtin"`), the plugin starts Zigbee2MQTT itself from
  an engine homeCore downloads, writes its configuration, and restarts it if
  it stops. Zigbee2MQTT is run as it ships: the plugin wraps no code around
  its internals, so a new Zigbee2MQTT release needs only a new engine.
- **Devices** are built from the feature list Zigbee2MQTT publishes for each
  device (`exposes`), so a model it learns tomorrow needs no plugin update.
  Features homeCore has a shared name for are converted (`brightness_pct` 0 to
  100, `color_temp` in kelvin, `open`, `battery_pct`, …); the rest keep
  Zigbee2MQTT's name, label and unit.
- **Ids** come from the device's Zigbee address (`zigbee.00124b002502f089`),
  never its friendly name, so renaming a device breaks nothing.

## What it does

- **Devices**: every paired device, with its controls, readings, battery and
  signal; pairing, also by install code; firmware checks and updates.
- **Groups**: a Zigbee group with something switchable in it is a homeCore
  device of its members' kind (`zigbee.group<id>`), so three lights dim in one
  radio message. Members, scenes and the remotes bound to it are managed on
  the Groups tab.
- **A device's own page** gets a Zigbee section: signal, its way to the
  coordinator, the options its model offers, what it works with directly
  (bindings), how often it reports, and upkeep.
- **Network**: a live map, and a scan of which device hears which.
- **Settings**: the connection, every Zigbee2MQTT setting in groups (read
  from the description Zigbee2MQTT publishes, so new ones appear on their
  own), restart, and backups kept in the plugin's data folder.

Every one of these is also a plugin action, so homeCore's Assistant and
automations can use them; `src/plugin.ts` lists them with their parameters.

## Settings

```toml
[zigbee]
address = "192.168.1.20:8080"   # where you open Zigbee2MQTT's page
token   = ""                    # only if frontend.auth_token is set there
```

Or, with homeCore running Zigbee2MQTT itself:

```toml
[zigbee]
mode             = "builtin"
adapter          = "192.168.1.50:6638"   # or mdns://slzb-06
adapter_type     = "auto"                # auto, ember, zstack, zoh, deconz, zigate, zboss, ezsp
adapter_user     = ""                    # the adapter's own page login, for its status (SMLIGHT)
adapter_password = ""
```

### Adapters

Any network adapter Zigbee2MQTT supports works; the plugin needs its address,
port and chip. `src/adapters.ts` holds all of it:

- **Finding them.** Adapters announce a Zigbee radio over mDNS (`radio_type` in
  the txt record: SONOFF as `zigbee-coordinator`, SMLIGHT as `slzb-06`). The
  `find_adapters` action lists them; Settings shows them as cards.
- **The type.** Zigbee2MQTT cannot tell a network adapter's chip. With `auto`
  the plugin takes it from the announcement and refuses to start without one.
- **Status.** SMLIGHT adapters are read through SLZB-OS's documented HTTP API
  (v3, falling back to v2): model, firmware, temperature, uptime, link, radios
  and their modes, restart. Every other adapter is "generic": what Zigbee2MQTT
  reports, plus a link to its page. Nothing is built on a maker's undocumented
  interface.
- **A stand-in.** `node standin/smlight.mjs` answers as an SMLIGHT adapter
  (`--v2`, `--login user:pass`, `--radios 2`, `--mode router`). Point
  `adapter_page = "127.0.0.1:8098"` at it to see the status screens without one.

To add a maker: a reader that returns `AdapterStatus`, and a line in
`watchAdapter()` that recognizes it.

Zigbee2MQTT's page (its `frontend`) must be turned on. Turn on its
Availability setting too: without it a device that has died looks the same as
one that is quiet.

### A second Zigbee network

One copy of the plugin runs one adapter and one network. For a second
network (another building, a second adapter), add the plugin again in
**Settings › Plugins › Add a plugin**: homeCore 0.3.22 or later installs it as
`plugin.zigbee-2`, with its own page, settings, backups and devices
(`zigbee-2.<address>`). Each copy keeps its own Zigbee2MQTT data and speaks
under its own MQTT topics (`zigbee2mqtt-2`), and its page port defaults to
one up from the first (8486). Give each copy a different adapter: an adapter
serves one Zigbee2MQTT at a time.

## Development

```sh
npm ci
npm run typecheck && npm test
npm run standin          # a stand-in Zigbee2MQTT on ws://127.0.0.1:8099/api
(cd ui && npm ci && npm test && npm run build)   # its screens, into ui/dist
```

Never test against a real Zigbee network or house. `standin/standin.mjs` is a
Zigbee2MQTT web socket with virtual devices, seeded from what a real 2.14 sent
on connect (`standin/capture.json`, network ids removed). The tests run
against it.

## License

MIT or Apache-2.0, at your option.

## Zigbee2MQTT's own page, when homeCore runs it

Off by default: Zigbee2MQTT then listens on the plugin's machine only. Turn on
**Zigbee2MQTT's own page** in Settings (`page = true`, `page_port`, 8485
unless changed) and it is served to your network. An administrator opens it
with **Open** in Settings, which signs them in; **Show token** gives the token
to paste elsewhere. Zigbee2MQTT keeps the token and the broker password in
its configuration.yaml, as it always does, so they are in its backups too. In a
runtime container the port must be published.
