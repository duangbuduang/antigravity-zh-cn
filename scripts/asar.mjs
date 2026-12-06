import crypto from 'node:crypto';
import fs from 'node:fs';

/*
 * Minimal asar reader/writer.
 *
 * The official @electron/asar package is used for nothing here on purpose:
 * rewriting the archive in place keeps the original file order, the
 * "unpacked" flags and the per-file integrity records, so a patched archive
 * stays byte-compatible with the one Google ships.
 *
 * Layout of an asar file:
 *   u32  4                  size pickle payload
 *   u32  headerSize         size of the header pickle that follows
 *   u32  payloadSize        size of the header pickle payload
 *   u32  jsonLength         length of the header JSON
 *   ...  header JSON (utf-8), zero padded to a 4 byte boundary
 *   ...  file data
 */

const BLOCK_SIZE = 4194304;

export function readArchive(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(16);
    fs.readSync(fd, head, 0, 16, 0);
    const headerSize = head.readUInt32LE(4);
    const jsonLength = head.readUInt32LE(12);
    const jsonBuf = Buffer.alloc(jsonLength);
    fs.readSync(fd, jsonBuf, 0, jsonLength, 16);
    const header = JSON.parse(jsonBuf.toString('utf8'));
    const base = 8 + headerSize;
    return { header, base, fd };
  } catch (err) {
    fs.closeSync(fd);
    throw err;
  }
}

export function listFiles(header, prefix = '') {
  const out = [];
  const files = header.files || {};
  for (const name of Object.keys(files)) {
    const entry = files[name];
    const rel = prefix ? prefix + '/' + name : name;
    if (entry.files) out.push(...listFiles(entry, rel));
    else out.push({ path: rel, entry });
  }
  return out;
}

export function readEntry(fd, base, entry) {
  if (entry.unpacked) {
    throw new Error('Cannot read unpacked entry from archive: ' + entry.path);
  }
  const buf = Buffer.alloc(entry.size);
  fs.readSync(fd, buf, 0, entry.size, base + Number(entry.offset));
  return buf;
}

function integrityFor(buf) {
  const hash = crypto.createHash('sha256').update(buf).digest('hex');
  const blocks = [];
  for (let off = 0; off < buf.length; off += BLOCK_SIZE) {
    blocks.push(crypto.createHash('sha256').update(buf.subarray(off, off + BLOCK_SIZE)).digest('hex'));
  }
  return { algorithm: 'SHA256', hash, blockSize: BLOCK_SIZE, blocks };
}

/**
 * Rebuilds an asar archive.
 *
 * @param {string} srcFile      original archive (read for untouched entries)
 * @param {string} destFile     archive to write
 * @param {Map<string, Buffer>} replacements  archive-relative path -> new content
 */
export function writeArchive(srcFile, destFile, replacements) {
  const { header, base, fd } = readArchive(srcFile);
  const entries = listFiles(header);
  const chunks = [];
  let offset = 0;

  for (const { path, entry } of entries) {
    if (entry.unpacked) continue;              // stays outside the archive
    let buf = replacements.has(path)
      ? replacements.get(path)
      : readEntry(fd, base, entry);
    entry.size = buf.length;
    entry.offset = String(offset);
    entry.integrity = integrityFor(buf);
    chunks.push(buf);
    offset += buf.length;
  }

  const json = JSON.stringify(header);
  const jsonBuf = Buffer.from(json, 'utf8');
  const pad = (4 - (jsonBuf.length % 4)) % 4;
  const payloadSize = 4 + jsonBuf.length + pad;
  const headerSize = 4 + payloadSize;

  const out = fs.openSync(destFile, 'w');
  try {
    const head = Buffer.alloc(16);
    head.writeUInt32LE(4, 0);
    head.writeUInt32LE(headerSize, 4);
    head.writeUInt32LE(payloadSize, 8);
    head.writeUInt32LE(jsonBuf.length, 12);
    fs.writeSync(out, head);
    fs.writeSync(out, jsonBuf);
    if (pad) fs.writeSync(out, Buffer.alloc(pad));
    for (const c of chunks) fs.writeSync(out, c);
  } finally {
    fs.closeSync(out);
    fs.closeSync(fd);
  }
  return { entries: entries.length, bytes: fs.statSync(destFile).size };
}
