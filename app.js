// stille feed: read-only feed of one Universal Profile (the Generative Grid block in grid-ad.js is the only wallet part).
const DEFAULT_ADDRESS = '0x7070b7cb8fae99b6c7ddd0eabe831dcb6c3047fd'; // Mark's collection (LUKSO mainnet UP)
const DEFAULT_SOCIAL_ADDRESS = '0x040045d5e3e6abe7ac243af2618f5483525a1491'; // Mark's bot: Moments and Hup whenever the collection is on screen
const RPC = 'https://rpc.mainnet.lukso.network';
const IPFS = 'https://api.universalprofile.cloud/ipfs/';
const FM = 'https://www.forevermoments.life/api/public/v1';
// Hup's API sends no CORS headers, so it is read through a proxy: serve.py locally (/hup-api), and on
// static hosting the Cloudflare Worker in worker/ (see worker/README.md). Paste its URL here, no trailing slash,
// e.g. 'https://quiet-feed-hup.<your-subdomain>.workers.dev'. Optional: Hup posts are read from the LUKSO chain
// first (incl. "Show more"); the proxy is only the fallback when the RPC can't give the post events.
const HUP_PROXY = '';
const LOCAL = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
const HUP_BASE = LOCAL ? '/hup-api' : HUP_PROXY ? HUP_PROXY.replace(/\/+$/, '') + '/api/v1' : null;
const IMG = 'https://api.universalprofile.cloud/image/'; // IPFS image resizer (keeps the original format)
const SAVED_KEY = 'qf:address';
const IN_FRAME = window.parent !== window;
const LSP3_KEY = '0x5ef83ad9559033e6e941db7d7c495acdce616347d28e90c7ce47cbfcfcad3bc5';
const PAGE = 12;
const BURNTPIX = '0x3983151e0442906000dab83c8b1cf3f2d2535f82'; // Burnt Pix (LSP8) op LUKSO mainnet
const LSP4_METADATA = '9afb95cacc9f95858ec44aa8c3b685511002e30ae54415823f406128b85b238e';
const PIX_PAGE = 6;
const FEED_FIRST = 2;
const FEED_PAGE = 6;

const $ = (s) => document.querySelector(s);
const pix = { pieces: [], shown: 0, gen: 0, focusIds: [] };
let focusSeq = 0;
const state = { address: null, social: null, gen: 0, pending: 0, items: [], filter: 'moment', feedShown: FEED_FIRST, fmOffset: 0, fmMore: false, hupPage: 1, hupMore: false, notes: [], postsStarted: false };

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ipfs = (u) => !u ? '' : u.startsWith('ipfs://') ? IPFS + u.slice(7) : u.startsWith('/api/') ? 'https://hup.social' + u : u;
// IPFS images through the resizer (same format, just not bigger than needed); other URLs unchanged.
const cidOf = (u) => (String(u || '').match(/^ipfs:\/\/([A-Za-z0-9]+)/)
  || String(u || '').match(/\/ipfs\/([A-Za-z0-9]+)/)
  || String(u || '').match(/\/image\/([A-Za-z0-9]+)/) || [])[1];
const sized = (u, w) => { const c = cidOf(u); return c ? `${IMG}${c}?width=${w}` : ipfs(u); };
// When the UP cloud IPFS gateway 404s, try public gateways before giving up.
const IPFS_GATEWAYS = [
  'https://api.universalprofile.cloud/ipfs/',
  'https://ipfs.io/ipfs/',
  'https://dweb.link/ipfs/',
  'https://w3s.link/ipfs/',
];
// Universal Everything's Envio indexer keeps a copy of LSP3 even when the CID is gone from IPFS.
const INDEXER = 'https://envio.lukso-mainnet.universal.tech/v1/graphql';
const isAddr = (a) => /^0x[0-9a-fA-F]{40}$/.test(a || '');
// Mark's collection always reads Moments and Hup from the bot: the plain page, his Grid,
// ?address=, and a saved address. Every other profile keeps its own posts.
function socialFor(profile) {
  const who = String(profile || '').toLowerCase();
  return who === DEFAULT_ADDRESS ? DEFAULT_SOCIAL_ADDRESS : who;
}
function socialAddress(profile) {
  return socialFor(profile);
}
const short = (a) => a.slice(0, 6) + '…' + a.slice(-4);
const fmtDate = (ms) => new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

async function getJSON(url, opts) {
  const r = await fetch(url, opts);
  if (!r.ok) throw new Error(r.status + ' ' + url);
  return r.json();
}

// ---------- Small cache (localStorage, with expiry; silently does nothing when storage is blocked) ----------
const cache = {
  get(k) {
    try {
      const v = JSON.parse(localStorage.getItem('qf:c:' + k));
      if (v && (!v.e || v.e > Date.now())) return v.v;
    } catch {}
    return undefined;
  },
  set(k, v, ttlMs) {
    const item = JSON.stringify({ v, e: ttlMs ? Date.now() + ttlMs : 0 });
    try { localStorage.setItem('qf:c:' + k, item); } catch {
      try { // full: drop our cached entries (never the saved address) and retry once
        Object.keys(localStorage).filter((x) => x.startsWith('qf:c:')).forEach((x) => localStorage.removeItem(x));
        localStorage.setItem('qf:c:' + k, item);
      } catch {}
    }
  },
};
const MIN = 60 * 1000;
async function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const v = await fn();
  cache.set(key, v, ttlMs);
  return v;
}

// ---------- LUKSO RPC (calls made in the same moment go out as one JSON-RPC batch) ----------
let rpcQueue = [];
function rpc(method, params) {
  return new Promise((resolve, reject) => {
    rpcQueue.push({ method, params, resolve, reject });
    if (rpcQueue.length === 1) setTimeout(flushRpc, 0);
  });
}
function sendRpc(part) {
  return getJSON(RPC, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(part.map((c, id) => ({ jsonrpc: '2.0', id, method: c.method, params: c.params }))) }).then((res) => {
    const byId = new Map((Array.isArray(res) ? res : [res]).map((r) => [r.id, r]));
    part.forEach((c, id) => {
      const r = byId.get(id);
      if (!r) c.reject(new Error('No answer'));
      else if (r.error) c.reject(new Error(r.error.message));
      else c.resolve(r.result);
    });
  }).catch((e) => { part.forEach((c) => c.reject(e)); });
}
async function flushRpc() {
  const all = rpcQueue; rpcQueue = [];
  for (let i = 0; i < all.length; i += 40) await sendRpc(all.slice(i, i + 40));
}
// The large picture must not wait in a batch behind the profile, the posts, or the rest of the collection.
function rpcImmediate(method, params) {
  return new Promise((resolve, reject) => { sendRpc([{ method, params, resolve, reject }]); });
}
const rpcCall = (to, data) => rpc('eth_call', [{ to, data }, 'latest']);
const rpcCallNow = (to, data) => rpcImmediate('eth_call', [{ to, data }, 'latest']);
// ---------- LSP3 via LUKSO RPC ----------
function decodeUrlFromValue(hex) {
  // ABI-encoded bytes -> raw value
  const h = hex.slice(2);
  const len = parseInt(h.slice(64, 128), 16);
  const v = h.slice(128, 128 + len * 2);
  if (!v) return null;
  let urlHex;
  if (v.startsWith('0000')) { // VerifiableURI: 0x0000 + method(4) + hashLen(2) + hash + url
    const hashLen = parseInt(v.slice(12, 16), 16);
    urlHex = v.slice(16 + hashLen * 2);
  } else { // legacy JSONURL: method(4) + hash(32) + url
    urlHex = v.slice(8 + 64);
  }
  const bytes = new Uint8Array(urlHex.match(/../g).map((b) => parseInt(b, 16)));
  return new TextDecoder().decode(bytes);
}
async function fetchIpfsJson(url) {
  if (!url) throw new Error('No metadata URL');
  if (url.startsWith('data:')) return (await fetch(url)).json();
  const cid = cidOf(url) || (url.startsWith('ipfs://') ? url.slice(7) : null);
  if (!cid) return getJSON(ipfs(url));
  let last;
  for (const g of IPFS_GATEWAYS) {
    try { return await getJSON(g + cid); } catch (e) { last = e; }
  }
  throw last || new Error('IPFS unreachable');
}
async function loadLSP3FromIndex(address) {
  const query = `query($a:String!){ Profile(where:{id:{_eq:$a}}){ id name description profileImages { src width height url } } }`;
  const d = await getJSON(INDEXER, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query, variables: { a: address.toLowerCase() } }),
  });
  const p = (d.data && d.data.Profile || [])[0];
  if (!p || (!p.name && !(p.profileImages || []).length)) throw new Error('No indexed profile');
  const imgs = [...(p.profileImages || [])].sort((a, b) => (a.width || 0) - (b.width || 0));
  const img = imgs.find((i) => (i.width || 0) >= 224) || imgs[imgs.length - 1];
  const raw = (img && (img.src || img.url)) || '';
  return { name: p.name, description: p.description || '', image: raw ? sized(raw, 224) : '' };
}
function profileFromLSP3Json(json) {
  const p = json.LSP3Profile || json;
  const imgs = [...(p.profileImage || [])].sort((a, b) => (a.width || 0) - (b.width || 0));
  const img = imgs.find((i) => (i.width || 0) >= 224) || imgs[imgs.length - 1];
  return { name: p.name, description: p.description, image: img ? sized(img.url, 224) : '' };
}
// Prefer on-chain VerifiableURI → IPFS. If the CID is missing (common after a flaky pin), fall back to the
// LUKSO indexer that Universal Everything uses — same name and photo, without re-publishing.
const loadLSP3 = (address) => cached('lsp3:' + address, 10 * MIN, async () => {
  try {
    const result = await rpcCall(address, '0x54f6127f' + LSP3_KEY.slice(2));
    if (result && result !== '0x') {
      const url = decodeUrlFromValue(result);
      if (url) return profileFromLSP3Json(await fetchIpfsJson(url));
    }
  } catch (e) { console.warn('LSP3 via IPFS failed, trying indexer', e); }
  try { return await loadLSP3FromIndex(address); }
  catch (e) { console.warn('LSP3 via indexer failed', e); }
  throw new Error('No LSP3 profile');
});

