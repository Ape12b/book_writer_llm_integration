// QA-only helper (Task 14). Loaded into the Electron MAIN process with `electron --require scripts/qa/nethook.cjs .`.
// Records every outbound socket/DNS attempt made by main-process JavaScript to the file named in NOCTURNE_NETLOG, one JSON per line.
// It does NOT block anything and is not part of the app. Renderer traffic is observed separately through the DevTools protocol.
const fs = require('node:fs');
const net = require('node:net');
const dns = require('node:dns');
const file = process.env.NOCTURNE_NETLOG;
if (file) {
  const log = (o) => { try { fs.appendFileSync(file, JSON.stringify({ t: Date.now(), ...o }) + '\n'); } catch { /* best effort */ } };
  const origConnect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (...args) {
    try {
      // Node's own callers pass a normalized [options, callback] array.
      const a = Array.isArray(args[0]) ? args[0][0] : args[0];
      if (a && typeof a === 'object') log({ kind: 'connect', host: a.host ?? a.path ?? null, port: a.port ?? null });
      else if (typeof a === 'number') log({ kind: 'connect', host: typeof args[1] === 'string' ? args[1] : 'localhost', port: a });
    } catch { /* ignore */ }
    return origConnect.apply(this, args);
  };
  const origLookup = dns.lookup;
  dns.lookup = function (host, ...rest) { log({ kind: 'dns', host: String(host) }); return origLookup.call(this, host, ...rest); };
  log({ kind: 'hook-installed', pid: process.pid });
}
