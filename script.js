/* 1. Блокировка рекламного виджета Netlify */
(function blockNetlifyBanner() {
  function cleanDom() {
    document.querySelectorAll('body > div:not(.scr):not(.modal):not(.lightbox), body > iframe, body > aside, body > footer, [id*="netlify"], [class*="netlify"]').forEach(function(el) {
      el.remove();
    });
  }
  cleanDom();
  if (typeof MutationObserver !== 'undefined') {
    new MutationObserver(cleanDom).observe(document.documentElement, { childList: true, subtree: true });
  }
})();

/* 2. Инициализация мульти-реле Gun.js и профиля */
var DEFAULT_PEERS = ['https://gun-manhattan.herokuapp.com/gun','https://relay.peer.ooo/gun','https://peer.wallie.io/gun'];
var relayList = lsGet('mz_ui', {}).relays || DEFAULT_PEERS.slice();
function mozaiGunStub(){var n=function(){return n;};n.get=n;n.map=n;n.on=n;n.once=n;n.put=n;n.__stub=true;return n;}
var gun = (typeof Gun !== 'undefined') ? Gun({ peers: relayList }) : mozaiGunStub();

var myKey = '0x' + Array.from(crypto.getRandomValues(new Uint8Array(8))).map(x=>x.toString(16).padStart(2,'0')).join('').toUpperCase();
var myUser = '@anon' + myKey.slice(2, 8).toLowerCase();
var identityPrivateJwk = null, identityPublicJwk = null, identityReady = Promise.resolve();
try { myKey = localStorage.getItem('shifr_key') || myKey; myUser = localStorage.getItem('shifr_user') || myUser; localStorage.setItem('shifr_key', myKey); localStorage.setItem('shifr_user', myUser); identityPrivateJwk = JSON.parse(localStorage.getItem('mz_ecdh_private') || 'null'); } catch (e) {}
async function initIdentity() {
  if (!crypto.subtle || !crypto.subtle.generateKey) throw new Error('WebCrypto недоступен: нужен HTTPS');
  if (identityPrivateJwk) {
    try { var priv=await crypto.subtle.importKey('jwk',identityPrivateJwk,{name:'ECDH',namedCurve:'P-256'},true,['deriveBits']); identityPublicJwk={kty:identityPrivateJwk.kty,crv:identityPrivateJwk.crv,x:identityPrivateJwk.x,y:identityPrivateJwk.y,ext:true,key_ops:[]}; await publishIdentity(); return; } catch(e) { identityPrivateJwk=null; }
  }
  var pair=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveKey','deriveBits']);
  identityPrivateJwk=await crypto.subtle.exportKey('jwk',pair.privateKey); identityPublicJwk=await crypto.subtle.exportKey('jwk',pair.publicKey);
  localStorage.setItem('mz_ecdh_private',JSON.stringify(identityPrivateJwk)); await publishIdentity();
}
async function publishIdentity(){ if(!gun||!identityPublicJwk)return; var path='shifr_users/'+normalizeUser(myUser); var existing=await gunOnce(path); if(existing&&existing.key&&existing.key!==myKey)throw new Error('Этот @username уже зарегистрирован другим ключом. Выберите уникальное имя.'); gun.get(path).put({user:myUser,key:myKey,pub:identityPublicJwk,updated:Date.now()}); }

if (document.getElementById('myKey')) document.getElementById('myKey').textContent = myKey;
if (document.getElementById('unameInp')) document.getElementById('unameInp').value = myUser;

var defDb = [
  { id: 'global_lobby', n: 'Общий эфир P2P', i: '🌐', s: 'децентрализованный канал', u: 0, pin: false, pinMsg: null, m: [] },
  { id: 'notes_' + myKey, n: 'Избранное (Заметки)', i: '★', s: 'локальный сейф', u: 0, pin: true, pinMsg: null, m: [
    { id: '1', t: 'Mozai P2P v2.1: E2E для личных чатов, голосовые (🎤), видеокружки (⭕), свои папки, PIN-код и светлая тема. Плюс фото, редактирование, пересылка и закрепление!', o: 1, tm: 'сейчас', reacts: {} }
  ]}
];
var db = defDb;
var dbReady = false, dbPromise = null;
function openMozaiDb(){ return new Promise(function(resolve,reject){ var req=indexedDB.open('mozai_p2p_v2',2); req.onupgradeneeded=function(){var d=req.result;if(!d.objectStoreNames.contains('state'))d.createObjectStore('state');if(!d.objectStoreNames.contains('outbox'))d.createObjectStore('outbox',{keyPath:'id'});if(!d.objectStoreNames.contains('meta'))d.createObjectStore('meta');}; req.onsuccess=function(){resolve(req.result);}; req.onerror=function(){reject(req.error);}; }); }
async function loadDb(){ try { var idb=await openMozaiDb(); var val=await new Promise(function(resolve,reject){var tx=idb.transaction('state','readonly'),r=tx.objectStore('state').get('chats');r.onsuccess=function(){resolve(r.result);};r.onerror=function(){reject(r.error);};}); if(Array.isArray(val))db=val; else {var legacy=JSON.parse(localStorage.getItem('shifr_db')||'null');if(Array.isArray(legacy))db=legacy; await persistDb(); try{localStorage.removeItem('shifr_db');}catch(_){} } idb.close(); } catch(e){ try{var legacy=JSON.parse(localStorage.getItem('shifr_db')||'null');if(Array.isArray(legacy))db=legacy;}catch(_){} console.warn('IndexedDB недоступна',e); } dbReady=true; }
async function persistDb(){ try{var idb=await openMozaiDb();await new Promise(function(resolve,reject){var tx=idb.transaction('state','readwrite');tx.objectStore('state').put(db,'chats');tx.oncomplete=resolve;tx.onerror=function(){reject(tx.error);};});idb.close();}catch(e){console.error('Не удалось сохранить историю в IndexedDB',e);} }

var cur = null, curTab = 'all', wipeStep = 0, listened = {}, receiptListened = {}, scanStream = null, scanTimer = null;
var mozaiStartedAt = Date.now(); var notificationAudioCtx = null;
var replyTarget = null, activeMsgId = null, editMsgId = null, typingTimers = {}, lastTypeSent = 0;

function save() { if (dbReady) persistDb(); }

function esc(str) {
  return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function normalizeUser(v){return String(v||'').trim().toLowerCase().replace(/^@/,'');}
function validUser(v){return /^@[a-z0-9_]{3,24}$/i.test(v);}
function isDirectChat(c){return !!c && /^@[a-z0-9_]{3,24}$/i.test(c.id);}
function b64Bytes(u8){var o='';for(var i=0;i<u8.length;i+=8192)o+=String.fromCharCode.apply(null,u8.subarray(i,i+8192));return btoa(o);}
function gunOnce(path){var m=/^shifr_users\/(.+)$/.exec(path);if(m){var pin=lsGet('mz_peer_pubs',{})[m[1]];if(pin&&pin.pub)return Promise.resolve({pub:pin.pub,key:pin.key,user:pin.user});}if(!gun||gun.__stub)return Promise.resolve(null);return new Promise(function(resolve){var done=false;gun.get(path).once(function(v){if(!done){done=true;resolve(v||null);}});setTimeout(function(){if(!done){done=true;resolve(null);}},4500);});}
async function dmAesKey(peerJwk,roomId){var priv=await crypto.subtle.importKey('jwk',identityPrivateJwk,{name:'ECDH',namedCurve:'P-256'},false,['deriveBits']);var pub=await crypto.subtle.importKey('jwk',peerJwk,{name:'ECDH',namedCurve:'P-256'},false,[]);var bits=await crypto.subtle.deriveBits({name:'ECDH',public:pub},priv,256);var material=await crypto.subtle.importKey('raw',bits,'HKDF',false,['deriveKey']);return crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:new TextEncoder().encode('mozai-dm-v2:'+roomId),info:new TextEncoder().encode('Mozai P2P E2E')},material,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);}
async function encryptDM(payload,chat){await identityReady;var peer=await gunOnce('shifr_users/'+normalizeUser(chat.id));if(!peer||!peer.pub)throw new Error('У собеседника ещё нет ключа v2. Попросите его открыть Mozai v2 и сохранить @username.');var key=await dmAesKey(peer.pub,roomIdFor(chat.id));var iv=crypto.getRandomValues(new Uint8Array(12));var data=await crypto.subtle.encrypt({name:'AES-GCM',iv:iv},key,new TextEncoder().encode(JSON.stringify(payload)));return {v:2,iv:btoa(String.fromCharCode.apply(null,iv)),data:b64Bytes(new Uint8Array(data))};}
async function decryptDM(packet,fromUser,roomId){try{await identityReady;var peer=await gunOnce('shifr_users/'+normalizeUser(fromUser));if(!peer||!peer.pub)return null;var key=await dmAesKey(peer.pub,roomId);var iv=Uint8Array.from(atob(packet.iv),c=>c.charCodeAt(0));var data=Uint8Array.from(atob(packet.data),c=>c.charCodeAt(0));var plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:iv},key,data);return JSON.parse(new TextDecoder().decode(plain));}catch(e){console.warn('DM decrypt failed',e);return null;}}
async function publishPayload(c,id,payload,meta){if(c.id.indexOf('notes_')===0)return;if(isDirectChat(c)&&window.MozaiLocal&&MozaiLocal.isOpen(c.id)){meta.e2e=await encryptDM(payload,c);if(await MozaiLocal.send(c.id,{k:'msg',id:id,d:meta}))return;throw new Error('Локальный канал оборвался');}if(!gun||gun.__stub)throw new Error('Нет канала связи');if(c.pass){meta.enc=await encryptAES(payload,c.pass,roomIdFor(c.id));}else if(isDirectChat(c)){meta.e2e=await encryptDM(payload,c);}else{Object.assign(meta,payload);}gun.get('shifr_v3_'+roomIdFor(c.id)).get(id).put(meta);}

/* 3. Шифрование AES-256 (Web Crypto API) для закрытых комнат */
async function getCryptoKey(pass, saltStr) {
  var enc = new TextEncoder();
  var keyMat = await crypto.subtle.importKey('raw', enc.encode(pass), { name: 'PBKDF2' }, false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: enc.encode('mozai_salt_' + saltStr), iterations: 60000, hash: 'SHA-256' },
    keyMat,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

async function encryptAES(plainObj, pass, roomId) {
  var key = await getCryptoKey(pass, roomId);
  var iv = crypto.getRandomValues(new Uint8Array(12));
  var enc = new TextEncoder();
  var buf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv }, key, enc.encode(JSON.stringify(plainObj)));
  var combined = new Uint8Array(iv.length + buf.byteLength);
  combined.set(iv, 0);
  combined.set(new Uint8Array(buf), iv.length);
  return b64Bytes(combined);
}

async function decryptAES(b64, pass, roomId) {
  try {
    var bin = atob(b64);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    var iv = bytes.slice(0, 12);
    var data = bytes.slice(12);
    var key = await getCryptoKey(pass, roomId);
    var dec = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv }, key, data);
    return JSON.parse(new TextDecoder().decode(dec));
  } catch (e) {
    return null;
  }
}

/* 4. P2P-синхронизация комнат, сообщений, редактирования, удаления и индикатора печати */
function roomIdFor(t) {
  if (t === 'global_lobby' || t.indexOf('notes_') === 0 || t.indexOf('room_') === 0) return t;
  var a = normalizeUser(myUser).replace(/[^a-z0-9_]/g, '');
  var b = normalizeUser(t).replace(/[^a-z0-9_]/g, '');
  return 'dm_' + [a, b].sort().join('_');
}


/* v2.5: encrypted delivery/read receipts for direct chats */
function receiptPath(c) { return 'shifr_receipt_' + roomIdFor(c.id); }
async function publishReceipt(c, msgId, status) {
  if (!gun || !isDirectChat(c) || !msgId || (status !== 'delivered' && status !== 'read')) return;
  try {
    var packet = await encryptDM({ msgId: String(msgId), status: status }, c);
    gun.get(receiptPath(c)).get(String(msgId) + '_' + normalizeUser(myUser)).put({
      from: myUser, e2e: packet, ts: Date.now()
    });
  } catch (e) { console.warn('Receipt publish failed', e); }
}
function listenReceipts(c) {
  if (!gun || !isDirectChat(c) || receiptListened[c.id]) return;
  receiptListened[c.id] = true;
  gun.get(receiptPath(c)).map().on(async function(row, key) {
    if (!row || !row.e2e || !row.from || normalizeUser(row.from) !== normalizeUser(c.id)) return;
    var receipt = await decryptDM(row.e2e, row.from, roomIdFor(c.id));
    if (!receipt || typeof receipt.msgId !== 'string' || !['delivered','read'].includes(receipt.status)) return;
    var msg = c.m.find(function(m) { return m.id === receipt.msgId && m.o; });
    if (!msg) return;
    var rank = {sent: 0, delivered: 1, read: 2};
    if ((rank[receipt.status] || 0) > (rank[msg.delivery] || 0)) {
      msg.delivery = receipt.status;
      save();
      if (cur === c.id) drawMsgs();
    }
  });
}
function markIncomingRead(c) {
  if (!c || !isDirectChat(c) || !gun || document.hidden || cur !== c.id) return;
  c.m.forEach(function(m) {
    if (!m.o && m.id && m.delivery !== 'read') {
      m.delivery = 'read';
      publishReceipt(c, m.id, 'read');
    }
  });
  save();
}

function listenRoom(c) {
  if (listened[c.id]) return;
  listened[c.id] = true;
  var rId = roomIdFor(c.id);
  listenReceipts(c);

  var handleIn = async function(d, k) {
    if (!d || typeof d !== 'object') return;
    if (d.wiped) {
      c.m = [];
      c.pinMsg = null;
      save();
      if (cur === c.id) { updatePinMsgBar(c); drawMsgs(); }
      drawChats();
      return;
    }

    if (d.e2e) { if(typeof d.uname!=='string'||d.uname.length>32||!d.e2e.iv||!d.e2e.data||String(d.e2e.data).length>1800000)return; var dmPayload=await decryptDM(d.e2e,d.uname,rId); if(!dmPayload||typeof dmPayload!=='object')return; d=Object.assign({},d,dmPayload); }
    var text = typeof d.t==='string'?d.t.slice(0,20000):'';
    var img = typeof d.img==='string'?d.img:'';
    var fwd = d.fwd || '';
    var aud = d.aud || '', vid = d.vid || '', ds = d.ds || 0;
    var quote = null;
    if (d.q) {
      try { quote = JSON.parse(d.q); } catch (e) {}
    }

    if (c.pass && d.enc) {
      var parsed = await decryptAES(d.enc, c.pass, rId);
      if (!parsed) return;
      text = parsed.t || '';
      img = parsed.img || '';
      fwd = parsed.fwd || '';
      aud = parsed.aud || '';
      vid = parsed.vid || '';
      ds = parsed.ds || 0;
      quote = parsed.q || null;
    }

    img = safeData(img, 'image'); aud = safeData(aud, 'audio'); vid = safeData(vid, 'video'); ds = Math.min(999, Number(ds) || 0);
    var existing = c.m.find(function(x) { return x.id === k; });
    if (d.del) {
      if (existing) {
        c.m = c.m.filter(function(x) { return x.id !== k; });
        if (c.pinMsg && c.pinMsg.id === k) c.pinMsg = null;
        save();
        if (cur === c.id) { updatePinMsgBar(c); drawMsgs(); }
        drawChats();
      }
      return;
    }

    if (existing) {
      if (d.ed && (existing.t !== text || !existing.ed)) {
        existing.t = text;
        existing.ed = true;
        save();
        if (cur === c.id) drawMsgs();
        drawChats();
      }
      return;
    }

    if (d.exp && Number(d.exp) <= Date.now()) { gun.get('shifr_v3_' + rId).get(k).put({del:true,ts:Date.now()}); return; }
    if (!text && !img && !aud && !vid) return;
    c.m.push({
      id: k,
      t: text,
      img: img,
      fwd: fwd,
      aud: aud, vid: vid, ds: ds,
      q: quote,
      ed: !!d.ed,
      o: (d.from === myKey ? 1 : 0),
      tm: d.tm || '',
      sender: d.uname || '',
      ts: d.ts || 0,
      exp: Number(d.exp)||0,
      reacts: {}
    });
    if(d.exp) setTimeout(function(){expireMessage(c.id,k,false);},Math.max(0,Number(d.exp)-Date.now()));
    if (d.from !== myKey && isDirectChat(c)) {
      var isReadingNow = (cur === c.id && !document.hidden);
      if (isReadingNow) { var receivedMsg = c.m.find(function(x) { return x.id === k; }); if (receivedMsg) receivedMsg.delivery = 'read'; publishReceipt(c, k, 'read'); }
      else publishReceipt(c, k, 'delivered');
    }
    c.m.sort(function(a, b) { return (a.ts || 0) - (b.ts || 0); });
    if (d.from !== myKey) { if(cur !== c.id)c.u = (c.u || 0) + 1; if ((document.hidden || cur !== c.id) && Number(d.ts||0) >= mozaiStartedAt-3000) notifyIncomingMessage(c, {text:text,img:img,aud:aud,vid:vid,sender:d.uname||c.n,ts:Number(d.ts)||Date.now()}); }
    save();
    if (cur === c.id) drawMsgs();
    drawChats();
  };
  c._handleIn = handleIn;
  gun.get('shifr_v3_' + rId).map().on(handleIn);

  /* Синхронизация реакций эмодзи */
  gun.get('shifr_react_' + rId).map().on(function(rData) {
    if (!rData || !rData.msgId || !rData.from) return;
    var msg = c.m.find(function(x) { return x.id === rData.msgId; });
    if (!msg) return;
    if (!msg.reacts) msg.reacts = {};
    msg.reacts[rData.from] = rData.emo || '';
    save();
    if (cur === c.id) drawMsgs();
  });

  /* Синхронизация закрепленного сообщения */
  gun.get('shifr_pin_' + rId).on(function(pData) {
    if (!pData) return;
    if (!pData.id) {
      c.pinMsg = null;
    } else {
      c.pinMsg = { id: pData.id, t: pData.t || 'Фото' };
    }
    save();
    if (cur === c.id) updatePinMsgBar(c);
  });

  /* Синхронизация статуса "печатает..." */
  gun.get('shifr_type_' + rId).on(function(tData) {
    if (!tData || tData.from === myKey || !tData.ts) return;
    if (Date.now() - tData.ts > 4500) return;
    showPeerTyping(c.id, tData.uname || 'Собеседник');
  });
}

function showPeerTyping(chatId, who) {
  if (typingTimers[chatId]) clearTimeout(typingTimers[chatId]);
  if (cur === chatId) {
    var st = document.getElementById('dStat');
    if (st) {
      st.textContent = '✍️ ' + who + ' печатает...';
      st.classList.add('typing');
    }
  }
  typingTimers[chatId] = setTimeout(function() {
    var c = db.find(function(x) { return x.id === chatId; });
    if (cur === chatId && c) {
      var st = document.getElementById('dStat');
      if (st) {
        st.textContent = c.s;
        st.classList.remove('typing');
      }
    }
  }, 3200);
}

function onType() {
  if (!cur || !gun || cur.indexOf('notes_') === 0) return;
  var now = Date.now();
  if (now - lastTypeSent < 2200) return;
  lastTypeSent = now;
  gun.get('shifr_type_' + roomIdFor(cur)).put({ from: myKey, uname: myUser, ts: now });
}

async function saveUser(btn) {
  var v = document.getElementById('unameInp').value.trim();
  if (v && v[0] !== '@') v = '@' + v;
  if (!validUser(v)) { alert('Username: 3–24 символа, латиница, цифры и _; начинается с @.'); return; }
  var oldUser=myUser;
  try {
    var owner=normalizeUser(v), existing=gun?await gunOnce('shifr_users/'+owner):null;
    if(existing&&existing.key!==myKey){alert('Этот @username уже занят. Выберите другой.');return;}
    myUser=v;localStorage.setItem('shifr_user',myUser);await publishIdentity();if(typeof installCallSignalListener==='function')installCallSignalListener();
    if(btn){btn.textContent='✓';setTimeout(function(){btn.textContent='ОК';},1200);}
  } catch(e) { myUser=oldUser;document.getElementById('unameInp').value=oldUser;alert(e.message||'Не удалось сохранить username'); }
}

/* 5. QR-код и приглашения */
function getInviteLink() {
  return window.location.origin + window.location.pathname + '?add=' + encodeURIComponent(myUser);
}

function drawQrCanvas(txt) {
  var c = document.getElementById('qrCanvas');
  if (!c) return;
  var ctx = c.getContext('2d'), sz = 25, sc = 8, pad = 12;
  c.width = c.height = sz * sc + pad * 2;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = '#0b0b0c';
  function finder(x, y) {
    ctx.fillRect(pad + x * sc, pad + y * sc, 7 * sc, 7 * sc);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(pad + (x + 1) * sc, pad + (y + 1) * sc, 5 * sc, 5 * sc);
    ctx.fillStyle = '#0b0b0c';
    ctx.fillRect(pad + (x + 2) * sc, pad + (y + 2) * sc, 3 * sc, 3 * sc);
  }
  finder(0, 0); finder(sz - 7, 0); finder(0, sz - 7);
  var bits = [];
  for (var i = 0; i < txt.length; i++) {
    var code = txt.charCodeAt(i);
    for (var b = 7; b >= 0; b--) bits.push((code >> b) & 1);
  }
  var bi = 0;
  for (var r = 0; r < sz; r++) {
    for (var col = 0; col < sz; col++) {
      if ((r < 8 && col < 8) || (r < 8 && col >= sz - 8) || (r >= sz - 8 && col < 8)) continue;
      var bit = (r === 6 || col === 6) ? ((r + col) % 2 === 0) : (bits[bi % bits.length] ^ ((r * 3 + col * 5) % 2 === 0));
      bi++;
      if (bit) ctx.fillRect(pad + col * sc, pad + r * sc, sc, sc);
    }
  }
}

function openQr() {
  var link = getInviteLink();
  if (typeof QRious !== 'undefined') {
    new QRious({ element: document.getElementById('qrCanvas'), value: link, size: 200, background: '#ffffff', foreground: '#0b0b0c', level: 'M' });
  } else {
    drawQrCanvas(link);
  }
  document.getElementById('qrUserTxt').textContent = myUser + ' • ' + myKey;
  document.getElementById('qrModal').classList.add('open');
}

function copyInvite(btn) {
  var link = getInviteLink();
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(link);
  } else {
    var t = document.createElement('textarea');
    t.value = link;
    document.body.appendChild(t);
    t.select();
    document.execCommand('copy');
    document.body.removeChild(t);
  }
  if (btn) {
    var old = btn.textContent;
    btn.textContent = '✓ Ссылка скопирована';
    setTimeout(function() { btn.textContent = old; }, 1800);
  }
}

function closeQr() { document.getElementById('qrModal').classList.remove('open'); }

function startScan() {
  var box = document.getElementById('scanBox'), vid = document.getElementById('scanVid');
  if (!box || !vid) return;
  box.style.display = 'block';
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    box.innerHTML = '<div class="sub-t" style="padding:8px">Камера недоступна — вставьте ссылку или @username в поле выше.</div>';
    return;
  }
  navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }).then(function(stream) {
    scanStream = stream;
    vid.srcObject = stream;
    vid.play();
    if ('BarcodeDetector' in window) {
      var det = new BarcodeDetector({ formats: ['qr_code'] });
      scanTimer = setInterval(function() {
        det.detect(vid).then(function(codes) {
          if (codes && codes.length) {
            var raw = codes[0].rawValue || '';
            var m = raw.match(/add=([^&]+)/);
            var target = m ? decodeURIComponent(m[1]) : raw;
            stopScan();
            createChat(target);
          }
        }).catch(function() {});
      }, 400);
    }
  }).catch(function() {
    box.innerHTML = '<div class="sub-t" style="padding:8px">Нет доступа к камере — вставьте @username вручную.</div>';
  });
}

