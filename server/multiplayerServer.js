import http from 'node:http';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

const WS_MAGIC = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_FRAME_BYTES = 128 * 1024;
const MAX_PLAYERS_PER_ROOM = 4;
const SLOT_COLORS = [0x2563eb, 0xdc2626, 0x059669, 0xd97706];
const BOT_NAMES = ['Horizon #2', 'Scuderia #7', 'Apex #14', 'Veloce #21'];

function encodeWsFrame(payloadBuf, opcode = 0x1) {
  const len = payloadBuf.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeUInt32BE(0, 2);
    header.writeUInt32BE(len, 6);
  }
  return Buffer.concat([header, payloadBuf]);
}

function makeRoomCode(rooms) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let attempt = 0; attempt < 40; attempt++) {
    let code = '';
    for (let i = 0; i < 4; i++) {
      code += chars[Math.floor(Math.random() * chars.length)];
    }
    if (!rooms.has(code)) return code;
  }
  return String(Math.floor(1000 + Math.random() * 8999));
}

export function attachWebSocketServer(httpServer, { path: wsPath = '/ws' } = {}) {
  const clients = new Map();
  const rooms = new Map();
  let nextClientSeq = 1;

  function sendJson(client, obj) {
    if (!client || client.closed || client.socket.destroyed) return;
    try {
      const json = JSON.stringify(obj);
      const frame = encodeWsFrame(Buffer.from(json, 'utf8'), 0x1);
      client.socket.write(frame);
    } catch {
      // Ignore write errors on closing sockets
    }
  }

  function broadcastAllLobby(obj) {
    const json = JSON.stringify(obj);
    const frame = encodeWsFrame(Buffer.from(json, 'utf8'), 0x1);
    for (const c of clients.values()) {
      if (!c.closed && !c.socket.destroyed && !c.roomCode) {
        try { c.socket.write(frame); } catch {}
      }
    }
  }

  function broadcastRoom(room, obj, exceptClientId = null) {
    if (!room) return;
    const json = JSON.stringify(obj);
    const frame = encodeWsFrame(Buffer.from(json, 'utf8'), 0x1);
    for (const p of room.players.values()) {
      if (p.id === exceptClientId) continue;
      const c = clients.get(p.id);
      if (c && !c.closed && !c.socket.destroyed) {
        try { c.socket.write(frame); } catch {}
      }
    }
  }

  function getOpenRoomList() {
    const list = [];
    for (const room of rooms.values()) {
      if (room.players.size === 0) continue;
      const host = room.players.get(room.hostId);
      list.push({
        code: room.code,
        hostName: host?.name || 'Host',
        trackId: room.trackId,
        totalLaps: room.totalLaps,
        playerCount: room.players.size,
        maxPlayers: MAX_PLAYERS_PER_ROOM,
        status: room.status
      });
    }
    return list;
  }

  function serializeRoom(room) {
    return {
      code: room.code,
      hostId: room.hostId,
      trackId: room.trackId,
      totalLaps: room.totalLaps,
      aiFill: room.aiFill,
      status: room.status,
      players: [...room.players.values()].map((p) => ({
        id: p.id,
        name: p.name,
        carId: p.carId,
        characterId: p.characterId,
        color: p.color,
        slot: p.slot,
        ready: p.ready,
        mic: Boolean(p.mic),
        finished: p.finished,
        finishTimeMs: p.finishTimeMs
      }))
    };
  }

  function reassignSlots(room) {
    let idx = 0;
    for (const p of room.players.values()) {
      p.slot = idx;
      p.color = SLOT_COLORS[idx % SLOT_COLORS.length];
      idx++;
    }
  }

  function removeClientFromRoom(client, notifyLobby = true) {
    const code = client.roomCode;
    if (!code) return;
    client.roomCode = null;
    const room = rooms.get(code);
    if (!room) return;

    room.players.delete(client.id);
    if (room.players.size === 0) {
      rooms.delete(code);
    } else {
      if (room.hostId === client.id) {
        const nextHost = room.players.values().next().value;
        if (nextHost) room.hostId = nextHost.id;
      }
      reassignSlots(room);
      broadcastRoom(room, { type: 'player_left', playerId: client.id });
      broadcastRoom(room, { type: 'room_state', room: serializeRoom(room) });
    }
    if (notifyLobby) {
      broadcastAllLobby({ type: 'room_list', rooms: getOpenRoomList() });
    }
  }

  function handleMessage(client, rawText) {
    let msg;
    try {
      msg = JSON.parse(rawText);
    } catch {
      return;
    }
    if (!msg || typeof msg.type !== 'string') return;
    client.lastSeenAt = Date.now();

    switch (msg.type) {
      case 'ping': {
        sendJson(client, {
          type: 'pong',
          clientTs: Number(msg.clientTs) || Date.now(),
          serverTs: Date.now()
        });
        break;
      }

      case 'list_rooms': {
        sendJson(client, { type: 'room_list', rooms: getOpenRoomList() });
        break;
      }

      case 'create_room': {
        removeClientFromRoom(client, false);
        const code = makeRoomCode(rooms);
        const player = {
          id: client.id,
          name: String(msg.name || `RACER-${client.seq}`).trim().slice(0, 18) || `RACER-${client.seq}`,
          carId: String(msg.carId || 'cartoon_sports'),
          characterId: String(msg.characterId || 'racer_girl'),
          slot: 0,
          color: SLOT_COLORS[0],
          ready: true,
          mic: Boolean(msg.mic),
          finished: false,
          finishTimeMs: 0
        };
        const room = {
          code,
          hostId: client.id,
          trackId: String(msg.trackId || 'gp'),
          totalLaps: Math.max(1, Math.min(10, Number(msg.totalLaps) || 3)),
          aiFill: msg.aiFill !== undefined ? Boolean(msg.aiFill) : true,
          status: 'lobby',
          claimedLootboxes: new Set(),
          players: new Map([[client.id, player]])
        };
        rooms.set(code, room);
        client.roomCode = code;
        sendJson(client, { type: 'room_state', room: serializeRoom(room) });
        broadcastAllLobby({ type: 'room_list', rooms: getOpenRoomList() });
        break;
      }

      case 'join_room': {
        const code = String(msg.roomCode || '').trim().toUpperCase();
        const room = rooms.get(code);
        if (!room) {
          sendJson(client, { type: 'error_msg', message: `Room "${code}" not found.` });
          return;
        }
        if (room.players.size >= MAX_PLAYERS_PER_ROOM) {
          sendJson(client, { type: 'error_msg', message: `Room "${code}" is full (max ${MAX_PLAYERS_PER_ROOM}).` });
          return;
        }
        if (room.status !== 'lobby') {
          sendJson(client, { type: 'error_msg', message: `Room "${code}" race already in progress.` });
          return;
        }
        removeClientFromRoom(client, false);
        const slot = room.players.size;
        const player = {
          id: client.id,
          name: String(msg.name || `RACER-${client.seq}`).trim().slice(0, 18) || `RACER-${client.seq}`,
          carId: String(msg.carId || 'cartoon_sports'),
          characterId: String(msg.characterId || 'racer_girl'),
          slot,
          color: SLOT_COLORS[slot % SLOT_COLORS.length],
          ready: false,
          mic: Boolean(msg.mic),
          finished: false,
          finishTimeMs: 0
        };
        room.players.set(client.id, player);
        client.roomCode = code;
        broadcastRoom(room, { type: 'room_state', room: serializeRoom(room) });
        broadcastAllLobby({ type: 'room_list', rooms: getOpenRoomList() });
        break;
      }

      case 'leave_room': {
        removeClientFromRoom(client, true);
        sendJson(client, { type: 'room_left' });
        sendJson(client, { type: 'room_list', rooms: getOpenRoomList() });
        break;
      }

      case 'update_player': {
        const room = rooms.get(client.roomCode);
        const player = room?.players.get(client.id);
        if (!room || !player) return;
        if (typeof msg.name === 'string') {
          const cleaned = msg.name.trim().slice(0, 18);
          if (cleaned) player.name = cleaned;
        }
        if (typeof msg.carId === 'string') player.carId = msg.carId;
        if (typeof msg.characterId === 'string') player.characterId = msg.characterId;
        if (typeof msg.ready === 'boolean') player.ready = msg.ready;
        broadcastRoom(room, { type: 'room_state', room: serializeRoom(room) });
        break;
      }

      case 'update_room': {
        const room = rooms.get(client.roomCode);
        if (!room || room.hostId !== client.id) return;
        if (typeof msg.trackId === 'string') room.trackId = msg.trackId;
        if (msg.totalLaps !== undefined) room.totalLaps = Math.max(1, Math.min(10, Number(msg.totalLaps) || 3));
        if (msg.aiFill !== undefined) room.aiFill = Boolean(msg.aiFill);
        broadcastRoom(room, { type: 'room_state', room: serializeRoom(room) });
        broadcastAllLobby({ type: 'room_list', rooms: getOpenRoomList() });
        break;
      }

      case 'start_race': {
        const room = rooms.get(client.roomCode);
        if (!room || room.hostId !== client.id) return;
        room.status = 'countdown';
        room.claimedLootboxes.clear();
        reassignSlots(room);
        for (const p of room.players.values()) {
          p.finished = false;
          p.finishTimeMs = 0;
        }

        const bots = [];
        if (room.aiFill) {
          for (let s = room.players.size; s < MAX_PLAYERS_PER_ROOM; s++) {
            bots.push({
              id: `bot_${s}`,
              name: BOT_NAMES[s % BOT_NAMES.length],
              slot: s,
              color: SLOT_COLORS[s % SLOT_COLORS.length],
              pace: Math.max(0.92, 1.04 - s * 0.04)
            });
          }
        }

        const now = Date.now();
        const countdownStartAt = now + 260;
        broadcastRoom(room, {
          type: 'race_countdown',
          room: serializeRoom(room),
          bots,
          countdownStartAt
        });
        broadcastAllLobby({ type: 'room_list', rooms: getOpenRoomList() });
        break;
      }

      case 'return_lobby': {
        const room = rooms.get(client.roomCode);
        if (!room) return;
        if (room.hostId === client.id) {
          room.status = 'lobby';
          room.claimedLootboxes.clear();
          for (const p of room.players.values()) {
            p.finished = false;
            p.finishTimeMs = 0;
          }
          broadcastRoom(room, { type: 'room_state', room: serializeRoom(room) });
          broadcastAllLobby({ type: 'room_list', rooms: getOpenRoomList() });
        }
        break;
      }

      case 'player_state': {
        const room = rooms.get(client.roomCode);
        if (!room || !room.players.has(client.id)) return;
        if (room.status === 'countdown') room.status = 'racing';
        msg.id = client.id;
        msg.serverTs = Date.now();
        broadcastRoom(room, msg, client.id);
        break;
      }

      case 'bot_states': {
        const room = rooms.get(client.roomCode);
        if (!room || room.hostId !== client.id) return;
        broadcastRoom(room, msg, client.id);
        break;
      }

      case 'weapon_pickup': {
        const room = rooms.get(client.roomCode);
        if (!room || !room.players.has(client.id)) return;
        const zoneIdx = Number(msg.zoneIdx);
        const ownerId = msg.ownerId || client.id;
        const claimKey = typeof msg.ownerId === 'string' && msg.ownerId.startsWith('bot_')
          ? `${zoneIdx}:${msg.ownerId}`
          : String(zoneIdx);
        if (room.claimedLootboxes.has(claimKey)) return;
        room.claimedLootboxes.add(claimKey);
        broadcastRoom(room, {
          type: 'weapon_pickup',
          zoneIdx,
          ownerId,
          weaponId: msg.weaponId
        });
        break;
      }

      case 'weapon_fire': {
        const room = rooms.get(client.roomCode);
        const player = room?.players.get(client.id);
        if (!room || !player) return;
        broadcastRoom(room, {
          type: 'weapon_fire',
          ownerId: msg.ownerId || client.id,
          ownerName: msg.ownerName || player.name,
          weaponId: msg.weaponId,
          origin: msg.origin,
          dir: msg.dir,
          ownerVel: msg.ownerVel,
          targetId: msg.targetId || null
        }, client.id);
        break;
      }

      case 'weapon_hit': {
        const room = rooms.get(client.roomCode);
        const player = room?.players.get(client.id);
        if (!room || !player) return;
        broadcastRoom(room, {
          type: 'weapon_hit',
          shooterId: msg.shooterId || client.id,
          shooterName: msg.shooterName || player.name,
          targetId: msg.targetId,
          weaponId: msg.weaponId,
          dirX: Number(msg.dirX) || 0,
          dirZ: Number(msg.dirZ) || 1
        }, client.id);
        break;
      }

      case 'car_bump': {
        const room = rooms.get(client.roomCode);
        if (!room || !room.players.has(client.id)) return;
        const targetClient = clients.get(msg.targetId);
        if (targetClient && targetClient.roomCode === room.code) {
          sendJson(targetClient, {
            type: 'car_bump',
            fromId: client.id,
            nx: Number(msg.nx) || 0,
            nz: Number(msg.nz) || 0,
            impulse: Number(msg.impulse) || 0,
            hitSpeed: Number(msg.hitSpeed) || 0
          });
        }
        break;
      }

      case 'race_finish': {
        const room = rooms.get(client.roomCode);
        const player = room?.players.get(client.id);
        if (!room || !player) return;
        player.finished = true;
        player.finishTimeMs = Number(msg.finishTimeMs) || 0;
        broadcastRoom(room, {
          type: 'peer_finish',
          playerId: client.id,
          finishTimeMs: player.finishTimeMs
        }, client.id);
        broadcastRoom(room, { type: 'room_state', room: serializeRoom(room) });
        break;
      }

      case 'voice_state': {
        const room = rooms.get(client.roomCode);
        const player = room?.players.get(client.id);
        if (!room || !player) return;
        player.mic = Boolean(msg.micEnabled);
        broadcastRoom(room, {
          type: 'voice_state',
          playerId: client.id,
          micEnabled: player.mic,
          speaking: Boolean(msg.speaking)
        }, client.id);
        break;
      }

      case 'voice_signal': {
        const room = rooms.get(client.roomCode);
        if (!room || !room.players.has(client.id)) return;
        const targetClient = clients.get(msg.targetId);
        if (targetClient && targetClient.roomCode === room.code) {
          sendJson(targetClient, {
            type: 'voice_signal',
            fromId: client.id,
            desc: msg.desc || null,
            candidate: msg.candidate || null
          });
        }
        break;
      }

      default:
        break;
    }
  }

  function decodeAndDispatchFrames(client) {
    let buf = client.recvBuf;
    while (buf.length >= 2) {
      const b0 = buf[0];
      const b1 = buf[1];
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (buf.length < 4) break;
        payloadLen = buf.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (buf.length < 10) break;
        const hi = buf.readUInt32BE(2);
        const lo = buf.readUInt32BE(6);
        payloadLen = hi * 4294967296 + lo;
        offset = 10;
      }

      if (payloadLen > MAX_FRAME_BYTES) {
        client.socket.destroy();
        return;
      }

      const maskLen = masked ? 4 : 0;
      const totalLen = offset + maskLen + payloadLen;
      if (buf.length < totalLen) break;

      let payload = buf.subarray(offset + maskLen, totalLen);
      if (masked) {
        const mask = buf.subarray(offset, offset + 4);
        const unmasked = Buffer.allocUnsafe(payloadLen);
        for (let i = 0; i < payloadLen; i++) {
          unmasked[i] = payload[i] ^ mask[i & 3];
        }
        payload = unmasked;
      }

      buf = buf.subarray(totalLen);

      if (opcode === 0x8) {
        // Close frame
        try {
          client.socket.end(encodeWsFrame(Buffer.alloc(0), 0x8));
        } catch {}
        client.closed = true;
        break;
      } else if (opcode === 0x9) {
        // Ping -> Pong
        try {
          client.socket.write(encodeWsFrame(payload, 0xA));
        } catch {}
      } else if (opcode === 0xA) {
        // Pong
        client.lastSeenAt = Date.now();
      } else if (opcode === 0x1 || opcode === 0x2) {
        handleMessage(client, payload.toString('utf8'));
      }
    }
    client.recvBuf = buf;
  }

  function handleUpgrade(req, socket, head) {
    const cleanPath = (req.url || '/').split('?')[0];
    if (cleanPath !== wsPath) return;

    const upgradeHdr = String(req.headers.upgrade || '').toLowerCase();
    const key = req.headers['sec-websocket-key'];
    if (upgradeHdr !== 'websocket' || !key) {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return;
    }

    const accept = crypto
      .createHash('sha1')
      .update(key + WS_MAGIC)
      .digest('base64');

    socket.setNoDelay(true);
    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        '\r\n'
      ].join('\r\n')
    );

    const seq = nextClientSeq++;
    const id = `p_${seq}_${crypto.randomBytes(2).toString('hex')}`;
    const client = {
      id,
      seq,
      socket,
      roomCode: null,
      recvBuf: head && head.length ? Buffer.from(head) : Buffer.alloc(0),
      closed: false,
      lastSeenAt: Date.now()
    };
    clients.set(id, client);

    sendJson(client, {
      type: 'welcome',
      playerId: id,
      serverTs: Date.now(),
      rooms: getOpenRoomList()
    });

    if (client.recvBuf.length > 0) {
      decodeAndDispatchFrames(client);
    }

    socket.on('data', (chunk) => {
      if (client.closed) return;
      client.recvBuf = client.recvBuf.length ? Buffer.concat([client.recvBuf, chunk]) : chunk;
      decodeAndDispatchFrames(client);
    });

    const cleanup = () => {
      if (client.closed && !clients.has(id)) return;
      client.closed = true;
      clients.delete(id);
      removeClientFromRoom(client, true);
    };

    socket.on('close', cleanup);
    socket.on('end', cleanup);
    socket.on('error', cleanup);
  }

  httpServer.on('upgrade', handleUpgrade);

  // Heartbeat keepalive timer so stale clients are pruned cleanly
  const heartbeat = setInterval(() => {
    const now = Date.now();
    for (const c of clients.values()) {
      if (now - c.lastSeenAt > 35000) {
        c.socket.destroy();
        continue;
      }
      if (!c.closed && !c.socket.destroyed) {
        try {
          c.socket.write(encodeWsFrame(Buffer.alloc(0), 0x9));
        } catch {}
      }
    }
  }, 12000);
  if (typeof heartbeat.unref === 'function') heartbeat.unref();

  return {
    getStats: () => ({ clients: clients.size, rooms: rooms.size }),
    close: () => clearInterval(heartbeat)
  };
}

export function startStandaloneServer(port = Number(process.env.PORT || 3001)) {
  const server = http.createServer((req, res) => {
    if ((req.url || '').startsWith('/health')) {
      const stats = ws.getStats();
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*'
      });
      res.end(JSON.stringify({ ok: true, ...stats }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('Cartoon GP 3D WebSocket Multiplayer Server Running (/ws)\n');
  });

  const ws = attachWebSocketServer(server, { path: '/ws' });
  server.listen(port, '0.0.0.0', () => {
    console.log(`[CartoonGP-WS] WebSocket server listening on ws://0.0.0.0:${port}/ws`);
  });
  return { server, ws };
}

// Run standalone if invoked directly via `node server/multiplayerServer.js`
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startStandaloneServer();
}
