import * as THREE from 'three';
import './style.css';
import { loadRaceTrack, buildOutdoorEnvironment, SURFACE } from './game/TrackLoader.js';
import { preloadCarModel, createCarInstance, setCarTextureAnisotropy } from './game/CarModel.js';
import { preloadRacerGirl, createRacerGirlInstance, isRacerGirlLoaded } from './game/RacerGirl.js';
import { TRACK_CATALOG, getTrackMeta } from './data/trackCatalog.js';
import { CAR_CATALOG, getCarMeta } from './data/carCatalog.js';
import { CHARACTER_IDS } from './data/characterCatalog.js';
import { TrackProgress } from './game/TrackProgress.js';
import { CarPhysics } from './game/CarPhysics.js';
import { AIRacer } from './game/AIRacer.js';
import { ParticleFX } from './game/Particles.js';
import { AudioEngine } from './game/AudioEngine.js';
import { CameraRig } from './game/CameraRig.js';
import { WeaponSystem } from './game/WeaponSystem.js';
import { populateMenuThumbnails } from './game/ThumbnailStudio.js';
import { HUD, formatTime } from './ui/HUD.js';
import { SocketClient, DEFAULT_LIVE_WS_URL } from './net/SocketClient.js';
import { RemoteRacer } from './game/RemoteRacer.js';
import { VoiceChat } from './net/VoiceChat.js';
import { createCarNameTag } from './game/NameTagSprite.js';

const canvas = document.getElementById('game-canvas');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.12;
renderer.shadowMap.enabled = false;
renderer.shadowMap.type = THREE.PCFShadowMap;
setCarTextureAnisotropy(renderer.capabilities.getMaxAnisotropy());

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x8bb6e2);
scene.fog = new THREE.FogExp2(0xa7c4e3, 0.00042);
scene.environment = buildOutdoorEnvironment(renderer);

const camera = new THREE.PerspectiveCamera(64, window.innerWidth / window.innerHeight, 0.14, 700);

// Pre-baked sky dome texture (single texture lookup instead of per-frame 4-octave FBM noise -> huge FPS win!)
function createSkyTexture() {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 256;
  const ctx = c.getContext('2d');
  const grad = ctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0.0, '#1b53a2');
  grad.addColorStop(0.35, '#5b90cd');
  grad.addColorStop(0.55, '#cce0f4');
  grad.addColorStop(1.0, '#8bb6e2');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 256);

  // Soft wispy clouds along upper hemisphere
  ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
  for (let i = 0; i < 48; i++) {
    const x = (Math.sin(i * 12.9898) * 0.5 + 0.5) * 512;
    const y = 32 + ((Math.cos(i * 78.233) * 0.5 + 0.5) * 86);
    const rx = 24 + (i % 5) * 14;
    const ry = 7 + (i % 3) * 4;
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const skyGeo = new THREE.SphereGeometry(620, 16, 10);
const skyMat = new THREE.MeshBasicMaterial({
  map: createSkyTexture(),
  side: THREE.BackSide,
  depthWrite: false,
  fog: false
});
const skyDome = new THREE.Mesh(skyGeo, skyMat);
scene.add(skyDome);

// Lighting (rich contrast + bright ambient bounce so grandstands/walls never look dark)
const hemiLight = new THREE.HemisphereLight(0xdcebff, 0x5c6455, 1.15);
scene.add(hemiLight);

const sunLight = new THREE.DirectionalLight(0xffe9cc, 2.5);
sunLight.castShadow = false;
sunLight.shadow.mapSize.set(1024, 1024);
sunLight.shadow.camera.near = 10;
sunLight.shadow.camera.far = 160;
const d = 38;
sunLight.shadow.camera.left = -d;
sunLight.shadow.camera.right = d;
sunLight.shadow.camera.top = d;
sunLight.shadow.camera.bottom = -d;
sunLight.shadow.bias = -0.0005;
scene.add(sunLight);
scene.add(sunLight.target);

// Game State
const initialTrackMeta = getTrackMeta('gp');
let trackProgress = new TrackProgress(initialTrackMeta.points, {
  laneSpread: initialTrackMeta.laneSpread,
  isPointToPoint: Boolean(initialTrackMeta.isPointToPoint),
  mapConfig: initialTrackMeta
});

function applyMapEnvironment(meta) {
  if (!meta || !meta.environment) return;
  const { skyColor } = meta.environment;
  if (skyColor) {
    scene.background.setHex(skyColor);
    if (scene.fog) scene.fog.color.setHex(skyColor);
  }
}
const hud = new HUD(trackProgress);
const audio = new AudioEngine();
const cameraRig = new CameraRig(camera);
const particles = new ParticleFX(scene);
const weapons = new WeaponSystem({ scene, particles, audio });

let track = null;
let playerCar = null;
let playerGirl = null;
let playerPhysics = null;
let playerNameTag = null;
let playerSlotIndex = 0;
let aiRacers = [];
const preloadedCarIds = new Set();

const config = {
  trackId: 'gp',
  carId: 'cartoon_sports',
  characterId: 'racer_girl',
  mode: 'race',
  totalLaps: 3,
  gearbox: 'auto',
  quality: 'balanced'
};

let state = 'loading'; // 'loading' | 'menu' | 'countdown' | 'racing' | 'paused' | 'finished'
let countdownTimer = 0;
let lastBeepStage = 0;

// Multiplayer state & networking
const socketClient = new SocketClient();
let netMode = 'solo'; // 'solo' | 'multi'
let isMultiplayerRace = false;
let mpCountdownStartAt = 0;
let mpRaceBots = [];
let mpStateSendAccum = 0;
let mpBotSendAccum = 0;
let mpFinishSendAccum = 0;
const remoteRacers = new Map();
let pendingMpAction = null;
let lastTelem = null;

// Timing & Lap tracking
let lap = 1;
let lapStartTime = 0;
let raceStartTime = 0;
let bestLapMs = 0;
let lastLapMs = 0;
let totalRaceTimeMs = 0;
let sectorMask = 0;
let lastProgress = 0;
let hintIndex = 0;
let crossedStartLine = false;
let finishModalShown = false;
let playerFinishParkPos = null;
let finishElapsed = 0;
let finishBurstTimer = 0;
let wasPlayerEjected = false;

// Input state
const input = {
  throttle: false,
  brake: false,
  left: false,
  right: false,
  handbrake: false,
  boost: false
};

const _footInput = { forward: false, back: false, left: false, right: false, sprint: false, jump: false };
const _idleCarInput = { throttle: false, brake: false, left: false, right: false, handbrake: false, boost: false };
const _driverWorldPos = new THREE.Vector3();

const PLAYER_REPAIR_DURATION = 5.5;
let playerRepairTimer = 0;

function tryEnterCarFromFoot() {
  if (state !== 'racing' || !playerGirl?.isNearCarDoor?.()) return false;
  if (playerRepairTimer > 0) {
    const pct = Math.round((1 - playerRepairTimer / PLAYER_REPAIR_DURATION) * 100);
    hud.showBanner(`🔧 CAR REPAIRING (${pct}%) — WAIT UNTIL 100%!`, 1.4);
    return false;
  }
  if (playerGirl.enterCarFromFoot()) {
    if (document.pointerLockElement === canvas) document.exitPointerLock?.();
    hud.setOnFootState?.({ isOnFoot: false, nearCarDoor: false, repairPct: 100, canDrive: true });
    return true;
  }
  return false;
}

function clearInputs() {
  input.throttle = false;
  input.brake = false;
  input.left = false;
  input.right = false;
  input.handbrake = false;
  input.boost = false;
}

// UI elements
const elBootScreen = document.getElementById('boot-screen');
const elBootBar = document.getElementById('boot-bar');
const elBootPct = document.getElementById('boot-pct');
const elBootLabel = document.getElementById('boot-label');
const elBootDetail = document.getElementById('boot-detail');
const elBootRetry = document.getElementById('boot-retry');
const elMenuOverlay = document.getElementById('menu-overlay');
const elLoadingBox = document.getElementById('loading-box');
const elSetupPanel = document.getElementById('setup-panel');
const elLoadingBar = document.getElementById('loading-bar');
const elLoadingPct = document.getElementById('loading-pct');
const elLoadingDetail = document.getElementById('loading-detail');
const elModalOverlay = document.getElementById('modal-overlay');
const elModalCard = document.getElementById('modal-card');
const elModalVictoryBadge = document.getElementById('modal-victory-badge');
const elModalConfetti = document.getElementById('modal-confetti');
const elModalTitle = document.getElementById('modal-title');
const elModalBody = document.getElementById('modal-body');
const elModalQualityWrap = document.getElementById('modal-quality-wrap');
const elModalQualityBadge = document.getElementById('modal-quality-badge');
const elBtnResume = document.getElementById('btn-resume');
const elBtnRestart = document.getElementById('btn-restart');
const elBtnStart = document.getElementById('btn-start');
const elBtnStartLabel = elBtnStart?.querySelector?.('.start-text') || elBtnStart;

// Multiplayer Lobby DOM
const elNetModeSwitch = document.getElementById('net-mode-switch');
const elMpLobbyCard = document.getElementById('mp-lobby-card');
const elMpStatusDot = document.getElementById('mp-status-dot');
const elMpStatusText = document.getElementById('mp-status-text');
const elMpServerUrl = document.getElementById('mp-server-url');
const elMpConnectBtn = document.getElementById('mp-connect-btn');
const elMpPlayerName = document.getElementById('mp-player-name');
const elMpPreRoom = document.getElementById('mp-pre-room');
const elMpCreateBtn = document.getElementById('mp-create-btn');
const elMpJoinCode = document.getElementById('mp-join-code');
const elMpJoinBtn = document.getElementById('mp-join-btn');
const elMpRefreshBtn = document.getElementById('mp-refresh-btn');
const elMpRoomsList = document.getElementById('mp-rooms-list');
const elMpInRoom = document.getElementById('mp-in-room');
const elMpRoomCode = document.getElementById('mp-room-code');
const elMpCopyBtn = document.getElementById('mp-copy-btn');
const elMpLeaveBtn = document.getElementById('mp-leave-btn');
const elMpPlayerCount = document.getElementById('mp-player-count');
const elMpAiFillWrap = document.getElementById('mp-aifill-wrap');
const elMpAiFillChk = document.getElementById('mp-aifill-chk');
const elMpRosterList = document.getElementById('mp-roster-list');
const elMpReadyBtn = document.getElementById('mp-ready-btn');
const elMpMicBtn = document.getElementById('mp-mic-btn');
const elMpErrorMsg = document.getElementById('mp-error-msg');
const elBtnMic = document.getElementById('btn-mic');
const elBtnMicLabel = document.getElementById('btn-mic-label');
const elBtnSpk = document.getElementById('btn-spk');
const elBtnSpkLabel = document.getElementById('btn-spk-label');

const _rosterScratch = [];
const voiceChat = new VoiceChat({
  sendSignal: (targetId, payload) => {
    if (socketClient.isConnected && socketClient.room) {
      socketClient.send('voice_signal', { targetId, ...payload });
    }
  },
  sendVoiceState: ({ micEnabled, speaking }) => {
    if (socketClient.isConnected && socketClient.room) {
      socketClient.send('voice_state', { micEnabled, speaking });
    }
  },
  onStateChange: () => {
    updateVoiceUI();
  }
});

function getDisplayPlayerName() {
  if (netMode === 'multi' || isMultiplayerRace) return getLocalPlayerName();
  return 'YOU';
}

function attachOrRefreshPlayerNameTag() {
  if (!playerCar?.root) return;
  if (!playerNameTag) {
    playerNameTag = createCarNameTag({
      name: getDisplayPlayerName(),
      slotIndex: playerSlotIndex,
      health: 1,
      isMicOn: voiceChat.micEnabled,
      isSpeaking: voiceChat.localSpeaking,
      heightOffset: 1.84
    });
  }
  if (playerNameTag.sprite.parent !== playerCar.root) {
    playerCar.root.add(playerNameTag.sprite);
  }
  updatePlayerNameTagVisual();
}

function updatePlayerNameTagVisual() {
  if (!playerNameTag) return;
  const isCockpit = cameraRig.modeIdx === 3 && state !== 'menu';
  playerNameTag.setVisible(!isCockpit);
  const hp = playerPhysics?.ejectedTimer > 0
    ? 0
    : Math.max(0, 1 - (playerPhysics?.damage || 0));
  playerNameTag.update({
    name: getDisplayPlayerName(),
    slotIndex: playerSlotIndex,
    health: hp,
    isMicOn: netMode === 'multi' && voiceChat.micEnabled,
    isSpeaking: netMode === 'multi' && voiceChat.localSpeaking
  });
}

function updateVoiceUI() {
  const showVoice = netMode === 'multi' || isMultiplayerRace;
  if (elBtnMic) {
    elBtnMic.classList.toggle('hidden', !showVoice);
    elBtnMic.classList.toggle('is-muted', !voiceChat.micEnabled);
    elBtnMic.classList.toggle('mic-on', voiceChat.micEnabled);
    elBtnMic.classList.toggle('mic-speaking', voiceChat.localSpeaking);
  }
  if (elBtnMicLabel) {
    elBtnMicLabel.textContent = voiceChat.micEnabled ? 'MIC ON [V]' : 'MIC [V]';
  }
  if (elBtnSpk) {
    elBtnSpk.classList.toggle('hidden', !showVoice);
    elBtnSpk.classList.toggle('vc-muted', voiceChat.speakerMuted);
    const spkAllBadge = elBtnSpk.querySelector('.ico-all');
    if (spkAllBadge) spkAllBadge.textContent = voiceChat.speakerMuted ? 'Off' : 'All';
  }
  if (elBtnSpkLabel) {
    elBtnSpkLabel.textContent = voiceChat.speakerMuted ? 'VC MUTED' : 'VC ON';
  }
  const elMuteBtn = document.getElementById('btn-mute');
  if (elMuteBtn) {
    elMuteBtn.classList.toggle('is-muted', Boolean(audio.muted));
  }
  if (elMpMicBtn) {
    elMpMicBtn.classList.toggle('is-on', voiceChat.micEnabled);
    elMpMicBtn.classList.toggle('is-speaking', voiceChat.localSpeaking);
    elMpMicBtn.textContent = voiceChat.micEnabled ? 'MIC ON' : 'MIC OFF';
  }
  updatePlayerNameTagVisual();
  for (const [id, r] of remoteRacers) {
    if (String(id).startsWith('bot_')) continue;
    r.setVoiceState?.({
      isMicOn: voiceChat.isPeerMicOn(id),
      isSpeaking: voiceChat.isPeerSpeaking(id)
    });
  }
  if (state === 'menu' && socketClient.room) {
    renderRoomLobby(socketClient.room);
  }
}

async function handleMicToggle() {
  if (netMode !== 'multi' && !isMultiplayerRace) {
    hud.showBanner('SWITCH TO MULTIPLAYER TO USE VOICE MIC', 2.0);
    return;
  }
  const res = await voiceChat.toggleMic();
  if (!res.ok) {
    showMpError(res.error);
    hud.showBanner(String(res.error || 'MIC UNAVAILABLE').toUpperCase(), 2.4);
  } else {
    showMpError('');
    if (state === 'racing' || state === 'countdown') {
      hud.showBanner(res.micEnabled ? 'VOICE MIC: ON' : 'VOICE MIC: MUTED', 1.4);
    }
  }
}

function buildRosterSnapshot() {
  if (config.mode !== 'race' && !isMultiplayerRace) return null;
  _rosterScratch.length = 0;

  const selfHp = playerPhysics?.ejectedTimer > 0
    ? 0
    : Math.max(0, 1 - (playerPhysics?.damage || 0));
  _rosterScratch.push({
    slot: playerSlotIndex,
    name: getDisplayPlayerName(),
    hp: selfHp,
    micOn: isMultiplayerRace && voiceChat.micEnabled,
    speaking: isMultiplayerRace && voiceChat.localSpeaking,
    isSelf: true,
    isBot: false
  });

  for (let i = 0; i < aiRacers.length; i++) {
    const ai = aiRacers[i];
    if (!ai) continue;
    const isBot = !ai.isRemote || String(ai.id).startsWith('bot_');
    const hp = ai.destroyed ? 0 : Math.max(0, 1 - (ai.damage || ai.physics?.damage || 0));
    _rosterScratch.push({
      slot: Number(ai.gridSlot ?? i) || 0,
      name: ai.name || `RACER ${i + 1}`,
      hp,
      micOn: !isBot && voiceChat.isPeerMicOn(ai.id),
      speaking: !isBot && voiceChat.isPeerSpeaking(ai.id),
      isSelf: false,
      isBot
    });
  }

  _rosterScratch.sort((a, b) => a.slot - b.slot);
  return _rosterScratch;
}

function getLocalPlayerName() {
  const raw = String(elMpPlayerName?.value || '').trim().slice(0, 18);
  if (raw) return raw;
  try {
    const saved = window.localStorage.getItem('gp_player_name');
    if (saved) return saved.slice(0, 18);
  } catch {
    // ignore storage limits
  }
  const gen = `RACER-${Math.floor(100 + Math.random() * 899)}`;
  try {
    window.localStorage.setItem('gp_player_name', gen);
  } catch {
    // ignore
  }
  return gen;
}

function showMpError(msg = '') {
  if (!elMpErrorMsg) return;
  if (!msg) {
    elMpErrorMsg.textContent = '';
    elMpErrorMsg.classList.add('hidden');
  } else {
    elMpErrorMsg.textContent = msg;
    elMpErrorMsg.classList.remove('hidden');
  }
}

function updateStartButtonState() {
  if (!elBtnStart || !elBtnStartLabel) return;
  if (elBtnRestart) {
    elBtnRestart.textContent = isMultiplayerRace
      ? socketClient.isHost
        ? 'RESTART MATCH'
        : 'BACK TO LOBBY'
      : 'RESTART RACE';
  }
  if (isSwitchingAsset) {
    elBtnStart.disabled = true;
    return;
  }
  if (netMode !== 'multi') {
    elBtnStart.disabled = false;
    elBtnStartLabel.textContent = 'START SESSION';
    return;
  }
  if (!socketClient.isConnected || !socketClient.room) {
    elBtnStart.disabled = true;
    elBtnStartLabel.textContent = 'CREATE OR JOIN ROOM';
    return;
  }
  if (socketClient.isHost) {
    elBtnStart.disabled = false;
    elBtnStartLabel.textContent = 'START MULTIPLAYER';
  } else {
    elBtnStart.disabled = false;
    elBtnStartLabel.textContent = 'WAITING FOR HOST';
  }
}

function syncSegmentedSelection(wrapId, targetVal) {
  const wrap = document.getElementById(wrapId);
  if (!wrap) return;
  const targetStr = String(targetVal);
  wrap.querySelectorAll('button').forEach((b) => {
    b.classList.toggle('active', String(b.dataset.val) === targetStr);
  });
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderMpStatus(status, extra = null) {
  if (!elMpStatusDot || !elMpStatusText) return;
  elMpStatusDot.classList.remove('connected', 'connecting', 'error');
  if (status === 'connected') {
    elMpStatusDot.classList.add('connected');
    elMpStatusText.textContent = socketClient.rttMs > 0 ? `ONLINE ${socketClient.rttMs}MS` : 'ONLINE';
  } else if (status === 'connecting') {
    elMpStatusDot.classList.add('connecting');
    elMpStatusText.textContent = extra?.waking ? 'WAKING SERVER...' : 'CONNECTING...';
  } else if (status === 'error') {
    elMpStatusDot.classList.add('error');
    elMpStatusText.textContent = 'SERVER UNREACHABLE';
  } else {
    elMpStatusText.textContent = 'OFFLINE';
  }
  updateStartButtonState();
}

function renderRoomList(rooms = []) {
  if (!elMpRoomsList) return;
  if (!socketClient.isConnected) {
    elMpRoomsList.innerHTML = '<div class="mp-empty">Connect to view active rooms...</div>';
    return;
  }
  if (!rooms.length) {
    elMpRoomsList.innerHTML = '<div class="mp-empty">No open rooms yet. Create one above.</div>';
    return;
  }
  elMpRoomsList.innerHTML = rooms
    .map((r) => {
      const meta = getTrackMeta(r.trackId);
      const trackLabel = meta?.name || r.trackId;
      return `
        <button type="button" class="mp-room-row" data-room-code="${escapeHtml(r.code)}">
          <div>
            <div class="mp-room-title">${escapeHtml(r.hostName)} — <span>${escapeHtml(r.code)}</span></div>
            <div class="mp-room-meta">${escapeHtml(trackLabel)} | ${r.totalLaps} Laps</div>
          </div>
          <span class="mp-room-slots">${r.playerCount}/${r.maxPlayers} JOIN</span>
        </button>
      `;
    })
    .join('');
}

function renderRoomLobby(room) {
  if (!elMpPreRoom || !elMpInRoom) return;
  if (!room) {
    elMpPreRoom.classList.remove('hidden');
    elMpInRoom.classList.add('hidden');
    updateStartButtonState();
    return;
  }
  elMpPreRoom.classList.add('hidden');
  elMpInRoom.classList.remove('hidden');
  if (elMpRoomCode) elMpRoomCode.textContent = room.code;
  if (elMpPlayerCount) elMpPlayerCount.textContent = String(room.players?.length || 1);

  const isHost = socketClient.isHost;
  if (elMpAiFillWrap) {
    elMpAiFillWrap.classList.toggle('is-disabled', !isHost);
  }
  if (elMpAiFillChk) {
    elMpAiFillChk.checked = Boolean(room.aiFill);
    elMpAiFillChk.disabled = !isHost;
  }

  const me = room.players?.find((p) => p.id === socketClient.playerId);
  if (elMpReadyBtn) {
    elMpReadyBtn.classList.toggle('hidden', isHost);
    elMpReadyBtn.classList.toggle('is-ready', Boolean(me?.ready));
    elMpReadyBtn.textContent = me?.ready ? 'READY CHECKED' : 'READY TO RACE';
  }

  if (elMpRosterList && Array.isArray(room.players)) {
    elMpRosterList.innerHTML = room.players
      .map((p) => {
        const colHex = '#' + new THREE.Color(p.color ?? 0x38bdf8).getHexString();
        const isMe = p.id === socketClient.playerId;
        const isRoomHost = p.id === room.hostId;
        const carLabel = getCarMeta(p.carId)?.name || p.carId;
        const micActive = isMe ? voiceChat.micEnabled : voiceChat.isPeerMicOn(p.id);
        const micTag = micActive ? '<span class="mp-badge mp-badge-ready">MIC</span> ' : '';
        const statusTag = isRoomHost
          ? '<span class="mp-badge mp-badge-host">HOST</span>'
          : p.ready
            ? '<span class="mp-badge mp-badge-ready">READY</span>'
            : '<span class="mp-badge">WAIT</span>';
        return `
          <div class="mp-roster-row${isMe ? ' is-me' : ''}">
            <span class="mp-color-dot" style="background:${colHex}"></span>
            <div class="mp-roster-info">
              <div class="mp-roster-name">${escapeHtml(p.name)}${isMe ? ' (YOU)' : ''}</div>
              <div class="mp-roster-car">${escapeHtml(carLabel)}</div>
            </div>
            ${micTag}${statusTag}
          </div>
        `;
      })
      .join('');
  }
  updateStartButtonState();
}

function sendLocalPlayerAppearance() {
  if (netMode !== 'multi' || !socketClient.isConnected || !socketClient.room) return;
  socketClient.send('update_player', {
    name: getLocalPlayerName(),
    carId: config.carId,
    characterId: config.characterId
  });
}

function setNetMode(nextMode) {
  netMode = nextMode === 'multi' ? 'multi' : 'solo';
  if (elNetModeSwitch) {
    elNetModeSwitch.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('active', b.dataset.val === netMode);
    });
  }
  if (netMode === 'multi') {
    config.mode = 'race';
    syncSegmentedSelection('mode-select', 'race');
    document.getElementById('laps-group').style.display = 'block';
    elMpLobbyCard?.classList.remove('hidden');
    if (elMpServerUrl && !elMpServerUrl.value.trim()) {
      elMpServerUrl.value = socketClient.url;
    }
    if (socketClient.status === 'disconnected' || socketClient.status === 'error') {
      const typed = elMpServerUrl?.value?.trim();
      socketClient.connect(typed && typed !== socketClient.url ? typed : null);
    } else if (socketClient.isConnected) {
      socketClient.send('list_rooms');
    }
  } else {
    isMultiplayerRace = false;
    pendingMpAction = null;
    elMpLobbyCard?.classList.add('hidden');
    showMpError('');
    voiceChat.disposeAll();
    if (socketClient.room) {
      socketClient.send('leave_room');
    }
  }
  renderRoomLobby(socketClient.room);
  updateVoiceUI();
  updateStartButtonState();
  if (state === 'menu' && playerPhysics) {
    setupGridAndCars();
  }
}
const elDrivePrompt = document.getElementById('drive-prompt');
if (elDrivePrompt) {
  elDrivePrompt.addEventListener('click', (e) => {
    e.stopPropagation();
    tryEnterCarFromFoot();
  });
}
let isSwitchingAsset = false;

