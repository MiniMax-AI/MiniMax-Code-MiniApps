// A single encrypted, acknowledged slot per pair. Both services use the same
// ordering (exchange lock before board lock); neither opens the other's board.
import fs from "node:fs";
import { join } from "node:path";
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import { createStore } from "./store.mjs";
import { regular, atomicPrivate, unavailable } from "./private-sidecar.mjs";

export const validCode = value => typeof value === "string" && /^[\w-]{43}$/.test(value) &&
  Buffer.from(value, "base64url").toString("base64url") === value;
const MAX_PACKET = 600 * 1024 ** 2;
const META = 16384;

function privateDir(dir, create) {
  if (create) {
    try { fs.mkdirSync(dir, { mode: 0o700 }); }
    catch (error) { if (error.code !== "EEXIST") throw error; }
  }
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || (process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o077))) throw unavailable();
}

export function sealRelay(fd, key, context, chunks, limit = MAX_PACKET) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(context));
  fs.writeFileSync(fd, iv);
  for (const chunk of chunks) fs.writeFileSync(fd, cipher.update(chunk));
  fs.writeFileSync(fd, cipher.final());
  fs.writeFileSync(fd, cipher.getAuthTag());
  if (fs.fstatSync(fd).size > limit) throw unavailable();
}

function seal(file, key, context, chunks, limit) {
  regular(file, limit);
  atomicPrivate(file, fd => sealRelay(fd, key, context, chunks, limit));
}

// The sink is always unpublished scratch space. Nothing is parsed, displayed,
// or applied until final() has authenticated the entire envelope.
function open(file, key, context, put, limit) {
  if (!regular(file, limit)) throw unavailable();
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const info = fs.fstatSync(fd);
    if (info.nlink !== 1 || !info.isFile() || info.size < 28 || info.size > limit) throw unavailable();
    const read = (offset, len) => {
      const bytes = Buffer.alloc(len);
      if (fs.readSync(fd, bytes, 0, len, offset) !== len) throw unavailable();
      return bytes;
    };
    const cipher = createDecipheriv("aes-256-gcm", key, read(0, 12));
    cipher.setAAD(Buffer.from(context));
    const end = info.size - 16;
    cipher.setAuthTag(read(end, 16));
    for (let off = 12; off < end; off += 262144) put(cipher.update(read(off, Math.min(262144, end - off))));
    put(cipher.final());
  } finally { fs.closeSync(fd); }
}

// The worker only needs access to the pending packet, never the control key.
export function readRelay({ file, key, packet }, put) {
  open(file, key, packet, put, MAX_PACKET);
}

export function withRelay(home, secret, create, work) {
  if (!validCode(secret)) throw unavailable();
  const seed = Buffer.from(secret, "base64url");
  const channel = createHash("sha256").update(seed).digest("hex");
  const parent = join(home, ".super-kanban-exchange");
  const dir = join(parent, channel);
  privateDir(parent, create);
  privateDir(dir, create);
  const meta = join(dir, "pair.enc"), file = join(dir, "pending.enc");
  const key = purpose => hkdfSync("sha256", seed, channel, "super-kanban/v1/" + purpose, 32);
  return createStore({ dataDir: dir }).withBoardLease(() => {
    const control = [];
    if (create) {
      if (regular(meta, META)) throw unavailable();
    } else open(meta, key("control"), channel, buf => control.push(buf), META);
    const record = create ? { v: 1, members: {}, sent: {}, received: {} } : JSON.parse(Buffer.concat(control).toString());
    if (record?.v !== 1) throw unavailable();
    return work({
      channel, record,
      save: () => seal(meta, key("control"), channel, [Buffer.from(JSON.stringify(record))], META),
      writer: { dir, key: key("data") },
      publish: install => {
        regular(file, MAX_PACKET);
        install(file);
      },
      reader: () => ({ file, key: key("data"), packet: record.pending.packet, size: regular(file, MAX_PACKET)?.size }),
      clear: () => { if (regular(file, MAX_PACKET)) fs.unlinkSync(file); },
    });
  });
}
