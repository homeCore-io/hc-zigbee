// hc-zigbee: Zigbee devices in homeCore, through Zigbee2MQTT.
//
// Zigbee2MQTT is the Zigbee coordinator software: it pairs, keeps every
// device's state and knows what each model can do. This plugin connects to
// its web socket (link.ts), turns what it reports into homeCore devices
// (expose.ts), and sends homeCore's commands back.

import { Action, Capabilities, PluginBase, PluginNotice, RequiresRole, type Caller, type StreamContext } from "homecore-plugin-sdk";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { baseTopicFor, defaultPagePort, type Config } from "./config.js";
import { commandFor, devicesOf, stateOf, type Device, type Z2mDevice, type Z2mState } from "./expose.js";
import { Z2mLink, type LogLevel } from "./link.js";
import { parentsOf, scanFrom, scanFromFile, type Scan } from "./network.js";
import { PairingLog } from "./pairing.js";
import { optionsFor, settingsOf } from "./z2msettings.js";
import { groupAsDevice, groupKey, groupable } from "./groups.js";
import { BINDABLE, bindableOf, bindingsOf, endpointsOf, optionsOf, reportingOf, type Group } from "./detail.js";
import { CONFIG_DESCRIPTOR, CONFIG_SCHEMA } from "./settings.js";
import { networkInterfaces } from "node:os";
import { type AdapterStatus, type AdapterType, type Login, emptyStatus, findAdapters, hasPage, isSmlight, reachable, readSmlight, restartSmlight, tcpTarget } from "./adapters.js";
import { ENGINE_ENV, Engine, adapterPort, linkSecrets, portFree } from "./engine.js";

/** State that follows a command within this long is reported as its result. */
const CAUSE_WINDOW_MS = 5_000;
/** How long a command waits for the device's new state before it is called sent. */
const CONFIRM_MS = 5_000;
/** The link down this long before it is a notice and devices show as unavailable. */
const DOWN_NOTICE_AFTER_MS = 20_000;
/** A scan asks every router in turn; a large network takes minutes. */
const SCAN_TIMEOUT_MS = 5 * 60_000;
/** What Zigbee2MQTT sends on connect is what it remembers, not what was just heard. */
const REPLAY_MS = 3_000;
/** How long a device counts as just joined, for the Devices screen to offer naming it. */
const JOINED_MS = 30 * 60_000;
const joinedAt = (at: number | undefined): string | null => (at !== undefined && Date.now() - at < JOINED_MS ? new Date(at).toISOString() : null);
/** Where a device's firmware stands, from the `update` Zigbee2MQTT keeps in its state; null when the model takes no updates. */
function firmwareOf(z: Z2mDevice, state: Record<string, unknown>): Record<string, unknown> | null {
  if (!z.definition?.supports_ota) return null;
  const u = (state.update ?? {}) as { state?: unknown; progress?: unknown; remaining?: unknown; installed_version?: unknown; latest_version?: unknown };
  return {
    state: u.state === "available" || u.state === "updating" || u.state === "scheduled" ? u.state : "idle",
    progress: typeof u.progress === "number" ? u.progress : null,
    remaining_s: typeof u.remaining === "number" ? u.remaining : null,
    installed: u.installed_version ?? null, latest: u.latest_version ?? null,
  };
}
const LEVEL_RANK: Record<string, number> = { trace: 0, debug: 1, info: 2, warn: 3, error: 4 };

export const ACTIONS = [
  new Action({ id: "status", requiresRole: RequiresRole.READ_ONLY, label: "Zigbee2MQTT status", description: "Whether Zigbee2MQTT is connected, its version, its adapter and whether pairing is open." }),
  new Action({ id: "devices", requiresRole: RequiresRole.READ_ONLY, label: "List Zigbee devices", description: "Every device Zigbee2MQTT has: what it is, whether it answers, its signal and battery, and its homeCore devices." }),
  new Action({
    id: "permit_join", requiresRole: RequiresRole.ADMIN, label: "Let new devices join",
    description: "Open pairing for a number of seconds (0 closes it). Put the new device in pairing mode while it is open.",
    params: { type: "object", properties: { seconds: { type: "integer", title: "Seconds", minimum: 0, maximum: 254, default: 240 }, through: { type: "string", title: "Only through this router (its Zigbee address)" } } },
  }),
  new Action({
    id: "rename_device", requiresRole: RequiresRole.ADMIN, label: "Rename a device",
    description: "Change a device's name in Zigbee2MQTT. Its homeCore id does not change.",
    params: { type: "object", required: ["address", "name"], properties: { address: { type: "string", title: "Zigbee address" }, name: { type: "string", title: "New name", minLength: 1 } } },
  }),
  new Action({
    id: "remove_device", requiresRole: RequiresRole.ADMIN, label: "Remove a device",
    description: "Tell a device to leave the Zigbee network. With force, it is removed even if it does not answer.",
    params: { type: "object", required: ["address"], properties: { address: { type: "string", title: "Zigbee address" }, force: { type: "boolean", title: "Even if it does not answer", default: false } } },
  }),
  new Action({
    id: "device", requiresRole: RequiresRole.READ_ONLY, label: "One Zigbee device in full",
    description: "A device's place on the network, the options its model offers, what it works with directly, how often it reports, and its endpoints. Name it by its homeCore id or its Zigbee address.",
    params: { type: "object", properties: { id: { type: "string", title: "homeCore device id" }, address: { type: "string", title: "Zigbee address" } } },
  }),
  new Action({
    id: "set_device_options", requiresRole: RequiresRole.ADMIN, label: "Change a device's options",
    description: "Set options the device's model offers (see the device action), in Zigbee2MQTT's settings. Some take effect after Zigbee2MQTT restarts.",
    params: { type: "object", required: ["address", "options"], properties: { address: { type: "string", title: "Zigbee address" }, options: { type: "object", title: "Options to set, by key" } } },
  }),
  new Action({
    id: "read_device_again", requiresRole: RequiresRole.ADMIN, label: "Read a device again", timeoutMs: 95_000,
    description: "Ask the device again what it is and what it can do. A battery device must be awake: press its button first.",
    params: { type: "object", required: ["address"], properties: { address: { type: "string", title: "Zigbee address" } } },
  }),
  new Action({
    id: "set_up_device", requiresRole: RequiresRole.ADMIN, label: "Set a device up again", timeoutMs: 65_000,
    description: "Send the device its reporting setup again. A battery device must be awake.",
    params: { type: "object", required: ["address"], properties: { address: { type: "string", title: "Zigbee address" } } },
  }),
  new Action({
    id: "bind", requiresRole: RequiresRole.ADMIN, label: "Make two devices work together directly", timeoutMs: 35_000,
    description: "Bind a remote or switch to a device or a group, so it controls it without homeCore or Zigbee2MQTT. A battery device must be awake.",
    params: { type: "object", required: ["from", "to"], properties: { from: { type: "string", title: "From: Zigbee address" }, to: { type: "string", title: "To: a device's Zigbee address or a group's name" }, clusters: { type: "array", title: "Only these", items: { type: "string", enum: BINDABLE } }, from_endpoint: { type: "string", title: "From endpoint" } } },
  }),
  new Action({
    id: "unbind", requiresRole: RequiresRole.ADMIN, label: "Stop two devices working together directly", timeoutMs: 35_000,
    description: "Remove a binding made with bind.",
    params: { type: "object", required: ["from", "to"], properties: { from: { type: "string", title: "From: Zigbee address" }, to: { type: "string", title: "To: a device's Zigbee address or a group's name" }, clusters: { type: "array", title: "Only these", items: { type: "string", enum: BINDABLE } }, from_endpoint: { type: "string", title: "From endpoint" } } },
  }),
  new Action({
    id: "set_reporting", requiresRole: RequiresRole.ADMIN, label: "Change how often a device reports a value", timeoutMs: 35_000,
    description: "Set the shortest and longest time between reports of one value, and how much it must change. A battery device must be awake.",
    params: { type: "object", required: ["address", "cluster", "attribute", "min", "max"], properties: { address: { type: "string", title: "Zigbee address" }, endpoint: { type: "string", title: "Endpoint" }, cluster: { type: "string" }, attribute: { type: "string" }, min: { type: "integer", title: "Never more often than (s)", minimum: 0, maximum: 65534 }, max: { type: "integer", title: "At least every (s)", minimum: 1, maximum: 65534 }, change: { type: "number", title: "When it changes by" } } },
  }),
  new Action({ id: "groups", requiresRole: RequiresRole.READ_ONLY, label: "List Zigbee groups", description: "Every group with its members, its scenes, the remotes bound to it, its homeCore device, and the devices that could join it." }),
  new Action({
    id: "add_group", requiresRole: RequiresRole.ADMIN, label: "Make a group",
    description: "A group switches its members in one radio message. It becomes a homeCore device once something that can be switched is in it.",
    params: { type: "object", required: ["name"], properties: { name: { type: "string", title: "Name", minLength: 1 } } },
  }),
  new Action({
    id: "rename_group", requiresRole: RequiresRole.ADMIN, label: "Rename a group", description: "Its homeCore id does not change.",
    params: { type: "object", required: ["group", "name"], properties: { group: { type: "string", title: "Group's name" }, name: { type: "string", title: "New name", minLength: 1 } } },
  }),
  new Action({
    id: "remove_group", requiresRole: RequiresRole.ADMIN, label: "Remove a group", description: "Its members stay paired.",
    params: { type: "object", required: ["group"], properties: { group: { type: "string", title: "Group's name" } } },
  }),
  new Action({
    id: "add_to_group", requiresRole: RequiresRole.ADMIN, label: "Add a device to a group", timeoutMs: 35_000, description: "Lights, plugs, switches and covers can join. A battery device must be awake.",
    params: { type: "object", required: ["group", "address"], properties: { group: { type: "string", title: "Group's name" }, address: { type: "string", title: "Zigbee address" } } },
  }),
  new Action({
    id: "remove_from_group", requiresRole: RequiresRole.ADMIN, label: "Take a device out of a group", timeoutMs: 35_000, description: "The device stays paired.",
    params: { type: "object", required: ["group", "address"], properties: { group: { type: "string", title: "Group's name" }, address: { type: "string", title: "Zigbee address" } } },
  }),
  new Action({
    id: "group_scene", requiresRole: RequiresRole.ADMIN, label: "Recall, save or remove a group's scene",
    description: "Scenes are stored in the members themselves and recalled in one message. Saving stores what the members are set to now.",
    params: { type: "object", required: ["group", "do"], properties: { group: { type: "string", title: "Group's name" }, do: { type: "string", enum: ["recall", "save", "remove"] }, scene: { type: "integer", title: "Scene number (recall, remove)" }, name: { type: "string", title: "Name (save)" } } },
  }),
  new Action({ id: "network", requiresRole: RequiresRole.READ_ONLY, label: "The Zigbee network", description: "Every device on the network with its role, signal and when it was last heard, and the links between them from the last scan." }),
  new Action({
    id: "scan_network", requiresRole: RequiresRole.ADMIN, label: "Scan the network's links", timeoutMs: SCAN_TIMEOUT_MS + 5_000,
    description: "Ask every router which devices it hears. Takes up to a few minutes on a large network and slows it while it runs.",
  }),
  new Action({
    id: "check_firmware", requiresRole: RequiresRole.ADMIN, label: "Check a device for new firmware", timeoutMs: 65_000,
    description: "Ask whether newer firmware is published for the device. A battery device must be awake.",
    params: { type: "object", required: ["address"], properties: { address: { type: "string", title: "Zigbee address" } } },
  }),
  new Action({
    id: "update_firmware", requiresRole: RequiresRole.ADMIN, label: "Update a device's firmware",
    description: "Start sending the device its new firmware. It takes from ten minutes to over an hour, the device may not answer meanwhile, and progress shows on the device. Returns once it has started.",
    params: { type: "object", required: ["address"], properties: { address: { type: "string", title: "Zigbee address" } } },
  }),
  new Action({
    id: "add_install_code", requiresRole: RequiresRole.ADMIN, label: "Add a device by its install code",
    description: "Some devices join only after their install code (printed on the device or its box, or in its QR code) is given. Pairing opens for four minutes after.",
    params: { type: "object", required: ["code"], properties: { code: { type: "string", title: "Install code", minLength: 8 } } },
  }),
  new Action({ id: "backups", requiresRole: RequiresRole.READ_ONLY, label: "List kept backups of Zigbee2MQTT", description: "The backups of Zigbee2MQTT's data kept on the homeCore machine, newest first." }),
  new Action({
    id: "backup", requiresRole: RequiresRole.ADMIN, label: "Back up Zigbee2MQTT", timeoutMs: 125_000,
    description: "Have Zigbee2MQTT pack its data (settings, the network's key, every paired device) and keep the file on the homeCore machine. The last five are kept.",
  }),
  new Action({ id: "find_adapters", requiresRole: RequiresRole.READ_ONLY, label: "Find Zigbee adapters on the network", timeoutMs: 15_000, description: "Listen for network Zigbee adapters announcing themselves (SONOFF, SMLIGHT and others): each with its name, address, chip and serial number. Takes about four seconds. Finds none from a runtime in a bridged container network." }),
  new Action({
    id: "check_adapter", requiresRole: RequiresRole.READ_ONLY, label: "Check an adapter's address answers", timeoutMs: 10_000,
    description: "Whether a network Zigbee adapter takes a connection at an address, before saving it.",
    params: { type: "object", required: ["address"], properties: { address: { type: "string", title: "host:port or tcp://host:port" } } },
  }),
  new Action({
    id: "restart_adapter", requiresRole: RequiresRole.ADMIN, label: "Restart the Zigbee adapter", timeoutMs: 15_000,
    description: "Restart the adapter itself (SMLIGHT adapters only). Zigbee stops for about a minute; devices stay paired.",
  }),
  new Action({
    id: "page_token", requiresRole: RequiresRole.ADMIN, label: "Token for Zigbee2MQTT's own page",
    description: "The token Zigbee2MQTT's own page asks for, when homeCore runs Zigbee2MQTT and its page is opened to the network in Settings. Anyone holding it can change the Zigbee network.",
  }),
  new Action({ id: "z2m_settings", requiresRole: RequiresRole.READ_ONLY, label: "Zigbee2MQTT's settings", description: "Zigbee2MQTT's own settings in groups, each with what it is set to and whether a change needs a restart. Passwords and keys are never given." }),
  new Action({
    id: "set_z2m_settings", requiresRole: RequiresRole.ADMIN, label: "Change Zigbee2MQTT's settings",
    description: "Change settings by their path, as z2m_settings lists them: {\"advanced.log_level\": \"debug\"}. Some take effect only after a restart.",
    params: { type: "object", required: ["changes"], properties: { changes: { type: "object", title: "Settings to change, by path" } } },
  }),
  new Action({ id: "restart", requiresRole: RequiresRole.ADMIN, label: "Restart Zigbee2MQTT", description: "Devices stay paired. Control pauses for about 20 seconds." }),
];