const compiledAssetKeys = new Set();

async function switchTrack(trackId) {
  if (isSwitchingAsset) return;
  isSwitchingAsset = true;
  elBtnStart.disabled = true;
  elBtnStartLabel.textContent = 'LOADING MAP…';
  try {
    const meta = getTrackMeta(trackId);
    if (track && track.root) scene.remove(track.root);
    const nextTrack = await loadRaceTrack(scene, renderer, meta, null, true);
    track = nextTrack;
    trackProgress = nextTrack.progress || new TrackProgress(meta.points, {
      laneSpread: meta.laneSpread,
      isPointToPoint: Boolean(meta.isPointToPoint),
      mapConfig: meta
    });
    applyMapEnvironment(meta);
    hud.setTrackProgress(trackProgress, meta.tag);
    const badgeEl = document.querySelector('#menu-overlay .badge.accent');
    if (badgeEl) badgeEl.innerHTML = `<img class="badge-flag-img" src="/ui-flag-icon.png" alt="" /> ${meta.tag}`;
    if (playerPhysics) playerPhysics.setTrack(track, trackProgress);
    setupGridAndCars();
    const key = `track:${meta.id}`;
    if (!compiledAssetKeys.has(key)) {
      compiledAssetKeys.add(key);
      renderer.compileAsync?.(scene, camera)?.catch?.(() => { });
    }
  } catch (err) {
    console.error('Map switch failed:', err);
  } finally {
    isSwitchingAsset = false;
    updateStartButtonState();
  }
}

async function switchCar(carId) {
  if (isSwitchingAsset) return;
  isSwitchingAsset = true;
  elBtnStart.disabled = true;
  elBtnStartLabel.textContent = 'LOADING CAR…';
  try {
    await preloadCarModel(carId);
    preloadedCarIds.add(carId);
    if (playerGirl) playerGirl.destroy();
    if (playerCar && playerCar.root) scene.remove(playerCar.root);
    playerCar = createCarInstance({ carId, isPlayer: true });
    scene.add(playerCar.root);
    playerGirl = createRacerGirlInstance({ carModel: playerCar, characterId: config.characterId, isPlayer: true });
    playerGirl?.setCockpitHidden?.(cameraRig.modeIdx === 3 && state !== 'menu');
    audio.setCarProfile(carId);
    cameraRig.setCockpitConfig(getCarMeta(carId).cockpit);
    playerCar.setCockpitView?.(cameraRig.modeIdx === 3 && state !== 'menu');
    if (playerPhysics) {
      playerPhysics.setCarProfile(getCarMeta(carId).physics);
      playerPhysics.setCarDimensions(playerCar.halfW, playerCar.halfL);
      playerCar.root.position.copy(playerPhysics.position);
      playerCar.root.rotation.set(0, playerPhysics.yaw, 0);
    }
    attachOrRefreshPlayerNameTag();
    if (netMode === 'multi' && socketClient.room) {
      sendLocalPlayerAppearance();
    }
    const key = `car:${carId}`;
    if (!compiledAssetKeys.has(key)) {
      compiledAssetKeys.add(key);
      renderer.compileAsync?.(scene, camera)?.catch?.(() => { });
    }
  } catch (err) {
    console.error('Car switch failed:', err);
  } finally {
    isSwitchingAsset = false;
    updateStartButtonState();
  }
}

async function switchCharacter(characterId) {
  if (isSwitchingAsset) return;
  isSwitchingAsset = true;
  elBtnStart.disabled = true;
  elBtnStartLabel.textContent = 'LOADING DRIVER…';
  try {
    await preloadRacerGirl(characterId);
    if (playerGirl) playerGirl.destroy();
    playerGirl = createRacerGirlInstance({ carModel: playerCar, characterId, isPlayer: true });
    playerGirl?.setCockpitHidden?.(cameraRig.modeIdx === 3 && state !== 'menu');
    playerGirl?.setState({ dt: 0.016, mode: 'outside', walkProgress: 0, steerAngle: 0 });
    if (netMode === 'multi' && socketClient.room) {
      sendLocalPlayerAppearance();
    }
    const key = `char:${characterId}`;
    if (!compiledAssetKeys.has(key)) {
      compiledAssetKeys.add(key);
      renderer.compileAsync?.(scene, camera)?.catch?.(() => { });
    }
  } catch (err) {
    console.error('Character switch failed:', err);
  } finally {
    isSwitchingAsset = false;
    updateStartButtonState();
  }
}

const UI_CONFETTI_COLORS = ['#facc15', '#22d3ee', '#f97316', '#4ade80', '#f43f5e', '#a855f7'];

function spawnModalConfetti(count = 44) {
  elModalConfetti.innerHTML = '';
  for (let i = 0; i < count; i++) {
    const piece = document.createElement('span');
    piece.className = 'confetti-piece';
    piece.style.left = `${(Math.random() * 100).toFixed(1)}%`;
    piece.style.background = UI_CONFETTI_COLORS[i % UI_CONFETTI_COLORS.length];
    piece.style.setProperty('--dur', `${(2.6 + Math.random() * 1.9).toFixed(2)}s`);
    piece.style.setProperty('--delay', `${(Math.random() * 1.4).toFixed(2)}s`);
    piece.style.setProperty('--drift', `${((Math.random() - 0.5) * 140).toFixed(0)}px`);
    elModalConfetti.appendChild(piece);
  }
  elModalConfetti.classList.remove('hidden');
}

