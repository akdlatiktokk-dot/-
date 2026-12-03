/* Mozai P2P v3.8 — Hybrid Transport Coordinator (Вариант 3) */
(function () {
  'use strict';

  var CFG_KEY = 'mz_hybrid_cfg_v38';
  var SEEN_KEY = 'mz_hybrid_seen_ids';
  var DEFAULT_CFG = {
    wsUrl: '',
    stunUrls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'],
    turnUrl: '',
    turnUser: '',
    turnPass: '',
    autoSwitch: true
  };

  function loadCfg() {
    try {
      var raw = JSON.parse(localStorage.getItem(CFG_KEY) || 'null');
      return Object.assign({}, DEFAULT_CFG, raw || {});
    } catch (e) {
      return Object.assign({}, DEFAULT_CFG);
    }
  }
  function saveCfg(c) {
    localStorage.setItem(CFG_KEY, JSON.stringify(c));
  }

  var cfg = loadCfg();
  var ws = null;
  var wsConnected = false;
  var wsReconnectTimer = null;
  var rtcPeers = Object.create(null);
  var nativePeers = Object.create(null);
  var pendingIce = Object.create(null);
  var seenIds = new Set(JSON.parse(localStorage.getItem(SEEN_KEY) || '[]').slice(-500));

  function markSeen(id) {
    if (!id) return false;
    if (seenIds.has(id)) return true;
    seenIds.add(id);
    if (seenIds.size > 600) {
      seenIds = new Set(Array.from(seenIds).slice(-500));
    }
    try { localStorage.setItem(SEEN_KEY, JSON.stringify(Array.from(seenIds))); } catch (e) {}
    return false;
  }

  function norm(u) {
    return typeof normalizeUser === 'function' ? normalizeUser(u) : String(u || '').trim().toLowerCase();
  }

  function buildIceServers() {
    var list = [];
    (cfg.stunUrls || []).forEach(function (u) {
      if (u && /^stuns?:/i.test(u.trim())) list.push({ urls: u.trim() });
    });
    if (cfg.turnUrl && /^turns?:/i.test(cfg.turnUrl.trim())) {
      var entry = { urls: cfg.turnUrl.trim() };
      if (cfg.turnUser) entry.username = cfg.turnUser;
      if (cfg.turnPass) entry.credential = cfg.turnPass;
      list.push(entry);
    }
    return list.length ? list : [{ urls: 'stun:stun.l.google.com:19302' }];
  }

  function pinPeerKey(username, pub, key) {
    if (!pub || pub.kty !== 'EC' || pub.crv !== 'P-256') return;
    var u = norm(username);
    var pins = typeof lsGet === 'function' ? lsGet('mz_peer_pubs', {}) : {};
    pins[u] = { pub: { kty: 'EC', crv: 'P-256', x: pub.x, y: pub.y }, key: key || u, user: username };
    if (typeof lsSet === 'function') lsSet('mz_peer_pubs', pins);
  }

  function ensureDirectChat(username) {
    if (typeof db === 'undefined') return null;
    var u = norm(username);
    var c = db.find(function (x) { return norm(x.id) === u; });
    if (!c) {
      c = {
        id: username,
        n: username,
        i: username.replace('@', '').slice(0, 2).toUpperCase(),
        s: '🔒 Гибридный P2P канал',
        u: 0,
        pin: false,
        pinMsg: null,
        m: []
      };
      db.unshift(c);
      if (typeof save === 'function') save();
      if (typeof drawChats === 'function') drawChats();
    }
    if (typeof listenRoom === 'function') listenRoom(c);
    return c;
  }

  function markMsgSent(chatId, msgId) {
    if (typeof db === 'undefined') return;
    var ch = db.find(function (x) { return norm(x.id) === norm(chatId); });
    if (!ch) return;
    var m = ch.m.find(function (x) { return x.id === msgId && x.o; });
    if (m && (!m.delivery || m.delivery === 'queued')) {
      m.delivery = 'sent';
      if (typeof save === 'function') save();
      if (typeof cur !== 'undefined' && cur === ch.id && typeof drawMsgs === 'function') drawMsgs();
      if (typeof drawChats === 'function') drawChats();
    }
  }

  function wsSend(obj) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(obj));
      return true;
    }
    return false;
  }

  async function connectSignaling() {
    if (!cfg.wsUrl || !/^wss?:\/\//i.test(cfg.wsUrl)) {
      updateStatusLine('WebSocket не задан — укажите wss:// в Настройках для интернета или используйте локальный канал');
      return;
    }
    if (!navigator.onLine) {
      updateStatusLine('Офлайн — автопереключение на локальный канал / очередь');
      return;
    }
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;

    await identityReady;
    try {
      ws = new WebSocket(cfg.wsUrl);
    } catch (e) {
      scheduleReconnect();
      return;
    }

    ws.onopen = function () {
      wsConnected = true;
      updateStatusLine('WebSocket подключён (' + cfg.wsUrl + ')');
      wsSend({
        type: 'register',
        username: myUser,
        key: myKey,
        pubKey: identityPublicJwk
      });
      updateHybridBadge();
      if (typeof flushOutbox === 'function') flushOutbox();
    };

    ws.onmessage = async function (ev) {
      var msg;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'lookup_result' && msg.online && msg.pubKey) {
        pinPeerKey(msg.username, msg.pubKey, msg.key);
        startWebRtcOffer(msg.username);
      } else if (msg.type === 'offer') {
        if (msg.fromPubKey) pinPeerKey(msg.from, msg.fromPubKey, msg.fromKey);
        await handleWebRtcOffer(msg.from, msg.payload);
      } else if (msg.type === 'answer') {
        if (msg.fromPubKey) pinPeerKey(msg.from, msg.fromPubKey, msg.fromKey);
        await handleWebRtcAnswer(msg.from, msg.payload);
      } else if (msg.type === 'ice') {
        await handleWebRtcIce(msg.from, msg.payload);
      }
    };

    ws.onclose = function () {
      wsConnected = false;
      updateStatusLine('WebSocket отключён — повтор через 5 сек / локальный режим');
      updateHybridBadge();
      scheduleReconnect();
      if (typeof flushOutbox === 'function') flushOutbox();
    };

    ws.onerror = function () {
      try { ws.close(); } catch (e) {}
    };
  }

  function scheduleReconnect() {
    if (wsReconnectTimer) return;
    wsReconnectTimer = setTimeout(function () {
      wsReconnectTimer = null;
      connectSignaling();
    }, 5000);
  }

  function createWebRtcPeer(targetUser) {
    var u = norm(targetUser);
    if (rtcPeers[u] && rtcPeers[u].pc) {
      try { rtcPeers[u].pc.close(); } catch (e) {}
    }
    var pc = new RTCPeerConnection({ iceServers: buildIceServers() });
    var state = { pc: pc, dc: null, open: false, user: targetUser };
    rtcPeers[u] = state;

    pc.onicecandidate = function (e) {
      if (e.candidate) {
        wsSend({ type: 'ice', to: targetUser, payload: e.candidate.toJSON() });
      }
    };
    pc.onconnectionstatechange = function () {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed' || pc.connectionState === 'disconnected') {
        state.open = false;
        updateHybridBadge();
        if (typeof flushOutbox === 'function') flushOutbox();
      }
    };
    return state;
  }

  function wireDataChannel(state, dc) {
    state.dc = dc;
    dc.onopen = function () {
      state.open = true;
      updateStatusLine('WebRTC DataChannel открыт с ' + state.user);
      updateHybridBadge();
      if (typeof flushOutbox === 'function') flushOutbox();
    };
    dc.onclose = function () {
      state.open = false;
      updateHybridBadge();
    };
    dc.onmessage = async function (ev) {
      var pkt;
      try { pkt = JSON.parse(ev.data); } catch (e) { return; }
      await handleIncomingEnvelope(state.user, pkt, 'Internet-WebRTC');
    };
  }

  async function startWebRtcOffer(targetUser) {
    var u = norm(targetUser);
    if (rtcPeers[u] && rtcPeers[u].open) return;
    var state = createWebRtcPeer(targetUser);
    var dc = state.pc.createDataChannel('mozai-hybrid');
    wireDataChannel(state, dc);
    var offer = await state.pc.createOffer();
    await state.pc.setLocalDescription(offer);
    wsSend({ type: 'offer', to: targetUser, payload: state.pc.localDescription });
  }

  async function handleWebRtcOffer(fromUser, offer) {
    var u = norm(fromUser);
    var state = createWebRtcPeer(fromUser);
    state.pc.ondatachannel = function (e) { wireDataChannel(state, e.channel); };
    await state.pc.setRemoteDescription(new RTCSessionDescription(offer));
    var ans = await state.pc.createAnswer();
    await state.pc.setLocalDescription(ans);
    wsSend({ type: 'answer', to: fromUser, payload: state.pc.localDescription });
    if (pendingIce[u]) {
      for (var i = 0; i < pendingIce[u].length; i++) {
        await state.pc.addIceCandidate(new RTCIceCandidate(pendingIce[u][i])).catch(function () {});
      }
      delete pendingIce[u];
    }
  }

  async function handleWebRtcAnswer(fromUser, answer) {
    var u = norm(fromUser);
    var state = rtcPeers[u];
    if (!state || !state.pc) return;
    await state.pc.setRemoteDescription(new RTCSessionDescription(answer));
    if (pendingIce[u]) {
      for (var i = 0; i < pendingIce[u].length; i++) {
        await state.pc.addIceCandidate(new RTCIceCandidate(pendingIce[u][i])).catch(function () {});
      }
      delete pendingIce[u];
    }
  }

  async function handleWebRtcIce(fromUser, cand) {
    var u = norm(fromUser);
    var state = rtcPeers[u];
    if (state && state.pc && state.pc.remoteDescription) {
      await state.pc.addIceCandidate(new RTCIceCandidate(cand)).catch(function () {});
    } else {
      if (!pendingIce[u]) pendingIce[u] = [];
      pendingIce[u].push(cand);
    }
  }

  async function initNativeBridge() {
    if (!window.MozaiNativeBridge) return;
    await identityReady;
    try {
      window.MozaiNativeBridge.announce(JSON.stringify({
        id: myUser,
        displayName: myUser,
        publicKeyB64: JSON.stringify(identityPublicJwk || {}),
        fingerprint: myKey
      }));
      window.MozaiNativeBridge.startBleScanAndAdvertise();
      window.MozaiNativeBridge.discoverWifiDirectPeers();
    } catch (e) {
      console.warn('Native bridge init error', e);
    }
  }

  window.addEventListener('mozai-native-event', async function (ev) {
    var detail = ev && ev.detail;
    if (!detail) return;
    if (detail.event === 'PEER_FOUND' && detail.peer) {
      var p = detail.peer;
      var u = norm(p.id);
      if (p.publicKeyB64) {
        try { pinPeerKey(p.id, JSON.parse(p.publicKeyB64), p.fingerprint); } catch (e) {}
      }
      nativePeers[u] = { peerId: p.id, transport: p.transport || 'Native-Local', ts: Date.now() };
      updateHybridBadge();
      if (typeof flushOutbox === 'function') flushOutbox();
    } else if (detail.event === 'ENVELOPE_IN' && detail.envelope) {
      var env = detail.envelope;
      var sender = (env.d && env.d.uname) || env.from || '';
      if (sender) await handleIncomingEnvelope(sender, env, detail.transport || 'Native-Local');
    }
  });

  async function handleIncomingEnvelope(senderUser, pkt, transportLabel) {
    if (!pkt || typeof pkt !== 'object') return;
    if (pkt.k === 'ack' && pkt.id) {
      var ch = db.find(function (x) { return norm(x.id) === norm(senderUser); });
      var msg = ch && ch.m.find(function (x) { return x.id === pkt.id && x.o; });
      if (msg && msg.delivery !== 'read') {
        msg.delivery = 'delivered';
        if (typeof save === 'function') save();
        if (typeof cur !== 'undefined' && cur === ch.id && typeof drawMsgs === 'function') drawMsgs();
        if (typeof drawChats === 'function') drawChats();
      }
      return;
    }

    if (pkt.k === 'msg' && pkt.id && pkt.d) {
      if (markSeen(pkt.id)) {
        sendAck(senderUser, pkt.id);
        return;
      }
      var d = Object.assign({}, pkt.d, { uname: senderUser, from: pkt.d.from || senderUser, _transport: transportLabel });
      var chat = ensureDirectChat(senderUser);
      if (chat && typeof chat._handleIn === 'function') {
        await chat._handleIn(d, pkt.id);
      }
      sendAck(senderUser, pkt.id);
    }
  }

  function sendAck(targetUser, msgId) {
    var u = norm(targetUser);
    var ackPkt = JSON.stringify({ k: 'ack', id: msgId, from: myUser });
    if (rtcPeers[u] && rtcPeers[u].open && rtcPeers[u].dc) {
      try { rtcPeers[u].dc.send(ackPkt); return; } catch (e) {}
    }
    if (window.MozaiNativeBridge && nativePeers[u]) {
      try { window.MozaiNativeBridge.sendEncryptedPayload(nativePeers[u].peerId, ackPkt); } catch (e) {}
    }
  }

  var origPublishPayload = window.publishPayload;
  window.publishPayload = async function (c, id, payload, meta) {
    if (c.id.indexOf('notes_') === 0) return;

    if (isDirectChat(c)) {
      var u = norm(c.id);
      var online = navigator.onLine && wsConnected;
      var rtc = rtcPeers[u];

      if (online && rtc && rtc.open && rtc.dc && rtc.dc.readyState === 'open') {
        meta.e2e = await encryptDM(payload, c);
        rtc.dc.send(JSON.stringify({ k: 'msg', id: id, d: meta }));
        markMsgSent(c.id, id);
        return;
      }
      if (online && (!rtc || !rtc.open)) {
        wsSend({ type: 'lookup', to: c.id });
      }

      if (window.MozaiLocal && MozaiLocal.isOpen(c.id)) {
        meta.e2e = await encryptDM(payload, c);
        if (await MozaiLocal.send(c.id, { k: 'msg', id: id, d: meta })) {
          markMsgSent(c.id, id);
          return;
        }
      }

      if (window.MozaiNativeBridge && nativePeers[u]) {
        meta.e2e = await encryptDM(payload, c);
        var envStr = JSON.stringify({ k: 'msg', id: id, from: myUser, d: meta });
        if (window.MozaiNativeBridge.sendEncryptedPayload(nativePeers[u].peerId, envStr)) {
          markMsgSent(c.id, id);
          return;
        }
      }
    }

    if (typeof origPublishPayload === 'function') {
      var res = await origPublishPayload(c, id, payload, meta);
      markMsgSent(c.id, id);
      return res;
    }
    throw new Error('Нет активного канала связи — сообщение остаётся в очереди');
  };

  function hasAnyHybridTransport() {
    var anyRtc = Object.keys(rtcPeers).some(function (k) { return rtcPeers[k] && rtcPeers[k].open; });
    var anyLan = window.MozaiLocal && MozaiLocal.openCount() > 0;
    var anyNative = Object.keys(nativePeers).length > 0;
    return wsConnected || anyRtc || anyLan || anyNative;
  }

  function updateHybridBadge() {
    var dot = document.getElementById('lpDot');
    if (dot) dot.style.display = hasAnyHybridTransport() ? 'block' : 'none';
  }

  function updateStatusLine(txt) {
    var el = document.getElementById('hybStatusLine');
    if (el) el.textContent = txt;
  }

  function injectHybridSettingsUi() {
    var relayListEl = document.getElementById('relayList');
    if (!relayListEl || document.getElementById('mzHybridSettingsBox')) return;
    var parentBox = relayListEl.closest('.box');
    if (!parentBox || !parentBox.parentNode) return;

    var sec = document.createElement('div');
    sec.className = 'sec';
    sec.textContent = 'Гибридный транспорт (WebSocket + STUN/TURN)';

    var box = document.createElement('div');
    box.className = 'box';
    box.id = 'mzHybridSettingsBox';
    box.innerHTML =
      '<div class="lbl"><span>Адрес WebSocket-сервера сигнализации</span></div>' +
      '<input class="modal-in" id="hybWsUrl" placeholder="wss://signal.example.com" style="margin-bottom:8px">' +
      '<div class="lbl"><span>STUN-серверы (через запятую)</span></div>' +
      '<input class="modal-in" id="hybStunUrls" placeholder="stun:stun.l.google.com:19302" style="margin-bottom:8px">' +
      '<div class="lbl"><span>TURN-сервер (резерв при закрытом NAT)</span></div>' +
      '<input class="modal-in" id="hybTurnUrl" placeholder="turn:turn.example.com:3478" style="margin-bottom:6px">' +
      '<div style="display:flex;gap:8px;margin-bottom:8px">' +
      '<input class="modal-in" id="hybTurnUser" placeholder="TURN логин">' +
      '<input class="modal-in" id="hybTurnPass" type="password" placeholder="TURN пароль">' +
      '</div>' +
      '<button type="button" class="m-btn ok" id="hybSaveBtn" style="width:100%">Сохранить и переподключить</button>' +
      '<div class="sub-t" id="hybStatusLine" style="margin-top:7px">Автопереключение: Интернет ↔ LAN / BLE / Wi-Fi Direct</div>';

    parentBox.parentNode.insertBefore(sec, parentBox);
    parentBox.parentNode.insertBefore(box, parentBox);

    document.getElementById('hybWsUrl').value = cfg.wsUrl || '';
    document.getElementById('hybStunUrls').value = (cfg.stunUrls || []).join(', ');
    document.getElementById('hybTurnUrl').value = cfg.turnUrl || '';
    document.getElementById('hybTurnUser').value = cfg.turnUser || '';
    document.getElementById('hybTurnPass').value = cfg.turnPass || '';

    document.getElementById('hybSaveBtn').onclick = function () {
      cfg.wsUrl = document.getElementById('hybWsUrl').value.trim();
      cfg.stunUrls = document.getElementById('hybStunUrls').value.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
      cfg.turnUrl = document.getElementById('hybTurnUrl').value.trim();
      cfg.turnUser = document.getElementById('hybTurnUser').value.trim();
      cfg.turnPass = document.getElementById('hybTurnPass').value;
      saveCfg(cfg);
      if (ws) { try { ws.close(); } catch (e) {} ws = null; }
      connectSignaling();
      if (typeof showMozaiToast === 'function') {
        showMozaiToast('Гибридный режим', 'Настройки сервера и STUN/TURN сохранены.');
      }
    };
  }

  window.addEventListener('online', function () {
    connectSignaling();
    if (typeof flushOutbox === 'function') flushOutbox();
  });
  window.addEventListener('offline', function () {
    wsConnected = false;
    updateHybridBadge();
    if (typeof flushOutbox === 'function') flushOutbox();
  });

  function boot() {
    injectHybridSettingsUi();
    connectSignaling();
    initNativeBridge();
    setInterval(function () {
      if (navigator.onLine && cfg.wsUrl && !wsConnected) connectSignaling();
      if (typeof flushOutbox === 'function' && typeof outboxQueue !== 'undefined' && outboxQueue.length) flushOutbox();
    }, 10000);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  window.MozaiHybrid = {
    getConfig: function () { return Object.assign({}, cfg); },
    setConfig: function (next) { cfg = Object.assign({}, cfg, next); saveCfg(cfg); connectSignaling(); },
    hasChannel: hasAnyHybridTransport,
    status: function () {
      return {
        wsConnected: wsConnected,
        rtcPeers: Object.keys(rtcPeers).filter(function (k) { return rtcPeers[k].open; }),
        lanPeers: window.MozaiLocal ? MozaiLocal.peers() : [],
        nativePeers: Object.keys(nativePeers)
      };
    }
  };
})();