interface Waiting { done(ok: boolean, message?: string): void }

/** The radio firmware's version as Zigbee2MQTT reports it: a revision ("7.4.5 [GA]"), or built from its numbers. */
function coordinatorFirmware(meta: unknown): string | null {
  if (!meta || typeof meta !== "object") return null;
  const m = meta as Record<string, unknown>;
  if (typeof m.revision === "string" && m.revision) return m.revision;
  if (typeof m.revision === "number") return String(m.revision);
  return typeof m.major === "number" && typeof m.minor === "number" ? `${m.major}.${m.minor}${typeof m.patch === "number" ? `.${m.patch}` : ""}` : null;
}

/** This machine's address on the network, for a link to a page it serves; null when it has none. */
function lanAddress(): string | null {
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) if (a.family === "IPv4" && !a.internal) return a.address;
  }
  return null;
}

export class ZigbeePlugin extends PluginBase {
  /** What Zigbee2MQTT has, by Zigbee address, and each friendly name's address. */
  private readonly z2m = new Map<string, Z2mDevice>();
  private readonly byName = new Map<string, string>();
  /** Each Zigbee device's state, merged from every message about it. */
  private readonly states = new Map<string, Z2mState>();
  private readonly devices = new Map<string, Device>();
  private readonly published = new Map<string, Record<string, unknown>>();
  private readonly availability = new Map<string, boolean>();
  /** Zigbee2MQTT's own word on each device, when its availability feature is on. */
  private readonly answering = new Map<string, boolean>();
  private readonly causes = new Map<string, { payload: Record<string, unknown>; until: number }>();
  private readonly waiting = new Map<string, Waiting[]>();
  private link: Z2mLink | null;
  private mqttUp = false;
  /** Devices are known only once Zigbee2MQTT has listed them; until then reconcile nothing. */
  private synced = false;
  private info: Record<string, any> | null = null;
  private bridgeOnline: boolean | null = null;
  private downSince: number | null = null;
  private downWhy = "";
  private engine: Engine | null = null;
  private builtinUrl = "";
  private builtinToken = "";
  /** Built in: the chip family Zigbee2MQTT was started with, and where the adapter is. */
  private adapterType: AdapterType = "auto";
  private adapterHost = "";
  private adapterTcpPort = 0;
  private adapterDriver: "smlight" | "generic" | "" = "";
  private adapterStatus: AdapterStatus | null = null;
  private adapterTimer: ReturnType<typeof setInterval> | undefined;
  /** What the adapter announced about itself on the network, when it was heard. */
  private adapterAnnounced: { name: string; serial: string | null } | null = null;
  /** Built in: why Zigbee2MQTT was not started at all. */
  /** Built in: the page was asked for but its port was held by something else at start. */
  private pagePortTaken = false;
  /** Zigbee2MQTT itself found the port taken, after it looked free. */
  private pageLost = false;
  private adapterWatched = false;
  private builtinProblem: "" | "no_engine" | "no_adapter" | "no_adapter_type" | "start_failed" = "";
  private downTimer: NodeJS.Timeout | null = null;
  /** When each Zigbee device was last heard, and how often since this started. */
  private readonly heard = new Map<string, { at: number; count: number }>();
  /** When each device joined, since the plugin started. */
  private readonly joined = new Map<string, number>();
  /** What each device that tried to join has got to, for the pairing panel. */
  private readonly pairing = new PairingLog();
  /** When pairing last opened, while it is open. */
  private pairingOpened: number | null = null;
  private groups: Group[] = [];
  /** Devices a firmware update was started for and has not ended. */
  private readonly updating = new Set<string>();
  /** Each group that is a homeCore device, as Zigbee2MQTT would list a device, by its key. */
  private readonly groupDevs = new Map<string, Z2mDevice>();
  private linkUpAt = 0;
  private readonly startedAt = Date.now();
  private scan: Scan | null = null;
  private scanning: Promise<Scan> | null = null;

  constructor(private readonly config: Config, private readonly version: string) {
    super({
      pluginId: config.homecore.pluginId,
      brokerHost: config.homecore.brokerHost,
      brokerPort: config.homecore.brokerPort,
      password: config.homecore.password,
    });
    const z = config.zigbee;
    this.link = z.mode === "own" && z.url ? this.linkTo(z.url, z.token) : null;
  }

