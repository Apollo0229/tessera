import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import { IndexeddbPersistence } from "y-indexeddb";
import { WebsocketProvider } from "y-websocket";
import { bindEditStore, BroadcastProvider, type CellInput, type EditStore, type PeerUser, type Presence } from "@tessera/grid";

/** Someone else in the room. `id` is their Yjs client id, unique per tab. */
export type Peer = { id: number; user: PeerUser } & Presence;

export type ServerStatus = "off" | "connecting" | "connected" | "disconnected";

export type CollabSnapshot = {
  online: boolean;
  /** True once edits saved in this browser have loaded. */
  restored: boolean;
  server: ServerStatus;
  peers: readonly Peer[];
};

type LocalState = { user: PeerUser } & Presence;

/**
 * One shared sheet: the Yjs document behind an edit store, and the ways it reaches other people.
 *
 * - Tabs of the same browser sync directly over a BroadcastChannel (no server).
 * - IndexedDB keeps the document in this browser, so edits made offline survive a
 *   reload and are merged in when the tab next goes online.
 * - With a sync server configured, other browsers and machines join through it.
 */
export class CollabSession {
  readonly doc = new Y.Doc();
  readonly awareness = new Awareness(this.doc);
  #tabs: BroadcastProvider;
  #persistence: IndexeddbPersistence;
  #server: WebsocketProvider | null = null;
  #unbind: () => void;
  #listeners = new Set<() => void>();
  #snapshot: CollabSnapshot;
  #user: PeerUser;
  #lastPresence = "";

  constructor(edits: EditStore, options: { room: string; user: PeerUser; serverUrl: string | null }) {
    const name = `tessera:${options.room}:${edits.dataset.rowCount}`;
    this.#user = options.user;
    this.#snapshot = { online: true, restored: false, server: options.serverUrl ? "connecting" : "off", peers: [] };

    this.#unbind = bindEditStore(edits, this.doc.getMap<CellInput>("cells"));
    this.#persistence = new IndexeddbPersistence(name, this.doc);
    void this.#persistence.whenSynced.then(() => this.#update({ restored: true }));

    this.awareness.setLocalState({ user: this.#user, cursor: null, selection: null, editing: false } satisfies LocalState);
    this.awareness.on("change", this.#onAwareness);

    this.#tabs = new BroadcastProvider(this.doc, this.awareness, name);
    this.#tabs.connect();

    if (options.serverUrl) {
      this.#server = new WebsocketProvider(options.serverUrl, name, this.doc, { awareness: this.awareness });
      this.#server.on("status", ({ status }: { status: string }) =>
        this.#update({ server: status === "connected" ? "connected" : status === "connecting" ? "connecting" : "disconnected" }),
      );
    }
    window.addEventListener("pagehide", this.#leave);
  }

  get snapshot(): CollabSnapshot {
    return this.#snapshot;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** Shares where this user is. Unchanged presence isn't resent. */
  setPresence(presence: Presence): void {
    const key = JSON.stringify(presence);
    if (key === this.#lastPresence) return;
    this.#lastPresence = key;
    this.awareness.setLocalState({ user: this.#user, ...presence } satisfies LocalState);
  }

  /** Offline keeps editing the local document; going back online merges both ways. */
  setOnline(online: boolean): void {
    if (online === this.#snapshot.online) return;
    if (online) {
      this.#tabs.connect();
      this.#server?.connect();
    } else {
      this.#tabs.disconnect();
      this.#server?.disconnect();
    }
    this.#update({ online });
  }

  destroy(): void {
    window.removeEventListener("pagehide", this.#leave);
    this.#leave();
    this.awareness.off("change", this.#onAwareness);
    this.#unbind();
    this.#server?.destroy();
    void this.#persistence.destroy();
    this.awareness.destroy();
    this.doc.destroy();
  }

  // Leaving tells the others right away, instead of their waiting 30 s for a timeout.
  #leave = () => {
    this.#tabs.disconnect();
    this.#server?.disconnect();
  };

  #onAwareness = () => {
    const peers: Peer[] = [];
    for (const [id, state] of this.awareness.getStates()) {
      if (id === this.doc.clientID || !state["user"]) continue;
      peers.push({ id, ...(state as LocalState) });
    }
    peers.sort((a, b) => a.id - b.id);
    this.#update({ peers });
  };

  #update(change: Partial<CollabSnapshot>): void {
    this.#snapshot = { ...this.#snapshot, ...change };
    for (const listener of this.#listeners) listener();
  }
}

/** The room comes from the address (#room=name), so a link opens the same sheet. */
export function roomFromLocation(): string {
  const match = /(?:^|[#&])room=([\w-]{1,40})/.exec(window.location.hash);
  return match?.[1] ?? "demo";
}

/** A sync server for other machines, if one is configured: ?sync=ws://host:port, or VITE_SYNC_URL at build time. */
export function serverFromLocation(): string | null {
  const fromQuery = new URLSearchParams(window.location.search).get("sync");
  const url = fromQuery ?? (import.meta.env["VITE_SYNC_URL"] as string | undefined) ?? null;
  return url && /^wss?:\/\//.test(url) ? url : null;
}
