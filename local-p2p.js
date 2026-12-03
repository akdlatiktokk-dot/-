/* Mozai Local P2P v3.8: связь без интернета через WebRTC DataChannel.
   Сигнализация вручную: QR-код или текст. Оба телефона должны быть в одной Wi-Fi сети / на раздаче. */
(function () {
  'use strict';
  var peers = {}, pend = null, CHUNK = 14000, MAXTOTAL = 8 * 1024 * 1024;
  var $ = function (i) { return document.getElementById(i); };
  var nu = function (v) { return normalizeUser(v); };
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

  function b64u(bytes) { var s = ''; for (var i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192)); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
  function unb64u(t) { t = t.replace(/-/g, '+').replace(/_/g, '/'); while (t.length % 4) t += '='; var b = atob(t), u = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }
  async function pipe(bytes, stream) { var w = stream.writable.getWriter(); w.write(bytes); w.close(); return new Uint8Array(await new Response(stream.readable).arrayBuffer()); }
  async function pack(obj) {
    var raw = new TextEncoder().encode(JSON.stringify(obj));
    if (typeof CompressionStream !== 'undefined') return 'MZL1.z' + b64u(await pipe(raw, new CompressionStream('deflate-raw')));
    return 'MZL1.r' + b64u(raw);
  }
  async function unpack(code) {
    code = String(code || '').replace(/\s+/g, '');
    if (code.indexOf('MZL1.') !== 0 || code.length > 30000) throw new Error('Это не код Mozai');
    var kind = code[5], bytes = unb64u(code.slice(6));
    if (kind === 'z') bytes = await pipe(bytes, new DecompressionStream('deflate-raw'));
    return JSON.parse(new TextDecoder().decode(bytes));
  }
  async function sha(s) { return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))).map(function (x) { return x.toString(16).padStart(2, '0'); }).join(''); }

  /* ---- WebRTC ---- */
  async function ipPerm() { /* разрешение микрофона открывает реальные IP вместо mDNS-имён: нужно для связи двух телефонов в LAN */
    try { var s = await navigator.mediaDevices.getUserMedia({ audio: true }); s.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {}
  }
  function newPc() { return new RTCPeerConnection({ iceServers: [] }); }
  function waitIce(pc) {
    return new Promise(function (res) {
      if (pc.iceGatheringState === 'complete') return res();
      var t = setTimeout(res, 3500);
      pc.addEventListener('icegatheringstatechange', function () { if (pc.iceGatheringState === 'complete') { clearTimeout(t); res(); } });
    });
  }
  function resetPend() { if (pend && pend.pc && !(pend.st && pend.st.user)) { try { pend.pc.close(); } catch (e) {} } pend = null; }
  async function startHost() {
    resetPend(); await ipPerm();
    var pc = newPc(), dc = pc.createDataChannel('mozai');
    pend = { pc: pc, role: 'host' }; wire(dc, pc);
    await pc.setLocalDescription(await pc.createOffer()); await waitIce(pc);
    return pack({ t: 'o', sdp: pc.localDescription.sdp });
  }
  async function acceptOffer(code) {
    var o = await unpack(code);
    if (o.t !== 'o' || typeof o.sdp !== 'string' || o.sdp.length > 20000) throw new Error('Нужен код приглашения от друга');
    resetPend(); await ipPerm();
    var pc = newPc(); pend = { pc: pc, role: 'guest' };
    pc.ondatachannel = function (e) { wire(e.channel, pc); };
    await pc.setRemoteDescription({ type: 'offer', sdp: o.sdp });
    await pc.setLocalDescription(await pc.createAnswer()); await waitIce(pc);
    return pack({ t: 'a', sdp: pc.localDescription.sdp });
  }
  async function acceptAnswer(code) {
    var o = await unpack(code);
    if (!pend && api.openCount() > 0) return 'dup';
    if (!pend || pend.role !== 'host') throw new Error('Сначала нажмите «Показать код»');
    if (o.t !== 'a' || typeof o.sdp !== 'string' || o.sdp.length > 20000) throw new Error('Нужен код-ответ от друга');
    var pc = pend.pc;
    if (pc.signalingState === 'stable' && pc.remoteDescription) return 'dup';
    await pc.setRemoteDescription({ type: 'answer', sdp: o.sdp });
    setTimeout(function () { if (pc.connectionState !== 'connected' && !(pend && pend.st && pend.st.user) && $('lpMsg')) $('lpMsg').textContent = '⚠️ Не соединилось. Проверьте, что оба телефона в одной Wi-Fi сети (или на раздаче), и повторите с нового кода.'; }, 20000);
    return 'ok';
  }

  function wire(dc, pc) {
    var st = { pc: pc, dc: dc, user: null, peerKey: '', rx: {}, open: false };
    if (pend && pend.pc === pc) pend.st = st;
    dc.onopen = async function () { st.open = true; await identityReady; raw(st, { k: 'hello', user: myUser, key: myKey, pub: identityPublicJwk }); };
    dc.onmessage = function (e) { onRaw(st, e.data); };
    dc.onclose = function () { onClose(st); };
    pc.onconnectionstatechange = function () { if (pc.connectionState === 'failed' || pc.connectionState === 'closed') onClose(st); };
  }
  function raw(st, obj) { try { st.dc.send(JSON.stringify(obj)); return true; } catch (e) { return false; } }
  async function sendBig(st, obj) {
    var s = JSON.stringify(obj); if (s.length > MAXTOTAL) return false;
    var h = await sha(s), id = Math.random().toString(36).slice(2, 10), n = Math.ceil(s.length / CHUNK);
    for (var i = 0; i < n; i++) {
      while (st.dc.bufferedAmount > 1048576) await sleep(40);
      if (st.dc.readyState !== 'open') return false;
      st.dc.send(JSON.stringify({ k: 'ch', id: id, i: i, n: n, h: h, p: s.slice(i * CHUNK, (i + 1) * CHUNK) }));
    }
    return true;
  }

  async function onRaw(st, data) {
    if (typeof data !== 'string' || data.length > 40000) return;
    var m; try { m = JSON.parse(data); } catch (e) { return; }
    if (!m || typeof m !== 'object') return;
    if (m.k === 'ch') {
      if (typeof m.id !== 'string' || m.id.length > 16 || !(m.n >= 1 && m.n <= 700) || !(m.i >= 0 && m.i < m.n) || typeof m.p !== 'string' || typeof m.h !== 'string') return;
      var r = st.rx[m.id];
      if (!r) { if (Object.keys(st.rx).length >= 4) return; r = st.rx[m.id] = { n: m.n, h: m.h, parts: [], got: 0, size: 0 }; }
      if (r.parts[m.i] !== undefined || m.n !== r.n) return;
      r.parts[m.i] = m.p; r.got++; r.size += m.p.length;
      if (r.size > MAXTOTAL) { delete st.rx[m.id]; return; }
      if (r.got < r.n) return;
      delete st.rx[m.id];
      var full = r.parts.join('');
      if (await sha(full) !== r.h) return;
      try { m = JSON.parse(full); } catch (e) { return; }
      if (!m || typeof m !== 'object') return;
    }
    try { await handle(st, m); } catch (e) { console.warn('local-p2p', e); }
  }

  function validPub(p) { return p && p.kty === 'EC' && p.crv === 'P-256' && typeof p.x === 'string' && typeof p.y === 'string' && p.x.length < 100 && p.y.length < 100; }
  function ensureChat(user) {
    var c = db.find(function (x) { return nu(x.id) === nu(user); });
    if (!c) { c = { id: user, n: user, i: user.replace('@', '').slice(0, 2).toUpperCase(), s: '🔒 P2P канал • рядом', u: 0, pin: false, pinMsg: null, m: [] }; db.unshift(c); save(); drawChats(); }
    listenRoom(c); return c;
  }
  async function handle(st, m) {
    if (m.k === 'hello') {
      if (st.user) return;
      if (typeof m.user !== 'string' || !validUser(m.user) || !validPub(m.pub) || typeof m.key !== 'string' || m.key.length > 40) { st.dc.close(); return; }
      if (nu(m.user) === nu(myUser) || m.key === myKey) { st.dc.close(); return; }
      var u = nu(m.user), pins = lsGet('mz_peer_pubs', {}), old = pins[u], pub = { kty: 'EC', crv: 'P-256', x: m.pub.x, y: m.pub.y };
      if (old && old.pub && (old.pub.x !== pub.x || old.pub.y !== pub.y)) {
        if (!confirm('Ключ ' + m.user + ' изменился. Это может быть новая установка или подмена. Принять новый ключ?')) { st.dc.close(); return; }
      }
      pins[u] = { pub: pub, key: m.key, user: m.user }; lsSet('mz_peer_pubs', pins);
      if (peers[u] && peers[u] !== st) { try { peers[u].dc.close(); } catch (e) {} }
      st.user = m.user; st.peerKey = m.key; peers[u] = st;
      if (pend && pend.st === st) pend = null;
      ensureChat(m.user); status('Подключено: ' + m.user);
      showMozaiToast('Связь без интернета', 'Подключено: ' + m.user + '. Сверьте Safety Number в контактах.');
      if (typeof flushOutbox === 'function') flushOutbox();
      return;
    }
    if (!st.user) return;
    if (m.k === 'msg') {
      var d = m.d;
      if (typeof m.id !== 'string' || m.id.length > 100 || !d || typeof d !== 'object') return;
      if (typeof d.uname !== 'string' || nu(d.uname) !== nu(st.user) || !d.e2e) return; /* только E2E и только от автора канала */
      d = Object.assign({}, d, { uname: st.user, from: st.peerKey });
      var c = ensureChat(st.user);
      await c._handleIn(d, m.id);
      raw(st, { k: 'ack', id: m.id });
    } else if (m.k === 'ack') {
      var ch = db.find(function (x) { return nu(x.id) === nu(st.user); });
      var msg = ch && ch.m.find(function (x) { return x.id === m.id && x.o; });
      if (msg && msg.delivery !== 'read' && msg.delivery !== 'delivered') { msg.delivery = 'delivered'; save(); if (cur === ch.id) drawMsgs(); drawChats(); }
    }
  }
  function onClose(st) {
    if (st.user && peers[nu(st.user)] === st) { delete peers[nu(st.user)]; showMozaiToast('Связь без интернета', 'Связь с ' + st.user + ' потеряна. Сообщения ждут в очереди.'); }
    status();
  }

  var api = {
    isOpen: function (chatId) { var s = peers[nu(chatId)]; return !!(s && s.open && s.dc.readyState === 'open'); },
    openCount: function () { return Object.keys(peers).filter(function (k) { return api.isOpen(k); }).length; },
    send: function (chatId, obj) { var s = peers[nu(chatId)]; if (!api.isOpen(chatId)) return Promise.resolve(false); return sendBig(s, obj); },
    startHost: startHost, acceptOffer: acceptOffer, acceptAnswer: acceptAnswer, pack: pack, unpack: unpack,
    disconnect: function (u) { var s = peers[nu(u)]; if (s) { try { s.dc.close(); s.pc.close(); } catch (e) {} } },
    peers: function () { return Object.keys(peers).map(function (k) { return peers[k].user; }); }
  };
  window.MozaiLocal = api;

  /* ---- интерфейс ---- */
  var scanTimerLp = null, scanStreamLp = null;
  function status(msg) {
    var n = api.openCount(), dot = $('lpDot'); if (dot) dot.style.display = n ? 'block' : 'none';
    var l = $('lpPeers'); if (l) l.textContent = n ? 'Сейчас на связи: ' + api.peers().join(', ') : 'Пока никто не подключён';
    if (msg && $('lpMsg')) $('lpMsg').textContent = msg;
  }
  function show(id) { ['lpStep0', 'lpStepHost', 'lpStepGuest'].forEach(function (x) { $(x).style.display = x === id ? '' : 'none'; }); }
  function drawCode(canvasId, boxId, code) {
    $(boxId).value = code;
    var cv = $(canvasId);
    if (typeof QRious !== 'undefined') { cv.style.display = ''; new QRious({ element: cv, value: code, size: 280, level: 'L', background: '#fff', foreground: '#0b0b0c' }); }
    else cv.style.display = 'none';
  }
  function stopScanLp() { if (scanTimerLp) clearInterval(scanTimerLp); scanTimerLp = null; if (scanStreamLp) scanStreamLp.getTracks().forEach(function (t) { t.stop(); }); scanStreamLp = null; $('lpVidBox').style.display = 'none'; }
  async function scanLp(cb) {
    if (!('BarcodeDetector' in window) || !navigator.mediaDevices) { $('lpMsg').textContent = 'Сканер не поддерживается: вставьте код текстом.'; return; }
    try {
      scanStreamLp = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      var v = $('lpVid'); v.srcObject = scanStreamLp; await v.play(); $('lpVidBox').style.display = '';
      var det = new BarcodeDetector({ formats: ['qr_code'] });
      scanTimerLp = setInterval(function () { det.detect(v).then(function (r) { if (r && r.length && String(r[0].rawValue).indexOf('MZL1.') === 0) { var val = r[0].rawValue; stopScanLp(); cb(val); } }).catch(function () {}); }, 350);
    } catch (e) { $('lpMsg').textContent = 'Нет доступа к камере: вставьте код текстом.'; }
  }
  var busy = false;
  async function guard(fn) { if (busy) return; busy = true; try { await fn(); } catch (e) { $('lpMsg').textContent = '⚠️ ' + (e && e.message ? e.message : 'Ошибка'); } finally { busy = false; } }

  function build() {
    var hr = document.querySelector('#s1 .hdr-r');
    if (hr) {
      var b = document.createElement('button'); b.type = 'button'; b.className = 'btn'; b.title = 'Связь без интернета'; b.style.position = 'relative';
      b.innerHTML = '<svg class="mz-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0"/><circle cx="12" cy="19.5" r="1"/></svg><i id="lpDot" style="display:none;position:absolute;top:5px;right:5px;width:8px;height:8px;border-radius:50%;background:#6ee7b7"></i>';
      b.onclick = function () { busy = false; show('lpStep0'); $('lpMsg').textContent = ''; status(); $('lpModal').classList.add('open'); };
      hr.insertBefore(b, hr.firstChild);
    }
    var m = document.createElement('div'); m.id = 'lpModal'; m.className = 'modal';
    m.innerHTML = '<div class="m-card" style="text-align:center">' +
      '<div class="m-ttl">📡 Связь без интернета</div>' +
      '<div class="sub-t" style="margin-bottom:8px">Оба телефона в одной Wi-Fi сети или на раздаче одного из них. Интернет не нужен.</div>' +
      '<div class="sub-t" id="lpPeers" style="margin-bottom:10px"></div>' +
      '<div id="lpStep0"><button class="m-btn ok" id="lpHost" style="width:100%;margin-bottom:8px">Я приглашаю: показать код</button><button class="m-btn" id="lpJoin" style="width:100%">Меня пригласили: ввести код друга</button></div>' +
      '<div id="lpStepHost" style="display:none"><div class="sub-t">1. Покажите QR другу или отправьте код текстом</div>' +
        '<div style="background:#fff;padding:8px;border-radius:12px;display:inline-block;margin:8px 0"><canvas id="lpQrH" style="display:none;max-width:100%"></canvas></div>' +
        '<textarea id="lpCodeH" class="modal-in" readonly rows="2" style="width:100%;font-size:11px"></textarea><button class="m-btn" id="lpCopyH" style="width:100%;margin:6px 0">Скопировать код</button>' +
        '<div class="sub-t">2. Введите код-ответ друга</div><textarea id="lpInH" class="modal-in" rows="2" style="width:100%;font-size:11px" placeholder="MZL1...."></textarea>' +
        '<div style="display:flex;gap:6px;margin-top:6px"><button class="m-btn" id="lpScanH" style="flex:1">Сканировать</button><button class="m-btn ok" id="lpOkH" style="flex:1">Соединить</button></div></div>' +
      '<div id="lpStepGuest" style="display:none"><div class="sub-t">1. Введите код друга</div><textarea id="lpInG" class="modal-in" rows="2" style="width:100%;font-size:11px" placeholder="MZL1...."></textarea>' +
        '<div style="display:flex;gap:6px;margin:6px 0"><button class="m-btn" id="lpScanG" style="flex:1">Сканировать</button><button class="m-btn ok" id="lpOkG" style="flex:1">Принять</button></div>' +
        '<div id="lpAnsG" style="display:none"><div class="sub-t">2. Покажите этот ответ другу</div>' +
        '<div style="background:#fff;padding:8px;border-radius:12px;display:inline-block;margin:8px 0"><canvas id="lpQrG" style="display:none;max-width:100%"></canvas></div>' +
        '<textarea id="lpCodeG" class="modal-in" readonly rows="2" style="width:100%;font-size:11px"></textarea><button class="m-btn" id="lpCopyG" style="width:100%;margin-top:6px">Скопировать ответ</button></div></div>' +
      '<div id="lpVidBox" style="display:none;margin-top:8px"><video id="lpVid" playsinline muted style="width:100%;border-radius:12px"></video></div>' +
      '<div class="sub-t" id="lpMsg" style="min-height:16px;margin-top:8px"></div>' +
      '<div class="m-btns"><button class="m-btn" id="lpClose">Закрыть</button></div></div>';
    document.body.appendChild(m);
    var copy = function (id) { var v = $(id).value; if (navigator.clipboard) navigator.clipboard.writeText(v); $('lpMsg').textContent = 'Код скопирован'; };
    $('lpClose').onclick = function () { stopScanLp(); $('lpModal').classList.remove('open'); };
    $('lpHost').onclick = function () { show('lpStepHost'); $('lpMsg').textContent = 'Готовлю код…'; guard(async function () { drawCode('lpQrH', 'lpCodeH', await startHost()); $('lpMsg').textContent = ''; }); };
    $('lpJoin').onclick = function () { show('lpStepGuest'); $('lpAnsG').style.display = 'none'; $('lpMsg').textContent = ''; };
    $('lpCopyH').onclick = function () { copy('lpCodeH'); }; $('lpCopyG').onclick = function () { copy('lpCodeG'); };
    $('lpScanH').onclick = function () { scanLp(function (v) { $('lpInH').value = v; $('lpOkH').click(); }); };
    $('lpScanG').onclick = function () { scanLp(function (v) { $('lpInG').value = v; $('lpOkG').click(); }); };
    $('lpOkH').onclick = function () { guard(async function () { $('lpMsg').textContent = 'Соединяю…'; var r = await acceptAnswer($('lpInH').value); $('lpMsg').textContent = r === 'dup' ? 'Ответ уже принят. Ждём соединения…' : 'Ждём соединения…'; }); };
    $('lpOkG').onclick = function () { guard(async function () { $('lpMsg').textContent = 'Готовлю ответ…'; var code = await acceptOffer($('lpInG').value); $('lpAnsG').style.display = ''; drawCode('lpQrG', 'lpCodeG', code); $('lpMsg').textContent = 'Покажите ответ другу и подождите соединения.'; }); };
    status();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', build); else build();
})();