  private linkTo(url: string, token: string): Z2mLink {
    return new Z2mLink(url, token, (level, message) => this.log(level, message), {
      onUp: () => this.onLinkUp(),
      onDown: (why) => this.onLinkDown(why),
      onMessage: (topic, payload) => this.onMessage(topic, payload),
    });
  }

  /** Built in: start the Zigbee2MQTT homeCore delivered, and connect to it. */
  private async startBuiltin(): Promise<void> {
    const z = this.config.zigbee;
    const engineDir = process.env[ENGINE_ENV];
    if (!engineDir) {
      this.builtinProblem = "no_engine";
      this.log("error", `Zigbee2MQTT was not delivered with the plugin (${ENGINE_ENV} is not set), so it cannot be run here. It comes with homeCore 0.3.20 and a runtime of that age or newer; update both, or use your own Zigbee2MQTT in Settings`);
      return;
    }
    if (!z.adapter) {
      this.builtinProblem = "no_adapter";
      this.log("warn", "No Zigbee adapter address is set, so Zigbee2MQTT is not started; set it in the plugin's Settings");
      return;
    }
    // Where the adapter is, and what chip it carries. Zigbee2MQTT cannot tell
    // a network adapter's chip by itself, so one left "as announced" is asked
    // of the adapter's own announcement on the network.
    let type = z.adapterType;
    let target = tcpTarget(z.adapter);
    const service = /^mdns:\/\/(.+)$/i.exec(z.adapter)?.[1] ?? "";
    if ((target && type === "auto") || service) {
      const found = await findAdapters().catch((e: unknown) => {
        this.log("warn", `Could not look for Zigbee adapters on the network (${e instanceof Error ? e.message : String(e)}); a runtime in a bridged container network cannot. The adapter's type must then be set in Settings`);
        return [];
      });
      const match = found.find((a) => (service ? a.service === service : a.port === target?.port && (a.ip === target?.host || a.host === target?.host)));
      if (match) {
        this.adapterAnnounced = { name: match.name, serial: match.serial };
        if (!target) target = tcpTarget(match.address);
        if (type === "auto" && match.type) {
          type = match.type;
          this.log("info", `The adapter ${match.name} at ${match.address} announces a ${match.radio} radio, so Zigbee2MQTT is started for ${type}`);
        }
      }
      if (target && type === "auto") {
        this.builtinProblem = "no_adapter_type";
        this.log("warn", `The adapter at ${z.adapter} does not announce what chip it carries${found.length ? "" : " (no Zigbee adapter was heard on the network)"}, and Zigbee2MQTT cannot tell for a network adapter, so it is not started; choose the adapter type in the plugin's Settings`);
        return;
      }
    }
    this.adapterType = type;
    this.adapterHost = target?.host ?? "";
    this.adapterTcpPort = target?.port ?? 0;
    const secrets = await linkSecrets(z.dataDir);
    // Left by a build that kept them in a file.
    rmSync(join(z.dataDir, "builtin.json"), { force: true });
    const token = secrets.token;
    // Opened to the network, the page is on the port the person chose; kept to
    // this machine, on one nobody needs to know.
    // A page port something else holds (another copy's page, say) must not
    // stop Zigbee: it runs with its page closed, and a notice names the port.
    this.pagePortTaken = z.page && (this.pageLost || !(await portFree(z.pagePort)));
    if (this.pagePortTaken && !this.pageLost) this.log("warn", `Port ${z.pagePort} for Zigbee2MQTT's own page is in use by another program, so the page is not opened; Zigbee itself runs as usual. Choose another page port in the plugin's Settings`);
    const open = z.page && !this.pagePortTaken;
    const port = open ? z.pagePort : secrets.port;
    this.builtinToken = token;
    this.engine = new Engine(
      {
        engineDir, dataDir: join(z.dataDir, "zigbee2mqtt"),
        broker: { host: this.config.homecore.brokerHost, port: this.config.homecore.brokerPort, user: this.config.homecore.pluginId, password: this.config.homecore.password },
        baseTopic: baseTopicFor(this.config.homecore.pluginId),
        adapter: z.adapter, adapterType: type, port, token, open,
      },
      (level, message) => this.log(level, message),
      () => {
        // Free when looked at, taken by the time Zigbee2MQTT listened (two
        // copies starting together): the same answer, a moment later.
        if (open && this.engine?.state === "failing" && /EADDRINUSE/.test(this.engine.why)) void this.reopenWithoutPage();
        else this.refreshNotices();
      },
    );
    this.engine.start();
    this.builtinUrl = `ws://127.0.0.1:${port}/api`;
    this.link = this.linkTo(this.builtinUrl, token);
    this.link.connect();
    if (this.adapterHost && !this.adapterWatched) {
      this.adapterWatched = true;
      void this.watchAdapter();
    }
  }

  /** Zigbee2MQTT could not listen on the page's port: run it again with the page closed, and say so. */
  private async reopenWithoutPage(): Promise<void> {
    if (this.pageLost) return;
    this.pageLost = true;
    this.log("warn", `Zigbee2MQTT could not open its own page on port ${this.config.zigbee.pagePort}: another program holds it. It is started again with the page closed, so Zigbee works; choose another page port in the plugin's Settings`);
    this.link?.close();
    this.link = null;
    const old = this.engine;
    this.engine = null;
    await old?.stop();
    try {
      await this.startBuiltin();
    } catch (e) {
      this.builtinProblem = "start_failed";
      this.log("error", `Zigbee2MQTT could not be started again with its page closed: ${(e as Error).message}. No Zigbee device can be reached; restart the plugin after fixing that`);
    }
    this.refreshNotices();
  }

  // ── The adapter's own status ───────────────────────────────────────────────

  private get adapterLogin(): Login | null {
    const z = this.config.zigbee;
    return z.adapterUser || z.adapterPassword ? { user: z.adapterUser || "admin", password: z.adapterPassword } : null;
  }

  /** Find out what kind of adapter it is, then read its status now and every 30 s. */
  private async watchAdapter(): Promise<void> {
    const host = this.config.zigbee.adapterPage || this.adapterHost;
    this.adapterDriver = (await isSmlight(host)) ? "smlight" : "generic";
    if (this.adapterDriver === "generic") {
      // No documented way to ask it anything: a link to its own page is what there is.
      this.adapterStatus = { ...emptyStatus("generic", (await hasPage(host)) ? `http://${host}/` : null), name: this.adapterAnnounced?.name ?? null, serial: this.adapterAnnounced?.serial ?? null };
      this.log("info", `The adapter at ${host} has no status interface the plugin knows; Zigbee2MQTT's own report of it is shown`);
      return;
    }
    this.log("info", `The adapter at ${host} is an SMLIGHT one; reading its status every 30 s`);
    const read = async (): Promise<void> => {
      const before = this.adapterStatus?.problem ?? null;
      const now = { ...(await readSmlight(host, this.adapterLogin)), serial: this.adapterAnnounced?.serial ?? null };
      // Keep the last good reading on screen beside the reason it went stale.
      this.adapterStatus = now.problem && this.adapterStatus && this.adapterStatus.model ? { ...this.adapterStatus, problem: now.problem, needs_login: now.needs_login } : now;
      if (now.problem !== before) {
        if (now.problem) this.log("warn", `Could not read the adapter's status at ${host}: ${now.problem}. Zigbee itself is not affected; trying again every 30 s`);
        else this.log("info", `Reading the adapter's status at ${host} again`);
      }
      this.refreshNotices();
    };
    await read();
    this.adapterTimer = setInterval(() => void read(), 30_000);
    this.adapterTimer.unref();
  }

  /** The radio Zigbee2MQTT is connected to, on an adapter that lists its radios with their ports. */
  private get adapterRadio(): AdapterStatus["radios"][number] | null {
    const radios = this.adapterStatus?.radios ?? [];
    return radios.find((r) => r.port === this.adapterTcpPort) ?? (radios.length === 1 ? radios[0] : null);
  }

  log(level: LogLevel, message: string): void {
    const threshold = this.logLevel ?? "info";
    if ((LEVEL_RANK[level] ?? 2) >= (LEVEL_RANK[threshold] ?? 2)) {
      (level === "error" ? console.error : level === "warn" ? console.warn : console.log)(`[${level}] ${message}`);
    }
    this.forwardLog(level, message);
  }

  // ── Lifecycle ──────────────────────────────────────────────────────────────

  start(): void {
    this.enableLogForwarding("info");
    mkdirSync(this.config.zigbee.dataDir, { recursive: true });
    this.scan = this.readScan();
    // Its screens (ui/): where a runtime unpacked them, else the built folder
    // beside the source.
    const ui = process.env.HC_PLUGIN_UI_DIR ?? join(dirname(fileURLToPath(import.meta.url)), "..", "ui", "dist");
    if (existsSync(join(ui, "manifest.json"))) this.withUiDir(ui, this.version);
    else this.log("warn", `no screens found in ${ui}, so the app shows its standard pages for Zigbee; build them with npm run build in ui/`);
    this.enableDevicePersistence(join(this.config.zigbee.dataDir, ".published-device-ids.json"));
    if (this.config.zigbee.mode === "builtin") {
      this.startBuiltin().catch((e: Error) => {
        this.builtinProblem = "start_failed";
        this.log("error", `Zigbee2MQTT could not be set up here: ${e.message}. No Zigbee device will appear; fix that and restart the plugin`);
        this.refreshNotices();
      });
    } else if (!this.link) {
      this.log("warn", "no Zigbee2MQTT address is set, so there is nothing to connect to; set it in the plugin's Settings");
    }
    this.link?.connect();
    this.run();
  }

