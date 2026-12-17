const express = require('express');
const cors = require('cors');
const net = require('net');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = 5002;
const DATA_FILE = path.join(__dirname, 'targets.json');

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const DEFAULT_TARGETS = [
  { id: '1', name: 'TrueHost Web HTTPS', type: 'http', host: 'https://truehost.co.ke', port: 443 },
  { id: '2', name: 'Dopata Pastries Web', type: 'http', host: 'https://dopatapastries.co.ke', port: 443 },
  { id: '3', name: 'Cloudflare DNS TCP', type: 'tcp', host: '1.1.1.1', port: 53 },
  { id: '4', name: 'Local DNS Sentinel (App #1)', type: 'http', host: 'http://127.0.0.1:5001/api/status', port: 5001 }
];

function loadTargets() {
  if (!fs.existsSync(DATA_FILE)) {
    saveTargets(DEFAULT_TARGETS);
  }
  return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
}

function saveTargets(targets) {
  fs.writeFileSync(DATA_FILE, JSON.stringify(targets, null, 2));
}

function checkTcp(host, port, timeout = 3000) {
  return new Promise((resolve) => {
    const start = performance.now();
    const socket = new net.Socket();
    socket.setTimeout(timeout);

    socket.on('connect', () => {
      const latency = Math.round(performance.now() - start);
      socket.destroy();
      resolve({ online: true, latency_ms: latency, detail: `TCP :${port} Open` });
    });

    socket.on('timeout', () => {
      socket.destroy();
      resolve({ online: false, latency_ms: null, detail: `Timeout after ${timeout}ms` });
    });

    socket.on('error', (err) => {
      socket.destroy();
      resolve({ online: false, latency_ms: null, detail: err.code || err.message });
    });

    socket.connect(Number(port), host);
  });
}

async function checkHttp(url, timeout = 4000) {
  const start = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);

  try {
    const res = await fetch(url, { method: 'GET', signal: controller.signal });
    clearTimeout(timer);
    const latency = Math.round(performance.now() - start);
    const online = res.status >= 200 && res.status < 500;
    return { online, latency_ms: latency, detail: `HTTP ${res.status}` };
  } catch (err) {
    clearTimeout(timer);
    return { online: false, latency_ms: null, detail: err.name === 'AbortError' ? 'HTTP Timeout' : 'Unreachable' };
  }
}

async function inspectTarget(target) {
  const probe = target.type === 'tcp'
    ? await checkTcp(target.host, target.port)
    : await checkHttp(target.host);

  return {
    ...target,
    ...probe,
    status: !probe.online ? 'down' : (probe.latency_ms > 800 ? 'degraded' : 'up'),
    checked_at: new Date().toISOString()
  };
}

app.get('/api/targets', (req, res) => {
  res.json({ targets: loadTargets() });
});

app.post('/api/targets', (req, res) => {
  const { name, type, host, port } = req.body;
  if (!name || !host) return res.status(400).json({ error: 'Name and host are required' });

  const targets = loadTargets();
  targets.push({
    id: Date.now().toString(),
    name: name.trim(),
    type: type === 'tcp' ? 'tcp' : 'http',
    host: host.trim(),
    port: Number(port) || (type === 'tcp' ? 22 : 443)
  });
  saveTargets(targets);
  res.json({ targets });
});

app.delete('/api/targets/:id', (req, res) => {
  const targets = loadTargets().filter(t => t.id !== req.params.id);
  saveTargets(targets);
  res.json({ targets });
});

app.get('/api/status', async (req, res) => {
  const targets = loadTargets();
  const results = await Promise.all(targets.map(inspectTarget));
  const onlineCount = results.filter(r => r.online).length;
  const latencies = results.filter(r => r.latency_ms !== null).map(r => r.latency_ms);
  const avgLatency = latencies.length
    ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length)
    : 0;

  res.json({
    service: 'server-port-watchdog',
    timestamp: new Date().toISOString(),
    summary: {
      total_monitored: results.length,
      online_count: onlineCount,
      offline_count: results.length - onlineCount,
      average_latency_ms: avgLatency
    },
    items: results
  });
});

app.listen(PORT, () => {
  console.log(`Server Uptime & Port Watchdog running at http://localhost:${PORT}`);
});