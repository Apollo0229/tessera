import { useEffect, useRef, useState } from "react";
import { cellAddress, type PeerUser } from "@tessera/grid";
import type { CollabSnapshot, Peer } from "./session.ts";

type PresenceBarProps = {
  user: PeerUser;
  room: string;
  snapshot: CollabSnapshot;
  serverUrl: string | null;
  onToggleOnline: () => void;
  /** Go to a stored row and column. */
  onJump: (row: number, col: number) => void;
};

const initials = (name: string) =>
  name
    .split(" ")
    .map((word) => word[0])
    .join("");

/**
 * Who's here: this user, everyone else in the sheet (click to go to their
 * cursor), the online switch, and a link that opens the same sheet in a new tab.
 * Arrivals and departures are announced to screen readers.
 */
export function PresenceBar({ user, room, snapshot, serverUrl, onToggleOnline, onJump }: PresenceBarProps) {
  const { online, peers, server } = snapshot;
  const announcement = useArrivals(peers);

  const status = !online
    ? "Offline. Your edits are saved in this browser and merge when you go back online."
    : peers.length === 0
      ? "Only you here. Open another tab to edit together."
      : `${peers.length} other ${peers.length === 1 ? "person" : "people"} here.`;

  return (
    <section aria-label="Collaboration" className="-my-1 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-slate-600">
      <button
        type="button"
        onClick={onToggleOnline}
        aria-pressed={!online}
        title={online ? "Work offline: keep editing here and merge later" : "Go back online and merge"}
        className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-medium ${
          online ? "border-emerald-300 bg-emerald-50 text-emerald-800" : "border-slate-300 bg-white text-slate-600"
        }`}
      >
        <span aria-hidden className={`size-2 rounded-full ${online ? "bg-emerald-500" : "bg-slate-400"}`} />
        {online ? "Online" : "Offline"}
      </button>

      <span className="inline-flex items-center gap-1.5">
        You are
        <span aria-hidden className="size-2.5 rounded-full" style={{ backgroundColor: user.color }} />
        <strong className="font-semibold text-slate-800">{user.name}</strong>
      </span>

      {peers.length > 0 && (
        <ul aria-label="People here" className="flex items-center gap-1">
          {peers.map((peer) => (
            <li key={peer.id}>
              <PeerButton peer={peer} onJump={onJump} />
            </li>
          ))}
        </ul>
      )}

      <span>{status}</span>
      {serverUrl && <span className="font-mono">server {server}</span>}
      <span className="font-mono text-slate-600">room {room}</span>
      <a href={window.location.href} target="_blank" rel="noopener" className="font-medium text-indigo-700 underline-offset-2 hover:underline">
        Open another tab ↗
      </a>
      <span role="status" aria-live="polite" className="sr-only">
        {announcement}
      </span>
    </section>
  );
}

function PeerButton({ peer, onJump }: { peer: Peer; onJump: PresenceBarProps["onJump"] }) {
  const where = peer.cursor ? cellAddress(peer.cursor.row, peer.cursor.col) : null;
  const label = `${peer.user.name}${where ? `, ${peer.editing ? "editing" : "at"} ${where}` : ""}`;
  return (
    <button
      type="button"
      disabled={!peer.cursor}
      onClick={() => peer.cursor && onJump(peer.cursor.row, peer.cursor.col)}
      title={label}
      className="flex size-7 items-center justify-center rounded-full text-[11px] font-bold text-white ring-2 ring-white disabled:cursor-default"
      style={{ backgroundColor: peer.user.color }}
    >
      <span aria-hidden>{initials(peer.user.name)}</span>
      <span className="sr-only">{where ? `${label}. Go to their cell.` : label}</span>
    </button>
  );
}

/** "Amber Heron joined." / "… left.", for screen readers. */
function useArrivals(peers: readonly Peer[]): string {
  const known = useRef(new Map<number, string>());
  const [message, setMessage] = useState("");
  useEffect(() => {
    const now = new Map(peers.map((peer) => [peer.id, peer.user.name]));
    const joined = [...now].filter(([id]) => !known.current.has(id)).map(([, name]) => `${name} joined.`);
    const left = [...known.current].filter(([id]) => !now.has(id)).map(([, name]) => `${name} left.`);
    known.current = now;
    if (joined.length || left.length) setMessage([...joined, ...left].join(" "));
  }, [peers]);
  return message;
}
