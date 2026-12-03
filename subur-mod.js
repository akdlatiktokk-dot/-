/* Mosi P2P 3.9 — Subur Mod v3: Стартовое окно, сброс кэша и категории настроек */
(function () {
  'use strict';

  var ONBOARD_KEY = 'mosi_39_subur_onboarded_v3';

  function injectSuburStyles() {
    if (document.getElementById('mosiSuburModCssV3')) return;
    var st = document.createElement('style');
    st.id = 'mosiSuburModCssV3';
    st.textContent = [
      '.subur-cat-card{border:1px solid rgba(56,189,248,.32);border-radius:16px;padding:12px 14px;margin-bottom:10px;background:rgba(15,23,42,.88);}',
      '.subur-cat-head{display:flex;align-items:center;justify-content:space-between;cursor:pointer;user-select:none;gap:10px;}',
      '.subur-cat-title{font-weight:700;font-size:14px;color:#f8fafc;display:flex;align-items:center;gap:8px;flex-wrap:wrap;}',
      '.subur-cat-sub{font-size:12px;color:#94a3b8;margin-top:3px;}',
      '.subur-cat-chevron{font-size:12px;color:#38bdf8;transition:transform .2s ease;}',
      '.subur-cat-card.collapsed .subur-cat-chevron{transform:rotate(-90deg);}',
      '.subur-cat-body{margin-top:10px;padding-top:10px;border-top:1px solid rgba(148,163,184,.15);display:block;}',
      '.subur-cat-card.collapsed .subur-cat-body{display:none;}',
      '.subur-pill-badge{font-size:11px;padding:2px 8px;border-radius:999px;background:rgba(56,189,248,.18);color:#7dd3fc;font-weight:700;}',
      '#hybSaveBtn{background:#0284c7 !important;color:#ffffff !important;font-weight:700 !important;border:1px solid #38bdf8 !important;opacity:1 !important;}'
    ].join('');
    document.head.appendChild(st);
  }

  async function forceHardRefreshCache() {
    try {
      if ('caches' in window) {
        var keys = await caches.keys();
        await Promise.all(keys.map(function (k) { return caches.delete(k); }));
      }
      if ('serviceWorker' in navigator) {
        var regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map(function (r) { return r.unregister(); }));
      }
    } catch (e) {}
    var url = new URL(location.href);
    url.searchParams.set('v39', String(Date.now()));
    location.replace(url.toString());
  }

  window.suburForceRefresh = forceHardRefreshCache;

  function openSuburWelcome() {
    var m = document.getElementById('suburWelcomeModal');
    var inp = document.getElementById('suburStartUserInp');
    if (inp && typeof myUser !== 'undefined' && myUser) {
      inp.value = myUser;
    }
    if (m) m.classList.add('open');
  }

  window.suburApplyQuickUsername = function () {
    var inp = document.getElementById('suburStartUserInp');
    if (!inp) return;
    var val = inp.value.trim();
    if (!val) return;
    if (val[0] !== '@') val = '@' + val.replace(/^@+/, '');
    inp.value = val;
    var mainInp = document.getElementById('s5UserInp') || document.getElementById('unameInp');
    if (mainInp) mainInp.value = val;
    if (typeof saveUser === 'function') {
      saveUser();
    } else if (typeof showMozaiToast === 'function') {
      showMozaiToast('Профиль', 'Юзернейм сохранён: ' + val);
    }
  };

  window.suburCompleteOnboarding = function () {
    localStorage.setItem(ONBOARD_KEY, '1');
    var m = document.getElementById('suburWelcomeModal');
    if (m) m.classList.remove('open');
  };

  function organizeSettingsLikeTelegram() {
    var s3 = document.getElementById('s3');
    var relayEl = document.getElementById('relayList');
    if (!s3 || !relayEl) return;
    var settingsScroll = s3.querySelector('.scroll');
    if (!settingsScroll || settingsScroll.getAttribute('data-subur-organized') === '1') return;

    var blocks = Array.from(settingsScroll.children).filter(function (el) {
      return el.classList && (el.classList.contains('sec') || el.classList.contains('box') || el.id === 'mzHybridSettingsBox');
    });
    if (!blocks.length) return;

    var wrapper = document.createElement('div');
    wrapper.id = 'suburTelegramSettingsTree';

    var guideCard = document.createElement('div');
    guideCard.className = 'subur-cat-card';
    guideCard.innerHTML =
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">' +
      '<div><div class="subur-cat-title">🚀 Гид новичка Subur Mod <span class="subur-pill-badge">v3.9</span></div>' +
      '<div class="subur-cat-sub">Стартовое окно, @юзернейм и офлайн-раздача</div></div>' +
      '<div style="display:flex;gap:6px">' +
      '<button type="button" class="m-btn ok" id="suburReopenGuideBtn">Гид</button>' +
      '<button type="button" class="m-btn" id="suburHardResetBtn">Обновить кэш</button>' +
      '</div></div>';
    wrapper.appendChild(guideCard);

    function createCategory(title, subtitle, badgeText, childNodes, startCollapsed) {
      var card = document.createElement('div');
      card.className = 'subur-cat-card' + (startCollapsed ? ' collapsed' : '');

      var head = document.createElement('div');
      head.className = 'subur-cat-head';
      head.innerHTML =
        '<div>' +
        '<div class="subur-cat-title">' + title + (badgeText ? ' <span class="subur-pill-badge">' + badgeText + '</span>' : '') + '</div>' +
        '<div class="subur-cat-sub">' + subtitle + '</div>' +
        '</div>' +
        '<div class="subur-cat-chevron">▼</div>';

      var body = document.createElement('div');
      body.className = 'subur-cat-body';
      childNodes.forEach(function (n) {
        if (n) body.appendChild(n);
      });

      head.onclick = function () {
        card.classList.toggle('collapsed');
      };

      card.appendChild(head);
      card.appendChild(body);
      return card;
    }

    var netNodes = [];
    var otherNodes = [];
    blocks.forEach(function (b) {
      var txt = (b.textContent || '').toLowerCase();
      if (b.id === 'mzHybridSettingsBox' || txt.indexOf('реле') !== -1 || txt.indexOf('гибридный транспорт') !== -1 || txt.indexOf('stun') !== -1) {
        netNodes.push(b);
      } else {
        otherNodes.push(b);
      }
    });

    if (netNodes.length) {
      wrapper.appendChild(createCategory(
        '🌐 Связь, P2P-реле и сеть',
        'Офлайн-очередь, реле и необязательный WebSocket/STUN/TURN',
        'Сеть',
        netNodes,
        false
      ));
    }

    if (otherNodes.length) {
      wrapper.appendChild(createCategory(
        '⚙️ Интерфейс, безопасность и данные',
        'Оформление, ключи шифрования, резервные копии и память',
        'Система',
        otherNodes,
        true
      ));
    }

    settingsScroll.innerHTML = '';
    settingsScroll.appendChild(wrapper);
    settingsScroll.setAttribute('data-subur-organized', '1');

    var reopenBtn = document.getElementById('suburReopenGuideBtn');
    if (reopenBtn) reopenBtn.onclick = openSuburWelcome;

    var resetBtn = document.getElementById('suburHardResetBtn');
    if (resetBtn) resetBtn.onclick = forceHardRefreshCache;
  }

  var origSwitchTab = window.switchPrimaryTab;
  if (typeof origSwitchTab === 'function') {
    window.switchPrimaryTab = function (tabKey) {
      origSwitchTab(tabKey);
      if (tabKey === 'settings') {
        setTimeout(organizeSettingsLikeTelegram, 60);
      }
    };
  }

  function bootSubur() {
    injectSuburStyles();
    setTimeout(organizeSettingsLikeTelegram, 250);
    setTimeout(organizeSettingsLikeTelegram, 900);
    setTimeout(organizeSettingsLikeTelegram, 1800);

    if (!localStorage.getItem(ONBOARD_KEY)) {
      setTimeout(openSuburWelcome, 350);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootSubur);
  } else {
    bootSubur();
  }

  window.MosiSubur = {
    openWelcome: openSuburWelcome,
    reorganizeSettings: organizeSettingsLikeTelegram,
    forceRefresh: forceHardRefreshCache
  };
})();
