// Writes one download to the origin-private file system. Synchronous access handles
// exist only in workers and are the one disk API every current browser shares.
let handle;
let position = 0;
let queue = Promise.resolve();

const actions = {
  async open({ file }) { handle = await file.createSyncAccessHandle(); await handle.truncate(0); },
  write({ chunk }) {
    const bytes = new Uint8Array(chunk);
    let done = 0;
    while (done < bytes.byteLength) {
      const wrote = handle.write(bytes.subarray(done), { at: position });
      if (!wrote) throw new DOMException('No space left', 'QuotaExceededError');
      done += wrote;
      position += wrote;
    }
  },
  async close() { try { await handle?.flush(); } finally { await handle?.close(); handle = null; } },
};

onmessage = ({ data }) => {
  queue = queue.then(async () => {
    try { await actions[data.type](data); postMessage({ type: data.type }); }
    catch (error) { postMessage({ type: 'error', name: error?.name, message: String(error?.message || error) }); }
  });
};
