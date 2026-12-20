const state = {
  status: null,
  quota: null,
  loggedIn: false,
  userName: '',
  userAddress: null,
  authType: 'operator',
  authProvider: 'name',
  verifiedAuth: false,
  selectedSocialProvider: null,
  feedId: 'weather',
  mode: 'auto',
  algorithmType: 'proxytls',
  busy: false,
  lastReceipt: null,
  discoveredWallets: [],
  primusInitDone: false
};

const FEATURED_WALLETS = [
  {
    id: 'bitget',
    name: 'Bitget Wallet',
    downloadUrl: 'https://web3.bitget.com/en/wallet-download',
    mobileDeepLink: () =>
      `https://bkcode.vip?action=dapp&url=${encodeURIComponent(window.location.href)}`,
    iconUrl: '/wallets/bitget.png',
    match: (info, p) =>
      info?.rdns === 'com.bitget.web3' ||
      /bitget|bitkeep/i.test(info?.name || '') ||
      Boolean(p?.isBitKeep || p?.isBitgetWallet)
  },
  {
    id: 'metamask',
    name: 'MetaMask',
    downloadUrl: 'https://metamask.io/download/',
    mobileDeepLink: () => `https://metamask.app.link/dapp/${window.location.host}`,
    iconUrl: '/wallets/metamask.png',
    match: (info, p) =>
      info?.rdns === 'io.metamask' ||
      info?.rdns === 'io.metamask.flask' ||
      /metamask/i.test(info?.name || '') ||
      Boolean(p?.isMetaMask && !p?.isRabby && !p?.isBitKeep && !p?.isBitgetWallet && !p?.isOkxWallet)
  },
  {
    id: 'rabby',
    name: 'Rabby Wallet',
    downloadUrl: 'https://rabby.io/',
    mobileDeepLink: () => 'https://rabby.io/',
    iconUrl: '/wallets/rabby.png',
    match: (info, p) =>
      info?.rdns === 'io.rabby' ||
      /rabby/i.test(info?.name || '') ||
      Boolean(p?.isRabby)
  }
];

const SOCIAL_CONFIG = {
  x: { label: 'X Handle', placeholder: '@username' },
  discord: { label: 'Discord Username', placeholder: 'username' },
  gmail: { label: 'Gmail Address', placeholder: 'name@gmail.com' }
};

const PRESETS = {
  weather: [
    'Dhaka thermal check passed, safe to proceed.',
    'Pre-dispatch weather observation recorded.',
    'Oracle temperature sanity verified.'
  ],
  btc: [
    'BTC liquidity gate active, conditions normal.',
    'Treasury rebalance check verified against OKX feed.',
    'Spot market baseline recorded.'
  ],
  eth: [
    'ETH spot baseline verified via Coinbase.',
    'Collateral health check within target range.',
    'ETH market observation sealed.'
  ]
};

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[ch]));
}

function shortHash(hash) {
  if (!hash) return '-';
  const s = String(hash);
  return s.length > 20 ? `${s.slice(0, 10)}...${s.slice(-8)}` : s;
}

function formatModeBadge(source) {
  if (source === 'primus-live') {
    return '<span class="badge good">PRIMUS zkTLS LIVE</span>';
  }
  if (source === 'live-preview') {
    return '<span class="badge orange">LIVE PREVIEW (UNATTESTED)</span>';
  }
  return '<span class="badge warn">FIXTURE DEMO</span>';
}

function isMobileBrowser() {
  return /Android|iPhone|iPad|iPod|Mobi/i.test(navigator.userAgent || '');
}