  onConnect(): void {
    this.mqttUp = true;
    this.enableManagement({ version: this.version, configPath: this.config.path, capabilities: new Capabilities(ACTIONS, {
      configSchema: CONFIG_SCHEMA,
      configDescriptor: CONFIG_DESCRIPTOR,
    }) });
    this.publishPluginStatus(this.link?.connected ? "active" : "degraded");
    // A reconnect: say every device again (core may have restarted).
    for (const d of this.devices.values()) this.announce(d, true);
    if (this.synced) this.reconcileDevices(new Set(this.devices.keys()));
    this.refreshNotices();
  }

  async onStop(): Promise<void> {
    if (this.downTimer) clearTimeout(this.downTimer);
    if (this.adapterTimer) clearInterval(this.adapterTimer);
    this.link?.close();
    // Zigbee2MQTT saves its network's state as it stops: wait for it.
    await this.engine?.stop();
  }

  // ── The link ───────────────────────────────────────────────────────────────

  private onLinkUp(): void {
    this.linkUpAt = Date.now();
    this.downSince = null;
    this.downWhy = "";
    this.engine?.reached();
    if (this.downTimer) clearTimeout(this.downTimer);
    this.downTimer = null;
    if (this.mqttUp) this.publishPluginStatus("active");
    this.refreshAvailability();
    this.refreshNotices();
  }

  private onLinkDown(why: string): void {
    this.downWhy = why;
    for (const [ieee, list] of this.waiting) {
      this.waiting.delete(ieee);
      for (const w of list) w.done(false, "The connection to Zigbee2MQTT dropped before the device confirmed.");
    }
    if (this.downSince !== null) return;
    this.downSince = Date.now();
    // A restart that is over in seconds is not worth a notice that comes and goes.
    this.downTimer = setTimeout(() => {
      this.downTimer = null;
      if (this.mqttUp) this.publishPluginStatus("degraded");
      this.refreshAvailability();
      this.refreshNotices();
    }, DOWN_NOTICE_AFTER_MS);
    this.downTimer.unref?.();
  }

  /** Down for long enough that nothing can be controlled. */
  private get linkLost(): boolean {
    return !this.link?.connected && (this.downSince === null || Date.now() - this.downSince >= DOWN_NOTICE_AFTER_MS);
  }

  private onMessage(topic: string, payload: unknown): void {
    if (topic.startsWith("bridge/")) return this.onBridge(topic.slice(7), payload);
    const direct = this.byName.get(topic);
    if (direct) return this.onState(direct, (payload ?? {}) as Z2mState);
    if (topic.endsWith("/availability")) {
      const ieee = this.byName.get(topic.slice(0, -"/availability".length));
      if (!ieee) return;
      const p = payload as { state?: unknown } | string | null;
      const word = typeof p === "string" ? p : p?.state;
      this.answering.set(ieee, word === "online");
      for (const d of this.devices.values()) if (d.ieee === ieee) this.publishAvailabilityOf(d);
      this.refreshNotices();
    }
  }

  private onBridge(what: string, payload: unknown): void {
    if (what === "state") {
      const p = payload as { state?: unknown } | string | null;
      const online = (typeof p === "string" ? p : p?.state) === "online";
      if (this.bridgeOnline !== online) this.log(online ? "info" : "warn", online ? "Zigbee2MQTT says its Zigbee network is up" : "Zigbee2MQTT says it is offline: its Zigbee adapter is not working, so no device can be reached until it is");
      this.bridgeOnline = online;
      this.refreshAvailability();
      this.refreshNotices();
    } else if (what === "info") {
      const first = !this.info;
      this.info = (payload ?? {}) as Record<string, any>;
      const open = this.info.permit_join === true;
      if (open && this.pairingOpened === null) this.pairingOpened = Date.now();
      else if (!open) this.pairingOpened = null;
      if (first) this.log("info", `Zigbee2MQTT ${this.info.version ?? "?"} with a ${this.info.coordinator?.type ?? "?"} adapter on channel ${this.info.network?.channel ?? "?"}`);
      this.refreshAvailability();
      this.refreshNotices();
    } else if (what === "devices") {
      this.sync(Array.isArray(payload) ? (payload as Z2mDevice[]) : []);
    } else if (what === "groups") {
      this.groups = Array.isArray(payload) ? (payload as Group[]).filter((g) => typeof g?.id === "number" && typeof g.friendly_name === "string") : [];
      // Groups are devices too; before the device list has come there is nothing to build them from.
      if (this.synced) this.rebuild();
    } else if (what === "logging") {
      const p = (payload ?? {}) as { level?: unknown; message?: unknown };
      if (p.level === "error" && typeof p.message === "string") this.onZ2mError(p.message);
    } else if (what === "event") {
      const p = (payload ?? {}) as { type?: unknown; data?: { friendly_name?: unknown; status?: unknown; ieee_address?: unknown } };
      const name = typeof p.data?.friendly_name === "string" ? p.data.friendly_name : "a device";
      const ieee = typeof p.data?.ieee_address === "string" ? p.data.ieee_address : null;
      this.pairing.event(p.type, p.data?.status, ieee, name, Date.now());
      if (p.type === "device_joined") {
        this.log("info", `${name} joined the Zigbee network; Zigbee2MQTT is reading what it can do`);
        // Kept so the Devices screen can offer to name it; an old device that
        // only rejoined is one of these too, and is shown the same way.
        if (ieee) this.joined.set(ieee, Date.now());
      } else if (p.type === "device_leave") {
        this.log("info", `${name} left the Zigbee network`);
        if (ieee) this.joined.delete(ieee);
      }
      else if (p.type === "device_interview" && p.data?.status === "failed") this.log("warn", `Zigbee2MQTT could not read what ${name} can do; it will not work until it is paired again or read again`);
    }
  }

  /** An error Zigbee2MQTT logged: a command a device did not take says so here. */
  private onZ2mError(message: string): void {
    for (const [ieee, list] of this.waiting) {
      const name = this.z2m.get(ieee)?.friendly_name;
      if (!name || !message.includes(`'${name}'`)) continue;
      this.waiting.delete(ieee);
      for (const w of list) w.done(false, message);
      return;
    }
    this.log("debug", `Zigbee2MQTT: ${message}`);
  }

  // ── Devices ────────────────────────────────────────────────────────────────

  private readonly idFor = (local: string) => this.deviceId(local);

  private sync(list: Z2mDevice[]): void {
    this.z2m.clear();
    this.byName.clear();
    for (const z of list) {
      if (!z?.ieee_address) continue;
      this.z2m.set(z.ieee_address, z);
    }
    this.rebuild();
  }

  /** The homeCore devices that Zigbee2MQTT's devices and groups give, registered, changed or forgotten as needed. */
  private rebuild(): void {
    this.byName.clear();
    for (const z of this.z2m.values()) this.byName.set(z.friendly_name, z.ieee_address);
    this.groupDevs.clear();
    for (const g of this.groups) {
      const z = groupAsDevice(g, this.z2m);
      if (!z) continue;
      this.groupDevs.set(z.ieee_address, z);
      // A device and a group cannot share a name in Zigbee2MQTT; if they somehow do, the device keeps its messages.
      if (!this.byName.has(z.friendly_name)) this.byName.set(z.friendly_name, z.ieee_address);
    }
    const live = new Set<string>();
    for (const z of [...this.z2m.values(), ...this.groupDevs.values()]) {
      let fresh: Device[];
      try {
        fresh = devicesOf(z, this.idFor);
      } catch (e) {
        this.log("warn", `${z.friendly_name} (${z.ieee_address}) cannot be a homeCore device: ${(e as Error).message}; skipped`);
        continue;
      }
      for (const d of fresh) {
        live.add(d.id);
        const before = this.devices.get(d.id);
        this.devices.set(d.id, d);
        const changed = !before || before.name !== d.name || before.kind !== d.kind || JSON.stringify(before.schema) !== JSON.stringify(d.schema);
        this.announce(d, changed);
      }
    }
    for (const id of [...this.devices.keys()]) if (!live.has(id)) this.forget(id);
    for (const ieee of [...this.states.keys()]) if (!this.source(ieee)) { this.states.delete(ieee); this.answering.delete(ieee); }
    if (this.mqttUp) this.reconcileDevices(live);
    if (!this.synced) this.log("info", `Zigbee2MQTT reports ${Math.max(0, this.z2m.size - 1)} Zigbee device(s)${this.groupDevs.size ? ` and ${this.groupDevs.size} group(s)` : ""}, giving ${live.size} homeCore device(s)`);
    this.synced = true;
    this.refreshNotices();
  }

  /** Register (when new or changed) and publish state and availability. */
  private announce(d: Device, register: boolean): void {
    if (!this.mqttUp) return;
    if (register) {
      this.registerDeviceFull(d.id, d.name, { deviceType: d.kind });
      this.registerDeviceSchema(d.id, d.schema);
      this.published.delete(d.id);
      this.availability.delete(d.id);
    }
    this.publishChanges(d);
  }

  /** A Zigbee device, or a group standing as one, by its key. */
  private source(key: string): Z2mDevice | undefined {
    return this.z2m.get(key) ?? this.groupDevs.get(key);
  }

  private forget(id: string): void {
    this.devices.delete(id);
    this.published.delete(id);
    this.availability.delete(id);
    this.causes.delete(id);
    if (this.mqttUp) this.unregisterDevice(id);
  }