function stopScan() {
  if (scanTimer) { clearInterval(scanTimer); scanTimer = null; }
  if (scanStream) { scanStream.getTracks().forEach(function(t) { t.stop(); }); scanStream = null; }
  var box = document.getElementById('scanBox');
  if (box) box.style.display = 'none';
}

/* 6. Папки Telegram, список чатов и закрепление */
function setTab(tab, el) {
  curTab = tab;
  document.querySelectorAll('#folderTabs .tab').forEach(function(t) { t.classList.remove('act'); });
  if (el) el.classList.add('act');
  drawChats();
}

function drawChats() {
  var q = document.getElementById('q').value.toLowerCase();
  var el = document.getElementById('clist');
  var searchMatches = Object.create(null);
  el.innerHTML = '';

  db.forEach(function(c) { listenRoom(c); });

  var sorted = db.slice().sort(function(a, b) {
    if (!!a.pin !== !!b.pin) return a.pin ? -1 : 1;
    var ta = a.m.length ? (a.m[a.m.length - 1].ts || 0) : 0;
    var tb = b.m.length ? (b.m[b.m.length - 1].ts || 0) : 0;
    return tb - ta;
  });

  sorted.filter(function(c) {
    var nameMatch = !q || String(c.n || '').toLowerCase().indexOf(q) !== -1;
    var messageMatch = q ? c.m.slice().reverse().find(function(m) {
      var haystack = [m.t, m.sender, m.fwd, m.q && m.q.t].filter(Boolean).join(' ').toLowerCase();
      return haystack.indexOf(q) !== -1;
    }) : null;
    searchMatches[c.id] = messageMatch || null;
    if (!nameMatch && !messageMatch) return false;
    var isGroup = (c.id === 'global_lobby' || c.id.indexOf('room_') === 0);
    if (curTab.indexOf('f_') === 0) {
      var fo = folders.find(function(x) { return 'f_' + x.id === curTab; });
      if (!fo || fo.chats.indexOf(c.id) === -1) return false;
    }
    if (curTab === 'dm' && isGroup) return false;
    if (curTab === 'group' && !isGroup) return false;
    if (curTab === 'unread' && !(c.u > 0)) return false;
    return true;
  }).forEach(function(c) {
    var l = c.m[c.m.length - 1];
    var d = document.createElement('div');
    d.className = 'item' + (c.pin ? ' pinned' : '') + (searchMatches[c.id] ? ' search-result' : '');
    d.onclick = function() {
      var match = matched;
      openChat(c.id);
      if (match) setTimeout(function() {
        var nodes = document.querySelectorAll('#mlist [data-mid]');
        for (var j = 0; j < nodes.length; j++) if (nodes[j].getAttribute('data-mid') === match.id) {
          nodes[j].classList.add('search-hit');
          nodes[j].scrollIntoView({behavior:'smooth', block:'center'});
          setTimeout(function(){ nodes[j].classList.remove('search-hit'); }, 2600);
          break;
        }
      }, 80);
    };
    var matched = searchMatches[c.id];
    var previewMsg = matched || l;
    var prevTxt = previewMsg ? (previewMsg.aud ? '🎤 Голосовое' : previewMsg.vid ? '⭕ Видеосообщение' : previewMsg.img ? '🖼️ Фото' + (previewMsg.t ? ': ' + previewMsg.t : '') : previewMsg.t) : '';
    var p = matched ? 'Найдено: ' + (matched.o ? 'Вы: ' : (matched.sender ? matched.sender + ': ' : '')) + prevTxt : l ? (l.o ? 'Вы: ' : (l.sender ? l.sender + ': ' : '')) + prevTxt : 'Нажмите, чтобы написать';
    var b = c.u ? '<span class="bdg">' + c.u + '</span>' : '';
    var pinMark = c.pin ? '📌 ' : '';
    d.innerHTML =
      '<div class="ava">' + esc(c.i) + '</div>' +
      '<div class="info">' +
        '<div class="row"><span class="name">' + pinMark + esc(c.n) + '</span><span class="time">' + (l ? esc(l.tm) : '') + '</span></div>' +
        '<div class="row"><span class="prev">' + esc(p) + '</span>' + b + '</div>' +
      '</div>';
    el.appendChild(d);
  });
}

function togglePin() {
  if (!cur) return;
  var c = db.find(function(x) { return x.id === cur; });
  if (!c) return;
  c.pin = !c.pin;
  save();
  updatePinBtn(c);
  drawChats();
}

function updatePinBtn(c) {
  var btn = document.getElementById('pinBtn');
  if (btn) btn.classList.toggle('pin-on', !!c.pin);
}

function nav(id, open) {
  document.getElementById('s1').classList.toggle('hid-l', !!open);
  document.getElementById(id).classList.toggle('hid-r', !open);
  if (!open && id === 's2') cancelReply();
}

function openChat(id) {
  cur = id;
  var c = db.find(function(x) { return x.id === id; });
  if (!c) return;
  c.u = 0;
  save();
  markIncomingRead(c);
  document.getElementById('dAva').textContent = c.i;
  document.getElementById('dName').textContent = c.n;
  var st = document.getElementById('dStat');
  st.textContent = c.s;
  st.classList.remove('typing');
  updatePinBtn(c);
  updatePinMsgBar(c);
  cancelReply();
  if (c.pass) fpOf(c).then(function(f) { c.fp = f; if (cur === c.id) drawMsgs(); });
  drawMsgs();
  drawChats();
  nav('s2', 1);
}

/* 7. Закрепленное сообщение внутри чата */
function updatePinMsgBar(c) {
  var bar = document.getElementById('pinMsgBar');
  if (!bar) return;
  if (c && c.pinMsg && c.pinMsg.id) {
    document.getElementById('pinMsgTxt').textContent = c.pinMsg.t;
    bar.classList.add('show');
  } else {
    bar.classList.remove('show');
  }
}

function pinActiveMsg() {
  if (!cur || !activeMsgId) return;
  var c = db.find(function(x) { return x.id === cur; });
  var m = c && c.m.find(function(x) { return x.id === activeMsgId; });
  closeMsgModal();
  if (!m) return;
  c.pinMsg = { id: m.id, t: m.t || (m.img ? '🖼️ Фото' : 'Сообщение') };
  save();
  updatePinMsgBar(c);
  if (gun && c.id.indexOf('notes_') !== 0) {
    gun.get('shifr_pin_' + roomIdFor(c.id)).put(c.pinMsg);
  }
}

function unpinMsg() {
  if (!cur) return;
  var c = db.find(function(x) { return x.id === cur; });
  if (!c) return;
  c.pinMsg = null;
  save();
  updatePinMsgBar(c);
  if (gun && c.id.indexOf('notes_') !== 0) {
    gun.get('shifr_pin_' + roomIdFor(c.id)).put({ id: '', t: '' });
  }
}

function jumpToPinned() {
  if (!cur) return;
  var c = db.find(function(x) { return x.id === cur; });
  if (!c || !c.pinMsg) return;
  var el = Array.from(document.querySelectorAll('[data-mid]')).find(function(node){return node.getAttribute('data-mid')===c.pinMsg.id;});
  if (el) {
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.add('hl');
    setTimeout(function() { el.classList.remove('hl'); }, 1500);
  }
}

/* 8. Отрисовка сообщений, фото, пересылки, редактирования, удаления и реакций */
function drawMsgs() {
  var c = db.find(function(x) { return x.id === cur; });
  if (!c) return;
  var el = document.getElementById('mlist');
  var bannerText = c.pass
    ? '🔐 Закрытая комната AES-GCM. Все участники используют общий пароль.' + (c.fp ? ' Отпечаток: ' + esc(c.fp) + ' — сверьте с участниками.' : '')
    : isDirectChat(c) ? '🔐 Личный чат E2E: ECDH P-256 + AES-GCM. Реле получают шифротекст.' : '🌐 Общий P2P-канал. Не отправляйте здесь конфиденциальные данные.';
  el.innerHTML = '<div class="sys">' + bannerText + '</div>';

  c.m.forEach(function(m) {
    var d = document.createElement('div');
    d.className = 'm ' + (m.o ? 'm-out' : 'm-in');
    d.setAttribute('data-mid', m.id);
    d.onclick = function() { openMsgMenu(m.id); };

    var whoHtml = (!m.o && m.sender)
      ? '<div style="font-size:11px;color:var(--sub);margin-bottom:2px">' + esc(m.sender) + '</div>'
      : '';

    var fwdHtml = m.fwd
      ? '<div class="fwd-lbl">↪ Переслано от ' + esc(m.fwd) + '</div>'
      : '';

    var quoteHtml = '';
    if (m.q && m.q.t) {
      quoteHtml = '<div class="q-box"><div class="q-who">' + esc(m.q.who || 'Сообщение') + '</div><div class="q-txt">' + esc(m.q.t) + '</div></div>';
    }

    var safeImg = safeData(m.img,'image');
    var imgHtml = safeImg ? '<img class="m-img" src="' + safeImg + '" alt="Фото" onclick="event.stopPropagation();openLightbox(this.src)">' : '';

    var reactsHtml = '';
    if (m.reacts) {
      var counts = {};
      Object.keys(m.reacts).forEach(function(uid) {
        var em = m.reacts[uid];
        if (em) counts[em] = (counts[em] || 0) + 1;
      });
      var keys = Object.keys(counts);
      if (keys.length) {
        reactsHtml = '<div class="reacts">' + keys.map(function(em) {
          return '<span class="r-pill">' + esc(em) + (counts[em] > 1 ? ' ' + counts[em] : '') + '</span>'; 
        }).join('') + '</div>';
      }
    }

    var edTag = m.ed ? 'изм. ' : '';
    d.innerHTML = whoHtml + fwdHtml + quoteHtml + imgHtml + mediaHtml(m) + esc(m.t) + reactsHtml + '<span class="meta">' + edTag + esc(m.tm) + (m.o ? (isDirectChat(c) ? '<span class="receipt" title="' + (m.delivery === 'read' ? 'Прочитано' : m.delivery === 'delivered' ? 'Доставлено' : m.delivery === 'queued' ? 'В очереди (офлайн)' : 'Отправлено') + '">' + (m.delivery === 'read' ? '✓✓' : m.delivery === 'delivered' ? '✓' : m.delivery === 'queued' ? '⏳' : '◷') + '</span>' : ' ✓✓') : '') + '</span>';
    el.appendChild(d);
  });
  el.scrollTop = el.scrollHeight;
}

function openMsgMenu(msgId) {
  activeMsgId = msgId;
  var c = db.find(function(x) { return x.id === cur; });
  var m = c && c.m.find(function(x) { return x.id === msgId; });
  var editBtn = document.getElementById('editBtn');
  if (editBtn) editBtn.style.display = (m && m.o && m.t) ? 'block' : 'none';
  document.getElementById('msgModal').classList.add('open');
}

function closeMsgModal() {
  document.getElementById('msgModal').classList.remove('open');
}

function addReact(emo) {
  if (!cur || !activeMsgId) return;
  var c = db.find(function(x) { return x.id === cur; });
  var m = c && c.m.find(function(x) { return x.id === activeMsgId; });
  if (!m) return;
  if (!m.reacts) m.reacts = {};
  m.reacts[myKey] = (m.reacts[myKey] === emo) ? '' : emo;
  save();
  drawMsgs();
  closeMsgModal();
  if (gun && c.id.indexOf('notes_') !== 0) {
    var rId = roomIdFor(c.id);
    gun.get('shifr_react_' + rId).get(activeMsgId + '_' + myKey).put({
      msgId: activeMsgId,
      from: myKey,
      emo: m.reacts[myKey]
    });
  }
}

function startReply() {
  if (!cur || !activeMsgId) return;
  var c = db.find(function(x) { return x.id === cur; });
  var m = c && c.m.find(function(x) { return x.id === activeMsgId; });
  closeMsgModal();
  if (!m) return;
  editMsgId = null;
  replyTarget = {
    id: m.id,
    who: m.o ? 'Вы' : (m.sender || c.n),
    t: m.t || (m.img ? '🖼️ Фото' : '')
  };
  document.getElementById('repWho').textContent = 'Ответ: ' + replyTarget.who;
  document.getElementById('repTxt').textContent = replyTarget.t;
  document.getElementById('repBar').classList.add('show');
  document.getElementById('minp').focus();
}

function startEdit() {
  if (!cur || !activeMsgId) return;
  var c = db.find(function(x) { return x.id === cur; });
  var m = c && c.m.find(function(x) { return x.id === activeMsgId; });
  closeMsgModal();
  if (!m || !m.o) return;
  replyTarget = null;
  editMsgId = m.id;
  document.getElementById('repWho').textContent = '✏️ Редактирование сообщения';
  document.getElementById('repTxt').textContent = m.t;
  document.getElementById('repBar').classList.add('show');
  var inp = document.getElementById('minp');
  inp.value = m.t;
  inp.focus();
}

function cancelReply() {
  if (rec) voiceStop(false);
  replyTarget = null;
  editMsgId = null;
  var bar = document.getElementById('repBar');
  if (bar) bar.classList.remove('show');
}

function deleteMsgForAll() {
  if (!cur || !activeMsgId) return;
  var c = db.find(function(x) { return x.id === cur; });
  if (!c) return;
  var delId = activeMsgId;
  c.m = c.m.filter(function(x) { return x.id !== delId; });
  if (c.pinMsg && c.pinMsg.id === delId) {
    c.pinMsg = null;
    updatePinMsgBar(c);
  }
  closeMsgModal();
  save();
  drawMsgs();
  drawChats();
  if (gun && c.id.indexOf('notes_') !== 0) {
    gun.get('shifr_v3_' + roomIdFor(c.id)).get(delId).put({ del: true, ts: Date.now() });
  }
}

function openFwdModal() {
  if (!cur || !activeMsgId) return;
  closeMsgModal();
  var list = document.getElementById('fwdList');
  list.innerHTML = '';
  db.forEach(function(targetChat) {
    var btn = document.createElement('button');
    btn.className = 'm-btn';
    btn.style.width = '100%';
    btn.style.textAlign = 'left';
    btn.textContent = targetChat.i + ' ' + targetChat.n;
    btn.onclick = function() { forwardMsgTo(targetChat.id); };
    list.appendChild(btn);
  });
  document.getElementById('fwdModal').classList.add('open');
}

function closeFwdModal() {
  document.getElementById('fwdModal').classList.remove('open');
}

async function forwardMsgTo(targetId) {
  var srcChat = db.find(function(x) { return x.id === cur; });
  var dstChat = db.find(function(x) { return x.id === targetId; });
  var m = srcChat && srcChat.m.find(function(x) { return x.id === activeMsgId; });
  closeFwdModal();
  if (!m || !dstChat) return;

  var fwdFrom = m.fwd || (m.o ? myUser : (m.sender || srcChat.n));
  var d = new Date();
  var tm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  var msgId = myKey + '_' + Date.now();

  dstChat.m.push({
    id: msgId,
    t: m.t,
    img: m.img || '',
    fwd: fwdFrom,
    o: 1,
    tm: tm,
    ts: Date.now(),
    delivery: 'sent', reacts: {}
  });
  save();
  openChat(dstChat.id);

  if (gun && dstChat.id.indexOf('notes_') !== 0) { try { await publishPayload(dstChat,msgId,{t:m.t,img:m.img||'',aud:m.aud||'',vid:m.vid||'',ds:m.ds||0,fwd:fwdFrom,q:m.q||null},{from:myKey,uname:myUser,tm:tm,ts:Date.now()}); } catch(e) { dstChat.m=dstChat.m.filter(x=>x.id!==msgId);save();alert(e.message||'Не удалось переслать сообщение'); } }
}

function copyMsgText() {
  if (!cur || !activeMsgId) return;
  var c = db.find(function(x) { return x.id === cur; });
  var m = c && c.m.find(function(x) { return x.id === activeMsgId; });
  closeMsgModal();
  if (!m) return;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(m.t);
  }
}

/* 9. Отправка текста, редактирования и сжатых фото (WebP) */
async function send() {
  var inp = document.getElementById('minp');
  var t = inp.value.trim();
  if (!t || !cur) return;

  var c = db.find(function(x) { return x.id === cur; });

  /* Режим редактирования существующего сообщения */
  if (editMsgId) {
    var targetMsg = c.m.find(function(x) { return x.id === editMsgId; });
    var edId = editMsgId;
    inp.value = '';
    cancelReply();
    if (targetMsg) {
      targetMsg.t = t;
      targetMsg.ed = true;
      save();
      drawMsgs();
      drawChats();
      if (gun && c.id.indexOf('notes_') !== 0) { try { await publishPayload(c,edId,{t:t,img:targetMsg.img||'',q:targetMsg.q||null},{from:myKey,uname:myUser,ed:true,tm:targetMsg.tm,ts:targetMsg.ts}); } catch(e) { alert(e.message||'Не удалось сохранить изменение'); } }
    }
    return;
  }

  var d = new Date();
  var tm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  var msgId = myKey + '_' + Date.now();
  var qCopy = replyTarget ? { id: replyTarget.id, who: replyTarget.who, t: replyTarget.t } : null;

  var msgTs=Date.now(), msgExp=document.getElementById('burnSw').checked?msgTs+15000:0;
  c.m.push({ id: msgId, t: t, q: qCopy, o: 1, delivery: 'sent', tm: tm, ts: msgTs, exp:msgExp, reacts: {} });
  inp.value = '';
  cancelReply();
  save();
  drawMsgs();
  drawChats();

  if (gun && c.id.indexOf('notes_') !== 0) { try { await publishPayload(c,msgId,{t:t,q:qCopy},{from:myKey,uname:myUser,tm:tm,ts:msgTs,exp:msgExp||undefined}); } catch(e) { c.m=c.m.filter(x=>x.id!==msgId); save(); drawMsgs(); alert(e.message||'Не удалось отправить сообщение.');return; } }
  if(msgExp)setTimeout(function(){expireMessage(c.id,msgId,true);},15000);
}

function sendImage(input) {
  if (!input.files || !input.files[0] || !cur) return;
  var file = input.files[0];
  var reader = new FileReader();
  reader.onload = function(ev) {
    var img = new Image();
    img.onload = async function() {
      var maxSide = 640;
      var w = img.width, h = img.height;
      if (w > maxSide || h > maxSide) {
        if (w > h) { h = Math.round(h * maxSide / w); w = maxSide; }
        else { w = Math.round(w * maxSide / h); h = maxSide; }
      }
      var cv = document.createElement('canvas');
      cv.width = w; cv.height = h;
      cv.getContext('2d').drawImage(img, 0, 0, w, h);
      var dataUrl = cv.toDataURL('image/webp', 0.65);

      var c = db.find(function(x) { return x.id === cur; });
      var d = new Date();
      var tm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
      var msgId = myKey + '_' + Date.now();
      var caption = document.getElementById('minp').value.trim();
      document.getElementById('minp').value = '';

      c.m.push({ id: msgId, t: caption, img: dataUrl, o: 1, delivery: 'sent', tm: tm, ts: Date.now(), reacts: {} });
      var imageExp=$('burnSw').checked?Date.now()+15000:0;if(imageExp)c.m[c.m.length-1].exp=imageExp;
      save();
      drawMsgs();
      drawChats();

      if (gun && c.id.indexOf('notes_') !== 0) { try { await publishPayload(c,msgId,{t:caption,img:dataUrl},{from:myKey,uname:myUser,tm:tm,ts:Date.now(),exp:imageExp||undefined}); } catch(e) { c.m=c.m.filter(x=>x.id!==msgId);save();drawMsgs();drawChats();alert(e.message||'Не удалось отправить фото');return; } }
      if(imageExp)setTimeout(function(){expireMessage(c.id,msgId,true);},15000);
    };
    img.src = ev.target.result;
  };
  reader.readAsDataURL(file);
  input.value = '';
}

/* 10. Создание чатов и закрытых групповых комнат */
function openModal() {
  document.getElementById('modal').classList.add('open');
  document.getElementById('newName').value = '';
  stopScan();
}

function closeModal() {
  stopScan();
  document.getElementById('modal').classList.remove('open');
}

function createChat(preset) {
  var raw = (preset || document.getElementById('newName').value).trim();
  if (!raw) return;
  var m = raw.match(/add=([^&]+)/);
  var name; try{name=m?decodeURIComponent(m[1]):raw;}catch(e){alert('Некорректная ссылка-приглашение.');return;}
  name=name.trim();if(name.length>80){alert('Слишком длинное имя контакта.');return;}
  if(name[0]==='@' && !validUser(name)){alert('Некорректный @username.');return;}
  var exist = db.find(function(x) { return normalizeUser(x.id) === normalizeUser(name); });
  if (exist) {
    closeModal();
    openChat(exist.id);
    return;
  }
  db.unshift({
    id: name,
    n: name,
    i: name.replace('@', '').slice(0, 2).toUpperCase(),
    s: '🔒 P2P канал • онлайн',
    u: 0,
    pin: false,
    pinMsg: null,
    m: []
  });
  save();
  drawChats();
  closeModal();
  openChat(name);
}

function openRoomModal() {
  document.getElementById('roomName').value = '';
  document.getElementById('roomPass').value = '';
  document.getElementById('roomModal').classList.add('open');
}

function closeRoomModal() {
  document.getElementById('roomModal').classList.remove('open');
}

function joinPrivateRoom() {
  var rName = document.getElementById('roomName').value.trim();
  var rPass = document.getElementById('roomPass').value.trim();
  if (!rName || !rPass) return;

  var slug = rName.toLowerCase().replace(/[^a-zа-я0-9]/gi, '_');
  var roomId = 'room_' + slug;
  var exist = db.find(function(x) { return x.id === roomId; });
  if (exist) {
    exist.pass = rPass;
    save();
    closeRoomModal();
    openChat(exist.id);
    return;
  }

  db.unshift({
    id: roomId,
    n: rName,
    i: '🔐',
    s: '👥 Группа (общий ключ AES-256)',
    pass: rPass,
    u: 0,
    pin: true,
    pinMsg: null,
    m: []
  });
  save();
  drawChats();
  closeRoomModal();
  openChat(roomId);
}

function expireMessage(chatId,msgId,notify){var c=db.find(function(x){return x.id===chatId;});if(!c)return;var before=c.m.length;c.m=c.m.filter(function(m){return m.id!==msgId;});if(c.m.length===before)return;if(c.pinMsg&&c.pinMsg.id===msgId)c.pinMsg=null;save();if(cur===chatId){updatePinMsgBar(c);drawMsgs();}drawChats();if(notify&&gun&&chatId.indexOf('notes_')!==0)gun.get('shifr_v3_'+roomIdFor(chatId)).get(msgId).put({del:true,ts:Date.now()});}
function scheduleExpiry(chatId,msgId){var c=db.find(function(x){return x.id===chatId;}),m=c&&c.m.find(function(x){return x.id===msgId;});if(!m)return;var exp=Date.now()+15000;m.exp=exp;save();setTimeout(function(){expireMessage(chatId,msgId,true);},15000);return exp;}
function resumeExpiries(){var now=Date.now();db.forEach(function(c){(c.m||[]).slice().forEach(function(m){if(!m.exp)return;var delay=Math.max(0,Number(m.exp)-now);setTimeout(function(){expireMessage(c.id,m.id,!!m.o);},delay);});});}

function burnChat() {
  if (!cur) return;
  var c = db.find(function(x) { return x.id === cur; });
  c.m = [];
  c.pinMsg = null;
  save();
  updatePinMsgBar(c);
  drawMsgs();
  drawChats();
  if (gun && c.id.indexOf('notes_') !== 0) {
    gun.get('shifr_v3_' + roomIdFor(c.id)).get('burn_' + Date.now()).put({ wiped: true });
  }
}

