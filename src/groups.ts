// Zigbee groups. A group switches its members in one radio message, so they
// change together; Zigbee2MQTT keeps its state like a device's. In homeCore
// a group with members is a device of its members' kind (three lights make
// a light), and the Groups tab manages who is in it.
import type { Expose, Z2mDevice } from "./expose.js";
import type { Group } from "./detail.js";

/** A group's key where devices are keyed by Zigbee address. */
export const groupKey = (id: number): string => `group_${id}`;

// What a group can be, most capable first.
const TYPES = ["light", "switch", "cover"];

/**
 * The group as Zigbee2MQTT would list a device, so it becomes a homeCore
 * device the same way: of its members' kind, with every feature any member
 * of that kind has. Null when no member can be switched (an empty group, or
 * one of sensors only).
 */
export function groupAsDevice(g: Group, devices: Map<string, Z2mDevice>): Z2mDevice | null {
  const members = (g.members ?? []).map((m) => devices.get(m.ieee_address)).filter((z): z is Z2mDevice => !!z);
  const typed = members.flatMap((z) => (z.definition?.exposes ?? []).filter((e) => TYPES.includes(e.type) && e.features));
  const type = TYPES.find((t) => typed.some((e) => e.type === t));
  if (!type) return null;
  const features = new Map<string, Expose>();
  for (const e of typed) {
    if (e.type !== type) continue;
    for (const f of e.features ?? []) {
      if (!f.name || features.has(f.name)) continue;
      // One gang of a switch calls its state "state_left"; the group's is plain "state".
      const { endpoint: _endpoint, ...rest } = f;
      features.set(f.name, f.endpoint && f.property && f.property !== f.name ? { ...rest, property: f.name } : rest);
    }
  }
  const count = (g.members ?? []).length;
  return {
    ieee_address: groupKey(g.id), friendly_name: g.friendly_name, type: "Group", supported: true, interview_completed: true, interview_state: "SUCCESSFUL",
    definition: { vendor: "Zigbee", model: "Group", description: `${count} ${count === 1 ? "device" : "devices"} switched together`, exposes: [{ type, features: [...features.values()] }] },
  };
}

/** Which devices can join a group: the ones that can be switched. */
export const groupable = (z: Z2mDevice): boolean => z.type !== "Coordinator" && (z.definition?.exposes ?? []).some((e) => TYPES.includes(e.type));
