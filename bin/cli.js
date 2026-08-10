#!/usr/bin/env node
'use strict';

const path = require('path');
const fs = require('fs');
let chalk;
try { chalk = require('chalk'); } catch { chalk = null; }

const c = chalk
  ? chalk
  : new Proxy({}, { get: () => (s) => s }); // no-op fallback if chalk isn't installed

function fmtMB(bytes) {
  return (bytes / 1048576).toFixed(2) + 'MB';
}

function printReport(samples, analysis) {
  console.log(c.bold('\nleak-sentinel report\n'));

  if (analysis.status === 'insufficient-data') {
    console.log(c.yellow(`Not enough samples yet (${analysis.samplesNeeded} more needed). Let the process run longer.`));
    return;
  }

  const statusColor = {
    'stable': c.green,
    'suspicious-growth': c.yellow,
    'likely-leak': c.red
  }[analysis.status] || c.white;

  console.log('Status:        ' + statusColor(analysis.status.toUpperCase()));
  console.log('Duration:      ' + (analysis.durationMs / 1000).toFixed(0) + 's');
  console.log('Samples:       ' + analysis.sampleCount);
  console.log('');
  console.log('Heap used:     ' + fmtMB(analysis.heapUsed.start) + ' -> ' + fmtMB(analysis.heapUsed.end) +
    '  (' + (analysis.heapUsed.growthPerMinBytes >= 0 ? '+' : '') + fmtMB(analysis.heapUsed.growthPerMinBytes) + '/min)');
  console.log('RSS:           ' + fmtMB(analysis.rss.start) + ' -> ' + fmtMB(analysis.rss.end) +
    '  (' + (analysis.rss.growthPerMinBytes >= 0 ? '+' : '') + fmtMB(analysis.rss.growthPerMinBytes) + '/min)');

  console.log('');
  if (analysis.status === 'likely-leak') {
    console.log(c.red('⚠ Sustained heap growth detected. This looks like a real leak, not GC noise.'));
  } else if (analysis.status === 'suspicious-growth') {
    console.log(c.yellow('⚠ Heap is trending upward. Keep watching — could be a leak or just sustained load.'));
  } else {
    console.log(c.green('✓ Memory looks stable.'));
  }
  console.log('');
}

function printDiagnosis(diag) {
  const verdictColor = {
    healthy: c.green, watch: c.cyan, suspicious: c.yellow, 'likely-leak': c.red
  }[diag.leakScore.verdict] || c.white;

  console.log(c.bold('Leak-suspect score\n'));
  console.log('Score:         ' + verdictColor(diag.leakScore.score + '/100 — ' + diag.leakScore.verdict.toUpperCase()));
  if (diag.leakScore.reasons.length) {
    console.log('Reasons:');
    diag.leakScore.reasons.forEach((r) => console.log('  - ' + r));
  }

  console.log('');
  console.log(c.bold('Diagnostics breakdown\n'));

  const la = diag.listenerAnalysis;
  if (la.status !== 'insufficient-data') {
    console.log('Event listeners:  ' + la.totalListenersNow + ' total (growth: ' + la.growth + ')' + (la.warning ? c.yellow('  ⚠ ' + la.warning) : ''));
  }
  const ta = diag.timerAnalysis;
  if (ta.status !== 'insufficient-data') {
    console.log('Active intervals: ' + ta.activeIntervalsNow + ' (growth: ' + ta.intervalGrowth + ')');
  }
  const gc = diag.gcAnalysis;
  if (gc.status !== 'insufficient-data') {
    const rateStr = gc.gcPerMin !== null ? gc.gcPerMin + '/min' : 'warming up';
    console.log('GC activity:      ' + gc.gcCount + ' collections, ' + rateStr + ', avg pause ' + gc.avgPauseMs + 'ms (' + gc.status + ')');
  }
  console.log('');
}