// ---------- Burnt Pix (LSP8 tokenIdsOf + on-chain LSP4Metadata per token) ----------
async function loadPixIds(address) {
  const r = (await rpcCall(BURNTPIX, '0xa3b261f2' + address.slice(2).padStart(64, '0'))).slice(2);
  const n = parseInt(r.slice(64, 128), 16) || 0;
  return [...Array(n)].map((_, i) => '0x' + r.slice(128 + i * 64, 192 + i * 64));
}
const pixLink = (id) => `https://universaleverything.io/asset/${BURNTPIX}/tokenId/${id}`;
// Each tokenId is the address of its fractal contract; iterations() there is a 32-byte answer,
// so we can sort without downloading every piece's ~0.5 MB on-chain SVG.
async function loadPixIterations(id) {
  return Number(BigInt(await rpcCall('0x' + id.slice(-40), '0x4358d2be')));
}
async function loadPixMeta(id, opts) {
  const call = opts && opts.immediate ? rpcCallNow : rpcCall;
  const url = decodeUrlFromValue(await call(BURNTPIX, '0x16e023b3' + id.slice(2) + LSP4_METADATA));
  const json = url.startsWith('data:') ? JSON.parse(url.slice(url.indexOf(',') + 1)) : await getJSON(ipfs(url));
  const md = json.LSP4Metadata || {};
  const img = (md.images || [])[0]?.[0]?.url || '';
  const it = (md.attributes || []).find((a) => a.key === 'Iterations')?.value;
  return { id, img, iterations: it, link: pixLink(id) };
}
// Cached thumbnails built by scripts/build-thumbs.mjs (GitHub Action) for the default profile.
async function loadPixCache(address) {
  const d = await getJSON('thumbs/index.json');
  if (d.address !== address.toLowerCase()) return null;
  return d.pieces.map((p) => ({ id: p.id, iterations: p.iterations, img: p.thumb ? 'thumbs/' + p.thumb : '', img1x: p.thumb1x ? 'thumbs/' + p.thumb1x : '', link: pixLink(p.id) }));
}
// One on-chain SVG per piece. The large view and a later thumbnail share it.
const pixMeta = new Map();
const pixMetaWait = new Map();
function pixKey(id) {
  return (PixLink.addressOf(id) || String(id || '')).toLowerCase();
}
function applyPixMeta(p, meta) {
  if (!meta) return p;
  if (meta.img != null) p.img = meta.img;
  if (meta.link) p.link = meta.link;
  if (p.iterations == null && meta.iterations != null) p.iterations = meta.iterations;
  return p;
}
function ensurePixImg(p, opts) {
  const key = pixKey(p.id);
  if (p.img != null) {
    if (!pixMeta.has(key)) pixMeta.set(key, { img: p.img, link: p.link || pixLink(p.id), iterations: p.iterations });
    return Promise.resolve(p);
  }
  if (pixMeta.has(key)) return Promise.resolve(applyPixMeta(p, pixMeta.get(key)));
  if (pixMetaWait.has(key)) return pixMetaWait.get(key).then((meta) => applyPixMeta(p, meta));
  const job = loadPixMeta(p.id, opts).then((meta) => {
    const stored = { img: meta.img || '', link: meta.link || pixLink(p.id), iterations: meta.iterations };
    pixMeta.set(key, stored);
    for (const piece of pix.pieces) {
      if (pixKey(piece.id) === key) applyPixMeta(piece, stored);
    }
    return stored;
  }).catch(() => {
    const stored = { img: '', link: pixLink(p.id) };
    pixMeta.set(key, stored);
    return stored;
  });
  pixMetaWait.set(key, job);
  return job.then((meta) => applyPixMeta(p, meta));
}
function priceSeal(id) {
  const sale = PixLink.listingFor(id);
  if (!sale) return '';
  return `<a class="pix-price" href="${esc(sale.href)}" target="_blank" rel="noopener">${esc(sale.label)}</a>`;
}
function paintSale(parent, id) {
  if (!parent) return;
  const html = priceSeal(id);
  const old = parent.querySelector('.pix-price');
  if (!html) { if (old) old.remove(); return; }
  const host = document.createElement('div');
  host.innerHTML = html;
  const next = host.firstElementChild;
  if (!next) return;
  if (old && old.getAttribute('href') === next.getAttribute('href') && old.textContent === next.textContent) return;
  if (old) old.replaceWith(next);
  else parent.append(next);
}
function refreshListingSeals() {
  if (saleOnly) redrawGrid();
  else {
    document.querySelectorAll('#pixGrid .pix').forEach((card) => {
      paintSale(card.querySelector('.pix-cap'), card.dataset.id);
    });
  }
  document.querySelectorAll('#pixBody .pix-one').forEach((article) => {
    if (!article.dataset.id) return;
    paintSale(article.querySelector('.pix-one-side'), article.dataset.id);
  });
  syncFullNav();
}
function pixCard(p) {
  const open = (pix.focusIds || []).some((id) => pixKey(id) === pixKey(p.id));
  const href = PixLink.pieceHref(location.href, p.id, state.address);
  const imgTag = p.img ? (p.img1x ? `<img src="${esc(p.img1x)}" srcset="${esc(p.img1x)} 1x, ${esc(p.img)} 2x" alt="Burnt Pix" loading="lazy" decoding="async">` : `<img src="${esc(p.img)}" alt="Burnt Pix" loading="lazy" decoding="async">`) : '<span class="pix-empty"></span>';
  const count = PixLink.iterationsLabel(p.iterations);
  const sale = priceSeal(p.id);
  return `<div class="pix${open ? ' on' : ''}" data-id="${esc(p.id)}"><a class="pix-open" href="${esc(href)}" title="View this Burnt Pix">${imgTag}</a><span class="pix-cap"><a class="pix-open" href="${esc(href)}">${esc(count)}</a>${sale}</span></div>`;
}
// The picture itself waits until the card is near the screen. Thumbs that are already filled in stay as they are.
// Cards are not watched until the large view has taken its space: on a short first paint the grid is in
// the viewport, and an eager watch would fetch a picture the hero then pushes below the fold.
let focusReady = false;
const pixPending = [];
function armPixCard(card, p, gen) {
  const load = () => {
    if (gen !== pix.gen) return;
    ensurePixImg(p).then(() => {
      if (gen !== pix.gen || !card.isConnected) return;
      card.outerHTML = pixCard(p);
      markOpenThumb();
    });
  };
  if (!('IntersectionObserver' in window)) { load(); return; }
  const io = new IntersectionObserver((es) => {
    if (!es.some((x) => x.isIntersecting)) return;
    io.disconnect();
    load();
  }, { rootMargin: '80px 0px' });
  io.observe(card);
}
function whenPixVisible(card, p, gen) {
  if (!card || p.img != null) return;
  if (!focusReady) { pixPending.push({ card, p, gen }); return; }
  armPixCard(card, p, gen);
}
function settleFocus() {
  focusReady = true;
  const waiting = pixPending.splice(0);
  for (const item of waiting) {
    if (item.gen !== pix.gen || !item.card.isConnected || item.p.img != null) continue;
    armPixCard(item.card, item.p, item.gen);
  }
}
let saleOnly = false;
function saleOn() {
  try { return new URLSearchParams(location.search).get('sale') === '1'; } catch { return false; }
}
function gridPieces() {
  return saleOnly ? pix.pieces.filter((p) => PixLink.listingFor(p.id)) : pix.pieces;
}
function syncSaleUi() {
  const toggle = $('#saleToggle');
  const clear = $('#saleClear');
  if (toggle) toggle.setAttribute('aria-pressed', saleOnly ? 'true' : 'false');
  if (clear) clear.hidden = !saleOnly;
}
function writeSale(on) {
  const u = new URL(location.href);
  if (on) u.searchParams.set('sale', '1');
  else u.searchParams.delete('sale');
  history.replaceState(null, '', `${u.pathname}${u.search}${u.hash}`);
}
function redrawGrid() {
  pix.shown = 0;
  const grid = $('#pixGrid');
  const foot = $('#pixFoot');
  if (grid) grid.innerHTML = '';
  if (foot) foot.innerHTML = '';
  showMorePix();
}
function setSaleOnly(on) {
  saleOnly = !!on;
  syncSaleUi();
  writeSale(saleOnly);
  const sec = $('#pixSection');
  syncFullNav();
  if (!sec || sec.hidden || !pix.pieces.length) return;
  redrawGrid();
}
let pixTotal = null;
function rememberPixTotal(address, pieces) {
  if (String(address || '').toLowerCase() !== DEFAULT_ADDRESS) { pixTotal = null; paintPixTotal(); return; }
  pixTotal = { address: DEFAULT_ADDRESS, label: PixLink.profileLine(pieces) };
  paintPixTotal();
}
function paintPixTotal() {
  const line = $('#pixTotal');
  if (!line) return;
  if (!pixTotal) { line.hidden = true; line.textContent = ''; return; }
  line.hidden = false;
  line.textContent = pixTotal.label;
}
function addressButton(address) {
  const full = PixLink.checksumAddress(address);
  return `<button type="button" class="addr" data-addr="${esc(full)}" title="Copy address" aria-label="Copy address"><span class="addr-label">${esc(short(address))}</span><span class="addr-done" aria-hidden="true">copied</span></button>`;
}
function showMorePix() {
  const gen = pix.gen;
  const source = gridPieces();
  const next = source.slice(pix.shown, pix.shown + PIX_PAGE);
  pix.shown += next.length;
  const grid = $('#pixGrid');
  next.forEach((p) => {
    grid.insertAdjacentHTML('beforeend', pixCard(p));
    whenPixVisible(grid.lastElementChild, p, gen);
  });
  const rest = source.length - pix.shown;
  $('#pixFoot').innerHTML = rest > 0 ? `<button class="more" id="pixMore">Show more</button>` : '';
  if (rest > 0) $('#pixMore').onclick = showMorePix;
  markOpenThumb();
}
function noPieces(gen, address) {
  if (gen !== pix.gen || address !== state.address) return;
  if (PixLink.plan(safePixQuery()).kind === 'absent') hideFocus();
  releaseHero();
}
// The large pix is the first thing a visitor should see. Profile, posts, and the thumbnail grid
// wait on this gate until that image has loaded (or until it is clear there is no image).
let heroGate = Promise.resolve();
let releaseHeroGate = () => {};
function holdHero() {
  const token = {};
  let open = false;
  let resolve = () => {};
  heroGate = new Promise((r) => { resolve = r; });
  const finish = () => {
    if (open || releaseHeroGate.token !== token) return;
    open = true;
    resolve();
  };
  finish.token = token;
  releaseHeroGate = finish;
  setTimeout(finish, 15000);
}
function releaseHero() { releaseHeroGate(); }
function afterHero(fn) { const gate = heroGate; gate.then(fn); }
function watchHeroImg(img) {
  if (!img) return;
  const finish = releaseHeroGate;
  const done = () => finish();
  if (img.complete && img.naturalWidth) done();
  else {
    img.addEventListener('load', done, { once: true });
    img.addEventListener('error', done, { once: true });
  }
}
async function showPix(address) {
  // A link that matches nothing has no large picture to wait for.
  if (PixLink.plan(safePixQuery()).kind === 'bad') releaseHero();
  pix.gen++; pix.pieces = []; pix.shown = 0;
  const gen = pix.gen;
  const sec = $('#pixSection'); sec.hidden = true;
  let pieces = await loadPixCache(address).catch(() => null);
  if (!pieces) {
    let ids = [];
    try { ids = await cached('pixids:' + address, 10 * MIN, () => loadPixIds(address)); }
    catch { noPieces(gen, address); return; }
    if (gen !== pix.gen || address !== state.address) return;
    if (!ids.length) { noPieces(gen, address); return; }
    const its = await cached('pixit:' + address, 10 * MIN, async () =>
      Object.fromEntries(await Promise.all(ids.map(async (id) => [id, await loadPixIterations(id).catch(() => 0)]))));
    if (gen !== pix.gen || address !== state.address) return;
    pieces = ids.map((id) => ({ id, img: null, link: pixLink(id), iterations: its[id] || 0 }));
  }
  if (gen !== pix.gen || address !== state.address) return;
  // The heading stays hidden until this filter has run, so a raw total never flashes.
  // Profile line from this list: refined count for the grid, sum of the counts already loaded.
  rememberPixTotal(address, pieces);
  pieces = PixLink.refined(pieces);
  if (!pieces.length) { noPieces(gen, address); return; }
  sec.hidden = false;
  pix.pieces = PixLink.order(pieces);
  saleOnly = saleOn();
  syncSaleUi();
  syncNext();
  $('#pixGrid').innerHTML = ''; $('#pixFoot').innerHTML = '';
  // The large picture is chosen and fetched before any thumbnail asks for its SVG.
  applyProfileLead();
  afterHero(() => {
    if (gen !== pix.gen || address !== state.address) return;
    if (!pix.shown) showMorePix();
    settleFocus();
  });
}

