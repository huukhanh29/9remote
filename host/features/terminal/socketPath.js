import fs from "fs";
import path from "path";

// A symlinked socket path (daemon shared between installs) must be served at its target: listening on the link itself fails with EADDRINUSE.
export function resolveListenPath(socketPath) {
  const stat = fs.lstatSync(socketPath, { throwIfNoEntry: false });
  if (!stat?.isSymbolicLink()) return socketPath;
  return path.resolve(path.dirname(socketPath), fs.readlinkSync(socketPath));
}
