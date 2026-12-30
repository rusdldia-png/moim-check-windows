'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { buildAttendanceWorkbook } = require('./excel.cjs');

const APP_DIR = __dirname;
const DEFAULT_ADMIN_PORT = 43871;
const DEFAULT_PHONE_PORT = 43872;
const DEFAULT_DATA_DIR = path.resolve(APP_DIR, '..', 'data');

const MAX_JSON_BODY = 1024 * 1024;           // 1 MB for normal JSON endpoints
const MAX_PHONE_JSON_BODY = 8 * 1024;        // 8 KB for phone check-in
const MAX_OCR_JSON_BODY = 12 * 1024 * 1024;  // 12 MB JSON wrapper for 8 MB binary base64
const MAX_OCR_IMAGE_BYTES = 8 * 1024 * 1024; // 8 MB decoded image limit
const OCR_TIMEOUT_MS = 20000;                // 20 seconds OCR timeout
const OCR_MAX_STDOUT = 2 * 1024 * 1024;      // 2 MB stdout cap

const PHONE_REQ_LIMIT = 40;
const PHONE_REQ_WINDOW_MS = 60 * 1000;
const PHONE_FAIL_LIMIT = 8;
const PHONE_FAIL_WINDOW_MS = 10 * 60 * 1000;

const ADMIN_STATIC_FILES = Object.freeze({
  '/': { file: 'index.html', contentType: 'text/html; charset=utf-8' },
  '/index.html': { file: 'index.html', contentType: 'text/html; charset=utf-8' },
  '/style.css': { file: 'style.css', contentType: 'text/css; charset=utf-8' },
  '/admin.js': { file: 'admin.js', contentType: 'application/javascript; charset=utf-8' },
});

const ADMIN_SECURITY_HEADERS = Object.freeze({
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
});

const PHONE_SECURITY_HEADERS = Object.freeze({
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy':
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
});

function formatLocalDate(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatLocalMonth(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function hasControlChars(str) {
  return /[\x00-\x1f\x7f]/.test(str);
}

function isPlainObject(val) {
  return val !== null && typeof val === 'object' && !Array.isArray(val);
}

function isPositiveInt(val) {
  return typeof val === 'number' && Number.isInteger(val) && val > 0 && val <= Number.MAX_SAFE_INTEGER;
}

function isValidMonthString(str) {
  if (typeof str !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(str)) return false;
  const year = Number(str.slice(0, 4));
  return year >= 1900 && year <= 2100;
}

function isValidDateString(str) {
  if (typeof str !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(str)) return false;
  const [y, m, d] = str.split('-').map(Number);
  if (y < 1900 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function isValidTimeString(str) {
  return typeof str === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(str);
}

function isValidIPv4(ip) {
  if (typeof ip !== 'string') return false;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return false;
  for (let i = 1; i <= 4; i += 1) {
    const n = Number(m[i]);
    if (n < 0 || n > 255) return false;
  }
  return true;
}

function isPrivateIPv4(ip) {
  if (!isValidIPv4(ip)) return false;
  const [a, b] = ip.split('.').map(Number);
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

function isLoopbackRemote(addr) {
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function getPrivateIPv4Addresses(extraTestAddresses = []) {
  const found = new Set();
  const nets = os.networkInterfaces();
  for (const list of Object.values(nets)) {
    if (!Array.isArray(list)) continue;
    for (const iface of list) {
      if (!iface || iface.internal) continue;
      if (iface.family !== 'IPv4' && iface.family !== 4) continue;
      if (isPrivateIPv4(iface.address)) {
        found.add(iface.address);
      }
    }
  }
  if (Array.isArray(extraTestAddresses)) {
    for (const addr of extraTestAddresses) {
      if (isValidIPv4(addr)) {
        found.add(addr);
      }
    }
  }

  const rank = (ip) => {
    if (ip.startsWith('192.168.')) return 0;
    if (ip.startsWith('10.')) return 1;
    if (ip.startsWith('172.')) return 2;
    return 3;
  };

  return Array.from(found).sort((a, b) => {
    const diff = rank(a) - rank(b);
    return diff !== 0 ? diff : a.localeCompare(b);
  });
}

function timingSafeTokenMatch(expected, actual) {
  if (typeof expected !== 'string' || typeof actual !== 'string') return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(actual, 'utf8');
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

function hashDeviceKey(rawKey) {
  return crypto.createHash('sha256').update(rawKey, 'utf8').digest('hex');
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    ...ADMIN_SECURITY_HEADERS,
    ...extraHeaders,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
  });
  res.end(body);
}

function sendPhoneJson(res, status, payload, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    ...PHONE_SECURITY_HEADERS,
    ...extraHeaders,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
  });
  res.end(body);
}

function readJsonBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;

    const fail = (status, message) => {
      if (settled) return;
      settled = true;
      const err = new Error(message);
      err.httpStatus = status;
      reject(err);
    };

    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        req.pause();
        fail(413, '요청 데이터 크기가 허용 한도를 초과했습니다.');
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        const err = new Error('요청 본문이 비어 있습니다.');
        err.httpStatus = 400;
        reject(err);
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (!isPlainObject(parsed)) {
          const err = new Error('JSON 객체 형식으로 요청해 주세요.');
          err.httpStatus = 400;
          reject(err);
          return;
        }
        resolve(parsed);
      } catch (_) {
        const err = new Error('올바른 JSON 형식이 아닙니다.');
        err.httpStatus = 400;
        reject(err);
      }
    });

    req.on('error', () => {
      fail(400, '요청을 읽는 중 오류가 발생했습니다.');
    });
  });
}

function runInTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch (_) {}
    throw err;
  }
}