function clearCelebrationUI() {
  elModalConfetti.classList.add('hidden');
  elModalConfetti.innerHTML = '';
  elModalVictoryBadge.classList.add('hidden');
  elModalVictoryBadge.className = 'victory-badge hidden';
  elModalCard.classList.remove('win-pop', 'tier-gold');
  particles.clearCelebration();
  particles.clearDebris?.();
}

function bindSegmented(id, key, parseVal = (v) => v) {
  const wrap = document.getElementById(id);
  wrap.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn || isSwitchingAsset) return;
    const nextVal = parseVal(btn.dataset.val);

    if (netMode === 'multi' && socketClient.room && (key === 'trackId' || key === 'totalLaps') && !socketClient.isHost) {
      showMpError('Only the room host can change map or race distance.');
      return;
    }
    if (netMode === 'multi' && key === 'mode' && nextVal !== 'race') {
      showMpError('Online multiplayer runs in GP Race mode.');
      return;
    }

    wrap.querySelectorAll('button').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    config[key] = nextVal;
    if (key === 'mode') {
      document.getElementById('laps-group').style.display = config.mode === 'race' ? 'block' : 'none';
    } else if (key === 'quality') {
      setQuality(nextVal);
    } else if (key === 'trackId') {
      if (netMode === 'multi' && socketClient.room && socketClient.isHost) {
        socketClient.send('update_room', { trackId: config.trackId });
      }
      switchTrack(config.trackId);
    } else if (key === 'carId') {
      switchCar(config.carId);
    } else if (key === 'characterId') {
      switchCharacter(config.characterId);
    } else if (key === 'totalLaps') {
      if (netMode === 'multi' && socketClient.room && socketClient.isHost) {
        socketClient.send('update_room', { totalLaps: config.totalLaps });
      }
    }
  });
}

const QUALITY_BADGE_LABELS = {
  high: 'SHADOWS ON',
  balanced: 'BALANCED',
  fast: 'MAX FPS'
};

/**
 * Synchronize Graphics Quality controls across both Home Settings and Pause Modal.
 * @param {'high'|'balanced'|'fast'} qualityVal
 */
function updateQualityControlUI(qualityVal) {
  syncSegmentedSelection('quality-select', qualityVal);
  syncSegmentedSelection('modal-quality-select', qualityVal);
  if (elModalQualityBadge) {
    elModalQualityBadge.textContent = QUALITY_BADGE_LABELS[qualityVal] || 'BALANCED';
  }
}

/**
 * Apply render quality across Settings & Pause controls and redraw when paused.
 * @param {'high'|'balanced'|'fast'} nextQuality
 */
function setQuality(nextQuality) {
  const valid = QUALITY_BADGE_LABELS[nextQuality] ? nextQuality : 'balanced';
  config.quality = valid;
  updateQualityControlUI(valid);
  applyQuality();
  if (state === 'paused' && playerCar) {
    renderer.render(scene, camera);
  }
}

function applyQuality() {
  const dpr = window.devicePixelRatio || 1;
  if (config.quality === 'high') {
    renderer.setPixelRatio(Math.min(dpr, 1.5));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.needsUpdate = true;
    sunLight.castShadow = true;
    camera.far = 850;
  } else if (config.quality === 'balanced') {
    renderer.setPixelRatio(Math.min(dpr, 1.25));
    renderer.shadowMap.enabled = false;
    sunLight.castShadow = false;
    camera.far = 680;
  } else {
    renderer.setPixelRatio(Math.min(dpr, 0.9));
    renderer.shadowMap.enabled = false;
    sunLight.castShadow = false;
    camera.far = 520;
  }
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
}

bindSegmented('track-select', 'trackId');
bindSegmented('car-select', 'carId');
bindSegmented('character-select', 'characterId');
bindSegmented('mode-select', 'mode');
bindSegmented('laps-select', 'totalLaps', Number);
bindSegmented('gearbox-select', 'gearbox');
bindSegmented('quality-select', 'quality');
bindSegmented('modal-quality-select', 'quality');

const bindCarouselArrows = (wrapId, prevId, nextId, stepPx = 150) => {
  const wrap = document.getElementById(wrapId);
  const pBtn = document.getElementById(prevId);
  const nBtn = document.getElementById(nextId);
  if (wrap && pBtn) pBtn.addEventListener('click', () => wrap.scrollBy({ left: -stepPx, behavior: 'smooth' }));
  if (wrap && nBtn) nBtn.addEventListener('click', () => wrap.scrollBy({ left: stepPx, behavior: 'smooth' }));
};
bindCarouselArrows('track-select', 'track-prev', 'track-next', 155);
bindCarouselArrows('car-select', 'car-prev', 'car-next', 165);
const elMenuGearBtn = document.getElementById('menu-gear-btn');
const elSettingsModal = document.getElementById('settings-modal');
const elSettingsCloseBtn = document.getElementById('settings-close-btn');
const elSettingsDoneBtn = document.getElementById('settings-done-btn');
const elSettingsAudioBtn = document.getElementById('settings-audio-btn');

const openSettingsModal = () => elSettingsModal?.classList.remove('hidden');
const closeSettingsModal = () => elSettingsModal?.classList.add('hidden');

if (elMenuGearBtn) {
  elMenuGearBtn.addEventListener('click', openSettingsModal);
}
if (elSettingsCloseBtn) {
  elSettingsCloseBtn.addEventListener('click', closeSettingsModal);
}
if (elSettingsDoneBtn) {
  elSettingsDoneBtn.addEventListener('click', closeSettingsModal);
}
if (elSettingsModal) {
  elSettingsModal.addEventListener('click', (e) => {
    if (e.target === elSettingsModal) closeSettingsModal();
  });
}
if (elSettingsAudioBtn) {
  elSettingsAudioBtn.addEventListener('click', () => {
    audio.init();
    const muted = audio.toggleMute();
    hud.setMuted(muted);
    elSettingsAudioBtn.textContent = muted ? 'Sound Effects: OFF' : 'Sound Effects: ON';
  });
}
setQuality(config.quality);

// Touch detection
if ('ontouchstart' in window || navigator.maxTouchPoints > 0) {
  document.getElementById('touch-controls').classList.remove('hidden');
  const bindTouch = (id, key) => {
    const el = document.getElementById(id);
    el.addEventListener('touchstart', (e) => {
      e.preventDefault();
      input[key] = true;
    });
    el.addEventListener('touchend', (e) => {
      e.preventDefault();
      input[key] = false;
    });
  };
  bindTouch('t-left', 'left');
  bindTouch('t-right', 'right');
  bindTouch('t-gas', 'throttle');
  bindTouch('t-brake', 'brake');
  const fireTouchEl = document.getElementById('t-fire');
  if (fireTouchEl) {
    fireTouchEl.addEventListener('touchstart', (e) => {
      e.preventDefault();
      tryFireWeapon();
    });
  }
}

let pendingWeaponFire = false;
function tryFireWeapon() {
  if (state !== 'racing' || !playerCar || !playerPhysics) return;
  if (playerGirl?.isOnFoot?.()) return;
  pendingWeaponFire = true;
}

canvas.addEventListener('pointerdown', (e) => {
  if (state !== 'racing') return;
  if (e.button === 0) tryFireWeapon();
});

// Keyboard listeners
window.addEventListener('keydown', (e) => {
  const activeTag = document.activeElement?.tagName;
  if (activeTag === 'INPUT' || activeTag === 'TEXTAREA') {
    if (e.code === 'Escape') document.activeElement.blur();
    return;
  }
  if (e.repeat) return;
  switch (e.code) {
    case 'KeyW':
    case 'ArrowUp':
      input.throttle = true;
      break;
    case 'KeyS':
    case 'ArrowDown':
      input.brake = true;
      break;
    case 'KeyA':
    case 'ArrowLeft':
      input.left = true;
      break;
    case 'KeyD':
    case 'ArrowRight':
      input.right = true;
      break;
    case 'Space':
      input.handbrake = true;
      break;
    case 'ShiftLeft':
    case 'ShiftRight':
      input.boost = true;
      if (playerCar && (state === 'racing' || state === 'countdown') && !playerGirl?.isEjected?.()) {
        playerCar.triggerBackfire(0.28);
      }
      break;
    case 'KeyE':
      if (state === 'racing' && playerGirl?.isOnFoot?.()) {
        tryEnterCarFromFoot();
      } else if (playerPhysics && state === 'racing' && !playerGirl?.isEjected?.()) {
        playerPhysics.shiftUp();
      }
      break;
    case 'KeyQ':
      if (playerPhysics && state === 'racing' && !playerGirl?.isEjected?.()) playerPhysics.shiftDown();
      break;
    case 'KeyF':
      tryFireWeapon();
      break;
    case 'Enter':
      if (state === 'racing' && playerGirl?.isOnFoot?.()) {
        tryEnterCarFromFoot();
      }
      break;
    case 'KeyC':
      if (state === 'racing' || state === 'countdown') {
        const modeName = cameraRig.cycleMode();
        const isCockpit = cameraRig.modeIdx === 3;
        playerCar?.setCockpitView?.(isCockpit);
        playerGirl?.setCockpitHidden?.(isCockpit);
        hud.showBanner(`CAMERA: ${modeName.toUpperCase()}`, 1.4);
      }
      break;
    case 'KeyM':
      {
        const muted = audio.toggleMute();
        hud.setMuted?.(muted);
        hud.showBanner(muted ? 'AUDIO MUTED' : 'AUDIO UNMUTED', 1.2);
      }
      break;
    case 'KeyV':
      if (netMode === 'multi' || isMultiplayerRace) {
        handleMicToggle();
      }
      break;
    case 'Escape':
      if (state === 'racing' || state === 'countdown') pauseGame();
      else if (state === 'paused') resumeGame();
      break;
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    audio.setActive(false);
  } else if (state === 'racing' || state === 'countdown') {
    audio.setActive(true);
  }
});

window.addEventListener('blur', () => {
  if (state !== 'racing') audio.setActive(false);
});

window.addEventListener('keyup', (e) => {
  switch (e.code) {
    case 'KeyW':
    case 'ArrowUp':
      input.throttle = false;
      break;
    case 'KeyS':
    case 'ArrowDown':
      input.brake = false;
      break;
    case 'KeyA':
    case 'ArrowLeft':
      input.left = false;
      break;
    case 'KeyD':
    case 'ArrowRight':
      input.right = false;
      break;
    case 'Space':
      input.handbrake = false;
      break;
    case 'ShiftLeft':
    case 'ShiftRight':
      input.boost = false;
      break;
  }
});

// HUD buttons
document.getElementById('btn-cam').addEventListener('click', () => {
  const modeName = cameraRig.cycleMode();
  playerCar?.setCockpitView?.(cameraRig.modeIdx === 3 && state !== 'menu');
  hud.showBanner(`CAMERA: ${modeName.toUpperCase()}`, 1.4);
});
document.getElementById('btn-mute').addEventListener('click', () => {
  const muted = audio.toggleMute();
  hud.setMuted?.(muted);
  hud.showBanner(muted ? 'AUDIO MUTED' : 'AUDIO UNMUTED', 1.2);
});
elBtnMic?.addEventListener('click', handleMicToggle);
elMpMicBtn?.addEventListener('click', handleMicToggle);
elBtnSpk?.addEventListener('click', () => {
  const muted = voiceChat.toggleSpeakerMute();
  hud.showBanner(muted ? 'VOICE CHAT MUTED' : 'VOICE CHAT UNMUTED', 1.4);
});
document.getElementById('btn-pause').addEventListener('click', () => {
  if (state === 'racing' || state === 'countdown') pauseGame();
});

document.getElementById('btn-start').addEventListener('click', () => {
  if (isSwitchingAsset) return;
  if (netMode === 'multi') {
    showMpError('');
    if (!socketClient.isConnected || !socketClient.room) {
      showMpError('Create a room or join an existing room first.');
      return;
    }
    if (!socketClient.isHost) {
      const me = socketClient.room.players?.find((p) => p.id === socketClient.playerId);
      socketClient.send('update_player', { ready: !me?.ready });
      return;
    }
    if (elBtnStartLabel) elBtnStartLabel.textContent = 'STARTING RACE...';
    socketClient.send('start_race');
    return;
  }
  isMultiplayerRace = false;
  startSession();
});
elBtnResume.addEventListener('click', resumeGame);
document.getElementById('btn-restart').addEventListener('click', () => {
  if (isMultiplayerRace) {
    if (socketClient.isHost && socketClient.isConnected && socketClient.room) {
      socketClient.send('start_race');
    } else {
      audio.setActive(false);
      clearInputs();
      clearCelebrationUI();
      elModalOverlay.classList.add('hidden');
      hud.setStartLights?.(0, false, false);
      hud.hide();
      elMenuOverlay.classList.remove('hidden');
      isMultiplayerRace = false;
      state = 'menu';
      playerCar?.setCockpitView?.(false);
      playerGirl?.setCockpitHidden?.(false);
      setupGridAndCars();
      updateStartButtonState();
    }
    return;
  }
  elModalOverlay.classList.add('hidden');
  startSession();
});
document.getElementById('btn-mainmenu').addEventListener('click', () => {
  audio.setActive(false);
  clearInputs();
  clearCelebrationUI();
  elModalOverlay.classList.add('hidden');
  hud.setStartLights?.(0, false, false);
  hud.hide();
  if (isMultiplayerRace) {
    const othersStillRacing = Boolean(
      socketClient.room?.players?.some((p) => p.id !== socketClient.playerId && !p.finished)
    );
    if (socketClient.isHost && state === 'finished' && !othersStillRacing && socketClient.isConnected && socketClient.room) {
      socketClient.send('return_lobby');
    } else if (socketClient.isConnected && socketClient.room) {
      socketClient.send('leave_room');
    }
    isMultiplayerRace = false;
  }
  elMenuOverlay.classList.remove('hidden');
  state = 'menu';
  playerCar?.setCockpitView?.(false);
  playerGirl?.setCockpitHidden?.(false);
  setupGridAndCars();
  updateStartButtonState();
});

// Wire Multiplayer Mode & Lobby Card
if (elNetModeSwitch) {
  elNetModeSwitch.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    setNetMode(btn.dataset.val);
  });
}

if (elMpConnectBtn) {
  elMpConnectBtn.addEventListener('click', () => {
    showMpError('');
    const nextUrl = elMpServerUrl?.value?.trim();
    if (!nextUrl) {
      showMpError('Enter a WebSocket server URL (e.g. wss://kartrace-backend.onrender.com/ws).');
      return;
    }
    socketClient.connect(nextUrl);
    if (elMpServerUrl) elMpServerUrl.value = socketClient.url;
  });
}
if (elMpServerUrl) {
  elMpServerUrl.addEventListener('keydown', (e) => {
    if (e.code === 'Enter') elMpConnectBtn?.click();
  });
}

if (elMpPlayerName) {
  const pushNameUpdate = () => {
    const val = elMpPlayerName.value.trim().slice(0, 18);
    if (val) {
      try {
        window.localStorage.setItem('gp_player_name', val);
      } catch {
        // ignore
      }
      if (socketClient.room) socketClient.send('update_player', { name: val });
    }
  };
  elMpPlayerName.addEventListener('change', pushNameUpdate);
  elMpPlayerName.addEventListener('blur', pushNameUpdate);
}

