/* ============================================================
   FLOWBOARD — script.js
   All application logic for the Flow Board dashboard.

   FLOW RULES (as defined by ops team):
   ──────────────────────────────────────
   1. First hour of the shift = 0.75 weight  (startup loss)
   2. All full middle hours   = 1.00 weight
   3. Post-break partial hour = actual time fraction (e.g. 30min → 0.50)
   4. Last partial hour       = actual time fraction (e.g. 15min → 0.25)

   FORMULA:
   ─────────
   Effective Hours = sum of all block weights (excluding break)
   Required Rate   = Total Volume ÷ Effective Hours
   Block Target    = Required Rate × Block Weight

   EXAMPLE (01:00–09:15, break 05:00–05:30, vol=33528):
   ─────────────────────────────────────────────────────
   Pre-break:  0.75 + 1 + 1 + 1       = 3.75h
   Post-break: 0.50 + 1 + 1 + 1 + 0.25 = 3.75h
   Total: 7.5h  →  Rate = 33528 ÷ 7.5 = 4,470 pkgs/h
============================================================ */

/* ── TIME UTILITIES ─────────────────────────────────────── */

/** Convert "HH:MM" string → total minutes since midnight */
function timeToMins(t) {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
}

/** Convert total minutes since midnight → "HH:MM" string */
function minsToTime(mins) {
  const m  = ((mins % 1440) + 1440) % 1440; // handles overnight
  const hh = String(Math.floor(m / 60)).padStart(2, '0');
  const mm = String(m % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

/** Format a number with locale commas. Returns '—' for invalid input. */
function fmt(n) {
  return (n === null || isNaN(n)) ? '—' : Math.round(n).toLocaleString();
}

/** Format a number to fixed decimal places. */
function fmtD(n, d = 2) {
  return (n === null || isNaN(n)) ? '—' : n.toFixed(d);
}

/** Format a number with a leading + or − sign. */
function fmtS(n) {
  if (n === null || isNaN(n)) return '—';
  const r = Math.round(n);
  return (r >= 0 ? '+' : '') + r.toLocaleString();
}

/* ── CORE ENGINE: buildFlowBlocks() ─────────────────────────
   Converts shift time inputs into the correct Flow time blocks.

   A working segment (before or after break) is sliced at each
   clock-hour boundary. Results:
     • 1st block of the PRE-break segment → weight forced to 0.75
     • All other full-hour blocks         → weight = 1.00
     • Any partial block (start or end)   → weight = actual mins ÷ 60
   ────────────────────────────────────────────────────────── */
function buildFlowBlocks(ssMin, seMin, bsMin, beMin) {
  const blocks = [];

  /**
   * Slice one working segment into hour-boundary-aligned blocks.
   * @param {number}  from            - Start in minutes
   * @param {number}  to              - End in minutes
   * @param {boolean} isFirstSegment  - true only for the pre-break segment
   */
  function sliceSegment(from, to, isFirstSegment) {
    let cursor   = from;
    let blkIndex = 0;

    while (cursor < to) {
      // Find the next full-hour boundary strictly after cursor
      const nextHourBoundary = Math.ceil((cursor + 1) / 60) * 60;
      const end = Math.min(nextHourBoundary, to);
      const durationMins = end - cursor;

      // Default weight = actual fraction of an hour
      let weight = durationMins / 60;

      // FLOW RULE: first block of the very first segment = 0.75
      if (isFirstSegment && blkIndex === 0) {
        weight = 0.75;
      }

      blocks.push({
        startMins: cursor,
        endMins:   end,
        label:     `${minsToTime(cursor)} – ${minsToTime(end)}`,
        weight:    parseFloat(weight.toFixed(4)),
        isBreak:   false,
      });

      cursor = end;
      blkIndex++;
    }
  }

  // ── Pre-break working segment ────────────────────────────
  sliceSegment(ssMin, bsMin, true);

  // ── Break block ──────────────────────────────────────────
  blocks.push({
    startMins: bsMin,
    endMins:   beMin,
    label:     `${minsToTime(bsMin)} – ${minsToTime(beMin)}`,
    weight:    (beMin - bsMin) / 60,
    isBreak:   true,
  });

  // ── Post-break working segment ───────────────────────────
  sliceSegment(beMin, seMin, false);

  return blocks;
}

/* ── APPLICATION STATE ───────────────────────────────────── */
let state = {
  blocks:       [],   // array of time block objects
  actuals:      {},   // blockIndex → actual packages entered by user
  totalVolume:  33528,
  effectiveHrs: 0,
  requiredRate: 0,
};

/* ── RECALCULATE ─────────────────────────────────────────────
   Main entry point. Called on page load and when the user
   clicks the RECALCULATE button.
   ────────────────────────────────────────────────────────── */
function recalculate() {
  const volume = parseFloat(document.getElementById('totalVolume').value) || 33528;
  const ss = document.getElementById('shiftStart').value;
  const se = document.getElementById('shiftEnd').value;
  const bs = document.getElementById('breakStart').value;
  const be = document.getElementById('breakEnd').value;

  let ssMin = timeToMins(ss);
  let seMin = timeToMins(se);
  let bsMin = timeToMins(bs);
  let beMin = timeToMins(be);

  // Handle overnight shifts (e.g. 22:00 → 06:00)
  if (seMin <= ssMin) seMin += 1440;
  if (bsMin <  ssMin) bsMin += 1440;
  if (beMin <= bsMin) beMin += 1440;

  // Build the time blocks using Flow rules
  const blocks = buildFlowBlocks(ssMin, seMin, bsMin, beMin);

  // Sum non-break block weights → effective working hours
  const effectiveHrs = blocks
    .filter(b => !b.isBreak)
    .reduce((sum, b) => sum + b.weight, 0);

  // Required rate = Volume ÷ Effective Hours
  const requiredRate = effectiveHrs > 0 ? volume / effectiveHrs : 0;

  // Assign target packages to each block: Rate × Weight
  blocks.forEach(b => {
    b.target = b.isBreak ? 0 : Math.round(b.weight * requiredRate);
  });

  // Preserve actuals entered by the user across recalculations
  const prevActuals = { ...state.actuals };
  state = { blocks, actuals: {}, totalVolume: volume, effectiveHrs, requiredRate };
  Object.keys(prevActuals).forEach(k => {
    if (blocks[parseInt(k)]) state.actuals[k] = prevActuals[k];
  });

  // Refresh all UI components
  renderMathBox(blocks, effectiveHrs, requiredRate, volume);
  updateKPIs();
  renderTable();
  updateProgress();
  updateRateAlert();
  updateChart();
  updateShiftBadge(ss, se);
}

/* ── MATH BREAKDOWN PANEL ────────────────────────────────── */
function renderMathBox(blocks, effHrs, rate, volume) {
  const segEl = document.getElementById('mathSegments');
  const resEl = document.getElementById('mathResult');
  segEl.innerHTML = '';

  // Split blocks into pre-break and post-break lists
  const preBlocks = [], postBlocks = [];
  let pastBreak = false;
  blocks.forEach(b => {
    if (b.isBreak) { pastBreak = true; return; }
    (pastBreak ? postBlocks : preBlocks).push(b);
  });

  const preHrs  = preBlocks.reduce((s, b) => s + b.weight, 0);
  const postHrs = postBlocks.reduce((s, b) => s + b.weight, 0);

  /** Render one segment column (Before Break / After Break) */
  function renderSegCol(title, cssClass, bList, subHrs) {
    const col = document.createElement('div');
    let html  = `<div class="math-seg-title ${cssClass}">${title}</div>`;

    bList.forEach((b, idx) => {
      // Annotation for the special Flow-rule blocks
      let note = '';
      if (cssClass === 'pre'  && idx === 0)
        note = `<span style="color:var(--orange);font-size:0.7rem;margin-left:6px">★ first hour = 0.75</span>`;
      if (cssClass === 'post' && idx === 0)
        note = `<span style="color:var(--yellow);font-size:0.7rem;margin-left:6px">partial after break</span>`;

      // Pick color based on weight
      const valColor = b.weight === 0.75 ? 'orange'
                     : b.weight < 0.99   ? 'yellow'
                     : 'blue';

      html += `
        <div class="math-row">
          <span class="math-row-label">${b.label}${note}</span>
          <span class="math-row-val ${valColor}">${fmtD(b.weight, 2)} hr</span>
        </div>`;
    });

    html += `
      <div class="math-subtotal">
        <span class="math-subtotal-label">Subtotal</span>
        <span class="math-subtotal-val" style="color:var(--text-primary)">${fmtD(subHrs, 2)} hrs</span>
      </div>`;

    col.innerHTML = html;
    segEl.appendChild(col);
  }

  renderSegCol('Before Break', 'pre',  preBlocks,  preHrs);
  renderSegCol('After Break',  'post', postBlocks, postHrs);

  // Final formula line
  resEl.innerHTML = `
    <div class="eq-line">
      ${fmtD(preHrs, 2)} hrs + ${fmtD(postHrs, 2)} hrs =
      <strong style="color:var(--text-primary)">${fmtD(effHrs, 2)} effective hours</strong>
    </div>
    <div class="eq-line" style="margin-top:4px">
      ${volume.toLocaleString()} ÷ ${fmtD(effHrs, 2)} =
    </div>
    <div class="eq-answer">${fmt(rate)} pkgs / hour</div>
  `;
}

/* ── COMPUTED TOTALS HELPER ──────────────────────────────── */
function getComputedTotals() {
  let totalTarget = 0, totalActual = 0, blocksWithActual = 0;

  state.blocks.forEach((b, i) => {
    if (b.isBreak) return;
    totalTarget += b.target;
    const a = parseFloat(state.actuals[i]);
    if (!isNaN(a)) { totalActual += a; blocksWithActual++; }
  });

  const variance        = totalActual - totalTarget;
  const pct             = totalTarget > 0 ? (totalActual / totalTarget) * 100 : 0;
  const nonBreak        = state.blocks.filter(b => !b.isBreak);
  const remaining       = nonBreak.slice(blocksWithActual);
  const remainingHrs    = remaining.reduce((s, b) => s + b.weight, 0);
  const remainingVol    = state.totalVolume - totalActual;

  // Smart adjusted rate: redistributes the gap across remaining blocks
  const adjustedRate    = remainingHrs > 0 ? remainingVol / remainingHrs : 0;

  return { totalTarget, totalActual, variance, pct, remainingHrs, adjustedRate, blocksWithActual };
}

/* ── KPI CARDS ───────────────────────────────────────────── */
function updateKPIs() {
  const { totalTarget, totalActual, variance } = getComputedTotals();

  document.getElementById('kpiVolume').textContent = fmt(state.totalVolume);
  document.getElementById('kpiHours').textContent  = fmtD(state.effectiveHrs, 2) + 'h';
  document.getElementById('kpiRate').textContent   = fmt(state.requiredRate);
  document.getElementById('kpiActual').textContent = fmt(totalActual);

  // Variance card — color logic: ±3% tolerance band
  const varEl   = document.getElementById('kpiVariance');
  const varCard = document.getElementById('kpiVarianceCard');
  varEl.textContent = fmtS(variance);

  if (totalActual === 0) {
    varEl.className = 'kpi-value'; varCard.className = 'kpi-card';
  } else if (variance > totalTarget * 0.03) {
    varEl.className = 'kpi-value green'; varCard.className = 'kpi-card green';
  } else if (variance < -totalTarget * 0.03) {
    varEl.className = 'kpi-value red'; varCard.className = 'kpi-card red';
  } else {
    varEl.className = 'kpi-value yellow'; varCard.className = 'kpi-card yellow';
  }

  // Projection card — extrapolate current adjusted rate to end-of-shift
  const projEl   = document.getElementById('kpiProjection');
  const projSub  = document.getElementById('kpiProjectionSub');
  const projCard = document.getElementById('kpiProjectionCard');
  const { remainingHrs, adjustedRate, blocksWithActual } = getComputedTotals();

  if (blocksWithActual === 0) {
    projEl.textContent = '—'; projSub.textContent = 'No data yet';
    projCard.className = 'kpi-card'; projEl.className = 'kpi-value';
  } else {
    const projectedFinal = totalActual + adjustedRate * remainingHrs;
    const diff = projectedFinal - state.totalVolume;
    if (diff >= 0) {
      projEl.textContent  = '+' + fmt(diff);
      projSub.textContent = 'pkgs ahead at end';
      projCard.className  = 'kpi-card green';
      projEl.className    = 'kpi-value green';
    } else {
      projEl.textContent  = '-' + fmt(Math.abs(diff));
      projSub.textContent = 'pkgs short at end';
      projCard.className  = 'kpi-card red';
      projEl.className    = 'kpi-value red';
    }
  }
}

/* ── PROGRESS BAR ────────────────────────────────────────── */
function updateProgress() {
  const { pct } = getComputedTotals();
  const clamped = Math.min(Math.max(pct, 0), 100);
  document.getElementById('progressFill').style.width = clamped + '%';
  document.getElementById('progressPct').textContent  = clamped.toFixed(1) + '%';
  document.getElementById('pmStart').textContent = document.getElementById('shiftStart').value || '—';
  document.getElementById('pmEnd').textContent   = document.getElementById('shiftEnd').value   || '—';
}

/* ── RATE ALERT BANNER ───────────────────────────────────── */
function updateRateAlert() {
  const { adjustedRate, blocksWithActual, variance, totalTarget } = getComputedTotals();
  const alertEl = document.getElementById('rateAlert');
  const textEl  = document.getElementById('rateAlertText');
  const valEl   = document.getElementById('rateAlertValue');

  if (!state.blocks.length) return;

  const remaining = state.blocks.filter(b => !b.isBreak).slice(blocksWithActual);

  // Shift complete
  if (!remaining.length) {
    alertEl.className  = 'rate-alert green';
    textEl.textContent = 'Shift complete — final variance:';
    valEl.textContent  = fmtS(variance) + ' pkgs';
    return;
  }

  // No actuals entered yet — show the base required rate
  if (blocksWithActual === 0) {
    alertEl.className  = 'rate-alert green';
    textEl.textContent = 'Target throughput — maintain this rate:';
    valEl.textContent  = fmt(state.requiredRate) + ' pkgs/h';
    return;
  }

  // Dynamic mode — show adjusted rate with status color
  valEl.textContent = fmt(adjustedRate) + ' pkgs/h';

  if (variance > totalTarget * 0.03) {
    alertEl.className  = 'rate-alert green';
    textEl.textContent = '🟢 Ahead — adjusted remaining rate:';
  } else if (variance < -totalTarget * 0.03) {
    alertEl.className  = 'rate-alert red';
    textEl.textContent = '🔴 Behind — push rate to:';
  } else {
    alertEl.className  = 'rate-alert yellow';
    textEl.textContent = '🟡 On track — maintain rate:';
  }
}

/* ── WEIGHT PILL CSS CLASS ───────────────────────────────── */
function wpClass(w) {
  const r = parseFloat(w.toFixed(2));
  if (r === 0.75) return 'wp-075';
  if (r === 0.50) return 'wp-050';
  if (r === 0.25) return 'wp-025';
  if (r >= 0.99)  return 'wp-100';
  if (r <= 0.25)  return 'wp-025';
  if (r <= 0.50)  return 'wp-050';
  return 'wp-075';
}

/* ── RENDER FLOW TABLE ───────────────────────────────────── */
function renderTable() {
  const tbody   = document.getElementById('flowTableBody');
  const tfoot   = document.getElementById('flowTableFoot');
  tbody.innerHTML = '';

  const nowMins = getNowMins();
  let cumTarget = 0;
  let cumActual = 0;

  state.blocks.forEach((block, i) => {
    const tr = document.createElement('tr');

    // ── Break row ────────────────────────────────────────
    if (block.isBreak) {
      tr.className = 'break-row';
      tr.innerHTML = `
        <td class="time-cell">${block.label}</td>
        <td class="center"><span class="weight-pill wp-other">${fmtD(block.weight, 2)}</span></td>
        <td colspan="5" class="center">
          <span class="break-label">— BREAK ${Math.round(block.weight * 60)} min —</span>
        </td>`;
      tbody.appendChild(tr);
      return;
    }

    // ── Working block ─────────────────────────────────────
    const isNow  = nowMins >= block.startMins && nowMins < block.endMins;
    if (isNow) tr.className = 'current-block';

    const actual   = state.actuals[i] !== undefined ? state.actuals[i] : '';
    const actualN  = parseFloat(actual);
    const target   = block.target;
    const variance = !isNaN(actualN) ? actualN - target : null;

    cumTarget += target;
    if (!isNaN(actualN)) cumActual += actualN;

    // Status classification: ±3% tolerance band
    let sClass = 'neutral', sLabel = '—';
    if (!isNaN(actualN)) {
      const ratio = target > 0 ? variance / target : 0;
      if (ratio > 0.03)       { sClass = 'green';  sLabel = 'Ahead'; }
      else if (ratio < -0.03) { sClass = 'red';    sLabel = 'Behind'; }
      else                    { sClass = 'yellow'; sLabel = 'On Track'; }
    }

    const vClass = variance !== null
      ? (variance > 0 ? 'pos' : variance < 0 ? 'neg' : 'neu')
      : 'neu';

    // Running total display
    const runDisplay = !isNaN(actualN)
      ? `<span style="color:var(--green)">${fmt(cumActual)}</span>
         <span style="color:var(--text-dim);font-size:0.75rem"> / ${fmt(cumTarget)}</span>`
      : `<span style="color:var(--text-dim)">${fmt(cumTarget)}</span>`;

    tr.innerHTML = `
      <td class="time-cell">
        ${block.label}
        ${isNow ? '<span class="now-tag">NOW</span>' : ''}
      </td>
      <td class="center">
        <span class="weight-pill ${wpClass(block.weight)}">${fmtD(block.weight, 2)}</span>
      </td>
      <td class="right">${fmt(target)}</td>
      <td class="right">
        <input class="actual-input" type="number" min="0"
          value="${actual}" placeholder="—"
          onchange="onActualChange(${i}, this.value)"
          oninput="onActualChange(${i}, this.value)">
      </td>
      <td class="right variance-cell ${vClass}">${variance !== null ? fmtS(variance) : '—'}</td>
      <td class="right" style="font-size:0.82rem">${runDisplay}</td>
      <td class="center"><span class="status-dot ${sClass}">${sLabel}</span></td>`;

    tbody.appendChild(tr);
  });

  // ── Totals footer row ─────────────────────────────────
  const { totalTarget, totalActual, variance } = getComputedTotals();
  const vc = variance > 0 ? 'pos' : variance < 0 ? 'neg' : 'neu';

  tfoot.innerHTML = `
    <tr class="totals-row">
      <td><span class="totals-label">Totals</span></td>
      <td class="center" style="font-family:var(--display);font-size:0.75rem;color:var(--text-dim)">
        ${fmtD(state.effectiveHrs, 2)}h
      </td>
      <td class="right">${fmt(totalTarget)}</td>
      <td class="right">${fmt(totalActual)}</td>
      <td class="right variance-cell ${vc}">${fmtS(variance)}</td>
      <td class="right" style="font-family:var(--display);font-size:0.78rem;color:var(--text-secondary)">
        ${getComputedTotals().pct.toFixed(1)}%
      </td>
      <td></td>
    </tr>`;
}

/* ── ACTUAL INPUT HANDLER ────────────────────────────────── */
function onActualChange(index, value) {
  const v = parseFloat(value);
  if (isNaN(v) || value === '') delete state.actuals[index];
  else state.actuals[index] = Math.max(0, v);

  // Update everything except the full table (to preserve focus)
  updateKPIs();
  updateProgress();
  updateRateAlert();
  updateChart();

  // Patch just the totals footer row
  const { totalTarget, totalActual, variance } = getComputedTotals();
  const tfoot = document.getElementById('flowTableFoot');
  if (tfoot.firstChild) {
    const cells = tfoot.firstChild.querySelectorAll('td');
    const vc = variance > 0 ? 'pos' : variance < 0 ? 'neg' : 'neu';
    if (cells[2]) cells[2].textContent = fmt(totalTarget);
    if (cells[3]) cells[3].textContent = fmt(totalActual);
    if (cells[4]) {
      cells[4].textContent = fmtS(variance);
      cells[4].className = `right variance-cell ${vc}`;
    }
    if (cells[5]) cells[5].textContent = getComputedTotals().pct.toFixed(1) + '%';
  }
}

/* ── LIVE CLOCK ──────────────────────────────────────────── */
function getNowMins() {
  const n = new Date();
  return n.getHours() * 60 + n.getMinutes();
}

function tickClock() {
  const n   = new Date();
  const pad = x => String(x).padStart(2, '0');
  document.getElementById('liveClock').textContent =
    `${pad(n.getHours())}:${pad(n.getMinutes())}:${pad(n.getSeconds())}`;
}

setInterval(tickClock, 1000);
tickClock();

function updateShiftBadge(start, end) {
  document.getElementById('shiftBadge').textContent = `SHIFT ${start} — ${end}`;
}

/* ── CANVAS CHART ────────────────────────────────────────── */
function updateChart() {
  const canvas = document.getElementById('flowChart');
  const ctx    = canvas.getContext('2d');
  const dpr    = window.devicePixelRatio || 1;
  const W      = canvas.parentElement.clientWidth - 48;
  const H      = 220;

  canvas.width        = W * dpr;
  canvas.height       = H * dpr;
  canvas.style.width  = W + 'px';
  canvas.style.height = H + 'px';
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, W, H);

  if (!state.blocks.filter(b => !b.isBreak).length) return;

  // Build cumulative series
  const labels  = [];
  const tSeries = [];
  const aSeries = [];
  let cumT = 0, cumA = 0, hasA = false;

  // Starting zero point
  labels.push(minsToTime(state.blocks[0].startMins));
  tSeries.push(0);
  aSeries.push(null);

  state.blocks.forEach((b, i) => {
    if (b.isBreak) return;
    cumT += b.target;
    const an = parseFloat(state.actuals[i]);
    if (!isNaN(an)) { cumA += an; hasA = true; }
    labels.push(minsToTime(b.endMins));
    tSeries.push(cumT);
    aSeries.push(hasA ? cumA : null);
  });

  const maxV  = Math.max(...tSeries, ...aSeries.filter(v => v !== null), 1);
  const ml = 64, mr = 20, mt = 16, mb = 36;
  const pW = W - ml - mr;
  const pH = H - mt - mb;
  const xs = i => ml + (i / (labels.length - 1)) * pW;
  const ys = v => mt + pH - (v / maxV) * pH;

  // Horizontal grid lines + Y-axis labels
  ctx.strokeStyle = '#1e2d3d';
  ctx.lineWidth   = 1;
  for (let g = 0; g <= 5; g++) {
    const y = mt + (g / 5) * pH;
    ctx.beginPath(); ctx.moveTo(ml, y); ctx.lineTo(ml + pW, y); ctx.stroke();
    ctx.fillStyle = '#3d566e';
    ctx.font      = `10px 'Share Tech Mono', monospace`;
    ctx.textAlign = 'right';
    ctx.fillText(Math.round(maxV * (1 - g / 5)).toLocaleString(), ml - 6, y + 4);
  }

  // X-axis time labels
  ctx.fillStyle = '#3d566e';
  ctx.font      = `9px 'Barlow Condensed', sans-serif`;
  ctx.textAlign = 'center';
  const step = Math.ceil(labels.length / 7);
  labels.forEach((l, i) => {
    if (i % step === 0 || i === labels.length - 1)
      ctx.fillText(l, xs(i), H - mb + 16);
  });

  // Target line — amber dashed
  ctx.save();
  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = '#f5c518';
  ctx.lineWidth   = 2;
  ctx.beginPath();
  tSeries.forEach((v, i) => i === 0 ? ctx.moveTo(xs(i), ys(v)) : ctx.lineTo(xs(i), ys(v)));
  ctx.stroke();
  ctx.restore();

  // Actual line — solid green with area fill
  if (hasA) {
    ctx.save();
    ctx.strokeStyle = '#00e5a0';
    ctx.lineWidth   = 2.5;
    ctx.lineJoin    = 'round';
    ctx.beginPath();
    let started = false;
    aSeries.forEach((v, i) => {
      if (v === null) return;
      if (!started) { ctx.moveTo(xs(i), ys(v)); started = true; }
      else            ctx.lineTo(xs(i), ys(v));
    });
    ctx.stroke();

    // Area fill under actual line
    ctx.globalAlpha = 0.1;
    ctx.fillStyle   = '#00e5a0';
    ctx.beginPath();
    let lastI = -1, firstI = -1;
    aSeries.forEach((v, i) => {
      if (v === null) return;
      if (firstI === -1) { firstI = i; ctx.moveTo(xs(i), ys(v)); }
      else                ctx.lineTo(xs(i), ys(v));
      lastI = i;
    });
    if (lastI >= 0) {
      ctx.lineTo(xs(lastI), ys(0));
      ctx.lineTo(xs(firstI), ys(0));
    }
    ctx.fill();
    ctx.restore();

    // Dot markers on actual line
    ctx.fillStyle = '#00e5a0';
    aSeries.forEach((v, i) => {
      if (v === null) return;
      ctx.beginPath();
      ctx.arc(xs(i), ys(v), 3.5, 0, Math.PI * 2);
      ctx.fill();
    });
  }

  // Legend
  ctx.fillStyle = '#f5c518'; ctx.fillRect(ml, H - 8, 20, 3);
  ctx.fillStyle = '#6b8aab';
  ctx.font      = `10px 'Barlow Condensed', sans-serif`;
  ctx.textAlign = 'left';
  ctx.fillText('Target', ml + 24, H - 2);

  ctx.fillStyle = '#00e5a0'; ctx.fillRect(ml + 74, H - 8, 20, 3);
  ctx.fillText('Actual', ml + 98, H - 2);
}

window.addEventListener('resize', () => {
  if (state.blocks.length) updateChart();
});

/* ── CLEAR ACTUALS ───────────────────────────────────────── */
function clearActuals() {
  if (!confirm('Clear all actual package entries?')) return;
  state.actuals = {};
  renderTable();
  updateKPIs();
  updateProgress();
  updateRateAlert();
  updateChart();
}

/* ── RESET ALL ───────────────────────────────────────────── */
function resetAll() {
  if (!confirm('Reset everything?')) return;

  const defaults = {
    totalVolume: '33528',
    shiftStart:  '01:00',
    shiftEnd:    '09:15',
    breakStart:  '05:00',
    breakEnd:    '05:30',
  };

  Object.keys(defaults).forEach(id => {
    document.getElementById(id).value = defaults[id];
  });

  state = { blocks: [], actuals: {}, totalVolume: 33528, effectiveHrs: 0, requiredRate: 0 };

  document.getElementById('flowTableBody').innerHTML =
    '<tr><td colspan="7" style="text-align:center;padding:2rem;color:var(--text-dim);font-family:var(--display);letter-spacing:0.1em;">Press RECALCULATE to generate the flow board</td></tr>';
  document.getElementById('flowTableFoot').innerHTML = '';

  ['kpiHours','kpiRate','kpiActual','kpiVariance','kpiProjection'].forEach(id => {
    document.getElementById(id).textContent = '—';
  });

  document.getElementById('progressFill').style.width = '0%';
  document.getElementById('progressPct').textContent  = '0%';
  document.getElementById('mathSegments').innerHTML   = '';
  document.getElementById('mathResult').innerHTML     = '';

  updateChart();
  setSaveIndicator('Reset', false);
}

/* ── SAVE / LOAD (localStorage) ─────────────────────────── */
function saveData() {
  const payload = {
    config: {
      totalVolume: document.getElementById('totalVolume').value,
      shiftStart:  document.getElementById('shiftStart').value,
      shiftEnd:    document.getElementById('shiftEnd').value,
      breakStart:  document.getElementById('breakStart').value,
      breakEnd:    document.getElementById('breakEnd').value,
    },
    actuals: state.actuals,
    savedAt: new Date().toISOString(),
  };
  localStorage.setItem('flowboard_v2', JSON.stringify(payload));
  setSaveIndicator('Saved ' + new Date().toLocaleTimeString(), true);
}

function loadData() {
  const raw = localStorage.getItem('flowboard_v2');
  if (!raw) { setSaveIndicator('No saved data found', false); return; }

  try {
    const d = JSON.parse(raw);
    if (d.config) {
      document.getElementById('totalVolume').value = d.config.totalVolume;
      document.getElementById('shiftStart').value  = d.config.shiftStart;
      document.getElementById('shiftEnd').value    = d.config.shiftEnd;
      document.getElementById('breakStart').value  = d.config.breakStart;
      document.getElementById('breakEnd').value    = d.config.breakEnd;
    }
    recalculate();
    if (d.actuals) {
      state.actuals = d.actuals;
      renderTable();
      updateKPIs();
      updateProgress();
      updateRateAlert();
      updateChart();
    }
    setSaveIndicator('Loaded · ' + new Date(d.savedAt).toLocaleString(), true);
  } catch (e) {
    setSaveIndicator('Load failed', false);
  }
}

function setSaveIndicator(msg, ok) {
  const el = document.getElementById('saveIndicator');
  el.textContent = msg;
  el.className   = 'save-indicator' + (ok ? ' saved' : '');
}

// On page load — check for a previous save
window.addEventListener('DOMContentLoaded', () => {
  const raw = localStorage.getItem('flowboard_v2');
  if (raw) {
    try {
      const d = JSON.parse(raw);
      setSaveIndicator('Last save: ' + new Date(d.savedAt).toLocaleString(), false);
    } catch (_) {}
  }
});

/* ── EXPORT CSV ──────────────────────────────────────────── */
function exportCSV() {
  if (!state.blocks.length) { alert('No data to export.'); return; }

  const rows = [['Time Block', 'Weight', 'Target', 'Actual', 'Variance', 'Status']];

  state.blocks.forEach((b, i) => {
    if (b.isBreak) {
      rows.push([b.label, b.weight.toFixed(2), '—', '—', '—', 'BREAK']);
      return;
    }
    const actual  = state.actuals[i] !== undefined ? state.actuals[i] : '';
    const actualN = parseFloat(actual);
    const variance = !isNaN(actualN) ? actualN - b.target : '';
    let status = '';
    if (!isNaN(actualN)) {
      const ratio = b.target > 0 ? (actualN - b.target) / b.target : 0;
      status = ratio > 0.03 ? 'Ahead' : ratio < -0.03 ? 'Behind' : 'On Track';
    }
    rows.push([b.label, b.weight.toFixed(2), b.target, actual, variance, status]);
  });

  // Summary section
  const { totalTarget, totalActual, variance, pct } = getComputedTotals();
  rows.push([]);
  rows.push(['TOTALS', '', totalTarget, totalActual, variance, pct.toFixed(1) + '%']);
  rows.push(['Volume',          state.totalVolume]);
  rows.push(['Effective Hours', state.effectiveHrs.toFixed(2)]);
  rows.push(['Required Rate',   state.requiredRate.toFixed(1)]);

  const csv  = rows.map(r => r.map(c => `"${c}"`).join(',')).join('\n');
  const blob = new Blob([csv], { type: 'text/csv' });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href     = url;
  a.download = `flowboard_${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

/* ── INIT ────────────────────────────────────────────────── */
recalculate();
