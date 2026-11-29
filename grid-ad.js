// Generative Grid: a quiet "tip the creator" block at the bottom of the feed. Live preview, counter, price,
// and minting 1-5 pieces. Inside the Universal Everything Grid the logged-in Grid account (up-provider,
// shared with app.js as window.qfUP) is the account used for connect and mint. A normal browser keeps
// the Universal Profile extension, Rabby, or another EIP-6963 wallet.
// ?gg=<number> shows that minted piece in the preview instead of a random seed.
//
// The contract has one mint() per piece (exact price, no batch). "Mint 3" therefore sends 3 transactions,
// one after the other: each is simulated first, sent with the exact price of that number, and confirmed
// before the next. Anything unexpected (price changed, sold out, not enough LYX, rejected) stops the run;
// a failed mint reverts and costs only gas.
//
// Mainnet by default; testnet still available via ?ggnet=testnet.
const GG_NET = new URLSearchParams(location.search).get('ggnet') === 'testnet' ? 'testnet' : 'mainnet';

const GG_NETS = {
  testnet: { chainId: 4201, name: 'LUKSO Testnet', symbol: 'LYXt', rpc: 'https://rpc.testnet.lukso.network',
    address: '0xF4947C5F85115D9FA6c039Ac459C630370F8F239', explorer: 'https://explorer.execution.testnet.lukso.network' },
  mainnet: { chainId: 42, name: 'LUKSO', symbol: 'LYX', rpc: 'https://rpc.mainnet.lukso.network',
    address: '0x33Dd4D3da812e2cc1B3692456470DFDD99659e62', explorer: 'https://explorer.execution.mainnet.lukso.network' },
};

// Which wallet a visit may use. Inside the Grid the logged-in profile wins over any
// browser extension, including one that announces itself through EIP-6963.
const GGConnect = (() => {
  const GRID_RDNS = 'dev.lukso.auth';
  function isAddr(value) {
    return typeof value === 'string' && /^0x[0-9a-fA-F]{40}$/.test(value);
  }
  function firstAccount(list) {
    const account = (list || [])[0];
    return isAddr(account) ? account : null;
  }
  function isGridProvider(walletOrProvider) {
    const provider = walletOrProvider?.provider || walletOrProvider;
    const rdns = walletOrProvider?.info?.rdns || walletOrProvider?.rdns;
    return !!(provider?.isUPClientProvider || rdns === GRID_RDNS);
  }
  function gridAccount(provider) {
    return firstAccount(provider?.contextAccounts);
  }
  // On the Grid, an allowed account counts only when it is the logged-in Grid profile.
  function mintAccount({ useGrid, gridAccount: profile, allowed }) {
    if (!useGrid) return firstAccount(allowed);
    if (!isAddr(profile)) return null;
    return (allowed || []).find((account) => isAddr(account) && account.toLowerCase() === profile.toLowerCase()) || null;
  }
  function acceptConnectedAccount({ useGrid, gridAccount: profile, requested }) {
    const account = firstAccount(requested);
    if (!account) return { account: null, mismatch: false };
    if (useGrid && !isAddr(profile)) return { account: null, mismatch: false, waiting: true };
    if (useGrid && account.toLowerCase() !== profile.toLowerCase()) {
      return { account: null, mismatch: true, gridAccount: profile };
    }
    return { account, mismatch: false };
  }
  function chooseWallets({ inGrid, gridProvider, extensions }) {
    const list = (Array.isArray(extensions) ? extensions : []).filter((wallet) => wallet?.provider);
    const extras = list.filter((wallet) => wallet.provider !== gridProvider && !isGridProvider(wallet));
    if (inGrid && gridProvider) {
      const gridWallet = { info: { name: 'Grid', rdns: GRID_RDNS }, provider: gridProvider, kind: 'grid' };
      return { wallets: [gridWallet, ...extras], active: gridWallet, useGrid: true };
    }
    return { wallets: extras, active: null, useGrid: false };
  }
  function assertConnectMethod(method) {
    if (method === 'eth_sendTransaction' || method === 'eth_signTransaction' || method === 'personal_sign' || method === 'eth_sign') {
      throw new Error('connect must not send or sign');
    }
  }
  return {
    GRID_RDNS, isAddr, isGridProvider, gridAccount, mintAccount, acceptConnectedAccount, chooseWallets, assertConnectMethod,
  };
})();
globalThis.GGConnect = GGConnect;