function runCi(args) {
  const { spawn } = require('child_process');

  const dashIdx = args.indexOf('--');
  if (dashIdx === -1 || dashIdx === args.length - 1) {
    console.log(c.red('Usage: leak-sentinel ci --duration=30 --max-score=70 -- node your-app.js'));
    process.exit(2);
  }
  const ciFlags = args.slice(0, dashIdx);
  let targetCmd = args.slice(dashIdx + 1);
  // strip a leading "node"/"nodejs" since we already invoke node ourselves via process.execPath
  if (targetCmd[0] === 'node' || targetCmd[0] === 'nodejs') targetCmd = targetCmd.slice(1);

  const durationArg = ciFlags.find((a) => a.startsWith('--duration='));
  const scoreArg = ciFlags.find((a) => a.startsWith('--max-score='));
  const durationSec = durationArg ? Number(durationArg.split('=')[1]) : 30;
  const maxScore = scoreArg ? Number(scoreArg.split('=')[1]) : 70;

  const runId = Date.now();
  const saveFile = path.join(require('os').tmpdir(), `leak-sentinel-ci-${runId}.json`);
  const diagFile = saveFile.replace(/\.json$/, '') + '-diagnosis.json';
  const preloadPath = path.join(__dirname, '..', 'preload.js');

  console.log(c.bold(`\nleak-sentinel CI mode — watching for ${durationSec}s, failing build if score >= ${maxScore}\n`));

  const env = Object.assign({}, process.env, {
    LEAK_SENTINEL_FILE: saveFile,
    LEAK_SENTINEL_INTERVAL_MS: '500'
  });

  const child = spawn(process.execPath, ['-r', preloadPath, ...targetCmd], { env, stdio: 'inherit' });

  const timer = setTimeout(() => {
    child.kill('SIGTERM');
  }, durationSec * 1000);

  child.on('exit', () => {
    clearTimeout(timer);
    setTimeout(() => evaluate(), 300); // small grace period for final file flush
  });

  function evaluate() {
    if (!fs.existsSync(diagFile)) {
      console.log(c.yellow('\nNo diagnosis data was produced (process may have exited too quickly). Passing by default.'));
      process.exit(0);
    }
    const diag = JSON.parse(fs.readFileSync(diagFile, 'utf8'));
    printDiagnosis(diag);

    try { fs.unlinkSync(saveFile); fs.unlinkSync(diagFile); } catch { /* best-effort cleanup */ }

    if (diag.leakScore.score >= maxScore) {
      console.log(c.red(`\n✗ FAIL — leak score ${diag.leakScore.score} >= threshold ${maxScore}\n`));
      process.exit(1);
    }
    console.log(c.green(`\n✓ PASS — leak score ${diag.leakScore.score} < threshold ${maxScore}\n`));
    process.exit(0);
  }
}