/* 11. Настройки оформления и экстренный сброс */
function setCss(k, v, id, txt) {
  $(id).textContent = txt;
  ui[k === '--fs' ? 'fs' : 'rad'] = txt;
  lsSet('mz_ui', ui); applyUi();
}

function markChip(boxId, el) {
  document.querySelectorAll('#' + boxId + ' .chip').forEach(function(c) { c.classList.remove('act'); });
  if (el) el.classList.add('act');
}

function setAcc(outBg, brd, el) {
  ui.acc = brd; lsSet('mz_ui', ui); applyUi(); markChip('accChips', el);
  $('accPick').value = brd;
}

function setAccCustom(col) {
  ui.acc = col; lsSet('mz_ui', ui); applyUi(); markChip('accChips', null);
}

function setPat(pat, el) {
  ui.pat = pat; lsSet('mz_ui', ui); applyUi(); markChip('patChips', el);
}

function setTheme(t, el) {
  ui.theme = t; lsSet('mz_ui', ui); applyUi(); markChip('themeChips', el);
}
function setFont(v){ui.font=v;lsSet('mz_ui',ui);applyUi();}
function setDensity(v,el){ui.density=v;lsSet('mz_ui',ui);applyUi();markChip('densityChips',el);}
function setBubble(v,el){ui.bubble=v;lsSet('mz_ui',ui);applyUi();markChip('bubbleChips',el);}
function setWallColor(v){ui.wall=v;lsSet('mz_ui',ui);applyUi();}
function resetAppearance(){ui.fs=16;ui.rad=17;ui.acc='#00e5ff';ui.theme='neon';ui.pat='radial-gradient(#1b294d 1px,transparent 1px)';ui.font='system';ui.density='comfortable';ui.bubble='round';delete ui.wall;lsSet('mz_ui',ui);applyUi();initUi();}

function toggleBlur(on) {
  ui.blur = on; lsSet('mz_ui', ui); applyUi();
}

function clearMozaiLocalData() {
  try {
    var remove = [];
    for (var i = 0; i < localStorage.length; i++) {
      var key = localStorage.key(i);
      if (key && (/^mz_/.test(key) || /^shifr_/.test(key))) remove.push(key);
    }
    remove.forEach(function(key) { localStorage.removeItem(key); });
  } catch (e) { console.warn('Mozai local cleanup failed', e); }
}
function panicWipe() {
  var btn = document.getElementById('wipeBtn');
  if (!wipeStep) {
    wipeStep = 1;
    btn.textContent = '⚠️ Нажмите ещё раз для подтверждения';
    setTimeout(function() {
      wipeStep = 0;
      btn.textContent = '🔥 Стереть все данные и сменить ключ';
    }, 3000);
    return;
  }
  clearMozaiLocalData();
  indexedDB.deleteDatabase('mozai_p2p_v2'); location.reload();
}

/* ===== v1.5: голосовые, кружки, папки, тема, PIN ===== */
var $ = function(i) { return document.getElementById(i); };
function lsGet(k, d) { try { var v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (e) { return d; } }
function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
function nowTm() { var d = new Date(); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); }
function fmtDur(n) { n = Math.round(n || 0); return Math.floor(n / 60) + ':' + String(n % 60).padStart(2, '0'); }
function hex(buf) { return Array.from(new Uint8Array(buf)).map(function(x) { return x.toString(16).padStart(2, '0'); }).join(''); }
function pickMime(list) {
  for (var i = 0; i < list.length; i++) { if (window.MediaRecorder && MediaRecorder.isTypeSupported(list[i])) return list[i]; }
  return '';
}
function blobToUrl(b) { return new Promise(function(r) { var f = new FileReader(); f.onload = function() { r(f.result); }; f.readAsDataURL(b); }); }
/* данные от других участников попадают в HTML: пропускаем только чистые data-URL нужного типа */
function safeData(s, kind) {
  return (typeof s === 'string' && s.indexOf('data:' + kind + '/') === 0 && /^[A-Za-z0-9+\/=;:,.\-]*$/.test(s)) ? s : '';
}

/* --- отправка медиа (голос / кружок) --- */
async function pushMedia(f) {
  var c = db.find(function(x) { return x.id === cur; });
  if (!c) return;
  var tm = nowTm(), ts = Date.now(), id = myKey + '_' + ts;
  var mediaExp=$('burnSw').checked?ts+15000:0;c.m.push(Object.assign({ id: id, t: '', o: 1, delivery: 'sent', tm: tm, ts: ts, exp:mediaExp, reacts: {} }, f));
  save(); drawMsgs(); drawChats();
  if (gun && c.id.indexOf('notes_') !== 0) { try { await publishPayload(c,id,f,{from:myKey,uname:myUser,tm:tm,ts:ts,exp:mediaExp||undefined}); } catch(e) { c.m=c.m.filter(x=>x.id!==id);save();drawMsgs();alert(e.message||'Не удалось отправить медиа');return; } }
  if(mediaExp)setTimeout(function(){expireMessage(c.id,id,true);},15000);
}

function mediaHtml(m) {
  var ds = Math.min(999, Number(m.ds) || 0), aud=safeData(m.aud,'audio'),vid=safeData(m.vid,'video');
  if (aud) return '<div class="vox" onclick="event.stopPropagation()"><button class="vox-play-btn" onclick="voxPlay(this)"><svg class="mz-svg" viewBox="0 0 24 24" fill="currentColor" stroke="none" aria-hidden="true"><path d="M7 5.5v13l11-6.5-11-6.5Z"/></svg></button><div class="vbar"><i></i></div><button class="spd" onclick="voxSpd(this)">1x</button><span class="sub-t">' + fmtDur(ds) + '</span><audio preload="metadata" data-ds="' + ds + '" src="' + aud + '"></audio></div>';
  if (vid) return '<video class="m-circle" src="' + vid + '" playsinline loop muted autoplay onclick="event.stopPropagation();circTap(this)"></video>'; 
  return '';
}
function voxPlay(b) {
  var v = b.parentNode, a = v.querySelector('audio');
  document.querySelectorAll('.vox audio').forEach(function(x) { if (x !== a) x.pause(); });
  if (a.paused) { a.play(); b.innerHTML = '<svg class="mz-svg" viewBox="0 0 24 24" fill="currentColor" stroke="none" aria-hidden="true"><rect x="6.5" y="5.5" width="3.8" height="13" rx="1"/><rect x="13.7" y="5.5" width="3.8" height="13" rx="1"/></svg>'; } else { a.pause(); b.innerHTML = '<svg class="mz-svg" viewBox="0 0 24 24" fill="currentColor" stroke="none" aria-hidden="true"><path d="M7 5.5v13l11-6.5-11-6.5Z"/></svg>'; }
  a.ontimeupdate = function() {
    var total = isFinite(a.duration) ? a.duration : (Number(a.dataset.ds) || 1);
    v.querySelector('i').style.width = Math.min(100, a.currentTime / total * 100) + '%';
  };
  a.onended = function() { b.innerHTML = '<svg class="mz-svg" viewBox="0 0 24 24" fill="currentColor" stroke="none" aria-hidden="true"><path d="M7 5.5v13l11-6.5-11-6.5Z"/></svg>'; v.querySelector('i').style.width = '0'; };
}
function voxSpd(b) {
  var a = b.parentNode.querySelector('audio'), sp = [1, 1.5, 2], i = (sp.indexOf(a.playbackRate) + 1) % 3;
  a.playbackRate = sp[i]; b.textContent = sp[i] + 'x';
}
function circTap(v) { v.muted = !v.muted; if (!v.muted) v.currentTime = 0; }

/* --- голосовые: тап — запись, ещё тап — отправка, ✕ в панели — отмена --- */
var rec = null, recT = 0, recTimer = null;
async function voiceToggle() {
  if (rec) { voiceStop(true); return; }
  if (!cur || !navigator.mediaDevices) return;
  var st;
  try { st = await navigator.mediaDevices.getUserMedia({ audio: true }); }
  catch (e) { alert('Нет доступа к микрофону'); return; }
  var mime = pickMime(['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm']);
  var r = new MediaRecorder(st, mime ? { mimeType: mime, audioBitsPerSecond: 24000 } : {}), chunks = [];
  r.ondataavailable = function(e) { if (e.data.size) chunks.push(e.data); };
  r.onstop = async function() {
    st.getTracks().forEach(function(t) { t.stop(); });
    if (r._send && chunks.length && r._dur > 0) {
      var type = (r.mimeType || 'audio/webm').split(';')[0];
      pushMedia({ aud: await blobToUrl(new Blob(chunks, { type: type })), ds: r._dur });
    }
  };
  rec = r; recT = 0; r.start();
  $('micBtn').classList.add('rec');
  $('repWho').textContent = '🎤 Запись голосового';
  $('repTxt').textContent = '0:00 — тап по 🎤, чтобы отправить';
  $('repBar').classList.add('show');
  recTimer = setInterval(function() {
    recT++; $('repTxt').textContent = fmtDur(recT) + ' — тап по 🎤, чтобы отправить';
    if (recT >= 90) voiceStop(true);
  }, 1000);
}
function voiceStop(send) {
  if (!rec) return;
  var r = rec; rec = null; clearInterval(recTimer);
  r._send = send; r._dur = recT;
  $('micBtn').classList.remove('rec');
  $('repBar').classList.remove('show');
  if (r.state !== 'inactive') r.stop();
}

/* --- видеокружки до 20 сек (v3.5 починка камеры, таймера и звука) --- */
var cRec = null, cStream = null, cT = 0, cTimer = null, cFacing = 'user', cSendPending = false, cChunks = [], cMimeUsed = 'video/webm';

function setCircleRingProgress(secElapsed) {
  var ring = $('circRing');
  if (!ring) return;
  var pct = Math.min(100, Math.max(0, (secElapsed / 20) * 100));
  ring.style.setProperty('--circ-prog', pct + '%');
}

async function openCircleStream(facing) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw new Error('Камера недоступна в этом браузере. Проверьте HTTPS и разрешения.');
  }
  var constraintsList = [
    { video: { facingMode: { ideal: facing }, width: { ideal: 480 }, height: { ideal: 480 } }, audio: { echoCancellation: true, noiseSuppression: true } },
    { video: { facingMode: facing }, audio: true },
    { video: true, audio: false }
  ];
  var lastErr = null;
  for (var i = 0; i < constraintsList.length; i++) {
    try {
      return await navigator.mediaDevices.getUserMedia(constraintsList[i]);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('Нет доступа к камере или микрофону');
}

function attachRecorderToStream(stream, initialChunks) {
  var mime = pickMime(['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/mp4', 'video/webm']);
  cMimeUsed = mime || 'video/webm';
  var r;
  try {
    r = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 320000, audioBitsPerSecond: 32000 } : {});
  } catch (e) {
    r = new MediaRecorder(stream);
  }
  cChunks = Array.isArray(initialChunks) ? initialChunks.slice() : [];
  r.ondataavailable = function(e) {
    if (e.data && e.data.size > 0) cChunks.push(e.data);
  };
  r.onstop = async function() {
    var shouldSend = !!cSendPending;
    var dur = Math.max(1, cT);
    var recorded = cChunks.slice();
    cChunks = [];
    if (cStream) {
      cStream.getTracks().forEach(function(t) { try { t.stop(); } catch (_) {} });
      cStream = null;
    }
    var prev = $('circPrev');
    if (prev) {
      try { prev.pause(); } catch (_) {}
      prev.srcObject = null;
    }
    if (shouldSend && recorded.length > 0) {
      var type = (r.mimeType || cMimeUsed || 'video/webm').split(';')[0];
      var blob = new Blob(recorded, { type: type });
      if (blob.size > 0) {
        var url = await blobToUrl(blob);
        pushMedia({ vid: url, ds: dur });
      }
    }
  };
  r.start(250);
  return r;
}

async function circStart() {
  if (!cur || cRec) return;
  cFacing = 'user';
  cSendPending = false;
  cT = 0;
  setCircleRingProgress(0);
  try {
    cStream = await openCircleStream(cFacing);
  } catch (e) {
    alert(e.message || 'Нет доступа к камере или микрофону');
    return;
  }
  var v = $('circPrev');
  if (v) {
    v.srcObject = cStream;
    v.muted = true;
    v.playsInline = true;
    v.play().catch(function() {});
  }
  try {
    cRec = attachRecorderToStream(cStream, []);
  } catch (e) {
    if (cStream) cStream.getTracks().forEach(function(t) { t.stop(); });
    cStream = null;
    alert('Запись видеокружка не поддерживается в этом браузере.');
    return;
  }
  if ($('circT')) $('circT').textContent = '0:00 / 0:20';
  if ($('circModal')) $('circModal').classList.add('open');
  clearInterval(cTimer);
  cTimer = setInterval(function() {
    cT++;
    if ($('circT')) $('circT').textContent = fmtDur(cT) + ' / 0:20';
    setCircleRingProgress(cT);
    if (cT >= 20) circStop(true);
  }, 1000);
}

async function switchCircleCamera() {
  if (!cRec || !cStream) return;
  cFacing = (cFacing === 'user') ? 'environment' : 'user';
  try {
    if (typeof cRec.requestData === 'function' && cRec.state === 'recording') {
      try { cRec.requestData(); } catch (_) {}
    }
    var prevChunks = cChunks.slice();
    var oldRec = cRec;
    cRec = null;
    oldRec.onstop = null;
    if (oldRec.state !== 'inactive') {
      try { oldRec.stop(); } catch (_) {}
    }
    if (cStream) {
      cStream.getTracks().forEach(function(t) { try { t.stop(); } catch (_) {} });
    }
    cStream = await openCircleStream(cFacing);
    var v = $('circPrev');
    if (v) {
      v.classList.toggle('mirrored', cFacing === 'user');
      v.srcObject = cStream;
      v.play().catch(function() {});
    }
    cRec = attachRecorderToStream(cStream, prevChunks);
  } catch (e) {
    cFacing = (cFacing === 'user') ? 'environment' : 'user';
    alert('Не удалось переключить камеру: ' + (e.message || e));
  }
}

function circStop(send) {
  if (!cRec && !cStream) return;
  clearInterval(cTimer);
  cTimer = null;
  cSendPending = !!send;
  if ($('circModal')) $('circModal').classList.remove('open');
  var r = cRec;
  cRec = null;
  if (r && r.state !== 'inactive') {
    if (typeof r.requestData === 'function') {
      try { r.requestData(); } catch (_) {}
    }
    setTimeout(function() {
      try { r.stop(); } catch (_) {}
    }, 80);
  } else if (cStream) {
    cStream.getTracks().forEach(function(t) { try { t.stop(); } catch (_) {} });
    cStream = null;
  }
}

/* --- свои папки: тап по ＋ создаёт, повторный тап по активной папке — правка --- */
var folders = lsGet('mz_folders', []), editFolder = null;
function drawTabs() {
  var el = $('folderTabs'); el.innerHTML = '';
  var tabs = [['all', 'Все'], ['dm', 'Личные'], ['group', 'Группы'], ['unread', 'Непрочитанные']]
    .concat(folders.map(function(f) { return ['f_' + f.id, f.i + ' ' + f.n]; }));
  tabs.forEach(function(t) {
    var d = document.createElement('div');
    d.className = 'tab' + (curTab === t[0] ? ' act' : '');
    d.textContent = t[1];
    d.onclick = function() {
      if (curTab === t[0] && t[0].indexOf('f_') === 0) openFolderModal(t[0].slice(2)); else setTab(t[0], d);
    };
    el.appendChild(d);
  });
  var p = document.createElement('div'); p.className = 'tab'; p.textContent = '＋';
  p.onclick = function() { openFolderModal(); };
  el.appendChild(p);
}
function openFolderModal(id) {
  editFolder = id || null;
  var f = folders.find(function(x) { return x.id === id; }) || { n: '', chats: [] };
  $('fName').value = f.n; $('fDel').style.display = id ? '' : 'none';
  var box = $('fChats'); box.innerHTML = '';
  db.forEach(function(c) {
    var l = document.createElement('label'); l.className = 'fch';
    var cb = document.createElement('input'); cb.type = 'checkbox'; cb.value = c.id; cb.checked = f.chats.indexOf(c.id) > -1;
    l.appendChild(cb); l.appendChild(document.createTextNode(c.i + ' ' + c.n));
    box.appendChild(l);
  });
  $('folderModal').classList.add('open');
}
function saveFolder() {
  var n = $('fName').value.trim(); if (!n) return;
  var ch = [].slice.call(document.querySelectorAll('#fChats input:checked')).map(function(x) { return x.value; });
  if (editFolder) {
    var f = folders.find(function(x) { return x.id === editFolder; }); f.n = n; f.chats = ch;
  } else {
    var nf = { id: 'k' + Date.now(), n: n, i: '📁', chats: ch }; folders.push(nf); curTab = 'f_' + nf.id;
  }
  lsSet('mz_folders', folders); $('folderModal').classList.remove('open'); drawTabs(); drawChats();
}
function delFolder() {
  folders = folders.filter(function(x) { return x.id !== editFolder; });
  lsSet('mz_folders', folders); curTab = 'all';
  $('folderModal').classList.remove('open'); drawTabs(); drawChats();
}

/* --- оформление: сохраняется между запусками --- */
var ui = lsGet('mz_ui', {});
function applyUi() {
  var r = document.documentElement.style;
  if (ui.fs) r.setProperty('--fs', ui.fs + 'px');
  if (ui.rad) r.setProperty('--rad', ui.rad + 'px');
  if (ui.acc) { r.setProperty('--acc', ui.acc); r.setProperty('--out', 'color-mix(in srgb,' + ui.acc + ' 32%,#0b0b0c)'); }
  if (ui.pat) r.setProperty('--pat', ui.pat);
  var fonts={system:'-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif',rounded:'ui-rounded,-apple-system,BlinkMacSystemFont,sans-serif',serif:'Georgia,serif',mono:'ui-monospace,SFMono-Regular,Consolas,monospace'};r.setProperty('--font-family',fonts[ui.font]||fonts.system);
  document.documentElement.classList.toggle('compact',ui.density==='compact');document.documentElement.dataset.bubble=ui.bubble||'round';
  if(ui.wall)r.setProperty('--chat-wall',ui.wall);else r.removeProperty('--chat-wall');
  var activeTheme = ui.theme || 'neon';
  document.documentElement.classList.toggle('neon', activeTheme === 'neon');
  document.documentElement.classList.toggle('light', activeTheme === 'light');
  var tc = document.querySelector('meta[name=theme-color]'); if (tc) tc.content = activeTheme === 'light' ? '#f4f4f6' : (activeTheme === 'neon' ? '#070913' : '#0b0b0c');
  $('mlist').classList.toggle('blur-txt', !!ui.blur);
}
function initUi() {
  applyUi();
  if (ui.fs) { $('rFs').value = ui.fs; $('v1').textContent = ui.fs; }
  if (ui.rad) { $('rRad').value = ui.rad; $('v2').textContent = ui.rad; }
  if (ui.acc) $('accPick').value = ui.acc;
  if($('fontPick'))$('fontPick').value=ui.font||'system';if($('wallPick'))$('wallPick').value=ui.wall||(ui.theme==='light'?'#f4f4f6':'#0b0b0c');
  markChip('densityChips',document.querySelector('#densityChips .chip:nth-child('+(ui.density==='compact'?2:1)+')'));markChip('bubbleChips',document.querySelector('#bubbleChips .chip:nth-child('+({round:1,soft:2,square:3}[ui.bubble||'round'])+')'));
  $('blurSw').checked = !!ui.blur;
  var tIdx = (ui.theme === 'light') ? 2 : (ui.theme === 'dark' ? 1 : 0);
  markChip('themeChips', document.querySelectorAll('#themeChips .chip')[tIdx]);
}

/* --- безопасность: PIN, автоблокировка, отпечаток ключа комнаты --- */
var sec = lsGet('mz_sec', {}), lockBuf = '', lockMode = 'enter', lockTmp = '', lockCb = null, hiddenAt = 0;
sec.fails = Number(sec.fails == null ? lsGet('mz_fails',0) : sec.fails)||0; sec.until = Number(sec.until == null ? lsGet('mz_until',0) : sec.until)||0; try{localStorage.removeItem('mz_fails');localStorage.removeItem('mz_until');}catch(e){}
async function pinHash(p, salt) {
  var k = await crypto.subtle.importKey('raw', new TextEncoder().encode(p), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: new TextEncoder().encode(salt), iterations: 200000, hash: 'SHA-256' }, k, 256));
}
async function fpOf(c) { return (await pinHash(c.pass, 'fp:' + c.id)).slice(0, 12).toUpperCase().replace(/(.{4})/g, '$1 ').trim(); }
function lockMsg(t) { $('lockMsg').textContent = t || ''; }
function drawDots() { var s = ''; for (var i = 0; i < 6; i++) s += '<i class="' + (i < lockBuf.length ? 'on' : '') + '"></i>'; $('lockDots').innerHTML = s; }
function showLock(mode, title, cb, cancelable) {
  lockMode = mode; lockCb = cb || null; lockBuf = ''; lockMsg('');
  $('lockT').textContent = title; $('lockCancel').style.display = cancelable ? '' : 'none';
  drawDots(); $('lock').classList.add('open');
}
function lockClose() { $('lock').classList.remove('open'); updSecUi(); }
async function lockKey(k) {
  if (k === 'b') { lockBuf = lockBuf.slice(0, -1); drawDots(); return; }
  if (lockBuf.length >= 6) return;
  lockBuf += k; drawDots();
  if (lockBuf.length < 6) return;
  var p = lockBuf; lockBuf = '';
  if (lockMode === 'enter') {
    var until = sec.until || 0;
    if (Date.now() < until) { lockMsg('Подождите ' + Math.ceil((until - Date.now()) / 1000) + ' с'); drawDots(); return; }
    if (await pinHash(p, sec.s) === sec.h) {
      sec.fails=0;sec.until=0;lsSet('mz_sec',sec);$('lock').classList.remove('open');if(lockCb)lockCb();
    } else {
      var f = (sec.fails||0) + 1; sec.fails=f;
      if (sec.wipe && f >= 10) { clearMozaiLocalData(); indexedDB.deleteDatabase('mozai_p2p_v2');location.reload();return; }
      if (f >= 5) sec.until=Date.now()+30000*(f-4); lsSet('mz_sec',sec);
      lockMsg('Неверный PIN' + (f >= 5 ? '. Пауза 30 с и дольше' : '')); drawDots();
    }
  } else if (lockMode === 'new') {
    lockTmp = p; lockMode = 'confirm'; $('lockT').textContent = 'Повторите PIN'; drawDots();
  } else if (p === lockTmp) {
    sec.s = hex(crypto.getRandomValues(new Uint8Array(16))); sec.h = await pinHash(p, sec.s);
    lsSet('mz_sec', sec); lockClose();
  } else {
    lockMode = 'new'; $('lockT').textContent = 'Не совпало. Новый PIN'; drawDots();
  }
}
function pinToggle(cb) {
  if (cb.checked) { cb.checked = false; showLock('new', 'Придумайте PIN (6 цифр)', null, true); }
  else { cb.checked = true; showLock('enter', 'Введите PIN, чтобы отключить', function() { sec = {}; lsSet('mz_sec', sec); updSecUi(); }, true); }
}
function changePin() { showLock('enter', 'Введите текущий PIN', function() { showLock('new', 'Новый PIN (6 цифр)', null, true); }, true); }
function setAuto(v, el) { sec.auto = v; lsSet('mz_sec', sec); markChip('autoChips', el); }
function updSecUi() {
  $('pinSw').checked = !!sec.h; $('secOpts').style.display = sec.h ? '' : 'none';
  $('wipeSw').checked = !!sec.wipe;
  var a = sec.auto == null ? 60 : sec.auto;
  markChip('autoChips', document.querySelectorAll('#autoChips .chip')[a === 0 ? 0 : a === 60 ? 1 : 2]);
}
document.addEventListener('visibilitychange', function() {
  if (!sec.h) return;
  document.body.classList.toggle('cover', document.hidden);
  if (document.hidden) { hiddenAt = Date.now(); return; }
  var a = sec.auto == null ? 60 : sec.auto;
  if (Date.now() - hiddenAt >= a * 1000 && !$('lock').classList.contains('open')) showLock('enter', 'Введите PIN', null, false);
});
['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'b'].forEach(function(k) {
  var b = document.createElement('button'); b.textContent = k === 'b' ? '⌫' : k;
  if (!k) b.style.visibility = 'hidden'; else b.onclick = function() { lockKey(k); };
  $('lockPad').appendChild(b);
});

