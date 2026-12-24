const encoder = new TextEncoder();
const message = encoder.encode('Exported using Grab by Astronode (grab.astronode.net)');
const ascii = (bytes) => String.fromCharCode(...bytes);
const read = async (blob, offset, length) => new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer());
const integer = (n) => new Uint8Array([n >>> 24, n >>> 16, n >>> 8, n]);
const uint = (bytes) => new DataView(bytes.buffer).getUint32(0);
const box = (type, ...parts) => {
  const bytes = Uint8Array.from(type, (char) => char.charCodeAt(0));
  return new Blob([integer(8 + parts.reduce((sum, p) => sum + (p.size ?? p.length), 0)), bytes, ...parts]);
};

export async function attribute(blob, type) {
  const start = await read(blob, 0, 13);
  const insert = (offset, ...parts) => new Blob([blob.slice(0, offset), ...parts, blob.slice(offset)], { type });
  if (type === 'image/jpeg' && start[0] === 255 && start[1] === 216) {
    const end = await read(blob, blob.size - 2, 2);
    if (end[0] === 255 && end[1] === 217)
      return insert(blob.size - 2, new Uint8Array([255, 254, 0, message.length + 2]), message);
  }
  if (type === 'image/gif' && /^GIF8[79]a$/.test(ascii(start.slice(0, 6))) && start.length === 13) {
    const offset = 13 + (start[10] & 128 ? 3 * (2 << (start[10] & 7)) : 0);
    if (offset < blob.size) return insert(offset, new Uint8Array([33, 254, message.length]), message, new Uint8Array([0]));
  }
  if (type === 'image/png' && ascii(start.slice(1, 4)) === 'PNG') {
    const end = await read(blob, blob.size - 12, 12);
    if (ascii(end.slice(0, 8)) === '\0\0\0\0IEND') {
      const data = encoder.encode('tEXtComment\0' + new TextDecoder().decode(message));
      let crc = -1;
      for (const byte of data) {
        crc ^= byte;
        for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
      }
      return insert(blob.size - 12, integer(data.length - 4), data, integer(~crc));
    }
  }
  // A terminal moov can grow without moving any media offsets. Keep its existing
  // metadata intact and skip layouts whose offsets cannot safely be preserved.
  if (type === 'video/mp4' && ascii(start.slice(4, 8)) === 'ftyp') {
    let offset = 0;
    for (let i = 0; i < 128 && offset + 8 <= blob.size; i++) {
      const header = await read(blob, offset, 8);
      const size = uint(header);
      if (size < 8 || offset + size > blob.size) break;
      if (ascii(header.slice(4)) === 'moov') {
        if (offset + size !== blob.size || size > 1048576) break;
        const metadata = await read(blob, offset + 8, size - 8);
        // Keep an existing QuickTime or iTunes comment authoritative.
        if (metadata.some((byte, i) => byte === 169 && metadata[i + 1] === 99 &&
            metadata[i + 2] === 109 && metadata[i + 3] === 116)) break;
        const comment = box('©cmt', new Uint8Array([0, message.length, 0, 0]), message);
        const udta = box('udta', comment);
        if (size + udta.size > 0xffffffff) break;
        return new Blob([blob.slice(0, offset), integer(size + udta.size), blob.slice(offset + 4), udta], { type });
      }
      offset += size;
    }
  }
  return blob;
}