function generateHtmlReport(samples, analysis, diag, outFile) {
  const points = samples.map((s) => ({ t: s.timestamp, heap: s.heapUsed, rss: s.rss }));
  const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>leak-sentinel report</title>
<style>
body{font-family:-apple-system,Segoe UI,Roboto,sans-serif;max-width:900px;margin:40px auto;padding:0 20px;color:#1a1a1a}
h1{font-size:22px}h2{font-size:16px;margin-top:32px;border-bottom:1px solid #eee;padding-bottom:6px}
.badge{display:inline-block;padding:4px 12px;border-radius:12px;color:#fff;font-weight:600;font-size:14px}
.healthy{background:#22863a}.watch{background:#0969da}.suspicious{background:#bf8700}.likely-leak{background:#cf222e}
table{border-collapse:collapse;width:100%;margin-top:8px}td,th{text-align:left;padding:6px 10px;border-bottom:1px solid #eee;font-size:14px}
canvas{border:1px solid #eee;border-radius:6px;margin-top:10px}
.reason{padding:4px 0;font-size:14px}
</style></head><body>
<h1>leak-sentinel report</h1>
<p>Generated ${new Date().toLocaleString()}</p>
<h2>Leak-suspect score</h2>
<p><span class="badge ${diag.leakScore.verdict}">${diag.leakScore.score}/100 — ${diag.leakScore.verdict.toUpperCase()}</span></p>
${diag.leakScore.reasons.map((r) => `<div class="reason">• ${r}</div>`).join('')}
<h2>Heap trend</h2>
<canvas id="chart" width="820" height="220"></canvas>
<h2>Diagnostics</h2>
<table>
<tr><th>Signal</th><th>Status</th></tr>
<tr><td>Heap</td><td>${analysis.status || 'n/a'}</td></tr>
<tr><td>Event listeners</td><td>${diag.listenerAnalysis?.status || 'n/a'}</td></tr>
<tr><td>Timers</td><td>${diag.timerAnalysis?.status || 'n/a'}</td></tr>
<tr><td>GC</td><td>${diag.gcAnalysis?.status || 'n/a'}</td></tr>
</table>
<script>
const points = ${JSON.stringify(points)};
const canvas = document.getElementById('chart');
const ctx = canvas.getContext('2d');
if (points.length > 1) {
  const heapVals = points.map(p => p.heap);
  const max = Math.max(...heapVals), min = Math.min(...heapVals);
  const w = canvas.width, h = canvas.height, pad = 30;
  ctx.strokeStyle = '#cf222e'; ctx.lineWidth = 2; ctx.beginPath();
  points.forEach((p, i) => {
    const x = pad + (i / (points.length - 1)) * (w - pad * 2);
    const y = h - pad - ((p.heap - min) / (max - min || 1)) * (h - pad * 2);
    i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
  });
  ctx.stroke();
  ctx.fillStyle = '#666'; ctx.font = '11px sans-serif';
  ctx.fillText((max/1048576).toFixed(1) + 'MB', 4, pad);
  ctx.fillText((min/1048576).toFixed(1) + 'MB', 4, h - pad);
} else {
  ctx.fillStyle = '#999'; ctx.fillText('Not enough samples for a chart', 20, 100);
}
</script>
</body></html>`;
  fs.writeFileSync(outFile, html);
}

function runDashboard(args) {
  const http = require('http');
  const portArg = args.find((a) => a.startsWith('--port='));
  const port = portArg ? Number(portArg.split('=')[1]) : 4959;
  const fileArg = args.find((a) => a.startsWith('--file='));
  const file = fileArg ? fileArg.split('=')[1] : path.join(process.cwd(), '.leak-sentinel-samples.json');
  const diagFile = file.replace(/\.json$/, '') + '-diagnosis.json';

  const server = http.createServer((req, res) => {
    if (req.url === '/api/data') {
      let samples = [], diag = null;
      try { samples = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* not written yet */ }
      try { diag = JSON.parse(fs.readFileSync(diagFile, 'utf8')); } catch { /* not written yet */ }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ samples, diag }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>leak-sentinel dashboard</title>
<style>
body{font-family:-apple-system,Segoe UI,Roboto,sans-serif;max-width:900px;margin:30px auto;padding:0 20px;color:#1a1a1a;background:#fafafa}
h1{font-size:20px}.badge{display:inline-block;padding:4px 12px;border-radius:12px;color:#fff;font-weight:600}
.healthy{background:#22863a}.watch{background:#0969da}.suspicious{background:#bf8700}.likely-leak{background:#cf222e}
canvas{background:#fff;border:1px solid #eee;border-radius:6px;margin-top:10px}
#status{font-size:13px;color:#888;margin-top:6px}
</style></head><body>
<h1>leak-sentinel — live dashboard</h1>
<div id="score"></div>
<canvas id="chart" width="820" height="240"></canvas>
<div id="status">refreshing every 2s...</div>
<script>
async function refresh() {
  try {
    const r = await fetch('/api/data');
    const { samples, diag } = await r.json();
    document.getElementById('status').textContent = 'last updated ' + new Date().toLocaleTimeString() + ' — ' + samples.length + ' samples';
    if (diag) {
      document.getElementById('score').innerHTML = '<span class="badge ' + diag.leakScore.verdict + '">' + diag.leakScore.score + '/100 — ' + diag.leakScore.verdict.toUpperCase() + '</span>';
    }
    const canvas = document.getElementById('chart');
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (samples.length > 1) {
      const heapVals = samples.map(s => s.heapUsed);
      const max = Math.max(...heapVals), min = Math.min(...heapVals);
      const w = canvas.width, h = canvas.height, pad = 30;
      ctx.strokeStyle = '#cf222e'; ctx.lineWidth = 2; ctx.beginPath();
      samples.forEach((s, i) => {
        const x = pad + (i / (samples.length - 1)) * (w - pad * 2);
        const y = h - pad - ((s.heapUsed - min) / (max - min || 1)) * (h - pad * 2);
        i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
      });
      ctx.stroke();
    }
  } catch (e) { console.error(e); }
}
refresh();
setInterval(refresh, 2000);
</script>
</body></html>`);
  });

  server.listen(port, () => {
    console.log(c.bold(`\nleak-sentinel dashboard running at http://localhost:${port}\n`));
    console.log('Reading from: ' + file);
    console.log('Press Ctrl+C to stop.\n');
  });
}

function main() {
  const args = process.argv.slice(2);
  const cmd = args[0];

  if (cmd === 'report') {
    const fileArg = args.find((a) => a.startsWith('--file='));
    const file = fileArg ? fileArg.split('=')[1] : path.join(process.cwd(), '.leak-sentinel-samples.json');
    const htmlArg = args.find((a) => a.startsWith('--html='));

    if (!fs.existsSync(file)) {
      console.log(c.red(`No sample file found at ${file}`));
      console.log('Run your app with leak-sentinel attached first (see README), or pass --file=<path>.');
      process.exit(1);
    }

    const samples = JSON.parse(fs.readFileSync(file, 'utf8'));
    const { Tracker } = require('../src/tracker');
    const tracker = new Tracker();
    const analysis = tracker.analyze(samples);
    printReport(samples, analysis);

    const diagFile = file.replace(/\.json$/, '') + '-diagnosis.json';
    let diag = null;
    if (fs.existsSync(diagFile)) {
      diag = JSON.parse(fs.readFileSync(diagFile, 'utf8'));
      printDiagnosis(diag);
    }

    if (htmlArg) {
      const outFile = htmlArg.split('=')[1];
      generateHtmlReport(samples, analysis, diag || { leakScore: { score: 0, verdict: 'healthy', reasons: [] } }, outFile);
      console.log(c.green(`HTML report written to ${outFile}`));
    }
    return;
  }

  if (cmd === 'ci') {
    runCi(args.slice(1));
    return;
  }

  if (cmd === 'dashboard') {
    runDashboard(args.slice(1));
    return;
  }

  console.log('leak-sentinel CLI');
  console.log('');
  console.log('Usage:');
  console.log('  leak-sentinel report [--file=path] [--html=out.html]   Print (and optionally export) a report');
  console.log('  leak-sentinel dashboard [--port=4959] [--file=path]    Live browser dashboard');
  console.log('  leak-sentinel ci --duration=30 --max-score=70 -- <cmd> Run a command, fail build on leak');
  console.log('');
}

main();
