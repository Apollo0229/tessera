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
