// The part of multicast-dns this plugin uses (it ships no types of its own).
declare module "multicast-dns" {
  interface Record {
    name: string;
    type: string;
    data: unknown;
  }
  interface Mdns {
    on(event: "response", listener: (response: { answers: Record[]; additionals?: Record[] }) => void): void;
    on(event: "error", listener: (error: Error) => void): void;
    query(questions: { name: string; type: string }[]): void;
    destroy(): void;
  }
  export default function mdns(options?: object): Mdns;
}
