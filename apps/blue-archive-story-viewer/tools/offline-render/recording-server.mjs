export function recordingServerOptions(allowedDirectory, port = 5184) {
  // Recording owns the page lifetime. Source edits must never reload it mid-frame.
  return {
    host: '127.0.0.1', port, strictPort: true, hmr: false, watch: null,
    fs: { allow: [allowedDirectory] },
  };
}