(() => {
  const C = GG_NETS[GG_NET];
  const box = document.getElementById('gg');
  if (!box || !C.address) return;

  const MAX_QTY = 5;
  const TIER_SIZE = 100; // contract: price doubles every 100 (priceFor = BASE_PRICE << (n-1)/100)
  const OWNER = '0x52224e802f722a3f3f1de8b2157597ae7fefffd1'; // on-chain owner(). Never the 0x7070 address.
  const SEL = { minted: '0x4f02c420', max: '0x32cb6b0c', price: '0x9d1b464a', base: '0xf86325ed', priceFor: '0x8d5555f2',
    script: '0xebe9eb9f', mint: '0x1249c58b', seedOf: '0x82829f74', withdraw: '0x51cff8d9' };
  const ERR = { '0x52df9fe5': 'sold out', '0x6871963e': 'price changed' }; // SoldOut(), WrongPrice(uint256,uint256)
  const MINTED_TOPIC = '0x5a3358a3d27a5373c0df2604662088d37894d56b7cfd27f315770440f4e0d919';
  const P5 = 'https://cdnjs.cloudflare.com/ajax/libs/p5.js/1.9.0/p5.min.js';
  const P5_SRI = 'sha512-uaz5GpnQoE6t5echKlX8P52czvsIGgLPcvlzfvRubLZ1Hp8JemUDnbUiAahbVtPb+jUVrNETuXvAhDDF/N3M4w==';
  const inGrid = window.parent !== window;
  const el = (id) => box.querySelector('#' + id);
  const st = { script: null, minted: null, max: 1000, base: null, prices: [], qty: 1, provider: null, account: null, wallets: [], wallet: null,
    busy: false, msg: '', progress: '', useUpProvider: false, gridAccount: null, allowed: [], contractBalance: null, claimBusy: false, claimMsg: '' };
  const esc = (t) => String(t).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const short = (a) => a.slice(0, 6) + '…' + a.slice(-4);
  const hexChain = '0x' + C.chainId.toString(16);
  const hex = (n) => '0x' + BigInt(n).toString(16);
  const pad = (n) => BigInt(n).toString(16).padStart(64, '0');

  // JSON-RPC to the testnet node; several calls at once go out as one batch.
  async function rpcBatch(calls) {
    const r = await fetch(C.rpc, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(calls.map(([method, params], id) => ({ jsonrpc: '2.0', id, method, params }))) });
    const j = await r.json();
    const byId = new Map((Array.isArray(j) ? j : [j]).map((x) => [x.id, x]));
    return calls.map((_, id) => {
      const x = byId.get(id);
      if (!x || x.error) { const e = new Error(x?.error?.message || 'No answer'); e.data = x?.error?.data; throw e; }
      return x.result;
    });
  }
  const rpc = async (method, params) => (await rpcBatch([[method, params]]))[0];
  const call = (data) => rpc('eth_call', [{ to: C.address, data }, 'latest']);
  const decodeString = (h0) => {
    const h = h0.slice(2), len = parseInt(h.slice(64, 128), 16);
    const b = Uint8Array.from(h.slice(128, 128 + len * 2).match(/../g) || [], (x) => parseInt(x, 16));
    return new TextDecoder().decode(b);
  };
  const lyx = (wei) => (Number(wei / 10n ** 9n) / 1e9).toLocaleString('en-US', { maximumFractionDigits: 9 }) + ' ' + C.symbol;
  const priceFor = (n) => (n < 1 || n > st.max || st.base === null ? 0n : st.base << BigInt(Math.floor((n - 1) / TIER_SIZE)));
  const left = () => (st.minted === null ? 0 : Math.max(0, st.max - st.minted));
  const total = (q) => st.prices.slice(0, q).reduce((a, b) => a + b, 0n);

  // ---------- Art ----------
  function draw(seed) {
    if (!st.script) return;
    el('ggArt').srcdoc = `<!doctype html><html><head><meta charset="utf-8">
<style>html,body{margin:0;height:100%;overflow:hidden;background:#fbf7ee}canvas{display:block;width:100%!important;height:100%!important}</style>
<script src="${P5}" integrity="${P5_SRI}" crossorigin="anonymous"><\/script></head><body>
<script>const SEED=${Number(seed)};\n${st.script.replace(/<\/script/gi, '<\\/script')}\n<\/script></body></html>`;
  }
  const randomSeed = () => Math.floor(Math.random() * 1e9); // same range as the contract (SEED_RANGE)

  // The script is immutable in the contract (no setter), so it can be cached per contract address.
  async function loadScript() {
    const key = `qf:c:ggscript:${C.chainId}:${C.address.toLowerCase()}`;
    try { const s = localStorage.getItem(key); if (s) return s; } catch {}
    const s = decodeString(await call(SEL.script));
    try { localStorage.setItem(key, s); } catch {}
    return s;
  }

  // ---------- UI ----------
  function render() {
    const soldOut = st.minted !== null && st.minted >= st.max;
    const canMint = !!st.provider && !!st.account;
    const q = Math.min(st.qty, Math.max(1, left()));
    el('ggCount').textContent = st.minted === null ? '…' : soldOut ? `${st.max} of ${st.max} · sold out` : `#${st.minted + 1} of ${st.max}`;
    el('ggPrice').textContent = !st.prices.length || soldOut ? '' : `${lyx(st.prices[0])} each`;

    const qty = el('ggQty');
    qty.hidden = !canMint || soldOut || st.base === null;
    qty.querySelectorAll('button').forEach((b) => {
      const n = Number(b.dataset.q);
      b.classList.toggle('on', n === q);
      b.disabled = st.busy || n > left();
      b.setAttribute('aria-pressed', String(n === q));
    });

    const b = el('ggMint');
    b.classList.toggle('gg-connect', !!st.provider && !canMint);
    if (st.provider) {
      b.hidden = false;
      b.disabled = st.busy || soldOut || (canMint && st.base === null);
      b.textContent = soldOut ? 'Sold out' : !canMint ? (st.busy ? 'Connecting…' : 'Connect')
        : st.busy ? (st.progress || 'Minting…') : st.base !== null ? `Mint ${q} for ${lyx(total(q))}` : 'Mint';
    } else {
      b.hidden = true;
    }
    const who = st.account || (st.useUpProvider ? st.gridAccount : null);
    const walletName = st.wallet?.info?.name || (st.useUpProvider ? 'Grid' : '');
    const walletSwitch = st.wallets.length > 1
      ? ` · ${esc(walletName)} · <button type="button" class="gg-switch" id="ggSwitch">change</button>`
      : (st.useUpProvider && who ? ' · Grid' : '');
    el('ggNote').innerHTML = st.msg || (st.provider ? (canMint && q > 1 && !st.busy ? `${q} pieces = ${q} confirmations, one after the other.`
      : who ? short(who) + walletSwitch : '') :
      'Mint in your <a href="https://universaleverything.io" target="_blank" rel="noopener">Grid</a> or with the ' +
      '<a href="https://chromewebstore.google.com/detail/universal-profiles/abpickdkkbnbcoepogfhkhennhfhehfn" target="_blank" rel="noopener">Universal Profile extension</a>.');
    
    // Claim revenue button (owner only)
    const isOwner = st.account && st.account.toLowerCase() === OWNER.toLowerCase();
    const claimBtn = el('ggClaim');
    const claimNote = el('ggClaimNote');
    if (claimBtn && claimNote) {
      const hasBalance = st.contractBalance && st.contractBalance > 0n;
      claimBtn.hidden = !canMint || !isOwner;
      claimBtn.disabled = st.claimBusy || !hasBalance;
      claimBtn.textContent = st.claimBusy ? 'Claiming…' : hasBalance ? `Claim ${lyx(st.contractBalance)}` : 'No revenue yet';
      claimNote.innerHTML = st.claimMsg || (isOwner && hasBalance ? 'Sends 0 LYX, calls withdraw(owner)' : '');
      const claimWrap = claimBtn.closest('.gg-claim');
      if (claimWrap) claimWrap.hidden = claimBtn.hidden;
    }
    syncHolderChest(false);
  }

  // RefinedPix Schatkamer: only a connected wallet with balanceOf >= 1 on this contract.
  let chestAccount = null;
  let chestSeq = 0;
  function syncHolderChest(force) {
    const link = document.getElementById('ggChest');
    if (!link) return;
    const acc = st.account && /^0x[0-9a-fA-F]{40}$/.test(st.account) ? st.account.toLowerCase() : '';
    if (!force && acc === chestAccount) return;
    const changed = acc !== chestAccount;
    chestAccount = acc;
    const seq = ++chestSeq;
    if (!acc) { link.hidden = true; return; }
    if (changed) link.hidden = true;
    const data = '0x70a08231' + acc.slice(2).padStart(64, '0'); // balanceOf(address)
    rpc('eth_call', [{ to: C.address, data }, 'latest']).then((raw) => {
      if (seq !== chestSeq) return;
      let n = 0n;
      try { n = BigInt(raw); } catch (e) { n = 0n; }
      link.hidden = n < 1n;
    }).catch(() => { if (seq === chestSeq) link.hidden = true; });
  }

  // Counter + prices of the next MAX_QTY numbers, in one request.
  async function refresh() {
    const [m, x, base, cur] = (await rpcBatch([SEL.minted, SEL.max, SEL.base, SEL.price]
      .map((d) => ['eth_call', [{ to: C.address, data: d }, 'latest']]))).map((h) => BigInt(h));
    st.minted = Number(m); st.max = Number(x); st.base = base;
    // Also fetch contract balance for claim button
    try {
      const bal = await rpc('eth_getBalance', [C.address, 'latest']);
      st.contractBalance = BigInt(bal);
    } catch (e) { st.contractBalance = null; }
    // Sanity check against the contract's own price; if the formula ever disagrees, ask the contract per number.
    if (left() > 0 && priceFor(st.minted + 1) !== cur) {
      const nums = [...Array(Math.min(MAX_QTY, left()))].map((_, i) => st.minted + 1 + i);
      const ps = await rpcBatch(nums.map((n) => ['eth_call', [{ to: C.address, data: SEL.priceFor + pad(n) }, 'latest']]));
      st.prices = ps.map((h) => BigInt(h));
    } else {
      st.prices = [...Array(Math.min(MAX_QTY, left()))].map((_, i) => priceFor(st.minted + 1 + i));
    }
    if (st.qty > Math.max(1, left())) st.qty = Math.max(1, left());
    render();
  }

  async function waitReceipt(hash) {
    for (let i = 0; i < 90; i++) { // ~3 minutes
      const r = await rpc('eth_getTransactionReceipt', [hash]).catch(() => null);
      if (r) return r;
      await new Promise((ok) => setTimeout(ok, 2000));
    }
    return null;
  }

  // Human message for a failed simulation or wallet error.
  function why(e) {
    const data = typeof e?.data === 'string' ? e.data : e?.data?.data || e?.data?.originalError?.data || '';
    const sel = String(data).slice(0, 10);
    if (ERR[sel] === 'sold out') return 'Sold out.';
    if (ERR[sel] === 'price changed') return 'The price just changed. Check it and mint again.';
    const m = String(e?.message || '');
    if (/insufficient funds|exceeds balance|not enough/i.test(m)) return `Not enough ${C.symbol} for this mint.`;
    return 'Mint failed.';
  }

  async function mint() {
    if (st.busy) return; // double click / double tap guard
    const pv = st.provider;
    const q = Math.min(st.qty, Math.max(1, left()));
    const quoted = st.prices.slice(0, q);
    st.busy = true; st.msg = ''; st.progress = ''; render();
    const done = []; // { n, hash }
    let stop = '';
    try {
      // In the Grid the chain is fixed by the Grid: check it before asking anyone to connect.
      if (inGrid && !(await ensureChain(pv))) { st.msg = `Minting is on ${C.name} for now; this Grid is on another network.`; return; }
      let [acc] = (await pv.request({ method: 'eth_accounts', params: [] })) || [];
      if (!acc) {
        // No account yet: ask for the account once. This click is Mint, not a silent connect.
        GGConnect.assertConnectMethod('eth_requestAccounts');
        [acc] = (await pv.request({ method: 'eth_requestAccounts', params: [] })) || [];
        if (!acc) { 
          st.msg = inGrid && st.useUpProvider 
            ? 'Allow this mini-app in Universal Everything, then try Connect again.' 
            : 'Connect a profile to mint.'; 
          return; 
        }
      }
      const accepted = GGConnect.acceptConnectedAccount({
        useGrid: st.useUpProvider,
        gridAccount: st.useUpProvider ? (GGConnect.gridAccount(pv) || st.gridAccount) : null,
        requested: [acc],
      });
      if (!accepted.account) {
        st.account = null;
        st.msg = accepted.mismatch
          ? `Mint stays on the Grid account ${short(accepted.gridAccount)}.`
          : 'Connect a profile to mint.';
        return;
      }
      acc = accepted.account;
      if (!inGrid && !(await ensureChain(pv))) { st.msg = `Switch to ${C.name} to mint.`; return; }
      await refresh();
      if (left() === 0) { st.msg = 'Sold out.'; return; }
      if (left() < q) { st.qty = left(); st.msg = `Only ${left()} left. Check the price and mint again.`; return; }
      // Never pay more than the price that was on the button.
      if (st.prices.slice(0, q).some((p, i) => p > quoted[i])) { st.msg = 'The price just changed. Check it and mint again.'; return; }
      const need = total(q);
      const bal = BigInt(await rpc('eth_getBalance', [acc, 'latest']));
      if (bal < need) { st.msg = `Not enough ${C.symbol}: ${q} ${q === 1 ? 'piece costs' : 'pieces cost'} ${lyx(need)} plus a little gas.`; return; }

      for (let i = 0; i < q; i++) {
        st.progress = q > 1 ? `Minting ${i + 1} of ${q}…` : 'Minting…'; render();
        if (i > 0) await refresh();
        const n = st.minted + 1;
        if (n > st.max) { stop = 'Sold out.'; break; }
        const value = BigInt(await call(SEL.priceFor + pad(n))); // the contract's own price for this number
        if (value > quoted[i]) { stop = 'The price changed, so I stopped.'; break; }
        const tx = { from: acc, to: C.address, value: hex(value), data: SEL.mint };
        // Dry run first: catches sold out / wrong price / no balance before the wallet asks anything.
        try { await rpc('eth_call', [tx, 'latest']); } catch (e) { stop = why(e); break; }
        let hash;
        try { hash = await pv.request({ method: 'eth_sendTransaction', params: [tx] }); } catch (e) {
          stop = e?.code === 4001 || /reject|denied|cancel/i.test(e?.message || '') ? 'Cancelled.' : why(e);
          break;
        }
        const rc = await waitReceipt(hash);
        if (!rc) { stop = `Still pending · <a href="${C.explorer}/tx/${hash}" target="_blank" rel="noopener">view ↗</a>`; break; }
        const log = rc.status === '0x1' && rc.logs.find((l) => l.topics[0] === MINTED_TOPIC && l.address.toLowerCase() === C.address.toLowerCase());
        if (!log) { stop = `Mint failed (only gas was used) · <a href="${C.explorer}/tx/${hash}" target="_blank" rel="noopener">view ↗</a>`; break; }
        const num = Number(BigInt(log.topics[2])), seed = Number(BigInt(log.data.slice(0, 66)));
        done.push({ n: num, hash });
        draw(seed);
      }
    } catch (e) {
      console.warn(e);
      stop = e?.code === 4001 ? 'Cancelled.' : why(e);
    } finally {
      const list = done.map((d) => `<a href="${C.explorer}/tx/${d.hash}" target="_blank" rel="noopener">#${d.n}</a>`).join(' · ');
      if (done.length) st.msg = `Minted ${list}. Thank you!` + (stop ? ` <span class="gg-stop">${done.length} of ${q} · ${stop}</span>` : '');
      else if (stop) st.msg = stop;
      st.busy = false; st.progress = '';
      await refresh().catch(() => {});
      render();
      if (done.length) syncHolderChest(true);
    }
  }

  // Asks the wallet to switch to C.chainId (adds the network if unknown). The Grid decides the chain itself.
  async function ensureChain(pv) {
    // up-provider knows the Grid's chain locally; otherwise ask the wallet (with a timeout, it should answer at once).
    const now = async () => (inGrid && Number.isInteger(Number(pv.chainId)) && pv.chainId ? Number(pv.chainId)
      : Number(await Promise.race([pv.request({ method: 'eth_chainId', params: [] }),
        new Promise((_, no) => setTimeout(() => no(new Error('No answer from wallet')), 10000))])));
    if (await now() === C.chainId) return true;
    if (inGrid) return false;
    try {
      await pv.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: hexChain }] });
    } catch (e) {
      if (e && (e.code === 4902 || e.code === -32603 || /unrecognized|not added|unknown chain/i.test(e.message || ''))) {
        try {
          await pv.request({ method: 'wallet_addEthereumChain', params: [{ chainId: hexChain, chainName: C.name,
            nativeCurrency: { name: C.symbol, symbol: C.symbol, decimals: 18 }, rpcUrls: [C.rpc], blockExplorerUrls: [C.explorer] }] });
          if (await now() !== C.chainId) await pv.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: hexChain }] });
        } catch (e2) { console.warn(e2); return false; }
      } else { console.warn(e); return false; }
    }
    return (await now()) === C.chainId;
  }

  // Claim mint revenue (owner only): calls withdraw(address) with 0 LYX value
  async function claimRevenue() {
    if (st.claimBusy) return;
    const pv = st.provider;
    const acc = st.account;
    if (!acc) { st.claimMsg = 'Connect to claim revenue.'; render(); return; }
    if (acc.toLowerCase() !== OWNER.toLowerCase()) { 
      st.claimMsg = 'Only the contract owner can claim revenue.'; 
      render(); 
      return; 
    }
    st.claimBusy = true; st.claimMsg = ''; render();
    try {
      if (!(await ensureChain(pv))) { st.claimMsg = `Switch to ${C.name} to claim.`; return; }
      // withdraw(address payable to) calldata: selector + padded owner address
      const data = SEL.withdraw + OWNER.slice(2).padStart(64, '0');
      const tx = { from: acc, to: C.address, value: '0x0', data };
      // Dry run first
      try { await rpc('eth_call', [tx, 'latest']); } catch (e) {
        st.claimMsg = 'Claim failed: ' + (e?.message || 'contract reverted');
        return;
      }
      let hash;
      try { hash = await pv.request({ method: 'eth_sendTransaction', params: [tx] }); } catch (e) {
        st.claimMsg = e?.code === 4001 ? 'Cancelled.' : 'Could not send transaction.';
        return;
      }
      st.claimMsg = 'Claiming…';
      render();
      const rc = await waitReceipt(hash);
      if (!rc) { st.claimMsg = `Pending · <a href="${C.explorer}/tx/${hash}" target="_blank" rel="noopener">view ↗</a>`; return; }
      if (rc.status === '0x1') {
        st.claimMsg = `Claimed! <a href="${C.explorer}/tx/${hash}" target="_blank" rel="noopener">view ↗</a>`;
        await refresh().catch(() => {}); // refresh balance
      } else {
        st.claimMsg = `Claim failed · <a href="${C.explorer}/tx/${hash}" target="_blank" rel="noopener">view ↗</a>`;
      }
    } catch (e) {
      console.warn(e);
      st.claimMsg = 'Claim failed.';
    } finally {
      st.claimBusy = false;
      render();
    }
  }

  async function readAllowed(pv) {
    try {
      const accounts = await pv.request({ method: 'eth_accounts', params: [] });
      return Array.isArray(accounts) ? accounts : [];
    } catch { return []; }
  }

  // The Grid profile is on the provider as soon as the handshake finishes, and that first value
  // does not emit contextAccountsChanged. Poll until it is there, the same way the feed does.
  function waitForGridProfile(pv, ms = 2500) {
    const current = () => GGConnect.gridAccount(pv);
    if (current()) return Promise.resolve(current());
    return new Promise((resolve) => {
      let done = false;
      const finish = (account) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        clearInterval(poll);
        resolve(account || null);
      };
      const timer = setTimeout(() => finish(current()), ms);
      const poll = setInterval(() => { const account = current(); if (account) finish(account); }, 50);
      pv.on?.('contextAccountsChanged', () => { const account = current(); if (account) finish(account); });
    });
  }

  async function connect(picked) {
    if (st.busy) return;
    if (!picked && st.wallets.length > 1 && !st.useUpProvider) { st.msg = ''; render(); showPicker(); return; }
    const pv = st.provider;
    if (!pv) { st.msg = 'The Grid account is not available.'; render(); return; }
    st.busy = true; st.msg = ''; render();
    try {
      // Connect only asks for an account. Mint is a later click.
      GGConnect.assertConnectMethod('eth_requestAccounts');
      const requested = (await pv.request({ method: 'eth_requestAccounts', params: [] })) || [];
      const accepted = GGConnect.acceptConnectedAccount({
        useGrid: st.useUpProvider,
        gridAccount: st.useUpProvider ? (GGConnect.gridAccount(pv) || st.gridAccount) : null,
        requested,
      });
      if (!accepted.account) {
        st.account = null;
        st.msg = accepted.mismatch
          ? `This stays on the Grid account ${short(accepted.gridAccount)}.`
          : accepted.waiting
            ? 'The Grid account is not available yet.'
            : (st.useUpProvider
              ? 'Allow this mini-app in Universal Everything, then try Connect again.'
              : 'Connect a profile to mint.');
        return;
      }
      st.account = accepted.account;
      if (st.useUpProvider) st.allowed = [accepted.account];
      if (!(await ensureChain(pv))) {
        st.msg = st.useUpProvider
          ? `${short(accepted.account)} · Grid is on another network.`
          : `${short(accepted.account)} · switch to ${C.name} to mint.`;
      }
    } catch (e) {
      console.warn(e);
      st.msg = e && e.code === 4001 ? '' : 'Could not connect.';
    } finally {
      st.busy = false; render();
    }
  }

  // Browser extensions: every EIP-6963 wallet, plus window.lukso / window.ethereum when not announced.
  const WKEY = 'qf.wallet';
  const isUP = (w) => /universal\s*profile|lukso|universaleverything/i.test(`${w.info?.name} ${w.info?.rdns}`);
  function findWallets() {
    return new Promise((done) => {
      const seen = [];
      const add = (info, provider) => { if (provider && !seen.some((w) => w.provider === provider)) seen.push({ info: info || {}, provider }); };
      const on = (e) => e.detail && add(e.detail.info, e.detail.provider);
      window.addEventListener('eip6963:announceProvider', on);
      window.dispatchEvent(new Event('eip6963:requestProvider'));
      setTimeout(() => {
        window.removeEventListener('eip6963:announceProvider', on);
        if (window.lukso && !seen.some(isUP)) add({ name: 'Universal Profile' }, window.lukso);
        if (window.ethereum && !seen.length) add({ name: window.ethereum.isRabby ? 'Rabby' : window.ethereum.isMetaMask ? 'MetaMask' : 'Browser wallet' }, window.ethereum);
        // Universal Profile first, the rest in announce order.
        done(seen.filter(isUP).concat(seen.filter((w) => !isUP(w))));
      }, 400);
    });
  }
  function preferred() {
    let saved = ''; try { saved = localStorage.getItem(WKEY) || ''; } catch (e) {}
    return st.wallets.find((w) => w.info.name === saved) || st.wallets[0] || null;
  }
  const bound = new WeakSet();
  function useWallet(w) {
    st.wallet = w; st.provider = w.provider;
    st.useUpProvider = w.kind === 'grid';
    if (bound.has(w.provider)) return; bound.add(w.provider);
    w.provider.on?.('accountsChanged', (a) => {
      if (st.provider !== w.provider) return;
      if (w.kind === 'grid') {
        st.allowed = Array.isArray(a) ? a : [];
        st.gridAccount = GGConnect.gridAccount(w.provider) || st.gridAccount;
        st.account = GGConnect.mintAccount({ useGrid: true, gridAccount: st.gridAccount, allowed: st.allowed });
      } else {
        st.account = (a && a[0]) || null;
      }
      st.msg = '';
      render();
    });
    if (w.kind === 'grid') {
      w.provider.on?.('contextAccountsChanged', (accs) => {
        if (st.provider !== w.provider) return;
        st.gridAccount = GGConnect.gridAccount({ contextAccounts: accs });
        st.account = GGConnect.mintAccount({ useGrid: true, gridAccount: st.gridAccount, allowed: st.allowed || [] });
        render();
      });
    }
    w.provider.on?.('chainChanged', () => { if (st.provider === w.provider) { st.msg = ''; render(); } });
  }
  function hidePicker() { const p = el('ggPick'); if (p) p.remove(); }
  function showPicker() {
    hidePicker();
    const p = document.createElement('div');
    p.id = 'ggPick'; p.className = 'gg-pick'; p.setAttribute('role', 'group'); p.setAttribute('aria-label', 'Choose a wallet');
    const t = document.createElement('span'); t.className = 'gg-pick-t'; t.textContent = 'Connect with'; p.append(t);
    st.wallets.forEach((w) => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'gg-pick-w';
      if (w === st.wallet || (!st.wallet && w === preferred())) b.classList.add('on');
      if (w.info.icon && /^data:image\//.test(w.info.icon)) { const i = document.createElement('img'); i.src = w.info.icon; i.alt = ''; b.append(i); }
      b.append(document.createTextNode(w.info.name || 'Wallet'));
      b.onclick = async () => {
        hidePicker();
        // A Grid visit always starts again on the Grid account. Remember a choice only outside the Grid.
        if (!inGrid) { try { localStorage.setItem(WKEY, w.info.name || ''); } catch (e) {} }
        st.account = null; st.msg = '';
        useWallet(w);
        if (w.kind === 'grid') {
          st.allowed = await readAllowed(w.provider);
          st.gridAccount = GGConnect.gridAccount(w.provider);
          st.account = GGConnect.mintAccount({ useGrid: true, gridAccount: st.gridAccount, allowed: st.allowed });
          render();
          if (!st.account) connect(true);
        } else {
          connect(true);
        }
      };
      p.append(b);
    });
    const x = document.createElement('button'); x.type = 'button'; x.className = 'gg-pick-x'; x.textContent = 'Cancel';
    x.onclick = () => { hidePicker(); render(); }; p.append(x);
    el('ggMint').closest('.gg-act').after(p);
    p.querySelector('.gg-pick-w').focus();
  }

  async function initProvider() {
    try {
      const extensions = await findWallets();
      const gridProvider = inGrid ? await (window.qfUP || Promise.resolve(null)) : null;
      const choice = GGConnect.chooseWallets({ inGrid, gridProvider, extensions });
      st.wallets = choice.wallets;
      if (choice.useGrid) {
        // The Grid profile is the account, even when a browser extension is also installed.
        useWallet(choice.active);
        // Show the logged-in Grid profile before asking which accounts this mini-app may use.
        // An extension's eth_accounts result is ignored unless it is that same profile.
        st.gridAccount = await waitForGridProfile(gridProvider);
        if (!st.gridAccount) st.msg = 'The Grid account is not available yet.';
        const pending = readAllowed(gridProvider);
        const first = await Promise.race([
          pending,
          new Promise((resolve) => setTimeout(() => resolve(null), 2000)),
        ]);
        const applyAllowed = (accounts) => {
          if (st.provider !== gridProvider || st.account || !accounts) return;
          st.allowed = accounts;
          st.gridAccount = GGConnect.gridAccount(gridProvider) || st.gridAccount;
          st.account = GGConnect.mintAccount({ useGrid: true, gridAccount: st.gridAccount, allowed: accounts });
          if (st.account) st.msg = '';
          render();
        };
        applyAllowed(first);
        pending.then(applyAllowed).catch(() => {});
      } else if (!inGrid) {
        const w = preferred();
        if (!w) { render(); return; }
        useWallet(w);
        // Already connected earlier with the remembered wallet? Then skip the Connect step (no popup, no transaction).
        let saved = null; try { saved = localStorage.getItem(WKEY); } catch (e) {}
        if (st.wallets.length === 1 || saved === w.info.name) {
          st.allowed = await readAllowed(w.provider);
          st.account = GGConnect.mintAccount({ useGrid: false, allowed: st.allowed });
        }
      } else {
        st.provider = null;
        st.account = null;
        st.useUpProvider = false;
        st.msg = choice.wallets.length
          ? 'The Grid account is not available. <button type="button" class="gg-switch" id="ggSwitch">change</button>'
          : 'The Grid account is not available.';
      }
      render();
    } catch (e) { console.warn('Wallet not loaded', e); }
  }

  async function previewFromUrl() {
    const n = Number(new URLSearchParams(location.search).get('gg'));
    if (!Number.isInteger(n) || n < 1) return null;
    const seed = BigInt(await call(SEL.seedOf + pad(n)));
    return seed > 0n || n <= (st.minted || 0) ? seed : null;
  }

  el('ggNote').onclick = (e) => { if (e.target.id === 'ggSwitch' && !st.busy) showPicker(); };
  el('ggNew').onclick = () => draw(randomSeed());
  el('ggMint').onclick = () => (!st.account ? connect() : mint());
  el('ggQty').onclick = (e) => {
    const n = Number(e.target.dataset?.q);
    if (!n || st.busy || n > left()) return;
    st.qty = n; st.msg = ''; render();
  };
  const claimBtn = el('ggClaim');
  if (claimBtn) claimBtn.onclick = () => claimRevenue();

  // Nothing of this block loads (no RPC, no p5, no wallet lookup) until the visitor opens it.
  let started = false;
  function start() {
    if (started) return; started = true;
    Promise.all([loadScript(), previewFromUrl().catch(() => null)]).then(([s, seed]) => {
      st.script = s; draw(seed ?? randomSeed()); box.hidden = false;
    }).catch((e) => console.warn('Script not loaded', e));
    refresh().catch(() => {});
    setInterval(() => { if (!document.hidden && !st.busy) refresh().catch(() => {}); }, 30000);
    initProvider();
    render();
  }
  const hint = document.getElementById('ggHint');
  const closeBtn = el('ggClose');
  function openGg() {
    if (hint) { hint.hidden = true; hint.setAttribute('aria-expanded', 'true'); }
    box.hidden = false;
    start();
  }
  function closeGg() {
    box.hidden = true;
    if (hint) { hint.hidden = false; hint.setAttribute('aria-expanded', 'false'); }
  }
  if (hint) hint.addEventListener('click', openGg);
  if (closeBtn) closeBtn.addEventListener('click', closeGg);
})();