function initDatabase(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, 'moim.db');
  const db = new DatabaseSync(dbPath);

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS members (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      joined TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
      pin TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      date TEXT NOT NULL,
      time TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_events_date ON events(date, time, id);

    CREATE TABLE IF NOT EXISTS marks (
      event_id INTEGER NOT NULL,
      member_id INTEGER NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('P', 'A', 'X')),
      source TEXT NOT NULL CHECK (source IN ('QR', '수동', '명단')),
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (event_id, member_id),
      FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
      FOREIGN KEY (member_id) REFERENCES members(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS device_keys (
      token_hash TEXT PRIMARY KEY,
      member_id INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (member_id) REFERENCES members(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_device_keys_member ON device_keys(member_id);

    INSERT OR IGNORE INTO settings (key, value) VALUES ('club', '');
    INSERT OR IGNORE INTO settings (key, value) VALUES ('goal', '2');
  `);

  return { db, dbPath };
}

function generateUniquePin(db, excludePin = null) {
  const checkStmt = db.prepare('SELECT 1 FROM members WHERE pin = ?');
  for (let i = 0; i < 200; i += 1) {
    const pin = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    if (excludePin !== null && pin === excludePin) continue;
    if (!checkStmt.get(pin)) return pin;
  }
  throw new Error('고유 출석번호를 생성하지 못했습니다.');
}

function issueDeviceKey(db, memberId) {
  const rawKey = crypto.randomBytes(32).toString('base64url');
  const hash = hashDeviceKey(rawKey);
  const now = Date.now();
  db.prepare('INSERT INTO device_keys (token_hash, member_id, created_at) VALUES (?, ?, ?)').run(
    hash,
    memberId,
    now
  );
  // Retain up to 5 most recent device keys per member to prevent unbounded growth
  db.prepare(`
    DELETE FROM device_keys
    WHERE member_id = ?
      AND token_hash NOT IN (
        SELECT token_hash FROM device_keys
        WHERE member_id = ?
        ORDER BY created_at DESC
        LIMIT 5
      )
  `).run(memberId, memberId);
  return rawKey;
}

function closeServerCleanly(srv) {
  if (!srv) return Promise.resolve();
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (!done) {
        done = true;
        resolve();
      }
    };
    try {
      srv.close(finish);
      if (typeof srv.closeAllConnections === 'function') {
        srv.closeAllConnections();
      }
    } catch (_) {
      finish();
    }
    setTimeout(finish, 1500).unref();
  });
}

function loadQrGenerator() {
  const qrPath = path.join(APP_DIR, 'qrcode.js');
  if (!fs.existsSync(qrPath)) return null;
  const mod = require(qrPath);
  if (typeof mod === 'function') return mod;
  if (mod && typeof mod.default === 'function') return mod.default;
  return null;
}

function decodeImageDataUrl(dataUrl) {
  if (typeof dataUrl !== 'string') {
    return { error: '이미지 데이터가 올바르지 않습니다. 명단을 직접 입력해 주세요.', status: 400 };
  }
  const m = /^data:image\/(png|jpeg|jpg);base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl.trim());
  if (!m) {
    return { error: 'PNG 또는 JPG 이미지 형식만 지원합니다. 명단을 직접 입력해 주세요.', status: 400 };
  }
  const base64Clean = m[2].replace(/\s+/g, '');
  if (!base64Clean) {
    return { error: '이미지 데이터가 비어 있습니다. 명단을 직접 입력해 주세요.', status: 400 };
  }
  const estimatedBytes = Math.floor((base64Clean.length * 3) / 4);
  if (estimatedBytes > MAX_OCR_IMAGE_BYTES + 4) {
    return { error: '이미지 크기는 8MB 이하만 지원합니다. 크기를 줄이거나 명단을 직접 입력해 주세요.', status: 413 };
  }
  const buf = Buffer.from(base64Clean, 'base64');
  if (buf.length === 0) {
    return { error: '이미지 데이터를 해석하지 못했습니다. 명단을 직접 입력해 주세요.', status: 400 };
  }
  if (buf.length > MAX_OCR_IMAGE_BYTES) {
    return { error: '이미지 크기는 8MB 이하만 지원합니다. 크기를 줄이거나 명단을 직접 입력해 주세요.', status: 413 };
  }
  const isPng =
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a;
  const isJpeg = buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  if (!isPng && !isJpeg) {
    return { error: '유효한 PNG 또는 JPG 이미지 파일이 아닙니다. 명단을 직접 입력해 주세요.', status: 400 };
  }
  return { buffer: buf };
}

function runOcrProcess(imageBuffer) {
  return new Promise((resolve) => {
    const ocrPath = path.join(APP_DIR, 'Ocr.exe');
    if (!fs.existsSync(ocrPath)) {
      resolve({
        status: 503,
        error: '글자 인식 프로그램(Ocr.exe)을 찾을 수 없습니다. 명단을 직접 입력해 주세요.',
      });
      return;
    }

    let child;
    try {
      child = spawn(ocrPath, [], {
        cwd: APP_DIR,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (_) {
      resolve({
        status: 500,
        error: '글자 인식 프로그램을 실행하지 못했습니다. 명단을 직접 입력해 주세요.',
      });
      return;
    }

    let settled = false;
    const stdoutChunks = [];
    let stdoutBytes = 0;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch (_) {}
      finish({
        status: 504,
        error: '글자 인식 시간이 초과되었습니다. 잠시 후 다시 시도하거나 명단을 직접 입력해 주세요.',
      });
    }, OCR_TIMEOUT_MS);
    timer.unref();

    child.on('error', () => {
      finish({
        status: 500,
        error: '글자 인식 프로그램 실행 중 오류가 발생했습니다. 명단을 직접 입력해 주세요.',
      });
    });

    child.stdout.on('data', (chunk) => {
      if (settled) return;
      stdoutBytes += chunk.length;
      if (stdoutBytes > OCR_MAX_STDOUT) {
        try {
          child.kill('SIGKILL');
        } catch (_) {}
        finish({
          status: 502,
          error: '글자 인식 결과가 너무 큽니다. 명단을 직접 입력해 주세요.',
        });
        return;
      }
      stdoutChunks.push(chunk);
    });

    // Drain stderr silently so child never blocks on pipe buffer (never log sensitive text)
    child.stderr.on('data', () => {});

    child.stdin.on('error', () => {});

    child.on('close', (code) => {
      if (settled) return;
      if (code !== 0) {
        finish({
          status: 502,
          error: '이미지에서 글자를 인식하지 못했습니다. 선명한 사진으로 다시 시도하거나 명단을 직접 입력해 주세요.',
        });
        return;
      }
      const rawText = Buffer.concat(stdoutChunks).toString('utf8').replace(/^\uFEFF/, '').trim();
      try {
        const parsed = JSON.parse(rawText);
        if (!Array.isArray(parsed)) {
          finish({
            status: 502,
            error: '글자 인식 결과 형식이 올바르지 않습니다. 명단을 직접 입력해 주세요.',
          });
          return;
        }
        const lines = parsed
          .filter((item) => typeof item === 'string')
          .map((item) => item.trim())
          .filter(Boolean)
          .slice(0, 2000);
        finish({ status: 200, lines });
      } catch (_) {
        finish({
          status: 502,
          error: '글자 인식 결과를 해석하지 못했습니다. 명단을 직접 입력해 주세요.',
        });
      }
    });

    try {
      child.stdin.end(imageBuffer);
    } catch (_) {
      finish({
        status: 500,
        error: '글자 인식 프로그램에 이미지를 전달하지 못했습니다. 명단을 직접 입력해 주세요.',
      });
    }
  });
}

async function startServer(options = {}) {
  const adminPort = Number.isInteger(options.port) && options.port >= 0 && options.port <= 65535
    ? options.port
    : DEFAULT_ADMIN_PORT;
  const phonePort = Number.isInteger(options.phonePort) && options.phonePort >= 0 && options.phonePort <= 65535
    ? options.phonePort
    : DEFAULT_PHONE_PORT;
  const dataDir = options.dataDir ? path.resolve(options.dataDir) : DEFAULT_DATA_DIR;
  // Programmatic test-only injection; never exposed via env vars or CLI runtime mode.
  const testAddresses = Array.isArray(options.testAddresses) ? options.testAddresses.slice() : [];
  const exitOnQuit = Boolean(options.exitOnQuit);

  const { db, dbPath } = initDatabase(dataDir);

  let activeSession = null;
  let sessionQueue = Promise.resolve();
  let shuttingDown = false;
  let actualAdminPort = adminPort;

  function withSessionLock(task) {
    const next = sessionQueue.then(task, task);
    sessionQueue = next.catch(() => {});
    return next;
  }

  function getSettings() {
    const rows = db.prepare('SELECT key, value FROM settings').all();
    let club = '';
    let goal = 2;
    for (const row of rows) {
      if (row.key === 'club') club = row.value;
      if (row.key === 'goal') {
        const parsed = Number.parseInt(row.value, 10);
        if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 31) {
          goal = parsed;
        }
      }
    }
    return { club, goal };
  }

  function getStateData(monthStr) {
    const { club, goal } = getSettings();
    const memberRows = db
      .prepare('SELECT id, name, joined, active, pin FROM members ORDER BY id ASC')
      .all();
    const members = memberRows.map((r) => ({
      id: Number(r.id),
      name: r.name,
      joined: r.joined,
      active: Boolean(r.active),
      pin: r.pin,
    }));

    const eventRows = db
      .prepare('SELECT id, title, date, time FROM events WHERE substr(date, 1, 7) = ? ORDER BY date ASC, time ASC, id ASC')
      .all(monthStr);

    const eventsById = new Map();
    const events = eventRows.map((r) => {
      const ev = {
        id: Number(r.id),
        title: r.title,
        date: r.date,
        time: r.time,
        marks: {},
        sources: {},
      };
      eventsById.set(ev.id, ev);
      return ev;
    });

    if (events.length > 0) {
      const markRows = db
        .prepare(`
          SELECT m.event_id, m.member_id, m.status, m.source
          FROM marks m
          INNER JOIN events e ON e.id = m.event_id
          WHERE substr(e.date, 1, 7) = ?
        `)
        .all(monthStr);

      for (const mr of markRows) {
        const ev = eventsById.get(Number(mr.event_id));
        if (!ev) continue;
        const mKey = String(mr.member_id);
        ev.marks[mKey] = mr.status;
        ev.sources[mKey] = mr.source;
      }
    }

    const liveSession = getValidActiveSession();
    const session = liveSession
      ? {
          eventId: liveSession.eventId,
          url: liveSession.url,
          endsAt: liveSession.endsAt,
        }
      : null;

    return {
      club,
      goal,
      today: formatLocalDate(),
      month: monthStr,
      members,
      events,
      session,
      addresses: getPrivateIPv4Addresses(testAddresses),
    };
  }

  async function closeSessionInternal(onlyIfMatching = null) {
    const target = activeSession;
    if (!target) return;
    if (onlyIfMatching && target !== onlyIfMatching) return;
    activeSession = null;
    if (target.timer) {
      clearTimeout(target.timer);
      target.timer = null;
    }
    await closeServerCleanly(target.server);
  }

  function getValidActiveSession() {
    if (!activeSession) return null;
    if (Date.now() >= activeSession.endsAt) {
      const expired = activeSession;
      withSessionLock(() => closeSessionInternal(expired));
      return null;
    }
    return activeSession;
  }

  function checkRateLimit(bucketMap, ip, limit, windowMs) {
    const now = Date.now();
    const cutoff = now - windowMs;
    const list = bucketMap.get(ip) || [];
    const recent = list.filter((ts) => ts > cutoff);
    if (recent.length > 0) {
      bucketMap.set(ip, recent);
    } else {
      bucketMap.delete(ip);
    }
    return { count: recent.length, exceeded: recent.length >= limit, recent };
  }

  function recordRateLimit(bucketMap, ip, windowMs) {
    const now = Date.now();
    const cutoff = now - windowMs;
    const list = bucketMap.get(ip) || [];
    const recent = list.filter((ts) => ts > cutoff);
    recent.push(now);
    bucketMap.set(ip, recent);
  }

  function sendPhoneClosedPage(req, res, status, message) {
    const accept = String(req.headers.accept || '');
    if (req.method === 'GET' && accept.includes('text/html')) {
      const safeMsg = message
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
      const html = `<!DOCTYPE html><html lang="ko"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>모임체크</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px;background:#F4F8F8;color:#142424;font-family:'Malgun Gothic',system-ui,sans-serif}.box{max-width:380px;width:100%;background:#fff;border:1px solid #D7E5E5;border-radius:18px;padding:28px 22px;text-align:center;box-shadow:0 10px 28px rgba(15,92,92,.08)}h1{margin:0 0 10px;font-size:19px;color:#0F5C5C}p{margin:0;font-size:14px;color:#526868;line-height:1.6}</style></head><body><div class="box"><h1>모임체크</h1><p>${safeMsg}</p></div></body></html>`;
      const buf = Buffer.from(html, 'utf8');
      res.writeHead(status, {
        ...PHONE_SECURITY_HEADERS,
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': buf.length,
      });
      res.end(buf);
      return;
    }
    sendPhoneJson(res, status, { error: message });
  }

  async function handlePhoneRequest(req, res) {
    const sess = getValidActiveSession();
    if (!sess) {
      sendPhoneClosedPage(req, res, 410, '출석 접수가 종료되었거나 유효 시간이 만료되었습니다.');
      return;
    }

    const hostHeader = String(req.headers.host || '').toLowerCase();
    const expectedHost = `${sess.address}:${sess.port}`.toLowerCase();
    if (!hostHeader || hostHeader !== expectedHost) {
      sendPhoneJson(res, 403, { error: '허용되지 않은 접근입니다.' });
      return;
    }

    let pathname;
    try {
      pathname = new URL(req.url, `http://${expectedHost}`).pathname;
    } catch (_) {
      sendPhoneJson(res, 400, { error: '잘못된 요청 경로입니다.' });
      return;
    }

    // Strictly allow ONLY /c/<token>, /c/<token>/info, /c/<token>/checkin, /c/<token>/forget.
    // All admin paths, member lists, backups, static admin assets are strictly 404.
    const segments = pathname.split('/').filter(Boolean);
    if (segments.length < 2 || segments.length > 3 || segments[0] !== 'c') {
      sendPhoneClosedPage(req, res, 404, '유효하지 않거나 종료된 출석 링크입니다.');
      return;
    }

    if (!timingSafeTokenMatch(sess.token, segments[1])) {
      sendPhoneClosedPage(req, res, 404, '유효하지 않거나 종료된 출석 링크입니다.');
      return;
    }

    const clientIp = req.socket.remoteAddress || 'unknown';
    const reqCheck = checkRateLimit(sess.rateLimit.reqs, clientIp, PHONE_REQ_LIMIT, PHONE_REQ_WINDOW_MS);
    if (reqCheck.exceeded) {
      sendPhoneJson(
        res,
        429,
        { error: '요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.' },
        { 'Retry-After': '60' }
      );
      return;
    }
    recordRateLimit(sess.rateLimit.reqs, clientIp, PHONE_REQ_WINDOW_MS);

    const sub = segments[2] || '';

    if (req.method === 'GET' && sub === '') {
      let htmlBuf;
      try {
        htmlBuf = fs.readFileSync(path.join(APP_DIR, 'phone.html'));
      } catch (_) {
        sendPhoneJson(res, 500, { error: '모바일 출석 화면을 불러오지 못했습니다.' });
        return;
      }
      res.writeHead(200, {
        ...PHONE_SECURITY_HEADERS,
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': htmlBuf.length,
      });
      res.end(htmlBuf);
      return;
    }

    if (req.method === 'GET' && sub === 'info') {
      const ev = db
        .prepare('SELECT title, date, time FROM events WHERE id = ?')
        .get(sess.eventId);
      if (!ev) {
        sendPhoneJson(res, 404, { error: '모임 정보를 찾을 수 없습니다.' });
        return;
      }
      const { club } = getSettings();
      sendPhoneJson(res, 200, {
        club,
        event: {
          title: ev.title,
          date: ev.date,
          time: ev.time,
        },
        endsAt: sess.endsAt,
      });
      return;
    }

    if (req.method === 'POST' && (sub === 'checkin' || sub === 'forget')) {
      const expectedOrigin = `http://${expectedHost}`;
      if (req.headers.origin !== undefined && req.headers.origin.toLowerCase() !== expectedOrigin) {
        sendPhoneJson(res, 403, { error: '허용되지 않은 출처의 요청입니다.' });
        return;
      }
      if (req.headers['x-moim-phone'] !== '1') {
        sendPhoneJson(res, 403, { error: '허용되지 않은 요청입니다.' });
        return;
      }
      const ct = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      if (ct !== 'application/json') {
        sendPhoneJson(res, 415, { error: 'JSON 형식으로 요청해 주세요.' });
        return;
      }

      let body;
      try {
        body = await readJsonBody(req, MAX_PHONE_JSON_BODY);
      } catch (err) {
        sendPhoneJson(res, err.httpStatus || 400, { error: err.message });
        return;
      }

      if (sub === 'forget') {
        if (typeof body.deviceKey === 'string' && /^[A-Za-z0-9_-]{32,128}$/.test(body.deviceKey)) {
          const hash = hashDeviceKey(body.deviceKey);
          db.prepare('DELETE FROM device_keys WHERE token_hash = ?').run(hash);
        }
        sendPhoneJson(res, 200, { ok: true });
        return;
      }

      // POST /c/:token/checkin
      const failCheck = checkRateLimit(sess.rateLimit.fails, clientIp, PHONE_FAIL_LIMIT, PHONE_FAIL_WINDOW_MS);
      if (failCheck.exceeded) {
        sendPhoneJson(
          res,
          429,
          { error: '출석번호 입력 오류가 반복되어 잠시 제한되었습니다. 잠시 후 다시 시도해 주세요.' },
          { 'Retry-After': '300' }
        );
        return;
      }

      // Re-check session validity before DB write
      if (!activeSession || activeSession !== sess || Date.now() >= sess.endsAt) {
        sendPhoneJson(res, 410, { error: '출석 접수 시간이 만료되었거나 종료되었습니다.' });
        return;
      }

      const hasPin = typeof body.pin === 'string' && body.pin.length > 0;
      const hasDeviceKey = typeof body.deviceKey === 'string' && body.deviceKey.length > 0;

      if ((!hasPin && !hasDeviceKey) || (hasPin && hasDeviceKey)) {
        recordRateLimit(sess.rateLimit.fails, clientIp, PHONE_FAIL_WINDOW_MS);
        sendPhoneJson(res, 400, { error: '6자리 숫자 출석번호를 입력해 주세요.' });
        return;
      }

      let member = null;
      let usedPin = false;

      if (hasDeviceKey) {
        if (!/^[A-Za-z0-9_-]{32,128}$/.test(body.deviceKey)) {
          recordRateLimit(sess.rateLimit.fails, clientIp, PHONE_FAIL_WINDOW_MS);
          sendPhoneJson(res, 401, {
            error: '저장된 기기 정보가 올바르지 않습니다. 6자리 출석번호를 입력해 주세요.',
            invalidDevice: true,
          });
          return;
        }
        const hash = hashDeviceKey(body.deviceKey);
        const row = db
          .prepare(`
            SELECT m.id, m.name, m.active
            FROM device_keys d
            INNER JOIN members m ON m.id = d.member_id
            WHERE d.token_hash = ?
          `)
          .get(hash);

        if (!row) {
          recordRateLimit(sess.rateLimit.fails, clientIp, PHONE_FAIL_WINDOW_MS);
          sendPhoneJson(res, 401, {
            error: '저장된 기기 정보가 만료되었거나 출석번호가 재발급되었습니다. 새 6자리 출석번호를 입력해 주세요.',
            invalidDevice: true,
          });
          return;
        }
        if (!row.active) {
          recordRateLimit(sess.rateLimit.fails, clientIp, PHONE_FAIL_WINDOW_MS);
          sendPhoneJson(res, 401, {
            error: '현재 출석할 수 없는 회원 상태입니다. 운영진에게 문의해 주세요.',
            invalidDevice: true,
          });
          return;
        }
        member = { id: Number(row.id), name: row.name };
      } else {
        usedPin = true;
        if (!/^\d{6}$/.test(body.pin)) {
          recordRateLimit(sess.rateLimit.fails, clientIp, PHONE_FAIL_WINDOW_MS);
          sendPhoneJson(res, 400, { error: '6자리 숫자 출석번호를 정확히 입력해 주세요.' });
          return;
        }
        const row = db
          .prepare('SELECT id, name, active FROM members WHERE pin = ?')
          .get(body.pin);
        if (!row || !row.active) {
          recordRateLimit(sess.rateLimit.fails, clientIp, PHONE_FAIL_WINDOW_MS);
          sendPhoneJson(res, 401, {
            error: '출석번호가 올바르지 않거나 출석할 수 없는 상태입니다. 운영진에게 문의해 주세요.',
          });
          return;
        }
        member = { id: Number(row.id), name: row.name };
      }

      const remember = usedPin && body.remember !== false;

      let outcome;
      try {
        outcome = runInTransaction(db, () => {
          const evExists = db.prepare('SELECT 1 FROM events WHERE id = ?').get(sess.eventId);
          if (!evExists) {
            return { httpStatus: 404, payload: { error: '해당 모임을 찾을 수 없습니다.' } };
          }
          const existing = db
            .prepare('SELECT status, source FROM marks WHERE event_id = ? AND member_id = ?')
            .get(sess.eventId, member.id);

          if (existing) {
            if (existing.status === 'A') {
              return {
                httpStatus: 409,
                payload: {
                  error: '운영진이 이미 불참으로 기록한 모임입니다. 변경이 필요하시면 운영진에게 문의해 주세요.',
                  protected: true,
                },
              };
            }
            if (existing.status === 'X') {
              return {
                httpStatus: 409,
                payload: {
                  error: '운영진이 이미 제외로 기록한 모임입니다. 변경이 필요하시면 운영진에게 문의해 주세요.',
                  protected: true,
                },
              };
            }
            // Existing 'P': duplicate-safe, preserve original source without overwriting
            const newDeviceKey = remember ? issueDeviceKey(db, member.id) : undefined;
            const payload = {
              ok: true,
              status: 'already',
              memberName: member.name,
              message: `${member.name}님은 이미 출석 처리되어 있습니다.`,
            };
            if (newDeviceKey) payload.deviceKey = newDeviceKey;
            return { httpStatus: 200, payload };
          }

          db.prepare(
            'INSERT INTO marks (event_id, member_id, status, source, updated_at) VALUES (?, ?, ?, ?, ?)'
          ).run(sess.eventId, member.id, 'P', 'QR', Date.now());

          const newDeviceKey = remember ? issueDeviceKey(db, member.id) : undefined;
          const payload = {
            ok: true,
            status: 'checked',
            memberName: member.name,
            message: `${member.name}님, 출석이 완료되었습니다.`,
          };
          if (newDeviceKey) payload.deviceKey = newDeviceKey;
          return { httpStatus: 200, payload };
        });
      } catch (_) {
        sendPhoneJson(res, 500, { error: '출석 처리 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.' });
        return;
      }

      sendPhoneJson(res, outcome.httpStatus, outcome.payload);
      return;
    }

    sendPhoneJson(res, 404, { error: '유효하지 않은 요청입니다.' });
  }

  async function openSession(eventId, address, minutes) {
    return withSessionLock(async () => {
      if (shuttingDown) {
        const err = new Error('서버가 종료 중입니다.');
        err.httpStatus = 503;
        throw err;
      }

      // Immediately close and invalidate any existing session before opening a new one
      await closeSessionInternal();

      const token = crypto.randomBytes(24).toString('base64url');
      const phoneServer = http.createServer((req, res) => {
        Promise.resolve(handlePhoneRequest(req, res)).catch(() => {
          if (!res.headersSent) {
            sendPhoneJson(res, 500, { error: '요청을 처리하는 중 오류가 발생했습니다.' });
          }
        });
      });

      try {
        await new Promise((resolve, reject) => {
          const onError = (err) => {
            phoneServer.removeListener('listening', onListen);
            reject(err);
          };
          const onListen = () => {
            phoneServer.removeListener('error', onError);
            resolve();
          };
          phoneServer.once('error', onError);
          phoneServer.once('listening', onListen);
          phoneServer.listen(phonePort, address);
        });
      } catch (err) {
        await closeServerCleanly(phoneServer);
        const wrapped = new Error(
          err && err.code === 'EADDRINUSE'
            ? `출석 접수 포트(${phonePort})가 이미 사용 중입니다. 잠시 후 다시 시도해 주세요.`
            : '선택한 네트워크 주소에서 출석 접수 서버를 열 수 없습니다.'
        );
        wrapped.httpStatus = err && err.code === 'EADDRINUSE' ? 409 : 500;
        throw wrapped;
      }

      const boundPort = phoneServer.address().port;
      const endsAt = Date.now() + minutes * 60 * 1000;
      const sessionObj = {
        eventId,
        address,
        port: boundPort,
        token,
        url: `http://${address}:${boundPort}/c/${token}`,
        endsAt,
        server: phoneServer,
        timer: null,
        rateLimit: {
          reqs: new Map(),
          fails: new Map(),
        },
      };

      sessionObj.timer = setTimeout(() => {
        withSessionLock(() => closeSessionInternal(sessionObj));
      }, minutes * 60 * 1000);
      sessionObj.timer.unref();

      activeSession = sessionObj;
      return sessionObj;
    });
  }

  function validateAdminRequest(req, res) {
    if (!isLoopbackRemote(req.socket.remoteAddress)) {
      sendJson(res, 403, { error: '로컬 관리자 접속만 허용됩니다.' });
      return false;
    }

    const hostRaw = req.headers.host;
    if (typeof hostRaw !== 'string' || !hostRaw) {
      sendJson(res, 403, { error: '허용되지 않은 호스트 요청입니다.' });
      return false;
    }
    const hostLower = hostRaw.toLowerCase();
    const allowedHosts = new Set([
      `127.0.0.1:${actualAdminPort}`,
      `localhost:${actualAdminPort}`,
    ]);
    if (!allowedHosts.has(hostLower)) {
      sendJson(res, 403, { error: '허용되지 않은 호스트 접근입니다.' });
      return false;
    }

    const expectedOrigin = `http://${hostLower}`;

    if (req.headers.origin !== undefined) {
      if (String(req.headers.origin).toLowerCase() !== expectedOrigin) {
        sendJson(res, 403, { error: '동일 출처 요청만 허용됩니다.' });
        return false;
      }
    }

    const secFetchSite = req.headers['sec-fetch-site'];
    if (secFetchSite !== undefined) {
      const sfs = String(secFetchSite).toLowerCase();
      if (req.method === 'GET' || req.method === 'HEAD') {
        if (sfs !== 'same-origin' && sfs !== 'none') {
          sendJson(res, 403, { error: '교차 출처 요청은 차단됩니다.' });
          return false;
        }
      } else if (sfs !== 'same-origin') {
        sendJson(res, 403, { error: '교차 출처 요청은 차단됩니다.' });
        return false;
      }
    }

    if (req.headers.origin === undefined && req.headers.referer !== undefined) {
      const refLower = String(req.headers.referer).toLowerCase();
      if (refLower !== expectedOrigin && !refLower.startsWith(`${expectedOrigin}/`)) {
        sendJson(res, 403, { error: '동일 출처 요청만 허용됩니다.' });
        return false;
      }
    }

    if (req.method === 'POST') {
      if (req.headers['x-moim'] !== '1') {
        sendJson(res, 403, { error: '필수 보안 헤더(X-Moim)가 누락되었습니다.' });
        return false;
      }
      const ct = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      if (ct !== 'application/json') {
        sendJson(res, 415, { error: 'JSON 형식(application/json)으로 요청해 주세요.' });
        return false;
      }
    } else if (req.method !== 'GET') {
      sendJson(res, 405, { error: '허용되지 않은 요청 방식입니다.' });
      return false;
    }

    return true;
  }

  function createBackupSnapshotBuffer() {
    const tmpName = `backup-${crypto.randomBytes(8).toString('hex')}.db`;
    const tmpPath = path.join(dataDir, tmpName);
    const sqlPath = tmpPath.replace(/\\/g, '/').replace(/'/g, "''");
    try {
      db.exec(`VACUUM INTO '${sqlPath}'`);
      return fs.readFileSync(tmpPath);
    } catch (_) {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      return fs.readFileSync(dbPath);
    } finally {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch (_) {}
    }
  }

  async function shutdownAll() {
    if (shuttingDown) return;
    shuttingDown = true;
    await withSessionLock(() => closeSessionInternal());
    await closeServerCleanly(adminServer);
    try {
      db.close();
    } catch (_) {}
  }

  async function handleAdminRequest(req, res) {
    if (!validateAdminRequest(req, res)) return;

    let parsedUrl;
    try {
      parsedUrl = new URL(req.url, `http://127.0.0.1:${actualAdminPort}`);
    } catch (_) {
      sendJson(res, 400, { error: '잘못된 요청 경로입니다.' });
      return;
    }

    const pathname = parsedUrl.pathname;

    // 1. Static allowlist (GET only)
    if (req.method === 'GET') {
      if (pathname === '/favicon.ico') {
        res.writeHead(204, ADMIN_SECURITY_HEADERS);
        res.end();
        return;
      }

      if (Object.prototype.hasOwnProperty.call(ADMIN_STATIC_FILES, pathname)) {
        const entry = ADMIN_STATIC_FILES[pathname];
        const fullPath = path.join(APP_DIR, entry.file);
        let fileBuf;
        try {
          fileBuf = fs.readFileSync(fullPath);
        } catch (_) {
          sendJson(res, 404, { error: '요청한 화면 파일을 찾을 수 없습니다.' });
          return;
        }
        res.writeHead(200, {
          ...ADMIN_SECURITY_HEADERS,
          'Content-Type': entry.contentType,
          'Content-Length': fileBuf.length,
        });
        res.end(fileBuf);
        return;
      }

      if (pathname === '/api/state') {
        const monthParam = parsedUrl.searchParams.get('month');
        const monthStr = monthParam === null || monthParam === '' ? formatLocalMonth() : monthParam;
        if (!isValidMonthString(monthStr)) {
          sendJson(res, 400, { error: '조회할 연월 형식(YYYY-MM)이 올바르지 않습니다.' });
          return;
        }
        const state = getStateData(monthStr);
        sendJson(res, 200, state);
        return;
      }

      if (pathname === '/api/qr.svg') {
        const sess = getValidActiveSession();
        if (!sess) {
          sendJson(res, 404, { error: '진행 중인 QR 출석 접수가 없습니다.' });
          return;
        }
        let qrFactory = null;
        try {
          qrFactory = loadQrGenerator();
        } catch (_) {
          qrFactory = null;
        }
        if (!qrFactory) {
          sendJson(res, 503, { error: 'QR 생성 모듈(qrcode.js)을 찾을 수 없습니다.' });
          return;
        }
        try {
          const qr = qrFactory(0, 'M');
          qr.addData(sess.url);
          qr.make();
          const svg = qr.createSvgTag(6, 24);
          if (typeof svg !== 'string' || !svg.includes('<svg')) {
            sendJson(res, 500, { error: 'QR 이미지를 생성하지 못했습니다.' });
            return;
          }
          const svgBuf = Buffer.from(svg, 'utf8');
          res.writeHead(200, {
            ...ADMIN_SECURITY_HEADERS,
            'Content-Type': 'image/svg+xml; charset=utf-8',
            'Content-Length': svgBuf.length,
          });
          res.end(svgBuf);
        } catch (_) {
          sendJson(res, 500, { error: 'QR 이미지를 생성하지 못했습니다.' });
        }
        return;
      }

      if (pathname === '/api/excel') {
        const monthParam = parsedUrl.searchParams.get('month');
        const monthStr = monthParam === null || monthParam === '' ? formatLocalMonth() : monthParam;
        if (!isValidMonthString(monthStr)) {
          sendJson(res, 400, { error: '내보낼 연월 형식(YYYY-MM)이 올바르지 않습니다.' });
          return;
        }
        const state = getStateData(monthStr);
        const xlsxBuf = buildAttendanceWorkbook({
          club: state.club,
          goal: state.goal,
          month: state.month,
          members: state.members,
          events: state.events,
        });
        const utf8Filename = encodeURIComponent(`모임체크_${monthStr}.xlsx`);
        res.writeHead(200, {
          ...ADMIN_SECURITY_HEADERS,
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="moim-attendance-${monthStr}.xlsx"; filename*=UTF-8''${utf8Filename}`,
          'Content-Length': xlsxBuf.length,
        });
        res.end(xlsxBuf);
        return;
      }

      if (pathname === '/api/backup') {
        let backupBuf;
        try {
          backupBuf = createBackupSnapshotBuffer();
        } catch (_) {
          sendJson(res, 500, { error: '백업 파일을 생성하지 못했습니다.' });
          return;
        }
        const todayStr = formatLocalDate();
        res.writeHead(200, {
          ...ADMIN_SECURITY_HEADERS,
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': `attachment; filename="moim-backup-${todayStr}.db"`,
          'Content-Length': backupBuf.length,
        });
        res.end(backupBuf);
        return;
      }

      sendJson(res, 404, { error: '요청한 경로를 찾을 수 없습니다.' });
      return;
    }

    // 2. POST APIs
    if (pathname === '/api/ocr') {
      let body;
      try {
        body = await readJsonBody(req, MAX_OCR_JSON_BODY);
      } catch (err) {
        const status = err.httpStatus || 400;
        const msg =
          status === 413
            ? '이미지 크기는 8MB 이하만 지원합니다. 크기를 줄이거나 명단을 직접 입력해 주세요.'
            : `${err.message} 명단을 직접 입력해 주세요.`;
        sendJson(res, status, { error: msg });
        return;
      }

      const decoded = decodeImageDataUrl(body.image);
      if (decoded.error) {
        sendJson(res, decoded.status, { error: decoded.error });
        return;
      }

      const ocrResult = await runOcrProcess(decoded.buffer);
      if (ocrResult.status !== 200) {
        sendJson(res, ocrResult.status, { error: ocrResult.error });
        return;
      }
      sendJson(res, 200, { lines: ocrResult.lines });
      return;
    }

    let body;
    try {
      body = await readJsonBody(req, MAX_JSON_BODY);
    } catch (err) {
      sendJson(res, err.httpStatus || 400, { error: err.message });
      return;
    }

    if (pathname === '/api/settings') {
      if (typeof body.club !== 'string') {
        sendJson(res, 400, { error: '모임 이름을 문자열로 입력해 주세요.' });
        return;
      }
      const club = body.club.trim();
      if (club.length > 60 || hasControlChars(club)) {
        sendJson(res, 400, { error: '모임 이름은 60자 이내의 일반 문자로 입력해 주세요.' });
        return;
      }
      if (typeof body.goal !== 'number' || !Number.isInteger(body.goal) || body.goal < 1 || body.goal > 31) {
        sendJson(res, 400, { error: '월 출석 기준은 1회 이상 31회 이하의 정수로 입력해 주세요.' });
        return;
      }

      runInTransaction(db, () => {
        const stmt = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
        stmt.run('club', club);
        stmt.run('goal', String(body.goal));
      });

      sendJson(res, 200, { ok: true });
      return;
    }

    if (pathname === '/api/members') {
      if (!Array.isArray(body.rows) || body.rows.length === 0 || body.rows.length > 500) {
        sendJson(res, 400, { error: '등록할 회원 목록을 1명 이상 500명 이하로 입력해 주세요.' });
        return;
      }

      const normalized = [];
      for (let i = 0; i < body.rows.length; i += 1) {
        const row = body.rows[i];
        if (!isPlainObject(row) || typeof row.name !== 'string') {
          sendJson(res, 400, { error: `${i + 1}번째 회원 정보가 올바르지 않습니다.` });
          return;
        }
        const name = row.name.trim();
        if (name.length === 0 || name.length > 40 || hasControlChars(name)) {
          sendJson(res, 400, { error: `${i + 1}번째 회원 이름은 1~40자의 일반 문자로 입력해 주세요.` });
          return;
        }
        if (!isValidDateString(row.joined)) {
          sendJson(res, 400, { error: `${i + 1}번째 회원의 가입일(YYYY-MM-DD)이 올바르지 않습니다.` });
          return;
        }
        normalized.push({ name, joined: row.joined });
      }

      runInTransaction(db, () => {
        const insertStmt = db.prepare(
          'INSERT INTO members (name, joined, active, pin, created_at) VALUES (?, ?, 1, ?, ?)'
        );
        const now = Date.now();
        for (const item of normalized) {
          const pin = generateUniquePin(db);
          insertStmt.run(item.name, item.joined, pin, now);
        }
      });

      sendJson(res, 200, { ok: true });
      return;
    }

    if (pathname === '/api/member') {
      if (!isPositiveInt(body.id)) {
        sendJson(res, 400, { error: '회원 번호(id)가 올바르지 않습니다.' });
        return;
      }

      const hasName = body.name !== undefined;
      const hasJoined = body.joined !== undefined;
      const hasActive = body.active !== undefined;
      const hasResetPin = body.resetPin !== undefined;

      if (!hasName && !hasJoined && !hasActive && !hasResetPin) {
        sendJson(res, 400, { error: '변경할 회원 항목을 선택해 주세요.' });
        return;
      }

      let nextName;
      if (hasName) {
        if (typeof body.name !== 'string') {
          sendJson(res, 400, { error: '회원 이름은 문자열로 입력해 주세요.' });
          return;
        }
        nextName = body.name.trim();
        if (nextName.length === 0 || nextName.length > 40 || hasControlChars(nextName)) {
          sendJson(res, 400, { error: '회원 이름은 1~40자의 일반 문자로 입력해 주세요.' });
          return;
        }
      }

      if (hasJoined && !isValidDateString(body.joined)) {
        sendJson(res, 400, { error: '가입일(YYYY-MM-DD) 형식이 올바르지 않습니다.' });
        return;
      }

      if (hasActive && typeof body.active !== 'boolean') {
        sendJson(res, 400, { error: '활성 상태 값이 올바르지 않습니다.' });
        return;
      }

      if (hasResetPin && typeof body.resetPin !== 'boolean') {
        sendJson(res, 400, { error: '출석번호 재발급 값이 올바르지 않습니다.' });
        return;
      }

      const result = runInTransaction(db, () => {
        const existing = db
          .prepare('SELECT id, name, joined, active, pin FROM members WHERE id = ?')
          .get(body.id);
        if (!existing) {
          return { notFound: true };
        }

        const updatedName = hasName ? nextName : existing.name;
        const updatedJoined = hasJoined ? body.joined : existing.joined;
        const updatedActive = hasActive ? (body.active ? 1 : 0) : existing.active;
        const updatedPin = body.resetPin === true ? generateUniquePin(db, existing.pin) : existing.pin;

        db.prepare('UPDATE members SET name = ?, joined = ?, active = ?, pin = ? WHERE id = ?').run(
          updatedName,
          updatedJoined,
          updatedActive,
          updatedPin,
          body.id
        );

        if (body.resetPin === true) {
          db.prepare('DELETE FROM device_keys WHERE member_id = ?').run(body.id);
        }

        return { notFound: false };
      });

      if (result.notFound) {
        sendJson(res, 404, { error: '해당 회원을 찾을 수 없습니다.' });
        return;
      }

      sendJson(res, 200, { ok: true, id: body.id });
      return;
    }

    if (pathname === '/api/event') {
      if (typeof body.title !== 'string') {
        sendJson(res, 400, { error: '모임 제목을 입력해 주세요.' });
        return;
      }
      const title = body.title.trim();
      if (title.length === 0 || title.length > 80 || hasControlChars(title)) {
        sendJson(res, 400, { error: '모임 제목은 1~80자의 일반 문자로 입력해 주세요.' });
        return;
      }
      if (!isValidDateString(body.date)) {
        sendJson(res, 400, { error: '모임 날짜(YYYY-MM-DD) 형식이 올바르지 않습니다.' });
        return;
      }
      if (!isValidTimeString(body.time)) {
        sendJson(res, 400, { error: '모임 시각(HH:mm) 형식이 올바르지 않습니다.' });
        return;
      }

      const isCreate = body.id === undefined || body.id === null || body.id === '';
      if (isCreate) {
        const info = db
          .prepare('INSERT INTO events (title, date, time, created_at) VALUES (?, ?, ?, ?)')
          .run(title, body.date, body.time, Date.now());
        sendJson(res, 200, { ok: true, id: Number(info.lastInsertRowid) });
        return;
      }

      if (!isPositiveInt(body.id)) {
        sendJson(res, 400, { error: '모임 번호(id)가 올바르지 않습니다.' });
        return;
      }

      const resInfo = db
        .prepare('UPDATE events SET title = ?, date = ?, time = ? WHERE id = ?')
        .run(title, body.date, body.time, body.id);

      if (resInfo.changes === 0) {
        sendJson(res, 404, { error: '해당 모임을 찾을 수 없습니다.' });
        return;
      }

      sendJson(res, 200, { ok: true, id: body.id });
      return;
    }

    if (pathname === '/api/mark') {
      if (!isPositiveInt(body.eventId)) {
        sendJson(res, 400, { error: '모임 번호(eventId)가 올바르지 않습니다.' });
        return;
      }
      if (body.source !== '수동' && body.source !== '명단') {
        sendJson(res, 400, { error: '기록 출처는 수동 또는 명단만 허용됩니다.' });
        return;
      }
      if (!Array.isArray(body.rows) || body.rows.length === 0 || body.rows.length > 1000) {
        sendJson(res, 400, { error: '저장할 출석 항목을 1개 이상 입력해 주세요.' });
        return;
      }

      const validStatuses = new Set(['P', 'A', 'X', '']);
      for (let i = 0; i < body.rows.length; i += 1) {
        const r = body.rows[i];
        if (!isPlainObject(r) || !isPositiveInt(r.id) || typeof r.status !== 'string' || !validStatuses.has(r.status)) {
          sendJson(res, 400, { error: `${i + 1}번째 출석 기록 형식이 올바르지 않습니다.` });
          return;
        }
      }

      const outcome = runInTransaction(db, () => {
        const evExists = db.prepare('SELECT 1 FROM events WHERE id = ?').get(body.eventId);
        if (!evExists) {
          return { status: 404, error: '해당 모임을 찾을 수 없습니다.' };
        }

        const checkMemberStmt = db.prepare('SELECT 1 FROM members WHERE id = ?');
        for (const r of body.rows) {
          if (!checkMemberStmt.get(r.id)) {
            return { status: 404, error: '존재하지 않는 회원이 포함되어 있습니다.' };
          }
        }

        const upsertStmt = db.prepare(`
          INSERT INTO marks (event_id, member_id, status, source, updated_at)
          VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(event_id, member_id) DO UPDATE SET
            status = excluded.status,
            source = excluded.source,
            updated_at = excluded.updated_at
        `);
        const deleteStmt = db.prepare('DELETE FROM marks WHERE event_id = ? AND member_id = ?');
        const now = Date.now();

        for (const r of body.rows) {
          if (r.status === '') {
            deleteStmt.run(body.eventId, r.id);
          } else {
            upsertStmt.run(body.eventId, r.id, r.status, body.source, now);
          }
        }

        return { status: 200 };
      });

      if (outcome.status !== 200) {
        sendJson(res, outcome.status, { error: outcome.error });
        return;
      }

      sendJson(res, 200, { ok: true });
      return;
    }

    if (pathname === '/api/open') {
      if (!isPositiveInt(body.eventId)) {
        sendJson(res, 400, { error: '출석 접수를 열 모임을 선택해 주세요.' });
        return;
      }
      if (typeof body.address !== 'string') {
        sendJson(res, 400, { error: '사설망 IP 주소를 선택해 주세요.' });
        return;
      }
      const allowedAddresses = getPrivateIPv4Addresses(testAddresses);
      if (!allowedAddresses.includes(body.address)) {
        sendJson(res, 400, { error: '허용된 사설망 IP 주소만 선택할 수 있습니다.' });
        return;
      }
      if (typeof body.minutes !== 'number' || !Number.isInteger(body.minutes) || body.minutes < 10 || body.minutes > 180) {
        sendJson(res, 400, { error: '출석 접수 시간은 10분 이상 180분 이하로 입력해 주세요.' });
        return;
      }

      const evExists = db.prepare('SELECT 1 FROM events WHERE id = ?').get(body.eventId);
      if (!evExists) {
        sendJson(res, 404, { error: '해당 모임을 찾을 수 없습니다.' });
        return;
      }

      try {
        await openSession(body.eventId, body.address, body.minutes);
      } catch (err) {
        sendJson(res, err.httpStatus || 500, { error: err.message || 'QR 출석 접수를 시작하지 못했습니다.' });
        return;
      }

      sendJson(res, 200, { ok: true });
      return;
    }

    if (pathname === '/api/close') {
      await withSessionLock(() => closeSessionInternal());
      sendJson(res, 200, { ok: true });
      return;
    }

    if (pathname === '/api/quit') {
      res.on('finish', () => {
        setTimeout(() => {
          shutdownAll().finally(() => {
            if (exitOnQuit) {
              process.exit(0);
            }
          });
        }, 80).unref();
      });
      sendJson(res, 200, { ok: true }, { Connection: 'close' });
      return;
    }

    sendJson(res, 404, { error: '요청한 API 경로를 찾을 수 없습니다.' });
  }

  const adminServer = http.createServer((req, res) => {
    Promise.resolve(handleAdminRequest(req, res)).catch(() => {
      if (!res.headersSent) {
        sendJson(res, 500, { error: '서버에서 요청을 처리하는 중 오류가 발생했습니다.' });
      }
    });
  });

  await new Promise((resolve, reject) => {
    adminServer.once('error', reject);
    adminServer.listen(adminPort, '127.0.0.1', () => {
      adminServer.removeListener('error', reject);
      actualAdminPort = adminServer.address().port;
      resolve();
    });
  });

  return {
    adminServer,
    port: actualAdminPort,
    dataDir,
    close: shutdownAll,
  };
}

if (require.main === module) {
  const envPortRaw = process.env.MOIM_PORT;
  let port = DEFAULT_ADMIN_PORT;
  if (envPortRaw !== undefined && envPortRaw !== '') {
    const parsed = Number.parseInt(envPortRaw, 10);
    if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 65535) {
      port = parsed;
    }
  }
  const dataDir = process.env.MOIM_DATA ? path.resolve(process.env.MOIM_DATA) : DEFAULT_DATA_DIR;

  startServer({ port, phonePort: DEFAULT_PHONE_PORT, dataDir, exitOnQuit: true })
    .then((handle) => {
      process.stdout.write(`모임체크 서버 실행 중: http://127.0.0.1:${handle.port}\n`);
      const onSignal = () => {
        handle.close().finally(() => process.exit(0));
      };
      process.on('SIGINT', onSignal);
      process.on('SIGTERM', onSignal);
    })
    .catch((err) => {
      process.stderr.write(`모임체크 서버를 시작하지 못했습니다: ${err && err.code ? err.code : 'ERROR'}\n`);
      process.exit(1);
    });
}

module.exports = {
  startServer,
  isPrivateIPv4,
  getPrivateIPv4Addresses,
  isValidDateString,
  isValidMonthString,
  isValidTimeString,
};