/* v2.0: управление реле, экспорт/импорт и lightbox */
function renderRelays(){var box=$('relayList');if(!box)return;box.innerHTML='';relayList.forEach(function(url,i){var row=document.createElement('div');row.className='relay-row';var inp=document.createElement('input');inp.className='modal-in';inp.value=url;inp.setAttribute('aria-label','URL реле');inp.onchange=function(){relayList[i]=inp.value.trim();};var del=document.createElement('button');del.className='m-btn del';del.textContent='Удалить';del.onclick=function(){relayList.splice(i,1);renderRelays();};row.append(inp,del);box.append(row);});}
function addRelay(){var v=$('relayNew').value.trim();if(!/^https:\/\//i.test(v)){alert('Укажите HTTPS URL Gun-реле.');return;}if(!relayList.includes(v))relayList.push(v);$('relayNew').value='';renderRelays();}
function saveRelays(){relayList=relayList.filter(function(x){return /^https:\/\//i.test(x);});if(!relayList.length){alert('Нужно оставить хотя бы одно HTTPS-реле.');return;}ui.relays=relayList.slice();lsSet('mz_ui',ui);alert('Список реле сохранён. Перезапустите приложение, чтобы переподключиться.');}
function exportBackup(){Promise.resolve().then(async function(){await persistDb();var data={format:'mozai-backup',version:2,created:new Date().toISOString(),profile:{myKey:myKey,myUser:myUser,privateJwk:identityPrivateJwk},settings:{ui:ui,folders:folders,security:sec,relays:relayList},chats:db};var blob=new Blob([JSON.stringify(data)],{type:'application/json'});var a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='mozai-backup-'+new Date().toISOString().slice(0,10)+'.json';a.click();setTimeout(function(){URL.revokeObjectURL(a.href);},1000);});}
function importBackup(input){var f=input.files&&input.files[0];if(!f)return;var reader=new FileReader();reader.onload=function(){try{var x=JSON.parse(reader.result);if(x.format!=='mozai-backup'||!Array.isArray(x.chats)||!x.profile||!x.settings)throw new Error('Файл не похож на резервную копию Mozai.');if(!confirm('Импорт заменит локальную историю, профиль и настройки. Продолжить?'))return;db=x.chats.filter(function(c){return c&&typeof c.id==='string'&&Array.isArray(c.m);});myKey=String(x.profile.myKey||myKey);myUser=String(x.profile.myUser||myUser);identityPrivateJwk=x.profile.privateJwk||null;ui=x.settings.ui||{};folders=x.settings.folders||[];sec=x.settings.security||{};relayList=x.settings.relays||DEFAULT_PEERS;ui.relays=relayList.slice();localStorage.setItem('shifr_key',myKey);localStorage.setItem('shifr_user',myUser);if(identityPrivateJwk)localStorage.setItem('mz_ecdh_private',JSON.stringify(identityPrivateJwk));lsSet('mz_ui',ui);lsSet('mz_folders',folders);lsSet('mz_sec',sec);lsSet('mz_ui',ui);persistDb().then(function(){alert('Резервная копия импортирована. Страница будет перезагружена.');location.reload();});}catch(e){alert('Ошибка импорта: '+e.message);}finally{input.value='';}};reader.readAsText(f);}
function openLightbox(src){if(!/^data:image\/(png|jpeg|webp|gif);base64,/i.test(src)&&!/^https:\/\//i.test(src))return;$('lightboxImg').src=src;$('lightbox').classList.add('open');}
function closeLightbox(){ $('lightbox').classList.remove('open');$('lightboxImg').src=''; }

initUi(); initNotificationSettings(); drawTabs(); updSecUi(); renderRelays();
if (sec.h) showLock('enter', 'Введите PIN', null, false);
identityReady=initIdentity().catch(function(e){console.error(e);alert('Не удалось создать E2E-ключ. Проверьте HTTPS и поддержку WebCrypto.');});
(async function bootMozai(){
  await loadDb(); resumeExpiries(); drawTabs(); drawChats();
  var urlParams = new URLSearchParams(window.location.search);
  if (urlParams.get('add')) createChat(urlParams.get('add'));
  var openChatId = urlParams.get('openChat');
  if (openChatId) {
    var existingChat = db.find(function(c) { return c && c.id === openChatId; });
    if (existingChat) openChat(existingChat.id);
    else if (validUser(openChatId)) createChat(openChatId);
    urlParams.delete('openChat');
    history.replaceState({}, '', location.pathname + (urlParams.toString() ? '?' + urlParams.toString() : '') + location.hash);
  }
})();


/* 21. WebRTC one-to-one audio/video calls. Signaling payloads are E2E encrypted. */
var activeCall = null;
var seenCallSignals = Object.create(null);
var pendingIce = Object.create(null);
var CALL_STUN = [{urls:'stun:stun.l.google.com:19302'},{urls:'stun:stun1.l.google.com:19302'}];
function callEl(id){return document.getElementById(id);}
function randomCallId(){return 'c'+Date.now().toString(36)+Array.from(crypto.getRandomValues(new Uint8Array(8))).map(function(x){return x.toString(16).padStart(2,'0');}).join('');}
function setCallStatus(s){var el=callEl('callStatus');if(el)el.textContent=s;}
function callUiOpen(video,incoming,peer){callEl('callTitle').textContent=(video?'Видеозвонок':'Аудиозвонок')+' • '+peer;callEl('callModal').classList.add('open');callEl('incomingCallActions').style.display=incoming?'flex':'none';callEl('callPlaceholder').style.display=video?'none':'flex';callEl('callCamBtn').style.display=video?'':'none';callEl('callFlipBtn').style.display=video?'':'none';callEl('remoteCallVideo').srcObject=null;callEl('localCallVideo').srcObject=null;document.querySelector('.call-stage').classList.toggle('audio',!video);}
async function callPeerRecord(user){var rec=await gunOnce('shifr_users/'+normalizeUser(user));if(!rec||!rec.pub)throw new Error('Пользователь не зарегистрировал публичный ключ Mozai v2.');return rec;}
async function sendCallSignal(to,callId,type,data){if(!gun)throw new Error('Gun-реле недоступно.');var peer=await callPeerRecord(to);var room=roomIdFor(to);var key=await dmAesKey(peer.pub,room);var iv=crypto.getRandomValues(new Uint8Array(12));var payload={callId:callId,type:type,data:data||{},ts:Date.now(),from:myUser};var cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv:iv},key,new TextEncoder().encode(JSON.stringify(payload)));var packet={v:1,iv:btoa(String.fromCharCode.apply(null,iv)),data:btoa(String.fromCharCode.apply(null,new Uint8Array(cipher)))};var id=randomCallId();gun.get('shifr_call_inbox_'+normalizeUser(to)).get(id).put({from:myUser,ts:Date.now(),packet:packet});}
async function decryptCallSignal(row) {
  try {
    if (!row || typeof row.from !== 'string' || !row.packet || !row.ts ||
        Date.now() - Number(row.ts) > 2 * 60 * 1000 || Number(row.ts) > Date.now() + 30000) return null;
    var peer = await callPeerRecord(row.from);
    var key = await dmAesKey(peer.pub, roomIdFor(row.from));
    var iv = Uint8Array.from(atob(row.packet.iv), function(c) { return c.charCodeAt(0); });
    var data = Uint8Array.from(atob(row.packet.data), function(c) { return c.charCodeAt(0); });
    if (iv.length !== 12 || data.length < 17 || data.length > 128 * 1024) return null;
    var plain = await crypto.subtle.decrypt({name:'AES-GCM', iv:iv}, key, data);
    var p = JSON.parse(new TextDecoder().decode(plain));
    var allowed = ['offer','answer','candidate','reject','busy','hangup'];
    if (!p || p.from !== row.from || typeof p.callId !== 'string' ||
        p.callId.length > 80 || allowed.indexOf(p.type) === -1 ||
        !p.ts || Date.now() - Number(p.ts) > 2 * 60 * 1000 ||
        Number(p.ts) > Date.now() + 30000 || !p.data || typeof p.data !== 'object') return null;
    return p;
  } catch(e) { console.warn('Call signal rejected', e); return null; }
}
function installCallSignalListener() {
  if (!gun) return;
  var uname = normalizeUser(myUser);
  window._mozaiCallListeners = window._mozaiCallListeners || Object.create(null);
  if (window._mozaiCallListeners[uname]) return;
  window._mozaiCallListeners[uname] = true;
  gun.get('shifr_call_inbox_' + uname).map().on(async function(row, id) {
    if (!row || !id || seenCallSignals[id]) return;
    seenCallSignals[id] = true;
    try {
      var signal = await decryptCallSignal(row);
      if (signal) await handleCallSignal(signal);
    } catch (e) { console.warn('Call signal handling failed', e); }
    finally {
      // Gun null tombstone removes a processed inbox item and prevents replay after reload.
      gun.get('shifr_call_inbox_' + uname).get(id).put(null);
    }
  });
}
function makePeerConnection(call){
  var pc=new RTCPeerConnection({iceServers:CALL_STUN});call.pc=pc;call.iceRestartTried=false;
  pc.onicecandidate=function(e){if(e.candidate&&activeCall===call)sendCallSignal(call.peer,call.id,'candidate',e.candidate.toJSON()).catch(function(err){console.warn('ICE signal failed',err);});};
  pc.ontrack=function(e){var rv=callEl('remoteCallVideo');if(rv){rv.srcObject=e.streams[0];rv.play().catch(function(){});}var ph=callEl('callPlaceholder');if(ph)ph.style.display='none';};
  pc.oniceconnectionstatechange=function(){
    if(activeCall!==call)return;
    var st=pc.iceConnectionState;
    if(st==='connected'||st==='completed'){call.iceRestartTried=false;setCallStatus('Соединение установлено • P2P');}
    else if(st==='checking')setCallStatus('Проверяем P2P-соединение…');
    else if(st==='disconnected'){
      setCallStatus('Связь прервалась, пробуем восстановить…');
      if(!call.iceRecoveryTimer)call.iceRecoveryTimer=setTimeout(function(){
        call.iceRecoveryTimer=null;
        if(activeCall!==call||pc.iceConnectionState!=='disconnected'||call.iceRestartTried)return;
        call.iceRestartTried=true;
        try{
          if(typeof pc.restartIce==='function')pc.restartIce();
          pc.createOffer({iceRestart:true}).then(function(offer){
            if(activeCall!==call)return;
            return pc.setLocalDescription(offer).then(function(){
              return sendCallSignal(call.peer,call.id,'offer',{sdp:pc.localDescription.toJSON(),video:call.video,iceRestart:true});
            });
          }).catch(function(err){console.warn('ICE recovery failed',err);});
        }catch(err){console.warn('ICE restart unavailable',err);}
      },1800);
    }else if(st==='failed')setCallStatus('Не удалось соединиться. Проверьте сеть; в некоторых сетях может понадобиться TURN.');
    else if(st==='closed')setCallStatus('Звонок завершён');
  };
  pc.onconnectionstatechange=function(){if(activeCall!==call)return;if(pc.connectionState==='connected')setCallStatus('Соединение установлено • P2P');};
  return pc;
}
async function acquireCallMedia(video){if(!navigator.mediaDevices||!navigator.mediaDevices.getUserMedia)throw new Error('Браузер не поддерживает доступ к микрофону/камере. Откройте приложение по HTTPS.');return navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true},video:video?{facingMode:'user',width:{ideal:640},height:{ideal:480}}:false});}
async function startCall(video){var chat=db.find(function(c){return c.id===cur;});if(!chat||!isDirectChat(chat)){alert('Звонки доступны в личном чате с @username.');return;}if(activeCall){alert('Сначала завершите текущий звонок.');return;}if(!gun){alert('P2P-реле не подключено.');return;}try{await identityReady;var peer=await callPeerRecord(chat.id);var call={id:randomCallId(),peer:chat.id,video:!!video,initiator:true,stream:null,pc:null,started:Date.now()};activeCall=call;callUiOpen(call.video,false,call.peer);setCallStatus('Запрашиваем доступ к '+(video?'камере и микрофону':'микрофону')+'…');call.stream=await acquireCallMedia(call.video);callEl('localCallVideo').srcObject=call.stream;var pc=makePeerConnection(call);call.stream.getTracks().forEach(function(t){pc.addTrack(t,call.stream);});var offer=await pc.createOffer();await pc.setLocalDescription(offer);setCallStatus('Вызываем '+call.peer+'…');await sendCallSignal(call.peer,call.id,'offer',{sdp:pc.localDescription.toJSON(),video:call.video});}catch(e){console.error(e);endCall(false);alert(e.message||'Не удалось начать звонок.');}}
async function handleCallSignal(s){if(s.type==='offer'){if(activeCall){sendCallSignal(s.from,s.callId,'busy',{}).catch(function(){});return;}activeCall={id:s.callId,peer:s.from,video:!!s.data.video,initiator:false,stream:null,pc:null,offer:s.data.sdp,started:Date.now()};callUiOpen(activeCall.video,true,s.from);setCallStatus('Входящий '+(activeCall.video?'видеозвонок':'аудиозвонок'));notifyIncomingCall(s.from,activeCall.video);return;}var call=activeCall;if(s.type==='candidate'){var candidate;try{candidate=new RTCIceCandidate(s.data);}catch(e){return;}if(!call||call.id!==s.callId){var early=pendingIce[s.callId]||(pendingIce[s.callId]=[]);if(early.length<64)early.push(candidate);return;}if(call.peer!==s.from)return;if(call.pc&&call.pc.remoteDescription){call.pc.addIceCandidate(candidate).catch(function(e){console.warn('ICE candidate rejected',e);});}else{var waiting=pendingIce[call.id]||(pendingIce[call.id]=[]);if(waiting.length<64)waiting.push(candidate);}return;}if(!call||call.id!==s.callId||call.peer!==s.from)return;if(s.type==='offer'&&call.pc&&!call.initiator&&s.data.iceRestart){await call.pc.setRemoteDescription(new RTCSessionDescription(s.data.sdp));var restartAnswer=await call.pc.createAnswer();await call.pc.setLocalDescription(restartAnswer);await sendCallSignal(call.peer,call.id,'answer',{sdp:call.pc.localDescription.toJSON(),iceRestart:true});setCallStatus('Восстанавливаем соединение…');}else if(s.type==='answer'&&call.initiator&&call.pc){await call.pc.setRemoteDescription(new RTCSessionDescription(s.data.sdp));var list=pendingIce[call.id]||[];delete pendingIce[call.id];for(var i=0;i<list.length;i++)await call.pc.addIceCandidate(list[i]).catch(function(){});setCallStatus('Собеседник ответил • соединяем…');}else if(s.type==='reject'){setCallStatus('Вызов отклонён');endCall(false);}else if(s.type==='busy'){setCallStatus('Пользователь уже разговаривает');endCall(false);}else if(s.type==='hangup'){setCallStatus('Собеседник завершил звонок');endCall(false);}}
async function acceptCall(){var call=activeCall;if(!call||call.initiator||!call.offer)return;try{callEl('incomingCallActions').style.display='none';setCallStatus('Запрашиваем доступ к '+(call.video?'камере и ':'')+'микрофону…');call.stream=await acquireCallMedia(call.video);callEl('localCallVideo').srcObject=call.stream;var pc=makePeerConnection(call);call.stream.getTracks().forEach(function(t){pc.addTrack(t,call.stream);});await pc.setRemoteDescription(new RTCSessionDescription(call.offer));var queued=pendingIce[call.id]||[];delete pendingIce[call.id];for(var i=0;i<queued.length;i++)await pc.addIceCandidate(queued[i]).catch(function(){});var answer=await pc.createAnswer();await pc.setLocalDescription(answer);await sendCallSignal(call.peer,call.id,'answer',{sdp:pc.localDescription.toJSON()});setCallStatus('Ответ отправлен • соединяем…');}catch(e){console.error(e);sendCallSignal(call.peer,call.id,'reject',{}).catch(function(){});endCall(false);alert(e.message||'Не удалось принять звонок.');}}
function rejectCall(){var c=activeCall;if(c)sendCallSignal(c.peer,c.id,'reject',{}).catch(function(){});endCall(false);}
function endCall(notify){var c=activeCall;if(!c)return;activeCall=null;if(c.iceRecoveryTimer)clearTimeout(c.iceRecoveryTimer);if(notify&&c.peer)sendCallSignal(c.peer,c.id,'hangup',{}).catch(function(){});if(c.pc){c.pc.ontrack=null;c.pc.onicecandidate=null;c.pc.close();}if(c.stream)c.stream.getTracks().forEach(function(t){t.stop();});['remoteCallVideo','localCallVideo'].forEach(function(id){var v=callEl(id);if(v){v.pause();v.srcObject=null;}});delete pendingIce[c.id];callEl('callModal').classList.remove('open');}
function toggleCallMic(){if(!activeCall||!activeCall.stream)return;var tracks=activeCall.stream.getAudioTracks();if(!tracks.length)return;var enabled=!tracks[0].enabled;tracks.forEach(function(t){t.enabled=enabled;});callEl('callMicBtn').textContent=enabled?'🎙️ Микрофон':'🔇 Микрофон выключен';}
function toggleCallCamera(){if(!activeCall||!activeCall.stream)return;var tracks=activeCall.stream.getVideoTracks();if(!tracks.length)return;var enabled=!tracks[0].enabled;tracks.forEach(function(t){t.enabled=enabled;});callEl('callCamBtn').textContent=enabled?'📷 Камера':'🚫 Камера выключена';}
async function switchCallCamera(){var c=activeCall;if(!c||!c.video||!c.stream||!c.pc)return;try{var old=c.stream.getVideoTracks()[0];var nextStream=await navigator.mediaDevices.getUserMedia({video:{facingMode:old&&old.getSettings().facingMode==='environment'?'user':'environment',width:{ideal:640},height:{ideal:480}},audio:false});var next=nextStream.getVideoTracks()[0];var sender=c.pc.getSenders().find(function(x){return x.track&&x.track.kind==='video';});if(!sender)throw new Error('Видеоканал не найден.');await sender.replaceTrack(next);if(old){c.stream.removeTrack(old);old.stop();}c.stream.addTrack(next);callEl('localCallVideo').srcObject=c.stream;}catch(e){alert('Не удалось переключить камеру: '+(e.message||e));}}
document.addEventListener('visibilitychange', function() { if (!document.hidden && cur) { var activeChat = db.find(function(x) { return x.id === cur; }); if (activeChat) markIncomingRead(activeChat); } });
window.addEventListener('beforeunload',function(){if(activeCall){if(activeCall.pc)activeCall.pc.close();if(activeCall.stream)activeCall.stream.getTracks().forEach(function(t){t.stop();});}});
identityReady.then(function(){installCallSignalListener();}).catch(function(){});


/* v2.2: уведомления, звук, вибрация и системная кастомизация */
function notificationPrefs(){return Object.assign({notifications:true,preview:true,sound:true,vibrate:true,calls:true},ui.notify||{});}
function setNotifyOption(k,v){var p=notificationPrefs();p[k]=!!v;ui.notify=p;lsSet('mz_ui',ui);if(k==='sound'&&v)playNotifySound();}
function initNotificationSettings(){var p=notificationPrefs();[['notifSw','notifications'],['notifPreviewSw','preview'],['notifSoundSw','sound'],['notifVibrateSw','vibrate'],['callNotifSw','calls']].forEach(function(x){var e=$(x[0]);if(e)e.checked=!!p[x[1]];});updateNotificationState();}
function updateNotificationState(){var e=$('notifState');if(!e)return;var perm=('Notification'in window)?Notification.permission:'unsupported';e.textContent=perm==='granted'?'Разрешено':perm==='denied'?'Запрещено в браузере':perm==='unsupported'?'Не поддерживается':'Не запрошено';}
async function enableNotifications(){if(!('Notification'in window)){alert('Этот браузер не поддерживает системные уведомления.');return;}try{var perm=Notification.permission;if(perm==='default')perm=await Notification.requestPermission();if(perm==='granted'){try{notificationAudioCtx=notificationAudioCtx||new (window.AudioContext||window.webkitAudioContext)();await notificationAudioCtx.resume();}catch(e){}var p=notificationPrefs();p.notifications=true;ui.notify=p;lsSet('mz_ui',ui);$('notifSw').checked=true;alert('Уведомления разрешены.');}else alert('Разрешение не получено. Проверьте настройки уведомлений браузера/устройства.');}catch(e){alert('Не удалось включить уведомления: '+e.message);}updateNotificationState();}
function playNotifySound(){var p=notificationPrefs();if(!p.sound)return;try{notificationAudioCtx=notificationAudioCtx||new (window.AudioContext||window.webkitAudioContext)();if(notificationAudioCtx.state==='suspended')notificationAudioCtx.resume();var o=notificationAudioCtx.createOscillator(),g=notificationAudioCtx.createGain();o.type='sine';o.frequency.value=880;g.gain.setValueAtTime(.0001,notificationAudioCtx.currentTime);g.gain.exponentialRampToValueAtTime(.09,notificationAudioCtx.currentTime+.015);g.gain.exponentialRampToValueAtTime(.0001,notificationAudioCtx.currentTime+.18);o.connect(g);g.connect(notificationAudioCtx.destination);o.start();o.stop(notificationAudioCtx.currentTime+.2);}catch(e){}}
function vibrateNotify(pattern){var p=notificationPrefs();if(p.vibrate&&navigator.vibrate)try{navigator.vibrate(pattern||[120,60,120]);}catch(e){}}
function sendSystemNotification(title, body, tag, kind, chatId) {
  var p = notificationPrefs();
  var enabled = kind === 'call' ? p.calls : p.notifications;
  if (!enabled || !('Notification' in window) || Notification.permission !== 'granted') return;
  var url = location.origin + location.pathname;
  var opts = {
    body: body,
    tag: tag || 'mozai-' + Date.now(),
    renotify: false,
    data: {url: url, chatId: chatId || null}
  };
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.ready.then(function(reg) {
      if (reg && reg.showNotification) return reg.showNotification(title, opts);
      try { new Notification(title, opts); } catch (e) {}
    }).catch(function() { try { new Notification(title, opts); } catch (e) {} });
  } else try { new Notification(title, opts); } catch (e) {}
}
function showMozaiToast(title,body){var host=$('mozaiToastHost');if(!host){host=document.createElement('div');host.id='mozaiToastHost';host.className='toast-host';document.body.appendChild(host);}var el=document.createElement('div');el.className='mozai-toast';var strong=document.createElement('strong');strong.textContent=title;var span=document.createElement('span');span.textContent=body;el.append(strong,span);host.appendChild(el);setTimeout(function(){el.classList.add('hide');setTimeout(function(){el.remove();},250);},4200);}
function notifyIncomingMessage(chat,msg){var p=notificationPrefs();if(!p.notifications)return;var body=msg.img?'📷 Фото':msg.aud?'🎤 Голосовое сообщение':msg.vid?'⭕ Видеосообщение':(msg.text||'Новое сообщение');if(!p.preview)body='Новое сообщение';if(document.hidden){sendSystemNotification(chat.n, body, 'mozai-msg-' + chat.id, 'message', chat.id);vibrateNotify([100,50,100]);}else if(cur!==chat.id){showMozaiToast(chat.n,body);playNotifySound();vibrateNotify([70]);}}
function notifyIncomingCall(peer,video){var p=notificationPrefs();if(!p.calls)return;var title=video?'Входящий видеозвонок':'Входящий аудиозвонок';if (document.hidden) sendSystemNotification(title, peer, 'mozai-call-' + peer, 'call', peer);else showMozaiToast(title,peer);playNotifySound();vibrateNotify([220,100,220,100,400]);}
if('Notification'in window)document.addEventListener('visibilitychange',updateNotificationState);

window.addEventListener('message', function(event) {
  var data = event.data;
  if (!data || data.type !== 'MOZAI_OPEN_CHAT' || typeof data.chatId !== 'string') return;
  var target = db.find(function(c) { return c && c.id === data.chatId; });
  if (target) openChat(target.id);
});


/* v2.6: PWA install button with manual Chrome fallback */
var mozaiInstallPrompt = null;
function mozaiIsInstalled() {
  return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
    window.navigator.standalone === true;
}
function updateMozaiInstallUI() {
  var btn = document.getElementById('installBtn');
  var state = document.getElementById('installState');
  var help = document.getElementById('installHelp');
  var box = document.getElementById('installBox');
  if (!btn || !state || !help || !box) return;
  if (mozaiIsInstalled()) {
    btn.textContent = '✓ Mozai уже установлено';
    btn.disabled = true;
    state.textContent = 'Установлено';
    help.textContent = 'Вы уже используете установленное приложение Mozai.';
    return;
  }
  btn.disabled = false;
  btn.textContent = '📲 Установить Mozai';
  state.textContent = mozaiInstallPrompt ? 'Готово к установке' : 'Через Chrome';
  help.textContent = mozaiInstallPrompt
    ? 'Нажмите кнопку, чтобы открыть системное окно установки.'
    : 'Если окно установки Chrome уже исчезло, нажмите меню Chrome ⋮ и выберите «Установить приложение» или «Добавить на главный экран».';
}
window.addEventListener('beforeinstallprompt', function(event) {
  event.preventDefault();
  mozaiInstallPrompt = event;
  updateMozaiInstallUI();
});
window.addEventListener('appinstalled', function() {
  mozaiInstallPrompt = null;
  updateMozaiInstallUI();
});
async function installMozai() {
  if (mozaiIsInstalled()) {
    updateMozaiInstallUI();
    return;
  }
  if (mozaiInstallPrompt) {
    var promptEvent = mozaiInstallPrompt;
    mozaiInstallPrompt = null;
    promptEvent.prompt();
    try { await promptEvent.userChoice; } catch (e) {}
    updateMozaiInstallUI();
    return;
  }
  alert('Чтобы добавить Mozai на главный экран:\\n\\n1. Откройте меню Chrome ⋮ вверху справа.\\n2. Выберите «Установить приложение» или «Добавить на главный экран».\\n3. Подтвердите установку.\\n\\nЕсли пункта нет, обновите страницу и проверьте, что открыт адрес Netlify по HTTPS.');
}
document.addEventListener('DOMContentLoaded', updateMozaiInstallUI);
window.addEventListener('pageshow', updateMozaiInstallUI);


/* ============================================================================
   Mozai P2P v3.5 — Security, Encrypted Outbox Queue, Offline Mode & Features
   ============================================================================ */
var MOZAI_V28 = {
  MAX_TEXT_LEN: 20000,
  MAX_FILE_BYTES: 1024 * 1024, // 1 МБ
  MAX_AVATAR_BYTES: 256 * 1024,
  OUTBOX_KEY_LS: 'mz_outbox_key_v28',
  PROFILE_LS: 'mz_profile_v28'
};

var outboxQueue = [];
var outboxFlushing = false;
var relayReachable = false;
var profileData = lsGet(MOZAI_V28.PROFILE_LS, { displayName: '', avatar: '', emoji: '🫖' });

/* 1. Защищённая работа с ключами и PIN-границами */
function isAppLocked() {
  var lockEl = document.getElementById('lock');
  return !!(sec && sec.h && lockEl && lockEl.classList.contains('open'));
}

async function getOutboxCryptoKey() {
  var raw = localStorage.getItem(MOZAI_V28.OUTBOX_KEY_LS);
  if (!raw) {
    var k = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
    var jwk = await crypto.subtle.exportKey('jwk', k);
    localStorage.setItem(MOZAI_V28.OUTBOX_KEY_LS, JSON.stringify(jwk));
    return k;
  }
  return crypto.subtle.importKey('jwk', JSON.parse(raw), { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

async function encryptOutboxRecord(obj) {
  var key = await getOutboxCryptoKey();
  var iv = crypto.getRandomValues(new Uint8Array(12));
  var buf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv },
    key,
    new TextEncoder().encode(JSON.stringify(obj))
  );
  return { iv: Array.from(iv), data: Array.from(new Uint8Array(buf)) };
}

async function decryptOutboxRecord(enc) {
  if (!enc || !Array.isArray(enc.iv) || !Array.isArray(enc.data)) return null;
  var key = await getOutboxCryptoKey();
  var plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: new Uint8Array(enc.iv) },
    key,
    new Uint8Array(enc.data)
  );
  return JSON.parse(new TextDecoder().decode(plain));
}

