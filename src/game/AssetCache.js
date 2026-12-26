const CACHE_NAME = 'turbo-clash-glb-v2';
const pendingBuffers = new Map();
const pendingPrefetches = new Map();

let cachePromise = null;

function hasCacheApi() {
  return typeof globalThis !== 'undefined'
    && 'caches' in globalThis
    && typeof globalThis.caches?.open === 'function';
}

function getCache() {
  if (!hasCacheApi()) return Promise.resolve(null);
  if (!cachePromise) {
    cachePromise = globalThis.caches.open(CACHE_NAME).catch(() => null);
  }
  return cachePromise;
}

function stripQuery(url) {
  const q = url.indexOf('?');
  return q === -1 ? url : url.slice(0, q);
}

/**
 * Appends build-time content hash (`?v=<sha1_8>`) when available so
 * browser Cache API + immutable CDN headers never serve stale GLB bytes after deploy.
 */
export function resolveVersionedAssetUrl(url) {
  if (!url || typeof url !== 'string') return url;
  if (url.includes('?v=')) return url;
  const hashes = typeof __ASSET_HASHES__ !== 'undefined' ? __ASSET_HASHES__ : null;
  if (!hashes) return url;
  const clean = stripQuery(url);
  const hash = hashes[clean];
  return hash ? `${clean}?v=${hash}` : url;
}

async function readResponseWithProgress(resp, onProgress) {
  if (typeof onProgress !== 'function' || !resp.body) {
    const buf = await resp.arrayBuffer();
    if (typeof onProgress === 'function') onProgress(1);
    return buf;
  }
  const total = Number(resp.headers.get('content-length') || 0);
  if (!total || !Number.isFinite(total)) {
    const buf = await resp.arrayBuffer();
    onProgress(1);
    return buf;
  }
  const reader = resp.body.getReader();
  const chunks = [];
  let loaded = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value && value.byteLength) {
      chunks.push(value);
      loaded += value.byteLength;
      onProgress(Math.min(1, loaded / total));
    }
  }
  const merged = new Uint8Array(loaded);
  let off = 0;
  for (let i = 0; i < chunks.length; i++) {
    merged.set(chunks[i], off);
    off += chunks[i].byteLength;
  }
  onProgress(1);
  return merged.buffer;
}

function writeCacheEntryAsync(versionedUrl, pathname, arrayBuffer) {
  if (!hasCacheApi() || !arrayBuffer || arrayBuffer.byteLength < 32) return;
  getCache().then(async (cache) => {
    if (!cache) return;
    try {
      const resp = new Response(arrayBuffer, {
        status: 200,
        headers: {
          'Content-Type': 'model/gltf-binary',
          'Content-Length': String(arrayBuffer.byteLength),
          'Cache-Control': 'public, max-age=31536000, immutable'
        }
      });
      await cache.put(versionedUrl, resp);
      // Remove any older `?v=` hash entries for the same asset path to keep disk storage tidy
      const keys = await cache.keys();
      for (const req of keys) {
        try {
          const kUrl = new URL(req.url);
          if (kUrl.pathname === pathname && `${kUrl.pathname}${kUrl.search}` !== versionedUrl) {
            cache.delete(req).catch(() => { });
          }
        } catch { }
      }
    } catch {
      // Ignore quota exceeded or transient Cache API errors
    }
  });
}

/**
 * Fetches a `.glb` ArrayBuffer using persistent Cache API first (~1-4ms repeat/live reload),
 * deduplicating concurrent requests and writing misses back to Cache API asynchronously.
 */
export async function fetchGlbArrayBuffer(url, onProgress = null) {
  const versionedUrl = resolveVersionedAssetUrl(url);
  const pathname = stripQuery(versionedUrl);

  if (pendingBuffers.has(versionedUrl)) {
    const buf = await pendingBuffers.get(versionedUrl);
    if (typeof onProgress === 'function') onProgress(1);
    return buf;
  }

  const job = (async () => {
    const cache = await getCache();
    if (cache) {
      try {
        const hit = await cache.match(versionedUrl);
        if (hit) {
          const buf = await hit.arrayBuffer();
          if (buf && buf.byteLength > 28) {
            if (typeof onProgress === 'function') onProgress(1);
            return buf;
          }
        }
      } catch { }
    }

    const resp = await fetch(versionedUrl, { cache: 'default' });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status} loading ${versionedUrl}`);
    }
    const buf = await readResponseWithProgress(resp, onProgress);
    writeCacheEntryAsync(versionedUrl, pathname, buf);
    return buf;
  })();

  pendingBuffers.set(versionedUrl, job);
  try {
    return await job;
  } finally {
    pendingBuffers.delete(versionedUrl);
  }
}

/**
 * Parses a `.glb` asset through `GLTFLoader.parse` backed by persistent Cache API bytes.
 */
export async function parseGlbFromCache(loader, url, onProgress = null) {
  const buf = await fetchGlbArrayBuffer(url, onProgress);
  return await new Promise((resolve, reject) => {
    loader.parse(buf, '/', resolve, reject);
  });
}

/**
 * Warms a `.glb` file into persistent Cache API on idle without running Three.js/BVH parsing or allocating VRAM.
 */
export async function prefetchGlbAsset(url) {
  const versionedUrl = resolveVersionedAssetUrl(url);
  if (pendingPrefetches.has(versionedUrl)) return pendingPrefetches.get(versionedUrl);

  const job = (async () => {
    const cache = await getCache();
    if (cache) {
      try {
        const hit = await cache.match(versionedUrl);
        if (hit) return true;
      } catch { }
    }
    const buf = await fetchGlbArrayBuffer(url, null);
    return Boolean(buf && buf.byteLength > 28);
  })();

  pendingPrefetches.set(versionedUrl, job);
  try {
    return await job;
  } finally {
    pendingPrefetches.delete(versionedUrl);
  }
}
