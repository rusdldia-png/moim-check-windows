'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { startServer } = require('./server.cjs');

const APP_DIR = __dirname;
const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function httpRequest({ host = '127.0.0.1', port, method = 'GET', path: reqPath = '/', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const reqHeaders = { ...headers };
    let payloadBuf = null;
    if (body !== null && body !== undefined) {
      payloadBuf = Buffer.isBuffer(body)
        ? body
        : typeof body === 'string'
          ? Buffer.from(body, 'utf8')
          : Buffer.from(JSON.stringify(body), 'utf8');
      if (!Object.keys(reqHeaders).some((k) => k.toLowerCase() === 'content-length')) {
        reqHeaders['Content-Length'] = payloadBuf.length;
      }
    }

    const req = http.request(
      {
        host,
        port,
        method,
        path: reqPath,
        headers: reqHeaders,
        agent: false,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const buffer = Buffer.concat(chunks);
          const text = buffer.toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch (_) {}
          resolve({
            status: res.statusCode,
            headers: res.headers,
            buffer,
            text,
            json,
          });
        });
      }
    );

    req.on('error', reject);
    req.setTimeout(10000, () => {
      req.destroy(new Error('HTTP 요청 시간 초과'));
    });

    if (payloadBuf) {
      req.write(payloadBuf);
    }
    req.end();
  });
}

function parseZipStore(buf) {
  assert.ok(Buffer.isBuffer(buf) && buf.length >= 22, 'ZIP 버퍼가 너무 작습니다.');
  assert.equal(buf.readUInt32LE(0), 0x04034b50, 'ZIP 로컬 헤더 시그니처가 올바르지 않습니다.');

  let eocdPos = -1;
  const minPos = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minPos; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdPos = i;
      break;
    }
  }
  assert.ok(eocdPos >= 0, 'ZIP EOCD 레코드를 찾을 수 없습니다.');

  const entryCount = buf.readUInt16LE(eocdPos + 10);
  const cdSize = buf.readUInt32LE(eocdPos + 12);
  const cdOffset = buf.readUInt32LE(eocdPos + 16);
  assert.equal(cdOffset + cdSize, eocdPos, 'ZIP 중앙 디렉터리 크기가 일치하지 않습니다.');

  const entries = new Map();
  let pos = cdOffset;
  for (let i = 0; i < entryCount; i += 1) {
    assert.equal(buf.readUInt32LE(pos), 0x02014b50, 'ZIP 중앙 디렉터리 시그니처 오류');
    const method = buf.readUInt16LE(pos + 10);
    const crc = buf.readUInt32LE(pos + 16);
    const compSize = buf.readUInt32LE(pos + 20);
    const uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localOffset = buf.readUInt32LE(pos + 42);

    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    pos += 46 + nameLen + extraLen + commentLen;

    assert.equal(method, 0, `${name}: STORE(0) 압축 방식이어야 합니다.`);
    assert.equal(compSize, uncompSize, `${name}: 압축/원본 크기가 일치해야 합니다.`);

    assert.equal(buf.readUInt32LE(localOffset), 0x04034b50, `${name}: 로컬 헤더 시그니처 오류`);
    const lMethod = buf.readUInt16LE(localOffset + 8);
    const lCrc = buf.readUInt32LE(localOffset + 14);
    const lCompSize = buf.readUInt32LE(localOffset + 18);
    const lUncompSize = buf.readUInt32LE(localOffset + 22);
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const lName = buf.subarray(localOffset + 30, localOffset + 30 + lNameLen).toString('utf8');

    assert.equal(lMethod, 0);
    assert.equal(lCrc, crc);
    assert.equal(lCompSize, compSize);
    assert.equal(lUncompSize, uncompSize);
    assert.equal(lName, name);

    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const data = buf.subarray(dataStart, dataStart + compSize);
    assert.equal(zlib.crc32(data) >>> 0, crc, `${name}: CRC-32가 일치하지 않습니다.`);
    entries.set(name, data);
  }
  assert.equal(pos, eocdPos, 'ZIP 중앙 디렉터리 파싱 종료 위치가 일치하지 않습니다.');
  return entries;
}

function adminPost(port, apiPath, body, extraHeaders = {}) {
  return httpRequest({
    port,
    method: 'POST',
    path: apiPath,
    headers: {
      Host: `127.0.0.1:${port}`,
      Origin: `http://127.0.0.1:${port}`,
      'Content-Type': 'application/json',
      'X-Moim': '1',
      ...extraHeaders,
    },
    body,
  });
}

function adminGet(port, apiPath, extraHeaders = {}) {
  return httpRequest({
    port,
    method: 'GET',
    path: apiPath,
    headers: {
      Host: `127.0.0.1:${port}`,
      ...extraHeaders,
    },
  });
}