async function putEncryptedOutbox(item) {
  outboxQueue = outboxQueue.filter(function(x) { return x.id !== item.id; });
  outboxQueue.push(item);
  try {
    var idb = await openMozaiDb();
    var enc = await encryptOutboxRecord(item);
    await new Promise(function(resolve, reject) {
      var tx = idb.transaction('outbox', 'readwrite');
      tx.objectStore('outbox').put({ id: item.id, enc: enc, ts: item.ts || Date.now() });
      tx.oncomplete = resolve;
      tx.onerror = function() { reject(tx.error); };
    });
    idb.close();
  } catch (e) {
    console.warn('Mozai v2.8 outbox save error:', e);
  }
}

async function deleteOutboxRecord(id) {
  outboxQueue = outboxQueue.filter(function(x) { return x.id !== id; });
  try {
    var idb = await openMozaiDb();
    await new Promise(function(resolve, reject) {
      var tx = idb.transaction('outbox', 'readwrite');
      tx.objectStore('outbox').delete(id);
      tx.oncomplete = resolve;
      tx.onerror = function() { reject(tx.error); };
    });
    idb.close();
  } catch (e) {
    console.warn('Mozai v2.8 outbox delete error:', e);
  }
}

async function restoreEncryptedOutbox() {
  try {
    var idb = await openMozaiDb();
    var rows = await new Promise(function(resolve, reject) {
      var tx = idb.transaction('outbox', 'readonly');
      var r = tx.objectStore('outbox').getAll();
      r.onsuccess = function() { resolve(r.result || []); };
      r.onerror = function() { reject(r.error); };
    });
    idb.close();
    var loaded = [];
    for (var i = 0; i < rows.length; i++) {
      try {
        var item = await decryptOutboxRecord(rows[i].enc);
        if (item && item.id && item.chatId && item.msgId) loaded.push(item);
      } catch (e) {
        console.warn('Corrupted outbox entry skipped');
      }
    }
    outboxQueue = loaded.sort(function(a, b) { return (a.ts || 0) - (b.ts || 0); });
  } catch (e) {
    console.warn('Mozai v2.8 outbox restore error:', e);
  }
}

/* 2. Проверка доступности реле (без слепого доверия navigator.onLine) */
function updateNetBanner(msg, cls, autoHideMs) {
  var el = document.getElementById('netBanner');
  if (!el) return;
  if (!msg) {
    el.className = 'net-banner';
    el.textContent = '';
    return;
  }
  el.textContent = msg;
  el.className = 'net-banner show ' + (cls || '');
  if (autoHideMs) {
    setTimeout(function() {
      if (relayReachable) el.className = 'net-banner';
    }, autoHideMs);
  }
}

async function checkRelayHealth() {
  if (!navigator.onLine) {
    if (relayReachable) showMozaiToast('Связь потеряна', 'Офлайн-режим: история доступна, исходящие сохраняются в очередь.');
    relayReachable = false;
    updateNetBanner('⚠️ Нет подключения к сети (офлайн). Сообщения сохраняются в зашифрованную очередь.', 'warn', 0);
    return false;
  }
  var peers = (Array.isArray(relayList) && relayList.length) ? relayList : DEFAULT_PEERS;
  for (var i = 0; i < peers.length; i++) {
    var ctrl = new AbortController();
    var timer = setTimeout(function() { ctrl.abort(); }, 3500);
    try {
      await fetch(peers[i], { method: 'GET', mode: 'no-cors', cache: 'no-store', signal: ctrl.signal });
      clearTimeout(timer);
      if (!relayReachable) {
        relayReachable = true;
        updateNetBanner('✓ Соединение с Gun-реле восстановлено', 'ok', 3500);
        if (outboxQueue.length) showMozaiToast('Сеть восстановлена', 'Отправляем накопленные сообщения (' + outboxQueue.length + ')…');
      }
      return true;
    } catch (e) {
      clearTimeout(timer);
    }
  }
  if (relayReachable) showMozaiToast('Реле недоступно', 'Не удалось связаться с серверами Gun. Повторим автоматически.');
  relayReachable = false;
  updateNetBanner('⚠️ Gun-реле временно недоступны. Офлайн-очередь активна.', 'warn', 0);
  return false;
}

async function queueOutgoing(chatId, msgId, op, payload, meta) {
  var item = {
    id: op + ':' + msgId,
    chatId: chatId,
    msgId: msgId,
    op: op,
    payload: payload,
    meta: meta,
    ts: Date.now(),
    attempts: 0
  };
  await putEncryptedOutbox(item);
  flushOutbox();
}

async function flushOutbox() {
  if (outboxFlushing || !outboxQueue.length || isAppLocked()) return;
  outboxFlushing = true;
  try {
    var ok = await checkRelayHealth();
    var anyLocal = window.MozaiLocal && MozaiLocal.openCount() > 0;
    var anyHybrid = window.MozaiHybrid && MozaiHybrid.hasChannel && MozaiHybrid.hasChannel();
    if (!navigator.onLine && !anyLocal && !anyHybrid) return;
    var items = outboxQueue.slice();
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      var chat = db.find(function(c) { return c.id === item.chatId; });
      if (!chat) {
        await deleteOutboxRecord(item.id);
        continue;
      }
      try {
        item.attempts = (item.attempts || 0) + 1;
        await publishPayload(chat, item.msgId, item.payload, Object.assign({}, item.meta));
        var msg = chat.m.find(function(m) { return m.id === item.msgId; });
        if (msg && msg.delivery === 'queued') {
          msg.delivery = 'sent';
          save();
        }
        await deleteOutboxRecord(item.id);
        if (cur === chat.id) drawMsgs();
        drawChats();
      } catch (e) {
        await putEncryptedOutbox(item);
      }
    }
  } finally {
    outboxFlushing = false;
  }
}

/* 3. Переопределение send / sendImage / pushMedia / forwardMsgTo с защитой от потери при офлайне */
send = async function() {
  if (isAppLocked()) return;
  var inp = document.getElementById('minp');
  var t = inp.value.trim().slice(0, MOZAI_V28.MAX_TEXT_LEN);
  if (!t || !cur) return;
  var c = db.find(function(x) { return x.id === cur; });
  if (!c) return;

  if (editMsgId) {
    var targetMsg = c.m.find(function(x) { return x.id === editMsgId; });
    var edId = editMsgId;
    inp.value = '';
    cancelReply();
    if (targetMsg) {
      targetMsg.t = t;
      targetMsg.ed = true;
      if (c.id.indexOf('notes_') !== 0) targetMsg.delivery = 'queued';
      save();
      drawMsgs();
      drawChats();
      if (c.id.indexOf('notes_') !== 0) {
        await queueOutgoing(
          c.id,
          edId,
          'edit',
          { t: t, img: targetMsg.img || '', aud: targetMsg.aud || '', vid: targetMsg.vid || '', ds: targetMsg.ds || 0, fileName: targetMsg.fileName || '', fileSize: targetMsg.fileSize || 0, fileUrl: targetMsg.fileUrl || '', q: targetMsg.q || null },
          { from: myKey, uname: myUser, ed: true, tm: targetMsg.tm, ts: targetMsg.ts }
        );
      }
    }
    return;
  }

  var tm = nowTm();
  var msgTs = Date.now();
  var msgId = myKey + '_' + msgTs + '_' + Math.floor(Math.random() * 1000);
  var qCopy = replyTarget ? { id: replyTarget.id, who: replyTarget.who, t: replyTarget.t } : null;
  var msgExp = document.getElementById('burnSw').checked ? msgTs + 15000 : 0;
  var isLocalNotes = c.id.indexOf('notes_') === 0;

  c.m.push({
    id: msgId,
    t: t,
    q: qCopy,
    o: 1,
    delivery: isLocalNotes ? 'sent' : 'queued',
    tm: tm,
    ts: msgTs,
    exp: msgExp,
    reacts: {}
  });
  inp.value = '';
  cancelReply();
  save();
  drawMsgs();
  drawChats();

  if (!isLocalNotes) {
    await queueOutgoing(c.id, msgId, 'send', { t: t, q: qCopy }, { from: myKey, uname: myUser, tm: tm, ts: msgTs, exp: msgExp || undefined });
  }
  if (msgExp) setTimeout(function() { expireMessage(c.id, msgId, true); }, 15000);
};

sendImage = function(input) {
  if (isAppLocked() || !input.files || !input.files[0] || !cur) return;
  var file = input.files[0];
  var reader = new FileReader();
  reader.onload = function(ev) {
    var img = new Image();
    img.onload = async function() {
      var maxSide = 640;
      var w = img.width, h = img.height;
      if (w > maxSide || h > maxSide) {
        if (w > h) { h = Math.round(h * maxSide / w); w = maxSide; }
        else { w = Math.round(w * maxSide / h); h = maxSide; }
      }
      var cv = document.createElement('canvas');
      cv.width = w; cv.height = h;
      cv.getContext('2d').drawImage(img, 0, 0, w, h);
      var dataUrl = cv.toDataURL('image/webp', 0.65);

      var c = db.find(function(x) { return x.id === cur; });
      if (!c) return;
      var tm = nowTm(), ts = Date.now(), msgId = myKey + '_' + ts;
      var caption = document.getElementById('minp').value.trim().slice(0, MOZAI_V28.MAX_TEXT_LEN);
      document.getElementById('minp').value = '';
      var imageExp = $('burnSw').checked ? ts + 15000 : 0;
      var isLocalNotes = c.id.indexOf('notes_') === 0;

      c.m.push({ id: msgId, t: caption, img: dataUrl, o: 1, delivery: isLocalNotes ? 'sent' : 'queued', tm: tm, ts: ts, exp: imageExp, reacts: {} });
      save();
      drawMsgs();
      drawChats();

      if (!isLocalNotes) {
        await queueOutgoing(c.id, msgId, 'send', { t: caption, img: dataUrl }, { from: myKey, uname: myUser, tm: tm, ts: ts, exp: imageExp || undefined });
      }
      if (imageExp) setTimeout(function() { expireMessage(c.id, msgId, true); }, 15000);
    };
    img.src = ev.target.result;
  };
  reader.readAsDataURL(file);
  input.value = '';
};

pushMedia = async function(f) {
  if (isAppLocked()) return;
  var c = db.find(function(x) { return x.id === cur; });
  if (!c) return;
  var tm = nowTm(), ts = Date.now(), id = myKey + '_' + ts;
  var mediaExp = $('burnSw').checked ? ts + 15000 : 0;
  var isLocalNotes = c.id.indexOf('notes_') === 0;
  c.m.push(Object.assign({ id: id, t: '', o: 1, delivery: isLocalNotes ? 'sent' : 'queued', tm: tm, ts: ts, exp: mediaExp, reacts: {} }, f));
  save();
  drawMsgs();
  drawChats();
  if (!isLocalNotes) {
    await queueOutgoing(c.id, id, 'media', f, { from: myKey, uname: myUser, tm: tm, ts: ts, exp: mediaExp || undefined });
  }
  if (mediaExp) setTimeout(function() { expireMessage(c.id, id, true); }, 15000);
};

forwardMsgTo = async function(targetId) {
  if (isAppLocked()) return;
  var srcChat = db.find(function(x) { return x.id === cur; });
  var dstChat = db.find(function(x) { return x.id === targetId; });
  var m = srcChat && srcChat.m.find(function(x) { return x.id === activeMsgId; });
  closeFwdModal();
  if (!m || !dstChat) return;

  var fwdFrom = m.fwd || (m.o ? myUser : (m.sender || srcChat.n));
  var tm = nowTm(), ts = Date.now(), msgId = myKey + '_' + ts;
  var isLocalNotes = dstChat.id.indexOf('notes_') === 0;

  dstChat.m.push({
    id: msgId,
    t: m.t,
    img: m.img || '',
    aud: m.aud || '',
    vid: m.vid || '',
    ds: m.ds || 0,
    fileName: m.fileName || '',
    fileSize: m.fileSize || 0,
    fileUrl: m.fileUrl || '',
    fwd: fwdFrom,
    o: 1,
    tm: tm,
    ts: ts,
    delivery: isLocalNotes ? 'sent' : 'queued',
    reacts: {}
  });
  save();
  openChat(dstChat.id);

  if (!isLocalNotes) {
    await queueOutgoing(
      dstChat.id,
      msgId,
      'forward',
      { t: m.t, img: m.img || '', aud: m.aud || '', vid: m.vid || '', ds: m.ds || 0, fileName: m.fileName || '', fileSize: m.fileSize || 0, fileUrl: m.fileUrl || '', fwd: fwdFrom, q: m.q || null },
      { from: myKey, uname: myUser, tm: tm, ts: ts }
    );
  }
};

/* 4. Отправка и отображение файлов (до 1 МБ) */
function safeFileUrl(s) {
  return (typeof s === 'string' && /^data:[a-zA-Z0-9.+-]+\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+$/.test(s)) ? s : '';
}

var origMediaHtml = mediaHtml;
mediaHtml = function(m) {
  var base = origMediaHtml(m);
  var fUrl = safeFileUrl(m.fileUrl);
  if (fUrl && m.fileName) {
    var kb = Math.max(1, Math.round((Number(m.fileSize) || 0) / 1024));
    base += '<div class="file-card" onclick="event.stopPropagation()">' +
      '<div style="font-size:22px">📄</div>' +
      '<div class="file-card-info"><div class="file-card-name">' + esc(m.fileName) + '</div><div class="file-card-meta">' + kb + ' КБ</div></div>' +
      '<a class="file-dl" href="' + fUrl + '" download="' + esc(m.fileName) + '">Скачать</a>' +
      '</div>';
  }
  return base;
};

function sendAttachedFile(input) {
  if (isAppLocked() || !input || !input.files || !input.files[0] || !cur) return;
  var file = input.files[0];
  input.value = '';
  if (file.size <= 0 || file.size > MOZAI_V28.MAX_FILE_BYTES) {
    alert('Файл должен быть от 1 байта до 1 МБ для надёжной P2P-передачи.');
    return;
  }
  if (/\.(exe|bat|cmd|sh|apk|msi|scr|js|vbs|ps1|jar)$/i.test(file.name)) {
    alert('Исполняемые файлы заблокированы в целях безопасности.');
    return;
  }
  var reader = new FileReader();
  reader.onload = async function() {
    var dataUrl = safeFileUrl(String(reader.result || ''));
    if (!dataUrl) {
      alert('Не удалось безопасно закодировать файл.');
      return;
    }
    var c = db.find(function(x) { return x.id === cur; });
    if (!c) return;
    var tm = nowTm(), ts = Date.now(), msgId = myKey + '_' + ts;
    var safeName = String(file.name || 'file').slice(0, 120);
    var isLocalNotes = c.id.indexOf('notes_') === 0;
    c.m.push({
      id: msgId,
      t: '',
      fileName: safeName,
      fileSize: file.size,
      fileUrl: dataUrl,
      o: 1,
      delivery: isLocalNotes ? 'sent' : 'queued',
      tm: tm,
      ts: ts,
      reacts: {}
    });
    save();
    drawMsgs();
    drawChats();
    if (!isLocalNotes) {
      await queueOutgoing(c.id, msgId, 'send', { t: '', fileName: safeName, fileSize: file.size, fileUrl: dataUrl }, { from: myKey, uname: myUser, tm: tm, ts: ts });
    }
  };
  reader.readAsDataURL(file);
}

/* 5. Поиск по всей истории чатов (включая имена файлов) */
var origDrawChats = drawChats;
drawChats = function() {
  var qEl = document.getElementById('q');
  var clrBtn = document.getElementById('clearSrchBtn');
  if (clrBtn && qEl) clrBtn.style.display = qEl.value.trim() ? 'flex' : 'none';
  origDrawChats();
  if (qEl && qEl.value.trim()) {
    var q = qEl.value.toLowerCase();
    db.forEach(function(c) {
      var fileHit = c.m.slice().reverse().find(function(m) {
        return m.fileName && m.fileName.toLowerCase().indexOf(q) !== -1;
      });
      if (fileHit) {
        var items = document.querySelectorAll('#clist .item');
        items.forEach(function(it) {
          if (it.textContent.indexOf(c.n) !== -1 && it.textContent.indexOf('Найдено:') === -1) {
            var prev = it.querySelector('.prev');
            if (prev) prev.textContent = 'Найдено в файле: 📄 ' + fileHit.fileName;
          }
        });
      }
    });
  }
};

/* 6. Профиль и аватар */
var PROFILE_EMOJIS = ['🫖', '🦊', '🐺', '🦉', '🚀', '🛡️', '⚡', '🌌', '💎', '🤖'];
function renderProfileUi() {
  var avaEl = document.getElementById('profileAvaPreview');
  var nameEl = document.getElementById('profileNamePreview');
  var dnInp = document.getElementById('displayNameInp');
  if (dnInp) dnInp.value = profileData.displayName || '';
  if (nameEl) nameEl.textContent = profileData.displayName || myUser;
  if (avaEl) {
    if (profileData.avatar && safeData(profileData.avatar, 'image')) {
      avaEl.innerHTML = '<img src="' + profileData.avatar + '" alt="Аватар">';
    } else {
      avaEl.textContent = profileData.emoji || '🫖';
    }
  }
}

function uploadProfileAvatar(input) {
  if (!input || !input.files || !input.files[0]) return;
  var file = input.files[0];
  input.value = '';
  var reader = new FileReader();
  reader.onload = function(ev) {
    var img = new Image();
    img.onload = function() {
      var cv = document.createElement('canvas');
      cv.width = 128; cv.height = 128;
      var s = Math.min(img.width, img.height);
      var sx = Math.floor((img.width - s) / 2);
      var sy = Math.floor((img.height - s) / 2);
      cv.getContext('2d').drawImage(img, sx, sy, s, s, 0, 0, 128, 128);
      profileData.avatar = cv.toDataURL('image/webp', 0.75);
      lsSet(MOZAI_V28.PROFILE_LS, profileData);
      renderProfileUi();
    };
    img.src = ev.target.result;
  };
  reader.readAsDataURL(file);
}