/* Mouse-driven interactive backdrop + card spotlight */
function initMouseAnimations() {
  const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (prefersReduced) return;

  const glow = document.getElementById('cursor-glow');
  const canvas = document.getElementById('ambient-canvas');
  const ctx = canvas?.getContext('2d');

  let targetX = window.innerWidth * 0.5;
  let targetY = window.innerHeight * 0.28;
  let currentX = targetX;
  let currentY = targetY;
  let pointerActive = false;

  const dots = [];
  const ripples = [];
  const SPACING = 36;

  function buildGrid() {
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = window.innerWidth;
    const h = window.innerHeight;
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    dots.length = 0;
    for (let y = SPACING * 0.5; y < h; y += SPACING) {
      for (let x = SPACING * 0.5; x < w; x += SPACING) {
        dots.push({
          bx: x,
          by: y,
          x,
          y,
          phase: x * 0.017 + y * 0.023
        });
      }
    }
  }

  function onPointerMove(e) {
    targetX = e.clientX;
    targetY = e.clientY;
    pointerActive = true;

    if (glow) {
      glow.style.setProperty('--mx', `${targetX.toFixed(1)}px`);
      glow.style.setProperty('--my', `${targetY.toFixed(1)}px`);
    }

    const reactiveEl = e.target?.closest?.('[data-reactive]');
    document.querySelectorAll('[data-reactive]').forEach((el) => {
      if (el === reactiveEl) {
        const rect = el.getBoundingClientRect();
        el.style.setProperty('--px', `${e.clientX - rect.left}px`);
        el.style.setProperty('--py', `${e.clientY - rect.top}px`);
        el.style.setProperty('--hover-alpha', '1');
      } else {
        el.style.setProperty('--hover-alpha', '0');
      }
    });
  }

  function onPointerDown(e) {
    ripples.push({
      x: e.clientX,
      y: e.clientY,
      radius: 8,
      alpha: 0.45
    });
    if (ripples.length > 6) ripples.shift();
  }

  function onPointerLeave() {
    pointerActive = false;
    document.querySelectorAll('[data-reactive]').forEach((el) => {
      el.style.setProperty('--hover-alpha', '0');
    });
  }

  let t = 0;
  function drawBackdropStep() {
    t += 0.015;
    currentX += (targetX - currentX) * 0.16;
    currentY += (targetY - currentY) * 0.16;

    if (glow) {
      glow.style.setProperty('--mx', `${currentX.toFixed(1)}px`);
      glow.style.setProperty('--my', `${currentY.toFixed(1)}px`);
    }

    if (ctx && canvas) {
      const w = window.innerWidth;
      const h = window.innerHeight;
      ctx.clearRect(0, 0, w, h);

      // Primus geometric backdrop inspired by crisp orange/peach architectural arcs
      const pxNorm = currentX / Math.max(w, 1) - 0.5;
      const pyNorm = currentY / Math.max(h, 1) - 0.5;
      const shiftX = -pxNorm * 22;
      const shiftY = -pyNorm * 16;

      // Top sweeping orange disc
      const topCx = w * 0.56 + shiftX;
      const topCy = -h * 0.24 + shiftY;
      const topR = Math.max(w, h) * 0.52;

      ctx.save();
      ctx.beginPath();
      ctx.arc(topCx, topCy, topR, 0, Math.PI * 2);
      ctx.fillStyle = '#f85100';
      ctx.fill();

      // Diagonal peach ribbon across the top disc
      ctx.save();
      ctx.clip();
      ctx.beginPath();
      ctx.moveTo(w * 0.22 + shiftX, -h * 0.2 + shiftY);
      ctx.lineTo(w * 0.37 + shiftX, -h * 0.2 + shiftY);
      ctx.lineTo(w * 0.66 + shiftX, h * 0.6 + shiftY);
      ctx.lineTo(w * 0.51 + shiftX, h * 0.6 + shiftY);
      ctx.closePath();
      ctx.fillStyle = '#f99c6b';
      ctx.fill();
      ctx.restore();

      ctx.lineWidth = 1.5;
      ctx.strokeStyle = '#15161a';
      ctx.beginPath();
      ctx.arc(topCx, topCy, topR, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();

      // Bottom sweeping orange disc
      const botCx = w * 0.66 - shiftX * 0.85;
      const botCy = h * 1.24 - shiftY * 0.85;
      const botR = Math.max(w, h) * 0.54;

      ctx.save();
      ctx.beginPath();
      ctx.arc(botCx, botCy, botR, 0, Math.PI * 2);
      ctx.fillStyle = '#f85100';
      ctx.fill();

      ctx.save();
      ctx.clip();
      ctx.beginPath();
      ctx.moveTo(w * 0.44 - shiftX * 0.85, h * 0.55 - shiftY * 0.85);
      ctx.lineTo(w * 0.58 - shiftX * 0.85, h * 0.55 - shiftY * 0.85);
      ctx.lineTo(w * 0.84 - shiftX * 0.85, h * 1.3 - shiftY * 0.85);
      ctx.lineTo(w * 0.70 - shiftX * 0.85, h * 1.3 - shiftY * 0.85);
      ctx.closePath();
      ctx.fillStyle = '#f99c6b';
      ctx.fill();
      ctx.restore();

      ctx.lineWidth = 1.5;
      ctx.strokeStyle = '#15161a';
      ctx.beginPath();
      ctx.arc(botCx, botCy, botR, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();

      // Dotted architectural tangent arcs and diagonal construction lines
      ctx.save();
      ctx.strokeStyle = 'rgba(21, 22, 26, 0.58)';
      ctx.lineWidth = 1.25;
      ctx.setLineDash([2, 6]);
      ctx.beginPath();
      ctx.arc(w * 0.24 + shiftX * 0.4, h * 0.55 + shiftY * 0.4, Math.max(w, h) * 0.58, -0.7, 1.1);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(w * 0.22 + shiftX, 0);
      ctx.lineTo(w * 0.78 - shiftX * 0.6, h);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(w * 0.37 + shiftX, 0);
      ctx.lineTo(w * 0.91 - shiftX * 0.6, h);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();

      // Corner accent geometric pixel squares (orange + stone-white with dark borders)
      const sq = 22;
      const accentBoxes = [
        { x: 24 + shiftX * 0.4, y: h * 0.36 + shiftY * 0.4, fill: '#f85100' },
        { x: 24 + sq + shiftX * 0.4, y: h * 0.36 - sq + shiftY * 0.4, fill: '#f85100' },
        { x: w - 70 - shiftX * 0.4, y: h * 0.68 - shiftY * 0.4, fill: '#ecece8' },
        { x: w - 70 + sq - shiftX * 0.4, y: h * 0.68 + sq - shiftY * 0.4, fill: '#ecece8' }
      ];
      ctx.lineWidth = 1.4;
      ctx.strokeStyle = '#15161a';
      for (const box of accentBoxes) {
        ctx.fillStyle = box.fill;
        ctx.fillRect(box.x, box.y, sq, sq);
        ctx.strokeRect(box.x, box.y, sq, sq);
      }

      const radius = pointerActive ? 175 : 130;
      const radiusSq = radius * radius;
      const near = [];

      for (let i = 0; i < dots.length; i++) {
        const d = dots[i];
        const driftX = Math.cos(t * 0.9 + d.phase) * 1.4;
        const driftY = Math.sin(t * 0.8 + d.phase) * 1.4;
        const originX = d.bx + driftX;
        const originY = d.by + driftY;
        const dx = originX - currentX;
        const dy = originY - currentY;
        const distSq = dx * dx + dy * dy;

        if (distSq < radiusSq) {
          const dist = Math.sqrt(distSq) || 1;
          const strength = 1 - dist / radius;
          const push = strength * 9.5;
          d.x += (originX + (dx / dist) * push - d.x) * 0.22;
          d.y += (originY + (dy / dist) * push - d.y) * 0.22;

          const alpha = 0.22 + strength * 0.65;
          ctx.fillStyle = `rgba(21, 22, 26, ${alpha.toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(d.x, d.y, 1.3 + strength * 1.6, 0, Math.PI * 2);
          ctx.fill();
          near.push({ x: d.x, y: d.y, strength });
        } else {
          d.x += (originX - d.x) * 0.16;
          d.y += (originY - d.y) * 0.16;
          const ambient = 0.08 + Math.sin(t + d.phase) * 0.03;
          ctx.fillStyle = `rgba(21, 22, 26, ${ambient.toFixed(3)})`;
          ctx.fillRect(d.x - 0.65, d.y - 0.65, 1.3, 1.3);
        }
      }

      ctx.lineWidth = 0.85;
      for (let i = 0; i < near.length; i++) {
        for (let j = i + 1; j < near.length; j++) {
          const a = near[i];
          const b = near[j];
          const dx = a.x - b.x;
          const dy = a.y - b.y;
          const d2 = dx * dx + dy * dy;
          if (d2 < 3400) {
            const lineAlpha = Math.min(a.strength, b.strength) * 0.34;
            ctx.strokeStyle = `rgba(21, 22, 26, ${lineAlpha.toFixed(3)})`;
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
          }
        }
      }

      for (let i = ripples.length - 1; i >= 0; i--) {
        const rp = ripples[i];
        rp.radius += 5.5;
        rp.alpha *= 0.94;
        if (rp.alpha < 0.02) {
          ripples.splice(i, 1);
          continue;
        }
        ctx.strokeStyle = `rgba(21, 22, 26, ${rp.alpha.toFixed(3)})`;
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.arc(rp.x, rp.y, rp.radius, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    requestAnimationFrame(renderFrame);
  }

  function renderFrame() {
    drawBackdropStep();
  }

  buildGrid();
  drawBackdropStep();
  window.addEventListener('resize', buildGrid);
  window.addEventListener('pointermove', onPointerMove, { passive: true });
  window.addEventListener('pointerdown', onPointerDown, { passive: true });
  window.addEventListener('pointerleave', onPointerLeave);
  requestAnimationFrame(renderFrame);
}

/* EIP-6963 + injected wallet discovery for Bitget Wallet, MetaMask, Rabby */
function addDiscoveredProvider(info, provider) {
  if (!provider || typeof provider.request !== 'function') return;
  const exists = state.discoveredWallets.some((entry) => entry.provider === provider);
  if (exists) return;
  state.discoveredWallets.push({ info: info || null, provider });
  renderWalletList();
}

function scanInjectedWallets() {
  if (window.bitkeep?.ethereum) {
    addDiscoveredProvider({ name: 'Bitget Wallet', rdns: 'com.bitget.web3' }, window.bitkeep.ethereum);
  }
  if (window.rabby) {
    addDiscoveredProvider({ name: 'Rabby Wallet', rdns: 'io.rabby' }, window.rabby);
  }
  if (window.ethereum) {
    if (Array.isArray(window.ethereum.providers) && window.ethereum.providers.length) {
      window.ethereum.providers.forEach((p) => addDiscoveredProvider(null, p));
    } else {
      addDiscoveredProvider(null, window.ethereum);
    }
  }
}

function initWalletDiscovery() {
  window.addEventListener('eip6963:announceProvider', (event) => {
    const detail = event?.detail;
    if (!detail?.provider) return;
    addDiscoveredProvider(detail.info, detail.provider);
  });

  try {
    window.dispatchEvent(new Event('eip6963:requestProvider'));
  } catch {}

  scanInjectedWallets();
  renderWalletList();
  setTimeout(() => {
    scanInjectedWallets();
    renderWalletList();
  }, 150);
}

function resolveWalletProvider(def) {
  const found = state.discoveredWallets.find((entry) => def.match(entry.info, entry.provider));
  return found ? found.provider : null;
}

function renderWalletList() {
  const listEl = document.getElementById('wallet-list');
  if (!listEl) return;

  listEl.innerHTML = FEATURED_WALLETS.map((def) => {
    const provider = resolveWalletProvider(def);
    const badgeHtml = provider
      ? '<span class="badge good">Connect</span>'
      : '<span class="badge orange">Connect</span>';

    return `
      <button type="button" class="wallet-btn" data-wallet-id="${escapeHtml(def.id)}" data-reactive>
        <span class="wallet-meta">
          <img class="wallet-logo-img" src="${escapeHtml(def.iconUrl)}" alt="${escapeHtml(def.name)}">
          <span>${escapeHtml(def.name)}</span>
        </span>
        ${badgeHtml}
      </button>
    `;
  }).join('');

  listEl.querySelectorAll('[data-wallet-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const def = FEATURED_WALLETS.find((w) => w.id === btn.dataset.walletId);
      if (def) handleWalletClick(def, btn);
    });
  });
}

function showInstallPrompt(def) {
  const box = document.getElementById('wallet-install-box');
  const textEl = document.getElementById('wallet-install-text');
  const linkEl = document.getElementById('wallet-install-link');

  const url = isMobileBrowser() ? def.mobileDeepLink() : def.downloadUrl;
  textEl.textContent = `${def.name} was not found in this browser. Download or open ${def.name} to connect and sign.`;
  linkEl.href = url;
  linkEl.textContent = isMobileBrowser() ? `Open / Install ${def.name}` : `Download ${def.name}`;
  box.classList.remove('gone');

  try {
    window.open(url, '_blank', 'noopener,noreferrer');
  } catch {}
}

async function handleWalletClick(def, btn) {
  const errEl = document.getElementById('wallet-error');
  const installBox = document.getElementById('wallet-install-box');
  errEl.classList.add('gone');

  scanInjectedWallets();
  const provider = resolveWalletProvider(def);
  if (!provider) {
    showInstallPrompt(def);
    return;
  }

  installBox.classList.add('gone');
  const badge = btn.querySelector('.badge');
  const oldLabel = badge ? badge.textContent : '';
  btn.disabled = true;
  if (badge) badge.textContent = 'Connecting...';

  try {
    const accounts = await provider.request({ method: 'eth_requestAccounts' });
    const address = accounts?.[0];
    if (!address) {
      throw new Error('No wallet account was authorized.');
    }

    const nonceRes = await fetch('/api/auth/nonce', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ address })
    });
    const nonceData = await nonceRes.json();
    if (!nonceData.ok) {
      throw new Error(nonceData.error || 'Could not start wallet sign-in.');
    }

    if (badge) badge.textContent = 'Sign prompt...';
    const signature = await provider.request({
      method: 'personal_sign',
      params: [nonceData.message, nonceData.address]
    });

    const loginRes = await fetch('/api/login/wallet', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        challengeToken: nonceData.challengeToken,
        signature,
        walletName: def.name
      })
    });
    const loginData = await loginRes.json();
    if (!loginData.ok) {
      throw new Error(loginData.error || 'Wallet verification failed.');
    }

    applyLoggedIn({
      name: loginData.name,
      address: loginData.address,
      authType: loginData.authType,
      provider: loginData.provider,
      verifiedAuth: true
    });
  } catch (err) {
    errEl.textContent = err?.message || 'Wallet connection cancelled.';
    errEl.classList.remove('gone');
  } finally {
    btn.disabled = false;
    if (badge) badge.textContent = oldLabel || 'Connect';
  }
}

function handleSocialClick(provider) {
  const errEl = document.getElementById('wallet-error');
  errEl.classList.add('gone');

  if (state.status?.oauthProviders?.[provider]) {
    window.location.href = `/api/auth/oauth/${provider}`;
    return;
  }

  state.selectedSocialProvider = provider;
  document.querySelectorAll('[data-social]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.social === provider);
  });

  const cfg = SOCIAL_CONFIG[provider] || SOCIAL_CONFIG.x;
  document.getElementById('social-handle-label').textContent = cfg.label;
  document.getElementById('social-handle-hint').textContent = 'Profile mode (OAuth client ID not configured)';
  const input = document.getElementById('social-handle-input');
  input.placeholder = cfg.placeholder;
  input.value = '';
  document.getElementById('social-connect-form').classList.remove('gone');
  input.focus();
}

async function handleSocialSubmit(e) {
  e.preventDefault();
  const errEl = document.getElementById('wallet-error');
  errEl.classList.add('gone');

  const raw = document.getElementById('social-handle-input').value.trim();
  if (!raw || raw.length < 2) {
    errEl.textContent = 'Please enter a valid handle or email.';
    errEl.classList.remove('gone');
    return;
  }

  const provider = state.selectedSocialProvider || 'x';
  const res = await fetch('/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: raw, provider })
  });
  const data = await res.json();
  if (data.ok) {
    document.getElementById('social-connect-form').classList.add('gone');
    applyLoggedIn({
      name: data.name,
      address: data.address,
      authType: data.authType,
      provider: data.provider,
      verifiedAuth: data.verifiedAuth
    });
  } else {
    errEl.textContent = data.error || 'Account sign-in failed.';
    errEl.classList.remove('gone');
  }
}

function selectAuthTab(tab) {
  document.querySelectorAll('[data-auth-tab]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.authTab === tab);
  });
  const walletPane = document.getElementById('wallet-auth-pane');
  const nameForm = document.getElementById('login-form');
  if (tab === 'name') {
    walletPane.classList.add('gone');
    nameForm.classList.remove('gone');
  } else {
    nameForm.classList.add('gone');
    walletPane.classList.remove('gone');
  }
}

function setPipelineIdle() {
  const defaults = [
    ['observe', 'Fetch source'],
    ['verify', 'Check signature'],
    ['decide', 'Apply policy'],
    ['record', 'Seal note']
  ];
  for (const [id, detail] of defaults) {
    const node = document.getElementById(`stage-${id}`);
    node.className = 'stage-node';
    node.querySelector('.stage-ms').textContent = '-';
    node.querySelector('.stage-detail').textContent = detail;
  }
  for (let i = 1; i <= 3; i++) {
    document.getElementById(`conn-${i}`).className = 'stage-connector';
  }
}

function setPipelineRunning() {
  setPipelineIdle();
  document.getElementById('stage-observe').classList.add('running');
  document.getElementById('stage-observe').querySelector('.stage-detail').textContent =
    state.mode === 'primus' || (state.mode === 'auto' && state.status?.readyForLive)
      ? 'Running Primus...'
      : state.mode === 'live-preview'
        ? 'Fetching live API...'
        : 'Loading fixture...';
  document.getElementById('conn-1').classList.add('active');
}

function renderPipelineStages(stages = []) {
  setPipelineIdle();
  const order = ['observe', 'verify', 'decide', 'record'];
  stages.forEach((stage) => {
    const node = document.getElementById(`stage-${stage.id}`);
    if (!node) return;
    node.className = `stage-node ${stage.ok ? 'passed' : 'failed'}`;
    node.querySelector('.stage-ms').textContent = `${stage.ms}ms`;
    node.querySelector('.stage-detail').textContent = stage.detail || '';

    const stageIdx = order.indexOf(stage.id);
    if (stage.ok && stageIdx >= 0 && stageIdx < 3) {
      const conn = document.getElementById(`conn-${stageIdx + 1}`);
      if (conn) conn.className = 'stage-connector passed';
    }
  });
}

async function fetchStatus() {
  try {
    const res = await fetch('/api/status');
    const data = await res.json();
    state.status = data;

    const pill = document.getElementById('status-pill');
    const dot = pill.querySelector('.dot');
    const label = document.getElementById('status-label');

    if (data.readyForLive) {
      dot.className = 'dot live';
      label.textContent = `Primus Live (${data.backend.toUpperCase()})`;
    } else if (data.sdkInstalled) {
      dot.className = 'dot pulse';
      label.textContent = `SDK Ready (${data.backend.toUpperCase()}) / Demo`;
    } else {
      dot.className = 'dot';
      label.textContent = 'SDK Error';
    }

    const algoGroup = document.getElementById('algo-group');
    const mpctlsBtn = document.getElementById('algo-mpctls-btn');
    const mpctlsHint = document.getElementById('algo-mpctls-hint');
    if (data.readyForLive) {
      algoGroup.classList.remove('gone');
      if (mpctlsBtn) {
        if (data.mpctlsSupported) {
          mpctlsBtn.disabled = false;
          if (mpctlsHint) mpctlsHint.textContent = 'MPC TLS mode';
        } else {
          mpctlsBtn.disabled = true;
          if (mpctlsHint) mpctlsHint.textContent = 'Native C++ backend only';
          if (state.algorithmType === 'mpctls') {
            selectAlgo('proxytls');
          }
        }
      }
      if (!state.primusInitDone) {
        const primusOnlyToggle = document.getElementById('toggle-primus-only');
        if (primusOnlyToggle) primusOnlyToggle.checked = true;
      }
    } else {
      algoGroup.classList.add('gone');
    }
    state.primusInitDone = true;

    if (data.quota) {
      updateQuotaPill(data.quota);
    }
    renderDiagnosticsModal(data);
  } catch {
    document.getElementById('status-label').textContent = 'Status unavailable';
  }
}

function updateQuotaPill(quota) {
  state.quota = quota;
  const pill = document.getElementById('quota-pill');
  if (!pill || !quota) return;
  const rem = Number(quota.clientDailyRemaining ?? 0);
  const lim = Number(quota.clientDailyLimit ?? 0);
  pill.textContent = `Live quota: ${rem}/${lim} today`;
  pill.className = rem > 0 ? 'badge orange' : 'badge warn';
}

async function fetchQuota() {
  try {
    const res = await fetch('/api/quota');
    const data = await res.json();
    if (data?.ok) {
      updateQuotaPill(data);
      if (state.status) {
        state.status.quota = data;
        if (data.storage) state.status.storage = data.storage;
        renderDiagnosticsModal(state.status);
      }
    }
  } catch {}
}

async function solvePowChallenge() {
  const res = await fetch('/api/auth/pow', { method: 'POST' });
  const challenge = await res.json();
  if (!challenge?.ok || !challenge.token) {
    throw new Error('Could not obtain browser verification challenge.');
  }
  const encoder = new TextEncoder();
  const prefix = challenge.prefix || '000';
  for (let nonce = 0; nonce < 250000; nonce++) {
    const buf = encoder.encode(`${challenge.token}:${nonce}`);
    const digest = await window.crypto.subtle.digest('SHA-256', buf);
    const bytes = new Uint8Array(digest);
    let hex = '';
    for (let i = 0; i < 4; i++) {
      hex += bytes[i].toString(16).padStart(2, '0');
    }
    if (hex.startsWith(prefix)) {
      return { powToken: challenge.token, powAnswer: String(nonce) };
    }
  }
  throw new Error('Browser verification challenge timed out.');
}

function renderDiagnosticsModal(data) {
  const grid = document.getElementById('diag-grid');
  const setup = document.getElementById('diag-setup');
  const storageLabel = data.storage?.label || (data.storage?.durable ? 'Durable' : 'Memory');
  const appQuota = data.quota?.primusAppRemainingQuota;
  const globalRem = data.quota?.globalDailyRemaining;
  const globalLim = data.quota?.globalDailyLimit;

  grid.innerHTML = `
    <div class="diag-item">
      <span>Primus SDK</span>
      <strong>${data.sdkInstalled ? `v${escapeHtml(data.sdkVersion)} Loaded` : 'Unavailable'}</strong>
    </div>
    <div class="diag-item">
      <span>Backend</span>
      <strong>${escapeHtml((data.backend || 'wasm').toUpperCase())}</strong>
    </div>
    <div class="diag-item">
      <span>Credentials</span>
      <strong>${data.credentialsConfigured ? `Active (${escapeHtml(data.appIdPreview)})` : 'Not set (.env missing)'}</strong>
    </div>
    <div class="diag-item">
      <span>PADO Verifier</span>
      <strong style="font-family:var(--font-mono);font-size:12px">${shortHash(data.padoVerifierAddress)}</strong>
    </div>
    <div class="diag-item">
      <span>Note Storage</span>
      <strong style="color:${data.storage?.durable ? 'var(--good)' : 'var(--warn)'}">${escapeHtml(storageLabel)}</strong>
    </div>
    <div class="diag-item">
      <span>Shared Daily Budget</span>
      <strong>${globalRem !== undefined ? `${escapeHtml(globalRem)}/${escapeHtml(globalLim)} left` : 'Active'}${appQuota !== null && appQuota !== undefined ? ` (App: ${escapeHtml(appQuota)})` : ''}</strong>
    </div>
  `;

  if (data.readyForLive) {
    setup.innerHTML =
      `<strong style="color:var(--good)">Live Primus zkTLS is active.</strong> Use <em>Auto</em> mode to attest real responses against Primus <code>PADO_ADDRESS</code>.`;
  } else {
    setup.innerHTML =
      `<strong>Enable Live Primus zkTLS:</strong><br>` +
      `1. Create a project at <a href="https://dev.primuslabs.xyz/myDevelopment/myProjects" target="_blank" rel="noreferrer">Primus Developer Hub</a>.<br>` +
      `2. Copy <code>.env.example</code> to <code>.env</code> and fill in <code>PRIMUS_APP_ID</code> and <code>PRIMUS_APP_SECRET</code>.<br>` +
      `3. Restart the server to activate live attestations in <strong>${escapeHtml((data.backend || 'wasm').toUpperCase())}</strong> mode.`;
  }
}

async function checkSession() {
  try {
    const res = await fetch('/api/me');
    const data = await res.json();
    if (data.loggedIn) {
      applyLoggedIn(data);
    } else {
      applyLoggedOut();
    }
  } catch {
    applyLoggedOut();
  }
}

function applyLoggedIn({
  name,
  address = null,
  authType = 'operator',
  provider = 'name',
  verifiedAuth = false
}) {
  state.loggedIn = true;
  state.userName = name;
  state.userAddress = address;
  state.authType = authType;
  state.authProvider = provider;
  state.verifiedAuth = Boolean(verifiedAuth);

  document.getElementById('login-panel').classList.add('gone');
  document.getElementById('composer-panel').classList.remove('gone');
  document.getElementById('user-pill').classList.remove('gone');
  document.getElementById('who').textContent = name;

  const badge = document.getElementById('user-auth-badge');
  if (authType === 'wallet' || address) {
    badge.textContent = authType === 'wallet' ? 'WALLET' : '0x BOUND';
    badge.className = 'auth-chip wallet';
  } else if (authType === 'social') {
    badge.textContent = String(provider || 'ACCOUNT').toUpperCase();
    badge.className = verifiedAuth ? 'auth-chip wallet' : 'auth-chip';
  } else {
    badge.textContent = 'NAME';
    badge.className = 'auth-chip';
  }

  loadNotes();
  fetchQuota();
}

function applyLoggedOut() {
  state.loggedIn = false;
  state.userName = '';
  state.userAddress = null;
  state.authType = 'operator';
  state.authProvider = 'name';
  state.verifiedAuth = false;
  document.getElementById('login-panel').classList.remove('gone');
  document.getElementById('composer-panel').classList.add('gone');
  document.getElementById('user-pill').classList.add('gone');
  loadNotes();
  fetchQuota();
}

async function handleLogin(e) {
  e.preventDefault();
  const input = document.getElementById('login-name');
  const addrInput = document.getElementById('login-address');
  const errEl = document.getElementById('login-error');
  const name = input.value.trim();
  const address = addrInput ? addrInput.value.trim() : '';
  errEl.classList.add('gone');

  if (name.length < 2) {
    errEl.textContent = 'Enter at least 2 characters.';
    errEl.classList.remove('gone');
    return;
  }

  const res = await fetch('/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, address, provider: 'name' })
  });
  const data = await res.json();
  if (data.ok) {
    applyLoggedIn({
      name: data.name,
      address: data.address,
      authType: data.authType,
      provider: data.provider,
      verifiedAuth: data.verifiedAuth
    });
  } else {
    errEl.textContent = data.error || 'Login failed';
    errEl.classList.remove('gone');
  }
}

async function handleLogout() {
  await fetch('/api/logout', { method: 'POST' });
  applyLoggedOut();
}

function selectFeed(feedId) {
  state.feedId = feedId;
  document.querySelectorAll('[data-feed]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.feed === feedId);
  });

  const minLabel = document.getElementById('policy-min-label');
  const maxLabel = document.getElementById('policy-max-label');
  const minInput = document.getElementById('policy-min');
  const maxInput = document.getElementById('policy-max');

  if (feedId === 'btc') {
    minLabel.textContent = 'Min BTC (USD)';
    maxLabel.textContent = 'Max BTC (USD)';
    minInput.value = '10000';
    maxInput.value = '500000';
  } else if (feedId === 'eth') {
    minLabel.textContent = 'Min ETH (USD)';
    maxLabel.textContent = 'Max ETH (USD)';
    minInput.value = '200';
    maxInput.value = '50000';
  } else {
    minLabel.textContent = 'Min Temp (°C)';
    maxLabel.textContent = 'Max Temp (°C)';
    minInput.value = '-10';
    maxInput.value = '35';
  }

  renderPresets();
}

function selectMode(mode) {
  state.mode = mode;
  document.querySelectorAll('[data-mode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mode === mode);
  });
}

function selectAlgo(algo) {
  state.algorithmType = algo;
  document.querySelectorAll('[data-algo]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.algo === algo);
  });
}

function renderPresets() {
  const row = document.getElementById('preset-row');
  const list = PRESETS[state.feedId] || PRESETS.weather;
  row.innerHTML = list
    .map(
      (txt) =>
        `<button type="button" class="preset-btn" data-preset="${escapeHtml(txt)}">${escapeHtml(txt)}</button>`
    )
    .join('');

  row.querySelectorAll('.preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const box = document.getElementById('note-text');
      box.value = btn.dataset.preset;
      updateCharCount();
    });
  });
}

function updateCharCount() {
  const box = document.getElementById('note-text');
  document.getElementById('char-count').textContent = `${box.value.length} / 500`;
}

async function submitGate(e) {
  e.preventDefault();
  if (state.busy) return;

  const noteText = document.getElementById('note-text').value.trim();
  const minVal = Number(document.getElementById('policy-min').value);
  const maxVal = Number(document.getElementById('policy-max').value);
  const strictFreshness = document.getElementById('toggle-freshness').checked;
  const requirePrimusLive = document.getElementById('toggle-primus-only').checked;

  const policy = {
    strictFreshness,
    requirePrimusLive,
    maxAgeSeconds: 600
  };
  if (state.feedId === 'btc' || state.feedId === 'eth') {
    policy.minPrice = minVal;
    policy.maxPrice = maxVal;
  } else {
    policy.minTemperature = minVal;
    policy.maxTemperature = maxVal;
  }

  state.busy = true;
  const btn = document.getElementById('submit-btn');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span> Checking...';
  setPipelineRunning();

  try {
    let powFields = {};
    const willRunPrimus =
      state.mode === 'primus' || (state.mode === 'auto' && state.status?.readyForLive);
    if (willRunPrimus && !state.verifiedAuth) {
      powFields = await solvePowChallenge();
    }

    const res = await fetch('/api/write', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: noteText || 'Conditions verified. Proceeding with note.',
        feedId: state.feedId,
        mode: state.mode,
        algorithmType: state.algorithmType,
        policy,
        ...powFields
      })
    });
    const data = await res.json();
    if (data.quota) {
      updateQuotaPill(data.quota);
    }
    if (Array.isArray(data.stages)) {
      renderPipelineStages(data.stages);
    } else if (!data.ok) {
      setPipelineIdle();
    }
    renderVerdict(data);
    if (data.ok) {
      document.getElementById('note-text').value = '';
      updateCharCount();
      await loadNotes();
    }
  } catch (err) {
    renderVerdict({
      ok: false,
      reason: err?.message || 'Network request failed'
    });
  } finally {
    state.busy = false;
    btn.disabled = false;
    btn.innerHTML = 'Verify &amp; Save Note';
  }
}

function renderVerdict(data) {
  const container = document.getElementById('verdict-container');
  state.lastReceipt = data;

  const proof = data.proof || data.note || null;
  const checks = data.policy?.checks || [];
  const metricText = proof
    ? proof.feedId === 'btc' || proof.feedId === 'eth'
      ? `$${Number(proof.price).toLocaleString('en-US')}`
      : `${proof.temperature ?? '-'}°C`
    : '-';
  const subMeta = proof
    ? proof.feedId === 'btc' || proof.feedId === 'eth'
      ? `${proof.symbol || proof.feedId.toUpperCase()} / ${proof.provider || 'Spot API'}`
      : `${proof.city || 'Dhaka'} / ${proof.condition || 'observation'}`
    : 'No observation';

  const statusBadge = data.ok
    ? '<span class="badge good">PERMITTED &amp; SEALED</span>'
    : '<span class="badge bad">REJECTED</span>';

  const checksHtml = checks
    .map(
      (c) => `
      <div class="check-row">
        <span>${c.passed ? '[PASS]' : '[FAIL]'} ${escapeHtml(c.label)}</span>
        <span class="actual">${escapeHtml(c.actual)} (${escapeHtml(c.expected)})</span>
      </div>`
    )
    .join('');

  const noteDigest = data.note?.noteDigest || null;
  const evidenceDigest = proof?.evidenceDigest || null;
  const recipient = proof?.recipient || data.note?.recipient || null;

  container.innerHTML = `
    <div class="verdict-box ${data.ok ? 'good' : 'bad'}">
      <div class="verdict-top">
        ${statusBadge}
        ${proof?.source ? formatModeBadge(proof.source) : ''}
      </div>

      ${
        proof
          ? `<div class="metric-hero">
              <div class="metric-val">${escapeHtml(metricText)}</div>
              <div class="metric-meta">
                <div>${escapeHtml(subMeta)}</div>
                <div>${escapeHtml(proof.observed_iso || '')}</div>
              </div>
            </div>`
          : ''
      }

      ${
        !data.ok && data.reason
          ? `<div class="check-row" style="border:1px solid rgba(220,38,38,0.35);background:rgba(220,38,38,0.08);color:#b91c1c;margin-bottom:10px;">
               <span>Reason: ${escapeHtml(data.reason)}</span>
             </div>`
          : ''
      }

      ${checksHtml ? `<div class="checks-list">${checksHtml}</div>` : ''}

      ${
        recipient && recipient !== '0x0000000000000000000000000000000000000000'
          ? `<div class="hash-row">
               <span class="hash-val">recipient: ${escapeHtml(recipient)}</span>
               <button type="button" class="btn-ghost" onclick="copyText('${escapeHtml(recipient)}', this)">Copy</button>
             </div>`
          : ''
      }

      ${
        evidenceDigest
          ? `<div class="hash-row">
               <span class="hash-val">evidence: ${escapeHtml(evidenceDigest)}</span>
               <button type="button" class="btn-ghost" onclick="copyText('${escapeHtml(evidenceDigest)}', this)">Copy</button>
             </div>`
          : ''
      }

      ${
        noteDigest
          ? `<div class="hash-row">
               <span class="hash-val">noteSeal: ${escapeHtml(noteDigest)}</span>
               <button type="button" class="btn-ghost" onclick="copyText('${escapeHtml(noteDigest)}', this)">Copy</button>
             </div>`
          : ''
      }

      <details class="raw-json">
        <summary>Raw receipt JSON</summary>
        <pre>${escapeHtml(JSON.stringify(data, null, 2))}</pre>
      </details>
    </div>
  `;
}

async function copyText(txt, btn) {
  try {
    await navigator.clipboard.writeText(txt);
    const old = btn.textContent;
    btn.textContent = 'Copied';
    setTimeout(() => { btn.textContent = old; }, 1200);
  } catch {}
}
window.copyText = copyText;

async function loadNotes() {
  const listEl = document.getElementById('ledger-list');
  const countEl = document.getElementById('ledger-count');
  try {
    const res = await fetch('/api/notes');
    const notes = await res.json();
    countEl.textContent = `${notes.length} saved`;

    if (!notes.length) {
      listEl.innerHTML =
        '<div class="empty-state">No notes saved yet. Verify an observation to record the first note.</div>';
      return;
    }

    listEl.innerHTML = notes
      .slice()
      .reverse()
      .map((n, idx) => {
        const val =
          n.feedId === 'btc' || n.feedId === 'eth'
            ? `$${Number(n.price).toLocaleString('en-US')} ${n.feedId.toUpperCase()}`
            : `${n.temperature ?? '-'}°C, ${escapeHtml(n.city || 'Dhaka')}`;

        return `
          <div class="note-card" data-reactive style="animation-delay:${Math.min(idx * 45, 220)}ms">
            <div class="verdict-top" style="margin-bottom:8px;">
              ${formatModeBadge(n.source)}
              <span class="badge orange">${escapeHtml(val)}</span>
            </div>
            <div class="note-text">${escapeHtml(n.text)}</div>
            <div class="note-meta">
              <span>By <strong>${escapeHtml(n.author)}</strong>, ${escapeHtml(new Date(n.time).toLocaleString())}</span>
            </div>
            <div class="note-footer">
              <span>seal: ${escapeHtml(shortHash(n.noteDigest))}</span>
              <button type="button" class="btn-ghost" onclick="verifySavedNote('${escapeHtml(n.id)}', this)">Verify Receipt</button>
            </div>
            <div id="verify-details-${escapeHtml(n.id)}"></div>
          </div>
        `;
      })
      .join('');
  } catch {
    listEl.innerHTML = '<div class="panel-sub">Failed to load saved notes.</div>';
  }
}

async function verifySavedNote(id, btn) {
  const old = btn.textContent;
  const detailBox = document.getElementById(`verify-details-${id}`);
  btn.disabled = true;
  btn.textContent = 'Checking...';
  try {
    const res = await fetch('/api/notes/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id })
    });
    const d = await res.json();
    if (d.ok && d.overallValid) {
      btn.textContent = d.attested ? 'Primus + SHA Verified' : 'SHA-256 Verified';
      btn.style.borderColor = 'rgba(21, 128, 61, 0.55)';
      btn.style.color = '#15803d';
    } else {
      btn.textContent = 'Mismatch';
      btn.style.borderColor = 'rgba(220, 38, 38, 0.55)';
      btn.style.color = '#b91c1c';
    }

    if (detailBox && d.ok) {
      const rows = [
        ['NoteSeal SHA-256', d.digestMatch],
        ['Evidence SHA-256', d.evidenceDigestMatch],
        ['Policy Gate', d.policyOk]
      ];
      if (d.attested) {
        rows.push(['ECDSA PADO Signer', d.checks?.ecdsaSignature && d.checks?.attestorAddress]);
        rows.push(['Feed URL & Resolvers', d.checks?.urlAndMethod && d.checks?.responseResolves]);
        rows.push(['NoteHash Binding', d.checks?.additionParamsBinding]);
        rows.push(['Recipient & Value', d.checks?.recipientMatch && d.checks?.valueMatch]);
      }
      detailBox.innerHTML = `
        <div class="verify-breakdown ${d.overallValid ? 'good' : 'bad'}">
          ${rows
            .map(
              ([label, ok]) =>
                `<div class="verify-item"><span>${escapeHtml(label)}</span><strong class="${ok ? 'ok' : 'fail'}">${ok ? 'PASS' : 'FAIL'}</strong></div>`
            )
            .join('')}
          ${
            d.primusReason
              ? `<div class="verify-item" style="color:var(--bad)"><span>${escapeHtml(d.primusReason)}</span></div>`
              : d.recoveredSigner
                ? `<div class="verify-item"><span>Signer</span><span>${escapeHtml(shortHash(d.recoveredSigner))}</span></div>`
                : ''
          }
        </div>
      `;
    }
  } catch {
    btn.textContent = old;
  } finally {
    btn.disabled = false;
  }
}
window.verifySavedNote = verifySavedNote;

function bindUI() {
  document.getElementById('login-form').addEventListener('submit', handleLogin);
  document.getElementById('logout-btn').addEventListener('click', handleLogout);
  document.getElementById('gate-form').addEventListener('submit', submitGate);
  document.getElementById('note-text').addEventListener('input', updateCharCount);

  document.querySelectorAll('[data-auth-tab]').forEach((btn) => {
    btn.addEventListener('click', () => selectAuthTab(btn.dataset.authTab));
  });
  document.querySelectorAll('[data-social]').forEach((btn) => {
    btn.addEventListener('click', () => handleSocialClick(btn.dataset.social));
  });
  document.getElementById('social-connect-form').addEventListener('submit', handleSocialSubmit);
  document.getElementById('social-cancel-btn').addEventListener('click', () => {
    document.getElementById('social-connect-form').classList.add('gone');
    document.querySelectorAll('[data-social]').forEach((b) => b.classList.remove('active'));
  });
  document.getElementById('wallet-recheck-btn').addEventListener('click', () => {
    scanInjectedWallets();
    renderWalletList();
  });

  document.querySelectorAll('[data-feed]').forEach((btn) => {
    btn.addEventListener('click', () => selectFeed(btn.dataset.feed));
  });
  document.querySelectorAll('[data-mode]').forEach((btn) => {
    btn.addEventListener('click', () => selectMode(btn.dataset.mode));
  });
  document.querySelectorAll('[data-algo]').forEach((btn) => {
    btn.addEventListener('click', () => selectAlgo(btn.dataset.algo));
  });

  const modal = document.getElementById('diag-modal');
  document.getElementById('status-pill').addEventListener('click', () => {
    modal.classList.remove('gone');
  });
  document.getElementById('diag-close').addEventListener('click', () => {
    modal.classList.add('gone');
  });
  modal.addEventListener('click', (e) => {
    if (e.target === modal) modal.classList.add('gone');
  });

  renderPresets();
  updateCharCount();
  initMouseAnimations();
  initWalletDiscovery();
}

bindUI();
fetchStatus();
checkSession();
