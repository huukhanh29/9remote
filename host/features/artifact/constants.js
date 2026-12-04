// Identifying the terminal behind an MCP call
export const CALLER_SESSION = {
  HEADER: "x-9remote-session",
  // The PTY's shell is at most a few processes above the CLI (npx/sh/sandbox wrappers)
  MAX_PARENT_HOPS: 8,
  PROBE_TIMEOUT_MS: 3000,
};

// Folders whose files may be shown even outside any open terminal's workspace
export const ARTIFACT_ROOTS = {
  ENV: "NINEREMOTE_ARTIFACT_ROOTS",
  SETTINGS_KEY: "artifactRoots",
  DEFAULTS: ["~/VNPT/xem"],
};