function cycleProfileEmoji() {
  profileData.avatar = '';
  var idx = PROFILE_EMOJIS.indexOf(profileData.emoji || '🫖');
  profileData.emoji = PROFILE_EMOJIS[(idx + 1) % PROFILE_EMOJIS.length];
  lsSet(MOZAI_V28.PROFILE_LS, profileData);
  renderProfileUi();
}

function clearProfileAvatar() {
  profileData.avatar = '';
  profileData.emoji = '🫖';
  lsSet(MOZAI_V28.PROFILE_LS, profileData);
  renderProfileUi();
}

var origSaveUser = saveUser;
saveUser = async function(btn) {
  var dnInp = document.getElementById('displayNameInp');
  if (dnInp) {
    profileData.displayName = dnInp.value.trim().slice(0, 32);
    lsSet(MOZAI_V28.PROFILE_LS, profileData);
  }
  await origSaveUser(btn);
  renderProfileUi();
};

/* 7. Сканирование QR из сохранённого изображения (для Android без доступа к камере) */
function decodeQrFromFile(input) {
  if (!input || !input.files || !input.files[0]) return;
  var file = input.files[0];
  input.value = '';
  if (!('BarcodeDetector' in window)) {
    alert('Ваш браузер не поддерживает распознавание QR из изображения. Вставьте ссылку или @username вручную.');
    return;
  }
  createImageBitmap(file).then(function(bmp) {
    var det = new BarcodeDetector({ formats: ['qr_code'] });
    return det.detect(bmp);
  }).then(function(codes) {
    if (codes && codes.length && codes[0].rawValue) {
      createChat(codes[0].rawValue);
    } else {
      alert('QR-код на изображении не найден.');
    }
  }).catch(function() {
    alert('Не удалось распознать QR-код.');
  });
}

/* 8. Улучшенные резервные копии (версия 2.8 + профиль + метаданные + контрольная проверка) */
exportBackup = function() {
  Promise.resolve().then(async function() {
    await persistDb();
    var payloadCore = {
      profile: { myKey: myKey, myUser: myUser, privateJwk: identityPrivateJwk, custom: profileData },
      settings: { ui: ui, folders: folders, security: sec, relays: relayList },
      chats: db
    };
    var digestBuf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(payloadCore)));
    var checksum = hex(digestBuf);
    var data = Object.assign({
      format: 'mozai-backup',
      version: 35,
      appVersion: '3.5',
      created: new Date().toISOString(),
      checksum: checksum
    }, payloadCore);
    var blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'mozai-p2p-v3.5-backup-' + new Date().toISOString().slice(0, 10) + '.json';
    a.click();
    setTimeout(function() { URL.revokeObjectURL(a.href); }, 1500);
  });
};

importBackup = function(input) {
  var f = input.files && input.files[0];
  if (!f) return;
  var reader = new FileReader();
  reader.onload = async function() {
    try {
      var x = JSON.parse(reader.result);
      if (x.format !== 'mozai-backup' || !Array.isArray(x.chats) || !x.profile || !x.settings) {
        throw new Error('Некорректный формат файла резервной копии Mozai.');
      }
      if (x.checksum) {
        var checkBuf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify({
          profile: x.profile,
          settings: x.settings,
          chats: x.chats
        })));
        if (hex(checkBuf) !== x.checksum) {
          throw new Error('Контрольная сумма бэкапа не совпадает — файл повреждён или изменён.');
        }
      }
      if (!confirm('Импорт заменит локальную историю, профиль и настройки. Продолжить?')) return;
      db = x.chats.filter(function(c) { return c && typeof c.id === 'string' && Array.isArray(c.m); });
      myKey = String(x.profile.myKey || myKey);
      myUser = String(x.profile.myUser || myUser);
      identityPrivateJwk = x.profile.privateJwk || null;
      if (x.profile.custom && typeof x.profile.custom === 'object') {
        profileData = x.profile.custom;
        lsSet(MOZAI_V28.PROFILE_LS, profileData);
      }
      ui = x.settings.ui || {};
      folders = x.settings.folders || [];
      sec = x.settings.security || {};
      relayList = x.settings.relays || DEFAULT_PEERS;
      ui.relays = relayList.slice();
      localStorage.setItem('shifr_key', myKey);
      localStorage.setItem('shifr_user', myUser);
      if (identityPrivateJwk) localStorage.setItem('mz_ecdh_private', JSON.stringify(identityPrivateJwk));
      lsSet('mz_ui', ui);
      lsSet('mz_folders', folders);
      lsSet('mz_sec', sec);
      await persistDb();
      alert('Резервная копия успешно восстановлена. Приложение будет перезагружено.');
      location.reload();
    } catch (e) {
      alert('Ошибка импорта: ' + e.message);
    } finally {
      input.value = '';
    }
  };
  reader.readAsText(f);
};

/* 9. Инициализация офлайн-очереди, сетевых событий и профиля при старте */
renderProfileUi();
window.addEventListener('online', function() { flushOutbox(); });
window.addEventListener('offline', function() { checkRelayHealth(); });
window.addEventListener('pageshow', function() { flushOutbox(); });
document.addEventListener('visibilitychange', function() {
  if (!document.hidden && !isAppLocked()) flushOutbox();
});
setInterval(function() {
  if (outboxQueue.length && !isAppLocked()) flushOutbox();
}, 15000);

restoreEncryptedOutbox().then(function() {
  checkRelayHealth();
  if (!isAppLocked()) flushOutbox();
});


/* ============================================================================
   Mozai P2P v3.5 — Reliability, Sync Improvements & Manual Queue Retry
   ============================================================================ */
var MOZAI_V29 = {
  MAX_RETRY_BACKOFF_MS: 60000
};

var origUpdateNetBanner = updateNetBanner;
updateNetBanner = function(msg, cls, autoHideMs) {
  var wrap = document.getElementById('netBannerWrap');
  var retryBtn = document.getElementById('retryOutboxBtn');
  var txtEl = document.getElementById('netBanner');
  if (!wrap || !txtEl) return origUpdateNetBanner(msg, cls, autoHideMs);
  if (!msg) {
    wrap.className = 'net-banner-wrap';
    wrap.style.display = 'none';
    txtEl.textContent = '';
    return;
  }
  var qCount = Array.isArray(outboxQueue) ? outboxQueue.length : 0;
  txtEl.textContent = qCount > 0 ? (msg + ' В очереди: ' + qCount) : msg;
  wrap.className = 'net-banner-wrap show ' + (cls || '');
  wrap.style.display = 'flex';
  if (retryBtn) retryBtn.style.display = qCount > 0 ? 'inline-flex' : 'none';
  if (autoHideMs) {
    setTimeout(function() {
      if (relayReachable && (!outboxQueue || outboxQueue.length === 0)) {
        wrap.className = 'net-banner-wrap';
        wrap.style.display = 'none';
      }
    }, autoHideMs);
  }
};

function manualRetryOutbox() {
  if (isAppLocked()) {
    alert('Сначала разблокируйте приложение PIN-кодом.');
    return;
  }
  if (!outboxQueue.length) {
    showMozaiToast('Очередь пуста', 'Все исходящие сообщения уже отправлены.');
    return;
  }
  showMozaiToast('Повтор отправки', 'Проверяем реле и отправляем сообщения из очереди…');
  flushOutbox();
}

var origPutEncryptedOutbox = putEncryptedOutbox;
putEncryptedOutbox = async function(item) {
  await origPutEncryptedOutbox(item);
  if (!relayReachable) {
    updateNetBanner('⚠️ Офлайн или реле недоступны. Сообщение сохранено в зашифрованную очередь.', 'warn', 0);
  } else if (outboxQueue.length > 0) {
    updateNetBanner('⏳ Отправка сообщений из очереди…', '', 0);
  }
};

var origDeleteOutboxRecord = deleteOutboxRecord;
deleteOutboxRecord = async function(id) {
  await origDeleteOutboxRecord(id);
  if (outboxQueue.length === 0 && relayReachable) {
    updateNetBanner('', '', 0);
  }
};


/* ============================================================================
   Mozai P2P v3.5 — Quick Inline Reactions & Individual Chat Management
   ============================================================================ */
var MOZAI_V30 = {
  QUICK_EMOJIS: ['👍', '❤️', '🔥', '🫖']
};

function quickToggleReaction(msgId, emo) {
  if (!cur || !msgId || !emo || isAppLocked()) return;
  var c = db.find(function(x) { return x.id === cur; });
  var m = c && c.m.find(function(x) { return x.id === msgId; });
  if (!m) return;
  if (!m.reacts) m.reacts = {};
  m.reacts[myKey] = (m.reacts[myKey] === emo) ? '' : emo;
  save();
  drawMsgs();
  if (gun && c.id.indexOf('notes_') !== 0) {
    gun.get('shifr_react_' + roomIdFor(c.id)).get(msgId + '_' + myKey).put({
      msgId: msgId,
      from: myKey,
      emo: m.reacts[myKey]
    });
  }
}

var origDrawMsgs = drawMsgs;
drawMsgs = function() {
  origDrawMsgs();
  var c = db.find(function(x) { return x.id === cur; });
  if (!c) return;
  var nodes = document.querySelectorAll('#mlist .m[data-mid]');
  nodes.forEach(function(node) {
    var mid = node.getAttribute('data-mid');
    var msg = c.m.find(function(x) { return x.id === mid; });
    if (!msg || node.querySelector('.quick-reacts')) return;
    var bar = document.createElement('div');
    bar.className = 'quick-reacts';
    bar.onclick = function(ev) { ev.stopPropagation(); };
    MOZAI_V30.QUICK_EMOJIS.forEach(function(em) {
      var btn = document.createElement('button');
      btn.type = 'button';
      var active = !!(msg.reacts && msg.reacts[myKey] === em);
      btn.className = 'q-emo-btn' + (active ? ' active-emo' : '');
      btn.textContent = em;
      btn.title = 'Реакция ' + em;
      btn.onclick = function() { quickToggleReaction(mid, em); };
      bar.appendChild(btn);
    });
    var metaEl = node.querySelector('.meta');
    if (metaEl) node.insertBefore(bar, metaEl);
    else node.appendChild(bar);
  });
};

var manageTargetChatId = null;

function openChatManageModal(chatId, ev) {
  if (ev) ev.stopPropagation();
  var c = db.find(function(x) { return x.id === chatId; });
  if (!c) return;
  manageTargetChatId = chatId;
  var titleEl = document.getElementById('chatManageTitle');
  var infoEl = document.getElementById('chatManageInfo');
  var delBtn = document.getElementById('deleteChatBtn');
  if (titleEl) titleEl.textContent = c.i + ' ' + c.n;
  if (infoEl) infoEl.textContent = 'Сообщений в локальной истории: ' + (c.m ? c.m.length : 0) + '. Очистка удаляет сообщения только на этом устройстве.';
  if (delBtn) delBtn.style.display = (chatId === 'global_lobby' || chatId.indexOf('notes_') === 0) ? 'none' : 'block';
  var modal = document.getElementById('chatManageModal');
  if (modal) modal.classList.add('open');
}

function closeChatManageModal() {
  manageTargetChatId = null;
  var modal = document.getElementById('chatManageModal');
  if (modal) modal.classList.remove('open');
}

function clearCurrentChatHistory() {
  if (!manageTargetChatId) return;
  var c = db.find(function(x) { return x.id === manageTargetChatId; });
  if (!c) return;
  if (!confirm('Очистить локальную историю чата «' + c.n + '»?')) return;
  c.m = [];
  c.pinMsg = null;
  c.u = 0;
  save();
  if (cur === c.id) {
    updatePinMsgBar(c);
    drawMsgs();
  }
  drawChats();
  closeChatManageModal();
  showMozaiToast('История очищена', 'Чат «' + c.n + '» очищен локально.');
}

function deleteCurrentChat() {
  if (!manageTargetChatId) return;
  var targetId = manageTargetChatId;
  if (targetId === 'global_lobby' || targetId.indexOf('notes_') === 0) return;
  var c = db.find(function(x) { return x.id === targetId; });
  if (!c) return;
  if (!confirm('Удалить чат «' + c.n + '» из списка?')) return;
  db = db.filter(function(x) { return x.id !== targetId; });
  folders.forEach(function(f) {
    if (Array.isArray(f.chats)) f.chats = f.chats.filter(function(cid) { return cid !== targetId; });
  });
  lsSet('mz_folders', folders);
  save();
  if (cur === targetId) {
    cur = null;
    nav('s2', 0);
  }
  drawChats();
  closeChatManageModal();
  showMozaiToast('Чат удалён', '«' + c.n + '» убран из списка чатов.');
}

var origDrawChatsV30 = drawChats;
drawChats = function() {
  origDrawChatsV30();
  var items = document.querySelectorAll('#clist .item');
  var sorted = db.slice().sort(function(a, b) {
    if (!!a.pin !== !!b.pin) return a.pin ? -1 : 1;
    var ta = a.m.length ? (a.m[a.m.length - 1].ts || 0) : 0;
    var tb = b.m.length ? (b.m[b.m.length - 1].ts || 0) : 0;
    return tb - ta;
  });
  var q = (document.getElementById('q') && document.getElementById('q').value || '').toLowerCase();
  var visible = sorted.filter(function(c) {
    var nameMatch = !q || String(c.n || '').toLowerCase().indexOf(q) !== -1;
    var messageMatch = q ? c.m.slice().reverse().find(function(m) {
      var haystack = [m.t, m.sender, m.fwd, m.q && m.q.t, m.fileName].filter(Boolean).join(' ').toLowerCase();
      return haystack.indexOf(q) !== -1;
    }) : null;
    if (!nameMatch && !messageMatch) return false;
    var isGroup = (c.id === 'global_lobby' || c.id.indexOf('room_') === 0);
    if (curTab.indexOf('f_') === 0) {
      var fo = folders.find(function(x) { return 'f_' + x.id === curTab; });
      if (!fo || fo.chats.indexOf(c.id) === -1) return false;
    }
    if (curTab === 'dm' && isGroup) return false;
    if (curTab === 'group' && !isGroup) return false;
    if (curTab === 'unread' && !(c.u > 0)) return false;
    return true;
  });

  items.forEach(function(itemEl, idx) {
    var chatObj = visible[idx];
    if (!chatObj || itemEl.querySelector('.chat-manage-trigger')) return;
    var topRow = itemEl.querySelector('.info .row');
    if (!topRow) return;
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chat-manage-trigger';
    btn.textContent = '⋯';
    btn.title = 'Управление чатом';
    btn.onclick = function(ev) { openChatManageModal(chatObj.id, ev); };
    topRow.appendChild(btn);
  });
};


/* ============================================================================
   Mozai P2P v3.5 — Security & Privacy Layer (Olvid / Bitchat grade)
   ============================================================================ */
var MOZAI_V31 = {
  VERIFIED_LS: 'mz_verified_peers_v31',
  PRIVACY_LS: 'mz_privacy_v31'
};

var verifiedPeers = lsGet(MOZAI_V31.VERIFIED_LS, {});
var privacyOpts = Object.assign({ stealthNotif: true, instantCover: true }, lsGet(MOZAI_V31.PRIVACY_LS, {}));
var verifyModalChatId = null;

function formatFingerprintBlocks(hexStr) {
  var clean = String(hexStr || '').toUpperCase().replace(/[^0-9A-F]/g, '');
  if (!clean) return '0000 0000 0000 0000';
  return clean.slice(0, 24).replace(/(.{4})/g, '$1 ').trim();
}

async function computeKeyFingerprint(materialStr) {
  try {
    var buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(materialStr || '')));
    return formatFingerprintBlocks(hex(buf));
  } catch (e) {
    return formatFingerprintBlocks(String(materialStr || ''));
  }
}

function setStealthNotif(on) {
  privacyOpts.stealthNotif = !!on;
  lsSet(MOZAI_V31.PRIVACY_LS, privacyOpts);
}

function setInstantCover(on) {
  privacyOpts.instantCover = !!on;
  lsSet(MOZAI_V31.PRIVACY_LS, privacyOpts);
  if (!on) document.documentElement.classList.remove('instant-hide');
}

function initPrivacyLayerUi() {
  var sSw = document.getElementById('stealthNotifSw');
  var cSw = document.getElementById('instantCoverSw');
  if (sSw) sSw.checked = !!privacyOpts.stealthNotif;
  if (cSw) cSw.checked = !!privacyOpts.instantCover;
}
initPrivacyLayerUi();

// Stealth notification masking (Olvid-style metadata-only alert when enabled)
var origNotifyIncomingMessage = notifyIncomingMessage;
notifyIncomingMessage = function(chat, msg) {
  if (privacyOpts.stealthNotif) {
    var safeMsg = Object.assign({}, msg, { text: '🔒 Новое зашифрованное сообщение' });
    var p = notificationPrefs();
    var oldPreview = p.preview;
    p.preview = false;
    try {
      origNotifyIncomingMessage(chat, safeMsg);
    } finally {
      p.preview = oldPreview;
    }
    return;
  }
  origNotifyIncomingMessage(chat, msg);
};

// Instant blur curtain & lock buffer purge when switching background/tabs
document.addEventListener('visibilitychange', function() {
  if (document.hidden) {
    if (privacyOpts.instantCover) {
      document.documentElement.classList.add('instant-hide');
    }
    lockBuf = '';
    if (typeof drawDots === 'function' && document.getElementById('lockDots')) {
      drawDots();
    }
  } else {
    document.documentElement.classList.remove('instant-hide');
  }
});

async function openSecVerifyModal(chatId, ev) {
  if (ev) ev.stopPropagation();
  var c = db.find(function(x) { return x.id === chatId; });
  if (!c) return;
  verifyModalChatId = chatId;

  var myMaterial = identityPublicJwk ? JSON.stringify(identityPublicJwk) : (myKey + '|' + myUser);
  var myFp = await computeKeyFingerprint(myMaterial);
  var myFpEl = document.getElementById('myKeyFingerprint');
  if (myFpEl) myFpEl.textContent = myFp;

  var peerFp = 'Недоступен для общего канала';
  var peerStatus = 'Общий канал не использует персональные E2E-ключи.';
  var isVerifiable = false;

  if (isDirectChat(c)) {
    isVerifiable = true;
    var peerRec = gun ? await gunOnce('shifr_users/' + normalizeUser(c.id)) : null;
    if (peerRec && peerRec.pub) {
      peerFp = await computeKeyFingerprint(JSON.stringify(peerRec.pub));
      peerStatus = verifiedPeers[c.id]
        ? '✓ Ключ верифицирован вручную. Совпадает с каталогом.'
        : '⚠️ Ключ получен из сети. Сверьте отпечаток с собеседником по другому каналу.';
    } else {
      peerFp = await computeKeyFingerprint(c.id + ':' + roomIdFor(c.id));
      peerStatus = '⚠️ Публичный ключ v2 ещё не опубликован собеседником.';
    }
  } else if (c.pass) {
    isVerifiable = true;
    peerFp = await fpOf(c);
    peerStatus = verifiedPeers[c.id]
      ? '✓ Пароль/отпечаток группы подтверждён.'
      : 'Сверьте отпечаток комнаты с участниками перед отправкой важных данных.';
  }

  var titleEl = document.getElementById('secVerifyTitle');
  var subEl = document.getElementById('secVerifySubtitle');
  var pFpEl = document.getElementById('peerKeyFingerprint');
  var pStEl = document.getElementById('peerVerifyStatus');
  var vBtn = document.getElementById('togglePeerVerifyBtn');

  if (titleEl) titleEl.textContent = '🛡️ Безопасность: ' + c.n;
  if (subEl) subEl.textContent = 'Проверка безопасности в стиле Olvid / Bitchat помогает убедиться в подлинности ключа без доверия реле.';
  if (pFpEl) pFpEl.textContent = peerFp;
  if (pStEl) pStEl.textContent = peerStatus;
  if (vBtn) {
    vBtn.style.display = isVerifiable ? 'block' : 'none';
    vBtn.textContent = verifiedPeers[c.id] ? '✕ Снять отметку проверки' : '✓ Пометить контакт как проверенный';
  }

  var modal = document.getElementById('secVerifyModal');
  if (modal) modal.classList.add('open');
}

function closeSecVerifyModal() {
  verifyModalChatId = null;
  var modal = document.getElementById('secVerifyModal');
  if (modal) modal.classList.remove('open');
}

function togglePeerVerified() {
  if (!verifyModalChatId) return;
  if (verifiedPeers[verifyModalChatId]) {
    delete verifiedPeers[verifyModalChatId];
  } else {
    verifiedPeers[verifyModalChatId] = true;
  }
  lsSet(MOZAI_V31.VERIFIED_LS, verifiedPeers);
  drawChats();
  openSecVerifyModal(verifyModalChatId);
}

// Inject key verification badge in chat list alongside chat manage button
var origDrawChatsV31 = drawChats;
drawChats = function() {
  origDrawChatsV31();
  var items = document.querySelectorAll('#clist .item');
  var sorted = db.slice().sort(function(a, b) {
    if (!!a.pin !== !!b.pin) return a.pin ? -1 : 1;
    var ta = a.m.length ? (a.m[a.m.length - 1].ts || 0) : 0;
    var tb = b.m.length ? (b.m[b.m.length - 1].ts || 0) : 0;
    return tb - ta;
  });
  var q = (document.getElementById('q') && document.getElementById('q').value || '').toLowerCase();
  var visible = sorted.filter(function(c) {
    var nameMatch = !q || String(c.n || '').toLowerCase().indexOf(q) !== -1;
    var messageMatch = q ? c.m.slice().reverse().find(function(m) {
      var haystack = [m.t, m.sender, m.fwd, m.q && m.q.t, m.fileName].filter(Boolean).join(' ').toLowerCase();
      return haystack.indexOf(q) !== -1;
    }) : null;
    if (!nameMatch && !messageMatch) return false;
    var isGroup = (c.id === 'global_lobby' || c.id.indexOf('room_') === 0);
    if (curTab.indexOf('f_') === 0) {
      var fo = folders.find(function(x) { return 'f_' + x.id === curTab; });
      if (!fo || fo.chats.indexOf(c.id) === -1) return false;
    }
    if (curTab === 'dm' && isGroup) return false;
    if (curTab === 'group' && !isGroup) return false;
    if (curTab === 'unread' && !(c.u > 0)) return false;
    return true;
  });

  items.forEach(function(itemEl, idx) {
    var chatObj = visible[idx];
    if (!chatObj) return;
    var topRow = itemEl.querySelector('.info .row');
    if (!topRow) return;
    if (!topRow.querySelector('.sec-verify-trigger')) {
      var vBtn = document.createElement('button');
      vBtn.type = 'button';
      vBtn.className = 'sec-verify-trigger' + (verifiedPeers[chatObj.id] ? ' verified' : '');
      vBtn.textContent = verifiedPeers[chatObj.id] ? '🛡️✓' : '🛡️';
      vBtn.title = 'Отпечаток и проверка ключа';
      vBtn.onclick = function(ev) { openSecVerifyModal(chatObj.id, ev); };
      var mBtn = topRow.querySelector('.chat-manage-trigger');
      if (mBtn) topRow.insertBefore(vBtn, mBtn);
      else topRow.appendChild(vBtn);
    }
  });
};


/* ============================================================================
   Mozai P2P v3.5 — Full-Spectrum Encryption (Messages, Storage, Queue, Keys)
   ============================================================================ */
var MOZAI_V32 = {
  IDB_ENC_LS: 'mz_idb_enc_v32',
  IDB_KEY_LS: 'mz_idb_key_v32'
};

var idbEncEnabled = lsGet(MOZAI_V32.IDB_ENC_LS, true);