function triggerCreateRoom() {
  showMpError('');
  if (!socketClient.isConnected) {
    pendingMpAction = { type: 'create' };
    const typed = elMpServerUrl?.value?.trim();
    socketClient.connect(typed && typed !== socketClient.url ? typed : null);
    return;
  }
  socketClient.send('create_room', {
    name: getLocalPlayerName(),
    carId: config.carId,
    characterId: config.characterId,
    trackId: config.trackId,
    totalLaps: config.totalLaps,
    aiFill: Boolean(elMpAiFillChk?.checked ?? true),
    mic: voiceChat.micEnabled
  });
}

function triggerJoinRoom(rawCode) {
  showMpError('');
  const code = String(rawCode || '').trim().toUpperCase();
  if (!code) {
    showMpError('Enter a 4-letter room code.');
    return;
  }
  if (!socketClient.isConnected) {
    pendingMpAction = { type: 'join', code };
    const typed = elMpServerUrl?.value?.trim();
    socketClient.connect(typed && typed !== socketClient.url ? typed : null);
    return;
  }
  socketClient.send('join_room', {
    roomCode: code,
    name: getLocalPlayerName(),
    carId: config.carId,
    characterId: config.characterId,
    mic: voiceChat.micEnabled
  });
}

elMpCreateBtn?.addEventListener('click', triggerCreateRoom);
elMpJoinBtn?.addEventListener('click', () => triggerJoinRoom(elMpJoinCode?.value));
elMpJoinCode?.addEventListener('keydown', (e) => {
  if (e.code === 'Enter') triggerJoinRoom(elMpJoinCode.value);
});
elMpRefreshBtn?.addEventListener('click', () => {
  showMpError('');
  if (!socketClient.isConnected) {
    const typed = elMpServerUrl?.value?.trim();
    socketClient.connect(typed && typed !== socketClient.url ? typed : null);
  } else {
    socketClient.send('list_rooms');
  }
});
elMpRoomsList?.addEventListener('click', (e) => {
  const row = e.target.closest('.mp-room-row');
  if (!row) return;
  triggerJoinRoom(row.dataset.roomCode);
});
elMpLeaveBtn?.addEventListener('click', () => {
  showMpError('');
  socketClient.send('leave_room');
});
elMpAiFillChk?.addEventListener('change', () => {
  if (socketClient.isHost && socketClient.room) {
    socketClient.send('update_room', { aiFill: Boolean(elMpAiFillChk.checked) });
  }
});
elMpReadyBtn?.addEventListener('click', () => {
  const me = socketClient.room?.players?.find((p) => p.id === socketClient.playerId);
  socketClient.send('update_player', { ready: !me?.ready });
});
elMpCopyBtn?.addEventListener('click', async () => {
  const code = socketClient.room?.code;
  if (!code) return;
  const inviteUrl = new URL(window.location.href);
  inviteUrl.searchParams.set('room', code);
  if (socketClient.url && socketClient.url !== DEFAULT_LIVE_WS_URL) {
    inviteUrl.searchParams.set('ws', socketClient.url);
  }
  try {
    await navigator.clipboard.writeText(inviteUrl.toString());
    const prev = elMpCopyBtn.textContent;
    elMpCopyBtn.textContent = 'COPIED!';
    setTimeout(() => {
      if (elMpCopyBtn) elMpCopyBtn.textContent = prev || 'COPY LINK';
    }, 1600);
  } catch {
    showMpError(`Invite code: ${code}`);
  }
});

// Socket Event Subscriptions
socketClient.on('status', ({ status, waking }) => {
  renderMpStatus(status, { waking });
  if (status !== 'connected') {
    renderRoomList([]);
    renderRoomLobby(null);
  }
});

socketClient.on('welcome', () => {
  renderMpStatus('connected');
  voiceChat.setLocalPlayerId(socketClient.playerId);
  if (pendingMpAction) {
    const act = pendingMpAction;
    pendingMpAction = null;
    if (act.type === 'create') triggerCreateRoom();
    else if (act.type === 'join' && act.code) triggerJoinRoom(act.code);
  }
});

socketClient.on('ping_update', () => {
  if (socketClient.isConnected) renderMpStatus('connected');
});

socketClient.on('room_list', (rooms) => {
  renderRoomList(rooms || []);
});

socketClient.on('error_msg', (msg) => {
  showMpError(msg?.message || 'Multiplayer server error.');
  updateStartButtonState();
});

socketClient.on('room_state', async (room) => {
  showMpError('');
  renderRoomLobby(room);
  if (!room) {
    mpRaceBots = [];
    voiceChat.disposeAll();
    updateVoiceUI();
    if (netMode === 'multi' && state === 'menu' && playerPhysics) {
      setupGridAndCars();
    }
    return;
  }

  voiceChat.setLocalPlayerId(socketClient.playerId);
  voiceChat.syncPeers(room.players || []);
  updateVoiceUI();

  // Migrate bot AI ownership smoothly if the original Host left mid-race
  if (isMultiplayerRace && socketClient.isHost && (state === 'countdown' || state === 'racing' || state === 'finished')) {
    promoteBotsToLocalHost();
  }

  // Migrate bot AI ownership smoothly if the original Host left mid-race
  if (isMultiplayerRace && socketClient.isHost && (state === 'countdown' || state === 'racing' || state === 'finished')) {
    promoteBotsToLocalHost();
  }

  // Sync guest map & lap count to room settings
  if (room.totalLaps && room.totalLaps !== config.totalLaps) {
    config.totalLaps = room.totalLaps;
    syncSegmentedSelection('laps-select', room.totalLaps);
  }
  if (room.trackId && room.trackId !== config.trackId && state === 'menu') {
    config.trackId = room.trackId;
    syncSegmentedSelection('track-select', room.trackId);
    await switchTrack(room.trackId);
    return;
  }

  if (state === 'menu' && playerPhysics) {
    setupGridAndCars();
  }
});

socketClient.on('race_countdown', async (msg) => {
  showMpError('');
  if (netMode !== 'multi') setNetMode('multi');
  const room = msg?.room || socketClient.room;
  mpRaceBots = Array.isArray(msg?.bots) ? msg.bots : [];
  if (room?.totalLaps) {
    config.totalLaps = room.totalLaps;
    syncSegmentedSelection('laps-select', room.totalLaps);
  }
  config.mode = 'race';
  if (room?.trackId && room.trackId !== config.trackId) {
    config.trackId = room.trackId;
    syncSegmentedSelection('track-select', room.trackId);
    await switchTrack(room.trackId);
  }
  isMultiplayerRace = true;
  startSession({
    syncedBots: mpRaceBots,
    syncedStartAt: Number(msg?.countdownStartAt) || socketClient.serverNow()
  });
});

socketClient.on('player_state', (msg) => {
  if (!isMultiplayerRace || !msg?.id) return;
  const r = remoteRacers.get(msg.id);
  if (r) r.applySnapshot(msg);
});

socketClient.on('bot_states', (msg) => {
  if (!isMultiplayerRace || socketClient.isHost || !Array.isArray(msg?.bots)) return;
  for (const b of msg.bots) {
    const r = remoteRacers.get(b.id);
    if (r) r.applySnapshot(b);
  }
});

socketClient.on('weapon_pickup', (msg) => {
  if (!isMultiplayerRace || !weapons) return;
  const owner = remoteRacers.get(msg.ownerId) || aiRacers.find((a) => a.id === msg.ownerId);
  weapons.applyRemoteLootboxClaim(Number(msg.zoneIdx), msg.ownerId, msg.weaponId, owner?.car || null);
});

socketClient.on('weapon_fire', (msg) => {
  if (!isMultiplayerRace || !weapons || msg.ownerId === socketClient.playerId) return;
  const owner = remoteRacers.get(msg.ownerId) || aiRacers.find((a) => a.id === msg.ownerId);
  let targetPos = null;
  if (msg.targetId === socketClient.playerId && playerPhysics) {
    targetPos = playerPhysics.position;
  } else if (msg.targetId) {
    targetPos = remoteRacers.get(msg.targetId)?.position || null;
  }
  weapons.spawnRemoteShot({
    ownerId: msg.ownerId,
    ownerName: msg.ownerName || owner?.name || 'RIVAL',
    ownerCar: owner?.car || null,
    weaponId: msg.weaponId,
    origin: msg.origin,
    dir: msg.dir,
    ownerVel: msg.ownerVel,
    targetPos
  });
});

socketClient.on('weapon_hit', (msg) => {
  if (!isMultiplayerRace || !msg) return;
  const def = weapons.getWeaponDefById(msg.weaponId);
  if (msg.targetId === socketClient.playerId && playerPhysics) {
    if (state !== 'racing') return;
    playerPhysics.applyWeaponHit(msg.dirX, msg.dirZ, msg.weaponId);
    weapons._spawnExplosion?.(playerPhysics.position, def, true);
    if (msg.weaponId === 'snowball') {
      playerCar?.setFrozen?.(true);
      hud.showBanner(`FROZEN BY ${String(msg.shooterName || 'RIVAL').toUpperCase()}!`, 2.0);
    } else {
      playerCar?.setWrecked?.(true, particles, playerPhysics.velocity, playerPhysics.position.y);
      hud.showBanner(`HIT BY ${String(msg.shooterName || 'RIVAL').toUpperCase()}!`, 2.2);
    }
    cameraRig.shake = Math.max(cameraRig.shake, 0.55);
  } else {
    const victim = remoteRacers.get(msg.targetId) || aiRacers.find((a) => a.id === msg.targetId);
    if (victim) {
      weapons._spawnExplosion?.(victim.position, def, true);
      if (msg.weaponId === 'snowball') victim.freeze?.(3.0);
      else victim.destroy?.(msg.dirX, msg.dirZ, msg.weaponId, particles);
    }
  }
});

socketClient.on('car_bump', (msg) => {
  if (!isMultiplayerRace || state !== 'racing' || !playerPhysics) return;
  playerPhysics.applyCarBump({
    nx: msg?.nx,
    nz: msg?.nz,
    impulse: msg?.impulse,
    hitSpeed: msg?.hitSpeed
  });
  const hitSpd = Number(msg?.hitSpeed) || Number(msg?.impulse) || 8;
  if (hitSpd >= 6) {
    audio.playWallHit?.(Math.min(1, hitSpd / 18));
    particles.emitSparks?.(playerPhysics.position, Math.min(14, Math.round(5 + hitSpd * 0.4)), 9.5, {
      upMin: 1.8,
      upMax: 5.5,
      yOffset: 0.35,
      posJitter: 0.9,
      groundY: Math.max(0.03, playerPhysics.position.y + 0.03),
      baseVelX: playerPhysics.velocity.x * 0.25,
      baseVelZ: playerPhysics.velocity.z * 0.25
    });
  }
  cameraRig.shake = Math.max(cameraRig.shake, Math.min(0.45, hitSpd * 0.025));
});

socketClient.on('peer_finish', (msg) => {
  if (!isMultiplayerRace || !msg?.playerId) return;
  const r = remoteRacers.get(msg.playerId);
  if (r) {
    r.finished = true;
    r.finishTimeMs = Number(msg.finishTimeMs) || 0;
  }
});

socketClient.on('player_left', (msg) => {
  const pid = msg?.playerId;
  if (!pid) return;
  const r = remoteRacers.get(pid);
  if (r) {
    r.destroyInstance();
    remoteRacers.delete(pid);
    aiRacers = aiRacers.filter((a) => a.id !== pid);
  }
});

socketClient.on('voice_state', (msg) => {
  if (!msg?.playerId) return;
  voiceChat.applyRemoteVoiceState(msg);
  const r = remoteRacers.get(msg.playerId);
  r?.setVoiceState?.({ isMicOn: msg.micEnabled, isSpeaking: msg.speaking });
});

socketClient.on('voice_signal', (msg) => {
  if (!msg?.fromId) return;
  voiceChat.handleSignal(msg);
});

let resumeTargetState = 'racing';
function pauseGame() {
  resumeTargetState = state === 'countdown' ? 'countdown' : 'racing';
  state = 'paused';
  clearInputs();
  audio.setActive(false);
  clearCelebrationUI();
  elModalTitle.textContent = 'SESSION PAUSED';
  elModalBody.innerHTML = `
    <div class="modal-stat"><span>Current Lap</span><strong>${lap}</strong></div>
    <div class="modal-stat"><span>Best Lap</span><strong>${formatTime(bestLapMs)}</strong></div>
  `;
  updateQualityControlUI(config.quality);
  elModalQualityWrap?.classList.remove('hidden');
  elBtnResume.classList.remove('hidden');
  elModalOverlay.classList.remove('hidden');
}

function resumeGame() {
  elModalOverlay.classList.add('hidden');
  audio.setActive(true);
  state = resumeTargetState;
}

function finishRace() {
  state = 'finished';
  clearInputs();
  weapons.clearProjectiles();
  weapons.equipped = null;
  hud.setOnFootState?.({ isOnFoot: false, nearCarDoor: false });
  if (playerCar?.clearWeapon) playerCar.clearWeapon();
  finishModalShown = false;
  finishElapsed = 0;
  finishBurstTimer = 0;

  const isRace = config.mode === 'race';
  const pos = computePlayerStanding();
  const isWinner = !isRace || pos === 1;

  // Fade engine hum & play celebratory finish fanfare
  audio.playFinishFanfare(isWinner);

  // Assign player a clean post-finish parking spot right past the finish line
  const parkProg = trackProgress.isPointToPoint ? 0.985 : 0.022;
  const { pos: parkPt, tangent } = trackProgress.sampleAtProgress(parkProg);
  const right = new THREE.Vector3(-tangent.z, 0, tangent.x);
  playerFinishParkPos = parkPt.clone().addScaledVector(right, -3.4);

  // Initial celebratory 3D confetti fountain + exhaust flame bursts around the car!
  particles.launchCelebration(playerPhysics.position, 95);
  playerCar.triggerBackfire();

  const bannerMsg = !isRace
    ? 'SESSION COMPLETE!'
    : pos === 1
      ? 'VICTORY! P1 CHAMPION!'
      : pos <= 3
        ? `PODIUM FINISH — P${pos}!`
        : `RACE FINISHED — P${pos}`;
  hud.showBanner(bannerMsg, 2.4);

  if (isMultiplayerRace && socketClient.isConnected) {
    socketClient.send('race_finish', { finishTimeMs: Math.round(totalRaceTimeMs) });
    sendLocalPlayerStateSnapshot();
  }
  updateStartButtonState();

  setTimeout(() => {
    if (state !== 'finished' || finishModalShown) return;
    finishModalShown = true;

    const badgeInfo = !isRace || pos === 1
      ? { text: '1ST PLACE WINNER!', cls: 'tier-gold', cardGold: true }
      : pos === 2
        ? { text: '2ND PLACE PODIUM', cls: 'tier-silver', cardGold: false }
        : pos === 3
          ? { text: '3RD PLACE PODIUM', cls: 'tier-bronze', cardGold: false }
          : { text: `FINISHED P${pos}`, cls: 'tier-cyan', cardGold: false };

    elModalVictoryBadge.textContent = badgeInfo.text;
    elModalVictoryBadge.className = `victory-badge ${badgeInfo.cls}`;
    elModalCard.classList.remove('win-pop', 'tier-gold');
    void elModalCard.offsetWidth;
    elModalCard.classList.add('win-pop');
    if (badgeInfo.cardGold) elModalCard.classList.add('tier-gold');

    spawnModalConfetti(pos === 1 ? 56 : 36);

    elModalTitle.textContent = isRace
      ? pos === 1
        ? 'GRAND PRIX CHAMPION!'
        : `RACE FINISHED — P${pos}`
      : 'SESSION COMPLETE';
    elModalBody.innerHTML = `
      <div class="modal-stat"><span>Position</span><strong>${isRace ? `P${pos} / ${aiRacers.length + 1}` : 'Time Attack'}</strong></div>
      <div class="modal-stat"><span>Total Time</span><strong>${formatTime(totalRaceTimeMs)}</strong></div>
      <div class="modal-stat"><span>Best Lap</span><strong>${formatTime(bestLapMs)}</strong></div>
      <div class="modal-stat"><span>Last Lap</span><strong>${formatTime(lastLapMs)}</strong></div>
    `;
    elModalQualityWrap?.classList.add('hidden');
    elBtnResume.classList.add('hidden');
    elModalOverlay.classList.remove('hidden');
  }, 2200);
}

