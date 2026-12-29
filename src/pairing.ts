// What happened to each device that tried to join, for the screens to show
// while pairing is open: found, being read, added, could not be read, left.
// Zigbee2MQTT says each of these once on bridge/event; this keeps the latest.

export type PairStage = "found" | "reading" | "added" | "failed" | "left";

export interface PairEntry {
  address: string;
  /** Zigbee2MQTT's name for it when it last said something. */
  name: string;
  stage: PairStage;
  /** When it was first seen in this run of events, and when its stage last changed. */
  first: number;
  at: number;
}

/** How long an entry is shown after its last change. */
export const PAIR_KEEP_MS = 15 * 60_000;
const MOST = 20;

export class PairingLog {
  private readonly entries = new Map<string, PairEntry>();

  /**
   * Take one bridge/event. Returns the entry when the event changed something.
   * A device that only announces itself (it woke or was plugged back in) is
   * not pairing, so announces are left out.
   */
  event(type: unknown, status: unknown, address: string | null, name: string, now: number): PairEntry | null {
    if (!address) return null;
    const stage: PairStage | null =
      type === "device_joined" ? "found"
        : type === "device_leave" ? "left"
          : type !== "device_interview" ? null
            : status === "started" ? "reading"
              : status === "successful" ? "added"
                : status === "failed" ? "failed"
                  : null;
    if (!stage) return null;
    const was = this.entries.get(address);
    // A device that joins again starts over; anything else carries on.
    const first = was && stage !== "found" && now - was.at < PAIR_KEEP_MS ? was.first : now;
    const entry = { address, name, stage, first, at: now };
    this.entries.delete(address);
    this.entries.set(address, entry);
    while (this.entries.size > MOST) this.entries.delete(this.entries.keys().next().value as string);
    return entry;
  }

  /** The entries still worth showing, newest first. */
  list(now: number): PairEntry[] {
    for (const [k, e] of this.entries) if (now - e.at >= PAIR_KEEP_MS) this.entries.delete(k);
    return [...this.entries.values()].sort((a, b) => b.at - a.at);
  }
}
