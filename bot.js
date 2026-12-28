'use strict';

const mineflayer = require('mineflayer');
const fs = require('fs');
const path = require('path');

const CONFIG_PATH = path.join(__dirname, 'config.json');
let config;
try {
  config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
} catch (error) {
  console.error('[FATAL] Cannot read config.json:', error.message);
  process.exit(1);
}

const USERNAME = config.username || 'Doctor_Doom';
const HOST = config.host || 'doomsday.mangoohost.live';
const FALLBACK_HOST = config.fallbackHost || '145.241.206.229';
const PORT = Number(config.port) || 25565;
let activeHost = HOST;
let useFallbackNext = false;
const AUTH = config.auth || 'offline';
const VERSION = config.version === undefined ? false : config.version;
const VIEW_DISTANCE = Math.max(1, Math.min(6, Number(config.viewDistance) || 2));
const RECONNECT_DELAY_MS = 10_000;
const AFK_INTERVAL_MS = Math.max(500, Number(config.afk?.stepIntervalMs) || 1500);
const JUMP_DURATION_MS = Math.max(100, Number(config.afk?.jumpDurationMs) || 500);

let bot = null;
let reconnectTimer = null;
let movementTimer = null;
let jumpTimer = null;
let shuttingDown = false;
let connectionAttempt = 0;

function timestamp() {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Dhaka', dateStyle: 'short', timeStyle: 'medium', hour12: false
  }).format(new Date());
}

function log(message) {
  console.log(`[${timestamp()}] ${message}`);
}

function clearMovement() {
  if (movementTimer) clearTimeout(movementTimer);
  if (jumpTimer) clearTimeout(jumpTimer);
  movementTimer = null;
  jumpTimer = null;
  if (bot) {
    try { bot.clearControlStates(); } catch (_) {}
  }
}

function startAfkMovement(currentBot) {
  clearMovement();
  if (!currentBot || !currentBot.entity || bot !== currentBot) return;

  // Stay sneaking and alternate movement to avoid remaining completely still.
  try { currentBot.setControlState('sneak', true); } catch (_) { return; }
  const actions = ['forward', 'back', 'jump', 'idle'];
  let index = 0;

  function nextAction() {
    if (bot !== currentBot || !currentBot.entity || shuttingDown) return;
    try {
      currentBot.setControlState('forward', false);
      currentBot.setControlState('back', false);
      currentBot.setControlState('jump', false);
      const action = actions[index];
      if (action === 'forward' || action === 'back') {
        currentBot.setControlState(action, true);
      } else if (action === 'jump') {
        currentBot.setControlState('jump', true);
        jumpTimer = setTimeout(() => {
          jumpTimer = null;
          if (bot === currentBot && currentBot.entity) {
            try { currentBot.setControlState('jump', false); } catch (_) {}
          }
        }, JUMP_DURATION_MS);
      }
      index = (index + 1) % actions.length;
      movementTimer = setTimeout(nextAction, AFK_INTERVAL_MS);
    } catch (error) {
      log(`[AFK] Movement stopped: ${error.message}`);
    }
  }

  nextAction();
}

// Minecraft 26.3 may require client_tick_end after movement packets.
function applyClientTickEndPatch(currentBot) {
  currentBot.once('inject_allowed', () => {
    const featureSupported = currentBot.supportFeature
      ? currentBot.supportFeature('sendsClientTickEndPacket')
      : false;
    const targetIs263 = String(currentBot.version || '').startsWith('26.3');
    if ((!featureSupported && !targetIs263) || !currentBot._client) {
      log(`[Protocol] ${currentBot.version || 'unknown'}; no client_tick_end patch applied.`);
      return;
    }

    const client = currentBot._client;
    const originalWrite = client.write.bind(client);
    client.write = (name, packet) => {
      const result = originalWrite(name, packet);
      if (client.state === 'play' && ['position', 'position_look', 'look', 'flying'].includes(name)) {
        try { originalWrite('tick_end', {}); } catch (error) {
          log(`[Protocol] tick_end packet could not be sent: ${error.message}`);
        }
      }
      return result;
    };
    log(`[Protocol] client_tick_end compatibility hook enabled (feature=${featureSupported}, target26.3=${targetIs263}).`);
  });
}

