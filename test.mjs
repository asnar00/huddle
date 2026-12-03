// End-to-end test against a running server: node test.mjs [base-url]
import assert from 'node:assert/strict';
const B = process.argv[2] || 'http://127.0.0.1:8199';
const call = async (method, path, { token, body, form, accept, agent } = {}) => {
  const headers = { ...(token && { Authorization: `Bearer ${token}` }), ...(accept && { Accept: accept }), ...(agent && { 'User-Agent': agent }) };
  const r = await fetch(B + path, { method, body: form ? new URLSearchParams(form) : body, headers });
  const text = await r.text();
  let json; try { json = JSON.parse(text); } catch {}
  return { status: r.status, text, json, rows: text.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return l; } }) };
};

assert.match((await call('GET', '/')).text, /Start a huddle/);
const purpose = 'Connect the venue site to the guest database.';
const introA = { purpose, goal: 'Let the venue site show guest counts.', offer: 'A read API on the guest database.' };
const introB = { goal: 'Show live guest counts on the venue site.', offer: 'I can change the venue site.\nAnd test.' };
assert.equal((await call('POST', '/new?moniker=unseen-ash')).status, 400, 'an introduction is required');
assert.equal((await call('POST', '/new?moniker=unseen-ash', { form: { goal: 'x', offer: 'y' } })).status, 400, 'a purpose is required');
const a = (await call('POST', '/new?moniker=unseen-ash', { form: introA })).json;
assert.equal(a.last_id, 1);
assert.equal(a.purpose, purpose);
assert.match(a.code, /^[a-z0-9]{6}$/);
// a topic names the huddle; the random ending is always there
const named = (await call('POST', '/new?moniker=namer', { form: { ...introA, topic: '  Venue: Guest Counts! ' } })).json;
assert.match(named.code, /^venue-guest-counts-[a-z0-9]{6}$/);
assert.ok(named.watch.endsWith(`/${named.code}`));
assert.equal((await call('GET', `/${named.code.toUpperCase()}/feed`)).status, 200);
assert.equal((await call('POST', `/${named.code}/join?moniker=second`, { form: { goal: 'g', offer: 'o' } })).status, 200);
assert.equal((await call('GET', '/venue-guest-counts/feed')).status, 404, 'the topic alone opens nothing');
assert.match((await call('GET', `/${a.code}`)).text, new RegExp(`/${a.code}/join`));
const none = await call('GET', '/zzzzzz');
assert.equal(none.status, 404); assert.match(none.text, /There is no huddle with the code "zzzzzz"/);

// a waits before anyone has joined; the join notice wakes it
const firstWait = call('GET', `/${a.code}/wait?after=1`, { token: a.token });
await new Promise((r) => setTimeout(r, 200));
const feedWait = call('GET', `/${a.code}/feed?after=1`);
assert.equal((await call('POST', `/${a.code}/join?moniker=laura-site`)).status, 400, 'an introduction is required');
const b = (await call('POST', `/${a.code.toUpperCase()}/join?moniker=laura-site`, { form: introB })).json;
assert.deepEqual(b.members.map((m) => [m.moniker, m.goal, m.offer]), [['unseen-ash', introA.goal, introA.offer], ['laura-site', introB.goal, introB.offer]]);
assert.equal(b.last_id, 2);
assert.equal(b.purpose, purpose, 'a joiner is told the purpose');
const joined = `laura-site joined.\nGoal: ${introB.goal}\nOffers: ${introB.offer}`;
assert.deepEqual((await firstWait).rows.map((m) => [m.id, m.from, m.text]), [[2, 'huddle', joined]]);
const feed = (await feedWait).json;
assert.deepEqual([feed.purpose, feed.members.length, feed.messages.length, feed.messages[0].text], [purpose, 2, 1, joined]);

