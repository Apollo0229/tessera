import * as Y from "yjs";
import { applyAwarenessUpdate, encodeAwarenessUpdate, removeAwarenessStates, type Awareness } from "y-protocols/awareness";

type Message =
  /** "Here is what I have; send me what I'm missing." `reply` stops the exchange after one round. */
  | { type: "hello"; from: number; stateVector: Uint8Array; reply: boolean }
  | { type: "sync"; from: number; to: number; update: Uint8Array }
  | { type: "update"; from: number; update: Uint8Array }
  | { type: "awareness"; from: number; update: Uint8Array }
  | { type: "leave"; from: number };

type AwarenessChange = { added: number[]; updated: number[]; removed: number[] };

// The engine compiles without browser types; this is the part of BroadcastChannel it
// uses. Browsers and Node (18+) both provide the real thing at runtime.
type Channel = { postMessage(message: Message): void; close(): void; onmessage: ((event: { data: Message }) => void) | null };
declare const BroadcastChannel: new (name: string) => Channel;

/**
 * Syncs a Yjs document, and who is here (awareness), between tabs of the same
 * browser over a BroadcastChannel: no server involved, which is what lets the
 * demo collaborate on a static host.
 *
 * Connecting runs the usual two-step sync with every tab already there: each side
 * sends its state vector, the other replies with exactly the updates that are
 * missing. After that, every local update is broadcast as it happens. Going
 * offline keeps editing the local document; reconnecting repeats the exchange,
 * and Yjs merges both sides' edits.
 */
export class BroadcastProvider {
  readonly doc: Y.Doc;
  readonly awareness: Awareness;
  readonly name: string;
  #channel: Channel | null = null;

  constructor(doc: Y.Doc, awareness: Awareness, name: string) {
    this.doc = doc;
    this.awareness = awareness;
    this.name = name;
  }

  get connected(): boolean {
    return this.#channel !== null;
  }

  connect(): void {
    if (this.#channel) return;
    this.#channel = new BroadcastChannel(this.name);
    this.#channel.onmessage = (event) => this.#receive(event.data);
    this.doc.on("update", this.#onUpdate);
    this.awareness.on("update", this.#onAwareness);
    this.#post({ type: "hello", from: this.doc.clientID, stateVector: Y.encodeStateVector(this.doc), reply: false });
    this.#postAwareness();
  }

  /** Stops syncing. The others are told this user left; their cursors disappear from here too. */
  disconnect(): void {
    if (!this.#channel) return;
    this.#post({ type: "leave", from: this.doc.clientID });
    this.doc.off("update", this.#onUpdate);
    this.awareness.off("update", this.#onAwareness);
    this.#channel.close();
    this.#channel = null;
    const others = [...this.awareness.getStates().keys()].filter((id) => id !== this.doc.clientID);
    removeAwarenessStates(this.awareness, others, this);
  }

  #post(message: Message): void {
    this.#channel?.postMessage(message);
  }

  #postAwareness(): void {
    this.#post({ type: "awareness", from: this.doc.clientID, update: encodeAwarenessUpdate(this.awareness, [this.doc.clientID]) });
  }

  #receive(message: Message): void {
    if (message.from === this.doc.clientID) return;
    switch (message.type) {
      case "hello":
        this.#post({ type: "sync", from: this.doc.clientID, to: message.from, update: Y.encodeStateAsUpdate(this.doc, message.stateVector) });
        if (!message.reply) {
          this.#post({ type: "hello", from: this.doc.clientID, stateVector: Y.encodeStateVector(this.doc), reply: true });
          this.#postAwareness();
        }
        break;
      case "sync":
        if (message.to === this.doc.clientID) Y.applyUpdate(this.doc, message.update, this);
        break;
      case "update":
        Y.applyUpdate(this.doc, message.update, this);
        break;
      case "awareness":
        applyAwarenessUpdate(this.awareness, message.update, this);
        break;
      case "leave":
        removeAwarenessStates(this.awareness, [message.from], this);
        break;
    }
  }

  #onUpdate = (update: Uint8Array, origin: unknown) => {
    if (origin !== this) this.#post({ type: "update", from: this.doc.clientID, update });
  };

  // Only this user's own state goes out; other people's states reach every tab from them directly.
  #onAwareness = ({ added, updated, removed }: AwarenessChange, origin: unknown) => {
    if (origin === this) return;
    const id = this.doc.clientID;
    if (added.includes(id) || updated.includes(id) || removed.includes(id)) this.#postAwareness();
  };
}
