// Locked storage: what a huddle holds can be read only with its code.
//
// From a code and the server's own secret (the key file) comes a pair: an id, which is the name
// the database knows the huddle by, and a key, which encrypts everything in it. The database
// holds neither the code nor the key, so a copy of it shows who-knows-what talking at such a
// time, and nothing more. The running server still sees a code whenever one is used: this keeps
// stored huddles from being read, and does not hide a live one from whoever runs the server.
//
// The derivation is deliberately slow (scrypt), because a code's random part is only six
// characters: trying every code against one huddle then costs years of computing, not seconds.
//
// Lose the key file and every huddle is lost with it. Back it up apart from the database.

'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');

const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };

// The server's secret: 32 random bytes, as hex, in a file only its owner can read. With
// `create`, a missing file is made; two workers starting at once end up with the same one.
function loadSecret(file, create) {
  const read = () => {
    const hex = fs.readFileSync(file, 'utf8').trim();
    if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error(`${file} is not a huddle key file`);
    return Buffer.from(hex, 'hex');
  };
  if (fs.existsSync(file)) return read();
  if (!create) throw new Error(`the key file ${file} is missing, and without it the huddles in the database cannot be read: restore it`);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, crypto.randomBytes(32).toString('hex') + '\n', { mode: 0o600 });
  try { fs.linkSync(tmp, file); } catch (err) { if (err.code !== 'EEXIST') throw err; }
  fs.unlinkSync(tmp);
  return read();
}

function open(file, create) {
  const secret = loadSecret(file, create);
  const split = (buf) => ({ id: buf.subarray(0, 16).toString('hex'), key: Buffer.from(buf.subarray(32)) });
  const subkey = (key, label) => crypto.createHmac('sha256', key).update(label).digest();

  function seal(key, iv, text) {
    const c = crypto.createCipheriv('aes-256-gcm', key, iv);
    const body = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
    return 'v1.' + Buffer.concat([iv, c.getAuthTag(), body]).toString('base64url');
  }

  return {
    derive: (code) => new Promise((resolve, reject) => {
      crypto.scrypt(code, secret, 64, SCRYPT, (err, buf) => (err ? reject(err) : resolve(split(buf))));
    }),
    deriveSync: (code) => split(crypto.scryptSync(code, secret, 64, SCRYPT)),

    // An empty value stays empty, so "nothing here" needs no key to see.
    lock: (key, text) => (text === '' ? '' : seal(key, crypto.randomBytes(12), text)),
    // The same text always locks to the same value, so it can be looked up: used for names.
    lockSame: (key, text) => (text === '' ? '' : seal(key, crypto.createHmac('sha256', subkey(key, 'names')).update(String(text)).digest().subarray(0, 12), text)),
    unlock(key, value) {
      if (value === '') return '';
      if (!value.startsWith('v1.')) throw new Error('not a locked value');
      const buf = Buffer.from(value.slice(3), 'base64url');
      const d = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
      d.setAuthTag(buf.subarray(12, 28));
      return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8');
    },
    // An owner's dashboard: the list of huddles their sessions are in. From the owner key itself
    // (not its hash, which huddles store) and the server's secret come the row's id and the key
    // that locks the list, so a copy of the database cannot tie an owner to their huddles.
    // An owner key is 256 random bits, so nothing slow is needed here.
    owner: (ownerKey) => {
      const buf = crypto.createHmac('sha256', secret).update(`owner\n${ownerKey}`).digest();
      const key = crypto.createHmac('sha256', secret).update(`owner key\n${ownerKey}`).digest();
      return { id: buf.subarray(0, 16).toString('hex'), key };
    },
    // The key a browser's sign-in token unlocks its owner's dashboard key with.
    tokenKey: (token) => crypto.createHmac('sha256', secret).update(`device\n${token}`).digest(),
    // An owner key's hash, tied to one huddle: the same owner cannot be traced from huddle to huddle.
    blind: (key, ownerHash) => (ownerHash ? crypto.createHmac('sha256', subkey(key, 'owners')).update(ownerHash).digest('hex') : ''),
  };
}

module.exports = { open };
