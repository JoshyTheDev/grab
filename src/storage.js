// Where a video lives between downloading and saving. Disk is preferred: the page then
// holds only a few megabytes at a time, whatever the size of the video. Plain HTTP and
// private windows have no disk storage, so those fall back to memory with a hard limit.
const FOLDER = 'downloads';
const LOCK = 'xgrab-download-';
const IN_FLIGHT = 8 * 1048576;
const MEMORY_PART = 8 * 1048576;
const DISK_MARGIN = 32 * 1048576;

export const formatSize = (bytes) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.floor(bytes / 1e6))} MB`);

export class TooLargeError extends Error {
  constructor(total, available, disk) {
    super(`This file is ${total ? formatSize(total) : `over ${formatSize(available)}`}, but ${disk
      ? `this browser only has room for ${formatSize(available)}. Free up some space and try again.`
      : `without disk storage this page can only hold ${formatSize(available)}. Open xgrab over HTTPS outside a private window.`}`);
    this.name = 'TooLargeError';
  }
}

export async function availableDisk(nav = navigator) {
  if (!globalThis.isSecureContext || !nav.storage?.getDirectory || !nav.locks) return 0;
  try {
    await nav.storage.getDirectory(); // private windows can report a quota and still refuse
    const { quota, usage } = await nav.storage.estimate();
    return Math.max(0, quota - usage - DISK_MARGIN);
  } catch { return 0; }
}

// A lock per file, held for as long as the tab uses it, tells other tabs it is not abandoned.
function holdLock(name) {
  return new Promise((resolve, reject) => {
    navigator.locks.request(LOCK + name, () => new Promise((release) => { resolve(release); })).catch(reject);
  });
}

const folder = async () => (await navigator.storage.getDirectory()).getDirectoryHandle(FOLDER, { create: true });

// Removes files left behind by closed or crashed tabs.
export async function clearAbandoned() {
  if (!(await availableDisk())) return;
  try {
    const directory = await folder();
    const { held } = await navigator.locks.query();
    const live = new Set(held.map((lock) => lock.name));
    const names = [];
    for await (const name of directory.keys()) if (!live.has(LOCK + name)) names.push(name);
    await Promise.all(names.map((name) => directory.removeEntry(name).catch(() => {})));
  } catch { /* storage is unavailable, so there is nothing to clear */ }
}

async function openDisk(limit) {
  const name = crypto.randomUUID();
  const unlock = await holdLock(name);
  let directory;
  let worker;
  const remove = async () => {
    worker?.terminate();
    // A handle can take a moment to be released after its worker ends.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try { await directory?.removeEntry(name); break; }
      catch (error) { if (error?.name === 'NotFoundError') break; await new Promise((done) => { setTimeout(done, 100); }); }
    }
    unlock();
  };
  try {
    directory = await folder();
    const file = await directory.getFileHandle(name, { create: true });
    worker = new Worker(new URL('./storage-worker.js', import.meta.url), { type: 'module' });
    let waiting = [];
    let failure;
    let queued = 0;
    const sizes = [];
    const settle = () => { const list = waiting; waiting = []; for (const check of list) check(); };
    worker.onmessage = ({ data }) => {
      if (data.type === 'error') failure ||= Object.assign(new Error(data.message), { name: data.name });
      else if (data.type === 'write') queued -= sizes.shift();
      else worker.finished = data.type;
      settle();
    };
    worker.onerror = (event) => { event.preventDefault(); failure ||= new Error(event.message || 'The storage worker failed.'); settle(); };
    const until = (test) => new Promise((resolve, reject) => {
      const check = () => { if (failure) reject(failure); else if (test()) resolve(); else waiting.push(check); };
      check();
    });
    worker.postMessage({ type: 'open', file });
    await until(() => worker.finished === 'open');
    let bytes = 0;
    return {
      kind: 'disk',
      limit,
      async write(chunk) {
        const buffer = chunk.byteLength === chunk.buffer.byteLength ? chunk.buffer : chunk.slice().buffer;
        const { byteLength } = buffer;
        bytes += byteLength;
        queued += byteLength;
        sizes.push(byteLength);
        worker.postMessage({ type: 'write', chunk: buffer }, [buffer]);
        await until(() => queued < IN_FLIGHT);
      },
      async finish() {
        worker.postMessage({ type: 'close' });
        await until(() => worker.finished === 'close');
        worker.terminate();
        const blob = await file.getFile();
        if (blob.size !== bytes) throw new Error('The saved copy is incomplete. Try again.');
        return blob;
      },
      remove,
    };
  } catch (error) {
    await remove();
    throw error;
  }
}

function openMemory(limit) {
  // Rolling chunks into Blobs lets the browser move them out of the page's heap,
  // and joining Blobs copies nothing.
  let parts = [];
  let chunks = [];
  let pending = 0;
  const roll = () => { if (pending) parts.push(new Blob(chunks)); chunks = []; pending = 0; };
  return {
    kind: 'memory',
    limit,
    async write(chunk) { chunks.push(chunk); pending += chunk.byteLength; if (pending >= MEMORY_PART) roll(); },
    async finish() { roll(); const blob = new Blob(parts); parts = []; return blob; },
    async remove() { parts = []; chunks = []; },
  };
}

// total is null when the server does not say how large the video is.
export async function openStore(total, { memoryLimit }) {
  const disk = await availableDisk();
  let opened;
  if (disk && (total === null || total <= disk)) {
    try { opened = await openDisk(disk); } catch { /* private windows report a quota but refuse files */ }
  }
  if (opened) return opened;
  if (total !== null && total > memoryLimit) {
    const usable = disk < total ? disk : 0;
    throw new TooLargeError(total, Math.max(usable, memoryLimit), usable > memoryLimit);
  }
  return openMemory(memoryLimit);
}
