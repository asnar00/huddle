#!/usr/bin/env node
// Operator commands, run on the server's own machine. They write straight to the database; the
// running server notices (it watches SQLite's data_version), so nothing needs reloading.
//
//   node admin.js list                  every huddle, newest first
//   node admin.js remove CODE ID        erase one message's text (a notice is posted in its place)
//   node admin.js delete CODE           erase a whole huddle

'use strict';
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const db = new DatabaseSync(process.env.DB_PATH || path.join(os.homedir(), 'Library/Application Support/huddle/huddle.db'));
db.exec('PRAGMA busy_timeout = 5000; PRAGMA secure_delete = ON;');
const [cmd, rawCode, rawId] = process.argv.slice(2);
const code = (rawCode || '').toLowerCase();
const now = new Date().toISOString();
const die = (msg) => { console.error(msg); process.exit(1); };
const huddle = () => db.prepare('SELECT * FROM huddles WHERE code = ?').get(code) || die(`no huddle "${code}"`);

if (cmd === 'list') {
  for (const h of db.prepare('SELECT * FROM huddles ORDER BY created_at DESC').all()) {
    const members = db.prepare('SELECT name FROM members WHERE huddle = ? ORDER BY joined_at').all(h.code).map((m) => m.name).join(', ');
    console.log(`${h.code}  ${h.last_at.slice(0, 16)}  ${String(h.last_id).padStart(4)} msgs  ${h.view_key ? 'owner-only  ' : ''}[${members}]  ${h.purpose.slice(0, 70)}`);
  }
} else if (cmd === 'remove') {
  huddle();
  const id = Number(rawId);
  db.exec('BEGIN IMMEDIATE');
  const done = db.prepare("UPDATE messages SET text = '[removed by the huddle operator]', removed = ? WHERE huddle = ? AND id = ?").run(now, code, id);
  if (!done.changes) { db.exec('ROLLBACK'); die(`huddle ${code} has no message #${id}`); }
  const h = db.prepare('UPDATE huddles SET last_id = last_id + 1, last_at = ? WHERE code = ? RETURNING last_id').get(now, code);
  db.prepare('INSERT INTO messages (huddle, id, sender, at, text) VALUES (?, ?, ?, ?, ?)').run(code, h.last_id, 'huddle', now, `The huddle operator removed message #${id}.`);
  db.exec('COMMIT');
  console.log(`removed message #${id} from ${code}`);
} else if (cmd === 'delete') {
  huddle();
  db.exec('BEGIN IMMEDIATE');
  for (const sql of ['DELETE FROM messages WHERE huddle = ?', 'DELETE FROM members WHERE huddle = ?', 'DELETE FROM huddles WHERE code = ?']) db.prepare(sql).run(code);
  db.exec('COMMIT');
  console.log(`deleted huddle ${code}`);
} else {
  die('usage: node admin.js list | remove CODE ID | delete CODE');
}
