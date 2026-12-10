// The sync server's protocol, tested against the real y-websocket client. The
// socket is in memory (this sandbox blocks loopback networking), so everything
// above the transport, which is all of the server's own logic, is exercised.
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";
import { connect, isRoomName, openRooms } from "./server.js";

const OPEN = 1;
const CLOSED = 3;
const copy = (data) => new Uint8Array(data).slice().buffer;

/** The client's end of an in-memory socket; the server gets the other end. */
class MemorySocket {
  static OPEN = OPEN;
  OPEN = OPEN;
  binaryType = "arraybuffer";
  readyState = 0;
  onopen = null;
  onmessage = null;
  onclose = null;
  onerror = null;

  constructor(url) {
    const room = decodeURIComponent(new URL(url).pathname.slice(1));
    const server = new EventEmitter();
    Object.assign(server, {
      OPEN,
      readyState: OPEN,
      send: (data, callback) => {
        queueMicrotask(() => this.readyState === OPEN && this.onmessage?.({ data: copy(data) }));
        callback?.();
      },
      ping: () => {},
      terminate: () => this.close(),
      close: () => this.close(),
    });
    this.server = server;
    setTimeout(() => {
      connect(server, room);
      this.readyState = OPEN;
      this.onopen?.({});
    });
  }

  send(data) {
    queueMicrotask(() => this.server.readyState === OPEN && this.server.emit("message", copy(data)));
  }

  close() {
    if (this.readyState === CLOSED) return;
    this.readyState = CLOSED;
    this.server.readyState = CLOSED;
    this.server.emit("close");
    queueMicrotask(() => this.onclose?.({ code: 1000 }));
  }
}

const providers = [];
// Destroying the doc also stops its awareness timer, so the process can exit.
afterEach(() =>
  providers.splice(0).forEach((provider) => {
    provider.destroy();
    provider.doc.destroy();
  }),
);

/** A client, as the app makes one: y-websocket on a Yjs doc with a "cells" map. */
function client(room = "tessera:test:100") {
  const doc = new Y.Doc();
  const provider = new WebsocketProvider("ws://memory", room, doc, { WebSocketPolyfill: MemorySocket, disableBc: true });
  providers.push(provider);
  return { doc, provider, cells: doc.getMap("cells") };
}
const until = async (check, ms = 2000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};
const synced = (c) => until(() => c.provider.synced);

test("relays edits between clients in a room", async () => {
  const a = client();
  const b = client();
  await Promise.all([synced(a), synced(b)]);
  a.cells.set("0:5", 123);
  await until(() => b.cells.get("0:5") === 123);
  b.cells.set("1:5", { formula: "=F1*2" });
  await until(() => a.cells.get("1:5")?.formula === "=F1*2");
});

test("catches a late client up on everything so far", async () => {
  const a = client("tessera:late:100");
  await synced(a);
  a.cells.set("2:5", 9);
  const b = client("tessera:late:100");
  await synced(b);
  await until(() => b.cells.get("2:5") === 9);
});

test("merges edits a client made while disconnected", async () => {
  const a = client("tessera:offline:100");
  const b = client("tessera:offline:100");
  await Promise.all([synced(a), synced(b)]);
  b.provider.disconnect();
  a.cells.set("0:1", "from a");
  b.cells.set("0:2", "from b");
  b.provider.connect();
  await until(() => a.cells.get("0:2") === "from b" && b.cells.get("0:1") === "from a");
});

test("keeps rooms apart", async () => {
  const a = client("tessera:one:100");
  const b = client("tessera:two:100");
  await Promise.all([synced(a), synced(b)]);
  a.cells.set("0:0", 1);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(b.cells.size, 0);
});

test("shares presence, and drops it when a client leaves", async () => {
  const a = client("tessera:presence:100");
  const b = client("tessera:presence:100");
  await Promise.all([synced(a), synced(b)]);
  a.provider.awareness.setLocalStateField("user", { name: "Amber Heron" });
  const id = a.doc.clientID;
  await until(() => b.provider.awareness.getStates().get(id)?.user?.name === "Amber Heron");
  a.provider.disconnect();
  await until(() => !b.provider.awareness.getStates().has(id));
});

test("frees a room when its last client leaves", async () => {
  const before = openRooms();
  const a = client("tessera:empty:100");
  await synced(a);
  assert.equal(openRooms(), before + 1);
  a.provider.disconnect();
  await until(() => openRooms() === before);
});

test("accepts only the app's room names", () => {
  assert.equal(isRoomName("tessera:demo:1000000"), true);
  assert.equal(isRoomName("tessera:my-room_2:10000"), true);
  for (const bad of ["../../etc", "tessera:demo", "tessera:a b:10", "other:demo:10", `tessera:${"x".repeat(41)}:10`]) {
    assert.equal(isRoomName(bad), false, bad);
  }
});