// ---------- One Burnt Pix, from ?pix= or ?id=, or the profile's biggest ----------
// A link is tried in the profile on screen first, then in Mark's collection (PixLink.OWNER).
// With no link, that profile's biggest piece leads, and the URL stays a profile URL until a piece is opened.
// A link that doesn't match leaves a quiet note; the feed below is unchanged.
const PIX_MISS = 'No Burnt Pix matches this link.';
const PIX_LATER = 'This Burnt Pix can\'t be opened right now.';
function safePixQuery() {
  try { return PixLink.readQuery(location.search); } catch { return {}; }
}
function plainClick(e) {
  return !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0;
}
function syncTitle(cards) {
  const plan = PixLink.plan(safePixQuery());
  if ((plan.kind === 'pix' || plan.kind === 'id') && cards && cards.length === 1) {
    document.title = PixLink.iterationsLabel(cards[0].iterations) + ' · stille feed';
  } else document.title = 'stille feed';
}
function markOpenThumb() {
  const open = new Set((pix.focusIds || []).map(pixKey));
  document.querySelectorAll('#pixGrid .pix').forEach((a) => {
    a.classList.toggle('on', open.has(pixKey(a.dataset.id)));
  });
}
function syncNext() {
  const btn = $('#pixNext');
  if (!btn) return;
  const id = pix.focusIds.length === 1 ? pix.focusIds[0] : null;
  const inList = !!(id && pix.pieces.length >= 2 && pix.pieces.some((p) => pixKey(p.id) === pixKey(id)));
  btn.hidden = !inList;
}
const ENTRY_PIX_KEY = 'qf.entryPix';
const ENTRY_REF_KEY = 'qf.entryRef';
const ENTRY_HIST_KEY = 'qf.entryHist';
function readEntry() {
  try {
    return {
      pix: sessionStorage.getItem(ENTRY_PIX_KEY) || '',
      referrer: sessionStorage.getItem(ENTRY_REF_KEY) || '',
      hist: Number(sessionStorage.getItem(ENTRY_HIST_KEY) || ''),
    };
  } catch { return { pix: '', referrer: '', hist: NaN }; }
}
function clearEntry() {
  try {
    sessionStorage.removeItem(ENTRY_PIX_KEY);
    sessionStorage.removeItem(ENTRY_REF_KEY);
    sessionStorage.removeItem(ENTRY_HIST_KEY);
  } catch {}
  syncBackSeal();
}
// Remember the ?pix= this tab was opened with, and an external referrer when there is one.
function armEntry() {
  if (IN_FRAME) { clearEntry(); return; }
  const record = PixLink.entryRecord(location.search, document.referrer, location.href, false);
  if (!record) { clearEntry(); return; }
  try {
    sessionStorage.setItem(ENTRY_PIX_KEY, record.pix);
    if (record.referrer) sessionStorage.setItem(ENTRY_REF_KEY, record.referrer);
    else sessionStorage.removeItem(ENTRY_REF_KEY);
    sessionStorage.setItem(ENTRY_HIST_KEY, String(history.length));
  } catch {}
}
function entryCurrentShort() {
  if (pix.focusIds.length > 1) return '*';
  if (pix.focusIds.length !== 1) return '';
  return PixLink.shortOf(pix.focusIds[0]) || '';
}
function syncBackSeal() {
  const btn = $('#pixBack');
  if (!btn) return;
  const e = readEntry();
  const mode = PixLink.backSealMode(e.pix, e.referrer, entryCurrentShort(), IN_FRAME, PixLink.plan(safePixQuery()).kind);
  btn.hidden = mode === 'hidden';
}
function pinHere(y) {
  const pin = () => { if (Math.abs(window.scrollY - y) > 1) window.scrollTo(0, y); };
  pin();
  requestAnimationFrame(pin);
}
function returnToEntry(short) {
  const y = window.scrollY;
  const piece = pix.pieces.find((p) => PixLink.shortOf(p.id) === short);
  if (piece) presentPix(piece, 'replace');
  else {
    const u = new URL(location.href);
    u.searchParams.set('pix', short);
    u.searchParams.delete('id');
    history.replaceState(null, '', `${u.pathname}${u.search}${u.hash}`);
    showPixFocus();
  }
  pinHere(y);
}
function hideFocus() {
  const sec = $('#pixFocus');
  const body = $('#pixBody');
  if (sec) sec.hidden = true;
  if (body) body.innerHTML = '';
  pix.focusIds = [];
  syncNext();
  syncBackSeal();
  markOpenThumb();
  document.title = 'stille feed';
}
function focusNote(text) {
  const sec = $('#pixFocus');
  const body = $('#pixBody');
  if (!sec || !body) return;
  sec.hidden = false;
  body.innerHTML = `<p class="note">${esc(text)}</p>`;
  pix.focusIds = [];
  syncNext();
  syncBackSeal();
  markOpenThumb();
  document.title = 'stille feed';
}
function renderPixFocus(cards) {
  const sec = $('#pixFocus');
  if (!sec) return;
  sec.hidden = false;
  pix.focusIds = cards.map((p) => p.id);
  const many = cards.length > 1;
  const note = many ? '<p class="note">This short link matches more than one Burnt Pix. All of them are shown, in token-id order.</p>' : '';
  const body = $('#pixBody');
  if (!body) return;
  body.innerHTML = note + cards.map((p) => {
    const img = p.img
      ? `<button type="button" class="pix-shot" aria-label="View fullscreen"><img src="${esc(p.img)}" alt="Burnt Pix" width="768" height="768" fetchpriority="high" decoding="async"></button>`
      : '<span class="pix-empty"></span>';
    const addr = PixLink.addressOf(p.id) || '';
    const suffix = many && addr ? ' · ' + addr.slice(0, 8) + '…' + addr.slice(-4) : '';
    const sale = priceSeal(p.id);
    const full = p.img ? `<button type="button" class="pix-full" aria-label="Fullscreen"><svg viewBox="0 0 14 14" aria-hidden="true" focusable="false"><path d="M1.6 5V1.6H5M9 1.6h3.4V5M12.4 9v3.4H9M5 12.4H1.6V9" fill="none" stroke="currentColor" stroke-width="1.2"/></svg><span class="pix-full-word">fullscreen</span></button>` : '';
    return `<article class="pix-one" data-id="${esc(p.id)}">${img}<div class="pix-one-meta"><span class="pix-one-count">${esc(PixLink.iterationsLabel(p.iterations) + suffix)}</span>${full}<span class="pix-one-side"><a href="${esc(p.link)}" target="_blank" rel="noopener">Universal Everything ↗</a>${sale}</span></div></article>`;
  }).join('');
  syncNext();
  syncBackSeal();
  markOpenThumb();
  syncTitle(cards);
  watchHeroImg(sec.querySelector('img'));
  syncPixFull();
}
function writePixUrl(tokenId) {
  history.pushState(null, '', PixLink.pieceHref(location.href, tokenId, state.address));
}
function presentPix(p, hist) {
  const seq = ++focusSeq;
  if (hist === 'replace') history.replaceState(null, '', PixLink.pieceHref(location.href, p.id, state.address));
  else if (hist === 'push' || hist === 'stay') writePixUrl(p.id);
  const draw = () => {
    if (seq !== focusSeq) return;
    renderPixFocus([p]);
    // A thumbnail is opened from further down the page, so bring that picture up.
    // The next arrow stays where the visitor already is.
    if (hist === 'push') {
      const sec = $('#pixFocus');
      if (sec) sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };
  draw();
  if (p.img == null) ensurePixImg(p, { immediate: true }).then(draw);
}
function applyProfileLead() {
  const plan = PixLink.plan(safePixQuery());
  if (plan.kind === 'bad') { releaseHero(); return; }
  if (plan.kind === 'absent') {
    const top = PixLink.biggest(pix.pieces);
    if (top) presentPix(top, null);
    else { hideFocus(); releaseHero(); }
    return;
  }
  const found = PixLink.resolve(pix.pieces.map((p) => p.id), safePixQuery());
  if (found.kind !== 'one' && found.kind !== 'many') return;
  const cards = found.ids.map((id) => pix.pieces.find((p) => pixKey(p.id) === pixKey(id))).filter(Boolean);
  if (!cards.length) return;
  const seq = ++focusSeq;
  const draw = () => { if (seq === focusSeq) renderPixFocus(cards); };
  draw();
  Promise.all(cards.map((p) => (p.img == null ? ensurePixImg(p, { immediate: true }) : null))).then(draw);
}
function barePieceLink() {
  const plan = PixLink.plan(safePixQuery());
  if (plan.kind !== 'pix' && plan.kind !== 'id') return false;
  try {
    const address = new URLSearchParams(location.search).get('address');
    return address == null || String(address).trim() === '';
  } catch { return false; }
}
function movePix(step) {
  const id = pix.focusIds.length === 1 ? pix.focusIds[0] : null;
  if (!id || !pix.pieces.some((p) => pixKey(p.id) === pixKey(id))) return;
  const nxt = step < 0 ? PixLink.previousPiece(pix.pieces, id) : PixLink.nextPiece(pix.pieces, id);
  if (!nxt) return;
  presentPix(nxt, 'stay');
}
async function idsOf(address) {
  // Thumbs exist only for the default profile. Other collections go straight to the chain.
  if (address === DEFAULT_ADDRESS) {
    const cachedPieces = await loadPixCache(address).catch(() => null);
    if (cachedPieces) return cachedPieces.map((p) => p.id);
  }
  return cached('pixids:' + address, 10 * MIN, () => loadPixIds(address));
}
// The picture and its iteration count come from one metadata read. That read goes out on its own,
// ahead of the collection-wide iteration calls the arrow and the grid need later.
async function pieceFor(id, opts) {
  const have = pix.pieces.find((p) => pixKey(p.id) === pixKey(id));
  if (have) {
    await ensurePixImg(have, opts);
    return have;
  }
  const p = { id, img: null, link: pixLink(id), iterations: null };
  await ensurePixImg(p, opts);
  return p;
}
async function showPixFocus() {
  const q = safePixQuery();
  const plan = PixLink.plan(q);
  if (plan.kind === 'absent') { settleFocus(); return; }
  holdHero();
  focusReady = false;
  if (plan.kind === 'bad') { focusNote(PIX_MISS); releaseHero(); settleFocus(); return; }
  const seq = ++focusSeq;
  const sec = $('#pixFocus');
  if (sec) {
    sec.hidden = false;
    // Keep a picture already on screen (Back) instead of blanking it while the same collection resolves.
    if (!sec.querySelector('img')) { const body = $('#pixBody'); if (body) body.innerHTML = '<p class="note">One moment…</p>'; }
  }
  // A full ?id= already names the token, so its picture starts now, on its own request.
  // A short ?pix= still needs the collection list; that list starts immediately, and for Mark's
  // collection it does not wait on the profile currently on screen.
  const early = plan.kind === 'id' && PixLink.tokenIdFromAddress(plan.id)
    ? pieceFor(PixLink.tokenIdFromAddress(plan.id), { immediate: true }) : null;
  const profile = fallbackAddress();
  const ownerIds = profile !== PixLink.OWNER ? idsOf(PixLink.OWNER) : null;
  try {
    let owner = profile;
    let ids = await idsOf(profile);
    if (seq !== focusSeq) return;
    let found = PixLink.resolve(ids, q);
    if (found.kind !== 'one' && found.kind !== 'many' && ownerIds) {
      owner = PixLink.OWNER;
      ids = await ownerIds;
      if (seq !== focusSeq) return;
      found = PixLink.resolve(ids, q);
    }
    if (found.kind !== 'one' && found.kind !== 'many') {
      if (seq !== focusSeq) return;
      focusNote(PIX_MISS);
      releaseHero();
      if (!IN_FRAME && !state.address) show(fallbackAddress());
      settleFocus();
      return;
    }
    const cards = [];
    for (const id of found.ids) {
      if (seq !== focusSeq) return;
      const reuse = early && found.ids.length === 1 && plan.kind === 'id' && pixKey(id) === pixKey(PixLink.tokenIdFromAddress(plan.id));
      cards.push(reuse ? await early : await pieceFor(id, { immediate: true }));
      if (seq !== focusSeq) return;
    }
    if (seq !== focusSeq) return;
    // A post link has no ?address=. When it resolves in Mark's collection, that collection
    // is the feed underneath, so the arrow can continue from this piece.
    const bareOwner = !IN_FRAME && barePieceLink() && owner === PixLink.OWNER && cards.length === 1;
    renderPixFocus(cards);
    const nextOwner = bareOwner ? PixLink.OWNER : owner;
    if (!IN_FRAME && (!state.address || (bareOwner && state.address !== PixLink.OWNER))) show(nextOwner, { waitForHero: true });
    afterHero(() => { if (seq === focusSeq) settleFocus(); });
  } catch (e) {
    console.warn('Burnt Pix link', e);
    if (seq === focusSeq) { focusNote(PIX_LATER); releaseHero(); if (!IN_FRAME && !state.address) show(fallbackAddress()); settleFocus(); }
  }
}

// ---------- Forever Moments ----------
async function loadMoments(address, offset) {
  const d = await getJSON(`${FM}/moments?owner=${address}&limit=${PAGE}&offset=${offset}`);
  const ms = d.data?.moments || [];
  return {
    more: !!d.meta?.hasMore,
    items: ms.map((m) => ({
      kind: 'moment', t: (m.createdAt || 0) * 1000,
      title: m.title, text: m.description, collection: m.collection?.title,
      images: (m.media?.mediaItems || []).filter((x) => x.type === 'image').map((x) => x.url).slice(0, 4).concat(
        !(m.media?.mediaItems || []).length && m.media?.primaryUrl ? [m.media.primaryUrl] : []),
      link: `https://www.forevermoments.life/moments/${m.id}`,
    })),
  };
}

// ---------- Hup ----------
const HUP_CONTRACT = '0xf6eeC4e32a532b23ACC56b72865e79c79877CEc8';
const HUP_POST_EVENT = '0x2b0f8061dba8658af5020cdf9b9fbe0683e46889ba7255a2a14b30df824ed6d5';
function hupText(md) {
  return esc(md || '')
    .replace(/\[(@[^\]]+)\]\(\/0x[0-9a-fA-F]{40}\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');
}
function extractIPFSCID(data) {
  const m = data.match(/Qm[1-9A-HJ-NP-Za-km-z]{44}/);
  return m ? m[0] : null;
}
const hupImages = (media) => media.filter((m) => m.type === 'image' && m.cid).map((m) => 'ipfs://' + m.cid.replace(/^ipfs:\/\//, '')).slice(0, 4);
// First choice: the posts straight from the Hup contract's events (content on IPFS). One eth_getLogs returns
// all of them, so "Show more" pages through that list without any extra service.
const hupLogs = new Map(); // lowercased address -> Promise<logs, newest first>
async function loadHupFromChain(address, page) {
  // The list is stored under the address that was queried. The collection view asks for the bot,
  // so a list already fetched for 0x7070 is never reused there.
  const who = String(address || '').toLowerCase();
  if (!isAddr(who)) throw new Error('No Hup address');
  if (!hupLogs.has(who)) {
    hupLogs.set(who, rpc('eth_getLogs', [{
      address: HUP_CONTRACT, fromBlock: '0x1', toBlock: 'latest',
      topics: [HUP_POST_EVENT, null, '0x000000000000000000000000' + who.slice(2)],
    }]).then((l) => (l || []).reverse()).catch((e) => { hupLogs.delete(who); throw e; }));
  }
  const all = await hupLogs.get(who);
  const logs = all.slice((page - 1) * PAGE, page * PAGE);
  const posts = await Promise.all(logs.map(async (log) => {
    try {
      const postId = parseInt(log.topics[1], 16);
      const networkId = parseInt(log.topics[3], 16) || 42;
      const buf = new Uint8Array(log.data.slice(2).match(/../g).map((b) => parseInt(b, 16)));
      const cid = extractIPFSCID(new TextDecoder().decode(buf));
      if (!cid) return null;
      // IPFS content and block times never change: cache them for a week.
      const [content, t] = await Promise.all([
        cached('ipfs:' + cid, 7 * 24 * 60 * MIN, () => getJSON(ipfs('ipfs://' + cid))),
        cached('blk:' + log.blockNumber, 7 * 24 * 60 * MIN, async () =>
          parseInt((await rpc('eth_getBlockByNumber', [log.blockNumber, false])).timestamp, 16) * 1000),
      ]);
      const els = content.elements || [];
      const text = els.find((e) => e.type === 'text')?.data?.text || '';
      const media = els.find((e) => e.type === 'media')?.data?.items || [];
      return { kind: 'hup', t, html: hupText(text), images: hupImages(media), link: `https://hup.social/networks/${networkId}/${postId}` };
    } catch { return null; }
  }));
  return { more: all.length > page * PAGE, items: posts.filter((p) => p) };
}
// Fallback when the RPC can't give the events: the Hup API (no CORS, so only via serve.py locally or the
// Cloudflare Worker in worker/ once HUP_PROXY is set).
async function loadHupFromApi(address, page) {
  const d = await getJSON(`${HUP_BASE}/networks/posts?wallet_address=${address}&network_id=42&post_type=original&limit=${PAGE}&page=${page}`);
  return {
    more: !!d.nextPage,
    items: (d.data || []).filter((p) => !p.is_deleted).map((p) => {
      const els = p.content?.elements || [];
      const text = els.find((e) => e.type === 'text')?.data?.text || '';
      const media = els.find((e) => e.type === 'media')?.data?.items || [];
      return { kind: 'hup', t: Date.parse(p.created_at), html: hupText(text), images: hupImages(media),
        link: `https://hup.social/networks/${p.network_id}/${p.id}` };
    }),
  };
}
let hupSource = 'chain'; // per profile: 'chain' or 'api' (decided on page 1)
async function loadHup(address, page) {
  if (page === 1) hupSource = 'chain';
  if (hupSource === 'chain') {
    try { return await loadHupFromChain(address, page); } catch (e) {
      if (page > 1 || !HUP_BASE) throw e;
      console.warn('Hup events not available, using the API:', e);
      hupSource = 'api';
    }
  }
  return loadHupFromApi(address, page);
}

// ---------- Render ----------
function renderProfile(p, address) {
  $('#profile').innerHTML = `
    ${p.image ? `<img class="avatar" src="${esc(p.image)}" alt="Profile picture of ${esc(p.name)}" width="112" height="112" decoding="async">` : `<img class="avatar" src="sun.svg" alt="">`}
    <h2>${esc(p.name || 'Unnamed profile')}</h2>
    <div class="idrow">
      ${addressButton(address)}
      <a class="ue" href="https://universaleverything.io/${esc(address)}" target="_blank" rel="noopener" title="Open on Universal Everything">profile ↗</a>
    </div>
    ${p.description ? `<p class="desc">${esc(p.description)}</p>` : ''}`;
}
// Feed column is max 672 px wide: request 720 / 1440 px (sharp on retina) instead of the original,
// which can be several MB. If the resizer fails, the image falls back to the original once.
function mediaImg(u, w) {
  const c = cidOf(u);
  const orig = esc(ipfs(u));
  const src = c ? `${IMG}${c}?width=${w}` : orig;
  const set = c ? ` srcset="${IMG}${c}?width=${w} 1x, ${IMG}${c}?width=${w * 2} 2x"` : '';
  return `<img class="media" loading="lazy" decoding="async" src="${src}"${set} data-orig="${orig}" alt="">`;
}
document.addEventListener('error', (e) => {
  const img = e.target;
  if (img.tagName === 'IMG' && img.dataset.orig && img.src !== img.dataset.orig) { img.removeAttribute('srcset'); img.src = img.dataset.orig; }
}, true);
function mediaHTML(imgs) {
  if (!imgs.length) return '';
  if (imgs.length === 1) return mediaImg(imgs[0], 720);
  return `<div class="grid">${imgs.map((u) => mediaImg(u, 360)).join('')}</div>`;
}
function renderFeed() {
  const list = state.items.filter((i) => state.filter === 'all' || i.kind === state.filter).sort((a, b) => b.t - a.t);
  const shown = list.slice(0, state.feedShown);
  const remaining = list.length - state.feedShown;
  const waiting = state.pending > 0;
  const hupNote = state.hupBlocked && state.filter !== 'moment' ? `<p class="note">Hup posts can't be loaded right now.
    <a href="https://hup.social/${esc(state.social || state.address)}" target="_blank" rel="noopener">View them on Hup ↗</a></p>` : '';
  $('#feed').innerHTML = hupNote + (shown.length ? shown.map((i) => `
    <article class="item">
      ${mediaHTML(i.images)}
      <div class="body">
        <div class="meta">
          <span class="kind ${i.kind}"><span class="dot"></span>${i.kind === 'moment' ? 'Moment' : 'Hup'}</span>
          <span>${fmtDate(i.t)}</span>
          ${i.collection ? `<span>· ${esc(i.collection)}</span>` : ''}
          <a class="open" href="${esc(i.link)}" target="_blank" rel="noopener">View ↗</a>
        </div>
        ${i.title ? `<h3>${esc(i.title)}</h3>` : ''}
        ${i.kind === 'moment' ? (i.text ? `<p class="text clamp">${esc(i.text)}</p>` : '') : `<p class="text">${i.html}</p>`}
      </div>
    </article>`).join('') : waiting ? `<div class="skeleton"></div><div class="skeleton"></div>` : (hupNote ? '' : `<p class="empty">Nothing here yet.</p>`));
  const apiMore = !waiting && (state.fmMore || state.hupMore);
  const showFeedMore = remaining > 0;
  $('#status').innerHTML = (state.notes.length ? esc(state.notes.join(' ')) + ' ' : '') +
    (showFeedMore ? `<button class="more" id="feedMore">Show more (${remaining})</button>` : '') +
    (!showFeedMore && apiMore ? `<button class="more" id="more">Show more</button>` : '');
  if (showFeedMore) $('#feedMore').onclick = () => { state.feedShown += FEED_PAGE; renderFeed(); };
  if (!showFeedMore && apiMore) $('#more').onclick = loadMore;
}

// Every source renders as soon as it arrives (Moments usually first), instead of waiting for the slowest.
function fetchBatch() {
  const gen = state.gen;
  const add = (items) => { if (gen !== state.gen) return; state.items.push(...items); };
  const done = () => { if (gen !== state.gen) return; state.pending--; renderFeed(); };
  const jobs = [];
  const posts = state.social || state.address;
  if (state.fmOffset === 0 || state.fmMore) jobs.push(loadMoments(posts, state.fmOffset)
    .then((r) => { if (gen !== state.gen) return; state.fmOffset += PAGE; state.fmMore = r.more; add(r.items); })
    .catch(() => { if (gen !== state.gen) return; state.fmMore = false; state.notes.push('Forever Moments is unreachable right now.'); })
    .finally(done));
  if (state.hupPage === 1 || state.hupMore) jobs.push(loadHup(posts, state.hupPage)
    .then((r) => { if (gen !== state.gen) return; state.hupPage += 1; state.hupMore = r.more; add(r.items); })
    .catch(() => { if (gen !== state.gen) return; state.hupMore = false; if (state.hupPage === 1) state.hupBlocked = true; })
    .finally(done));
  state.pending += jobs.length;
  return Promise.all(jobs);
}
function startPosts() {
  if (!state.address || state.postsStarted) return;
  state.postsStarted = true;
  fetchBatch();
  renderFeed();
}
// "Show more" after everything loaded is shown: fetch the next page from the sources that have one.
async function loadMore() {
  state.notes = [];
  $('#status').textContent = 'One moment…';
  state.feedShown = state.items.filter((i) => state.filter === 'all' || i.kind === state.filter).length + FEED_PAGE;
  await fetchBatch();
}

function show(address, opts) {
  const waitForHero = !!(opts && opts.waitForHero);
  hupSource = 'chain';
  Object.assign(state, { address, social: socialAddress(address), gen: state.gen + 1, pending: 0, hupBlocked: false, items: [], feedShown: FEED_FIRST,
    fmOffset: 0, fmMore: false, hupPage: 1, hupMore: false, notes: [], postsStarted: false });
  $('#formError').hidden = true;
  $('#addr').value = address;
  const below = () => {
    if (address !== state.address) return;
    const social = $('#social');
    if (social) social.hidden = false;
    paintSocial(socialOpen);
    $('#profile').innerHTML = `<div class="skeleton" style="width:112px;height:112px;border-radius:50%;margin:0 auto"></div>`;
    $('#feed').innerHTML = '';
    $('#status').textContent = '';
    loadProfile(address);
    // The two posts wait until the large picture is up. A closed section stays quiet until it is opened.
    if (socialOpen) startPosts();
  };
  // A piece link is already fetching its picture. Everything else waits until that picture is up.
  // With no piece link, the profile's biggest picture is the thing fetched first.
  if (waitForHero) afterHero(() => { if (address === state.address) { below(); showPix(address); } });
  else { holdHero(); showPix(address); afterHero(below); }
}
function loadProfile(address) {
  loadLSP3(address).then((p) => { if (address === state.address) renderProfile(p, address); }).catch(async () => {
    if (address !== state.address) return;
    let isContract = false;
    try { const code = await rpc('eth_getCode', [address, 'latest']); isContract = !!(code && code !== '0x'); } catch {}
    if (address !== state.address) return;
    const inspect = `https://universaleverything.io/${address}`;
    $('#profile').innerHTML = `<img class="avatar" src="sun.svg" alt="">
      <h2>${isContract ? 'Universal Profile' : 'Unknown address'}</h2>
      <div class="idrow">
      ${addressButton(address)}
      <a class="ue" href="https://universaleverything.io/${esc(address)}" target="_blank" rel="noopener" title="Open on Universal Everything">profile ↗</a>
    </div>
      <p class="desc">${isContract}
        ? 'Profile metadata could not be loaded — the on-chain IPFS file may be missing. Burnt Pix, Moments, and Hup below still show when they exist.'
        : 'No Universal Profile contract at this address on LUKSO mainnet.'}</p>
      <p class="desc profile-links"><a href="${esc(inspect)}" target="_blank" rel="noopener">Open on Universal Everything ↗</a>${
        isContract ? ' · <a href="https://my.universalprofile.cloud" target="_blank" rel="noopener">Update profile in UP cloud ↗</a>' : ''
      }</p>`;
  });
}

// ---------- Which profile? ----------
// 1. Inside the LUKSO Grid: the owner of the Grid (up-provider context account)
// 2. ?address=0x… in the link
// 3. the address this visitor chose earlier (saved in this browser)
// 4. the default profile
const store = {
  get() { try { const a = localStorage.getItem(SAVED_KEY); return isAddr(a) ? a.toLowerCase() : null; } catch { return null; } },
  set(a) { try { a ? localStorage.setItem(SAVED_KEY, a) : localStorage.removeItem(SAVED_KEY); } catch {} },
};
let chosenByVisitor = false;
let gridAddr = null; // owner of the Grid this feed sits on (null outside the Grid)

// One up-provider for the whole page (grid-ad.js uses the same one for minting). Only loaded inside an iframe.
// 0.3.7 finishes account requests once the Grid handshake arrives. 0.3.5 waited for a later parent
// message, so a Grid connect never completed and a browser extension could stay selected instead.
window.qfUP = IN_FRAME ? import('https://esm.sh/@lukso/up-provider@0.3.7?bundle')
  .then((m) => m.createClientUPProvider()).catch((e) => { console.warn('up-provider not loaded', e); return null; }) : Promise.resolve(null);

// Resolves with the Grid owner's address, or null when this isn't the Grid (or it doesn't answer in time).
async function gridOwner(timeoutMs) {
  const up = await window.qfUP;
  if (!up) return null;
  const now = () => { const a = (up.contextAccounts || [])[0]; return isAddr(a) ? a.toLowerCase() : null; };
  up.on?.('contextAccountsChanged', (accs) => {
    const a = (accs || [])[0];
    if (!isAddr(a)) return;
    gridAddr = a.toLowerCase();
    if (!chosenByVisitor && gridAddr !== state.address) show(gridAddr);
  });
  if (now()) return now();
  return new Promise((done) => {
    const t = setTimeout(() => done(now()), timeoutMs);
    up.on?.('contextAccountsChanged', () => { if (now()) { clearTimeout(t); done(now()); } });
  });
}

function fallbackAddress() {
  const qp = new URLSearchParams(location.search).get('address');
  return isAddr(qp) ? qp.toLowerCase() : store.get() || DEFAULT_ADDRESS;
}

function dropPieceParams(u) {
  u.searchParams.delete('pix');
  u.searchParams.delete('id');
}
$('#form').addEventListener('submit', (e) => {
  e.preventDefault();
  const a = $('#addr').value.trim();
  if (!a) { // empty = forget the saved address, back to the Grid owner or the default
    store.set(null); chosenByVisitor = false;
    clearEntry();
    const u = new URL(location.href); u.searchParams.delete('address'); dropPieceParams(u);
    focusSeq++;
    focusReady = true;
    history.replaceState(null, '', u);
    show(gridAddr || DEFAULT_ADDRESS);
    return;
  }
  if (!isAddr(a)) { $('#formError').textContent = 'That doesn\'t look like a valid address. It starts with 0x followed by 40 characters.'; $('#formError').hidden = false; return; }
  const addr = a.toLowerCase();
  chosenByVisitor = true;
  store.set(addr);
  clearEntry();
  const u = new URL(location.href); u.searchParams.set('address', addr); dropPieceParams(u);
  focusSeq++;
  focusReady = true;
  history.replaceState(null, '', u);
  show(addr);
});
const SOCIAL_KEY = 'qf.hideSocial';
function socialStoredOpen() {
  try { return localStorage.getItem(SOCIAL_KEY) !== '1'; } catch { return true; }
}
let socialOpen = socialStoredOpen();
function paintSocial(open) {
  const root = $('#social');
  const btn = $('#socialToggle');
  if (!root || !btn) return;
  root.classList.toggle('is-shut', !open);
  btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  btn.setAttribute('aria-label', open ? 'Hide posts' : 'Show posts');
}
paintSocial(socialOpen);
const socialToggle = $('#socialToggle');
if (socialToggle) socialToggle.addEventListener('click', () => {
  socialOpen = !socialOpen;
  try {
    if (socialOpen) localStorage.removeItem(SOCIAL_KEY);
    else localStorage.setItem(SOCIAL_KEY, '1');
  } catch {}
  paintSocial(socialOpen);
  if (socialOpen) startPosts();
});
$('#filters').addEventListener('click', (e) => {
  const f = e.target.dataset?.f; if (!f) return;
  state.filter = f;
  state.feedShown = FEED_FIRST;
  document.querySelectorAll('#filters button').forEach((b) => b.classList.toggle('on', b.dataset.f === f));
  renderFeed();
});

const saleToggle = $('#saleToggle');
if (saleToggle) saleToggle.addEventListener('click', () => setSaleOnly(!saleOnly));
const saleClear = $('#saleClear');
if (saleClear) saleClear.addEventListener('click', () => setSaleOnly(false));
$('#pixGrid').addEventListener('click', (e) => {
  if (e.target.closest('a.pix-price')) return;
  const card = e.target.closest('#pixGrid .pix');
  if (!card || !plainClick(e)) return;
  const p = pix.pieces.find((x) => pixKey(x.id) === pixKey(card.dataset.id));
  if (!p) return;
  e.preventDefault();
  presentPix(p, 'push');
});
const pixBack = $('#pixBack');
if (pixBack) {
  pixBack.addEventListener('click', () => {
    const e = readEntry();
    const action = PixLink.backClick(
      e.pix, e.referrer, entryCurrentShort(), history.length, document.referrer, e.hist,
      IN_FRAME, PixLink.plan(safePixQuery()).kind, PixLink.exitFrom(location.search)
    );
    if (action.kind === 'piece') returnToEntry(action.pix);
    else if (action.kind === 'back') history.back();
    else if (action.kind === 'href' && action.href) location.href = action.href;
    else if (action.kind === 'close') {
      const href = action.href || '';
      window.close();
      setTimeout(() => {
        if (window.closed) return;
        if (href) location.href = href;
        else history.back();
      }, 400);
    }
  });
}
let pixFullScroll = 0;
function openPixFull(from) {
  const root = from && from.closest ? from.closest('.pix-one') : null;
  const img = (root || document).querySelector('.pix-shot img');
  const view = $('#pixFull');
  if (!img || !view) return;
  const big = view.querySelector('img');
  big.src = img.currentSrc || img.src;
  big.alt = img.alt || 'Burnt Pix';
  pixFullScroll = window.scrollY;
  view.hidden = false;
  document.body.classList.add('pix-full-open');
  window.scrollTo(0, pixFullScroll);
  syncFullNav();
}
function fullList() {
  return saleOnly ? pix.pieces.filter((p) => PixLink.listingFor(p.id)) : pix.pieces;
}
function neighborPiece(step) {
  const list = fullList();
  const id = pix.focusIds.length === 1 ? pix.focusIds[0] : null;
  if (!id) return null;
  const i = list.findIndex((p) => pixKey(p.id) === pixKey(id));
  if (i < 0) return null;
  return list[i + (step < 0 ? -1 : 1)] || null;
}
function syncFullNav() {
  const prev = $('#pixFullPrev');
  const next = $('#pixFullNext');
  if (!prev || !next) return;
  const list = fullList();
  const id = pix.focusIds.length === 1 ? pix.focusIds[0] : null;
  const i = id ? list.findIndex((p) => pixKey(p.id) === pixKey(id)) : -1;
  prev.hidden = i <= 0;
  next.hidden = i < 0 || i >= list.length - 1;
}
function syncPixFull() {
  const view = $('#pixFull');
  if (!view || view.hidden) return;
  const img = document.querySelector('#pixFocus .pix-shot img');
  const big = view.querySelector('img');
  if (img && big) {
    const src = img.currentSrc || img.src;
    if (src) big.src = src;
  }
  syncFullNav();
}
function fullStep(step) {
  const nxt = neighborPiece(step);
  if (!nxt) return;
  const y = window.scrollY;
  presentPix(nxt, 'stay');
  pixFullScroll = y;
  if (Math.abs(window.scrollY - y) > 1) window.scrollTo(0, y);
}
function closePixFull() {
  const view = $('#pixFull');
  if (!view || view.hidden) return;
  view.hidden = true;
  document.body.classList.remove('pix-full-open');
  window.scrollTo(0, pixFullScroll);
}
const pixBody = $('#pixBody');
if (pixBody) pixBody.addEventListener('click', (e) => {
  const opener = e.target.closest('.pix-shot, .pix-full');
  if (!opener) return;
  openPixFull(opener);
});
const pixFull = $('#pixFull');
if (pixFull) pixFull.addEventListener('click', (e) => {
  const nav = e.target.closest('.pix-full-nav');
  if (nav) { fullStep(nav.classList.contains('pix-full-prev') ? -1 : 1); return; }
  closePixFull();
});
document.addEventListener('keydown', (e) => {
  const typing = e.target && (e.target.closest('input, textarea') || e.target.isContentEditable);
  if (e.key === 'Escape') { closePixFull(); return; }
  if (!typing && pixFull && !pixFull.hidden && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
    e.preventDefault();
    fullStep(e.key === 'ArrowLeft' ? -1 : 1);
    return;
  }
  if (e.key !== 'f' && e.key !== 'F') return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (typing) return;
  if (pixFull && !pixFull.hidden) { closePixFull(); return; }
  if (document.querySelector('#pixFocus .pix-shot img')) { e.preventDefault(); openPixFull(); }
});
const pixNext = $('#pixNext');
if (pixNext) {
  let pinned = null;
  pixNext.addEventListener('pointerdown', () => { pinned = window.scrollY; });
  pixNext.addEventListener('click', () => {
    const y = pinned == null ? window.scrollY : pinned;
    pinned = null;
    movePix(1);
    const pin = () => { if (Math.abs(window.scrollY - y) > 1) window.scrollTo(0, y); };
    pin();
    requestAnimationFrame(pin);
  });
}
(() => {
  const sec = $('#pixFocus');
  if (!sec) return;
  let swipe = null;
  let swiped = false;
  sec.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    swipe = { x: e.clientX, y: e.clientY, id: e.pointerId };
  });
  sec.addEventListener('pointerup', (e) => {
    if (!swipe || swipe.id !== e.pointerId) return;
    const dx = e.clientX - swipe.x;
    const dy = e.clientY - swipe.y;
    swipe = null;
    if (Math.abs(dx) < 56 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
    swiped = true;
    movePix(dx < 0 ? 1 : -1);
  });
  sec.addEventListener('click', (e) => {
    if (!swiped) return;
    swiped = false;
    e.preventDefault();
  }, true);
})();
window.addEventListener('popstate', () => {
  if (barePieceLink() && !IN_FRAME) {
    showPixFocus();
    return;
  }
  const addr = fallbackAddress();
  if (addr !== state.address) {
    focusSeq++;
    show(addr);
    return;
  }
  const plan = PixLink.plan(safePixQuery());
  if (plan.kind === 'absent') {
    const top = PixLink.biggest(pix.pieces);
    if (top) presentPix(top, null);
    else hideFocus();
    settleFocus();
    return;
  }
  showPixFocus();
});

// Background only. The first paint does not wait, and a timeout or a bad payload leaves the feed quiet.
PixLink.loadHupListings().then((count) => { if (count) refreshListingSeals(); });
armEntry();
showPixFocus().then(() => {
  if (state.address || IN_FRAME) return;
  show(fallbackAddress());
});
if (IN_FRAME) {
  $('#profile').innerHTML = `<div class="skeleton" style="width:112px;height:112px;border-radius:50%;margin:0 auto"></div>`;
  gridOwner(2500).then((owner) => {
    gridAddr = owner;
    const kind = PixLink.plan(safePixQuery()).kind;
    show(owner || fallbackAddress(), { waitForHero: kind === 'pix' || kind === 'id' });
  });
} else if (!barePieceLink()) {
  const kind = PixLink.plan(safePixQuery()).kind;
  show(fallbackAddress(), { waitForHero: kind === 'pix' || kind === 'id' });
}

// ---------- Header hide/show (remembered, like the address) ----------
(() => {
  const KEY = 'qf.hideHeader', btn = $('#chromeToggle');
  const apply = (hide) => {
    $('#chrome').hidden = hide;
    btn.setAttribute('aria-expanded', String(!hide));
    btn.setAttribute('aria-label', hide ? 'Show header' : 'Hide header');
    document.body.classList.toggle('chrome-off', hide);
  };
  // A missing key used to mean "shown", so a first visit and the Grid opened the header.
  // Absent stays hidden. '0' is an explicit show, '1' an explicit hide.
  let hide = true;
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === '0') hide = false;
  } catch {}
  apply(hide);
  btn.addEventListener('click', () => {
    hide = !hide; apply(hide);
    try { localStorage.setItem(KEY, hide ? '1' : '0'); } catch {}
  });
})();

// ---------- Click the address to copy it ----------
$('#profile').addEventListener('click', async (e) => {
  const b = e.target.closest('.addr[data-addr]'); if (!b) return;
  const full = b.dataset.addr;
  try { await navigator.clipboard.writeText(full); }
  catch {
    const t = document.createElement('textarea');
    t.value = full; t.setAttribute('readonly', ''); t.style.position = 'fixed'; t.style.left = '-9999px';
    document.body.append(t); t.select();
    try { document.execCommand('copy'); } catch {}
    t.remove();
  }
  b.classList.add('done');
  b.setAttribute('aria-label', 'Address copied');
  clearTimeout(b._t);
  b._t = setTimeout(() => { b.classList.remove('done'); b.setAttribute('aria-label', 'Copy address'); }, 1500);
});
