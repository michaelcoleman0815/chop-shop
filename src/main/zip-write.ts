import { deflateRawSync } from 'zlib'

/** A zip of a few small files, for what another program wants as one: the panel Adobe's installer takes in (a .ccx). */

const CRC = ((): Uint32Array => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(data: Buffer): number {
  let c = 0xffffffff
  for (const b of data) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

export function zipOf(files: { name: string; data: Buffer }[]): Buffer {
  const parts: Buffer[] = []
  const index: Buffer[] = []
  let at = 0
  for (const f of files) {
    const name = Buffer.from(f.name.replace(/\\/g, '/'), 'utf8')
    const packed = deflateRawSync(f.data)
    // Everything the entry and its line in the index say alike: version, UTF-8 names, deflate, a fixed date, the sizes.
    const facts = Buffer.alloc(26)
    facts.writeUInt16LE(20, 0)
    facts.writeUInt16LE(0x0800, 2)
    facts.writeUInt16LE(8, 4)
    facts.writeUInt16LE(0, 6)
    facts.writeUInt16LE(0x5a21, 8)
    facts.writeUInt32LE(crc32(f.data), 10)
    facts.writeUInt32LE(packed.length, 14)
    facts.writeUInt32LE(f.data.length, 18)
    facts.writeUInt16LE(name.length, 22)
    facts.writeUInt16LE(0, 24)
    const entry = Buffer.concat([Buffer.from('504b0304', 'hex'), facts, name, packed])
    const rest = Buffer.alloc(14)
    rest.writeUInt32LE(0o100644 * 0x10000, 6)
    rest.writeUInt32LE(at, 10)
    index.push(Buffer.concat([Buffer.from('504b0102', 'hex'), Buffer.from([20, 3]), facts, rest, name]))
    parts.push(entry)
    at += entry.length
  }
  const list = Buffer.concat(index)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(list.length, 12)
  end.writeUInt32LE(at, 16)
  return Buffer.concat([...parts, list, end])
}