function clearRivalsAndRemotes() {
  for (const ai of aiRacers) {
    if (ai.destroyInstance) {
      ai.destroyInstance();
    } else {
      ai.girl?.destroy?.();
      scene.remove(ai.car.root);
    }
  }
  aiRacers = [];
  remoteRacers.clear();
}

function emitBumpToPeer(targetId, nx, nz, impulse, hitSpeed) {
  if (!isMultiplayerRace || !socketClient.isConnected) return;
  if (!targetId || String(targetId).startsWith('bot_')) return;
  socketClient.send('car_bump', {
    targetId,
    nx: Number(nx.toFixed(4)),
    nz: Number(nz.toFixed(4)),
    impulse: Number(impulse.toFixed(2)),
    hitSpeed: Number(hitSpeed.toFixed(2))
  });
}

function setupGridAndCars({ botsOverride = null } = {}) {
  clearRivalsAndRemotes();

  const useMultiGrid = Boolean(netMode === 'multi' && socketClient.room);
  let playerSlot = config.mode === 'race' ? 3 : 0;

  if (useMultiGrid) {
    const room = socketClient.room;
    const me = room.players?.find((p) => p.id === socketClient.playerId);
    playerSlot = me ? me.slot : 0;
  }
  playerSlotIndex = playerSlot;
  attachOrRefreshPlayerNameTag();

  const pose = trackProgress.getGridPose(playerSlot);
  playerPhysics.gearbox = config.gearbox;
  playerPhysics.resetToPose(pose.pos, pose.yaw);
  playerCar.root.position.copy(playerPhysics.position);
  playerCar.root.rotation.set(0, playerPhysics.yaw, 0);

  const proj = trackProgress.project(playerPhysics.position, -1);
  hintIndex = proj.index;
  lastProgress = proj.progress;
  crossedStartLine = Boolean(trackProgress.isPointToPoint);

  if (useMultiGrid) {
    const room = socketClient.room;
    const laneScale = (trackProgress.laneSpread || 2.4) / 2.4;
    const allCarIds = CAR_CATALOG.map((c) => c.id);
    const allCharIds = CHARACTER_IDS;

    // Add remote human peers in room
    for (const p of room.players || []) {
      if (p.id === socketClient.playerId) continue;
      const remote = new RemoteRacer({
        id: p.id,
        name: p.name,
        carId: p.carId || config.carId,
        characterId: p.characterId || 'racer_girl',
        liveryColor: p.color ?? 0x2563eb,
        gridSlot: p.slot,
        scene,
        track,
        trackProgress,
        onBump: emitBumpToPeer
      });
      remoteRacers.set(p.id, remote);
      aiRacers.push(remote);
    }

    // Add synchronized AI filler bots (Host simulates them locally; Guests interpolate bot_states)
    let bots = botsOverride;
    if (!bots && room.aiFill) {
      const botNames = ['Horizon #2', 'Scuderia #7', 'Apex #14', 'Veloce #21'];
      const slotColors = [0x2563eb, 0xdc2626, 0x059669, 0xd97706];
      bots = [];
      for (let s = (room.players?.length || 1); s < 4; s++) {
        bots.push({
          id: `bot_${s}`,
          name: botNames[s % botNames.length],
          slot: s,
          color: slotColors[s % slotColors.length],
          pace: Math.max(0.92, 1.04 - s * 0.04)
        });
      }
    }

    if (Array.isArray(bots)) {
      const isHost = socketClient.isHost;
      for (const b of bots) {
        const bCarId = allCarIds[(b.slot + 1) % allCarIds.length];
        const bCharId = allCharIds[(b.slot + 1) % allCharIds.length];
        if (isHost) {
          const car = createCarInstance({ carId: bCarId, liveryColor: b.color, isPlayer: false });
          scene.add(car.root);
          const ai = new AIRacer({
            id: b.id,
            name: b.name,
            carId: bCarId,
            characterId: bCharId,
            carModel: car,
            liveryColor: b.color,
            track,
            trackProgress,
            gridSlot: b.slot,
            paceFactor: b.pace || 0.98,
            laneOffset: ((b.slot % 2 === 0 ? -1 : 1) * 2.0) * laneScale
          });
          aiRacers.push(ai);
        } else {
          const remoteBot = new RemoteRacer({
            id: b.id,
            name: b.name,
            carId: bCarId,
            characterId: bCharId,
            liveryColor: b.color,
            gridSlot: b.slot,
            paceFactor: b.pace || 0.98,
            laneOffset: ((b.slot % 2 === 0 ? -1 : 1) * 2.0) * laneScale,
            scene,
            track,
            trackProgress
          });
          remoteRacers.set(b.id, remoteBot);
          aiRacers.push(remoteBot);
        }
      }
    }
  } else if (config.mode === 'race') {
    const laneScale = (trackProgress.laneSpread || 2.4) / 2.4;
    const loadedCarList = CAR_CATALOG.filter((c) => preloadedCarIds.has(c.id)).map((c) => c.id);
    const aiPool = loadedCarList.length ? loadedCarList : [config.carId];
    const loadedCharList = CHARACTER_IDS.filter((id) => isRacerGirlLoaded(id));
    const aiCharPool = loadedCharList.length ? loadedCharList : ['racer_girl'];
    const aiConfigs = [
      { id: 1, name: 'Horizon #2', color: 0x2563eb, slot: 0, pace: 1.04, lane: -2.2 * laneScale },
      { id: 2, name: 'Scuderia #7', color: 0xdc2626, slot: 1, pace: 0.99, lane: 2.2 * laneScale },
      { id: 3, name: 'Apex #14', color: 0x059669, slot: 2, pace: 0.94, lane: -1.4 * laneScale }
    ];
    for (let i = 0; i < aiConfigs.length; i++) {
      const cfg = aiConfigs[i];
      const aiCarId = aiPool[(i + 1) % aiPool.length];
      const aiCharId = aiCharPool[(i + 1) % aiCharPool.length];
      const car = createCarInstance({ carId: aiCarId, liveryColor: cfg.color, isPlayer: false });
      scene.add(car.root);
      const ai = new AIRacer({
        id: cfg.id,
        name: cfg.name,
        carId: aiCarId,
        characterId: aiCharId,
        carModel: car,
        liveryColor: cfg.color,
        track,
        trackProgress,
        gridSlot: cfg.slot,
        paceFactor: cfg.pace,
        laneOffset: cfg.lane
      });
      aiRacers.push(ai);
    }
  }

  cameraRig.snap(playerPhysics.position, playerPhysics.yaw);

  // Restore player car & driver 100% clean/undamaged/intact on menu & grid reset
  prevPlayerDamage = 0;
  prevPlayerFrozen = false;
  wasPlayerEjected = false;
  playerRepairTimer = 0;
  playerCar?.setFrozen?.(false);
  playerCar?.setWrecked?.(false);
  playerCar?.setDamage?.(0);
  playerCar?.setDoorOpen?.(0);
  playerCar?.clearWeapon?.();
  playerCar?.updateVisuals?.({
    dt: 0.016,
    speed: 0,
    steerAngle: 0,
    pitch: 0,
    roll: 0,
    flipPitch: 0,
    flipRoll: 0,
    airHeight: 0,
    braking: false,
    continuousFlame: 0
  });
  playerGirl?.resetEjection?.();
  playerGirl?.setCockpitHidden?.(state !== 'menu' && cameraRig.modeIdx === 3);
  playerGirl?.setState({ dt: 0.016, mode: 'outside', walkProgress: 0, steerAngle: 0 });
  for (const ai of aiRacers) ai.updateGirl?.({ dt: 0.016, mode: 'outside', walkProgress: 0 });
  particles.setGroundSampler?.(track);
  particles.clearSkids();
  particles.clearDebris?.();
  particles.clearCelebration?.();
  hud.setOnFootState?.({ isOnFoot: false, nearCarDoor: false, repairPct: 100, canDrive: true });
  if (weapons && track && trackProgress) {
    weapons.clearProjectiles?.();
    weapons.equipped = null;
    weapons.resetSession(playerCar, track, trackProgress, aiRacers);
    if (isMultiplayerRace && socketClient.isConnected) {
      weapons.setMultiplayerCallbacks({
        enabled: true,
        localPlayerId: socketClient.playerId,
        onLootboxClaim: (zoneIdx, ownerId, weaponId) => {
          socketClient.send('weapon_pickup', { zoneIdx, ownerId, weaponId });
        },
        onWeaponFire: (payload) => {
          socketClient.send('weapon_fire', payload);
        },
        onWeaponHit: (payload) => {
          socketClient.send('weapon_hit', payload);
        }
      });
    } else {
      weapons.setMultiplayerCallbacks(null);
    }
  }
  updatePlayerNameTagVisual?.();
}

function promoteBotsToLocalHost() {
  if (!isMultiplayerRace || !socketClient.isHost) return;
  let promotedAny = false;
  const laneScale = (trackProgress.laneSpread || 2.4) / 2.4;

  for (let i = 0; i < aiRacers.length; i++) {
    const r = aiRacers[i];
    if (!r || !r.isRemote || !String(r.id).startsWith('bot_')) continue;

    promotedAny = true;
    const slot = Number(r.gridSlot) || 0;
    const car = createCarInstance({
      carId: r.carId,
      liveryColor: r.liveryColor,
      isPlayer: false
    });
    scene.add(car.root);

    const ai = new AIRacer({
      id: r.id,
      name: r.name,
      carId: r.carId,
      characterId: r.characterId,
      carModel: car,
      liveryColor: r.liveryColor,
      track,
      trackProgress,
      gridSlot: slot,
      paceFactor: r.paceFactor || Math.max(0.92, 1.04 - slot * 0.04),
      laneOffset: r.laneOffset || ((slot % 2 === 0 ? -1 : 1) * 2.0) * laneScale
    });

    ai.physics.position.copy(r.position);
    ai.physics.velocity.copy(r.velocity);
    ai.physics.yaw = r.yaw || 0;
    ai.physics.steerAngle = r.steerAngle || 0;
    ai.physics.pitch = r.pitch || 0;
    ai.physics.roll = r.roll || 0;
    ai.physics.flipPitch = r.flipPitch || 0;
    ai.physics.flipRoll = r.flipRoll || 0;
    ai.physics.airHeight = r.airHeight || 0;
    ai.physics.damage = r.damage || 0;
    ai.prevDamage = r.damage || 0;
    ai.frozen = Boolean(r.frozen);
    ai.physics.frozenTimer = r.frozen ? 2.5 : 0;
    ai.destroyed = Boolean(r.destroyed);
    ai.destroyTimer = r.destroyed ? 3.5 : 0;
    ai.lap = r.lap || 1;
    ai.progress = r.progress || 0;
    ai.lastProgress = r.progress || 0;
    ai.totalProgress = r.totalProgress ?? -1;
    ai.crossedStartLine = ai.lap > 1 || ai.totalProgress >= 0;
    ai.passedHalfLap = ai.progress > 0.55;
    ai.finished = Boolean(r.finished);
    ai.finishTimeMs = r.finishTimeMs || 0;
    const pProj = trackProgress.project(ai.physics.position, -1);
    ai.hintIndex = pProj.index;

    if (ai.frozen) car.setFrozen?.(true);
    if (ai.destroyed) {
      car.setWrecked?.(true);
      ai.physics.ejectedTimer = 3.0;
    } else if (ai.damage > 0.02) {
      car.setDamage?.(ai.damage);
    }
    ai.syncVisual(0.016, Boolean(r.braking), 0);
    ai.updateGirl({ dt: 0.016, mode: 'seated', walkProgress: 1 });

    weapons?.rebindBotCar?.(r.id, car);

    r.destroyInstance();
    remoteRacers.delete(r.id);
    aiRacers[i] = ai;
  }

  if (promotedAny) {
    mpBotSendAccum = 0.05;
    hud.showBanner('HOST LEFT — YOU ARE NOW RACE HOST', 2.2);
  }
}

function sendLocalPlayerStateSnapshot() {
  if (!isMultiplayerRace || !socketClient.isConnected || !playerPhysics) return;
  const p = playerPhysics.position;
  const v = playerPhysics.velocity;
  const foot = playerGirl?.isEjected?.() ? playerGirl.getRemoteFootState?.() : null;
  socketClient.send('player_state', {
    pos: [Number(p.x.toFixed(2)), Number(p.y.toFixed(2)), Number(p.z.toFixed(2))],
    vel: [Number(v.x.toFixed(2)), Number(v.y.toFixed(2)), Number(v.z.toFixed(2))],
    yaw: Number(playerPhysics.yaw.toFixed(3)),
    steer: Number(playerPhysics.steerAngle.toFixed(3)),
    spd: Number((lastTelem?.signedSpeedMs || 0).toFixed(2)),
    pitch: Number(playerPhysics.pitch.toFixed(3)),
    roll: Number(playerPhysics.roll.toFixed(3)),
    fPitch: Number(playerPhysics.flipPitch.toFixed(3)),
    fRoll: Number(playerPhysics.flipRoll.toFixed(3)),
    air: Number(playerPhysics.airHeight.toFixed(2)),
    brk: Boolean(!foot && (playerPhysics.braking || input.brake || input.handbrake)),
    bst: Boolean(!foot && input.boost),
    dmg: Number((playerPhysics.damage || 0).toFixed(2)),
    frz: playerPhysics.frozenTimer > 0,
    des: playerPhysics.ejectedTimer > 0 || Boolean(playerGirl?.isEjected?.()),
    lap,
    prog: Number(lastProgress.toFixed(4)),
    tProg: Number(((crossedStartLine ? lap - 1 : -1) + lastProgress).toFixed(4)),
    fin: state === 'finished',
    finMs: state === 'finished' ? Math.round(totalRaceTimeMs) : 0,
    foot
  });
}

