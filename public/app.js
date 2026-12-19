const state = {
  status: null,
  loggedIn: false,
  userName: '',
  feedId: 'weather',
  mode: 'auto',
  algorithmType: 'proxytls',
  busy: false,
  lastReceipt: null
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
          phase: (x * 0.017 + y * 0.023)
        });
      }
    }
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

          const alpha = 0.12 + strength * 0.56;
          ctx.fillStyle = `rgba(255, 112, 38, ${alpha.toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(d.x, d.y, 1.25 + strength * 1.65, 0, Math.PI * 2);
          ctx.fill();
          near.push({ x: d.x, y: d.y, strength });
        } else {
          d.x += (originX - d.x) * 0.16;
          d.y += (originY - d.y) * 0.16;
          const ambient = 0.05 + Math.sin(t + d.phase) * 0.022;
          ctx.fillStyle = `rgba(240, 236, 228, ${ambient.toFixed(3)})`;
          ctx.fillRect(d.x - 0.65, d.y - 0.65, 1.3, 1.3);
        }
      }

      // Connect close activated nodes with hairline orange filaments
      ctx.lineWidth = 0.8;
      for (let i = 0; i < near.length; i++) {
        for (let j = i + 1; j < near.length; j++) {
          const a = near[i];
          const b = near[j];
          const dx = a.x - b.x;
          const dy = a.y - b.y;
          const d2 = dx * dx + dy * dy;
          if (d2 < 3400) {
            const lineAlpha = Math.min(a.strength, b.strength) * 0.28;
            ctx.strokeStyle = `rgba(255, 110, 34, ${lineAlpha.toFixed(3)})`;
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
          }
        }
      }

      // Render pointer click ripples
      for (let i = ripples.length - 1; i >= 0; i--) {
        const rp = ripples[i];
        rp.radius += 5.5;
        rp.alpha *= 0.94;
        if (rp.alpha < 0.02) {
          ripples.splice(i, 1);
          continue;
        }
        ctx.strokeStyle = `rgba(255, 115, 42, ${rp.alpha.toFixed(3)})`;
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.arc(rp.x, rp.y, rp.radius, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  }

  function renderFrame() {
    drawBackdropStep();
    requestAnimationFrame(renderFrame);
  }

  buildGrid();
  drawBackdropStep();
  window.addEventListener('resize', buildGrid);
  window.addEventListener('pointermove', onPointerMove, { passive: true });
  window.addEventListener('pointerdown', onPointerDown, { passive: true });
  window.addEventListener('pointerleave', onPointerLeave);
  requestAnimationFrame(renderFrame);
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
    if (data.readyForLive) {
      algoGroup.classList.remove('gone');
    } else {
      algoGroup.classList.add('gone');
    }

    renderDiagnosticsModal(data);
  } catch {
    document.getElementById('status-label').textContent = 'Status unavailable';
  }
}

function renderDiagnosticsModal(data) {
  const grid = document.getElementById('diag-grid');
  const setup = document.getElementById('diag-setup');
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
      applyLoggedIn(data.name);
    } else {
      applyLoggedOut();
    }
  } catch {
    applyLoggedOut();
  }
}

function applyLoggedIn(name) {
  state.loggedIn = true;
  state.userName = name;
  document.getElementById('login-panel').classList.add('gone');
  document.getElementById('composer-panel').classList.remove('gone');
  document.getElementById('user-pill').classList.remove('gone');
  document.getElementById('who').textContent = name;
  loadNotes();
}

function applyLoggedOut() {
  state.loggedIn = false;
  state.userName = '';
  document.getElementById('login-panel').classList.remove('gone');
  document.getElementById('composer-panel').classList.add('gone');
  document.getElementById('user-pill').classList.add('gone');
  loadNotes();
}

async function handleLogin(e) {
  e.preventDefault();
  const input = document.getElementById('login-name');
  const errEl = document.getElementById('login-error');
  const name = input.value.trim();
  errEl.classList.add('gone');

  if (name.length < 2) {
    errEl.textContent = 'Enter at least 2 characters.';
    errEl.classList.remove('gone');
    return;
  }

  const res = await fetch('/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name })
  });
  const data = await res.json();
  if (data.ok) {
    applyLoggedIn(data.name);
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
  if (state.feedId === 'btc') {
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
    const res = await fetch('/api/write', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: noteText || 'Conditions verified. Proceeding with note.',
        feedId: state.feedId,
        mode: state.mode,
        algorithmType: state.algorithmType,
        policy
      })
    });
    const data = await res.json();
    if (Array.isArray(data.stages)) {
      renderPipelineStages(data.stages);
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
    ? proof.feedId === 'btc'
      ? `$${Number(proof.price).toLocaleString('en-US')}`
      : `${proof.temperature ?? '-'}°C`
    : '-';
  const subMeta = proof
    ? proof.feedId === 'btc'
      ? `${proof.symbol || 'BTC-USDT'} / ${proof.provider || 'OKX'}`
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
          ? `<div class="check-row" style="border:1px solid rgba(239,68,68,0.3);color:#fca5a5;margin-bottom:10px;">
               <span>Reason: ${escapeHtml(data.reason)}</span>
             </div>`
          : ''
      }

      ${checksHtml ? `<div class="checks-list">${checksHtml}</div>` : ''}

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
          n.feedId === 'btc'
            ? `$${Number(n.price).toLocaleString('en-US')} BTC`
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
      btn.style.borderColor = 'rgba(34, 197, 94, 0.55)';
      btn.style.color = '#4ade80';
    } else {
      btn.textContent = 'Mismatch';
      btn.style.borderColor = 'rgba(239, 68, 68, 0.55)';
      btn.style.color = '#f87171';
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
}

bindUI();
fetchStatus();
checkSession();