  private onState(ieee: string, patch: Z2mState): void {
    if (Date.now() - this.linkUpAt > REPLAY_MS) {
      const h = this.heard.get(ieee);
      this.heard.set(ieee, { at: Date.now(), count: (h?.count ?? 0) + 1 });
    }
    const merged = { ...(this.states.get(ieee) ?? {}), ...patch };
    // A press is a moment, not a state: it is published, then cleared, and never kept.
    const pressed = typeof patch.action === "string" && patch.action !== "";
    this.states.set(ieee, merged);
    for (const d of this.devices.values()) {
      if (d.ieee !== ieee) continue;
      this.publishChanges(d);
      if (pressed && d.schema.attributes.action && this.mqttUp) {
        this.publishStatePartial(d.id, { action: null });
        this.published.set(d.id, { ...(this.published.get(d.id) ?? {}), action: null });
      }
    }
    if (pressed) delete merged.action;
    const list = this.waiting.get(ieee);
    if (list) {
      this.waiting.delete(ieee);
      for (const w of list) w.done(true);
    }
  }

  private publishChanges(d: Device): void {
    if (!this.mqttUp) return;
    const z = this.source(d.ieee);
    if (!z) return;
    const state = stateOf(d, z, this.states.get(d.ieee) ?? {});
    const last = this.published.get(d.id);
    const cause = this.causes.get(d.id);
    const caused = cause && cause.until > Date.now() ? cause.payload : null;
    if (!last) {
      if (caused) this.publishStateForCommand(d.id, state, caused, this.pluginId);
      else this.publishState(d.id, state);
      this.published.set(d.id, state);
    } else {
      const patch: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(state)) if (JSON.stringify(v) !== JSON.stringify(last[k])) patch[k] = v;
      if (Object.keys(patch).length > 0) {
        if (caused) this.publishStatePartialForCommand(d.id, patch, caused, this.pluginId);
        else this.publishStatePartial(d.id, patch);
      }
      this.published.set(d.id, { ...last, ...state });
    }
    this.publishAvailabilityOf(d);
  }

  /** Zigbee2MQTT's availability feature: off unless it was turned on there. */
  private get availabilityOn(): boolean {
    return this.info?.config?.availability?.enabled === true;
  }

  private isAvailable(d: Device): boolean {
    if (this.linkLost || this.bridgeOnline === false) return false;
    const z = this.source(d.ieee);
    if (!z || z.interview_state === "FAILED") return false;
    // With the feature off Zigbee2MQTT never says; a device counts as answering.
    return this.availabilityOn ? (this.answering.get(d.ieee) ?? true) : true;
  }

  private publishAvailabilityOf(d: Device): void {
    if (!this.mqttUp) return;
    const up = this.isAvailable(d);
    if (this.availability.get(d.id) === up) return;
    this.publishAvailability(d.id, up);
    this.availability.set(d.id, up);
  }

  private refreshAvailability(): void {
    for (const d of this.devices.values()) this.publishAvailabilityOf(d);
  }

  // ── Notices ────────────────────────────────────────────────────────────────

  private refreshNotices(): void {
    if (!this.mqttUp) return;
    const notices: PluginNotice[] = [];
    const z = this.config.zigbee;
    if (z.mode === "builtin" && this.builtinProblem === "no_engine") {
      notices.push(PluginNotice.error("no_engine", "homeCore did not deliver Zigbee2MQTT with the plugin, so it cannot run it.", {
        remedy: "Update homeCore and this plugin's runtime to 0.3.20 or later, then install the plugin again. Or choose Use my own in Settings.",
      }));
    } else if (z.mode === "builtin" && this.builtinProblem === "no_adapter") {
      notices.push(PluginNotice.info("no_adapter", "The Zigbee adapter's address is not set yet.", {
        remedy: "In Settings, enter the address of your network Zigbee adapter, such as 192.168.1.50:6638.",
      }));
    } else if (z.mode === "builtin" && this.builtinProblem === "no_adapter_type") {
      notices.push(PluginNotice.error("no_adapter_type", "The Zigbee adapter does not say what chip it carries, so Zigbee2MQTT is not started.", {
        remedy: "In Settings, choose the adapter type. SONOFF Dongle Max and SMLIGHT M models are Silicon Labs (ember); most other SMLIGHT models are Texas Instruments (zstack).",
      }));
    } else if (z.mode === "builtin" && this.builtinProblem) {
      notices.push(PluginNotice.error("builtin_failed", "Zigbee2MQTT could not be set up in homeCore.", { remedy: "The plugin's Log says why. Fix that, then restart the plugin." }));
    } else if (z.mode === "builtin" && this.engine?.state === "failing") {
      notices.push(PluginNotice.error("engine_stopping", `Zigbee2MQTT keeps stopping: ${this.engine.why}. Zigbee devices cannot be reached; homeCore keeps starting it again.`, {
        remedy: "Check the adapter's power and network, and its address and type in Settings. The plugin's Log has everything Zigbee2MQTT said.",
      }));
    } else if (!this.link) {
      notices.push(PluginNotice.info("no_address", "Zigbee2MQTT's address is not set yet.", {
        remedy: "In Settings, enter the address you open Zigbee2MQTT's page at, such as 192.168.1.20:8080.",
      }));
    } else if (this.linkLost && this.downSince !== null) {
      notices.push(PluginNotice.error("z2m_unreachable", `Cannot reach Zigbee2MQTT at ${z.mode === "builtin" ? "its place in homeCore" : z.url}: ${this.downWhy || "no answer"}. Zigbee devices cannot be controlled until it is back; homeCore keeps trying.`, {
        remedy: /token/.test(this.downWhy)
          ? "Check the token in Settings against frontend.auth_token in Zigbee2MQTT."
          : "Check that Zigbee2MQTT is running, that its page (frontend) is turned on, and that the address in Settings is the one its page opens at.",
      }));
    } else if (this.bridgeOnline === false) {
      notices.push(PluginNotice.error("adapter_down", "Zigbee2MQTT is running, but its Zigbee adapter is not working, so no device can be reached.", {
        remedy: "Check the adapter's power and cable or network, then Zigbee2MQTT's own log.",
      }));
    }
    if (z.mode === "builtin" && this.adapterStatus?.driver === "smlight") {
      const a = this.adapterStatus;
      const radio = this.adapterRadio;
      if (a.needs_login) {
        notices.push(PluginNotice.info("adapter_login", `The adapter's own status cannot be shown: ${a.problem}. Zigbee itself is not affected.`, {
          remedy: "In Settings, under Connection, enter the login of the adapter's own page.",
        }));
      } else if (radio && radio.port !== null && radio.mode && radio.mode !== "coordinator") {
        notices.push(PluginNotice.error("adapter_mode", `The adapter's radio ${radio.n} is in ${radio.mode.replace(/_/g, " ")} mode, not coordinator, so Zigbee2MQTT cannot run a network on it.`, {
          remedy: "On the adapter's own page, set that radio to Zigbee coordinator, then restart Zigbee2MQTT from the plugin's Settings.",
        }));
      }
    }
    if (this.link?.connected && this.synced) {
      if (z.mode === "builtin" && this.pagePortTaken) {
        notices.push(PluginNotice.warning("page_port_taken", `Zigbee2MQTT's own page is not open: port ${z.pagePort} is in use by another program. Zigbee itself runs as usual.`, {
          remedy: "On the plugin's Settings tab, choose another page port and save.",
        }));
      }
      if (this.info?.restart_required) {
        notices.push(PluginNotice.info("restart_required", "Zigbee2MQTT has settings that take effect after it restarts.", { remedy: "Restart it from the plugin's Settings tab. Devices stay paired; control pauses for about 20 seconds." }));
      }
      if (!this.availabilityOn) {
        notices.push(PluginNotice.info("availability_off", "Zigbee2MQTT is not watching for devices that stop answering, so a dead device looks the same as a quiet one.", {
          remedy: "On the plugin's Settings tab, open Availability, turn on Enabled and save, then restart Zigbee2MQTT from there.",
        }));
      }
      const gone = [...this.z2m.values()].filter((d) => d.type !== "Coordinator" && this.availabilityOn && this.answering.get(d.ieee_address) === false);
      if (gone.length > 0) {
        notices.push(PluginNotice.warning("not_answering", gone.length === 1 ? `${gone[0].friendly_name} is not answering.` : `${gone.length} Zigbee devices are not answering: ${gone.slice(0, 4).map((d) => d.friendly_name).join(", ")}${gone.length > 4 ? " and more" : ""}.`, {
          remedy: "Check power or battery, and that a router (any mains powered Zigbee device) is within range.",
        }));
      }
      const unread = [...this.z2m.values()].filter((d) => d.type !== "Coordinator" && d.interview_state === "FAILED");
      if (unread.length > 0) {
        notices.push(PluginNotice.warning("interview_failed", `Zigbee2MQTT could not read what ${unread.map((d) => d.friendly_name).join(", ")} can do.`, {
          remedy: "Wake the device (press its button), then use Read again on the device's own page; or remove it and pair it again.",
        }));
      }
      if (this.z2m.size <= 1) {
        notices.push(PluginNotice.info("no_devices", "No Zigbee devices are paired yet.", { remedy: "On the plugin's Devices tab, press Add a device, then put the device in pairing mode." }));
      }
    }
    this.notices.set(notices);
  }

  // ── Commands ───────────────────────────────────────────────────────────────

  onCommand(deviceId: string, payload: Record<string, unknown>): Promise<void> {
    return this.command(deviceId, payload);
  }

  private async command(deviceId: string, payload: Record<string, unknown>): Promise<void> {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      this.log("warn", `${deviceId}: a command must be an object, not ${JSON.stringify(payload)}; dropped`);
      return this.publishCommandResult(deviceId, false, { code: "invalid", message: "A command is an object: {\"on\": true} or {\"action\": …}." });
    }
    const d = this.devices.get(deviceId);
    const z = d && this.source(d.ieee);
    if (!d || !z) {
      this.log("warn", `command for ${deviceId}, which is not a Zigbee device here; dropped`);
      return this.publishCommandResult(deviceId, false, { code: "unavailable", message: "This Zigbee device is not known to the plugin (yet); try again in a moment." });
    }
    const plan = commandFor(d, payload);
    if (plan.ignored.length) this.log("warn", `${d.name} (${deviceId}): ignoring ${plan.ignored.join(", ")}, which it cannot be set to`);
    if (plan.error) {
      this.log("warn", `${d.name} (${deviceId}): ${plan.error}; command dropped`);
      return this.publishCommandResult(deviceId, false, { code: "invalid", message: plan.error });
    }
    this.causes.set(deviceId, { payload, until: Date.now() + CAUSE_WINDOW_MS });
    const confirmed = this.confirmation(d.ieee);
    if (!this.link?.send(`${z.friendly_name}/set`, plan.set)) {
      this.causes.delete(deviceId);
      this.log("warn", `${d.name} (${deviceId}): Zigbee2MQTT is not connected (${this.downWhy || "connecting"}); command dropped`);
      return this.publishCommandResult(deviceId, false, { code: "unavailable", message: "Zigbee2MQTT is not connected; try again in a moment." });
    }
    const r = await confirmed;
    if (!r.ok) {
      this.log("warn", `${d.name} (${deviceId}) did not take ${JSON.stringify(plan.set)}: ${r.message}`);
      // Say again what it is, so nothing shows the change as made.
      this.causes.delete(deviceId);
      this.published.delete(deviceId);
      this.publishChanges(d);
      return this.publishCommandResult(deviceId, false, { code: "refused", message: `${d.name} did not take it: ${r.message}` });
    }
    const notes = [
      ...(r.message ? [r.message] : []),
      ...(plan.ignored.length ? [`Ignored ${plan.ignored.join(", ")}: ${d.name} cannot be set to it.`] : []),
    ];
    this.publishCommandResult(deviceId, true, notes.length ? { message: notes.join(" ") } : undefined);
  }

  /** The device's next state (it took the command), Zigbee2MQTT's error about it, or neither in time. */
  private confirmation(ieee: string): Promise<{ ok: boolean; message?: string }> {
    return new Promise((resolve) => {
      const w: Waiting = {
        done: (ok, message) => {
          clearTimeout(timer);
          resolve({ ok, message });
        },
      };
      const timer = setTimeout(() => {
        const list = this.waiting.get(ieee)?.filter((x) => x !== w) ?? [];
        if (list.length) this.waiting.set(ieee, list);
        else this.waiting.delete(ieee);
        // Sent, and not refused: a sleeping or slow device confirms later.
        resolve({ ok: true, message: "Sent; the device has not confirmed yet." });
      }, CONFIRM_MS);
      timer.unref?.();
      this.waiting.set(ieee, [...(this.waiting.get(ieee) ?? []), w]);
    });
  }

  // ── Plugin actions ─────────────────────────────────────────────────────────

  async onAction(action: string, params: Record<string, unknown>, _ctx: StreamContext | null, caller?: Caller | null): Promise<unknown> {
    const who = caller?.username ?? "someone";
    if (action === "status") return this.status();
    if (action === "devices") return { devices: this.listDevices() };
    if (action === "network") return this.network();
    if (action === "device") return this.detail(params);
    if (action === "groups") return this.listGroups();
    if (action === "find_adapters") {
      const adapters = await findAdapters();
      return { adapters, in_use: this.adapterHost ? `tcp://${this.adapterHost}:${this.adapterTcpPort}` : null };
    }
    if (action === "check_adapter") {
      const target = tcpTarget(adapterPort(String(params.address ?? "")));
      if (!target) throw new Error("Give a network adapter's address, such as 192.168.1.50:6638.");
      // The one Zigbee2MQTT holds may refuse anyone else: it serves one program at a time.
      if (target.host === this.adapterHost && target.port === this.adapterTcpPort && this.engine?.state === "running") return { ok: true, in_use: true };
      return { ...(await reachable(target.host, target.port)), in_use: false };
    }
    if (action === "restart_adapter") {
      if (this.adapterDriver !== "smlight") throw new Error("This adapter has no way to be restarted from here; use its own page or its power.");
      await restartSmlight(this.config.zigbee.adapterPage || this.adapterHost, this.adapterLogin);
      this.log("info", `An administrator restarted the adapter at ${this.adapterHost}; Zigbee2MQTT loses it and is started again when it is back`);
      return { restarting: true };
    }
    if (action === "page_token") {
      const z = this.config.zigbee;
      if (z.mode !== "builtin") throw new Error("homeCore does not run Zigbee2MQTT here; its page and token are your own Zigbee2MQTT's.");
      if (!z.page) throw new Error("Zigbee2MQTT's own page is not open to the network; turn it on in Settings first.");
      if (this.pagePortTaken) throw new Error(`Zigbee2MQTT's own page is not open: port ${z.pagePort} is in use by another program. Choose another page port in Settings.`);
      if (!this.builtinToken) throw new Error("Zigbee2MQTT has not been started yet, so there is no token; set the adapter in Settings first.");
      this.log("info", "The token for Zigbee2MQTT's own page was read by an administrator");
      return { token: this.builtinToken, port: z.pagePort, host: lanAddress() };
    }
    if (action === "backups") return { folder: this.backupDir, backups: this.listBackups() };
    if (action === "z2m_settings") return { connected: this.link?.connected ?? false, version: this.info?.version ?? null, restart_required: this.info?.restart_required === true, ...settingsOf(this.info?.config_schema, this.info?.config, this.config.zigbee.mode === "builtin") };
    const link = this.link;
    if (!link?.connected) throw new Error("Zigbee2MQTT is not connected.");
    if (action === "permit_join") {
      const seconds = typeof params.seconds === "number" ? Math.max(0, Math.min(254, Math.round(params.seconds))) : 240;
      const through = typeof params.through === "string" && params.through ? params.through : undefined;
      this.log("info", seconds ? `${who} opened Zigbee pairing for ${seconds} s${through ? ` through ${this.nameOf(through)}` : ""}` : `${who} closed Zigbee pairing`);
      await link.request("permit_join", { time: seconds, ...(through ? { device: through } : {}) });
      return { seconds };
    }
    if (action === "rename_device") {
      const z = this.known(params.address);
      const name = String(params.name ?? "").trim();
      if (!name) throw new Error("Give the new name.");
      this.log("info", `${who} renamed ${z.friendly_name} (${z.ieee_address}) to ${name}`);
      await link.request("device/rename", { from: z.ieee_address, to: name });
      return { name };
    }
    if (action === "remove_device") {
      const z = this.known(params.address);
      const force = params.force === true;
      this.log("info", `${who} removed ${z.friendly_name} (${z.ieee_address}) from the Zigbee network${force ? ", without waiting for it to answer" : ""}`);
      await link.request("device/remove", { id: z.ieee_address, force }, 40_000);
      return { removed: z.ieee_address };
    }
    if (action === "set_device_options") {
      const z = this.known(params.address);
      const offered = new Set(optionsOf(z).options.map((o) => o.key));
      const asked = params.options && typeof params.options === "object" ? (params.options as Record<string, unknown>) : {};
      const options = Object.fromEntries(Object.entries(asked).filter(([k]) => offered.has(k)));
      const refused = Object.keys(asked).filter((k) => !offered.has(k));
      if (refused.length) throw new Error(`${z.friendly_name}'s model has no option called ${refused.join(", ")}.`);
      if (!Object.keys(options).length) throw new Error("Give at least one option to set.");
      this.log("info", `${who} set ${z.friendly_name}'s options: ${Object.entries(options).map(([k, v]) => `${k} = ${JSON.stringify(v)}`).join(", ")}`);
      const data = (await link.request("device/options", { id: z.ieee_address, options })) as { restart_required?: unknown } | null;
      return { options, restart_required: data?.restart_required === true };
    }
    if (action === "read_device_again") {
      const z = this.known(params.address);
      this.log("info", `${who} asked Zigbee2MQTT to read ${z.friendly_name} again`);
      await link.request("device/interview", { id: z.ieee_address }, 90_000);
      return { read: z.ieee_address };
    }
    if (action === "set_up_device") {
      const z = this.known(params.address);
      this.log("info", `${who} asked Zigbee2MQTT to set ${z.friendly_name} up again`);
      await link.request("device/configure", { id: z.ieee_address }, 60_000);
      return { set_up: z.ieee_address };
    }
    if (action === "bind" || action === "unbind") {
      const from = this.known(params.from);
      const to = String(params.to ?? "");
      const target = this.z2m.get(to);
      const group = target ? undefined : this.groups.find((g) => g.friendly_name === to);
      if (!target && !group) throw new Error(`Nothing to bind to is called ${JSON.stringify(to)}: give a device's Zigbee address or a group's name.`);
      const clusters = Array.isArray(params.clusters) ? params.clusters.filter((c): c is string => typeof c === "string" && BINDABLE.includes(c)) : [];
      const toName = target?.friendly_name ?? `the group ${group!.friendly_name}`;
      this.log("info", action === "bind" ? `${who} bound ${from.friendly_name} to ${toName}` : `${who} removed the binding from ${from.friendly_name} to ${toName}`);
      const data = (await link.request(`device/${action}`, {
        from: from.ieee_address, to: target ? target.ieee_address : group!.friendly_name,
        ...(clusters.length ? { clusters } : {}),
        ...(typeof params.from_endpoint === "string" && params.from_endpoint ? { from_endpoint: params.from_endpoint } : {}),
      }, 30_000)) as { clusters?: unknown; failed?: unknown } | null;
      const failed = Array.isArray(data?.failed) ? data.failed.map(String) : [];
      if (failed.length) this.log("warn", `${from.friendly_name} did not take ${failed.join(", ")} when ${action === "bind" ? "binding" : "unbinding"} ${toName}; the rest was done. A battery device must be awake: press its button and try again`);
      return { done: Array.isArray(data?.clusters) ? data.clusters.map(String) : [], failed };
    }
    if (action === "set_reporting") {
      const z = this.known(params.address);
      const min = Number(params.min), max = Number(params.max);
      if (!Number.isInteger(min) || !Number.isInteger(max) || min < 0 || max < 1 || max > 65534 || min > max) throw new Error("Give whole seconds, with the shortest time no longer than the longest.");
      const cluster = String(params.cluster ?? ""), attribute = String(params.attribute ?? "");
      if (!reportingOf(z).some((r) => r.cluster === cluster && r.attribute === attribute)) throw new Error(`${z.friendly_name} does not report ${attribute} of ${cluster}.`);
      this.log("info", `${who} set ${z.friendly_name} to report ${attribute} (${cluster}) every ${min} to ${max} s`);
      await link.request("device/reporting/configure", {
        id: z.ieee_address, cluster, attribute, minimum_report_interval: min, maximum_report_interval: max,
        ...(typeof params.endpoint === "string" && params.endpoint ? { endpoint: Number(params.endpoint) || params.endpoint } : {}),
        ...(typeof params.change === "number" ? { reportable_change: params.change } : {}),
      }, 30_000);
      return { min, max };
    }
    if (action === "check_firmware") {
      const z = this.known(params.address);
      this.log("info", `${who} checked ${z.friendly_name} for new firmware`);
      const data = (await link.request("device/ota_update/check", { id: z.ieee_address }, 60_000)) as { update_available?: unknown } | null;
      return { update_available: data?.update_available === true };
    }
    if (action === "update_firmware") {
      const z = this.known(params.address);
      if (this.updating.has(z.ieee_address)) throw new Error(`${z.friendly_name} is already being updated.`);
      this.log("info", `${who} started a firmware update of ${z.friendly_name}; it can take over an hour, and the device may not answer meanwhile`);
      this.updating.add(z.ieee_address);
      // Not waited for: it runs long past any request. How it ends is logged, and the device's own state says how far it is.
      link.request("device/ota_update/update", { id: z.ieee_address }, 3 * 3_600_000)
        .then(() => this.log("info", `${z.friendly_name}'s firmware is updated`))
        .catch((e: Error) => this.log("warn", `${z.friendly_name}'s firmware update did not finish: ${e.message}. The device keeps its old firmware; wake it (a battery device) and start the update again`))
        .finally(() => this.updating.delete(z.ieee_address));
      return { started: true };
    }
    if (action === "add_install_code") {
      const code = String(params.code ?? "").trim();
      if (code.length < 8) throw new Error("Give the install code as printed on the device or read from its QR code.");
      // The code is a secret of the device: it is not logged.
      this.log("info", `${who} added a device's install code and opened pairing for 240 s`);
      await link.request("install_code/add", { value: code });
      await link.request("permit_join", { time: 240 });
      return { seconds: 240 };
    }
    if (action === "backup") {
      this.log("info", `${who} started a backup of Zigbee2MQTT's data`);
      const data = (await link.request("backup", {}, 120_000)) as { zip?: unknown } | null;
      if (typeof data?.zip !== "string" || !data.zip) throw new Error("Zigbee2MQTT answered without a backup; its adapter may not support one.");
      mkdirSync(this.backupDir, { recursive: true });
      const name = `zigbee2mqtt-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}.zip`;
      writeFileSync(join(this.backupDir, name), Buffer.from(data.zip, "base64"), { mode: 0o600 });
      // The newest five: each holds the network's key, so old ones are not left lying about.
      for (const old of this.listBackups().slice(5)) rmSync(join(this.backupDir, old.name), { force: true });
      this.log("info", `Zigbee2MQTT's data is backed up to ${join(this.backupDir, name)}`);
      return { name, folder: this.backupDir, backups: this.listBackups() };
    }
    if (action === "set_z2m_settings") {
      const { sections } = settingsOf(this.info?.config_schema, this.info?.config, this.config.zigbee.mode === "builtin");
      const changes = params.changes && typeof params.changes === "object" ? (params.changes as Record<string, unknown>) : {};
      const options = optionsFor(changes, sections);
      // Names only: a password is among them.
      this.log("info", `${who} changed Zigbee2MQTT's settings: ${Object.keys(changes).join(", ")}`);
      const data = (await link.request("options", { options })) as { restart_required?: unknown } | null;
      const restart = data?.restart_required === true;
      if (restart) this.log("info", "Zigbee2MQTT says the change takes effect after it restarts");
      return { changed: Object.keys(changes), restart_required: restart };
    }
    if (action === "add_group") {
      const name = String(params.name ?? "").trim();
      if (!name) throw new Error("Give the group a name.");
      this.log("info", `${who} made the Zigbee group ${name}`);
      await link.request("group/add", { friendly_name: name });
      return { name };
    }
    if (action === "rename_group" || action === "remove_group" || action === "add_to_group" || action === "remove_from_group" || action === "group_scene") {
      const g = this.groups.find((x) => x.friendly_name === params.group);
      if (!g) throw new Error(`No Zigbee group is called ${JSON.stringify(params.group)}.`);
      if (action === "rename_group") {
        const name = String(params.name ?? "").trim();
        if (!name) throw new Error("Give the new name.");
        this.log("info", `${who} renamed the Zigbee group ${g.friendly_name} to ${name}`);
        await link.request("group/rename", { from: g.friendly_name, to: name });
        return { name };
      }
      if (action === "remove_group") {
        this.log("info", `${who} removed the Zigbee group ${g.friendly_name}; its members stay paired`);
        await link.request("group/remove", { id: g.friendly_name });
        return { removed: g.friendly_name };
      }
      if (action === "group_scene") {
        const what = params.do;
        const scenes = g.scenes ?? [];
        if (what === "save") {
          const name = String(params.name ?? "").trim();
          if (!name) throw new Error("Give the scene a name.");
          const id = Math.max(0, ...scenes.map((x) => x.id)) + 1;
          this.log("info", `${who} saved what ${g.friendly_name} is set to as its scene ${name}`);
          if (!link.send(`${g.friendly_name}/set`, { scene_store: { ID: id, name } })) throw new Error("Zigbee2MQTT is not connected.");
          return { scene: id, name };
        }
        const scene = scenes.find((x) => x.id === params.scene);
        if (!scene) throw new Error(`${g.friendly_name} has no scene numbered ${JSON.stringify(params.scene)}.`);
        this.log("info", what === "remove" ? `${who} removed ${g.friendly_name}'s scene ${scene.name}` : `${who} recalled ${g.friendly_name}'s scene ${scene.name}`);
        if (!link.send(`${g.friendly_name}/set`, what === "remove" ? { scene_remove: scene.id } : { scene_recall: scene.id })) throw new Error("Zigbee2MQTT is not connected.");
        return { scene: scene.id };
      }
      const z = this.known(params.address);
      if (action === "add_to_group" && !groupable(z)) throw new Error(`${z.friendly_name} cannot be switched, so it cannot be in a group.`);
      this.log("info", action === "add_to_group" ? `${who} added ${z.friendly_name} to the Zigbee group ${g.friendly_name}` : `${who} took ${z.friendly_name} out of the Zigbee group ${g.friendly_name}`);
      await link.request(action === "add_to_group" ? "group/members/add" : "group/members/remove", { group: g.friendly_name, device: z.ieee_address }, 30_000);
      return { group: g.friendly_name, device: z.ieee_address };
    }
    if (action === "scan_network") {
      // One at a time: a second person pressing Scan waits for the first.
      if (!this.scanning) {
        this.log("info", `${who} started a scan of the Zigbee network's links; this can take a few minutes`);
        this.scanning = link.request("networkmap", { type: "raw", routes: false }, SCAN_TIMEOUT_MS)
          .then((data) => {
            const scan = scanFrom((data as { value?: unknown } | null)?.value);
            this.scan = scan;
            this.writeScan(scan);
            this.log(scan.failed.length ? "warn" : "info", `the scan found ${scan.links.length} link(s)${scan.failed.length ? `; ${scan.failed.map((a) => this.nameOf(a)).join(", ")} did not answer it, so their links are missing` : ""}`);
            return scan;
          })
          .catch((e: Error) => {
            this.log("warn", `the scan of the Zigbee network failed: ${e.message}. The last scan's links are kept; try again when the network is quiet`);
            throw e;
          })
          .finally(() => { this.scanning = null; });
      }
      await this.scanning;
      return this.network();
    }
    if (action === "restart") {
      this.log("info", `${who} restarted Zigbee2MQTT`);
      await link.request("restart");
      return { restarting: true };
    }
    throw new Error(`hc-zigbee has no action "${action}"`);
  }

  private known(address: unknown): Z2mDevice {
    const z = typeof address === "string" ? this.z2m.get(address) : undefined;
    if (!z || z.type === "Coordinator") throw new Error(`No Zigbee device has the address ${JSON.stringify(address)}.`);
    return z;
  }

  private get backupDir(): string {
    return join(this.config.zigbee.dataDir, "backups");
  }

  private listBackups(): { name: string; at: string; bytes: number }[] {
    if (!existsSync(this.backupDir)) return [];
    return readdirSync(this.backupDir).filter((n) => /^zigbee2mqtt-.*\.zip$/.test(n)).map((name) => {
      const st = statSync(join(this.backupDir, name));
      return { name, at: st.mtime.toISOString(), bytes: st.size };
    }).sort((a, b) => b.at.localeCompare(a.at));
  }

  /** Every group, with what the Groups tab draws. */
  private listGroups(): Record<string, unknown> {
    const groups = this.groups.map((g) => {
      const key = groupKey(g.id);
      const device = [...this.devices.values()].find((d) => d.ieee === key);
      const members = (g.members ?? []).map((m) => {
        const z = this.z2m.get(m.ieee_address);
        const mine = [...this.devices.values()].filter((d) => d.ieee === m.ieee_address);
        return { address: m.ieee_address, name: z?.friendly_name ?? m.ieee_address, model: [z?.definition?.vendor, z?.definition?.model].filter(Boolean).join(" ") || null, endpoint: m.endpoint, devices: mine.map((d) => ({ id: d.id, name: d.name, kind: d.kind })) };
      });
      // The remotes and switches bound to it: they run it without homeCore.
      const controlled_by: { address: string; name: string }[] = [];
      for (const z of this.z2m.values()) {
        const eps = (z as Z2mDevice & { endpoints?: Record<string, { bindings?: { target?: { type?: string; id?: number } }[] }> }).endpoints ?? {};
        if (Object.values(eps).some((e) => (e.bindings ?? []).some((b) => b.target?.type === "group" && b.target.id === g.id))) controlled_by.push({ address: z.ieee_address, name: z.friendly_name });
      }
      return { id: g.id, name: g.friendly_name, device: device ? { id: device.id, kind: device.kind } : null, members, scenes: g.scenes ?? [], controlled_by };
    });
    const can_join = [...this.z2m.values()].filter(groupable).map((z) => ({ address: z.ieee_address, name: z.friendly_name, kind: [...this.devices.values()].find((d) => d.ieee === z.ieee_address)?.kind ?? null }));
    return { connected: this.link?.connected ?? false, groups, can_join };
  }

  /** One device in full, named by its homeCore id or its Zigbee address. */
  private detail(params: Record<string, unknown>): Record<string, unknown> {
    const address = typeof params.address === "string" ? params.address : typeof params.id === "string" ? this.devices.get(params.id)?.ieee : undefined;
    // A group's own device: who is in it; the Groups tab manages it.
    const group = this.groups.find((g) => groupKey(g.id) === address);
    if (group) return { group: { name: group.friendly_name, members: (group.members ?? []).map((m) => this.nameOf(m.ieee_address)) } };
    const z = this.known(address);
    const all = this.network();
    const node = (all.nodes as Record<string, unknown>[]).find((n) => n.address === z.ieee_address) ?? {};
    const set = (this.info?.config?.devices?.[z.ieee_address] ?? {}) as Record<string, unknown>;
    const { options, skipped } = optionsOf(z, set);
    // The way to the coordinator, nearest first, from the last scan.
    const parentOf = new Map((all.nodes as { address: string; parent: string | null }[]).map((n) => [n.address.toLowerCase(), n.parent]));
    const path: string[] = [];
    for (let at = parentOf.get(z.ieee_address.toLowerCase()) ?? null, n = 0; at && n < 12; at = parentOf.get(at) ?? null, n++) {
      const hop = [...this.z2m.values()].find((d) => d.ieee_address.toLowerCase() === at);
      if (!hop || hop.type === "Coordinator") break;
      path.push(hop.friendly_name);
    }
    return {
      ...node,
      connected: this.link?.connected ?? false,
      firmware: z.software_build_id ?? null,
      firmware_date: z.date_code ?? null,
      path,
      placed: parentOf.get(z.ieee_address.toLowerCase()) != null,
      options, options_skipped: skipped,
      bindings: bindingsOf(z, this.z2m.values(), this.groups),
      can_bind: bindableOf(z),
      bind_to: {
        devices: [...this.z2m.values()].filter((d) => d.type !== "Coordinator" && d.ieee_address !== z.ieee_address).map((d) => ({ address: d.ieee_address, name: d.friendly_name })),
        groups: this.groups.map((g) => g.friendly_name),
      },
      reporting: reportingOf(z),
      endpoints: endpointsOf(z),
      raw: this.states.get(z.ieee_address) ?? {},
      restart_required: this.info?.restart_required === true,
    };
  }

  private nameOf(address: string): string {
    return this.z2m.get(address)?.friendly_name ?? address;
  }

  private status(): Record<string, unknown> {
    const i = this.info;
    return {
      mode: this.config.zigbee.mode,
      address: this.config.zigbee.mode === "builtin" ? (this.config.zigbee.adapter || null) : (this.config.zigbee.url || null),
      engine: this.config.zigbee.mode === "builtin"
        ? { delivered: Boolean(process.env[ENGINE_ENV]), state: this.engine?.state ?? "stopped", version: this.engine?.version ?? null, problem: this.engine?.why || null, adapter: this.config.zigbee.adapter || null, adapter_type: this.adapterType === "auto" ? this.config.zigbee.adapterType : this.adapterType, host: this.adapterHost || null, port: this.adapterTcpPort || null, own: this.adapterStatus ? { ...this.adapterStatus, radio: this.adapterRadio?.n ?? null } : null, page: this.config.zigbee.page && !this.pagePortTaken ? { port: this.config.zigbee.pagePort, host: lanAddress() } : null, page_port: this.config.zigbee.pagePort, page_port_default: defaultPagePort(this.config.homecore.pluginId), page_port_taken: this.pagePortTaken }
        : null,
      connected: this.link?.connected ?? false,
      problem: this.link?.connected ? null : (this.downWhy || null),
      adapter_online: this.bridgeOnline,
      version: i?.version ?? null,
      coordinator: i?.coordinator?.type ?? null,
      coordinator_firmware: coordinatorFirmware(i?.coordinator?.meta),
      channel: i?.network?.channel ?? null,
      pairing_open: i?.permit_join === true,
      pairing_ends: i?.permit_join_end ?? null,
      pairing_opened: this.pairingOpened,
      // Each device that tried to join lately, and how far it got.
      pairing: this.pairing.list(Date.now()).map((e) => {
        const z = this.z2m.get(e.address);
        return {
          address: e.address,
          name: z?.friendly_name ?? e.name,
          model: [z?.definition?.vendor ?? z?.manufacturer, z?.definition?.model ?? z?.model_id].filter(Boolean).join(" ") || null,
          description: z?.definition?.description ?? null,
          supported: z ? z.supported !== false : null,
          stage: e.stage,
          first: e.first,
          at: e.at,
          kinds: [...this.devices.values()].filter((d) => d.ieee === e.address).map((d) => d.kind),
        };
      }),
      restart_required: i?.restart_required === true,
      availability_on: this.availabilityOn,
      devices: Math.max(0, this.z2m.size - 1),
    };
  }

  private get scanFile(): string {
    return join(this.config.zigbee.dataDir, "network-scan.json");
  }

  private readScan(): Scan | null {
    if (!existsSync(this.scanFile)) return null;
    try {
      const scan = scanFromFile(readFileSync(this.scanFile, "utf8"));
      if (!scan) this.log("warn", `the kept network scan in ${this.scanFile} is not readable as one, so the map has no links until the next scan`);
      return scan;
    } catch (e) {
      this.log("warn", `could not read the kept network scan ${this.scanFile}: ${(e as Error).message}. The map has no links until the next scan`);
      return null;
    }
  }

  private writeScan(scan: Scan): void {
    try {
      writeFileSync(this.scanFile, JSON.stringify(scan));
    } catch (e) {
      this.log("warn", `could not keep the network scan in ${this.scanFile}: ${(e as Error).message}. It shows until the plugin restarts; check that the folder can be written`);
    }
  }

  /** The network for the map: nodes always current, links from the last scan. */
  private network(): Record<string, unknown> {
    const coordinator = [...this.z2m.values()].find((z) => z.type === "Coordinator") ?? null;
    const known = new Set([...this.z2m.keys()].map((a) => a.toLowerCase()));
    const parents = parentsOf(this.scan, known, coordinator?.ieee_address.toLowerCase() ?? null);
    return {
      connected: this.link?.connected ?? false,
      coordinator: coordinator ? { address: coordinator.ieee_address, adapter: this.info?.coordinator?.type ?? null, channel: this.info?.network?.channel ?? null } : null,
      nodes: this.listDevices().map((d) => {
        const h = this.heard.get(d.address as string);
        return { ...d, heard_at: h ? new Date(h.at).toISOString() : null, messages: h?.count ?? 0, parent: parents[(d.address as string).toLowerCase()] ?? null };
      }),
      links: (this.scan?.links ?? []).filter((l) => known.has(l.from) && known.has(l.to)),
      scanned_at: this.scan?.at ?? null,
      scan_failed: this.scan?.failed ?? [],
      scanning: this.scanning !== null,
      since: new Date(this.startedAt).toISOString(),
    };
  }

  private listDevices(): Record<string, unknown>[] {
    return [...this.z2m.values()].filter((z) => z.type !== "Coordinator").map((z) => {
      const s = this.states.get(z.ieee_address) ?? {};
      const mine = [...this.devices.values()].filter((d) => d.ieee === z.ieee_address);
      return {
        address: z.ieee_address,
        name: z.friendly_name,
        vendor: z.definition?.vendor ?? z.manufacturer ?? null,
        model: z.definition?.model ?? z.model_id ?? null,
        description: z.definition?.description ?? null,
        role: z.type,
        power_source: z.power_source ?? null,
        supported: z.supported !== false,
        read: z.interview_state ?? (z.interview_completed ? "SUCCESSFUL" : "PENDING"),
        disabled: z.disabled === true,
        answering: mine[0] ? this.isAvailable(mine[0]) : null,
        link_quality: typeof s.linkquality === "number" ? s.linkquality : null,
        battery_pct: typeof s.battery === "number" ? s.battery : null,
        last_seen: s.last_seen ?? null,
        joined_at: joinedAt(this.joined.get(z.ieee_address)),
        firmware_update: firmwareOf(z, s),
        devices: mine.map((d) => ({ id: d.id, name: d.name, kind: d.kind })),
      };
    });
  }
}