function sendHostBotStatesSnapshot() {
  if (!isMultiplayerRace || !socketClient.isConnected || !socketClient.isHost) return;
  const localBots = aiRacers.filter((ai) => !ai.isRemote);
  if (!localBots.length) return;
  socketClient.send('bot_states', {
    bots: localBots.map((ai) => ({
      id: ai.id,
      pos: [Number(ai.position.x.toFixed(2)), Number(ai.position.y.toFixed(2)), Number(ai.position.z.toFixed(2))],
      vel: [Number(ai.velocity.x.toFixed(2)), Number(ai.velocity.y.toFixed(2)), Number(ai.velocity.z.toFixed(2))],
      yaw: Number(ai.yaw.toFixed(3)),
      steer: Number(ai.steerAngle.toFixed(3)),
      spd: Number((ai.speed || 0).toFixed(2)),
      pitch: Number((ai.physics?.pitch || 0).toFixed(3)),
      roll: Number((ai.physics?.roll || 0).toFixed(3)),
      fPitch: Number((ai.flipPitch || 0).toFixed(3)),
      fRoll: Number((ai.flipRoll || 0).toFixed(3)),
      air: Number((ai.airHeight || 0).toFixed(2)),
      brk: Boolean(ai.physics?.braking),
      bst: Boolean(ai.boostTimer > 0),
      dmg: Number((ai.damage || 0).toFixed(2)),
      frz: Boolean(ai.frozen),
      des: Boolean(ai.destroyed),
      lap: ai.lap || 1,
      prog: Number((ai.progress || 0).toFixed(4)),
      tProg: Number((ai.totalProgress || -1).toFixed(4)),
      fin: Boolean(ai.finished),
      finMs: Math.round(ai.finishTimeMs || 0)
    }))
  });
}

function startSession({ syncedBots = null, syncedStartAt = 0 } = {}) {
  clearCelebrationUI();
  audio.init();
  audio.setCarProfile(config.carId);
  audio.setActive(true);
  elMenuOverlay.classList.add('hidden');
  elModalOverlay.classList.add('hidden');

  mpCountdownStartAt = syncedStartAt || 0;
  mpStateSendAccum = 0;
  mpBotSendAccum = 0;
  mpFinishSendAccum = 0;
  lastTelem = null;

  setupGridAndCars({ botsOverride: syncedBots });

  lap = 1;
  bestLapMs = 0;
  lastLapMs = 0;
  totalRaceTimeMs = 0;
  lapStartTime = 0;
  raceStartTime = 0;
  sectorMask = 0;
  countdownTimer = 0;
  lastBeepStage = 0;
  finishModalShown = false;
  finishElapsed = 0;
  finishBurstTimer = 0;
  playerFinishParkPos = null;

  hud.show(config.mode === 'race');
  if (track && track.setGantryLights) track.setGantryLights(1, false);
  hud.setStartLights(1, false, true);
  playerCar?.setCockpitView?.(cameraRig.modeIdx === 3);
  playerGirl?.setCockpitHidden?.(cameraRig.modeIdx === 3);
  updateVoiceUI();
  state = 'countdown';
}

function computePlayerStanding() {
  const playerProj = trackProgress.project(playerPhysics.position, hintIndex);
  const playerTotal = (crossedStartLine ? lap - 1 : -1) + playerProj.progress;
  let rank = 1;
  for (const ai of aiRacers) {
    if (state === 'finished') {
      if (ai.finished) rank++;
    } else if (ai.finished || ai.totalProgress > playerTotal) {
      rank++;
    }
  }
  return rank;
}

// Asset Preloading
async function init() {
  let trackProg = 0;
  let carProg = 0;
  let stageOffset = 0;
  const updateProgressUI = (msg, label = null, pctOverride = null) => {
    const rawPct = pctOverride !== null
      ? pctOverride
      : Math.max(8, Math.round((trackProg * 0.62 + carProg * 0.16) * 100 + stageOffset));
    const pct = Math.min(100, rawPct);
    elLoadingBar.style.width = `${pct}%`;
    elLoadingPct.textContent = `${pct}%`;
    if (msg) elLoadingDetail.textContent = msg;
    if (elBootBar) elBootBar.style.width = `${pct}%`;
    if (elBootPct) elBootPct.textContent = `${pct}%`;
    if (msg && elBootDetail) elBootDetail.textContent = msg;
    if (label && elBootLabel) elBootLabel.textContent = label;
  };
  const nextFrame = () => new Promise((r) => requestAnimationFrame(r));

  try {
    const totalTasks = TRACK_CATALOG.length + CAR_CATALOG.length + CHARACTER_IDS.length + 1;
    let completedTasks = 0;
    const markDone = (labelMsg) => {
      completedTasks++;
      const pct = Math.min(92, Math.max(10, Math.round((completedTasks / totalTasks) * 90)));
      updateProgressUI(labelMsg || 'Loading all tracks, cars & drivers…', 'LOADING…', pct);
    };

    updateProgressUI('Loading all 3D maps, cars & drivers in parallel…', 'LOADING…', 12);

    // Load ALL maps, ALL cars, ALL characters, and weapons in ONE parallel burst so live switches are instant
    const trackPromises = TRACK_CATALOG.map((meta) =>
      loadRaceTrack(scene, renderer, meta, null, meta.id === config.trackId)
        .then((res) => { markDone(`Map ready: ${meta.tag}`); return res; })
    );
    const carPromises = CAR_CATALOG.map((c) =>
      preloadCarModel(c.id)
        .then(() => { preloadedCarIds.add(c.id); markDone(`Vehicle ready: ${c.name}`); })
    );
    const charPromises = CHARACTER_IDS.map((charId) =>
      preloadRacerGirl(charId)
        .then(() => { markDone(`Driver ready: ${charId}`); })
        .catch((err) => console.error(`Driver ${charId} preload failed:`, err))
    );
    const weaponPromise = weapons.preloadAssets(renderer, camera).then(() => markDone('Weapons ready'));

    const allResults = await Promise.all([
      ...trackPromises,
      ...carPromises,
      ...charPromises,
      weaponPromise
    ]);

    const activeIdx = TRACK_CATALOG.findIndex((m) => m.id === config.trackId);
    const loadedTrack = allResults[activeIdx >= 0 ? activeIdx : 0];
    track = loadedTrack;
    trackProgress = loadedTrack.progress || trackProgress;
    applyMapEnvironment(loadedTrack.meta);

    compiledAssetKeys.add(`track:${config.trackId}`);
    compiledAssetKeys.add(`car:${config.carId}`);
    compiledAssetKeys.add(`char:${config.characterId}`);

    playerCar = createCarInstance({ carId: config.carId, isPlayer: true });
    scene.add(playerCar.root);
    playerGirl = createRacerGirlInstance({ carModel: playerCar, characterId: config.characterId, isPlayer: true });
    cameraRig.setCockpitConfig(getCarMeta(config.carId).cockpit);

    playerPhysics = new CarPhysics({
      track,
      trackProgress,
      gearbox: config.gearbox,
      carProfile: getCarMeta(config.carId).physics
    });
    playerPhysics.setCarDimensions(playerCar.halfW, playerCar.halfL);
    setupGridAndCars();
    updateProgressUI('Compiling WebGL shaders…', 'LOADING…', 96);

    // Generate crisp real-3D thumbnails for all maps, cars & characters from loaded models
    populateMenuThumbnails(renderer, scene.environment);

    // Pre-compile WebGL shaders (including explosion/beam/ice VFX) once on boot so live racing stays stutter-free
    weapons.warmUpShaders?.(renderer, camera);
    renderer.compile(scene, camera);

    updateProgressUI('Ready to Race!', 'READY!', 100);

    elLoadingBox.classList.add('hidden');
    elSetupPanel.classList.remove('hidden');
    if (elMenuGearBtn) elMenuGearBtn.classList.remove('hidden');
    if (elBtnStart) elBtnStart.classList.remove('hidden');
    elMenuOverlay.classList.remove('hidden');
    state = 'menu';

    if (elMpServerUrl) elMpServerUrl.value = socketClient.url;
    if (elMpPlayerName) elMpPlayerName.value = getLocalPlayerName();
    updateStartButtonState();

    // Auto-open & join room if user opened a shared ?room=CODE invite URL
    const urlParams = new URLSearchParams(window.location.search);
    const inviteRoom = urlParams.get('room');
    if (inviteRoom) {
      pendingMpAction = { type: 'join', code: inviteRoom.trim().toUpperCase() };
      setNetMode('multi');
    }

    if (elBootScreen) {
      elBootScreen.classList.add('boot-done');
      setTimeout(() => elBootScreen.classList.add('hidden'), 260);
    }
  } catch (err) {
    console.error('Asset load failed:', err);
    elLoadingDetail.textContent = `Error loading 3D assets: ${err.message}`;
    if (elBootLabel) elBootLabel.textContent = 'Asset Load Error';
    if (elBootDetail) elBootDetail.textContent = `Error loading 3D assets: ${err.message}`;
    if (elBootRetry) elBootRetry.classList.remove('hidden');
  }
}

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// Main Animation Loop
let prevTime = performance.now();
let smoothDt = 1 / 60;
let prevGear = 1;
let prevThrottle = false;
let prevPlayerFrozen = false;
let prevPlayerDamage = -1;
let prevSignedSpeed = 0;
const _playerHoodPos = new THREE.Vector3();
let menuOrbitAngle = 0.7;
let fpsAccum = 0;
let fpsFrames = 0;
let currentFps = 60;

const _rearTireContacts = [];
const _smokeOptions = {
  scaleStart: 0.28,
  scaleEnd: 1.75,
  upMin: 0.4,
  upMax: 1.05,
  maxLife: 0.85,
  yOffset: 0.06,
  posJitter: 0.16,
  opacity: 0.62,
  endColorHex: 0x94a3b8,
  baseVelX: 0,
  baseVelZ: 0
};
const _dustOptions = {
  scaleStart: 0.34,
  scaleEnd: 2.25,
  upMin: 0.45,
  upMax: 1.55,
  gravity: 1.45,
  maxLife: 0.88,
  yOffset: 0.14,
  posJitter: 0.26,
  opacity: 0.56,
  endColorHex: 0x9b8259,
  floorY: 0.14,
  baseVelX: 0,
  baseVelZ: 0
};
const _dustHazeOptions = {
  scaleStart: 0.56,
  scaleEnd: 3.1,
  upMin: 0.75,
  upMax: 1.85,
  gravity: 0.38,
  maxLife: 1.15,
  yOffset: 0.22,
  posJitter: 0.42,
  opacity: 0.30,
  endColorHex: 0xc2ab7e,
  floorY: 0.24,
  baseVelX: 0,
  baseVelZ: 0
};
let _tireFxAccum = 0;
let _aiGirlFrame = 0;
let _aiGirlAccumDt = 0;

