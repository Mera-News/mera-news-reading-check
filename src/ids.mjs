import { createHash } from 'node:crypto';

const sha = (id) => createHash('sha256').update(String(id)).digest();

// The hash keeps two ids apart when they differ only in characters a file name cannot hold.
export function fileId(id) {
  return `${String(id).replace(/[^A-Za-z0-9._-]/g, '_')}-${sha(id).toString('hex').slice(0, 8)}`;
}

export function shardOf(id, n) {
  return sha(id).readUInt32BE(0) % n;
}
