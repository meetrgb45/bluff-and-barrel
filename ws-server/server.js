import { WebSocketServer } from 'ws';
import { createServer } from 'http';
import { getBotStatus, fillBotsForGame } from './bots.js';
import { getRelayerStatus, relayForwardRequest } from './relayer.js';
import { getLeaderboard, syncLeaderboard, syncLeaderboardGame, warmLeaderboard } from './leaderboard.js';

const PORT = process.env.PORT || 8080;

// rooms: Map<gameId, Set<ws>>
const rooms = new Map();

function notifyRoom(gameId) {
  const room = rooms.get(String(gameId));
  if (!room) return;
  const payload = JSON.stringify({ type: 'stateChanged', from: 'bot' });
  for (const peer of room) {
    if (peer.readyState === 1) peer.send(payload);
  }
}

// HTTP server for health checks + bot endpoints
const server = createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok', rooms: rooms.size, uptime: process.uptime(), bots: getBotStatus() }));
  } else if (req.url === '/bots/status' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(getBotStatus()));
  } else if (req.url === '/relay/status' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(getRelayerStatus()));
  } else if (req.url === '/relay/forward' && req.method === 'POST') {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', async () => {
      try {
        const { request, forwarder, gameId } = JSON.parse(body || '{}');
        if (!request) throw new Error('Missing request');
        const hash = await relayForwardRequest(request, forwarder);
        if (gameId !== undefined) notifyRoom(String(gameId));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, hash }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: e?.shortMessage || e?.message || 'Relay failed' }));
      }
    });
  } else if (req.url === '/bots/fill' && req.method === 'POST') {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', async () => {
      try {
        const { mode = 'basic', gameId, count = 1 } = JSON.parse(body || '{}');
        if (gameId === undefined) throw new Error('Missing gameId');
        const joined = await fillBotsForGame(mode, gameId, count, notifyRoom);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, joined }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: e?.message || 'Bot fill failed' }));
      }
    });
  } else if (req.url?.startsWith('/leaderboard') && req.method === 'GET') {
    const parsed = new URL(req.url, 'http://localhost');
    const mode = parsed.searchParams.get('mode') || 'all';
    syncLeaderboard(false).then(() => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(getLeaderboard(mode)));
    });
  } else if (req.url === '/leaderboard/sync' && req.method === 'POST') {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', async () => {
      try {
        const { mode, gameId } = JSON.parse(body || '{}');
        if (!mode || gameId === undefined) throw new Error('Missing mode or gameId');
        const indexed = await syncLeaderboardGame(mode, gameId);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, indexed }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: e?.message || 'Leaderboard sync failed' }));
      }
    });
  } else {
    res.writeHead(404);
    res.end();
  }
});

warmLeaderboard();

// Shared live price feed for Market & Barrel (polled only when WS clients are connected)
let latestPrices = {};
async function pollAndBroadcastPrices() {
  if (wss.clients.size === 0) return;
  try {
    const res = await fetch(
      'https://api.binance.com/api/v3/ticker/price?symbols=%5B%22BTCUSDT%22,%22ETHUSDT%22,%22LINKUSDT%22%5D'
    );
    if (!res.ok) return;
    const arr = await res.json();
    const next = {};
    for (const item of arr) {
      const p = parseFloat(item.price);
      if (Number.isFinite(p)) next[item.symbol] = p;
    }
    if (Object.keys(next).length === 0) return;
    latestPrices = next;
    const payload = JSON.stringify({ type: 'prices', prices: latestPrices });
    for (const client of wss.clients) {
      if (client.readyState === 1) client.send(payload);
    }
  } catch {}
}
setInterval(pollAndBroadcastPrices, 2000);

const wss = new WebSocketServer({ server });

wss.on('connection', (ws) => {
  let currentRoom = null;

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw);

      // Join a game room
      if (msg.type === 'join') {
        const roomId = String(msg.gameId);
        currentRoom = roomId;
        if (!rooms.has(roomId)) rooms.set(roomId, new Set());
        rooms.get(roomId).add(ws);
        ws.send(JSON.stringify({ type: 'joined', gameId: roomId, peers: rooms.get(roomId).size }));
        if (Object.keys(latestPrices).length > 0) {
          ws.send(JSON.stringify({ type: 'prices', prices: latestPrices }));
        } else {
          pollAndBroadcastPrices();
        }
        return;
      }

      // Broadcast "player is thinking..." status to peers in the room
      if (msg.type === 'thinking' && currentRoom && msg.address) {
        const room = rooms.get(currentRoom);
        if (!room) return;
        const payload = JSON.stringify({
          type: 'thinking',
          address: String(msg.address).toLowerCase(),
          action: msg.action ? String(msg.action) : '',
        });
        for (const peer of room) {
          if (peer !== ws && peer.readyState === 1) {
            peer.send(payload);
          }
        }
        return;
      }

      // Broadcast game event to all peers in the room
      if (msg.type === 'event' && currentRoom) {
        const room = rooms.get(currentRoom);
        if (!room) return;
        const payload = JSON.stringify({ type: 'event', data: msg.data });
        for (const peer of room) {
          if (peer !== ws && peer.readyState === 1) {
            peer.send(payload);
          }
        }
        return;
      }

      // Notify room that state changed (triggers peers to re-poll)
      if (msg.type === 'stateChanged' && currentRoom) {
        const room = rooms.get(currentRoom);
        if (!room) return;
        const payload = JSON.stringify({ type: 'stateChanged', from: msg.from });
        for (const peer of room) {
          if (peer !== ws && peer.readyState === 1) {
            peer.send(payload);
          }
        }
        return;
      }
    } catch {}
  });

  ws.on('close', () => {
    if (currentRoom && rooms.has(currentRoom)) {
      rooms.get(currentRoom).delete(ws);
      if (rooms.get(currentRoom).size === 0) rooms.delete(currentRoom);
    }
  });
});

server.listen(PORT, () => {
  console.log(`WS relay + health check running on port ${PORT}`);
  console.log(`Health: http://localhost:${PORT}/health`);
});
