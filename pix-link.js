// Short links to one Burnt Pix in Mark's collection.
// A Burnt Pix tokenId is bytes32: 12 zero bytes, then the 20-byte address of that piece's fractal contract.
//   ?pix=<first 8 hex chars of that address>     short form, for posts
//   ?id=<last 40 hex chars of the tokenId>       the whole address, unambiguous
// A 64-hex tokenId is also accepted for ?id=; the address is still the last 40 hex chars.
// A link is resolved in the profile on screen first, then in Mark's collection 0x7070…47FD,
// so an old ?pix= link still opens when the feed itself is a different profile.
// With no ?pix= or ?id=, the profile's biggest piece leads (most iterations, then lowest token id).
// 8 hex chars are unique across that collection today. If two pieces ever share a prefix, every match
// is returned, ordered by token id (address ascending) — nothing is dropped and nothing is guessed.
(function () {
  const OWNER = '0x7070b7cb8fae99b6c7ddd0eabe831dcb6c3047fd';

  function clean(v) {
    if (v == null) return '';
    return String(v).trim().toLowerCase().replace(/^0x/, '');
  }
  function blank(v) {
    return v == null || String(v).trim() === '';
  }
  function normalizePix(v) {
    const s = clean(v);
    return /^[0-9a-f]{8}$/.test(s) ? s : null;
  }
  function normalizeId(v) {
    const s = clean(v);
    if (/^[0-9a-f]{40}$/.test(s)) return s;
    if (/^[0-9a-f]{64}$/.test(s)) return s.slice(-40);
    return null;
  }
  function addressOf(tokenId) {
    const s = clean(tokenId);
    return /^[0-9a-f]{64}$/.test(s) ? s.slice(-40) : null;
  }
  function tokenIdFromAddress(addr) {
    const s = clean(addr);
    if (!/^[0-9a-f]{40}$/.test(s)) return null;
    return '0x' + s.padStart(64, '0');
  }
  function shortOf(tokenId) {
    const a = addressOf(tokenId);
    return a ? a.slice(0, 8) : null;
  }
  // Which param to honour. A well-formed ?id= wins over ?pix=. A broken ?id= falls through to ?pix=.
  function plan(query) {
    const q = query || {};
    const hasPix = !blank(q.pix);
    const hasId = !blank(q.id);
    if (!hasPix && !hasId) return { kind: 'absent' };
    if (hasId) {
      const id = normalizeId(q.id);
      if (id) return { kind: 'id', id };
    }
    if (hasPix) {
      const pix = normalizePix(q.pix);
      if (pix) return { kind: 'pix', pix };
    }
    return { kind: 'bad' };
  }
  function resolve(ids, query) {
    const p = plan(query);
    if (p.kind === 'absent' || p.kind === 'bad') return { kind: p.kind, ids: [] };
    const list = [];
    for (const raw of ids || []) {
      const address = addressOf(raw);
      if (!address) continue;
      const id = tokenIdFromAddress(address);
      if (id) list.push({ id, address });
    }
    if (p.kind === 'id') {
      const hit = list.find((x) => x.address === p.id);
      return hit ? { kind: 'one', ids: [hit.id] } : { kind: 'none', ids: [] };
    }
    const hits = list.filter((x) => x.address.startsWith(p.pix));
    hits.sort((a, b) => (a.address < b.address ? -1 : a.address > b.address ? 1 : 0));
    if (!hits.length) return { kind: 'none', ids: [] };
    if (hits.length === 1) return { kind: 'one', ids: [hits[0].id] };
    return { kind: 'many', ids: hits.map((h) => h.id) };
  }
  function readQuery(search) {
    const q = new URLSearchParams(String(search || '').replace(/^\?/, ''));
    return { pix: q.get('pix'), id: q.get('id') };
  }
  // Millions with two decimals, so the caption stays one line. 1234567 is 1.23M, and
  // counts under a million stay in M too: 850000 is 0.85M.
  function iterationsLabel(value) {
    if (value == null || value === '') return 'Burnt Pix';
    const n = typeof value === 'number' ? value : Number(String(value).trim());
    if (!Number.isFinite(n)) return 'Burnt Pix';
    return (n / 1e6).toFixed(2) + 'M iterations';
  }
  // Sum of iteration counts already on the pieces. Zeros are included and add nothing.
  // Missing counts are skipped; this does not fetch them.
  function iterationsTotal(pieces) {
    let sum = 0;
    for (const p of pieces || []) {
      const raw = p && p.iterations;
      if (raw == null || raw === '') continue;
      const n = typeof raw === 'number' ? raw : Number(String(raw).trim());
      if (Number.isFinite(n) && n > 0) sum += n;
    }
    return sum;
  }
  // Most iterations first. Ties break on the token address, lowest first, so the leader is stable.
  function order(pieces) {
    return [...(pieces || [])].map((p, i) => ({ p, i })).sort((a, b) => {
      const d = (Number(b.p.iterations) || 0) - (Number(a.p.iterations) || 0);
      if (d) return d;
      const aa = addressOf(a.p.id) || '';
      const bb = addressOf(b.p.id) || '';
      if (aa !== bb) return aa < bb ? -1 : 1;
      return a.i - b.i;
    }).map((x) => x.p);
  }
  function biggest(pieces) {
    return order(pieces)[0] || null;
  }
  // 0 iterations is unrefined. null, once the count has loaded, means the same and stays out of the list.
  function refined(pieces) {
    return (pieces || []).filter((p) => {
      const value = p && p.iterations;
      if (value == null || value === '') return false;
      const n = typeof value === 'number' ? value : Number(String(value).trim());
      return Number.isFinite(n) && n > 0;
    });
  }
  // Default-profile line. The count is the refined pieces the grid shows; unrefined stay out.
  // The sum uses the counts already on those pieces. A comma keeps it one quiet phrase.
  function profileLine(pieces) {
    const count = refined(pieces).length;
    return count + ' refined, ' + iterationsLabel(iterationsTotal(pieces));
  }
  // step +1 is the next-smaller piece (the arrow). The list wraps, so the smallest leads back to the biggest.
  function stepPiece(pieces, currentId, step) {
    const sorted = order(pieces);
    if (sorted.length < 2) return null;
    const cur = addressOf(currentId);
    const i = sorted.findIndex((p) => addressOf(p.id) === cur);
    const dir = step < 0 ? -1 : 1;
    if (i < 0) return dir < 0 ? null : sorted[0];
    return sorted[(i + dir + sorted.length) % sorted.length];
  }
  function nextPiece(pieces, currentId) { return stepPiece(pieces, currentId, 1); }
  function previousPiece(pieces, currentId) { return stepPiece(pieces, currentId, -1); }
  function addressParam(owner) {
    const s = clean(owner || '');
    return /^[0-9a-f]{40}$/.test(s) ? '0x' + s : null;
  }
  // Shareable link to one piece. Uses the short ?pix= form and keeps the profile in ?address=.
  function pieceHref(href, tokenId, owner) {
    const u = new URL(href, 'https://minimalnl.github.io');
    const short = shortOf(tokenId);
    if (short) {
      u.searchParams.set('pix', short);
      u.searchParams.delete('id');
    }
    const who = addressParam(owner);
    if (who) u.searchParams.set('address', who);
    return `${u.pathname}${u.search}${u.hash}`;
  }

  // A visit counts only when the URL was opened with a well-formed ?pix=.
  // ?id= alone is a different link, and a Grid frame is not this trail.
  function entryPixFromSearch(search) {
    const decided = plan(readQuery(search));
    return decided.kind === 'pix' ? decided.pix : '';
  }
  // Another site (a Hup post, a Forever Moment). Same-origin and empty referrers are not stored.
  function externalReferrer(referrer, pageHref) {
    const raw = String(referrer || '').trim();
    if (!raw) return '';
    try {
      const ref = new URL(raw);
      const page = new URL(pageHref);
      if (!ref.origin || ref.origin === 'null' || ref.origin === page.origin) return '';
      return ref.href;
    } catch { return ''; }
  }
  function entryRecord(search, referrer, pageHref, inFrame) {
    if (inFrame) return null;
    const pix = entryPixFromSearch(search);
    if (!pix) return null;
    return { pix, referrer: externalReferrer(referrer, pageHref) };
  }
  // Optional &from=hup or &from=fm on a ?pix= link, for when the post strips document.referrer.
  function exitFrom(search) {
    const q = new URLSearchParams(String(search || '').replace(/^\?/, ''));
    const v = String(q.get('from') || '').trim().toLowerCase();
    return v === 'hup' || v === 'fm' ? v : '';
  }
  function exitFallback(from, referrer) {
    const tag = String(from || '').trim().toLowerCase();
    let host = '';
    try { if (referrer) host = new URL(referrer).hostname; } catch { host = ''; }
    const hup = tag === 'hup' || host === 'hup.social' || host.endsWith('.hup.social');
    if (hup) return 'https://hup.social';
    const fm = tag === 'fm' || host === 'forevermoments.life' || host === 'www.forevermoments.life' || host.endsWith('.forevermoments.life');
    if (fm) return 'https://www.forevermoments.life';
    try {
      if (referrer) {
        const origin = new URL(referrer).origin;
        if (origin && origin !== 'null') return origin;
      }
    } catch { /* no origin */ }
    return '';
  }
  // The live document.referrer still names the same site we stored at arrival.
  function referrerOriginMatches(stored, liveReferrer) {
    try {
      if (!stored || !liveReferrer) return false;
      const a = new URL(stored);
      const b = new URL(liveReferrer);
      return !!a.origin && a.origin !== 'null' && a.origin === b.origin;
    } catch { return false; }
  }
  // 'hidden' | 'piece' (return to the entry pix) | 'post' (leave for the post).
  // A ?pix= visit keeps exit on the entry pix too. Hup and Forever Moments often leave
  // document.referrer empty (external-link warning, noreferrer, or a new tab), and hiding
  // here is what made exit vanish after the first click back.
  // currentShort '*' means several pieces are open. '' means the picture is not drawn yet.
  function backSealMode(entryPix, referrer, currentShort, inFrame, linkKind) {
    const entry = normalizePix(entryPix);
    if (inFrame || !entry) return 'hidden';
    if (linkKind !== 'pix' && linkKind !== 'id') return 'hidden';
    if (currentShort === '*') return 'piece';
    const cur = normalizePix(currentShort) || '';
    if (cur && cur !== entry) return 'piece';
    return 'post';
  }
  // On the entry pix: history.back() while this document is still the arrival history
  // entry and the live referrer matches; otherwise the stored referrer URL. With no
  // referrer, history.back() if the tab already had history at arrival, else close the
  // tab and fall back to from= / the referrer origin.
  function backClick(entryPix, referrer, currentShort, historyLength, liveReferrer, entryHist, inFrame, linkKind, from) {
    const mode = backSealMode(entryPix, referrer, currentShort, inFrame, linkKind);
    if (mode === 'piece') return { kind: 'piece', pix: normalizePix(entryPix) };
    if (mode !== 'post') return { kind: 'none' };
    const ref = String(referrer || '').trim();
    const len = Number(historyLength);
    const arrival = Number(entryHist);
    if (ref) {
      const atArrival = arrival > 1 && len === arrival;
      if (atArrival && len > 1 && referrerOriginMatches(ref, liveReferrer)) return { kind: 'back' };
      return { kind: 'href', href: ref };
    }
    if (arrival > 1) return { kind: 'back' };
    return { kind: 'close', href: exitFallback(from, ref) };
  }

  // Live Hup listings. https://hup.refinedpix.com/ returns { listings: { [tokenId]: { listingId, price, decimals, symbol, url } } }.
  // A Burnt Pix tokenId in this feed is bytes32: 12 zero bytes, then the 20-byte fractal address
  // (see loadPixIds). Match that address, lowercased, so 0x00…fb84 and FB84… are the same piece.
  // The map stays empty until a read succeeds. A failure leaves every card quiet.
  const HUP_FEED = 'https://hup.refinedpix.com/';
  let hupListings = new Map();
  function formatLyx(price, decimals, symbol) {
    let raw;
    try { raw = BigInt(typeof price === 'bigint' ? price : String(price)); }
    catch { return ''; }
    const places = 4;
    const dec = Number.isFinite(Number(decimals)) && Number(decimals) >= 0 ? Math.floor(Number(decimals)) : 18;
    const scale = 10n ** BigInt(dec);
    const neg = raw < 0n;
    if (neg) raw = -raw;
    let whole = raw / scale;
    const frac = raw % scale;
    let fracStr = '';
    if (frac !== 0n) {
      let digits = frac.toString().padStart(dec, '0');
      if (digits.length > places) {
        let rounded = BigInt(digits.slice(0, places));
        if ((digits[places] || '0') >= '5') rounded += 1n;
        const limit = 10n ** BigInt(places);
        if (rounded >= limit) { whole += 1n; digits = ''; }
        else digits = rounded.toString().padStart(places, '0');
      }
      fracStr = digits.replace(/0+$/, '');
    }
    const body = fracStr ? `${whole.toString()}.${fracStr}` : whole.toString();
    const unit = String(symbol || 'LYX').trim() || 'LYX';
    return `${neg ? '-' : ''}${body} ${unit}`;
  }
  function listingHref(value) {
    const url = value && typeof value.url === 'string' ? value.url.trim() : '';
    if (/^https:\/\/hup\.social\/nfts\/42\/\d+$/.test(url)) return url;
    const id = value && value.listingId;
    if (id != null && /^\d+$/.test(String(id).trim())) return 'https://hup.social/nfts/42/' + String(id).trim();
    return '';
  }
  function ingestListings(data) {
    const next = new Map();
    const raw = data && data.listings;
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      for (const [key, value] of Object.entries(raw)) {
        if (!value || typeof value !== 'object') continue;
        const addr = addressOf(key) || normalizeId(key);
        if (!addr) continue;
        const href = listingHref(value);
        const label = formatLyx(value.price, value.decimals, value.symbol || 'LYX');
        if (!href || !label) continue;
        next.set(addr, { label, href });
      }
    }
    hupListings = next;
    return next.size;
  }
  function loadHupListings(opts) {
    const options = opts || {};
    const fetchFn = options.fetch || globalThis.fetch;
    if (typeof fetchFn !== 'function') return Promise.resolve(0);
    const ms = options.timeout == null ? 10000 : Number(options.timeout);
    let timer = 0;
    let ctrl = null;
    if (ms > 0 && typeof AbortController === 'function') {
      ctrl = new AbortController();
      timer = setTimeout(() => { try { ctrl.abort(); } catch { /* already settled */ } }, ms);
    }
    const init = ctrl ? { signal: ctrl.signal } : undefined;
    return Promise.resolve()
      .then(() => fetchFn(options.url || HUP_FEED, init))
      .then((res) => {
        if (!res || res.ok !== true || typeof res.json !== 'function') return 0;
        return Promise.resolve(res.json()).then((body) => ingestListings(body));
      })
      .catch(() => 0)
      .finally(() => { if (timer) clearTimeout(timer); });
  }
  // Keccak-256 of an ASCII string, for the EIP-55 checksum. Not a network call.
  function keccak256Hex(ascii) {
    const data = new Uint8Array(ascii.length);
    for (let i = 0; i < ascii.length; i++) data[i] = ascii.charCodeAt(i) & 0xff;
    const rate = 136;
    const padded = Math.ceil((data.length + 1) / rate) * rate;
    const msg = new Uint8Array(padded);
    msg.set(data);
    msg[data.length] = 0x01;
    msg[padded - 1] ^= 0x80;
    const mask = (1n << 64n) - 1n;
    const rotl = (x, n) => ((x << n) | (x >> (64n - n))) & mask;
    const RC = [
      0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an,
      0x8000000080008000n, 0x000000000000808bn, 0x0000000080000001n,
      0x8000000080008081n, 0x8000000000008009n, 0x000000000000008an,
      0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
      0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n,
      0x8000000000008003n, 0x8000000000008002n, 0x8000000000000080n,
      0x000000000000800an, 0x800000008000000an, 0x8000000080008081n,
      0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
    ];
    const rot = [
      [0, 36, 3, 41, 18],
      [1, 44, 10, 45, 2],
      [62, 6, 43, 15, 61],
      [28, 55, 25, 21, 56],
      [27, 20, 39, 8, 14],
    ];
    const st = Array(25).fill(0n);
    for (let off = 0; off < msg.length; off += rate) {
      for (let i = 0; i < rate / 8; i++) {
        let lane = 0n;
        for (let b = 0; b < 8; b++) lane |= BigInt(msg[off + i * 8 + b]) << BigInt(8 * b);
        st[i] ^= lane;
      }
      for (let round = 0; round < 24; round++) {
        const C = [0n, 0n, 0n, 0n, 0n];
        for (let x = 0; x < 5; x++) C[x] = st[x] ^ st[x + 5] ^ st[x + 10] ^ st[x + 15] ^ st[x + 20];
        const D = [0n, 0n, 0n, 0n, 0n];
        for (let x = 0; x < 5; x++) D[x] = C[(x + 4) % 5] ^ rotl(C[(x + 1) % 5], 1n);
        const B = Array(25);
        for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) {
          B[y + 5 * ((2 * x + 3 * y) % 5)] = rotl((st[x + 5 * y] ^ D[x]) & mask, BigInt(rot[x][y]));
        }
        for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) {
          const i = x + 5 * y;
          st[i] = (B[i] ^ ((~B[((x + 1) % 5) + 5 * y] & mask) & B[((x + 2) % 5) + 5 * y])) & mask;
        }
        st[0] = (st[0] ^ RC[round]) & mask;
      }
    }
    let hex = '';
    for (let i = 0; i < 4; i++) {
      let lane = st[i];
      for (let b = 0; b < 8; b++) {
        hex += Number(lane & 0xffn).toString(16).padStart(2, '0');
        lane >>= 8n;
      }
    }
    return hex;
  }
  function checksumAddress(address) {
    const hex = String(address || '').toLowerCase().replace(/^0x/, '');
    if (!/^[0-9a-f]{40}$/.test(hex)) return String(address || '');
    const hash = keccak256Hex(hex);
    let out = '0x';
    for (let i = 0; i < 40; i++) out += parseInt(hash[i], 16) >= 8 ? hex[i].toUpperCase() : hex[i];
    return out;
  }
  function listingFor(tokenId) {
    const addr = addressOf(tokenId) || normalizeId(tokenId);
    if (!addr) return null;
    return hupListings.get(addr) || null;
  }

  globalThis.PixLink = {
    OWNER, normalizePix, normalizeId, addressOf, tokenIdFromAddress, shortOf,
    plan, resolve, readQuery, pieceHref, iterationsLabel, iterationsTotal, profileLine,
    order, biggest, refined, nextPiece, previousPiece,
    entryPixFromSearch, externalReferrer, entryRecord, exitFrom, exitFallback,
    referrerOriginMatches, backSealMode, backClick,
    HUP_FEED, formatLyx, ingestListings, loadHupListings, listingFor, checksumAddress,
  };
})();