async function getIdbAesKey() {
  var raw = localStorage.getItem(MOZAI_V32.IDB_KEY_LS);
  if (!raw) {
    var generated = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
    var jwk = await crypto.subtle.exportKey('jwk', generated);
    localStorage.setItem(MOZAI_V32.IDB_KEY_LS, JSON.stringify(jwk));
    return generated;
  }
  return crypto.subtle.importKey('jwk', JSON.parse(raw), { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

async function encryptLocalDbPayload(chatsArr) {
  var key = await getIdbAesKey();
  var iv = crypto.getRandomValues(new Uint8Array(12));
  var aad = new TextEncoder().encode('mozai-idb-v32:' + myKey);
  var plain = new TextEncoder().encode(JSON.stringify(chatsArr));
  var cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv, additionalData: aad }, key, plain);
  return {
    v32Enc: true,
    iv: Array.from(iv),
    data: Array.from(new Uint8Array(cipher))
  };
}

async function decryptLocalDbPayload(encObj) {
  if (!encObj || !encObj.v32Enc || !Array.isArray(encObj.iv) || !Array.isArray(encObj.data)) return null;
  var key = await getIdbAesKey();
  var aad = new TextEncoder().encode('mozai-idb-v32:' + myKey);
  var plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: new Uint8Array(encObj.iv), additionalData: aad },
    key,
    new Uint8Array(encObj.data)
  );
  return JSON.parse(new TextDecoder().decode(plain));
}

persistDb = async function() {
  try {
    var idb = await openMozaiDb();
    var valueToStore = idbEncEnabled ? await encryptLocalDbPayload(db) : db;
    await new Promise(function(resolve, reject) {
      var tx = idb.transaction('state', 'readwrite');
      tx.objectStore('state').put(valueToStore, 'chats');
      tx.oncomplete = resolve;
      tx.onerror = function() { reject(tx.error); };
    });
    idb.close();
  } catch (e) {
    console.error('Mozai v3.2 persistDb error:', e);
  }
};

loadDb = async function() {
  try {
    var idb = await openMozaiDb();
    var val = await new Promise(function(resolve, reject) {
      var tx = idb.transaction('state', 'readonly');
      var r = tx.objectStore('state').get('chats');
      r.onsuccess = function() { resolve(r.result); };
      r.onerror = function() { reject(r.error); };
    });
    idb.close();
    if (val && val.v32Enc) {
      var decrypted = await decryptLocalDbPayload(val);
      if (Array.isArray(decrypted)) db = decrypted;
    } else if (Array.isArray(val)) {
      db = val;
      if (idbEncEnabled) await persistDb();
    } else {
      var legacy = JSON.parse(localStorage.getItem('shifr_db') || 'null');
      if (Array.isArray(legacy)) {
        db = legacy;
        await persistDb();
        try { localStorage.removeItem('shifr_db'); } catch (_) {}
      }
    }
  } catch (e) {
    console.warn('Mozai v3.2 loadDb fallback:', e);
  }
  dbReady = true;
};

function updateIdbEncryptionUi() {
  var sw = document.getElementById('idbEncSw');
  var tag = document.getElementById('idbEncStatusTag');
  if (sw) sw.checked = !!idbEncEnabled;
  if (tag) tag.textContent = idbEncEnabled ? 'AES-256-GCM • Активно' : 'Отключено';
}

async function setIdbEncryption(on) {
  idbEncEnabled = !!on;
  lsSet(MOZAI_V32.IDB_ENC_LS, idbEncEnabled);
  updateIdbEncryptionUi();
  await persistDb();
  showMozaiToast('Хранилище IDB', idbEncEnabled ? 'Локальная база зашифрована AES-256-GCM.' : 'Шифрование локальной базы отключено.');
}

async function rotateIdentityKey() {
  if (!confirm('Сменить пару ключей ECDH P-256 и пересоздать ключ локального сейфа IDB? Старые сессии E2E потребуют повторного обмена.')) return;
  try {
    if (!crypto.subtle || !crypto.subtle.generateKey) throw new Error('WebCrypto недоступен');
    var pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey', 'deriveBits']);
    identityPrivateJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
    identityPublicJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
    localStorage.setItem('mz_ecdh_private', JSON.stringify(identityPrivateJwk));

    // Rotate local IDB encryption key as well
    var freshIdbKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
    var freshIdbJwk = await crypto.subtle.exportKey('jwk', freshIdbKey);
    localStorage.setItem(MOZAI_V32.IDB_KEY_LS, JSON.stringify(freshIdbJwk));

    myKey = '0x' + Array.from(crypto.getRandomValues(new Uint8Array(8))).map(function(x) { return x.toString(16).padStart(2, '0'); }).join('').toUpperCase();
    localStorage.setItem('shifr_key', myKey);
    if (document.getElementById('myKey')) document.getElementById('myKey').textContent = myKey;

    await publishIdentity();
    await persistDb();
    showMozaiToast('Ключи обновлены', 'Новый ключ ECDH P-256 и ключ хранилища активированы.');
  } catch (e) {
    alert('Ошибка ротации ключа: ' + (e.message || e));
  }
}

updateIdbEncryptionUi();


/* ============================================================================
   Mozai P2P v3.5 — Telegram Customizer, Spoilers, Counter & Saved Perks
   ============================================================================ */
var MOZAI_V33 = {
  TG_LS: 'mz_tg_custom_v33'
};

var tgCustom = Object.assign({
  grad: true,
  perks: true,
  msgStyle: 'normal'
}, lsGet(MOZAI_V33.TG_LS, {}));

function applyTgCustom() {
  document.documentElement.classList.toggle('tg-grad', !!tgCustom.grad);
  document.documentElement.dataset.msgStyle = tgCustom.msgStyle || 'normal';
  var gSw = document.getElementById('tgGradSw');
  var pSw = document.getElementById('tgPerksSw');
  var cEl = document.getElementById('msgCounter');
  if (gSw) gSw.checked = !!tgCustom.grad;
  if (pSw) pSw.checked = !!tgCustom.perks;
  if (cEl) cEl.style.display = tgCustom.perks ? 'block' : 'none';
  var idxMap = { normal: 1, italic: 2, 'bold-lead': 3 };
  markChip('msgStyleChips', document.querySelector('#msgStyleChips .chip:nth-child(' + (idxMap[tgCustom.msgStyle] || 1) + ')'));
  updateMsgCounter();
}

function setTgGrad(on) {
  tgCustom.grad = !!on;
  lsSet(MOZAI_V33.TG_LS, tgCustom);
  applyTgCustom();
}

function setTgPerks(on) {
  tgCustom.perks = !!on;
  lsSet(MOZAI_V33.TG_LS, tgCustom);
  applyTgCustom();
}

function setMsgStyle(styleName, el) {
  tgCustom.msgStyle = styleName || 'normal';
  lsSet(MOZAI_V33.TG_LS, tgCustom);
  applyTgCustom();
  if (el) markChip('msgStyleChips', el);
}

function updateMsgCounter() {
  var inp = document.getElementById('minp');
  var cEl = document.getElementById('msgCounter');
  if (!inp || !cEl || !tgCustom.perks) return;
  var len = (inp.value || '').length;
  cEl.textContent = len + ' / ' + MOZAI_V28.MAX_TEXT_LEN;
}

function insertSpoilerTemplate() {
  var inp = document.getElementById('minp');
  if (!inp) return;
  inp.value = (inp.value ? inp.value + ' ' : '') + '[||секретный текст||]';
  updateMsgCounter();
  if (cur) {
    inp.focus();
  } else {
    showMozaiToast('Спойлер добавлен', 'Формат [||текст||] раскрывается по нажатию в сообщении.');
  }
}

function openSavedFavorites() {
  var favId = 'notes_' + myKey;
  var favChat = db.find(function(c) { return c.id === favId; });
  if (!favChat) {
    favChat = { id: favId, n: 'Избранное (Заметки)', i: '★', s: 'локальный сейф', u: 0, pin: true, pinMsg: null, m: [] };
    db.unshift(favChat);
    save();
    drawChats();
  }
  openChat(favChat.id);
}

function bookmarkMsgToFavorites(msgId, ev) {
  if (ev) ev.stopPropagation();
  if (!cur || !msgId) return;
  var srcChat = db.find(function(c) { return c.id === cur; });
  var msg = srcChat && srcChat.m.find(function(m) { return m.id === msgId; });
  if (!msg) return;
  var favId = 'notes_' + myKey;
  var favChat = db.find(function(c) { return c.id === favId; });
  if (!favChat) {
    favChat = { id: favId, n: 'Избранное (Заметки)', i: '★', s: 'локальный сейф', u: 0, pin: true, pinMsg: null, m: [] };
    db.unshift(favChat);
  }
  favChat.m.push({
    id: 'fav_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
    t: msg.t || '',
    img: msg.img || '',
    aud: msg.aud || '',
    vid: msg.vid || '',
    ds: msg.ds || 0,
    fileName: msg.fileName || '',
    fileSize: msg.fileSize || 0,
    fileUrl: msg.fileUrl || '',
    fwd: msg.o ? myUser : (msg.sender || srcChat.n),
    o: 1,
    tm: nowTm(),
    ts: Date.now(),
    reacts: {}
  });
  save();
  drawChats();
  showMozaiToast('Сохранено в Избранное', 'Сообщение добавлено в локальный сейф.');
}

var origDrawMsgsV33 = drawMsgs;
drawMsgs = function() {
  origDrawMsgsV33();
  var c = db.find(function(x) { return x.id === cur; });
  if (!c) return;
  var nodes = document.querySelectorAll('#mlist .m[data-mid]');
  nodes.forEach(function(node) {
    var mid = node.getAttribute('data-mid');
    var msg = c.m.find(function(x) { return x.id === mid; });
    if (!msg) return;

    if (tgCustom.perks && msg.t && msg.t.indexOf('[||') !== -1) {
      node.querySelectorAll('childNodes');
      Array.from(node.childNodes).forEach(function(child) {
        if (child.nodeType === 3 && child.textContent && child.textContent.indexOf('[||') !== -1) {
          var parts = child.textContent.split(/(\[\|\|.*?\|\|\])/g);
          var frag = document.createDocumentFragment();
          parts.forEach(function(part) {
            var mSpoil = part.match(/^\[\|\|(.*)\|\|\]$/);
            if (mSpoil) {
              var sp = document.createElement('span');
              sp.className = 'spoiler-chip';
              sp.textContent = '🙈 Спойлер';
              sp.dataset.secret = mSpoil[1];
              sp.onclick = function(e) {
                e.stopPropagation();
                var openNow = !sp.classList.contains('revealed');
                sp.classList.toggle('revealed', openNow);
                sp.textContent = openNow ? sp.dataset.secret : '🙈 Спойлер';
              };
              frag.appendChild(sp);
            } else if (part) {
              frag.appendChild(document.createTextNode(part));
            }
          });
          node.replaceChild(frag, child);
        }
      });
    }

    var qBar = node.querySelector('.quick-reacts');
    if (qBar && !qBar.querySelector('.star-btn')) {
      var star = document.createElement('button');
      star.type = 'button';
      star.className = 'star-btn';
      star.innerHTML = '<svg class="mz-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2.8 14.9 8.7 21.4 9.6 16.7 14.2 17.8 20.7 12 17.6 6.2 20.7 7.3 14.2 2.6 9.6 9.1 8.7 12 2.8"/></svg>';
      star.title = 'В Избранное';
      star.onclick = function(e) { bookmarkMsgToFavorites(mid, e); };
      qBar.appendChild(star);
    }
  });
};

applyTgCustom();


/* ============================================================================
   Mozai P2P v3.5 — Chat Drafts, Quick Phrases Bar & Compact Header
   ============================================================================ */
var MOZAI_V34 = {
  OPT_LS: 'mz_tg34_opts',
  DRAFTS_LS: 'mz_tg34_drafts',
  TPLS_LS: 'mz_tg34_tpls'
};

var DEFAULT_TPLS = ['Ок, принял!', 'Перезвоню через пару минут', 'Напиши, как будешь на месте'];

var tg34Opts = Object.assign({
  drafts: true,
  tplBar: true,
  compactHdr: false
}, lsGet(MOZAI_V34.OPT_LS, {}));

var chatDrafts = lsGet(MOZAI_V34.DRAFTS_LS, {});
var customTpls = lsGet(MOZAI_V34.TPLS_LS, DEFAULT_TPLS.slice());

function renderQuickTemplatesBar() {
  var bar = document.getElementById('quickTplBar');
  if (!bar) return;
  bar.style.display = tg34Opts.tplBar ? 'flex' : 'none';
  if (!tg34Opts.tplBar) return;
  bar.innerHTML = '';
  (Array.isArray(customTpls) && customTpls.length ? customTpls : DEFAULT_TPLS).forEach(function(phrase) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'tpl-pill';
    btn.textContent = phrase;
    btn.onclick = function() { applyQuickTemplate(phrase); };
    bar.appendChild(btn);
  });
  var addBtn = document.createElement('button');
  addBtn.type = 'button';
  addBtn.className = 'tpl-pill';
  addBtn.textContent = '＋ Фраза';
  addBtn.onclick = addCustomTemplatePrompt;
  bar.appendChild(addBtn);
}

function applyQuickTemplate(phrase) {
  var inp = document.getElementById('minp');
  if (!inp) return;
  inp.value = (inp.value ? inp.value + ' ' : '') + phrase;
  saveCurrentDraft();
  updateMsgCounter();
  if (cur) inp.focus();
  else showMozaiToast('Быстрая фраза добавлена', phrase);
}

function addCustomTemplatePrompt() {
  var txt = prompt('Введите быструю фразу (до 60 символов):');
  if (!txt) return;
  var clean = txt.trim().slice(0, 60);
  if (!clean) return;
  if (!Array.isArray(customTpls)) customTpls = DEFAULT_TPLS.slice();
  if (customTpls.indexOf(clean) === -1) {
    customTpls.push(clean);
    lsSet(MOZAI_V34.TPLS_LS, customTpls);
  }
  renderQuickTemplatesBar();
}

function resetQuickTemplates() {
  customTpls = DEFAULT_TPLS.slice();
  lsSet(MOZAI_V34.TPLS_LS, customTpls);
  renderQuickTemplatesBar();
  showMozaiToast('Фразы сброшены', 'Восстановлен список быстрых фраз по умолчанию.');
}

function saveCurrentDraft() {
  if (!tg34Opts.drafts || !cur || editMsgId) return;
  var inp = document.getElementById('minp');
  if (!inp) return;
  var val = inp.value || '';
  if (val.trim()) {
    chatDrafts[cur] = val;
  } else {
    delete chatDrafts[cur];
  }
  lsSet(MOZAI_V34.DRAFTS_LS, chatDrafts);
}

function clearAllDrafts() {
  chatDrafts = {};
  lsSet(MOZAI_V34.DRAFTS_LS, chatDrafts);
  drawChats();
  showMozaiToast('Черновики очищены', 'Все сохранённые черновики удалены.');
}

function setTg34Opt(key, val) {
  tg34Opts[key] = !!val;
  lsSet(MOZAI_V34.OPT_LS, tg34Opts);
  applyTg34Opts();
}

function applyTg34Opts() {
  document.documentElement.classList.toggle('compact-hdr', !!tg34Opts.compactHdr);
  var dSw = document.getElementById('tgDraftsSw');
  var tSw = document.getElementById('tgTplBarSw');
  var cSw = document.getElementById('tgCompactHdrSw');
  if (dSw) dSw.checked = !!tg34Opts.drafts;
  if (tSw) tSw.checked = !!tg34Opts.tplBar;
  if (cSw) cSw.checked = !!tg34Opts.compactHdr;
  renderQuickTemplatesBar();
}

var origOnTypeV34 = onType;
onType = function() {
  origOnTypeV34();
  saveCurrentDraft();
};

var origOpenChatV34 = openChat;
openChat = function(id) {
  origOpenChatV34(id);
  var inp = document.getElementById('minp');
  if (inp) {
    inp.value = (tg34Opts.drafts && chatDrafts[id]) ? chatDrafts[id] : '';
    updateMsgCounter();
  }
};

var origSendV34 = send;
send = async function() {
  var activeChatId = cur;
  await origSendV34();
  if (activeChatId && chatDrafts[activeChatId]) {
    delete chatDrafts[activeChatId];
    lsSet(MOZAI_V34.DRAFTS_LS, chatDrafts);
    drawChats();
  }
};

var origDrawChatsV34 = drawChats;
drawChats = function() {
  origDrawChatsV34();
  if (!tg34Opts.drafts) return;
  var items = document.querySelectorAll('#clist .item');
  var sorted = db.slice().sort(function(a, b) {
    if (!!a.pin !== !!b.pin) return a.pin ? -1 : 1;
    var ta = a.m.length ? (a.m[a.m.length - 1].ts || 0) : 0;
    var tb = b.m.length ? (b.m[b.m.length - 1].ts || 0) : 0;
    return tb - ta;
  });
  var q = (document.getElementById('q') && document.getElementById('q').value || '').toLowerCase();
  var visible = sorted.filter(function(c) {
    var nameMatch = !q || String(c.n || '').toLowerCase().indexOf(q) !== -1;
    var messageMatch = q ? c.m.slice().reverse().find(function(m) {
      var haystack = [m.t, m.sender, m.fwd, m.q && m.q.t, m.fileName].filter(Boolean).join(' ').toLowerCase();
      return haystack.indexOf(q) !== -1;
    }) : null;
    if (!nameMatch && !messageMatch) return false;
    var isGroup = (c.id === 'global_lobby' || c.id.indexOf('room_') === 0);
    if (curTab.indexOf('f_') === 0) {
      var fo = folders.find(function(x) { return 'f_' + x.id === curTab; });
      if (!fo || fo.chats.indexOf(c.id) === -1) return false;
    }
    if (curTab === 'dm' && isGroup) return false;
    if (curTab === 'group' && !isGroup) return false;
    if (curTab === 'unread' && !(c.u > 0)) return false;
    return true;
  });

  items.forEach(function(itemEl, idx) {
    var c = visible[idx];
    if (!c || !chatDrafts[c.id] || !chatDrafts[c.id].trim()) return;
    var prev = itemEl.querySelector('.prev');
    if (prev) {
      prev.classList.add('draft-badge');
      prev.textContent = 'Черновик: ' + chatDrafts[c.id].trim();
    }
  });
};

applyTg34Opts();
drawChats();


/* ============================================================================
   Mozai P2P v3.5 — Circle Playback Polish, Circle Customizer & iOS Motion
   ============================================================================ */
var MOZAI_V35 = {
  OPT_LS: 'mz_v35_circle_ios'
};

var v35Opts = Object.assign({
  iosPolish: true,
  mirror: true,
  circleSize: 200,
  circleRing: 'accent'
}, lsGet(MOZAI_V35.OPT_LS, {}));

function applyV35CircleAndIos() {
  document.documentElement.classList.toggle('ios-polish', !!v35Opts.iosPolish);
  var sz = Number(v35Opts.circleSize) || 200;
  document.documentElement.style.setProperty('--circle-size', sz + 'px');
  var ringColor = (v35Opts.circleRing && v35Opts.circleRing !== 'accent')
    ? v35Opts.circleRing
    : (ui.acc || '#00e5ff');
  document.documentElement.style.setProperty('--circle-ring', ringColor);

  var prev = $('circPrev');
  if (prev) prev.classList.toggle('mirrored', !!v35Opts.mirror);

  var swIos = $('iosPolishSw');
  var swMir = $('circMirrorSw');
  var szLbl = $('circSizeVal');
  if (swIos) swIos.checked = !!v35Opts.iosPolish;
  if (swMir) swMir.checked = !!v35Opts.mirror;
  if (szLbl) szLbl.textContent = sz + 'px';

  var szChips = document.querySelectorAll('#circSizeChips .chip');
  var szIdx = sz <= 170 ? 0 : (sz >= 225 ? 2 : 1);
  szChips.forEach(function(c, i) { c.classList.toggle('act', i === szIdx); });

  var ringChips = document.querySelectorAll('#circRingChips .chip');
  var ringMap = { accent: 0, '#34d399': 1, '#f472b6': 2, '#fbbf24': 3 };
  var rIdx = Object.prototype.hasOwnProperty.call(ringMap, v35Opts.circleRing) ? ringMap[v35Opts.circleRing] : 0;
  ringChips.forEach(function(c, i) { c.classList.toggle('act', i === rIdx); });
}

function setCircleOpt(key, val) {
  v35Opts[key] = !!val;
  lsSet(MOZAI_V35.OPT_LS, v35Opts);
  applyV35CircleAndIos();
}

function setCircleSize(px, el) {
  v35Opts.circleSize = Number(px) || 200;
  lsSet(MOZAI_V35.OPT_LS, v35Opts);
  applyV35CircleAndIos();
  if (el) markChip('circSizeChips', el);
}

function setCircleRing(colorVal, el) {
  v35Opts.circleRing = colorVal || 'accent';
  lsSet(MOZAI_V35.OPT_LS, v35Opts);
  applyV35CircleAndIos();
  if (el) markChip('circRingChips', el);
}

function toggleCircleMirror() {
  v35Opts.mirror = !v35Opts.mirror;
  lsSet(MOZAI_V35.OPT_LS, v35Opts);
  applyV35CircleAndIos();
}

circTap = function(v) {
  if (!v) return;
  if (v.paused) v.play().catch(function() {});
  v.muted = !v.muted;
  if (!v.muted) {
    v.currentTime = 0;
    v.volume = 1;
    v.play().catch(function() {});
  }
  var wrap = v.closest('.m-circle-wrap');
  var badge = wrap && wrap.querySelector('.circle-badge');
  if (badge) {
    var dur = v.dataset.ds ? fmtDur(Number(v.dataset.ds)) : '';
    badge.textContent = (!v.muted ? '🔊 ' : '🔇 ') + dur;
  }
};

var origMediaHtmlV35 = mediaHtml;
mediaHtml = function(m) {
  var vidSafe = safeData(m && m.vid, 'video');
  if (vidSafe) {
    var ds = Math.min(999, Number(m && m.ds) || 0);
    var mirCls = (m && m.o && v35Opts.mirror) ? ' mirrored' : '';
    return '<div class="m-circle-wrap" onclick="event.stopPropagation()">' +
      '<video class="m-circle' + mirCls + '" data-ds="' + ds + '" src="' + vidSafe + '" playsinline loop muted autoplay onclick="event.stopPropagation();circTap(this)"></video>' +
      '<span class="circle-badge">🔇 ' + fmtDur(ds) + '</span>' +
      '</div>';
  }
  return origMediaHtmlV35(m);
};

applyV35CircleAndIos();


/* ============================================================================
   Mozai P2P v3.7 Full App — Contacts (@username, QR, Link, Alias, Safety #),
   Dedicated Profile Screen (#s5), Settings Screen (#s3) & 4-Tab Bottom Nav
   ============================================================================ */
var MZ37_CONTACTS_KEY = 'mz_v37_contacts';
var MZ37_BIO_KEY = 'mz_v37_profile_bio';
var activePrimaryTab = 'chats';
var contactScanStream = null;
var contactScanTimer = null;

function loadMozaiContacts() {
  var raw = lsGet(MZ37_CONTACTS_KEY, null);
  if (Array.isArray(raw)) return raw;
  var seeded = [];
  if (Array.isArray(typeof db !== 'undefined' ? db : null)) {
    db.forEach(function(c) {
      if (c && c.id && c.id !== 'global_lobby' && String(c.id).indexOf('notes_') !== 0 && String(c.id).indexOf('room_') !== 0) {
        var h = String(c.id).trim();
        if (h && h[0] !== '@' && /^[a-z0-9_]{3,24}$/i.test(h)) h = '@' + h.toLowerCase();
        seeded.push({
          id: 'c_' + normalizeUser(h || c.id) + '_' + c.id.slice(-4),
          handle: h || c.id,
          alias: c.n || h || c.id,
          note: '',
          pubKey: '',
          fingerprint: '',
          addedAt: Date.now()
        });
      }
    });
  }
  lsSet(MZ37_CONTACTS_KEY, seeded);
  return seeded;
}

