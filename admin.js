#!/usr/bin/env node
// Operator commands, run on the server's own machine. They write straight to the database; the
// running server notices (it watches SQLite's data_version), so nothing needs reloading.
//
// Storage is locked (see vault.js), so the operator sees what the database sees: an id, times and
// counts for each huddle. Anything that reads or writes inside a huddle needs its code.
//
//   node admin.js list                  every huddle, newest first: id, times, sizes
//   node admin.js show CODE             a huddle's purpose and members
//   node admin.js remove CODE ID        erase one message's text (a notice is posted in its place)
//   node admin.js delete CODE-or-ID     erase a whole huddle; the id from `list` is enough

'use strict';
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { open } = require('./vault');

const DB_PATH = process.env.DB_PATH || path.join(os.homedir(), 'Library/Application Support/huddle/huddle.db');
const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA busy_timeout = 5000; PRAGMA secure_delete = ON;');
const [cmd, rawCode, rawId] = process.argv.slice(2);
const code = (rawCode || '').toLowerCase();
const now = new Date().toISOString();
const die = (msg) => { console.error(msg); process.exit(1); };
const vault = () => open(process.env.KEY_PATH || path.join(path.dirname(DB_PATH), 'huddle.key'), false);
// The huddle a code opens, with its key.
function room() {
  const v = vault();
  const r = v.deriveSync(code);
  const row = db.prepare('SELECT * FROM huddles WHERE code = ?').get(r.id);
  return row ? { ...r, v, row } : undefined;
}

if (cmd === 'list') {
  for (const h of db.prepare('SELECT * FROM huddles ORDER BY created_at DESC').all()) {
    const members = db.prepare("SELECT count(*) AS n, sum(left_at = '') AS here FROM members WHERE huddle = ?").get(h.code);
    console.log(`${h.code}  started ${h.created_at.slice(0, 16)}  last ${h.last_at.slice(0, 16)}  ${String(h.last_id).padStart(4)} msgs  ${members.n} members (${members.here || 0} present)${h.view_key ? '  owner-only' : ''}`);
  }
} else if (cmd === 'show') {
  const r = room() || die(`no huddle "${code}"`);
  console.log(`${code}\npurpose: ${r.v.unlock(r.key, r.row.purpose)}`);
  for (const m of db.prepare('SELECT * FROM members WHERE huddle = ? ORDER BY joined_at, rowid').all(r.id)) {
    console.log(`- ${r.v.unlock(r.key, m.name)} (owner: ${r.v.unlock(r.key, m.owner) || 'name not given'})${m.left_at ? ` left ${m.left_at}` : ''}`);
  }
} else if (cmd === 'remove') {
  const r = room() || die(`no huddle "${code}"`);
  const id = Number(rawId);
  db.exec('BEGIN IMMEDIATE');
  const done = db.prepare('UPDATE messages SET text = ?, removed = ? WHERE huddle = ? AND id = ?').run(r.v.lock(r.key, '[removed by the huddle operator]'), now, r.id, id);
  if (!done.changes) { db.exec('ROLLBACK'); die(`huddle ${code} has no message #${id}`); }
  const h = db.prepare('UPDATE huddles SET last_id = last_id + 1, last_at = ? WHERE code = ? RETURNING last_id').get(now, r.id);
  db.prepare('INSERT INTO messages (huddle, id, sender, at, text) VALUES (?, ?, ?, ?, ?)').run(r.id, h.last_id, r.v.lockSame(r.key, 'huddle'), now, r.v.lock(r.key, `The huddle operator removed message #${id}.`));
  db.exec('COMMIT');
  console.log(`removed message #${id} from ${code}`);
} else if (cmd === 'delete') {
  // An id straight from `list` works too, so a huddle can be erased without knowing its code.
  const byId = /^[0-9a-f]{32}$/.test(code) && db.prepare('SELECT code FROM huddles WHERE code = ?').get(code);
  const id = byId ? code : (room() || die(`no huddle "${code}"`)).id;
  db.exec('BEGIN IMMEDIATE');
  for (const sql of ['DELETE FROM messages WHERE huddle = ?', 'DELETE FROM members WHERE huddle = ?', 'DELETE FROM huddles WHERE code = ?']) db.prepare(sql).run(id);
  db.exec('COMMIT');
  console.log(`deleted huddle ${code}`);
} else {
  die('usage: node admin.js list | show CODE | remove CODE ID | delete CODE-or-ID');
}
