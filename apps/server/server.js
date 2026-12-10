// Tessera's optional sync server: lets browsers on different machines edit the
// same sheet. Tabs of one browser sync without it (BroadcastChannel).
//
// It speaks the y-websocket protocol: Yjs sync messages (state vector, then the
// missing updates, then live updates) and awareness (who is here, where their
// cursor is). One in-memory document per room; a room is dropped when its last
// connection closes, since every client keeps its own copy in IndexedDB and
// brings it back on reconnect.
//
//   PORT=1234 HOST=localhost node server.js

import http from "node:http";
import { pathToFileURL } from "node:url";
import { WebSocketServer } from "ws";
import * as Y from "yjs";
import * as syncProtocol from "y-protocols/sync";
import * as awarenessProtocol from "y-protocols/awareness";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";

const MESSAGE_SYNC = 0;
const MESSAGE_AWARENESS = 1;
const PING_MS = 30_000;
/** Large pastes travel as one update; anything far beyond that is refused. */
const MAX_MESSAGE_BYTES = 32 * 1024 * 1024;
const ROOM = /^tessera:[\w-]{1,40}:\d{1,8}$/;

/** Open rooms, for tests and the status page. */
export const openRooms = () => rooms.size;

/** @type {Map<string, { doc: Y.Doc; awareness: awarenessProtocol.Awareness; conns: Map<import("ws").WebSocket, Set<number>> }>} */
const rooms = new Map();

function getRoom(name) {
  let room = rooms.get(name);
  if (room) return room;
  const doc = new Y.Doc();
  const awareness = new awarenessProtocol.Awareness(doc);
  awareness.setLocalState(null); // the server itself isn't a participant
  room = { doc, awareness, conns: new Map() };
  const current = room;

  doc.on("update", (update) => {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_SYNC);
    syncProtocol.writeUpdate(encoder, update);
    broadcast(current, encoding.toUint8Array(encoder));
  });
  awareness.on("update", ({ added, updated, removed }, conn) => {
    const changed = [...added, ...updated, ...removed];
    // Remember which awareness ids each connection owns, to remove them when it closes.
    const owned = current.conns.get(conn);
    if (owned) {
      for (const id of added) owned.add(id);
      for (const id of removed) owned.delete(id);
    }
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
    encoding.writeVarUint8Array(encoder, awarenessProtocol.encodeAwarenessUpdate(awareness, changed));
    broadcast(current, encoding.toUint8Array(encoder));
  });
  rooms.set(name, room);
  return room;
}

function broadcast(room, message) {
  for (const conn of room.conns.keys()) send(conn, message);
}

function send(conn, message) {
  if (conn.readyState !== conn.OPEN) return;
  conn.send(message, (error) => error && conn.close());
}

/** Whether a room name is one the app makes: "tessera:<room>:<row count>". */
export const isRoomName = (name) => ROOM.test(name);

/**
 * Serves one connection in a room. `conn` is a ws WebSocket, or anything with the
 * same send/on/ping/close surface (the tests use an in-memory one).
 */
export function connect(conn, name) {
  const room = getRoom(name);
  room.conns.set(conn, new Set());
  conn.binaryType = "arraybuffer";

  conn.on("message", (data) => {
    try {
      const decoder = decoding.createDecoder(new Uint8Array(data));
      const type = decoding.readVarUint(decoder);
      if (type === MESSAGE_SYNC) {
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, MESSAGE_SYNC);
        syncProtocol.readSyncMessage(decoder, encoder, room.doc, conn);
        // Step 1 gets a step 2 reply; updates need no reply.
        if (encoding.length(encoder) > 1) send(conn, encoding.toUint8Array(encoder));
      } else if (type === MESSAGE_AWARENESS) {
        awarenessProtocol.applyAwarenessUpdate(room.awareness, decoding.readVarUint8Array(decoder), conn);
      }
    } catch (error) {
      console.error(`Bad message in ${name}:`, error);
      conn.close();
    }
  });

  let alive = true;
  conn.on("pong", () => (alive = true));
  const ping = setInterval(() => {
    if (!alive) return conn.terminate();
    alive = false;
    conn.ping();
  }, PING_MS);

  conn.on("close", () => {
    clearInterval(ping);
    const owned = room.conns.get(conn);
    room.conns.delete(conn);
    if (owned?.size) awarenessProtocol.removeAwarenessStates(room.awareness, [...owned], null);
    if (room.conns.size === 0) {
      room.doc.destroy();
      rooms.delete(name);
    }
  });

  // Start the sync: send our state vector (step 1) and everyone already here.
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_SYNC);
  syncProtocol.writeSyncStep1(encoder, room.doc);
  send(conn, encoding.toUint8Array(encoder));
  const states = [...room.awareness.getStates().keys()];
  if (states.length) {
    const aware = encoding.createEncoder();
    encoding.writeVarUint(aware, MESSAGE_AWARENESS);
    encoding.writeVarUint8Array(aware, awarenessProtocol.encodeAwarenessUpdate(room.awareness, states));
    send(conn, encoding.toUint8Array(aware));
  }
}

/** Starts a server; resolves once it is listening. Port 0 picks a free port. */
export function start({ port = 1234, host = "localhost" } = {}) {
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/plain" });
    response.end(`Tessera sync server: ${rooms.size} open room${rooms.size === 1 ? "" : "s"}\n`);
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
  server.on("upgrade", (request, socket, head) => {
    const name = decodeURIComponent(new URL(request.url ?? "/", "http://x").pathname.slice(1));
    if (!isRoomName(name)) {
      socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (conn) => connect(conn, name));
  });
  server.on("close", () => wss.close());
  return new Promise((resolve) => server.listen(port, host, () => resolve(server)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = await start({ port: Number(process.env.PORT ?? 1234), host: process.env.HOST ?? "localhost" });
  const { address, port } = server.address();
  console.log(`Tessera sync server on ws://${address}:${port}`);
}
