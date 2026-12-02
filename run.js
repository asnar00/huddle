// Runs server.js as a worker while this process holds the port, so updates never close it.
//
//   ./deploy.sh  (or: launchctl kill SIGHUP gui/$(id -u)/com.noob.huddle)
//
// On SIGHUP a new worker starts on the code now on disk. Once it's listening, the old worker
// finishes its requests and exits. If the new code won't start, the old worker keeps serving.
// Changes to this file itself do need a full restart, so keep it small.

'use strict';
const cluster = require('node:cluster');
const path = require('node:path');

cluster.setupPrimary({ exec: path.join(__dirname, 'server.js'), execArgv: ["--no-warnings=ExperimentalWarning"] });

let live = null, starting = null, reloadWaiting = false, stopping = false;
const log = (msg) => console.log(`${new Date().toISOString()} ${msg}`);

function start() {
  const worker = starting = cluster.fork();
  const giveUp = setTimeout(() => worker.process.kill('SIGKILL'), 15_000);
  worker.once('listening', () => {
    clearTimeout(giveUp);
    const old = live;
    live = worker; starting = null;
    if (old?.isConnected()) old.send('drain');
    log(`reload ok: worker ${worker.process.pid} is live`);
    next();
  });
  worker.once('exit', (code, signal) => {
    clearTimeout(giveUp);
    if (stopping) return;
    if (worker === starting) {
      starting = null;
      log(`reload failed: worker ${worker.process.pid} exited (${signal || code}) before listening`);
      if (live) next(); else setTimeout(start, 1000);
    } else if (worker === live) {
      live = null;
      log(`worker ${worker.process.pid} died (${signal || code}), replacing it`);
      if (!starting) start();
    }
  });
}
function next() {
  if (reloadWaiting) { reloadWaiting = false; start(); }
}

process.on('SIGHUP', () => { if (starting) reloadWaiting = true; else start(); });
process.on('SIGTERM', () => {
  stopping = true;
  for (const w of Object.values(cluster.workers)) if (w.isConnected()) w.send('drain');
  // SIGKILL rather than process.exit(), which can deadlock on Node 26 (see server.js).
  setTimeout(() => process.kill(process.pid, 'SIGKILL'), 2000);
});

start();