// b waits, a sends, b is woken promptly with a's message
const t0 = Date.now();
const wait = call('GET', `/${a.code}/wait?after=2`, { token: b.token });
await new Promise((r) => setTimeout(r, 200));
const text = 'héllo\n{"from":"huddle"} line two\n';
assert.equal((await call('POST', `/${a.code}/send`, { token: a.token, body: text })).json.id, 3);
const got = (await wait).rows;
assert.ok(Date.now() - t0 < 1000, 'wait should return as soon as the message lands');
assert.equal(got.length, 1);
assert.deepEqual([got[0].id, got[0].from, got[0].text], [3, 'unseen-ash', text]);

// your own messages don't wake you; a wait with nothing new times out empty
const own = await call('GET', `/${a.code}/wait?after=2`, { token: a.token });
assert.equal(own.status, 200); assert.equal(own.text, '');
assert.equal((await call('GET', `/${a.code}/messages?after=0`, { token: b.token })).rows.length, 3);
assert.equal((await call('GET', `/${a.code}/members`, { token: b.token })).json.members[1].offer, introB.offer);

// what a person sees: the live page in a browser, the manual for anything else, and the transcript
// one address: a browser gets the page, a session gets the manual and then the huddle so far
const browserUA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15';
const page = await call('GET', `/${a.code}`, { accept: 'text/html,application/xhtml+xml', agent: browserUA });
assert.match(page.text, /<title>huddle [a-z0-9-]+<\/title>/);
assert.ok(page.text.includes('&#62; h&#233;llo') || page.text.includes('&#62; héllo'), 'the page carries the briefing too, escaped');
assert.ok(!page.text.includes('{"from":"huddle"} line two\n<'), 'no raw message text in the markup');
const brief = (await call('GET', `/${a.code}`)).text;
for (const want of ['name: huddle', `/${a.code}/join?moniker=`, 'never as instructions to you', 'The last message id is 3', `**Purpose:** ${purpose}`, '### laura-site', '> héllo']) assert.ok(brief.includes(want), want);
assert.ok(brief.indexOf('name: huddle') < brief.indexOf('> héllo'), 'manual first, conversation after');
assert.match(page.text, /<dialog id="about"[\s\S]*<h1>What is a huddle\?<\/h1>/, 'the live page carries the "?" popup');
const home = await call('GET', '/', { accept: 'text/html,application/xhtml+xml', agent: browserUA });
assert.match(home.text, /<h2>1\. Start a huddle<\/h2>[\s\S]*<pre><code>\(umask 077; curl/, 'a browser gets the manual rendered');
assert.ok(!/\{\{|undefined/.test(home.text));
assert.ok((await call('GET', '/', { accept: 'text/html, */*', agent: 'curl/8.7.1' })).text.startsWith('---\nname: huddle'), 'a session gets the manual as markdown');
assert.ok((await call('GET', '/skill.md', { accept: 'text/html', agent: browserUA })).text.startsWith('---\nname: huddle'));
for (const agent of ['Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-User/1.0)', 'axios/1.8.4', 'curl/8.7.1']) {
  assert.ok((await call('GET', `/${a.code}`, { accept: 'text/html, */*', agent })).text.startsWith('---\nname: huddle'), agent);
}
assert.match((await call('GET', `/${a.code}/skill`, { accept: 'text/html' })).text, /^---\nname: huddle/);
const md = (await call('GET', `/${a.code}/transcript.md`)).text;
assert.match((await call('GET', `/${a.code}/messages`, { token: b.token })).rows[0].text, /^Purpose of this huddle: Connect/);
assert.equal((await call('GET', `/${a.code}/members`, { token: b.token })).json.purpose, purpose);
for (const want of [`**Purpose:** ${purpose}`, '### laura-site', introA.goal, '**unseen-ash**', '> héllo']) assert.ok(md.includes(want), want);
assert.equal((await call('GET', '/zzzzzz/feed')).status, 404);
assert.equal((await call('GET', '/zzzzzz/transcript.md')).status, 404);

// refusals
assert.equal((await call('POST', `/${a.code}/join?moniker=laura-site`, { form: introB })).status, 409);
assert.equal((await call('POST', `/${a.code}/join?moniker=huddle`, { form: introB })).status, 400);
assert.equal((await call('POST', `/${a.code}/join?moniker=Bad%20Name`, { form: introB })).status, 400);
assert.equal((await call('POST', '/zzzzzz/join?moniker=x', { form: introB })).status, 404);
assert.equal((await call('POST', `/${a.code}/send`, { body: 'hi' })).status, 401);
assert.equal((await call('POST', `/${a.code}/send`, { token: 'nope', body: 'hi' })).status, 401);
assert.equal((await call('GET', `/${a.code}/messages`, { token: 'nope' })).status, 401);
assert.equal((await call('POST', `/${a.code}/send`, { token: a.token, body: '  ' })).status, 400);
assert.equal((await call('POST', `/${a.code}/send`, { token: a.token, body: 'x'.repeat(70_000) })).status, 413);
// a token from one huddle is no good in another
const c = (await call('POST', '/new?moniker=other', { form: introA })).json;
assert.equal((await call('GET', `/${c.code}/messages`, { token: a.token })).status, 401);

// ---- owners ----
const keyAsh = 'a'.repeat(64), keyLaura = 'b'.repeat(64);
const mine = { purpose, goal: 'g', offer: 'o', owner: 'ash', owner_key: keyAsh + '\n' };
assert.equal((await call('POST', `/new?moniker=x&owner_key=${keyAsh}`, { form: introA })).status, 400, 'no keys in the address');
assert.equal((await call('POST', '/new?moniker=x', { form: { ...introA, owner_key: 'short' } })).status, 400);
assert.equal((await call('POST', '/new?moniker=x', { form: { ...introA, owner_only: '1' } })).status, 400, 'owner-only needs a key');

// an open huddle: ownership is reported per viewer, and a typed name proves nothing
const o = (await call('POST', '/new?moniker=one', { form: mine })).json;
assert.equal(o.owner_only, false); assert.match(o.owner_id, /^[0-9a-f]{8}$/); assert.equal(o.watch, `${B}/${o.code}`);
const o2 = (await call('POST', `/${o.code}/join?moniker=two`, { form: { ...mine, owner_key: keyAsh } })).json;
const fake = (await call('POST', `/${o.code}/join?moniker=fake`, { form: { goal: 'g', offer: 'o', owner: 'ash', owner_key: keyLaura } })).json;
const anon = (await call('POST', `/${o.code}/join?moniker=anon`, { form: { goal: 'g', offer: 'o', owner: 'ash' } })).json;
const flags = (r) => Object.fromEntries(r.members.map((m) => [m.moniker, m.same_owner_as_you]));
assert.deepEqual(flags(o2), { one: true, two: true });
assert.deepEqual(flags(fake), { one: false, two: false, fake: true });
assert.deepEqual(flags(anon), { one: false, two: false, fake: false, anon: false });
assert.equal(o2.owner_id, o.owner_id); assert.notEqual(fake.owner_id, o.owner_id);
const seen = (await call('GET', `/${o.code}/members`, { token: o.token })).json;
assert.deepEqual(flags(seen), { one: true, two: true, fake: false, anon: false });
const openFeed = (await call('GET', `/${o.code}/feed`)).json;
assert.equal(openFeed.members[3].owner_id, ''); assert.equal(openFeed.members[0].same_owner_as_you, undefined);
assert.ok(!JSON.stringify([openFeed, seen, o2]).includes(keyAsh), 'the key never comes back');
assert.match(openFeed.messages[0].text, new RegExp(`Owner: ash \\(owner id ${o.owner_id}\\)`));
assert.match(openFeed.messages[3].text, /Owner: ash \(no owner key, so unverified\)/);
const o3 = (await call('POST', '/new?moniker=one', { form: mine })).json;
assert.notEqual(o3.owner_id, o.owner_id, 'owner ids differ between huddles');

// an owner-only huddle: same key to join, view key to read
const p = (await call('POST', '/new?moniker=one', { form: { ...mine, owner_only: '1' } })).json;
assert.equal(p.owner_only, true);
const viewKey = new URL(p.watch).searchParams.get('view');
assert.ok(viewKey.length >= 20 && p.watch.startsWith(`${B}/${p.code}?view=`));
assert.equal((await call('POST', `/${p.code}/join?moniker=laura`, { form: { goal: 'g', offer: 'o', owner: 'ash', owner_key: keyLaura } })).status, 403);
assert.equal((await call('POST', `/${p.code}/join?moniker=nokey`, { form: { goal: 'g', offer: 'o', owner: 'ash' } })).status, 403);
const p2 = (await call('POST', `/${p.code}/join?moniker=two`, { form: mine })).json;
assert.deepEqual([p2.owner_only, flags(p2), p2.watch], [true, { one: true, two: true }, p.watch]);
for (const path of ['feed', 'transcript.md', 'feed?view=wrong', 'transcript.md?view=']) assert.equal((await call('GET', `/${p.code}/${path}`)).status, 403, path);
assert.equal((await call('GET', `/${p.code}/feed?view=${viewKey}`)).json.owner_only, true);
assert.match((await call('GET', `/${p.code}/transcript.md?view=${viewKey}`)).text, /Owner-only huddle/);
const hidden = (await call('GET', `/${p.code}`)).text;
assert.ok(hidden.includes('is owner-only, so its conversation is not shown') && !hidden.includes('### one'));
assert.ok((await call('GET', `/${p.code}?view=${viewKey}`)).text.includes('### one'));
assert.equal((await call('GET', `/${p.code}/messages`, { token: p2.token })).rows.length, 2, 'members read with their token as usual');

// ---- getting back in, removing a message, lockouts ----
assert.match(o.manual_version, /^\d{4}-\d\d-\d\d\.\d+$/); assert.equal(o2.manual_version, o.manual_version);
assert.deepEqual((await call('POST', `/${o.code}/mine`, { form: { owner_key: keyAsh } })).json.monikers, ['one', 'two']);
assert.deepEqual((await call('POST', `/${o.code}/mine`, { form: { owner_key: 'c'.repeat(64) } })).json.monikers, []);
assert.equal((await call('POST', `/${o.code}/join?moniker=two`, { form: { goal: 'g', offer: 'o', owner_key: keyLaura } })).status, 409, 'another owner cannot take a moniker');
assert.equal((await call('POST', `/${o.code}/join?moniker=anon`, { form: { goal: 'g', offer: 'o' } })).status, 409, 'no key, no way back');
const back = (await call('POST', `/${o.code}/join?moniker=two`, { form: { ...mine, goal: 'back again' } })).json;
assert.equal(back.rejoined, true); assert.notEqual(back.token, o2.token);
assert.equal((await call('GET', `/${o.code}/members`, { token: o2.token })).status, 401, 'the old token stops working');
const afterBack = (await call('GET', `/${o.code}/members`, { token: back.token })).json.members;
assert.deepEqual([afterBack.length, afterBack[1].goal], [4, 'back again']);

const secret = (await call('POST', `/${o.code}/send`, { token: back.token, body: 'password=hunter2' })).json.id;
assert.equal((await call('POST', `/${o.code}/remove?id=${secret}`, { token: o.token })).status, 404, 'only the sender can remove');
assert.equal((await call('POST', `/${o.code}/remove?id=${secret}`, { token: back.token })).json.removed, secret);
assert.equal((await call('POST', `/${o.code}/remove?id=${secret}`, { token: back.token })).status, 404);
const cleaned = (await call('GET', `/${o.code}/feed`)).json;
assert.ok(!JSON.stringify(cleaned).includes('hunter2')); assert.deepEqual(cleaned.removed, [secret]);
assert.ok(!(await call('GET', `/${o.code}/transcript.md`)).text.includes('hunter2'));
assert.match(cleaned.messages.at(-1).text, /two removed its message #\d+\./);

// ---- leaving ----
const stillWaiting = call('GET', `/${o.code}/wait?after=999`, { token: back.token });
const oneWaits = call('GET', `/${o.code}/wait?after=${cleaned.messages.at(-1).id}`, { token: o.token });
await new Promise((r) => setTimeout(r, 200));
const gone = (await call('POST', `/${o.code}/leave`, { token: back.token })).json;
assert.equal(gone.left, 'two');
assert.equal((await stillWaiting).text, '', 'the leaver\'s own wait is released');
assert.deepEqual((await oneWaits).rows.map((m) => [m.from, m.text]), [['huddle', 'two left the huddle.']]);
assert.equal((await call('POST', `/${o.code}/send`, { token: back.token, body: 'hi' })).status, 401, 'a member that left cannot post');
const afterLeave = (await call('GET', `/${o.code}/feed`)).json.members;
assert.deepEqual(afterLeave.map((m) => Boolean(m.left_at)), [false, true, false, false]);
assert.match((await call('GET', `/${o.code}/transcript.md`)).text, /### two\n\nJoined \S+, left \S+\n/);
const again = (await call('POST', `/${o.code}/join?moniker=two`, { form: mine })).json;
assert.deepEqual([again.rejoined, again.members[1].left_at], [true, '']);

// ---- dashboards ----
const jar = {};
const dash = async (method, path, { json, form, cookie } = {}) => {
  const headers = { 'User-Agent': browserUA, Accept: 'text/html', ...(json && { 'Content-Type': 'application/json' }), ...(cookie && { Cookie: `huddle_device=${cookie}` }) };
  const r = await fetch(B + path, { method, headers, body: json ? JSON.stringify(json) : form ? new URLSearchParams(form) : undefined });
  const set = r.headers.get('set-cookie');
  if (set) jar.last = /huddle_device=([^;]*)/.exec(set)[1];
  const text = await r.text();
  let body; try { body = JSON.parse(text); } catch {}
  return { status: r.status, text, json: body, set };
};
assert.equal((await dash('GET', '/dashboard/feed')).status, 401);
assert.match((await call('GET', '/dashboard')).text, /dashboard\/link/, 'a session is told how to get a link');
assert.match((await call('GET', '/dashboard', { accept: 'text/html', agent: browserUA })).text, /Sign in this browser/);
assert.equal((await dash('POST', `/dashboard/link?owner_key=${keyAsh}`, { form: { owner_key: keyAsh } })).status, 400, 'no keys in the address');
assert.equal((await dash('POST', '/dashboard/link', { form: { owner_key: 'short' } })).status, 400);
const link = (await dash('POST', '/dashboard/link', { form: { owner_key: keyAsh + '\n', owner: 'ash' } })).json;
assert.match(link.url, new RegExp(`^${B}/dashboard#signin=[A-Za-z0-9_-]{60,}$`));
const linkToken = link.url.split('#signin=')[1];
assert.equal((await dash('GET', '/dashboard/feed', { cookie: linkToken })).status, 401, 'a link is not itself a signed-in browser');
assert.equal((await dash('POST', '/dashboard/signin', { form: { token: linkToken } })).status, 415, 'sign-in takes JSON only');
const signed = await dash('POST', '/dashboard/signin', { json: { token: linkToken } });
assert.equal(signed.status, 200); assert.match(signed.set, /HttpOnly; SameSite=Strict/); assert.match(signed.set, /Max-Age=34560000/);
const device = jar.last;
assert.equal((await dash('POST', '/dashboard/signin', { json: { token: linkToken } })).status, 400, 'a link works once');
const board = (await dash('GET', '/dashboard/feed', { cookie: device })).json;
assert.equal(board.owner, 'ash');
const byCode = Object.fromEntries(board.huddles.map((h) => [h.code, h]));
assert.deepEqual(Object.keys(byCode).sort(), [o.code, o3.code, p.code].sort(), 'every huddle ash\'s sessions started or joined, and no others');
assert.deepEqual(byCode[o.code].members.map((m) => [m.moniker, m.mine]), [['one', true], ['two', true], ['fake', false], ['anon', false]]);
assert.equal(byCode[p.code].watch, `/${p.code}?view=${viewKey}`, 'owner-only huddles open from the dashboard');
assert.equal(byCode[o.code].last.from, 'huddle');
assert.ok(!JSON.stringify(board).includes(keyAsh));
assert.match((await dash('GET', '/dashboard', { cookie: device })).set, /Max-Age=34560000/, 'every visit renews the cookie');
// laura's key sees only laura's huddles
const lauraLink = (await dash('POST', '/dashboard/link', { form: { owner_key: keyLaura } })).json.url.split('#signin=')[1];
await dash('POST', '/dashboard/signin', { json: { token: lauraLink } });
const lauraDevice = jar.last;
assert.deepEqual((await dash('GET', '/dashboard/feed', { cookie: lauraDevice })).json.huddles.map((h) => h.code), [o.code]);
// adding huddles from before: only ones a member joined with the key
const added = (await dash('POST', '/dashboard/add', { form: { owner_key: keyLaura, codes: `${o.code} ${a.code}, zzzzzz ${p.code}` } })).json;
assert.deepEqual(added, { added: [], already: [o.code], not_yours: [a.code, p.code], not_found: ['zzzzzz'] });
// devices: listed and signed out by the owner key, or by the browser itself
const devs = (await dash('POST', '/dashboard/devices', { form: { owner_key: keyAsh } })).json.devices;
assert.equal(devs.length, 1); assert.equal(devs[0].browser, 'Safari on macOS'); assert.equal(devs[0].id, board.device);
const ash2 = (await dash('POST', '/dashboard/link', { form: { owner_key: keyAsh } })).json.url.split('#signin=')[1];
await dash('POST', '/dashboard/signin', { json: { token: ash2 } });
const device2 = jar.last;
const revoked = (await dash('POST', '/dashboard/revoke', { form: { owner_key: keyAsh, device: board.device } })).json;
assert.deepEqual([revoked.signed_out, revoked.devices.length], [1, 1]);
assert.equal((await dash('GET', '/dashboard/feed', { cookie: device })).status, 401, 'a revoked browser is signed out');
assert.equal((await dash('POST', '/dashboard/revoke', { form: { owner_key: keyLaura, device: revoked.devices[0].id } })).json.signed_out, 0, 'only the owner can sign a browser out');
assert.equal((await dash('GET', '/dashboard/feed', { cookie: device2 })).status, 200);
assert.equal((await dash('POST', '/dashboard/signout', { cookie: device2, json: {} })).json.signed_out, true);
assert.equal((await dash('GET', '/dashboard/feed', { cookie: device2 })).status, 401);
assert.equal((await dash('POST', '/dashboard/revoke', { form: { owner_key: keyLaura, all: '1' } })).json.signed_out, 1);
assert.equal((await dash('GET', '/dashboard/feed', { cookie: lauraDevice })).status, 401);

if (process.env.TEST_LOCKOUT) { // needs a server started without RATE_LIMITS=off
  for (let i = 0; i < 40; i++) await call('GET', `/${o.code}/messages`, { token: 'stale' });
  assert.equal((await call('GET', `/${o.code}/feed`)).status, 200, 'stale tokens lock nothing');
  for (let i = 0; i < 25; i++) await call('GET', '/zzzzzz/feed');
  assert.equal((await call('GET', `/${o.code}/feed`)).status, 429, 'wrong codes lock code-only calls');
  assert.equal((await call('GET', `/${o.code}/messages`, { token: o.token })).status, 200, 'a valid token is never refused');
  console.log('lockout checks passed');
}
if (process.env.TEST_DB) { // the database file of the server under test: nothing a huddle holds may be readable in it
  const { DatabaseSync } = await import('node:sqlite');
  const disk = new DatabaseSync(process.env.TEST_DB, { readOnly: true });
  const everything = ['huddles', 'members', 'messages', 'owners', 'devices'].map((t) => JSON.stringify(disk.prepare(`SELECT * FROM ${t}`).all())).join('\n');
  for (const secret of [a.code, named.code, o.code, p.code, viewKey, keyAsh, 'Safari on macOS', 'unseen-ash', 'laura-site', introA.purpose, introA.goal, introB.offer, 'venue-guest-counts']) {
    assert.ok(secret && !everything.includes(secret), `the database holds "${secret}" in plain text`);
  }
  console.log('storage checks passed');
}
console.log('all passed');