function scheduleReconnect(reason) {
  if (shuttingDown || reconnectTimer) return;
  log(`[Reconnect] ${reason || 'Connection ended'}. Retrying in 10 seconds.`);

  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (shuttingDown) return;

    const oldBot = bot;
    clearMovement();
    bot = null;
    if (oldBot) {
      try { oldBot.end(); } catch (_) {}
    }
    if (useFallbackNext) {
      activeHost = activeHost === HOST ? FALLBACK_HOST : HOST;
      useFallbackNext = false;
    }
    connect();
  }, RECONNECT_DELAY_MS);
}

function connect() {
  if (shuttingDown || bot) return;
  connectionAttempt += 1;
  log(`[Connect] Attempt ${connectionAttempt}: ${activeHost}:${PORT} as ${USERNAME}`);

  let currentBot;
  try {
    currentBot = mineflayer.createBot({
      host: activeHost,
      port: PORT,
      username: USERNAME,
      auth: AUTH,
      version: VERSION,
      viewDistance: VIEW_DISTANCE,
      checkTimeoutInterval: 60_000,
      hideErrors: false
    });
  } catch (error) {
    log(`[Connect] Could not create bot: ${error.message}`);
    scheduleReconnect('Connection setup failed');
    return;
  }

  bot = currentBot;
  let sessionEnded = false;
  let wasKicked = false;
  applyClientTickEndPatch(currentBot);

  currentBot.on('login', () => {
    log(`[Login] Logged in as ${USERNAME}.`);
  });

  currentBot.on('spawn', () => {
    if (bot !== currentBot || sessionEnded) return;
    log(`[Ready] ${USERNAME} spawned on ${activeHost}:${PORT}; AFK movement started.`);
    startAfkMovement(currentBot);
  });

  currentBot.on('kicked', (reason) => {
    let detail;
    try { detail = typeof reason === 'string' ? reason : JSON.stringify(reason); }
    catch (_) { detail = String(reason); }
    wasKicked = true;
    log(`[KICKED] ${detail}`);
    scheduleReconnect('Kicked by server');
  });

  currentBot.on('error', (error) => {
    log(`[ERROR] ${error?.message || error}`);
    if (!wasKicked) useFallbackNext = true;
    // Mineflayer normally follows a fatal connection error with 'end'. This
    // fallback also covers errors where the socket does not close promptly.
    scheduleReconnect('Connection error');
  });

  currentBot.on('end', (reason) => {
    if (sessionEnded || bot !== currentBot) return;
    sessionEnded = true;
    clearMovement();
    if (bot === currentBot) bot = null;
    log(`[Disconnected] ${reason || 'Connection closed'}`);
    if (!wasKicked) useFallbackNext = true;
    scheduleReconnect('Disconnected');
  });
}

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  log(`[Shutdown] ${signal}; stopping bot.`);
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = null;
  clearMovement();
  const currentBot = bot;
  bot = null;
  if (currentBot) {
    try { currentBot.quit('Bot process shutting down'); } catch (_) {
      try { currentBot.end(); } catch (_) {}
    }
  }
  setTimeout(() => process.exit(0), 1000).unref?.();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('uncaughtException', (error) => {
  log(`[FATAL] Uncaught exception: ${error.stack || error.message}`);
  scheduleReconnect('Uncaught exception');
});
process.on('unhandledRejection', (reason) => {
  log(`[ERROR] Unhandled rejection: ${reason?.stack || reason}`);
});

log(`[Startup] Doctor_Doom AFK bot; primary=${HOST}:${PORT}; fallback=${FALLBACK_HOST}:${PORT}; auth=${AUTH}; timezone=Asia/Dhaka.`);
log('[Startup] No sleep schedule or timed AFK breaks. Reconnect interval: exactly 10 seconds.');
connect();