var mozaiContacts = loadMozaiContacts();

function saveMozaiContacts() {
  lsSet(MZ37_CONTACTS_KEY, mozaiContacts);
}

function parseContactInput(rawInput) {
  var raw = String(rawInput || '').trim();
  if (!raw) return null;
  var m = raw.match(/[?&]add=([^&]+)/) || raw.match(/add=([^&]+)/);
  var val = raw;
  if (m) {
    try { val = decodeURIComponent(m[1]); } catch (e) { val = m[1]; }
  }
  val = val.trim();
  if (!val) return null;
  if (/^[a-z0-9_]{3,24}$/i.test(val)) val = '@' + val.toLowerCase();
  if (val[0] === '@') {
    val = '@' + normalizeUser(val);
    if (!validUser(val)) return { error: 'Некорректный @username (3–24 символа: латиница, цифры, _).' };
  } else if (val.length > 80) {
    return { error: 'Слишком длинный идентификатор контакта.' };
  }
  return { handle: val };
}

async function computeSafetyNumberForHandle(handle) {
  try {
    var norm = normalizeUser(handle);
    var peerData = (typeof gun !== 'undefined' && gun && norm) ? await gunOnce('shifr_users/' + norm) : null;
    var parts = [
      String(typeof myKey !== 'undefined' ? myKey : ''),
      String(typeof myUser !== 'undefined' ? myUser : ''),
      String(handle || ''),
      peerData && peerData.key ? String(peerData.key) : '',
      peerData && peerData.pub ? JSON.stringify(peerData.pub) : ''
    ];
    var enc = new TextEncoder().encode(parts.join('|'));
    if (crypto && crypto.subtle && crypto.subtle.digest) {
      var hashBuf = await crypto.subtle.digest('SHA-256', enc);
      var bytes = Array.from(new Uint8Array(hashBuf));
      var hex = bytes.slice(0, 12).map(function(b) { return b.toString(16).padStart(2, '0').toUpperCase(); }).join('');
      var groups = [];
      for (var i = 0; i < hex.length; i += 4) groups.push(hex.slice(i, i + 4));
      return {
        fingerprint: groups.join('-'),
        peerKey: (peerData && peerData.key) ? String(peerData.key) : 'Ожидает публикации ключа в P2P'
      };
    }
  } catch (e) {}
  return {
    fingerprint: 'P2P-' + normalizeUser(handle).toUpperCase().slice(0, 8) + '-ECDH256',
    peerKey: 'Локальный идентификатор'
  };
}

async function refreshContactFingerprints() {
  var changed = false;
  for (var i = 0; i < mozaiContacts.length; i++) {
    var ct = mozaiContacts[i];
    if (!ct.fingerprint) {
      var info = await computeSafetyNumberForHandle(ct.handle);
      ct.fingerprint = info.fingerprint;
      ct.pubKey = info.peerKey;
      changed = true;
    }
  }
  if (changed) {
    saveMozaiContacts();
    if (activePrimaryTab === 'contacts') drawContacts();
  }
}

async function upsertContactEntry(handle, alias, note) {
  var parsed = parseContactInput(handle);
  if (!parsed || parsed.error) {
    alert((parsed && parsed.error) || 'Укажите @username или ссылку-приглашение.');
    return null;
  }
  var cleanHandle = parsed.handle;
  var cleanAlias = String(alias || '').trim() || cleanHandle;
  var cleanNote = String(note || '').trim();
  var info = await computeSafetyNumberForHandle(cleanHandle);

  var existing = mozaiContacts.find(function(x) {
    return normalizeUser(x.handle) === normalizeUser(cleanHandle) || x.handle === cleanHandle;
  });

  if (existing) {
    existing.handle = cleanHandle;
    existing.alias = cleanAlias;
    existing.note = cleanNote;
    existing.fingerprint = info.fingerprint;
    existing.pubKey = info.peerKey;
  } else {
    existing = {
      id: 'ct_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      handle: cleanHandle,
      alias: cleanAlias,
      note: cleanNote,
      pubKey: info.peerKey,
      fingerprint: info.fingerprint,
      addedAt: Date.now()
    };
    mozaiContacts.unshift(existing);
  }
  saveMozaiContacts();
  return existing;
}

function openContactModal(editId) {
  var modal = $('contactModal');
  if (!modal) return;
  $('contactEditId').value = '';
  $('contactHandleInp').value = '';
  $('contactAliasInp').value = '';
  $('contactNoteInp').value = '';
  $('contactModalTitle').textContent = 'Добавить контакт P2P';

  if (editId) {
    var found = mozaiContacts.find(function(x) { return x.id === editId; });
    if (found) {
      $('contactEditId').value = found.id;
      $('contactHandleInp').value = found.handle;
      $('contactAliasInp').value = found.alias || '';
      $('contactNoteInp').value = found.note || '';
      $('contactModalTitle').textContent = 'Изменить контакт';
    }
  }
  modal.classList.add('open');
  setTimeout(function() {
    var inp = $('contactHandleInp');
    if (inp) inp.focus();
  }, 60);
}

function closeContactModal() {
  var modal = $('contactModal');
  if (modal) modal.classList.remove('open');
}

async function saveContactFromModal() {
  var editId = $('contactEditId') ? $('contactEditId').value : '';
  var rawHandle = $('contactHandleInp') ? $('contactHandleInp').value : '';
  var alias = $('contactAliasInp') ? $('contactAliasInp').value : '';
  var note = $('contactNoteInp') ? $('contactNoteInp').value : '';

  var parsed = parseContactInput(rawHandle);
  if (!parsed || parsed.error) {
    alert((parsed && parsed.error) || 'Введите @username или ссылку.');
    return;
  }

  if (editId) {
    var item = mozaiContacts.find(function(x) { return x.id === editId; });
    if (item) {
      var info = await computeSafetyNumberForHandle(parsed.handle);
      item.handle = parsed.handle;
      item.alias = String(alias || '').trim() || parsed.handle;
      item.note = String(note || '').trim();
      item.fingerprint = info.fingerprint;
      item.pubKey = info.peerKey;
      saveMozaiContacts();
      closeContactModal();
      drawContacts();
      if (typeof showMozaiToast === 'function') showMozaiToast('Контакт обновлён', item.alias + ' (' + item.handle + ')');
      return;
    }
  }

  var saved = await upsertContactEntry(parsed.handle, alias, note);
  if (!saved) return;
  closeContactModal();
  drawContacts();
  if (typeof showMozaiToast === 'function') showMozaiToast('Контакт добавлен', saved.alias + ' · Safety # готов');
}

function deleteContactById(id) {
  mozaiContacts = mozaiContacts.filter(function(x) { return x.id !== id; });
  saveMozaiContacts();
  drawContacts();
  if (typeof showMozaiToast === 'function') showMozaiToast('Контакт удалён', 'Запись убрана из адресной книги');
}

function openChatWithContact(contactId) {
  var ct = mozaiContacts.find(function(x) { return x.id === contactId; });
  if (!ct) return;
  var targetHandle = ct.handle;
  var exist = db.find(function(x) {
    return normalizeUser(x.id) === normalizeUser(targetHandle) || x.id === targetHandle;
  });
  if (exist) {
    if (ct.alias && ct.alias !== targetHandle) exist.n = ct.alias;
    save();
    drawChats();
    openChat(exist.id);
    return;
  }
  var label = ct.alias || targetHandle;
  db.unshift({
    id: targetHandle,
    n: label,
    i: String(label).replace('@', '').slice(0, 2).toUpperCase() || 'P2',
    s: '🔒 E2E P2P канал',
    u: 0,
    pin: false,
    pinMsg: null,
    m: []
  });
  save();
  drawChats();
  openChat(targetHandle);
}

function callContactById(contactId, isVideo) {
  var ct = mozaiContacts.find(function(x) { return x.id === contactId; });
  if (!ct) return;
  var exist = db.find(function(x) {
    return normalizeUser(x.id) === normalizeUser(ct.handle) || x.id === ct.handle;
  });
  if (!exist) {
    var label = ct.alias || ct.handle;
    exist = {
      id: ct.handle,
      n: label,
      i: String(label).replace('@', '').slice(0, 2).toUpperCase() || 'P2',
      s: '🔒 E2E P2P канал',
      u: 0,
      pin: false,
      pinMsg: null,
      m: []
    };
    db.unshift(exist);
    save();
    drawChats();
  }
  cur = exist.id;
  if (typeof startCall === 'function') {
    startCall(!!isVideo);
  }
}

function inspectContactSafety(contactId, ev) {
  if (ev && ev.stopPropagation) ev.stopPropagation();
  var ct = mozaiContacts.find(function(x) { return x.id === contactId; });
  if (!ct) return;
  var targetId = ct.handle;
  var exist = db.find(function(x) {
    return normalizeUser(x.id) === normalizeUser(targetId) || x.id === targetId;
  });
  if (!exist) {
    exist = {
      id: targetId,
      n: ct.alias || targetId,
      i: String(ct.alias || targetId).replace('@', '').slice(0, 2).toUpperCase() || 'P2',
      s: '🔒 E2E P2P канал',
      u: 0,
      pin: false,
      pinMsg: null,
      m: []
    };
    db.unshift(exist);
    save();
  }
  if (typeof openSecVerifyModal === 'function') {
    openSecVerifyModal(exist.id, ev);
  }
}

function drawContacts() {
  var listEl = $('contactsList');
  var tagEl = $('contactsCountTag');
  var clrBtn = $('clearContactSearchBtn');
  if (!listEl) return;

  var q = ($('contactSearchInp') && $('contactSearchInp').value || '').trim().toLowerCase();
  if (clrBtn) clrBtn.style.display = q ? 'flex' : 'none';

  var filtered = mozaiContacts.filter(function(ct) {
    if (!q) return true;
    var hay = [ct.alias, ct.handle, ct.note, ct.fingerprint, ct.pubKey].filter(Boolean).join(' ').toLowerCase();
    return hay.indexOf(q) !== -1;
  });

  if (tagEl) tagEl.textContent = String(filtered.length);

  if (!filtered.length) {
    listEl.innerHTML = '<div class="mz37-empty">' +
      (q ? 'По вашему запросу контакты не найдены.' : 'Список контактов P2P пуст. Добавьте собеседника по @username, ссылке или QR-коду.') +
      '</div>';
    return;
  }

  listEl.innerHTML = '';
  filtered.forEach(function(ct) {
    var card = document.createElement('div');
    card.className = 'mz37-contact-card';
    var badgeText = String(ct.alias || ct.handle || 'P2').replace('@', '').slice(0, 2).toUpperCase();
    var isVer = !!(typeof verifiedPeers !== 'undefined' && verifiedPeers && (verifiedPeers[ct.handle] || verifiedPeers[normalizeUser(ct.handle)]));
    card.innerHTML =
      '<div class="ava">' + esc(badgeText) + '</div>' +
      '<div class="mz37-contact-meta">' +
        '<div class="mz37-contact-title">' + esc(ct.alias || ct.handle) + (isVer ? ' 🛡️✓' : '') + '</div>' +
        '<div class="mz37-contact-sub">' + esc(ct.handle) + (ct.note ? ' · ' + esc(ct.note) : '') + '</div>' +
        '<div class="mz37-contact-fp">Safety #: ' + esc(ct.fingerprint || 'Вычисляется…') + '</div>' +
      '</div>' +
      '<div class="mz37-contact-btns">' +
        '<button type="button" class="mz37-c-btn ok" onclick="openChatWithContact(\'' + esc(ct.id) + '\')">💬 Чат</button>' +
        '<button type="button" class="mz37-c-btn" onclick="callContactById(\'' + esc(ct.id) + '\', false)">📞 Звонок</button>' +
        '<button type="button" class="mz37-c-btn" onclick="inspectContactSafety(\'' + esc(ct.id) + '\', event)">🛡️ Ключ</button>' +
        '<button type="button" class="mz37-c-btn" onclick="openContactModal(\'' + esc(ct.id) + '\')">✎ Имя</button>' +
        '<button type="button" class="mz37-c-btn del" onclick="deleteContactById(\'' + esc(ct.id) + '\')">✕</button>' +
      '</div>';
    listEl.appendChild(card);
  });
}

function clearContactSearch() {
  var inp = $('contactSearchInp');
  if (inp) inp.value = '';
  drawContacts();
}

function startContactScan() {
  var box = $('contactScanBox');
  var vid = $('contactScanVid');
  if (!box || !vid) return;
  box.style.display = 'block';
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    alert('Камера недоступна в этом браузере. Используйте ввод @username или «QR из фото».');
    return;
  }
  stopContactScan();
  box.style.display = 'block';
  navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }).then(function(stream) {
    contactScanStream = stream;
    vid.srcObject = stream;
    vid.play();
    if ('BarcodeDetector' in window) {
      var det = new BarcodeDetector({ formats: ['qr_code'] });
      contactScanTimer = setInterval(function() {
        det.detect(vid).then(async function(codes) {
          if (codes && codes.length && codes[0].rawValue) {
            var raw = codes[0].rawValue;
            stopContactScan();
            var saved = await upsertContactEntry(raw, '', 'Добавлено через QR-сканер');
            if (saved) {
              drawContacts();
              if (typeof showMozaiToast === 'function') showMozaiToast('Контакт по QR', saved.handle);
            }
          }
        }).catch(function() {});
      }, 400);
    }
  }).catch(function() {
    alert('Нет доступа к камере. Вы можете добавить контакт по @username или загрузить фото QR.');
  });
}

function stopContactScan() {
  if (contactScanTimer) { clearInterval(contactScanTimer); contactScanTimer = null; }
  if (contactScanStream) { contactScanStream.getTracks().forEach(function(t) { t.stop(); }); contactScanStream = null; }
  var box = $('contactScanBox');
  if (box) box.style.display = 'none';
}

function decodeContactQrFile(input) {
  if (!input || !input.files || !input.files[0]) return;
  var file = input.files[0];
  var reader = new FileReader();
  reader.onload = function() {
    var img = new Image();
    img.onload = async function() {
      if ('BarcodeDetector' in window) {
        try {
          var det = new BarcodeDetector({ formats: ['qr_code'] });
          var codes = await det.detect(img);
          if (codes && codes.length && codes[0].rawValue) {
            var saved = await upsertContactEntry(codes[0].rawValue, '', 'Добавлено из QR-изображения');
            if (saved) drawContacts();
            input.value = '';
            return;
          }
        } catch (e) {}
      }
      var manual = prompt('Не удалось автоматически распознать QR. Вставьте @username или ссылку контакта:');
      if (manual) {
        var saved2 = await upsertContactEntry(manual, '', 'Добавлено по ссылке');
        if (saved2) drawContacts();
      }
      input.value = '';
    };
    img.src = reader.result;
  };
  reader.readAsDataURL(file);
}

var origCreateChatV37 = typeof createChat === 'function' ? createChat : null;
if (origCreateChatV37) {
  createChat = function(preset) {
    var raw = (preset || ($('newName') && $('newName').value) || '').trim();
    var parsed = parseContactInput(raw);
    if (parsed && !parsed.error) {
      upsertContactEntry(parsed.handle, '', '').then(function() {
        drawContacts();
      });
    }
    return origCreateChatV37.apply(this, arguments);
  };
}

function getProfileBio() {
  try {
    return localStorage.getItem(MZ37_BIO_KEY) || 'Автономный P2P узел · Mozai v3.7 (без номера телефона)';
  } catch (e) {
    return 'Автономный P2P узел · Mozai v3.7';
  }
}

function saveProfileBio(val) {
  try { localStorage.setItem(MZ37_BIO_KEY, String(val || '')); } catch (e) {}
  syncProfileScreens();
}

function syncProfileNameFromS5(val) {
  var inp3 = $('displayNameInp');
  if (inp3 && inp3.value !== val) {
    inp3.value = val;
    inp3.dispatchEvent(new Event('input', { bubbles: true }));
  }
  syncProfileScreens();
}

function saveProfileHandleFromS5() {
  var inp5 = $('s5UserInp');
  var inp3 = $('unameInp');
  if (inp5 && inp3) {
    inp3.value = inp5.value;
    if (typeof saveUser === 'function') {
      saveUser(null);
    }
  }
  syncProfileScreens();
}

function syncProfileScreens() {
  var nameVal = ($('displayNameInp') && $('displayNameInp').value.trim()) || myUser;
  var bioVal = getProfileBio();
  var s5Name = $('s5DisplayName');
  var s5Handle = $('s5HandleLine');
  var s5NameInp = $('s5NameInp');
  var s5UserInp = $('s5UserInp');
  var s5BioInp = $('s5BioInp');
  var s5Key = $('s5KeyTag');
  var s5Ava = $('s5AvaPreview');
  var srcAva = $('profileAvaPreview');

  if (s5Name) s5Name.textContent = nameVal;
  if (s5Handle) s5Handle.textContent = myUser + (bioVal ? ' · ' + bioVal : '');
  if (s5NameInp && document.activeElement !== s5NameInp) s5NameInp.value = ($('displayNameInp') && $('displayNameInp').value) || '';
  if (s5UserInp && document.activeElement !== s5UserInp) s5UserInp.value = myUser;
  if (s5BioInp && document.activeElement !== s5BioInp) s5BioInp.value = bioVal;
  if (s5Key) s5Key.textContent = myKey;
  if (s5Ava && srcAva) s5Ava.innerHTML = srcAva.innerHTML;

  var fpEl = $('s5MyFingerprint');
  if (fpEl) {
    var rawFp = [myKey, myUser, JSON.stringify(identityPublicJwk || {})].join(':');
    if (crypto && crypto.subtle && crypto.subtle.digest) {
      crypto.subtle.digest('SHA-256', new TextEncoder().encode(rawFp)).then(function(buf) {
        var hex = Array.from(new Uint8Array(buf)).slice(0, 12).map(function(b) {
          return b.toString(16).padStart(2, '0').toUpperCase();
        }).join('');
        var parts = [];
        for (var i = 0; i < hex.length; i += 4) parts.push(hex.slice(i, i + 4));
        fpEl.textContent = parts.join('-');
      }).catch(function() {
        fpEl.textContent = myKey + ' · ' + myUser;
      });
    } else {
      fpEl.textContent = myKey + ' · ' + myUser;
    }
  }
}

function updateBottomNavUi(tabKey) {
  activePrimaryTab = tabKey;
  document.querySelectorAll('.mz37-bnav').forEach(function(navEl) {
    navEl.querySelectorAll('.mz37-bnav-btn').forEach(function(btn) {
      btn.classList.toggle('act', btn.getAttribute('data-tab') === tabKey);
    });
  });
}

function switchPrimaryTab(tabKey) {
  stopContactScan();
  if (typeof stopScan === 'function') stopScan();

  // Close open chat room s2 if switching primary tabs
  var s2 = $('s2');
  if (s2 && !s2.classList.contains('hid-r')) {
    s2.classList.add('hid-r');
    if (typeof cancelReply === 'function') cancelReply();
  }

  var s1 = $('s1');
  var s3 = $('s3');
  var s4 = $('s4');
  var s5 = $('s5');

  if (tabKey === 'chats') {
    if (s1) { s1.classList.remove('hid-l'); s1.classList.remove('hid-r'); }
    if (s3) s3.classList.add('hid-r');
    if (s4) s4.classList.add('hid-r');
    if (s5) s5.classList.add('hid-r');
    drawChats();
  } else if (tabKey === 'contacts') {
    if (s1) s1.classList.add('hid-l');
    if (s3) s3.classList.add('hid-r');
    if (s4) { s4.classList.remove('hid-r'); s4.classList.remove('hid-l'); }
    if (s5) s5.classList.add('hid-r');
    drawContacts();
    refreshContactFingerprints();
  } else if (tabKey === 'settings') {
    if (s1) s1.classList.add('hid-l');
    if (s3) { s3.classList.remove('hid-r'); s3.classList.remove('hid-l'); }
    if (s4) s4.classList.add('hid-r');
    if (s5) s5.classList.add('hid-r');
    syncProfileScreens();
  } else if (tabKey === 'profile') {
    if (s1) s1.classList.add('hid-l');
    if (s3) s3.classList.add('hid-r');
    if (s4) s4.classList.add('hid-r');
    if (s5) { s5.classList.remove('hid-r'); s5.classList.remove('hid-l'); }
    syncProfileScreens();
  }

  updateBottomNavUi(tabKey);
}

// Mark screen containers that have bottom navigation
['s1', 's3', 's4', 's5'].forEach(function(id) {
  var el = $(id);
  if (el) el.classList.add('has-bnav');
});

var dnInp = $('displayNameInp');
if (dnInp) dnInp.addEventListener('input', syncProfileScreens);

setTimeout(function() {
  drawContacts();
  syncProfileScreens();
  refreshContactFingerprints();
}, 120);

/* Mosi P2P 3.9 — Быстрый поиск по @username и гарантированная отложенная доставка */
(function () {
  'use strict';

  var lookupTimer = null;
  var foundPeerCache = Object.create(null);

  window.mosiOpenByHandle = function (rawHandle) {
    var h = String(rawHandle || '').trim();
    if (!h) return;
    if (h[0] !== '@') h = '@' + h.replace(/^@+/, '');
    if (typeof validUser === 'function' && !validUser(h)) {
      if (typeof showMozaiToast === 'function') {
        showMozaiToast('Юзернейм', 'Введите @username (3–24 символа: латиница, цифры, _)');
      }
      return;
    }
    if (typeof createChat === 'function') {
      createChat(h);
    }
    var qEl = document.getElementById('q');
    if (qEl) {
      qEl.value = '';
      if (typeof drawChats === 'function') drawChats();
    }
  };

  async function renderUsernameLookup(rawQuery) {
    var box = document.getElementById('mosiLookupBox');
    if (!box) return;
    var q = String(rawQuery || '').trim();
    if (!q || q[0] !== '@') {
      box.innerHTML = '';
      return;
    }
    var normName = q.toLowerCase();
    var peer = foundPeerCache[normName] || null;
    if (!peer && typeof gun !== 'undefined' && gun && !gun.__stub && typeof gunOnce === 'function' && typeof normalizeUser === 'function') {
      try {
        var rec = await gunOnce('shifr_users/' + normalizeUser(q));
        if (rec && rec.user) {
          peer = rec;
          foundPeerCache[normName] = rec;
        }
      } catch (e) {}
    }
    var badge = peer ? 'Найден в сети • нажмите, чтобы открыть чат' : 'Нажмите, чтобы открыть чат и отправить (доставка пойдёт при связи)';
    box.innerHTML =
      '<div class="item" style="border:1px solid var(--acc);border-radius:14px;padding:10px 12px;cursor:pointer" onclick="mosiOpenByHandle(\'' +
      esc(q) +
      '\')">' +
      '<div class="ava">' + esc(q.replace('@', '').slice(0, 2).toUpperCase() || 'ID') + '</div>' +
      '<div class="meta-col" style="flex:1;min-width:0">' +
      '<div class="name">' + esc(q) + '</div>' +
      '<div class="sub">' + esc(badge) + '</div>' +
      '</div></div>';
  }

  var origDrawChats = window.drawChats;
  if (typeof origDrawChats === 'function') {
    window.drawChats = function () {
      origDrawChats();
      var qEl = document.getElementById('q');
      var val = qEl ? qEl.value : '';
      clearTimeout(lookupTimer);
      lookupTimer = setTimeout(function () {
        renderUsernameLookup(val);
      }, 120);
    };
  }

  setInterval(function () {
    if (typeof flushOutbox === 'function' && typeof outboxQueue !== 'undefined' && outboxQueue.length) {
      flushOutbox();
    }
  }, 5000);
})();