function phoneReq(urlStr, { method = 'GET', body = null, headers = {} } = {}) {
  const u = new URL(urlStr);
  const reqHeaders = {
    Host: u.host,
    ...headers,
  };
  if (method === 'POST') {
    if (!reqHeaders.Origin) reqHeaders.Origin = u.origin;
    if (!reqHeaders['Content-Type']) reqHeaders['Content-Type'] = 'application/json';
    if (!reqHeaders['X-Moim-Phone']) reqHeaders['X-Moim-Phone'] = '1';
  }
  return httpRequest({
    host: u.hostname,
    port: Number(u.port),
    method,
    path: u.pathname + u.search,
    headers: reqHeaders,
    body,
  });
}

async function waitForServer(port, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const res = await adminGet(port, '/api/state');
      if (res.status === 200) return res;
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, 60));
  }
  throw lastErr || new Error('서버 시작 대기 시간 초과');
}

async function runTests() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'moimcheck-test-'));
  const dataDir = path.join(tmpRoot, 'data');
  const cliDataDir = path.join(tmpRoot, 'cli-data');

  let srv = null;
  let cliProc = null;

  const passed = [];
  async function step(name, fn) {
    await fn();
    passed.push(name);
    process.stdout.write(`[통과] ${name}\n`);
  }

  try {
    const adminPort = await getFreePort();
    const phonePort = await getFreePort();

    srv = await startServer({
      port: adminPort,
      phonePort,
      dataDir,
      testAddresses: ['127.0.0.1'],
    });

    // 1. Static files serving & /api/state linkage string & static allowlist
    await step('정적 리소스(index.html, style.css, admin.js) 서빙 및 /api/state 연동·허용목록 검증', async () => {
      const rRoot = await adminGet(adminPort, '/');
      assert.equal(rRoot.status, 200);
      assert.match(String(rRoot.headers['content-type']), /text\/html/i);
      assert.ok(rRoot.text.length > 50, 'index.html 내용이 비어 있습니다.');
      assert.ok(rRoot.text.includes('style.css'), 'index.html에 style.css 참조가 필요합니다.');
      assert.ok(rRoot.text.includes('admin.js'), 'index.html에 admin.js 참조가 필요합니다.');

      const rIndex = await adminGet(adminPort, '/index.html');
      assert.equal(rIndex.status, 200);
      assert.equal(rIndex.text, rRoot.text);

      const rCss = await adminGet(adminPort, '/style.css');
      assert.equal(rCss.status, 200);
      assert.match(String(rCss.headers['content-type']), /text\/css/i);
      assert.ok(rCss.text.length > 20, 'style.css 내용이 비어 있습니다.');

      const rJs = await adminGet(adminPort, '/admin.js');
      assert.equal(rJs.status, 200);
      assert.match(String(rJs.headers['content-type']), /javascript/i);
      assert.ok(rJs.text.includes('/api/state'), 'admin.js에 /api/state 연동 문자열이 필요합니다.');
      assert.match(rJs.text, /x-moim/i, 'admin.js에 X-Moim 헤더 문자열이 필요합니다.');

      for (const blocked of ['/server.cjs', '/phone.html', '/excel.cjs', '/tests.cjs', '/../server.cjs']) {
        const rb = await adminGet(adminPort, blocked);
        assert.equal(rb.status, 404, `허용 목록 외 파일(${blocked})은 404여야 합니다.`);
      }
    });

    // 2. Admin HTTP security: Host / Origin / Sec-Fetch-Site / CSRF / Content-Type
    await step('관리자 HTTP 보안(Host/Origin/DNS rebinding/CSRF/X-Moim) 차단 검증', async () => {
      const badHost = await httpRequest({
        port: adminPort,
        method: 'GET',
        path: '/api/state',
        headers: { Host: `evil.example:${adminPort}` },
      });
      assert.equal(badHost.status, 403);

      const badOrigin = await adminGet(adminPort, '/api/state', { Origin: 'http://evil.example' });
      assert.equal(badOrigin.status, 403);

      const nullOrigin = await adminGet(adminPort, '/api/state', { Origin: 'null' });
      assert.equal(nullOrigin.status, 403);

      const crossSite = await adminGet(adminPort, '/api/state', { 'Sec-Fetch-Site': 'cross-site' });
      assert.equal(crossSite.status, 403);

      const noHeaderPost = await httpRequest({
        port: adminPort,
        method: 'POST',
        path: '/api/settings',
        headers: {
          Host: `127.0.0.1:${adminPort}`,
          Origin: `http://127.0.0.1:${adminPort}`,
          'Content-Type': 'application/json',
        },
        body: { club: '검증모임Q82', goal: 2 },
      });
      assert.equal(noHeaderPost.status, 403);

      const wrongCtPost = await httpRequest({
        port: adminPort,
        method: 'POST',
        path: '/api/settings',
        headers: {
          Host: `127.0.0.1:${adminPort}`,
          Origin: `http://127.0.0.1:${adminPort}`,
          'Content-Type': 'text/plain',
          'X-Moim': '1',
        },
        body: '{"club":"검증모임Q82","goal":2}',
      });
      assert.equal(wrongCtPost.status, 415);

      const badOriginPost = await adminPost(
        adminPort,
        '/api/settings',
        { club: '검증모임Q82', goal: 2 },
        { Origin: 'http://attacker.local' }
      );
      assert.equal(badOriginPost.status, 403);

      const optRes = await httpRequest({
        port: adminPort,
        method: 'OPTIONS',
        path: '/api/state',
        headers: { Host: `127.0.0.1:${adminPort}` },
      });
      assert.equal(optRes.status, 405);
      assert.equal(optRes.headers['access-control-allow-origin'], undefined);
    });

    // 3. Initial empty state & settings
    await step('초기 빈 데이터 상태 및 모임 설정 저장·입력 검증', async () => {
      const s0 = await adminGet(adminPort, '/api/state?month=2026-12');
      assert.equal(s0.status, 200);
      assert.equal(s0.json.club, '');
      assert.equal(s0.json.goal, 2);
      assert.equal(s0.json.month, '2026-12');
      assert.match(s0.json.today, /^\d{4}-\d{2}-\d{2}$/);
      assert.deepEqual(s0.json.members, []);
      assert.deepEqual(s0.json.events, []);
      assert.equal(s0.json.session, null);
      assert.ok(Array.isArray(s0.json.addresses) && s0.json.addresses.includes('127.0.0.1'));

      const badMonth = await adminGet(adminPort, '/api/state?month=2026-13');
      assert.equal(badMonth.status, 400);
      assert.ok(badMonth.json && typeof badMonth.json.error === 'string');

      const badGoal = await adminPost(adminPort, '/api/settings', { club: '청록산악회', goal: 0 });
      assert.equal(badGoal.status, 400);
      assert.ok(badGoal.json && typeof badGoal.json.error === 'string');

      const okSet = await adminPost(adminPort, '/api/settings', { club: '청록산악회', goal: 2 });
      assert.equal(okSet.status, 200);
      assert.deepEqual(okSet.json, { ok: true });

      const s1 = await adminGet(adminPort, '/api/state?month=2026-12');
      assert.equal(s1.json.club, '청록산악회');
      assert.equal(s1.json.goal, 2);
    });

    // 4. Atomic batch member registration & member update
    let members = [];
    await step('회원 일괄등록 원자성, 개인 6자리 출석번호 생성 및 회원 수정 검증', async () => {
      const badBatch = await adminPost(adminPort, '/api/members', {
        rows: [
          { name: '정상회원', joined: '2026-01-01' },
          { name: '오류날짜', joined: '2026-02-30' },
        ],
      });
      assert.equal(badBatch.status, 400);

      const afterRollback = await adminGet(adminPort, '/api/state?month=2026-12');
      assert.equal(afterRollback.json.members.length, 0, '일괄등록 실패 시 원자적으로 롤백되어야 합니다.');

      const okBatch = await adminPost(adminPort, '/api/members', {
        rows: [
          { name: '김가을', joined: '2026-01-10' },
          { name: '이겨울', joined: '2026-12-01' },
          { name: '박새봄', joined: '2027-01-05' },
          { name: '=SUM(A1:A5)', joined: '2026-03-15' },
          { name: '최휴면', joined: '2026-02-20' },
        ],
      });
      assert.equal(okBatch.status, 200);
      assert.deepEqual(okBatch.json, { ok: true });

      const st = await adminGet(adminPort, '/api/state?month=2026-12');
      members = st.json.members;
      assert.equal(members.length, 5);
      const pins = new Set();
      for (const m of members) {
        assert.equal(typeof m.id, 'number');
        assert.equal(m.active, true);
        assert.match(m.pin, /^\d{6}$/);
        pins.add(m.pin);
      }
      assert.equal(pins.size, 5, '회원별 6자리 출석번호는 서로 고유해야 합니다.');

      const inactiveTarget = members.find((m) => m.name === '최휴면');
      const editRes = await adminPost(adminPort, '/api/member', {
        id: inactiveTarget.id,
        active: false,
      });
      assert.equal(editRes.status, 200);
      assert.equal(editRes.json.ok, true);
      assert.equal(editRes.json.id, inactiveTarget.id);

      const missingEdit = await adminPost(adminPort, '/api/member', { id: 99999, active: false });
      assert.equal(missingEdit.status, 404);
    });

    // 5. Event creation, update, and month filtering
    let ev1Id;
    let ev2Id;
    let evNovId;
    await step('모임 일정 생성·수정 및 월별 조회 필터링 검증', async () => {
      const badEv = await adminPost(adminPort, '/api/event', {
        title: '잘못된 날짜 모임',
        date: '2026-02-29',
        time: '14:00',
      });
      assert.equal(badEv.status, 400);

      const r1 = await adminPost(adminPort, '/api/event', {
        title: '12월 1차 임시',
        date: '2026-12-05',
        time: '14:00',
      });
      assert.equal(r1.status, 200);
      assert.equal(r1.json.ok, true);
      assert.ok(Number.isInteger(r1.json.id) && r1.json.id > 0);
      ev1Id = r1.json.id;

      const r1Edit = await adminPost(adminPort, '/api/event', {
        id: ev1Id,
        title: '12월 1차 모임',
        date: '2026-12-05',
        time: '14:30',
      });
      assert.equal(r1Edit.status, 200);
      assert.equal(r1Edit.json.id, ev1Id);

      const r2 = await adminPost(adminPort, '/api/event', {
        title: '12월 2차 정기모임',
        date: '2026-12-19',
        time: '10:30',
      });
      assert.equal(r2.status, 200);
      ev2Id = r2.json.id;

      const rNov = await adminPost(adminPort, '/api/event', {
        title: '11월 단풍모임',
        date: '2026-11-20',
        time: '09:00',
      });
      assert.equal(rNov.status, 200);
      evNovId = rNov.json.id;

      const decState = await adminGet(adminPort, '/api/state?month=2026-12');
      assert.equal(decState.json.events.length, 2);
      assert.equal(decState.json.events[0].title, '12월 1차 모임');
      assert.equal(decState.json.events[0].time, '14:30');
      assert.equal(decState.json.members.length, 5);

      const novState = await adminGet(adminPort, '/api/state?month=2026-11');
      assert.equal(novState.json.events.length, 1);
      assert.equal(novState.json.events[0].id, evNovId);
      assert.equal(novState.json.members.length, 5);
    });

    // 6. Manual/List marks, clearing marks, atomic rollback, and persistence across restart
    let mKim;
    let mLee;
    let mFormula;
    let mInactive;
    await step('출석 수동/명단 기록, 미기록 삭제, 원자성 및 재시작 저장 유지 검증', async () => {
      const stBefore = await adminGet(adminPort, '/api/state?month=2026-12');
      members = stBefore.json.members;
      mKim = members.find((m) => m.name === '김가을');
      mLee = members.find((m) => m.name === '이겨울');
      mFormula = members.find((m) => m.name === '=SUM(A1:A5)');
      mInactive = members.find((m) => m.name === '최휴면');

      const badSource = await adminPost(adminPort, '/api/mark', {
        eventId: ev1Id,
        rows: [{ id: mKim.id, status: 'P' }],
        source: 'QR',
      });
      assert.equal(badSource.status, 400);

      const badMemberMark = await adminPost(adminPort, '/api/mark', {
        eventId: ev1Id,
        rows: [
          { id: mKim.id, status: 'P' },
          { id: 88888, status: 'P' },
        ],
        source: '수동',
      });
      assert.equal(badMemberMark.status, 404);

      const afterBadMark = await adminGet(adminPort, '/api/state?month=2026-12');
      assert.deepEqual(afterBadMark.json.events[0].marks, {}, '실패한 일괄 체크는 롤백되어야 합니다.');

      const mRes1 = await adminPost(adminPort, '/api/mark', {
        eventId: ev1Id,
        rows: [
          { id: mKim.id, status: 'P' },
          { id: mLee.id, status: 'A' },
        ],
        source: '수동',
      });
      assert.equal(mRes1.status, 200);

      const mRes2 = await adminPost(adminPort, '/api/mark', {
        eventId: ev1Id,
        rows: [{ id: mFormula.id, status: 'X' }],
        source: '명단',
      });
      assert.equal(mRes2.status, 200);

      // Mark then clear on ev2Id to confirm empty string removes key
      await adminPost(adminPort, '/api/mark', {
        eventId: ev2Id,
        rows: [{ id: mKim.id, status: 'P' }],
        source: '수동',
      });
      await adminPost(adminPort, '/api/mark', {
        eventId: ev2Id,
        rows: [{ id: mKim.id, status: '' }],
        source: '수동',
      });

      const stAfter = await adminGet(adminPort, '/api/state?month=2026-12');
      const ev1 = stAfter.json.events.find((e) => e.id === ev1Id);
      const ev2 = stAfter.json.events.find((e) => e.id === ev2Id);
      assert.equal(ev1.marks[String(mKim.id)], 'P');
      assert.equal(ev1.sources[String(mKim.id)], '수동');
      assert.equal(ev1.marks[String(mLee.id)], 'A');
      assert.equal(ev1.marks[String(mFormula.id)], 'X');
      assert.equal(ev1.sources[String(mFormula.id)], '명단');
      assert.equal(Object.prototype.hasOwnProperty.call(ev2.marks, String(mKim.id)), false);
      assert.equal(Object.prototype.hasOwnProperty.call(ev2.sources, String(mKim.id)), false);

      // Restart server on same dataDir to verify SQLite persistence
      await srv.close();
      srv = await startServer({
        port: adminPort,
        phonePort,
        dataDir,
        testAddresses: ['127.0.0.1'],
      });

      const persisted = await adminGet(adminPort, '/api/state?month=2026-12');
      assert.equal(persisted.json.club, '청록산악회');
      assert.equal(persisted.json.goal, 2);
      assert.equal(persisted.json.members.length, 5);
      assert.equal(persisted.json.events.length, 2);
      const ev1After = persisted.json.events.find((e) => e.id === ev1Id);
      assert.equal(ev1After.marks[String(mKim.id)], 'P');
      assert.equal(ev1After.marks[String(mLee.id)], 'A');
      assert.equal(ev1After.marks[String(mFormula.id)], 'X');
    });

    // 7. Graceful handling without qrcode.js / Ocr.exe
    await step('qrcode.js 및 Ocr.exe 미설치 환경 안전 응답 검증', async () => {
      const qrClosed = await adminGet(adminPort, '/api/qr.svg');
      assert.equal(qrClosed.status, 404);

      const ocrBad = await adminPost(adminPort, '/api/ocr', { image: 'not-a-data-url' });
      assert.equal(ocrBad.status, 400);
      assert.ok(ocrBad.json.error.includes('명단'));

      const ocrBadMagic = await adminPost(adminPort, '/api/ocr', {
        image: 'data:image/png;base64,SGVsbG8=',
      });
      assert.equal(ocrBadMagic.status, 400);
      assert.ok(ocrBadMagic.json.error.includes('명단'));

      const ocrRes = await adminPost(adminPort, '/api/ocr', { image: TINY_PNG_DATA_URL });
      if (!fs.existsSync(path.join(APP_DIR, 'Ocr.exe'))) {
        assert.equal(ocrRes.status, 503);
        assert.ok(ocrRes.json.error.includes('명단'));
      } else {
        assert.ok(ocrRes.status === 200 || ocrRes.status >= 400);
      }
    });

    // 8. Mobile QR session, admin blocking, protection of A/X, duplicate safety, device key, PIN reset, rate limit, close
    await step('모바일 QR 세션, 관리자 차단, 불참/제외 보호, 중복·기기키·번호재발급·속도제한·종료 검증', async () => {
      const badMin = await adminPost(adminPort, '/api/open', {
        eventId: ev1Id,
        address: '127.0.0.1',
        minutes: 5,
      });
      assert.equal(badMin.status, 400);

      const badAddr = await adminPost(adminPort, '/api/open', {
        eventId: ev1Id,
        address: '8.8.8.8',
        minutes: 30,
      });
      assert.equal(badAddr.status, 400);

      const open1 = await adminPost(adminPort, '/api/open', {
        eventId: ev1Id,
        address: '127.0.0.1',
        minutes: 30,
      });
      assert.equal(open1.status, 200);

      const stOpen1 = await adminGet(adminPort, '/api/state?month=2026-12');
      const sess1 = stOpen1.json.session;
      assert.ok(sess1 && sess1.eventId === ev1Id);
      assert.ok(sess1.url.startsWith(`http://127.0.0.1:${phonePort}/c/`));
      assert.ok(sess1.endsAt > Date.now());

      const qrOpen = await adminGet(adminPort, '/api/qr.svg');
      if (!fs.existsSync(path.join(APP_DIR, 'qrcode.js'))) {
        assert.equal(qrOpen.status, 503);
        assert.ok(qrOpen.json && typeof qrOpen.json.error === 'string');
      } else {
        assert.equal(qrOpen.status, 200);
        assert.ok(qrOpen.text.includes('<svg'));
      }

      // Admin/member routes MUST be strictly blocked on phone listener
      const phoneOrigin = `http://127.0.0.1:${phonePort}`;
      for (const blockedPath of ['/', '/index.html', '/admin.js', '/api/state', '/api/backup', '/c/wrongtoken123']) {
        const res = await phoneReq(`${phoneOrigin}${blockedPath}`);
        assert.equal(res.status, 404, `모바일 포트에서 ${blockedPath} 접근은 차단되어야 합니다.`);
      }

      const phoneBadHost = await httpRequest({
        port: phonePort,
        method: 'GET',
        path: new URL(sess1.url).pathname,
        headers: { Host: `evil.local:${phonePort}` },
      });
      assert.equal(phoneBadHost.status, 403);

      // Valid phone page & public info (no member leakage)
      const phoneHtml = await phoneReq(sess1.url);
      assert.equal(phoneHtml.status, 200);
      assert.match(String(phoneHtml.headers['content-type']), /text\/html/i);
      assert.ok(phoneHtml.text.includes('모임체크'));
      assert.ok(phoneHtml.text.includes('<style>') && phoneHtml.text.includes('<script>'));
      assert.equal(phoneHtml.text.includes('김가을'), false, '폰 HTML에 회원 이름이 노출되면 안 됩니다.');
      assert.equal(phoneHtml.text.includes(mKim.pin), false, '폰 HTML에 출석번호가 노출되면 안 됩니다.');

      const phoneInfo = await phoneReq(`${sess1.url}/info`);
      assert.equal(phoneInfo.status, 200);
      assert.equal(phoneInfo.json.club, '청록산악회');
      assert.equal(phoneInfo.json.event.title, '12월 1차 모임');
      assert.equal(phoneInfo.json.event.date, '2026-12-05');
      assert.equal(phoneInfo.json.event.time, '14:30');
      assert.equal(phoneInfo.json.members, undefined, '모바일 정보 API에 회원 목록이 없어야 합니다.');

      // Protect admin 'A' and 'X' marks from being overwritten by QR
      const protA = await phoneReq(`${sess1.url}/checkin`, {
        method: 'POST',
        body: { pin: mLee.pin, remember: true },
      });
      assert.equal(protA.status, 409);
      assert.equal(protA.json.protected, true);

      const protX = await phoneReq(`${sess1.url}/checkin`, {
        method: 'POST',
        body: { pin: mFormula.pin, remember: true },
      });
      assert.equal(protX.status, 409);
      assert.equal(protX.json.protected, true);

      // Duplicate check-in when already 'P' via manual: returns 'already', preserves source, issues deviceKey
      const dupManual = await phoneReq(`${sess1.url}/checkin`, {
        method: 'POST',
        body: { pin: mKim.pin, remember: true },
      });
      assert.equal(dupManual.status, 200);
      assert.equal(dupManual.json.ok, true);
      assert.equal(dupManual.json.status, 'already');
      assert.ok(typeof dupManual.json.deviceKey === 'string' && dupManual.json.deviceKey.length >= 32);
      const kimDeviceKey = dupManual.json.deviceKey;

      const checkEv1After = await adminGet(adminPort, '/api/state?month=2026-12');
      const ev1Now = checkEv1After.json.events.find((e) => e.id === ev1Id);
      assert.equal(ev1Now.marks[String(mLee.id)], 'A');
      assert.equal(ev1Now.marks[String(mFormula.id)], 'X');
      assert.equal(ev1Now.marks[String(mKim.id)], 'P');
      assert.equal(ev1Now.sources[String(mKim.id)], '수동');

      // Replace session with ev2Id -> old session URL immediately invalidated
      const open2 = await adminPost(adminPort, '/api/open', {
        eventId: ev2Id,
        address: '127.0.0.1',
        minutes: 30,
      });
      assert.equal(open2.status, 200);

      const stOpen2 = await adminGet(adminPort, '/api/state?month=2026-12');
      const sess2 = stOpen2.json.session;
      assert.ok(sess2 && sess2.eventId === ev2Id);
      assert.notEqual(sess2.url, sess1.url);

      const oldUrlRes = await phoneReq(`${sess1.url}/info`);
      assert.equal(oldUrlRes.status, 404, '세션 교체 시 이전 QR URL은 즉시 무효화되어야 합니다.');

      // Fresh QR check-in + duplicate QR safety + deviceKey one-click + forget
      const leeCheck = await phoneReq(`${sess2.url}/checkin`, {
        method: 'POST',
        body: { pin: mLee.pin, remember: true },
      });
      assert.equal(leeCheck.status, 200);
      assert.equal(leeCheck.json.ok, true);
      assert.equal(leeCheck.json.status, 'checked');
      const leeDeviceKey = leeCheck.json.deviceKey;
      assert.ok(typeof leeDeviceKey === 'string' && leeDeviceKey.length >= 32);

      const leeDup = await phoneReq(`${sess2.url}/checkin`, {
        method: 'POST',
        body: { pin: mLee.pin, remember: false },
      });
      assert.equal(leeDup.status, 200);
      assert.equal(leeDup.json.ok, true);
      assert.equal(leeDup.json.status, 'already');

      // One-click check-in using saved deviceKey
      const kimOneClick = await phoneReq(`${sess2.url}/checkin`, {
        method: 'POST',
        body: { deviceKey: kimDeviceKey },
      });
      assert.equal(kimOneClick.status, 200);
      assert.equal(kimOneClick.json.ok, true);
      assert.equal(kimOneClick.json.status, 'checked');

      const stEv2 = await adminGet(adminPort, '/api/state?month=2026-12');
      const ev2Now = stEv2.json.events.find((e) => e.id === ev2Id);
      assert.equal(ev2Now.marks[String(mLee.id)], 'P');
      assert.equal(ev2Now.sources[String(mLee.id)], 'QR');
      assert.equal(ev2Now.marks[String(mKim.id)], 'P');
      assert.equal(ev2Now.sources[String(mKim.id)], 'QR');

      // Forget device key -> revoked server-side
      const forgetRes = await phoneReq(`${sess2.url}/forget`, {
        method: 'POST',
        body: { deviceKey: leeDeviceKey },
      });
      assert.equal(forgetRes.status, 200);
      const afterForget = await phoneReq(`${sess2.url}/checkin`, {
        method: 'POST',
        body: { deviceKey: leeDeviceKey },
      });
      assert.equal(afterForget.status, 401);
      assert.equal(afterForget.json.invalidDevice, true);

      // PIN reset invalidates old PIN and old deviceKey
      const oldKimPin = mKim.pin;
      const resetRes = await adminPost(adminPort, '/api/member', {
        id: mKim.id,
        resetPin: true,
      });
      assert.equal(resetRes.status, 200);

      const stAfterReset = await adminGet(adminPort, '/api/state?month=2026-12');
      const updatedKim = stAfterReset.json.members.find((m) => m.id === mKim.id);
      assert.notEqual(updatedKim.pin, oldKimPin);

      const oldPinAttempt = await phoneReq(`${sess2.url}/checkin`, {
        method: 'POST',
        body: { pin: oldKimPin },
      });
      assert.equal(oldPinAttempt.status, 401);

      const oldKeyAttempt = await phoneReq(`${sess2.url}/checkin`, {
        method: 'POST',
        body: { deviceKey: kimDeviceKey },
      });
      assert.equal(oldKeyAttempt.status, 401);
      assert.equal(oldKeyAttempt.json.invalidDevice, true);

      const newPinAttempt = await phoneReq(`${sess2.url}/checkin`, {
        method: 'POST',
        body: { pin: updatedKim.pin, remember: false },
      });
      assert.equal(newPinAttempt.status, 200);
      assert.equal(newPinAttempt.json.status, 'already');

      // Member error: unknown PIN (no auto-registration) & inactive member blocked
      const existingPins = new Set(stAfterReset.json.members.map((m) => m.pin));
      let unknownPin = '000000';
      for (let i = 0; i < 100; i += 1) {
        const candidate = String(i).padStart(6, '0');
        if (!existingPins.has(candidate)) {
          unknownPin = candidate;
          break;
        }
      }
      const unkRes = await phoneReq(`${sess2.url}/checkin`, {
        method: 'POST',
        body: { pin: unknownPin },
      });
      assert.equal(unkRes.status, 401);

      const inactiveRes = await phoneReq(`${sess2.url}/checkin`, {
        method: 'POST',
        body: { pin: mInactive.pin },
      });
      assert.equal(inactiveRes.status, 401);

      const stNoAutoReg = await adminGet(adminPort, '/api/state?month=2026-12');
      assert.equal(stNoAutoReg.json.members.length, 5, '잘못된 출석번호로 무단 자동등록되면 안 됩니다.');

      // Rate limit kicks in after repeated failed attempts
      let hitRateLimit = false;
      for (let i = 0; i < 10; i += 1) {
        const r = await phoneReq(`${sess2.url}/checkin`, {
          method: 'POST',
          body: { pin: unknownPin },
        });
        if (r.status === 429) {
          hitRateLimit = true;
          assert.ok(r.headers['retry-after']);
          break;
        }
      }
      assert.equal(hitRateLimit, true, '반복 오류 시도 시 속도 제한(429)이 동작해야 합니다.');

      // Close session -> listener shut down immediately
      const closeRes = await adminPost(adminPort, '/api/close', {});
      assert.equal(closeRes.status, 200);

      const stClosed = await adminGet(adminPort, '/api/state?month=2026-12');
      assert.equal(stClosed.json.session, null);

      let connFailed = false;
      try {
        await phoneReq(sess2.url);
      } catch (_) {
        connFailed = true;
      }
      assert.equal(connFailed, true, '세션 종료 후 모바일 리스너는 즉시 닫혀야 합니다.');
    });

    // 9. Backup DB download & OOXML XLSX validation (including formula-injection protection)
    await step('전체 DB 백업 다운로드 및 OOXML xlsx(ZIP/CRC32/집계규칙/수식주입차단) 검증', async () => {
      const backupRes = await adminGet(adminPort, '/api/backup');
      assert.equal(backupRes.status, 200);
      assert.equal(
        backupRes.buffer.subarray(0, 16).toString('utf8'),
        'SQLite format 3\0',
        '백업 파일은 유효한 SQLite 데이터베이스여야 합니다.'
      );

      const backupPath = path.join(tmpRoot, 'downloaded-backup.db');
      fs.writeFileSync(backupPath, backupRes.buffer);
      const bdb = new DatabaseSync(backupPath);
      try {
        const memberCount = bdb.prepare('SELECT COUNT(*) AS cnt FROM members').get().cnt;
        const eventCount = bdb.prepare('SELECT COUNT(*) AS cnt FROM events').get().cnt;
        assert.equal(memberCount, 5);
        assert.equal(eventCount, 3);
      } finally {
        bdb.close();
      }

      const xlsxRes = await adminGet(adminPort, '/api/excel?month=2026-12');
      assert.equal(xlsxRes.status, 200);
      assert.equal(
        xlsxRes.headers['content-type'],
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );

      const entries = parseZipStore(xlsxRes.buffer);
      const requiredParts = [
        '[Content_Types].xml',
        '_rels/.rels',
        'xl/workbook.xml',
        'xl/_rels/workbook.xml.rels',
        'xl/styles.xml',
        'xl/worksheets/sheet1.xml',
      ];
      for (const part of requiredParts) {
        assert.ok(entries.has(part), `xlsx ZIP에 필수 파일(${part})이 없습니다.`);
      }

      const stylesXml = entries.get('xl/styles.xml').toString('utf8');
      assert.ok(stylesXml.includes('patternType="none"'));
      assert.ok(stylesXml.includes('patternType="gray125"'));

      const sheetXml = entries.get('xl/worksheets/sheet1.xml').toString('utf8');
      assert.ok(sheetXml.includes('청록산악회'));
      assert.ok(sheetXml.includes('12월 1차 모임'));
      assert.ok(sheetXml.includes('12월 2차 정기모임'));
      assert.ok(sheetXml.includes('김가을'));
      assert.ok(sheetXml.includes('충족'));
      assert.ok(sheetXml.includes('이겨울'));
      assert.ok(sheetXml.includes('가입월 유예'));
      assert.ok(sheetXml.includes('미달'));
      assert.equal(sheetXml.includes('박새봄'), false, '이전달 집계 제외 대상(박새봄)은 포함되면 안 됩니다.');
      assert.equal(sheetXml.includes('최휴면'), false, '기록 없는 비활성 회원은 포함되면 안 됩니다.');

      // Formula injection protection check
      assert.equal(/<f[\s>]/.test(sheetXml), false, 'xlsx에 수식(<f>) 태그가 포함되면 안 됩니다.');
      assert.ok(
        sheetXml.includes('&apos;=SUM(A1:A5)'),
        '수식 주입 문자는 앞 작은따옴표로 무력화되어야 합니다.'
      );
      assert.equal(
        sheetXml.includes('>=SUM(A1:A5)<'),
        false,
        '무력화되지 않은 수식 문자열이 그대로 노출되면 안 됩니다.'
      );
    });

    // 10. Real CLI runtime mode check: MOIM_PORT, MOIM_DATA, no loopback exposure, POST /api/quit
    await step('실행모드(node server.cjs) MOIM_PORT/MOIM_DATA, loopback 미노출 및 /api/quit 정상종료 검증', async () => {
      const cliPort = await getFreePort();
      cliProc = spawn(process.execPath, [path.join(APP_DIR, 'server.cjs')], {
        cwd: APP_DIR,
        env: {
          ...process.env,
          MOIM_PORT: String(cliPort),
          MOIM_DATA: cliDataDir,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      if (cliProc.stdout) cliProc.stdout.resume();
      if (cliProc.stderr) cliProc.stderr.resume();

      const exitPromise = new Promise((resolve) => {
        cliProc.once('close', (code) => resolve(code));
      });

      const stateRes = await waitForServer(cliPort, 6000);
      assert.equal(stateRes.status, 200);
      assert.equal(
        stateRes.json.addresses.includes('127.0.0.1'),
        false,
        '실행모드에서는 127.0.0.1 테스트 주소가 노출되면 안 됩니다.'
      );

      const evRes = await adminPost(cliPort, '/api/event', {
        title: '실행모드 점검 모임',
        date: '2026-12-25',
        time: '12:00',
      });
      assert.equal(evRes.status, 200);

      const loopbackOpen = await adminPost(cliPort, '/api/open', {
        eventId: evRes.json.id,
        address: '127.0.0.1',
        minutes: 30,
      });
      assert.equal(loopbackOpen.status, 400, '실행모드에서 127.0.0.1 주소 열기는 차단되어야 합니다.');

      const quitRes = await adminPost(cliPort, '/api/quit', {});
      assert.equal(quitRes.status, 200);
      assert.deepEqual(quitRes.json, { ok: true });

      let quitTimer;
      const exitCode = await Promise.race([
        exitPromise,
        new Promise((_, reject) => {
          quitTimer = setTimeout(() => reject(new Error('/api/quit 종료 대기 초과')), 5000);
          quitTimer.unref();
        }),
      ]).finally(() => {
        clearTimeout(quitTimer);
      });
      assert.equal(exitCode, 0, '/api/quit 호출 시 서버가 종료 코드 0으로 정상 종료되어야 합니다.');
      cliProc = null;
    });

    process.stdout.write(`\n모든 통합 검사 통과 (${passed.length}개 항목)\n`);
  } finally {
    if (srv) {
      try {
        await srv.close();
      } catch (_) {}
    }
    if (cliProc && cliProc.exitCode === null) {
      try {
        cliProc.kill('SIGKILL');
      } catch (_) {}
    }
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch (_) {}
  }
}

runTests().catch((err) => {
  process.stderr.write(`[실패] ${err && err.stack ? err.stack : String(err)}\n`);
  process.exit(1);
});
