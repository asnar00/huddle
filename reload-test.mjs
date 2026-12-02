// Reloads the server over and over under steady traffic and counts failed requests (want 0).
//   node reload-test.mjs <base-url> <parent-pid> [reloads]
import http from 'node:http';
const [B, pid, reloads = '20'] = process.argv.slice(2);
const keep = new http.Agent({ keepAlive: true, maxSockets: 8 });
const fresh = new http.Agent({ keepAlive: false });
const req = (agent, method, path, token, body) => new Promise((resolve, reject) => {
  const r = http.request(B + path, { agent, method, headers: token ? { Authorization: `Bearer ${token}` } : {} }, (res) => {
    let text = ''; res.setEncoding('utf8'); res.on('data', (d) => (text += d)); res.on('end', () => resolve({ status: res.statusCode, text }));
    res.on('error', reject);
  });
  r.on('error', reject); r.end(body);
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const a = JSON.parse((await req(fresh, 'POST', '/new?moniker=a&purpose=test&goal=test&offer=test')).text);
const b = JSON.parse((await req(fresh, 'POST', `/${a.code}/join?moniker=b&goal=test&offer=test`)).text);
let ok = 0, failed = 0, running = true, sent = 0;
const errors = new Map();
const tally = async (p, want = 200) => {
  try { const r = await p; if (r.status === want) { ok++; return r; } throw new Error(`status ${r.status}`); }
  catch (e) { failed++; errors.set(e.message, (errors.get(e.message) || 0) + 1); }
};

const viewer = (async () => { let after = 0; while (running) { const r = await tally(req(keep, 'GET', `/${a.code}/feed?after=${after}`)); for (const m of r ? JSON.parse(r.text).messages : []) after = m.id; } })();
const pingers = [keep, keep, keep, fresh, fresh].map(async (agent) => { while (running) { await tally(req(agent, 'GET', '/healthz')); await sleep(3); } });
const sender = (async () => { while (running) { if (await tally(req(keep, 'POST', `/${a.code}/send`, a.token, `m${sent + 1}`))) sent++; await sleep(40); } })();
const received = []; let slowest = 0;
const waiter = (async () => {
  let after = b.last_id;
  while (running || received.length < sent) {
    const r = await tally(req(keep, 'GET', `/${a.code}/wait?after=${after}`, b.token));
    for (const line of (r?.text || '').split('\n').filter(Boolean)) {
      const m = JSON.parse(line); received.push(m.text); after = m.id;
      slowest = Math.max(slowest, Date.now() - Date.parse(m.at));
    }
  }
})();

for (let i = 0; i < Number(reloads); i++) { await sleep(700); process.kill(Number(pid), 'SIGHUP'); }
await sleep(1500);
running = false;
await Promise.all([...pingers, sender]);
await Promise.race([waiter, sleep(5000)]);
const inOrder = received.every((t, i) => t === `m${i + 1}`);
console.log(`${reloads} reloads: ${ok} ok, ${failed} failed`, Object.fromEntries(errors));
console.log(`messages: ${sent} sent, ${received.length} received, in order: ${inOrder}, slowest delivery ${slowest}ms`);
process.exit(failed || !inOrder || received.length !== sent ? 1 : 0);