function animate(now) {
  requestAnimationFrame(animate);
  const rawDt = Math.min(0.036, Math.max(0.002, (now - prevTime) / 1000));
  prevTime = now;
  smoothDt = THREE.MathUtils.lerp(smoothDt, rawDt, 0.65);
  const dt = smoothDt;

  fpsAccum += rawDt;
  fpsFrames++;
  if (fpsAccum >= 0.4) {
    currentFps = Math.round(fpsFrames / fpsAccum);
    fpsAccum = 0;
    fpsFrames = 0;
  }

  if (state === 'menu' && playerCar) {
    if (audio.active) audio.setActive(false);
    menuOrbitAngle += dt * 0.22;
    const p = playerPhysics.position;
    // Gently sway inside the open road corridor so cliffs/walls never block the car,
    // and shift lookAt slightly left so the hero car frames cleanly on the right of the menu!
    const angle = playerPhysics.yaw + Math.PI + 0.38 + Math.sin(menuOrbitAngle) * 0.22;
    const camX = p.x + Math.sin(angle) * 6.5;
    const camZ = p.z + Math.cos(angle) * 6.5;
    camera.position.set(camX, p.y + 1.92, camZ);

    const viewFwdX = p.x - camX;
    const viewFwdZ = p.z - camZ;
    const vLen = Math.hypot(viewFwdX, viewFwdZ) || 1;
    // Vector pointing to the screen's left = (viewFwdZ, -viewFwdX) normalized
    const camLeftX = viewFwdZ / vLen;
    const camLeftZ = -viewFwdX / vLen;
    camera.lookAt(p.x + camLeftX * 1.28, p.y + 0.62, p.z + camLeftZ * 1.28);

    playerGirl?.setState({ dt, mode: 'outside', walkProgress: 0, steerAngle: 0 });
    for (const ai of aiRacers) ai.updateGirl?.({ dt, mode: 'outside', walkProgress: 0 });

    sunLight.position.set(p.x + 45, p.y + 70, p.z + 35);
    sunLight.target.position.copy(p);
    skyDome.position.copy(camera.position);
    renderer.render(scene, camera);
    return;
  }

  if (state === 'countdown') {
    if (isMultiplayerRace && mpCountdownStartAt > 0) {
      countdownTimer = Math.max(0, (socketClient.serverNow() - mpCountdownStartAt) / 1000);
    } else {
      countdownTimer += dt;
    }
    // Clear 3-step traffic light sequence: Red (0..1.5s) -> Yellow (1.5..3.0s) -> Green (3.0s+)
    const stage = countdownTimer < 1.5 ? 1 : 3;
    if (countdownTimer < 3.0) {
      if (stage !== lastBeepStage) {
        lastBeepStage = stage;
        audio.playBeep(stage === 1 ? 440 : 580, 0.16);
      }
      if (track && track.setGantryLights) track.setGantryLights(stage, false);
      hud.setStartLights(stage, false, true);
    } else {
      audio.playBeep(880, 0.35);
      if (track && track.setGantryLights) track.setGantryLights(0, true);
      hud.setStartLights(4, true, true);
      state = 'racing';
      mpStateSendAccum = 0.04;
      mpBotSendAccum = 0.05;
      lapStartTime = performance.now();
      raceStartTime = lapStartTime;
      setTimeout(() => hud.setStartLights(0, false, false), 1000);
    }

    // Rev engine & steer front wheels on the grid before lights out
    const revRpm = input.throttle || input.boost ? 6200 + Math.sin(now * 0.03) * 450 : 1150;
    const gridSteer = ((input.left ? 1 : 0) - (input.right ? 1 : 0)) * 0.56;
    playerPhysics.steerAngle = THREE.MathUtils.lerp(playerPhysics.steerAngle, gridSteer, 1 - Math.exp(-16 * dt));
    playerCar.updateVisuals({
      dt,
      speed: 0,
      steerAngle: playerPhysics.steerAngle,
      pitch: 0,
      roll: 0,
      braking: input.brake || input.handbrake,
      continuousFlame: input.boost ? 0.9 : input.throttle ? 0.45 : 0
    });
    audio.update({ rpm: revRpm, throttle: input.throttle || input.boost, boost: input.boost, slip: 0, curbRumble: 0, wallImpact: 0 });
    const walkProgress = THREE.MathUtils.clamp(countdownTimer / 2.25, 0, 1);
    playerGirl?.setState({ dt, mode: 'boarding', walkProgress, steerAngle: playerPhysics.steerAngle });
    for (const ai of aiRacers) {
      ai.step(dt, false);
      ai.updateGirl?.({ dt, mode: 'boarding', walkProgress });
    }

    hud.update({
      dt,
      speedKmh: 0,
      gear: 1,
      rpm: revRpm,
      throttle: input.throttle,
      brake: input.brake,
      surface: SURFACE.ROAD,
      lap: 1,
      totalLaps: config.totalLaps,
      isRaceMode: config.mode === 'race',
      position: config.mode === 'race' ? aiRacers.length + 1 : 1,
      totalCars: aiRacers.length + 1,
      currentLapMs: 0,
      bestLapMs,
      sectorMask: 0,
      wrongWay: false,
      playerPos: playerPhysics.position,
      aiCars: aiRacers,
      fps: currentFps,
      pingMs: isMultiplayerRace ? socketClient.rttMs : null,
      roster: buildRosterSnapshot(),
      weapon: weapons.equipped,
      kills: weapons.kills,
      lootboxes: weapons.lootboxes
    });
    updatePlayerNameTagVisual();
    cameraRig.update({ dt, carPos: playerPhysics.position, yaw: playerPhysics.yaw, speedMs: 0, curbRumble: 0, wallImpact: 0 });
  } else if (state === 'racing') {
    // Step AI / Remote Racers
    const elapsedRaceMs = now - raceStartTime;
    for (const ai of aiRacers) {
      ai.step(dt, true, config.totalLaps, elapsedRaceMs, aiRacers, particles, weapons);
    }

    // Step Player (isolate car controls from on-foot sprinting/jumping/walking)
    const driverInCar = !playerGirl?.isEjected?.();
    const carDriveInput = driverInCar ? input : _idleCarInput;
    const telem = playerPhysics.step(dt, carDriveInput, aiRacers);
    lastTelem = telem;
    if (telem.justCrashedBlast) {
      weapons._spawnExplosion?.(playerPhysics.position, { id: 'rocket', colorHex: 0xff5a1f }, true);
      playerCar.setWrecked?.(true, particles, playerPhysics.velocity, playerPhysics.position.y);
    }
    if (telem.justEjected) {
      playerGirl?.triggerEjection?.({
        worldScene: scene,
        track,
        trackProgress,
        dirX: telem.justEjected.dirX,
        dirZ: telem.justEjected.dirZ,
        carVel: playerPhysics.velocity,
        duration: 3.1
      });
      playerRepairTimer = PLAYER_REPAIR_DURATION;
      playerPhysics.damage = 1.0;
      playerPhysics.damageRecoveryDelay = 999;
      hud.showBanner('💥 CAR BLASTED! WAIT FOR REPAIR & RETURN TO CAR!', 2.8);
    }
    if (telem.justFellHazard) {
      const spPos = telem.justFellHazard.pos;
      particles.emit(spPos, 0xe0f2fe, 10, 4.5, {
        scaleStart: 0.45,
        scaleEnd: 2.4,
        upMin: 2.5,
        upMax: 6.2,
        gravity: 5.5,
        maxLife: 0.85,
        yOffset: 0.2,
        opacity: 0.72
      });
      particles.spawnDebris?.(spPos, 14, 7.5, [0xe0f2fe, 0xbae6fd, 0xffffff], {
        scaleMin: 0.16,
        scaleMax: 0.34,
        upMin: 3.5,
        upMax: 8.5,
        groundY: spPos.y
      });
      audio.playExplosion?.('snowball');
      hud.showBanner('SPLASH! BACK ON TRACK', 1.8);
      cameraRig.snap(playerPhysics.position, playerPhysics.yaw);
    }
    const isPlayerFrozen = playerPhysics.frozenTimer > 0;
    if (isPlayerFrozen !== prevPlayerFrozen) {
      prevPlayerFrozen = isPlayerFrozen;
      if (playerCar.setFrozen) playerCar.setFrozen(isPlayerFrozen);
    }
    const pDmg = telem.damage || 0;
    if (Math.abs(pDmg - prevPlayerDamage) >= 0.03 || (pDmg === 0 && prevPlayerDamage !== 0)) {
      // Shattered glass glints when crossing windshield break threshold (0.45)
      if (prevPlayerDamage < 0.45 && pDmg >= 0.45) {
        particles.spawnDebris?.(playerPhysics.position, 10, 7.5, [0xe0f2fe, 0x93c5fd, 0xffffff], {
          scaleMin: 0.25,
          scaleMax: 0.55,
          upMin: 2.2,
          upMax: 5.5
        });
      }
      prevPlayerDamage = pDmg;
      if (playerCar.setDamage) {
        playerCar.setDamage(pDmg, particles, playerPhysics.velocity, playerPhysics.position.y);
      }
    }
    if (telem.wallImpact > 0.14) {
      const sparkCount = Math.min(18, Math.round(6 + telem.wallImpact * 12));
      particles.emitSparks?.(playerPhysics.position, sparkCount, 9.5 + telem.wallImpact * 5, {
        upMin: 1.8,
        upMax: 6.5,
        yOffset: 0.35,
        posJitter: 1.0,
        groundY: Math.max(0.03, playerPhysics.position.y + 0.03),
        baseVelX: playerPhysics.velocity.x * 0.25,
        baseVelZ: playerPhysics.velocity.z * 0.25
      });
      particles.emit(playerPhysics.position, 0xcbd5e1, 3, 3.0, {
        scaleStart: 0.28,
        scaleEnd: 1.25,
        upMin: 0.6,
        upMax: 2.0,
        maxLife: 0.45,
        yOffset: 0.35,
        posJitter: 0.9,
        opacity: 0.45
      });
      if (telem.wallImpact > 0.38) {
        particles.spawnDebris?.(playerPhysics.position, 8, 9.5, [0x1e293b, 0x475569, 0x94a3b8, 0xf97316]);
      }
    }
    if (pDmg >= 0.30 && Math.random() < (pDmg >= 0.80 ? 0.72 : 0.42)) {
      const hoodPos = playerCar.getHoodWorldPos ? playerCar.getHoodWorldPos(_playerHoodPos) : playerPhysics.position;
      const windX = -playerPhysics.velocity.x * 0.24;
      const windZ = -playerPhysics.velocity.z * 0.24;
      const smokeCol = pDmg >= 0.60 ? 0x222831 : 0xdce4ee;
      particles.emit(hoodPos, smokeCol, 1, 1.4, {
        scaleStart: 0.26,
        scaleEnd: pDmg >= 0.80 ? 1.75 : 1.25,
        upMin: 1.0,
        upMax: 2.6,
        maxLife: pDmg >= 0.80 ? 0.92 : 0.68,
        yOffset: 0.04,
        posJitter: 0.22,
        opacity: pDmg >= 0.60 ? 0.80 : 0.56,
        baseVelX: windX,
        baseVelZ: windZ
      });
      if (pDmg >= 0.80 && Math.random() < 0.55) {
        particles.emitFlames?.(hoodPos, 1, 1.2, {
          colorHex: Math.random() < 0.5 ? 0xff5a1f : 0xffa62b,
          scaleStart: 0.26,
          scaleEnd: 0.86,
          upMin: 1.6,
          upMax: 3.4,
          maxLife: 0.28,
          baseVelX: windX * 0.5,
          baseVelZ: windZ * 0.5
        });
      }
      // Damaged suspension / underbody dragging sparks on high damage while rolling fast
      if (pDmg >= 0.70 && telem.speedMs > 12 && Math.random() < 0.22) {
        particles.emitSparks?.(playerPhysics.position, 2, 5.5, {
          upMin: 1.2,
          upMax: 3.8,
          yOffset: 0.14,
          posJitter: 0.7,
          groundY: Math.max(0.03, playerPhysics.position.y + 0.03),
          baseVelX: windX * 1.4,
          baseVelZ: windZ * 1.4
        });
      }
    }
    if (isPlayerFrozen && Math.random() < 0.55) {
      particles.emit(playerPhysics.position, 0xbae6fd, 1, 1.3, {
        scaleStart: 0.25,
        scaleEnd: 1.1,
        upMin: 0.6,
        upMax: 1.8,
        maxLife: 0.6,
        yOffset: 0.55,
        posJitter: 0.5,
        opacity: 0.78
      });
    }
    if (driverInCar) {
      if (telem.gear > prevGear && prevGear >= 1) {
        playerCar.triggerBackfire(0.28);
      } else if (telem.gear < prevGear && telem.rpm > 4500) {
        playerCar.triggerBackfire(0.22);
        audio.playExhaustPop(0.8);
      } else if (prevThrottle && !input.throttle && telem.rpm > 5200) {
        playerCar.triggerBackfire(0.24);
        audio.playExhaustPop(0.75);
        audio.playTurboBlowOff();
      }
    }
    prevGear = telem.gear;
    prevThrottle = driverInCar && input.throttle;

    const redlineFlame = driverInCar && input.throttle && telem.rpm > 6100 ? THREE.MathUtils.clamp((telem.rpm - 6000) / 1400, 0.25, 0.65) : 0;
    const continuousFlame = driverInCar && input.boost ? 0.98 : redlineFlame;

    playerCar.root.position.copy(playerPhysics.position);
    playerCar.root.rotation.set(0, playerPhysics.yaw, 0);
    playerCar.updateVisuals({
      dt,
      speed: telem.signedSpeedMs,
      steerAngle: playerPhysics.steerAngle,
      pitch: playerPhysics.pitch,
      roll: playerPhysics.roll,
      flipPitch: telem.flipPitch,
      flipRoll: telem.flipRoll,
      airHeight: telem.airHeight,
      braking: driverInCar && (playerPhysics.braking || input.brake || input.handbrake),
      continuousFlame
    });
    const longAccel = THREE.MathUtils.clamp((telem.signedSpeedMs - prevSignedSpeed) / Math.max(0.005, dt), -22, 22);
    prevSignedSpeed = telem.signedSpeedMs;
    const lateralG = THREE.MathUtils.clamp(playerPhysics.angularVel * telem.speedMs, -22, 22);

    const isFoot = Boolean(playerGirl?.isOnFoot?.());
    _footInput.forward = isFoot && input.throttle;
    _footInput.back = isFoot && input.brake;
    _footInput.left = isFoot && input.left;
    _footInput.right = isFoot && input.right;
    _footInput.sprint = isFoot && input.boost;
    _footInput.jump = isFoot && input.handbrake;

    playerGirl?.setState({
      dt,
      mode: 'seated',
      walkProgress: 1,
      steerAngle: playerPhysics.steerAngle,
      accelLong: longAccel,
      lateralG,
      curbRumble: telem.curbRumble,
      bumpShock: Math.max(telem.wallImpact || 0, Math.abs(playerPhysics.landingPitchKick || 0) * 8),
      flipRoll: playerPhysics.flipRoll,
      flipPitch: playerPhysics.flipPitch,
      airHeight: playerPhysics.airHeight,
      footInput: _footInput,
      camYaw: cameraRig.getControlYaw(),
      collideCars: aiRacers
    });
    if (playerRepairTimer > 0) {
      playerRepairTimer = Math.max(0, playerRepairTimer - dt);
      playerPhysics.damage = 1.0;
      playerPhysics.damageRecoveryDelay = 999;
      if (Math.random() < 0.25) {
        particles.emitSparks?.(playerPhysics.position, 2, 4.5, {
          colors: [0xfde047, 0x38bdf8, 0xffffff],
          upMin: 1.5,
          upMax: 4.0,
          yOffset: 0.45,
          posJitter: 0.65
        });
      }
      if (playerRepairTimer <= 0) {
        playerPhysics.damage = 0;
        playerPhysics.damageRecoveryDelay = 0;
        prevPlayerDamage = 0;
        playerCar.setWrecked?.(false);
        playerCar.setDamage?.(0);
        particles.emitSparks?.(playerPhysics.position, 18, 8.5, {
          colors: [0x22c55e, 0x86efac, 0xffffff],
          upMin: 2.0,
          upMax: 5.5,
          yOffset: 0.5
        });
        audio.playPickup?.();
        hud.showBanner('✅ CAR 100% REPAIRED! PRESS [E] AT DOOR TO DRIVE!', 2.4);
      }
    }
    const repairPct = playerRepairTimer > 0
      ? Math.min(99, Math.max(0, Math.round((1 - playerRepairTimer / PLAYER_REPAIR_DURATION) * 100)))
      : 100;
    const nowEjected = Boolean(playerGirl?.isEjected?.());
    hud.setOnFootState?.({
      isOnFoot: Boolean(playerGirl?.isOnFoot?.()),
      nearCarDoor: Boolean(playerGirl?.isNearCarDoor?.()),
      repairPct,
      canDrive: playerRepairTimer <= 0
    });
    if (nowEjected) {
      playerPhysics.ejectedTimer = Math.max(playerPhysics.ejectedTimer, 0.25);
      wasPlayerEjected = true;
    } else if (wasPlayerEjected) {
      wasPlayerEjected = false;
      playerRepairTimer = 0;
      playerPhysics.recoverInPlace();
      prevPlayerDamage = 0;
      playerCar.setWrecked?.(false);
      playerCar.setDamage?.(0);
      hud.showBanner('BACK IN CAR! DRIVE ON!', 1.4);
    }
    _aiGirlFrame = (_aiGirlFrame + 1) % 3;
    _aiGirlAccumDt += dt;
    const stepSeatedAiGirls = _aiGirlFrame === 0;
    const seatedAiDt = _aiGirlAccumDt;
    if (stepSeatedAiGirls) _aiGirlAccumDt = 0;
    for (let i = 0; i < aiRacers.length; i++) {
      const ai = aiRacers[i];
      if (!ai.updateGirl) continue;
      if (ai.destroyed || ai.girl?.isEjected?.() || ai.onFootState) {
        ai.updateGirl({ dt, mode: 'seated', walkProgress: 1 });
      } else if (stepSeatedAiGirls) {
        ai.updateGirl({ dt: seatedAiDt, mode: 'seated', walkProgress: 1 });
      }
    }

    // Particle FX emitted cleanly from the rear left & rear right tires (or roof scrape sparks on flip)
    if (Math.abs(telem.flipRoll) > 1.1 && telem.airHeight < 0.15 && telem.speedMs > 4) {
      particles.emitSparks?.(playerPhysics.position, 4, 6.5, {
        upMin: 1.5,
        upMax: 4.5,
        yOffset: 0.20,
        posJitter: 0.85,
        groundY: Math.max(0.03, playerPhysics.position.y + 0.03),
        baseVelX: -playerPhysics.velocity.x * 0.28,
        baseVelZ: -playerPhysics.velocity.z * 0.28
      });
    } else if (telem.airHeight < 0.15) {
      const wantDust = telem.surface === SURFACE.OFFTRACK && telem.speedMs > 3.5;
      const wantDriftSmoke = (telem.slip > 0.16 || input.handbrake) && telem.speedMs > 5.0;
      if (wantDust || wantDriftSmoke) {
        playerCar.getTireContactPositions(_rearTireContacts, true);
        _tireFxAccum += dt;
        const fx = Math.sin(playerPhysics.yaw);
        const fz = Math.cos(playerPhysics.yaw);
        const rx = fz;
        const rz = -fx;
        if (_tireFxAccum >= 0.022) {
          _tireFxAccum = Math.min(_tireFxAccum - 0.022, 0.022);
          if (wantDust) {
            const spdFrac = THREE.MathUtils.clamp((telem.speedMs - 3.5) / 28.0, 0.15, 1.0);
            const slipBoost = THREE.MathUtils.clamp(telem.slip * 1.4, 0, 0.45);
            const kickBack = -(2.4 + spdFrac * 5.2);
            _dustOptions.scaleEnd = 1.9 + spdFrac * 1.25 + slipBoost * 0.7;
            _dustOptions.upMax = 1.0 + spdFrac * 1.65;
            _dustOptions.opacity = 0.40 + spdFrac * 0.26 + slipBoost * 0.10;
            _dustOptions.maxLife = 0.72 + spdFrac * 0.42;

            _dustHazeOptions.scaleEnd = 2.6 + spdFrac * 1.65;
            _dustHazeOptions.opacity = 0.20 + spdFrac * 0.16;

            for (let i = 0; i < _rearTireContacts.length; i++) {
              const contact = _rearTireContacts[i];
              // Spray outward away from centerline using actual lateral offset of this wheel contact
              const latOffset = (contact.x - playerPhysics.position.x) * rx + (contact.z - playerPhysics.position.z) * rz;
              const sideSign = latOffset >= 0 ? 1 : -1;
              const sideSpray = sideSign * (0.45 + spdFrac * 1.35 + slipBoost * 1.2);
              _dustOptions.floorY = contact.y + 0.16;
              _dustOptions.baseVelX = fx * kickBack + rx * sideSpray;
              _dustOptions.baseVelZ = fz * kickBack + rz * sideSpray;
              const dustCoreHex = Math.random() < 0.5 ? 0xd4ba84 : 0xc6a870;
              particles.emit(contact, dustCoreHex, 1, 1.35 + spdFrac * 1.4, _dustOptions);

              if (spdFrac > 0.32 && (i === 0 || Math.random() < 0.65)) {
                _dustHazeOptions.floorY = contact.y + 0.26;
                _dustHazeOptions.baseVelX = fx * (kickBack * 0.65) + rx * (sideSpray * 0.75);
                _dustHazeOptions.baseVelZ = fz * (kickBack * 0.65) + rz * (sideSpray * 0.75);
                particles.emit(contact, 0xe2cc9c, 1, 1.85 + spdFrac * 1.5, _dustHazeOptions);
              }

              // Fine pebble grit kicked strictly backward behind the tire (no hovering blocks)
              if (telem.speedMs > 9.0 && Math.random() < 0.22 + spdFrac * 0.24) {
                particles.spawnDebris?.(contact, 1, 1.45, [0x7a6544, 0x917a55, 0x5c4c33], {
                  scaleMin: 0.09,
                  scaleMax: 0.17,
                  upMin: 1.4,
                  upMax: 3.1 + spdFrac * 1.4,
                  yOffset: 0.03,
                  yJitter: 0.05,
                  posJitter: 0.16,
                  groundY: contact.y + 0.02,
                  baseVelX: fx * (kickBack * 1.15) + rx * (sideSpray * 0.35),
                  baseVelZ: fz * (kickBack * 1.15) + rz * (sideSpray * 0.35),
                  radialSpread: false
                });
              }
            }
          } else {
            const kickBack = -Math.min(4.0, telem.speedMs * 0.18);
            _smokeOptions.baseVelX = fx * kickBack;
            _smokeOptions.baseVelZ = fz * kickBack;
            for (let i = 0; i < _rearTireContacts.length; i++) {
              particles.emit(_rearTireContacts[i], 0xf4f7fb, 1, 0.75, _smokeOptions);
            }
          }
        }
        const skidColor = telem.surface === SURFACE.OFFTRACK ? 0x8f754c : 0x353942;
        particles.updateSkidMarks(
          _rearTireContacts,
          (wantDriftSmoke || (wantDust && telem.slip > 0.07)) && Math.abs(telem.flipRoll) < 0.85,
          track,
          skidColor
        );
      } else {
        particles.breakSkidStroke();
      }
    } else {
      particles.breakSkidStroke();
    }
    if (pendingWeaponFire) {
      pendingWeaponFire = false;
      const fired = weapons.firePlayerWeapon({
        playerCar,
        playerPhysics,
        aiCars: aiRacers,
        onHitBanner: (msg, dur) => hud.showBanner(msg, dur)
      });
      if (fired) {
        cameraRig.shake = Math.max(cameraRig.shake, 0.22);
      }
    }
    weapons.update({
      dt,
      playerCar,
      playerPhysics,
      aiCars: aiRacers,
      track,
      trackProgress,
      onPickupBanner: (msg, dur) => hud.showBanner(msg, dur),
      onHitBanner: (msg, dur) => {
        hud.showBanner(msg, dur);
        cameraRig.shake = Math.max(cameraRig.shake, 0.42);
      },
      onExplosion: (pos, strength = 1.0) => {
        const dist = pos.distanceTo(playerPhysics.position);
        if (dist < 28) {
          const prox = 1 - dist / 28;
          cameraRig.shake = Math.max(cameraRig.shake, prox * 0.58 * strength);
        }
      }
    });
    particles.update(dt);

    // Track progress, sectors & lap crossing
    const proj = trackProgress.project(playerPhysics.position, hintIndex);
    hintIndex = proj.index;

    if (trackProgress.isPointToPoint) {
      if (proj.progress >= 0.955 && lastProgress < 0.955) {
        lastLapMs = now - lapStartTime;
        totalRaceTimeMs += lastLapMs;
        if (bestLapMs === 0 || lastLapMs < bestLapMs) bestLapMs = lastLapMs;
        if (config.mode === 'race') {
          lap = config.totalLaps + 1;
          finishRace();
        } else {
          hud.showBanner(`STAGE TIME: ${formatTime(lastLapMs)}`, 2.6);
          lap++;
          lapStartTime = now;
          sectorMask = 0;
          weapons.refreshLootboxesForLap(track, trackProgress);
          const resetPose = trackProgress.getGridPose(0);
          playerPhysics.resetToPose(resetPose.pos, resetPose.yaw);
        }
      }
    } else {
      const deltaP = proj.progress - lastProgress;
      if (deltaP < -0.5) {
        // Crossed start/finish forward!
        if (!crossedStartLine) {
          crossedStartLine = true;
          lapStartTime = now;
          sectorMask = 0;
        } else if (sectorMask === 7) {
          // Completed a full valid lap
          lastLapMs = now - lapStartTime;
          totalRaceTimeMs += lastLapMs;
          if (bestLapMs === 0 || lastLapMs < bestLapMs) {
            bestLapMs = lastLapMs;
            hud.showBanner(`NEW BEST LAP: ${formatTime(bestLapMs)}`, 3.0);
          } else {
            hud.showBanner(`LAP ${lap}: ${formatTime(lastLapMs)}`, 2.5);
          }
          lap++;
          lapStartTime = now;
          sectorMask = 0;
          if (config.mode === 'race' && lap > config.totalLaps) {
            finishRace();
          } else {
            weapons.refreshLootboxesForLap(track, trackProgress);
          }
        }
      }
    }
    lastProgress = proj.progress;

    if (crossedStartLine) {
      if (proj.progress > 0.1 && proj.progress < 0.4) sectorMask |= 1;
      if (proj.progress >= 0.4 && proj.progress < 0.72) sectorMask |= 2;
      if (proj.progress >= 0.72) sectorMask |= 4;
    }

    // Wrong-way check
    const fx = Math.sin(playerPhysics.yaw);
    const fz = Math.cos(playerPhysics.yaw);
    const dotForward = fx * proj.tangent.x + fz * proj.tangent.z;
    const wrongWay = telem.speedMs > 5 && dotForward < -0.35;

    audio.update({
      rpm: telem.rpm,
      throttle: driverInCar && input.throttle,
      boost: driverInCar && input.boost,
      slip: telem.slip,
      curbRumble: telem.curbRumble,
      wallImpact: telem.wallImpact
    });

    cameraRig.update({
      dt,
      carPos: playerPhysics.position,
      airHeight: Math.max(playerPhysics.airHeight, playerPhysics.ejectedTimer > 0 ? 0.45 : 0),
      yaw: playerPhysics.yaw,
      velX: playerPhysics.velocity.x,
      velZ: playerPhysics.velocity.z,
      speedMs: telem.speedMs,
      curbRumble: telem.curbRumble,
      wallImpact: telem.wallImpact,
      resolveCameraPos: track?.resolveCameraPos,
      humanCam: playerGirl?.getHumanCameraRig?.()
    });

    hud.update({
      dt,
      speedKmh: telem.speedKmh,
      gear: telem.gear,
      rpm: telem.rpm,
      throttle: driverInCar && input.throttle,
      brake: driverInCar && input.brake,
      surface: telem.surface,
      lap,
      totalLaps: config.totalLaps,
      isRaceMode: config.mode === 'race',
      position: config.mode === 'race' ? computePlayerStanding() : 1,
      totalCars: aiRacers.length + 1,
      currentLapMs: crossedStartLine ? now - lapStartTime : 0,
      bestLapMs,
      sectorMask,
      wrongWay,
      playerPos: playerPhysics.position,
      aiCars: aiRacers,
      fps: currentFps,
      pingMs: isMultiplayerRace ? socketClient.rttMs : null,
      roster: buildRosterSnapshot(),
      weapon: weapons.equipped,
      kills: weapons.kills,
      lootboxes: weapons.lootboxes
    });
    updatePlayerNameTagVisual();

    if (isMultiplayerRace && socketClient.isConnected) {
      mpStateSendAccum += dt;
      if (mpStateSendAccum >= 0.04) {
        mpStateSendAccum = 0;
        sendLocalPlayerStateSnapshot();
      }
      if (socketClient.isHost) {
        mpBotSendAccum += dt;
        if (mpBotSendAccum >= 0.05) {
          mpBotSendAccum = 0;
          sendHostBotStatesSnapshot();
        }
      }
    }
  } else if (state === 'finished') {
    finishElapsed += dt;
    finishBurstTimer += dt;

    // Periodic celebratory 3D confetti & firework bursts around parked car!
    if (finishElapsed < 14 && finishBurstTimer >= 0.55) {
      finishBurstTimer = 0;
      particles.launchCelebration(playerPhysics.position, 32);
      if (Math.random() < 0.55) playerCar.triggerBackfire();
    }
    pendingWeaponFire = false;
    weapons.update({
      dt,
      playerCar,
      playerPhysics,
      playerGirl,
      aiCars: aiRacers,
      track,
      trackProgress,
      onPickupBanner: (msg, dur) => hud.showBanner(msg, dur),
      onHitBanner: (msg, dur) => {
        hud.showBanner(msg, dur);
        cameraRig.shake = Math.max(cameraRig.shake, 0.42);
      },
      onExplosion: (pos, strength = 1.0) => {
        const dist = pos.distanceTo(playerPhysics.position);
        if (dist < 28) {
          const prox = 1 - dist / 28;
          cameraRig.shake = Math.max(cameraRig.shake, prox * 0.58 * strength);
        }
      }
    });
    particles.update(dt);

    // Continue parking AI & player cleanly past the finish line without running extra laps
    const elapsedRaceMs = now - raceStartTime;
    for (const ai of aiRacers) {
      ai.step(dt, true, config.totalLaps, elapsedRaceMs, aiRacers);
      ai.updateGirl?.({ dt, mode: 'seated', walkProgress: 1 });
    }
    playerGirl?.setState({ dt, mode: 'seated', walkProgress: 1, steerAngle: playerPhysics.steerAngle });
    if (playerFinishParkPos) {
      const dx = playerFinishParkPos.x - playerPhysics.position.x;
      const dz = playerFinishParkPos.z - playerPhysics.position.z;
      const dist = Math.hypot(dx, dz);
      const speedMs = Math.hypot(playerPhysics.velocity.x, playerPhysics.velocity.z);
      if (dist > 1.2) {
        const desiredYaw = Math.atan2(dx, dz);
        let yawDiff = desiredYaw - playerPhysics.yaw;
        while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
        while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
        playerPhysics.yaw += THREE.MathUtils.clamp(yawDiff * 4.5 * dt, -2.5 * dt, 2.5 * dt);
        playerPhysics.steerAngle = THREE.MathUtils.clamp(yawDiff, -0.4, 0.4);
        const parkSpd = Math.min(18, dist * 1.4);
        const curSpd = THREE.MathUtils.lerp(speedMs, parkSpd, 1 - Math.exp(-5 * dt));
        playerPhysics.position.x += Math.sin(playerPhysics.yaw) * curSpd * dt;
        playerPhysics.position.z += Math.cos(playerPhysics.yaw) * curSpd * dt;
        playerPhysics.velocity.set(Math.sin(playerPhysics.yaw) * curSpd, 0, Math.cos(playerPhysics.yaw) * curSpd);
        const pProj = trackProgress.project(playerPhysics.position, hintIndex);
        const g = track.sampleGround(playerPhysics.position.x, pProj.roadRefY + 3, playerPhysics.position.z);
        if (g && g.y >= pProj.roadRefY - 3) playerPhysics.position.y = g.y;
        playerCar.root.position.copy(playerPhysics.position);
        playerCar.root.rotation.set(0, playerPhysics.yaw, 0);
        playerCar.updateVisuals({ dt, speed: curSpd, steerAngle: playerPhysics.steerAngle, pitch: 0, roll: 0, braking: true });
      } else {
        playerPhysics.velocity.set(0, 0, 0);
        playerCar.updateVisuals({ dt, speed: 0, steerAngle: 0, pitch: 0, roll: 0, braking: true });
      }

      if (finishElapsed > 0.9) {
        cameraRig.updateVictoryOrbit(dt, playerPhysics.position, playerPhysics.yaw, finishElapsed - 0.9);
      } else {
        cameraRig.update({
          dt,
          carPos: playerPhysics.position,
          airHeight: playerPhysics.airHeight,
          yaw: playerPhysics.yaw,
          velX: playerPhysics.velocity.x,
          velZ: playerPhysics.velocity.z,
          speedMs: Math.hypot(playerPhysics.velocity.x, playerPhysics.velocity.z),
          curbRumble: 0,
          wallImpact: 0,
          resolveCameraPos: track?.resolveCameraPos
        });
      }
      const spdMs = Math.hypot(playerPhysics.velocity.x, playerPhysics.velocity.z);
      hud.update({
        dt,
        speedKmh: Math.round(spdMs * 3.6),
        gear: spdMs > 1 ? 1 : 0,
        rpm: 1100,
        throttle: false,
        brake: true,
        surface: SURFACE.ROAD,
        lap: config.totalLaps,
        totalLaps: config.totalLaps,
        isRaceMode: config.mode === 'race',
        position: computePlayerStanding(),
        totalCars: aiRacers.length + 1,
        currentLapMs: lastLapMs,
        bestLapMs,
        sectorMask: 7,
        wrongWay: false,
        playerPos: playerPhysics.position,
        aiCars: aiRacers,
        fps: currentFps,
        pingMs: isMultiplayerRace ? socketClient.rttMs : null,
        roster: buildRosterSnapshot(),
        weapon: null,
        kills: weapons.kills,
        lootboxes: []
      });
      updatePlayerNameTagVisual();
    }

    if (isMultiplayerRace && socketClient.isConnected) {
      mpFinishSendAccum += dt;
      if (mpFinishSendAccum >= 0.08) {
        mpFinishSendAccum = 0;
        sendLocalPlayerStateSnapshot();
        if (socketClient.isHost) sendHostBotStatesSnapshot();
      }
    }
  }

  // Keep sun shadow frustum & sky dome centered on player
  if (playerPhysics) {
    const p = playerPhysics.position;
    sunLight.position.set(p.x + 55, p.y + 85, p.z + 40);
    sunLight.target.position.copy(p);
    sunLight.target.updateMatrixWorld();
  }
  skyDome.position.copy(camera.position);

  renderer.render(scene, camera);
}

requestAnimationFrame(animate);
init();
