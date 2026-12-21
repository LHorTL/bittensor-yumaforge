/**
 * YumaForge Browser Workbench — Direct CORS Substrate SCALE client for Bittensor Finney Mainnet.
 * Zero innerHTML sinks, zero bundler bloat, real-time Yuma v2/v3 + Liquid Alpha stress testing.
 */
import {
  FINNEY_MAINNET_RPC,
  fetchAllDynamicSubnets,
  fetchChainStatus,
  fetchSubnetNeurons,
} from './src/rpc.mjs';
import { auditSubnet } from './src/audit.mjs';
import { runStressTestSuite, runYumaEpoch } from './src/yuma.mjs';

let SNAPSHOT = null;
let LIVE_SUBNETS = [];
let CURRENT_AUDIT = null;

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else node.setAttribute(k, String(v));
  }
  for (const c of children) {
    if (typeof c === 'string') node.appendChild(document.createTextNode(c));
    else if (c) node.appendChild(c);
  }
  return node;
}

function fmtNum(n, digits = 2) {
  if (!Number.isFinite(n)) return '--';
  return n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function shortKey(k) {
  if (!k || k.length < 16) return k || '--';
  return `${k.slice(0, 8)}...${k.slice(-6)}`;
}

/* Accessible Tabs Controller */
let selectTabById = () => {};

function initTabs() {
  const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
  const panels = Array.from(document.querySelectorAll('[role="tabpanel"]'));

  function selectTab(targetTab, { moveFocus = false } = {}) {
    const panelId = targetTab.dataset.panel;
    for (const tab of tabs) {
      const active = tab === targetTab;
      tab.setAttribute('aria-selected', String(active));
      tab.toggleAttribute('focusgroupstart', active);
      tab.tabIndex = active ? 0 : -1;
    }
    for (const panel of panels) {
      if (panel.id === panelId) panel.removeAttribute('hidden');
      else panel.hidden = 'until-found';
    }
    targetTab.scrollIntoView({ block: 'nearest', inline: 'nearest', container: 'nearest' });
    if (moveFocus) targetTab.focus();
  }

  selectTabById = (tabId) => {
    const t = tabs.find((x) => x.id === tabId);
    if (t) selectTab(t);
  };

  for (const tab of tabs) {
    tab.addEventListener('click', () => selectTab(tab));
    if (!('focusGroup' in HTMLElement.prototype)) {
      tab.addEventListener('keydown', (ev) => {
        const idx = tabs.indexOf(tab);
        let nextIdx = -1;
        if (ev.key === 'ArrowRight') nextIdx = (idx + 1) % tabs.length;
        else if (ev.key === 'ArrowLeft') nextIdx = (idx - 1 + tabs.length) % tabs.length;
        else if (ev.key === 'Home') nextIdx = 0;
        else if (ev.key === 'End') nextIdx = tabs.length - 1;
        if (nextIdx >= 0) {
          ev.preventDefault();
          selectTab(tabs[nextIdx], { moveFocus: true });
        }
      });
    }
  }

  for (const panel of panels) {
    panel.addEventListener('beforematch', () => {
      const ownerTab = tabs.find((t) => t.dataset.panel === panel.id);
      if (ownerTab) selectTab(ownerTab);
    });
  }

  selectTab(tabs[0]);
}

function renderSubnetsTable() {
  const query = document.getElementById('subnet-search').value.trim().toLowerCase();
  const sortBy = document.getElementById('subnet-sort').value;
  const filtered = LIVE_SUBNETS.filter((s) => {
    if (!query) return true;
    return `sn${s.netuid} ${s.netuid} ${s.name} ${s.symbol}`.toLowerCase().includes(query);
  });
  const rows = filtered
    .slice()
    .sort((a, b) => (sortBy === 'netuid' ? a.netuid - b.netuid : (b[sortBy] || 0) - (a[sortBy] || 0)))
    .slice(0, 40);
  const countNote = document.getElementById('subnets-count-note');
  if (countNote) {
    countNote.textContent = filtered.length > 40 ? `Showing top 40 of ${filtered.length} matching subnets` : `Showing ${filtered.length} subnets`;
  }

  const tbody = document.getElementById('tbody-subnets');
  tbody.replaceChildren();
  if (!rows.length) {
    tbody.appendChild(el('tr', {}, [el('td', { colspan: 7, class: 'muted', text: 'No matching subnets.' })]));
    return;
  }

  for (const s of rows) {
    const auditBtn = el('button', { type: 'button', class: 'btn btn-secondary btn-small', text: 'Audit Live' });
    auditBtn.addEventListener('click', () => {
      document.getElementById('audit-netuid').value = String(s.netuid);
      selectTabById('tab-auditor');
      runLiveSubnetAudit(s.netuid);
    });

    tbody.appendChild(
      el('tr', {}, [
        el('th', { scope: 'row' }, [
          el('span', { class: 'mono', text: `SN${s.netuid} ` }),
          document.createTextNode(s.name),
        ]),
        el('td', { class: 'mono', text: `${fmtNum(s.taoIn, 1)} τ` }),
        el('td', { class: 'mono', text: `${fmtNum(s.alphaIn, 1)} α` }),
        el('td', { class: 'mono', text: `${fmtNum(s.spotPriceTao, 5)} τ` }),
        el('td', { class: 'mono', text: `${fmtNum(s.taoInEmissionPerBlock, 4)} τ` }),
        el('td', { class: 'mono', text: String(s.tempo) }),
        el('td', {}, [auditBtn]),
      ]),
    );
  }
}

function renderAuditReport(report, sourceLabel) {
  CURRENT_AUDIT = report;
  document.getElementById('m-grade').textContent = `Grade ${report.grade} (${report.healthScore})`;
  document.getElementById('m-grade-sub').textContent = `SN${report.netuid} · ${report.subnetName}`;
  document.getElementById('m-copy-share').textContent = `${fmtNum(report.weightCopying.flaggedStakeSharePct, 1)}%`;
  document.getElementById('m-nakamoto').textContent = `Nakamoto(51%) = ${report.decentralization.nakamoto51}`;

  document.getElementById('aud-title').textContent = `SN${report.netuid} (${report.subnetName}) — Grade ${report.grade} (${report.healthScore}/100)`;
  document.getElementById('aud-counts').textContent =
    `${report.counts.totalUids} UIDs (${report.counts.validators} val / ${report.counts.validatorsWithWeights} setting weights / ${report.counts.miners} miners)`;
  document.getElementById('aud-decent').textContent =
    `Nakamoto(51%) = ${report.decentralization.nakamoto51} · Stake Gini ${fmtNum(report.decentralization.stakeGini, 3)} · Incentive Gini ${fmtNum(report.decentralization.incentiveGini, 3)}`;
  document.getElementById('aud-parity').textContent =
    `${report.yumaParity.detectedMode || 'Yuma'} · Incentive r = ${fmtNum(report.yumaParity.liveIncentiveCorrelation, 3)} · Dividends r = ${fmtNum(report.yumaParity.liveDividendCorrelation, 3)}`;
  const burnNote = report.weightCopying.excludedBurnUids?.length
    ? ` (excluded burn UID ${report.weightCopying.excludedBurnUids.join(',')})`
    : '';
  document.getElementById('aud-copying').textContent =
    `${report.weightCopying.flaggedPairsCount} pairs across ${report.weightCopying.clusters.length} cluster(s) (${fmtNum(report.weightCopying.flaggedStakeSharePct, 1)}% subnet val stake)${burnNote}`;
  document.getElementById('aud-dtao').textContent = report.dtaoPool
    ? `${fmtNum(report.dtaoPool.tenPctUnstakeImpactPct, 2)}% price impact (Pool: ${fmtNum(report.dtaoPool.taoIn, 1)} τ / ${fmtNum(report.dtaoPool.alphaIn, 1)} α)`
    : 'N/A';
  document.getElementById('audit-source-tag').textContent = sourceLabel;

  const list = document.getElementById('audit-findings-list');
  list.replaceChildren();
  if (!report.findings.length) {
    list.appendChild(
      el('li', { class: 'finding-row' }, [
        el('span', { class: 'badge badge-ok', text: 'CLEAN' }),
        el('span', { text: 'No high/medium consensus concentration or weight-copying anomalies triggered at current thresholds.' }),
      ]),
    );
  } else {
    for (const f of report.findings) {
      const cls = f.severity === 'HIGH' ? 'badge-err' : 'badge-warn';
      list.appendChild(
        el('li', { class: 'finding-row' }, [
          el('span', { class: `badge ${cls}`, text: f.severity }),
          el('code', { class: 'mono', text: f.code }),
          el('span', { text: f.message }),
        ]),
      );
    }
  }

  const tbody = document.getElementById('tbody-copy-pairs');
  tbody.replaceChildren();
  if (!report.weightCopying.topPairs.length) {
    tbody.appendChild(
      el('tr', {}, [
        el('td', {
          colspan: 6,
          class: 'muted',
          text: `No validator pairs exceeded cosine >= ${report.weightCopying.threshold} (or subnet uses active Commit-Reveal hiding).`,
        }),
      ]),
    );
  } else {
    for (const p of report.weightCopying.topPairs) {
      tbody.appendChild(
        el('tr', {}, [
          el('th', { scope: 'row', class: 'mono', text: `UID ${p.uidA} (${shortKey(p.hotkeyA)}) <-> UID ${p.uidB} (${shortKey(p.hotkeyB)})` }),
          el('td', { class: 'mono', text: fmtNum(p.cosine, 4) }),
          el('td', { class: 'mono', text: `${fmtNum(p.stakeA + p.stakeB, 1)} α stake` }),
          el('td', { class: 'mono', text: `${p.blockLag} blocks` }),
          el('td', { class: 'mono', text: `UID ${p.likelyLeaderUid}` }),
          el('td', { class: 'mono', text: String(p.sharedTargets) }),
        ]),
      );
    }
  }

  renderStressLab();
}

async function runLiveSubnetAudit(netuid) {
  const btn = document.getElementById('btn-run-audit');
  const threshold = Number(document.getElementById('audit-threshold').value);
  btn.disabled = true;
  document.getElementById('audit-source-tag').textContent = `Fetching live neurons for SN${netuid} from Finney...`;

  try {
    const neuronRes = await fetchSubnetNeurons(netuid, FINNEY_MAINNET_RPC);
    const info = LIVE_SUBNETS.find((s) => s.netuid === Number(netuid)) || null;
    const report = auditSubnet(info, neuronRes.neurons, { cosineThreshold: threshold });
    renderAuditReport(report, `Live Finney RPC (${neuronRes.latencyMs}ms · ${neuronRes.bytesTotal.toLocaleString('en-US')} SCALE bytes)`);
  } catch (err) {
    const fallback = SNAPSHOT?.featuredAudits?.[String(netuid)];
    if (fallback) {
      renderAuditReport(fallback, `Snapshot fallback (${err.message})`);
    } else {
      document.getElementById('audit-source-tag').textContent = `RPC error: ${err.message}`;
    }
  } finally {
    btn.disabled = false;
  }
}

function renderCartelSvg(kappa, currentCartelPct) {
  const container = document.getElementById('chart-cartel');
  const ns = 'http://www.w3.org/2000/svg';
  const W = 720;
  const H = 180;
  const padL = 48;
  const padR = 20;
  const padT = 18;
  const padB = 30;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('width', '100%');
  svg.setAttribute('height', String(H));

  const add = (tag, attrs) => {
    const node = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    svg.appendChild(node);
    return node;
  };

  // Horizontal gridlines
  for (const pct of [0, 50, 100]) {
    const y = padT + plotH * (1 - pct / 100);
    add('line', { x1: padL, y1: y, x2: W - padR, y2: y, stroke: '#e6e8ec', 'stroke-width': 1 });
    const txt = add('text', { x: padL - 8, y: y + 4, 'text-anchor': 'end', fill: '#71717a', 'font-size': 11, 'font-family': 'monospace' });
    txt.textContent = `${pct}%`;
  }

  // Sweep cartel stake from 10% to 80%
  const pts = [];
  for (let c = 10; c <= 80; c += 2) {
    const honest = 100 - c;
    const out = runYumaEpoch(
      {
        stake: [honest * 0.5, honest * 0.5, c, 0, 0, 0],
        validatorPermit: [true, true, true, false, false, false],
        weights: [
          [0, 0, 0, 0.6, 0.4, 0],
          [0, 0, 0, 0.55, 0.45, 0],
          [0, 0, 0, 0, 0, 1.0],
          [0, 0, 0, 0, 0, 0],
          [0, 0, 0, 0, 0, 0],
          [0, 0, 0, 0, 0, 0],
        ],
      },
      { kappa, yuma3On: true },
    );
    const x = padL + ((c - 10) / 70) * plotW;
    const y = padT + plotH * (1 - out.incentive[5]);
    pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
  }

  // Kappa threshold vertical line
  const kx = padL + ((kappa * 100 - 10) / 70) * plotW;
  add('line', { x1: kx, y1: padT, x2: kx, y2: H - padB, stroke: '#b91c1c', 'stroke-width': 1.5, 'stroke-dasharray': '4 3' });
  const klbl = add('text', { x: kx + 5, y: padT + 12, fill: '#b91c1c', 'font-size': 11, 'font-family': 'monospace' });
  klbl.textContent = `κ=${(kappa * 100).toFixed(0)}% boundary`;

  // Curve
  add('polyline', { points: pts.join(' '), fill: 'none', stroke: '#1d4ed8', 'stroke-width': 2.2 });

  // Current slider marker
  const cx = padL + ((currentCartelPct - 10) / 70) * plotW;
  add('line', { x1: cx, y1: padT, x2: cx, y2: H - padB, stroke: '#047857', 'stroke-width': 1.5 });
  const clbl = add('text', { x: Math.min(cx + 5, W - 110), y: H - padB - 6, fill: '#047857', 'font-size': 11, 'font-family': 'monospace' });
  clbl.textContent = `Cartel=${currentCartelPct}%`;

  // X-axis labels
  for (const c of [10, 30, 50, 70]) {
    const x = padL + ((c - 10) / 70) * plotW;
    const lbl = add('text', { x, y: H - 8, 'text-anchor': 'middle', fill: '#71717a', 'font-size': 11, 'font-family': 'monospace' });
    lbl.textContent = `${c}% stake`;
  }

  container.replaceChildren(svg);
}

function renderStressLab() {
  const kappa = Number(document.getElementById('sl-kappa').value);
  let alphaLow = Number(document.getElementById('sl-alow').value);
  let alphaHigh = Number(document.getElementById('sl-ahigh').value);
  if (alphaLow > alphaHigh) alphaLow = alphaHigh;
  const cartelStakePct = Number(document.getElementById('sl-cartel').value);
  const shockPct = Number(document.getElementById('sl-shock').value);

  document.getElementById('val-kappa').textContent = kappa.toFixed(2);
  document.getElementById('val-alow').textContent = alphaLow.toFixed(2);
  document.getElementById('val-ahigh').textContent = alphaHigh.toFixed(2);
  document.getElementById('val-cartel').textContent = `${cartelStakePct}%`;
  document.getElementById('val-shock').textContent = `${shockPct}%`;

  const pool = CURRENT_AUDIT?.dtaoPool;
  document.getElementById('stress-pool-ref').textContent = pool
    ? `Pool Baseline: SN${CURRENT_AUDIT.netuid} (${fmtNum(pool.taoIn, 0)} τ / ${fmtNum(pool.alphaIn, 0)} α)`
    : 'Pool Baseline: Synthetic 120k τ / 300k α';

  const suite = runStressTestSuite({
    kappa,
    alphaLow,
    alphaHigh,
    cartelStakePct,
    shockPct,
    taoIn: pool?.taoIn,
    alphaIn: pool?.alphaIn,
    alphaOut: pool?.alphaOut,
  });

  const tbody = document.getElementById('tbody-stress');
  tbody.replaceChildren();
  for (const s of suite.scenarios) {
    const badgeCls =
      s.status === 'DEFENDED' || s.status === 'RESILIENT' || s.status === 'CALIBRATED'
        ? 'badge-ok'
        : s.status === 'BREACHED'
          ? 'badge-err'
          : 'badge-warn';
    tbody.appendChild(
      el('tr', {}, [
        el('th', { scope: 'row', text: s.title }),
        el('td', {}, [el('span', { class: `badge ${badgeCls}`, text: s.status })]),
        el('td', { class: 'mono', text: s.headline }),
      ]),
    );
  }

  renderCartelSvg(kappa, cartelStakePct);
}

async function refreshLiveFinney() {
  const badge = document.getElementById('rpc-badge');
  const notice = document.getElementById('rpc-notice');
  const btn = document.getElementById('btn-refresh-finney');
  btn.disabled = true;
  badge.className = 'badge badge-neutral';
  badge.textContent = 'Querying Finney Mainnet...';

  try {
    const [status, dyn] = await Promise.all([
      fetchChainStatus(FINNEY_MAINNET_RPC),
      fetchAllDynamicSubnets(FINNEY_MAINNET_RPC),
    ]);
    LIVE_SUBNETS = dyn.subnets.filter((s) => s.netuid > 0 && s.taoIn > 0);
    const totalTao = LIVE_SUBNETS.reduce((acc, s) => acc + s.taoIn, 0);

    document.getElementById('m-block').textContent = `#${status.blockNumber.toLocaleString('en-US')}`;
    document.getElementById('m-runtime').textContent = `${status.specName} v${status.specVersion}`;
    document.getElementById('m-subnets').textContent = String(LIVE_SUBNETS.length);
    document.getElementById('m-pool-tao').textContent = `${fmtNum(totalTao, 0)} τ`;

    badge.className = 'badge badge-ok';
    badge.textContent = `Live Finney · v${status.specVersion} · ${dyn.latencyMs}ms`;
    notice.hidden = true;

    renderSubnetsTable();
    const curUid = Number(document.getElementById('audit-netuid').value || 1);
    await runLiveSubnetAudit(curUid);
  } catch (err) {
    badge.className = 'badge badge-warn';
    badge.textContent = 'RPC Offline (Snapshot)';
    notice.hidden = false;
    notice.textContent = `Direct browser RPC to ${FINNEY_MAINNET_RPC} failed (${err.message}). Showing verified Finney snapshot; click Refresh Live Finney when reachable.`;
    if (SNAPSHOT) {
      LIVE_SUBNETS = SNAPSHOT.topSubnets;
      document.getElementById('m-block').textContent = `#${SNAPSHOT.chainStatus.blockNumber.toLocaleString('en-US')}`;
      document.getElementById('m-subnets').textContent = String(SNAPSHOT.networkTotals.activeSubnets);
      document.getElementById('m-pool-tao').textContent = `${fmtNum(SNAPSHOT.networkTotals.totalPoolTao, 0)} τ`;
      renderSubnetsTable();
      if (SNAPSHOT.featuredAudits['1']) {
        renderAuditReport(SNAPSHOT.featuredAudits['1'], 'Verified Finney Snapshot');
      }
    }
  } finally {
    btn.disabled = false;
  }
}

async function bootstrap() {
  initTabs();
  try {
    const r = await fetch('./finney_snapshot.json');
    if (r.ok) {
      SNAPSHOT = await r.json();
      LIVE_SUBNETS = SNAPSHOT.topSubnets || [];
      document.getElementById('footer-snapshot').textContent =
        `Baseline Block #${SNAPSHOT.chainStatus.blockNumber.toLocaleString('en-US')} · Live CORS RPC`;
      renderSubnetsTable();
      if (SNAPSHOT.featuredAudits?.['1']) {
        renderAuditReport(SNAPSHOT.featuredAudits['1'], 'Baseline Snapshot (Refreshing live...)');
      }
    }
  } catch {
    // Live RPC still populates all views cleanly
  }

  document.getElementById('btn-refresh-finney').addEventListener('click', refreshLiveFinney);
  document.getElementById('subnet-search').addEventListener('input', renderSubnetsTable);
  document.getElementById('subnet-sort').addEventListener('change', renderSubnetsTable);
  document.getElementById('btn-run-audit').addEventListener('click', () => {
    const uid = Math.max(1, Number(document.getElementById('audit-netuid').value || 1));
    runLiveSubnetAudit(uid);
  });

  for (const id of ['sl-kappa', 'sl-alow', 'sl-ahigh', 'sl-cartel', 'sl-shock']) {
    document.getElementById(id).addEventListener('input', renderStressLab);
  }
  document.getElementById('btn-reset-stress').addEventListener('click', () => {
    document.getElementById('sl-kappa').value = '0.50';
    document.getElementById('sl-alow').value = '0.10';
    document.getElementById('sl-ahigh').value = '0.90';
    document.getElementById('sl-cartel').value = '35';
    document.getElementById('sl-shock').value = '15';
    renderStressLab();
  });

  renderStressLab();
  await refreshLiveFinney();
}

bootstrap().catch((err) => {
  const badge = document.getElementById('rpc-badge');
  badge.className = 'badge badge-err';
  badge.textContent = 'Init Error';
  const notice = document.getElementById('rpc-notice');
  notice.hidden = false;
  notice.textContent = err.message;
});
