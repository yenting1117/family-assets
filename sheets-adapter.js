/**
 * Family Asset Dashboard — GitHub Pages / PWA 直連 Google Sheets API v4 引擎
 * 資料 100% 留在你自己的 Google Drive，全程走「瀏覽器 ⇄ Google」HTTPS，不經過任何第三方伺服器。
 * 本檔實作與 Google Apps Script 相同的 window.google.script.run 介面，確保前後端行為 100% 一致。
 */
(function () {
  const LS_CLIENT_ID = 'fa_pwa_client_id';
  const LS_SHEET_ID = 'fa_pwa_sheet_id';
  const LS_GAS_URL = 'fa_pwa_gas_url';
  const LS_TOKEN = 'fa_pwa_token';
  const LS_TOKEN_EXP = 'fa_pwa_token_exp';
  const LS_EMAIL = 'fa_pwa_email';

  const SCOPES = 'https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/userinfo.email';
  const API_BASE = 'https://sheets.googleapis.com/v4/spreadsheets';

  let tokenClient = null;
  let pendingAuthResolve = null;
  let pendingAuthReject = null;

  function getCfg() {
    return {
      clientId: (localStorage.getItem(LS_CLIENT_ID) || '').trim().replace(/\s+/g, ''),
      sheetId: extractSheetId(localStorage.getItem(LS_SHEET_ID) || ''),
      gasUrl: (localStorage.getItem(LS_GAS_URL) || '').trim().replace(/\s+/g, ''),
    };
  }

  function extractSheetId(input) {
    const s = String(input || '').trim().replace(/\s+/g, '');
    const m = s.match(/\/d\/([a-zA-Z0-9-_]{20,})/);
    if (m) return m[1];
    return s.split(/[/?#]/)[0];
  }

  function getSavedToken() {
    const tok = localStorage.getItem(LS_TOKEN);
    const exp = Number(localStorage.getItem(LS_TOKEN_EXP) || 0);
    if (tok && Date.now() < exp - 60000) return tok;
    return null;
  }

  function updateAuthBtnLabel(isSignedIn) {
    const btn = document.getElementById('btnPwaAuth');
    if (btn) btn.textContent = isSignedIn ? '帳號' : '登入';
  }

  function saveToken(token, expiresInSec) {
    localStorage.setItem(LS_TOKEN, token);
    localStorage.setItem(LS_TOKEN_EXP, String(Date.now() + (Number(expiresInSec) || 3500) * 1000));
    updateAuthBtnLabel(true);
  }

  window.pwaSignOut = function () {
    const tok = localStorage.getItem(LS_TOKEN);
    if (tok && window.google && google.accounts && google.accounts.oauth2) {
      try { google.accounts.oauth2.revoke(tok); } catch (e) {}
    }
    localStorage.removeItem(LS_TOKEN);
    localStorage.removeItem(LS_TOKEN_EXP);
    localStorage.removeItem(LS_EMAIL);
    localStorage.removeItem('fa_cached_dashboard');
    updateAuthBtnLabel(false);
    showAuthGate('已登出 Google 帳號', false);
  };

  window.pwaSaveGasUrl = function (val) {
    const cleaned = String(val || '').trim().replace(/\s+/g, '');
    if (cleaned) localStorage.setItem(LS_GAS_URL, cleaned);
    else localStorage.removeItem(LS_GAS_URL);
  };

  window.pwaOpenSettings = function () {
    const cfg = getCfg();
    const cEl = document.getElementById('pwaClientId');
    const sEl = document.getElementById('pwaSheetId');
    const gEl = document.getElementById('pwaGasUrl');
    if (cEl) cEl.value = cfg.clientId;
    if (sEl) sEl.value = cfg.sheetId;
    if (gEl) gEl.value = cfg.gasUrl;
    showAuthGate('');
  };

  function showAuthGate(msg, isError) {
    const mask = document.getElementById('loadingMask');
    if (mask) mask.classList.add('hidden');
    const gate = document.getElementById('pwaAuthGate');
    if (!gate) return;
    const cfg = getCfg();
    const hasCfg = Boolean(cfg.clientId && cfg.sheetId);
    const cEl = document.getElementById('pwaClientId');
    const sEl = document.getElementById('pwaSheetId');
    const gEl = document.getElementById('pwaGasUrl');
    if (cEl && !cEl.value) cEl.value = cfg.clientId;
    if (sEl && !sEl.value) sEl.value = cfg.sheetId;
    if (gEl && !gEl.value) gEl.value = cfg.gasUrl;

    const savedEmail = localStorage.getItem(LS_EMAIL) || '';
    const isReconnect = hasCfg && Boolean(savedEmail);

    // 首次設定時：連線設定展開並排在按鈕上方；已設定過時：收折並放在按鈕下方
    const cfgDetails = document.getElementById('pwaCfgDetails');
    const signInBtn = document.getElementById('pwaSignInBtn');
    const signInBtnText = document.getElementById('pwaSignInBtnText');
    if (cfgDetails) {
      cfgDetails.open = !hasCfg;
      cfgDetails.style.order = hasCfg ? '4' : '2';
    }
    if (signInBtn) {
      signInBtn.style.order = '3';
    }
    if (signInBtnText) {
      signInBtnText.textContent = isReconnect ? '重新連線 Google' : '使用 Google 帳號登入';
    }

    const accRow = document.getElementById('pwaAccountRow');
    const accEmail = document.getElementById('pwaAccountEmail');
    if (accRow && accEmail) {
      accEmail.textContent = savedEmail;
      accRow.classList.toggle('hidden', !isReconnect);
    }

    const errEl = document.getElementById('pwaAuthErr');
    if (errEl) {
      errEl.textContent = msg || '';
      errEl.classList.toggle('hidden', !msg);
      errEl.classList.toggle('is-error', Boolean(isError));
    }
    gate.classList.remove('hidden');
  }

  function hideAuthGate() {
    const gate = document.getElementById('pwaAuthGate');
    if (gate) gate.classList.add('hidden');
  }

  function initTokenClient(clientId) {
    if (!window.google || !google.accounts || !google.accounts.oauth2) {
      throw new Error('Google 登入元件尚未載入，請確認網路連線後重新整理頁面。');
    }
    tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: SCOPES,
      callback: function (resp) {
        if (resp && resp.access_token) {
          saveToken(resp.access_token, resp.expires_in);
          fetchUserEmail(resp.access_token).finally(function () {
            if (pendingAuthResolve) {
              const r = pendingAuthResolve;
              pendingAuthResolve = null; pendingAuthReject = null;
              r(resp.access_token);
            }
          });
        } else {
          const err = new Error((resp && resp.error_description) || 'Google 授權未完成');
          if (pendingAuthReject) {
            const rej = pendingAuthReject;
            pendingAuthResolve = null; pendingAuthReject = null;
            rej(err);
          }
        }
      },
    });
  }

  async function fetchUserEmail(token) {
    try {
      const r = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
        headers: { Authorization: 'Bearer ' + token },
      });
      if (r.ok) {
        const j = await r.json();
        if (j && j.email) localStorage.setItem(LS_EMAIL, String(j.email).toLowerCase());
      }
    } catch (e) {}
  }

  function requestAccessToken(promptMode) {
    const cfg = getCfg();
    if (!cfg.clientId || !cfg.sheetId) {
      showAuthGate('請先填入 Google OAuth Client ID 與 Google Sheets 網址（或 ID）', true);
      return Promise.reject(new Error('尚未設定 Client ID 或試算表 ID'));
    }
    initTokenClient(cfg.clientId);
    const savedEmail = (localStorage.getItem(LS_EMAIL) || '').trim();
    const reqOpts = { prompt: promptMode !== undefined ? promptMode : '' };
    if (savedEmail) reqOpts.login_hint = savedEmail;
    return new Promise(function (resolve, reject) {
      pendingAuthResolve = resolve;
      pendingAuthReject = reject;
      tokenClient.requestAccessToken(reqOpts);
    });
  }

  window.pwaSignInClick = async function () {
    const cVal = (document.getElementById('pwaClientId').value || '').trim().replace(/\s+/g, '');
    const sVal = extractSheetId(document.getElementById('pwaSheetId').value || '');
    const gEl = document.getElementById('pwaGasUrl');
    if (gEl) window.pwaSaveGasUrl(gEl.value);
    if (!cVal || !sVal) {
      showAuthGate('請填入完整的 OAuth Client ID 與試算表網址（或試算表 ID）', true);
      return;
    }
    const isFirstTime = !localStorage.getItem(LS_EMAIL) || localStorage.getItem(LS_CLIENT_ID) !== cVal;
    localStorage.setItem(LS_CLIENT_ID, cVal);
    localStorage.setItem(LS_SHEET_ID, sVal);
    try {
      // 首次設定顯示完整授權畫面；之後續期用 prompt='' 免重勾權限！
      await requestAccessToken(isFirstTime ? 'consent' : '');
      hideAuthGate();
      if (typeof window.loadData === 'function') window.loadData();
    } catch (err) {
      showAuthGate('登入失敗：' + (err.message || err), true);
    }
  };

  async function ensureToken() {
    let tok = getSavedToken();
    if (tok) return tok;
    const cfg = getCfg();
    if (!cfg.clientId || !cfg.sheetId) {
      showAuthGate('');
      throw new Error('NEED_LOGIN');
    }
    showAuthGate('登入效期已過，請點下方重新連線以繼續同步資料', false);
    throw new Error('NEED_LOGIN');
  }

  async function sheetsFetch(path, opts) {
    const tok = await ensureToken();
    const cfg = getCfg();
    const res = await fetch(API_BASE + '/' + encodeURIComponent(cfg.sheetId) + path, Object.assign({}, opts, {
      headers: Object.assign({
        Authorization: 'Bearer ' + tok,
        'Content-Type': 'application/json',
      }, (opts && opts.headers) || {}),
    }));
    if (res.status === 401) {
      localStorage.removeItem(LS_TOKEN);
      showAuthGate('Google 登入效期已過，請點下方重新連線', false);
      throw new Error('NEED_LOGIN');
    }
    if (res.status === 403) {
      throw new Error('無權限存取此試算表（403），請確認您登入的 Google 帳號已加入該試算表的共用名單。');
    }
    if (res.status === 404) {
      throw new Error('找不到此試算表（404 NOT_FOUND）：請點右上角「帳號 → 連線設定」確認試算表 ID 是否完整正確，並確認目前登入的 Google 帳號有此試算表權限。');
    }
    if (!res.ok) {
      const txt = await res.text();
      throw new Error('Google Sheets API 錯誤 (' + res.status + '): ' + txt.slice(0, 180));
    }
    return res.json();
  }

  // ---- Data helpers (mirrors Code.gs 1:1) ----
  function fmtDateToday() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function fmtDateTimeNow() {
    const d = new Date();
    return fmtDateToday() + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }
  function normDate(v) {
    if (v === null || v === undefined || v === '') return '';
    // 若仍收到 Google Sheets 日期序號（例如 46376），自動轉成 YYYY-MM-DD
    if (typeof v === 'number' && v > 20000 && v < 80000) {
      const ms = Math.round((v - 25569) * 86400 * 1000);
      const d = new Date(ms);
      if (!isNaN(d.getTime())) {
        return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
      }
    }
    const s = String(v).trim().split(/\s+/)[0].replace(/\//g, '-');
    const parts = s.split('-');
    if (parts.length === 3 && parts[0].length === 4) {
      return parts[0] + '-' + parts[1].padStart(2, '0') + '-' + parts[2].padStart(2, '0');
    }
    return s.slice(0, 10);
  }
  function numVal(v) {
    if (typeof v === 'number') return isNaN(v) ? 0 : v;
    const n = Number(String(v || '').replace(/,/g, '').trim());
    return isNaN(n) ? 0 : n;
  }

  async function readAllSheets() {
    const ranges = [
      'Settings!A2:B50',
      'Members!A2:E50',
      'Accounts!A2:I200',
      'Prices!A2:J200',
      'Transactions!A2:U5000',
      'Daily_Snapshot!A2:M5000',
      'Targets!A2:G500',
    ];
    const qs = ranges.map(function (r) { return 'ranges=' + encodeURIComponent(r); }).join('&');
    const [json, repJson] = await Promise.all([
      sheetsFetch('/values:batchGet?' + qs + '&valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=FORMATTED_STRING'),
      sheetsFetch('/values/' + encodeURIComponent('Monthly_Reports!A2:Z500') + '?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=FORMATTED_STRING').catch(function () { return { values: [] }; }),
    ]);
    const vr = json.valueRanges || [];
    const getRows = function (idx) { return (vr[idx] && vr[idx].values) || []; };
    return {
      settingsRows: getRows(0),
      membersRows: getRows(1),
      accountsRows: getRows(2),
      pricesRows: getRows(3),
      txRows: getRows(4),
      snapRows: getRows(5),
      targetRows: getRows(6),
      reportRows: (repJson && repJson.values) || [],
    };
  }

  function computeDashboard(raw) {
    const settings = {};
    raw.settingsRows.forEach(function (r) { if (r[0]) settings[String(r[0]).trim()] = String(r[1] ?? '').trim(); });

    const email = (localStorage.getItem(LS_EMAIL) || '').toLowerCase();
    const wl = (settings['Allowed_Emails'] || '').trim();
    if (wl && email) {
      const allowed = wl.split(/[,;\s]+/).map(function (s) { return s.trim().toLowerCase(); }).filter(Boolean);
      if (allowed.length && allowed.indexOf(email) === -1) {
        throw new Error('帳號 (' + email + ') 不在白名單內');
      }
    }

    const members = raw.membersRows
      .filter(function (r) { return r[0] && r[4] !== false && String(r[4]).toLowerCase() !== 'false'; })
      .map(function (r) { return { id: String(r[0]), name: String(r[1]), role: String(r[2] || ''), color: String(r[3] || '#6366f1') }; });

    const accounts = raw.accountsRows
      .filter(function (r) { return r[0]; })
      .map(function (r) {
        return {
          id: String(r[0]),
          memberId: String(r[1]),
          name: String(r[2]),
          category: String(r[3] || 'CASH').toUpperCase(),
          currency: String(r[4] || 'TWD').toUpperCase(),
          defaultCashAccountId: String(r[5] || ''),
          active: r[6] !== false && String(r[6]).toLowerCase() !== 'false',
          notes: String(r[7] || ''),
          groupName: String(r[8] || '').trim(),
        };
      });

    const prices = {};
    raw.pricesRows.forEach(function (r) {
      const sym = String(r[0] || '').trim().toUpperCase();
      if (!sym) return;
      const gVal = (typeof r[4] === 'number' && r[4] > 0) ? r[4] : 0;
      const cVal = numVal(r[6]);
      const src = String(r[9] || '');
      const price = ((src === '初始化' || src === 'Seed' || src === 'Pending') && gVal > 0) ? gVal : (cVal > 0 ? cVal : gVal);
      const prevClose = numVal(r[7]) || price;
      prices[sym] = {
        symbol: sym,
        market: String(r[1] || '').toUpperCase(),
        name: String(r[2] || sym),
        currency: String(r[3] || 'TWD').toUpperCase(),
        price: price,
        prevClose: prevClose,
        source: src,
      };
    });

    const transactions = raw.txRows
      .filter(function (r) { return r[0]; })
      .map(function (r) {
        return {
          id: String(r[0]),
          date: normDate(r[1]),
          settlementDate: normDate(r[2] || r[1]),
          memberId: String(r[3] || ''),
          type: String(r[4] || '').toUpperCase(),
          accountId: String(r[5] || ''),
          cashAccountId: String(r[6] || ''),
          toMemberId: String(r[7] || ''),
          toAccountId: String(r[8] || ''),
          symbol: String(r[9] || '').trim().toUpperCase(),
          market: String(r[10] || '').toUpperCase(),
          assetClass: String(r[11] || 'STOCK').toUpperCase(),
          shares: numVal(r[12]),
          price: numVal(r[13]),
          txCurrency: String(r[14] || 'TWD').toUpperCase(),
          fee: numVal(r[15]),
          cashAmount: numVal(r[16]),
          cashCurrency: String(r[17] || 'TWD').toUpperCase(),
          toAmount: numVal(r[18]),
          toCurrency: String(r[19] || '').toUpperCase(),
          notes: String(r[20] || ''),
        };
      })
      .sort(function (a, b) { return a.date.localeCompare(b.date); });

    const snapshots = raw.snapRows
      .filter(function (r) { return r[0] && r[1]; })
      .map(function (r) {
        const tot = numVal(r[8]);
        const prin = numVal(r[9]);
        const hasPnl = r.length >= 13 && (r[11] !== undefined || r[12] !== undefined);
        return {
          date: normDate(r[0]),
          memberId: String(r[1]),
          cashTwd: numVal(r[2]),
          cashUsdInTwd: numVal(r[3]),
          stockTwTwd: numVal(r[4]),
          stockUsInTwd: numVal(r[5]),
          stockUkInTwd: numVal(r[6]),
          otherTwd: numVal(r[7]),
          totalAssetsTwd: tot,
          principalTwd: prin,
          usdTwdRate: numVal(r[10]) || 32.5,
          realizedPnlTwd: hasPnl ? numVal(r[11]) : 0,
          unrealizedPnlTwd: hasPnl ? numVal(r[12]) : (tot - prin),
        };
      })
      .sort(function (a, b) { return a.date.localeCompare(b.date); });

    const targets = raw.targetRows
      .filter(function (r) { return r[0] && r[1]; })
      .map(function (r) {
        const lvl = String(r[1]);
        return {
          memberId: String(r[0]),
          level: lvl,
          parentKey: String(r[2] || ''),
          targetKey: lvl === 'GROUP_META' ? String(r[3] || '') : String(r[3] || '').toUpperCase(),
          targetPct: numVal(r[4]),
          thresholdPct: numVal(r[5]) || 5,
          groupName: String(r[6] || '').trim(),
        };
      });

    const usdTwd = prices['USDTWD'] ? prices['USDTWD'].price : 32.5;
    const usdTwdPrev = prices['USDTWD'] ? prices['USDTWD'].prevClose : usdTwd;
    const jpyTwd = prices['JPYTWD'] ? prices['JPYTWD'].price : 0.212;
    const jpyTwdPrev = prices['JPYTWD'] ? prices['JPYTWD'].prevClose : jpyTwd;
    const gbpTwd = prices['GBPTWD'] ? prices['GBPTWD'].price : 41.0;

    const fx = {
      USDTWD: { price: usdTwd, prevClose: usdTwdPrev, change: usdTwd - usdTwdPrev, changePct: usdTwdPrev > 0 ? ((usdTwd - usdTwdPrev) / usdTwdPrev) * 100 : 0 },
      JPYTWD: { price: jpyTwd, prevClose: jpyTwdPrev, change: jpyTwd - jpyTwdPrev, changePct: jpyTwdPrev > 0 ? ((jpyTwd - jpyTwdPrev) / jpyTwdPrev) * 100 : 0 },
      GBPTWD: { price: gbpTwd },
    };

    const toTwd = function (a, c) { const u = (c || 'TWD').toUpperCase(); return u === 'USD' ? a * usdTwd : (u === 'JPY' ? a * jpyTwd : (u === 'GBP' ? a * gbpTwd : a)); };
    const toTwdPrev = function (a, c) { const u = (c || 'TWD').toUpperCase(); return u === 'USD' ? a * usdTwdPrev : (u === 'JPY' ? a * jpyTwdPrev : (u === 'GBP' ? a * gbpTwd : a)); };

    const accById = {};
    accounts.forEach(function (a) { accById[a.id] = a; });
    const todayStr = fmtDateToday();

    const cashBal = {}, pending = {}, holdingsMap = {}, principal = {}, realizedPnl = {}, divs = {}, ints = {}, calEvents = {};
    members.forEach(function (m) { principal[m.id] = 0; realizedPnl[m.id] = 0; divs[m.id] = []; ints[m.id] = []; });
    accounts.forEach(function (a) { cashBal[a.id] = 0; pending[a.id] = 0; });
    const pushEv = function (ds, ev) { if (!ds) return; if (!calEvents[ds]) calEvents[ds] = []; calEvents[ds].push(ev); };

    transactions.forEach(function (tx) {
      const isPend = tx.settlementDate && tx.settlementDate > todayStr;
      const cTwd = toTwd(tx.cashAmount, tx.cashCurrency);
      if (tx.type === 'DEPOSIT') {
        if (cashBal[tx.cashAccountId] !== undefined) cashBal[tx.cashAccountId] += tx.cashAmount;
        principal[tx.memberId] = (principal[tx.memberId] || 0) + cTwd;
        pushEv(tx.date, { type: 'DEPOSIT', memberId: tx.memberId, title: '存入現金', amountTwd: cTwd });
      } else if (tx.type === 'WITHDRAW') {
        if (cashBal[tx.cashAccountId] !== undefined) cashBal[tx.cashAccountId] -= tx.cashAmount;
        principal[tx.memberId] = (principal[tx.memberId] || 0) - cTwd;
        pushEv(tx.date, { type: 'WITHDRAW', memberId: tx.memberId, title: '提領現金', amountTwd: -cTwd });
      } else if (tx.type === 'ADJUST') {
        if (cashBal[tx.cashAccountId] !== undefined) cashBal[tx.cashAccountId] += tx.cashAmount;
        pushEv(tx.date, { type: 'ADJUST', memberId: tx.memberId, title: '餘額校正', amountTwd: cTwd });
      } else if (tx.type === 'TRANSFER') {
        if (cashBal[tx.cashAccountId] !== undefined) cashBal[tx.cashAccountId] -= tx.cashAmount;
        if (cashBal[tx.toAccountId] !== undefined) cashBal[tx.toAccountId] += (tx.toAmount > 0 ? tx.toAmount : tx.cashAmount);
        pushEv(tx.date, { type: 'TRANSFER', memberId: tx.memberId, title: '帳戶互轉/換匯', amountTwd: cTwd });
      } else if (tx.type === 'GIFT') {
        if (cashBal[tx.cashAccountId] !== undefined) cashBal[tx.cashAccountId] -= tx.cashAmount;
        const cr = tx.toAmount > 0 ? tx.toAmount : tx.cashAmount;
        if (cashBal[tx.toAccountId] !== undefined) cashBal[tx.toAccountId] += cr;
        principal[tx.memberId] = (principal[tx.memberId] || 0) - cTwd;
        if (tx.toMemberId) principal[tx.toMemberId] = (principal[tx.toMemberId] || 0) + toTwd(cr, tx.toCurrency || tx.cashCurrency);
        pushEv(tx.date, { type: 'GIFT', memberId: tx.memberId, title: '家人轉帳/贈與', amountTwd: cTwd });
      } else if (tx.type === 'BUY') {
        if (cashBal[tx.cashAccountId] !== undefined) {
          cashBal[tx.cashAccountId] -= tx.cashAmount;
          if (isPend) pending[tx.cashAccountId] += tx.cashAmount;
          if (tx.settlementDate) {
            pushEv(tx.settlementDate, { type: 'SETTLEMENT', memberId: tx.memberId, title: (isPend ? '待交割扣款 ' : '交割扣款 ') + tx.symbol, amountTwd: -cTwd });
          }
        }
        const k = tx.memberId + '|' + tx.accountId + '|' + tx.symbol;
        if (!holdingsMap[k]) holdingsMap[k] = { memberId: tx.memberId, accountId: tx.accountId, accountName: accById[tx.accountId] ? accById[tx.accountId].name : tx.accountId, symbol: tx.symbol, market: tx.market, currency: tx.txCurrency || (tx.market === 'TW' ? 'TWD' : 'USD'), shares: 0, costOrig: 0, costTwd: 0 };
        holdingsMap[k].shares += tx.shares;
        holdingsMap[k].costOrig += tx.shares * tx.price + (tx.txCurrency === tx.cashCurrency ? tx.fee : 0);
        holdingsMap[k].costTwd += cTwd;
        pushEv(tx.date, { type: 'BUY', memberId: tx.memberId, title: '買進 ' + tx.symbol + ' ×' + tx.shares, amountTwd: cTwd });
      } else if (tx.type === 'INIT_HOLDING') {
        const costOrigAmt = tx.shares * tx.price + tx.fee;
        const costTwdAmt = cTwd > 0 ? cTwd : toTwd(costOrigAmt, tx.txCurrency);
        const k = tx.memberId + '|' + tx.accountId + '|' + tx.symbol;
        if (!holdingsMap[k]) holdingsMap[k] = { memberId: tx.memberId, accountId: tx.accountId, accountName: accById[tx.accountId] ? accById[tx.accountId].name : tx.accountId, symbol: tx.symbol, market: tx.market, currency: tx.txCurrency || (tx.market === 'TW' ? 'TWD' : 'USD'), shares: 0, costOrig: 0, costTwd: 0 };
        holdingsMap[k].shares += tx.shares;
        holdingsMap[k].costOrig += costOrigAmt;
        holdingsMap[k].costTwd += costTwdAmt;
        principal[tx.memberId] = (principal[tx.memberId] || 0) + costTwdAmt;
        pushEv(tx.date, { type: 'BUY', memberId: tx.memberId, title: '期初建倉 ' + tx.symbol + ' ×' + tx.shares, amountTwd: costTwdAmt });
      } else if (tx.type === 'SELL') {
        if (cashBal[tx.cashAccountId] !== undefined) {
          cashBal[tx.cashAccountId] += tx.cashAmount;
          if (isPend) pending[tx.cashAccountId] -= tx.cashAmount;
          if (tx.settlementDate) {
            pushEv(tx.settlementDate, { type: 'SETTLEMENT', memberId: tx.memberId, title: (isPend ? '待交割入帳 ' : '交割入帳 ') + tx.symbol, amountTwd: cTwd });
          }
        }
        const k = tx.memberId + '|' + tx.accountId + '|' + tx.symbol;
        const pos = holdingsMap[k];
        if (pos && pos.shares > 0) {
          const r = Math.min(1, tx.shares / pos.shares);
          const soldCost = pos.costTwd * r;
          realizedPnl[tx.memberId] = (realizedPnl[tx.memberId] || 0) + (cTwd - soldCost);
          pos.shares -= tx.shares;
          pos.costOrig -= pos.costOrig * r;
          pos.costTwd -= soldCost;
        }
        pushEv(tx.date, { type: 'SELL', memberId: tx.memberId, title: '賣出 ' + tx.symbol + ' ×' + tx.shares, amountTwd: cTwd });
      } else if (tx.type === 'DIVIDEND') {
        if (cashBal[tx.cashAccountId] !== undefined) cashBal[tx.cashAccountId] += tx.cashAmount;
        if (!divs[tx.memberId]) divs[tx.memberId] = [];
        divs[tx.memberId].push({ date: tx.date, year: tx.date.slice(0, 4), month: tx.date.slice(0, 7), symbol: tx.symbol, amountTwd: cTwd });
        pushEv(tx.date, { type: 'DIVIDEND', memberId: tx.memberId, title: '配息 ' + tx.symbol, amountTwd: cTwd });
      } else if (tx.type === 'INTEREST') {
        if (cashBal[tx.cashAccountId] !== undefined) cashBal[tx.cashAccountId] += tx.cashAmount;
        if (!ints[tx.memberId]) ints[tx.memberId] = [];
        ints[tx.memberId].push({ date: tx.date, year: tx.date.slice(0, 4), month: tx.date.slice(0, 7), amountTwd: cTwd });
        pushEv(tx.date, { type: 'INTEREST', memberId: tx.memberId, title: '利息收入', amountTwd: cTwd });
      }
    });

    const summaries = {}, holdingsByMember = { ALL: [] }, cashAccountsByMember = { ALL: [] };
    const mIds = members.map(function (m) { return m.id; });
    const curYear = String(new Date().getFullYear());

    mIds.concat(['ALL']).forEach(function (id) {
      holdingsByMember[id] = []; cashAccountsByMember[id] = [];
      summaries[id] = { cashTwd: 0, cashUsd: 0, cashUsdInTwd: 0, cashJpy: 0, cashJpyInTwd: 0, totalCashTwd: 0, stockTwTwd: 0, stockUsInTwd: 0, stockUkInTwd: 0, otherTwd: 0, totalInvestTwd: 0, totalAssetsTwd: 0, prevTotalAssetsTwd: 0, todayChangeTwd: 0, todayChangePct: 0, principalTwd: 0, unrealizedPnlTwd: 0, unrealizedPnlPct: 0, realizedPnlTwd: 0, ytdDividendTwd: 0, totalDividendTwd: 0, ytdInterestTwd: 0, totalInterestTwd: 0 };
    });

    accounts.forEach(function (a) {
      if (a.category !== 'CASH' || !a.active) return;
      const bal = cashBal[a.id] || 0, pend = pending[a.id] || 0, val = toTwd(bal, a.currency), pVal = toTwdPrev(bal, a.currency);
      const item = { id: a.id, memberId: a.memberId, name: a.name, currency: a.currency, balance: bal, pendingSettlement: pend, estimatedBankBalance: bal + pend, valueTwd: val, notes: a.notes };
      if (cashAccountsByMember[a.memberId]) cashAccountsByMember[a.memberId].push(item);
      cashAccountsByMember.ALL.push(item);
      [a.memberId, 'ALL'].forEach(function (b) {
        if (!summaries[b]) return;
        if (a.currency === 'USD') { summaries[b].cashUsd += bal; summaries[b].cashUsdInTwd += val; }
        else if (a.currency === 'JPY') { summaries[b].cashJpy += bal; summaries[b].cashJpyInTwd += val; }
        else summaries[b].cashTwd += val;
        summaries[b].totalCashTwd += val; summaries[b].prevTotalAssetsTwd += pVal;
      });
    });

    Object.keys(holdingsMap).forEach(function (k) {
      const pos = holdingsMap[k];
      if (pos.shares <= 0.00001) return;
      const pInfo = prices[pos.symbol] || { name: pos.symbol, price: 0, prevClose: 0, currency: pos.currency };
      const px = pInfo.price || 0, prevC = pInfo.prevClose || px;
      const mvOrig = pos.shares * px, mvTwd = toTwd(mvOrig, pos.currency), pMvTwd = toTwdPrev(pos.shares * prevC, pos.currency);
      const uPnl = mvTwd - pos.costTwd;
      const item = {
        memberId: pos.memberId, accountId: pos.accountId, accountName: pos.accountName,
        symbol: pos.symbol, name: pInfo.name || pos.symbol, market: pos.market, currency: pos.currency,
        shares: pos.shares, avgCostOrig: pos.costOrig / pos.shares, costTwd: pos.costTwd,
        price: px, prevClose: prevC, marketValueOrig: mvOrig, marketValueTwd: mvTwd,
        dayChangeTwd: mvTwd - pMvTwd, dayChangePct: prevC > 0 ? ((px - prevC) / prevC) * 100 : 0,
        unrealizedPnlTwd: uPnl, unrealizedPnlPct: pos.costTwd > 0 ? (uPnl / pos.costTwd) * 100 : 0,
      };
      if (holdingsByMember[pos.memberId]) holdingsByMember[pos.memberId].push(item);
      holdingsByMember.ALL.push(item);
      [pos.memberId, 'ALL'].forEach(function (b) {
        if (!summaries[b]) return;
        if (pos.market === 'TW') summaries[b].stockTwTwd += mvTwd;
        else if (pos.market === 'US') summaries[b].stockUsInTwd += mvTwd;
        else if (pos.market === 'UK') summaries[b].stockUkInTwd += mvTwd;
        else summaries[b].otherTwd += mvTwd;
        summaries[b].totalInvestTwd += mvTwd; summaries[b].prevTotalAssetsTwd += pMvTwd; summaries[b].unrealizedPnlTwd += uPnl;
      });
    });

    divs.ALL = []; ints.ALL = [];
    mIds.forEach(function (id) {
      (divs[id] || []).forEach(function (d) { summaries[id].totalDividendTwd += d.amountTwd; if (d.year === curYear) summaries[id].ytdDividendTwd += d.amountTwd; summaries.ALL.totalDividendTwd += d.amountTwd; if (d.year === curYear) summaries.ALL.ytdDividendTwd += d.amountTwd; divs.ALL.push(d); });
      (ints[id] || []).forEach(function (it) { summaries[id].totalInterestTwd += it.amountTwd; if (it.year === curYear) summaries[id].ytdInterestTwd += it.amountTwd; summaries.ALL.totalInterestTwd += it.amountTwd; if (it.year === curYear) summaries.ALL.ytdInterestTwd += it.amountTwd; ints.ALL.push(it); });
      summaries[id].principalTwd = principal[id] || 0; summaries.ALL.principalTwd += (principal[id] || 0);
      summaries[id].realizedPnlTwd = realizedPnl[id] || 0; summaries.ALL.realizedPnlTwd += (realizedPnl[id] || 0);
    });

    mIds.concat(['ALL']).forEach(function (id) {
      const s = summaries[id];
      s.totalAssetsTwd = s.totalCashTwd + s.totalInvestTwd;
      s.todayChangeTwd = s.totalAssetsTwd - s.prevTotalAssetsTwd;
      s.todayChangePct = s.prevTotalAssetsTwd > 0 ? (s.todayChangeTwd / s.prevTotalAssetsTwd) * 100 : 0;
      const ic = s.totalInvestTwd - s.unrealizedPnlTwd;
      s.unrealizedPnlPct = ic > 0 ? (s.unrealizedPnlTwd / ic) * 100 : 0;
    });

    const monthlyReports = (raw.reportRows || [])
      .filter(function (r) { return r[0] && r[1]; })
      .map(function (r) {
        return {
          period: String(r[0]).trim(),
          memberId: String(r[1]).trim(),
          startAssets: numVal(r[2]),
          endAssets: numVal(r[3]),
          startInvest: numVal(r[4]),
          endInvest: numVal(r[5]),
          endCash: numVal(r[6]),
          endTw: numVal(r[7]),
          endUs: numVal(r[8]),
          endUk: numVal(r[9]),
          netPrincipal: numVal(r[10]),
          pnlTwd: numVal(r[11]),
          totalRoiPct: numVal(r[12]),
          investRoiPct: numVal(r[13]),
          realizedPnl: numVal(r[14]),
          unrealizedDelta: numVal(r[15]),
          dividendTwd: numVal(r[16]),
          interestTwd: numVal(r[17]),
          feeTwd: numVal(r[18]),
          usdStart: numVal(r[19]),
          usdEnd: numVal(r[20]),
          bench0050Pct: r[21] !== '' && r[21] !== undefined && r[21] !== null ? Number(r[21]) : null,
          benchVooPct: r[22] !== '' && r[22] !== undefined && r[22] !== null ? Number(r[22]) : null,
          notes: String(r[23] || ''),
          archivedAt: String(r[24] || ''),
          benchVtPct: r[25] !== '' && r[25] !== undefined && r[25] !== null ? Number(r[25]) : null,
        };
      });

    return {
      user: { email: email, canEdit: true },
      settings: settings, fx: fx, members: members, accounts: accounts,
      summaries: summaries, holdingsByMember: holdingsByMember,
      cashAccountsByMember: cashAccountsByMember, dividendsByMember: divs,
      interestByMember: ints, snapshots: snapshots,
      transactions: transactions.slice().reverse(), calendarEvents: calEvents,
      targets: targets, prices: prices, monthlyReports: monthlyReports,
      lastRefreshed: fmtDateTimeNow(),
    };
  }

  async function apiGetDashboard() {
    const raw = await readAllSheets();
    updateAuthBtnLabel(true);
    return computeDashboard(raw);
  }

  async function apiAddTransaction(p) {
    const txId = 'TX' + Date.now();
    const dateStr = p.date || fmtDateToday();
    const row = [
      txId, dateStr, p.settlementDate || dateStr, p.memberId || '', p.type || 'BUY',
      p.accountId || '', p.cashAccountId || '', p.toMemberId || '', p.toAccountId || '',
      String(p.symbol || '').trim().toUpperCase(), String(p.market || '').trim().toUpperCase(),
      p.assetClass || (p.symbol ? 'STOCK' : 'CASH'), Number(p.shares) || 0, Number(p.price) || 0,
      p.txCurrency || 'TWD', Number(p.fee) || 0, Number(p.cashAmount) || 0, p.cashCurrency || 'TWD',
      Number(p.toAmount) || 0, p.toCurrency || '', p.notes || '',
    ];
    // RAW 模式確保 0050 / 00830 永遠以純文字儲存不掉 00！
    await sheetsFetch('/values/' + encodeURIComponent('Transactions!A:U') + ':append?valueInputOption=RAW&insertDataOption=INSERT_ROWS', {
      method: 'POST', body: JSON.stringify({ values: [row] }),
    });
    return apiGetDashboard();
  }

  async function apiUpdateTransaction(p) {
    if (!p || !p.id) throw new Error('缺少交易編號 (TxID)');
    const colA = await sheetsFetch('/values/' + encodeURIComponent('Transactions!A2:A5000'));
    const rows = colA.values || [];
    const idx = rows.findIndex(function (r) { return String(r[0]) === String(p.id); });
    if (idx < 0) throw new Error('找不到該筆交易紀錄（可能已被刪除）');
    const rowNum = idx + 2;
    const dateStr = p.date || fmtDateToday();
    const row = [
      String(p.id), dateStr, p.settlementDate || dateStr, p.memberId || '', p.type || 'BUY',
      p.accountId || '', p.cashAccountId || '', p.toMemberId || '', p.toAccountId || '',
      String(p.symbol || '').trim().toUpperCase(), String(p.market || '').trim().toUpperCase(),
      p.assetClass || (p.symbol ? 'STOCK' : 'CASH'), Number(p.shares) || 0, Number(p.price) || 0,
      p.txCurrency || 'TWD', Number(p.fee) || 0, Number(p.cashAmount) || 0, p.cashCurrency || 'TWD',
      Number(p.toAmount) || 0, p.toCurrency || '', p.notes || '',
    ];
    await sheetsFetch('/values/' + encodeURIComponent('Transactions!A' + rowNum + ':U' + rowNum) + '?valueInputOption=RAW', {
      method: 'PUT', body: JSON.stringify({ values: [row] }),
    });
    return apiGetDashboard();
  }

  async function apiDeleteTransaction(txId) {
    const meta = await sheetsFetch('?fields=sheets.properties');
    const txSheet = (meta.sheets || []).find(function (s) { return s.properties.title === 'Transactions'; });
    if (!txSheet) throw new Error('找不到 Transactions 分頁');
    const colA = await sheetsFetch('/values/' + encodeURIComponent('Transactions!A2:A5000'));
    const rows = colA.values || [];
    const idx = rows.findIndex(function (r) { return String(r[0]) === String(txId); });
    if (idx >= 0) {
      await sheetsFetch(':batchUpdate', {
        method: 'POST',
        body: JSON.stringify({
          requests: [{ deleteDimension: { range: { sheetId: txSheet.properties.sheetId, dimension: 'ROWS', startIndex: idx + 1, endIndex: idx + 2 } } }],
        }),
      });
    }
    return apiGetDashboard();
  }

  async function apiAddAccount(p) {
    const accId = 'A' + String(Date.now()).slice(-10);
    const row = [accId, p.memberId, p.accountName, p.category || 'CASH', p.currency || 'TWD', p.defaultCashAccountId || '', true, p.notes || '', (p.groupName || '').trim()];
    await sheetsFetch('/values/' + encodeURIComponent('Accounts!A:I') + ':append?valueInputOption=RAW&insertDataOption=INSERT_ROWS', {
      method: 'POST', body: JSON.stringify({ values: [row] }),
    });
    return apiGetDashboard();
  }

  async function apiReconcileCash(p) {
    const diff = Number(p.actualBalance) - Number(p.currentBalance);
    if (Math.abs(diff) < 0.01) return apiGetDashboard();
    return apiAddTransaction({
      date: fmtDateToday(), settlementDate: fmtDateToday(), memberId: p.memberId, type: 'ADJUST',
      cashAccountId: p.accountId, cashAmount: diff, cashCurrency: p.currency, txCurrency: p.currency,
      assetClass: 'CASH', notes: '銀行對帳餘額校正',
    });
  }

  async function apiSaveTargets(p) {
    const raw = await readAllSheets();
    const gName = String(p.groupName || '').trim();
    const kept = raw.targetRows.filter(function (r) {
      if (String(r[0]) !== p.memberId) return true;
      if (String(r[1]) === 'GROUP_META') return true;
      return String(r[6] || '').trim() !== gName;
    }).map(function (r) { return [r[0], r[1], r[2], r[3], r[4], r[5], r[6] || '']; });
    const added = (p.items || []).map(function (it) {
      return [p.memberId, String(it.level), String(it.parentKey), String(it.targetKey).toUpperCase(), Number(it.targetPct) || 0, Number(p.thresholdPct) || 5, gName];
    });
    const merged = kept.concat(added);
    await sheetsFetch('/values/' + encodeURIComponent('Targets!A2:G500') + ':clear', { method: 'POST', body: '{}' });
    if (merged.length) {
      await sheetsFetch('/values/' + encodeURIComponent('Targets!A2:G' + (merged.length + 1)) + '?valueInputOption=RAW', {
        method: 'PUT', body: JSON.stringify({ values: merged }),
      });
    }
    return apiGetDashboard();
  }

  async function apiSaveGroups(p) {
    const raw = await readAllSheets();
    const validNames = (p.groups || []).map(function (g) { return String(g.name || '').trim(); }).filter(Boolean);
    const kept = raw.targetRows.filter(function (r) {
      if (String(r[0]) !== p.memberId) return true;
      if (String(r[1]) === 'GROUP_META') return false;
      const rg = String(r[6] || '').trim();
      return !rg || validNames.indexOf(rg) !== -1;
    }).map(function (r) { return [r[0], r[1], r[2], r[3], r[4], r[5], r[6] || '']; });
    const meta = (p.groups || []).filter(function (g) { return g.name; }).map(function (g) {
      return [p.memberId, 'GROUP_META', g.name.trim(), (g.accountIds || []).join(','), 0, 5, g.name.trim()];
    });
    const merged = kept.concat(meta);
    await sheetsFetch('/values/' + encodeURIComponent('Targets!A2:G500') + ':clear', { method: 'POST', body: '{}' });
    if (merged.length) {
      await sheetsFetch('/values/' + encodeURIComponent('Targets!A2:G' + (merged.length + 1)) + '?valueInputOption=RAW', {
        method: 'PUT', body: JSON.stringify({ values: merged }),
      });
    }
    return apiGetDashboard();
  }

  async function apiRebuildSnapshots(startDateStr) {
    const cfg = getCfg();
    if (!cfg.gasUrl) {
      throw new Error('請先點右上角「帳號 → 連線設定」填入您的 GAS 網址（https://script.google.com/macros/s/.../exec），即可直接從網頁回溯重算快照。');
    }
    if (!cfg.sheetId) {
      throw new Error('尚未設定試算表 ID');
    }
    const sep = cfg.gasUrl.indexOf('?') >= 0 ? '&' : '?';
    const url = cfg.gasUrl + sep +
      'action=rebuild&sheetId=' + encodeURIComponent(cfg.sheetId) +
      '&startDate=' + encodeURIComponent(startDateStr || '');
    let res;
    try {
      res = await fetch(url, { method: 'GET', redirect: 'follow' });
    } catch (e) {
      throw new Error('無法連線到 GAS 網址，請確認 Apps Script 已重新部署且「誰可以存取」設為「所有人」。');
    }
    const txt = await res.text();
    let data;
    try {
      data = JSON.parse(txt);
    } catch (e) {
      throw new Error('GAS 回傳格式異常（請確認已貼上新版 Code.gs 並將部署存取權設為「所有人」）。');
    }
    if (!data || !data.ok) {
      throw new Error((data && data.error) || 'GAS 回溯重算失敗');
    }
    return apiGetDashboard();
  }

  const MONTHLY_REPORT_HEADERS = [
    'Period', 'MemberID', 'StartAssets', 'EndAssets', 'StartInvest', 'EndInvest',
    'EndCash', 'EndTW', 'EndUS', 'EndUK', 'NetPrincipal', 'PnlTwd',
    'TotalRoiPct', 'InvestRoiPct', 'RealizedPnl', 'UnrealizedDelta',
    'DividendTwd', 'InterestTwd', 'FeeTwd', 'UsdStart', 'UsdEnd',
    'Bench0050Pct', 'BenchVooPct', 'Notes', 'ArchivedAt', 'BenchVtPct',
  ];

  async function ensureMonthlyReportsSheet() {
    const meta = await sheetsFetch('?fields=sheets.properties');
    const exists = (meta.sheets || []).some(function (s) { return s.properties.title === 'Monthly_Reports'; });
    if (!exists) {
      await sheetsFetch(':batchUpdate', {
        method: 'POST',
        body: JSON.stringify({ requests: [{ addSheet: { properties: { title: 'Monthly_Reports' } } }] }),
      });
      await sheetsFetch('/values/' + encodeURIComponent('Monthly_Reports!A1:Z1') + '?valueInputOption=RAW', {
        method: 'PUT', body: JSON.stringify({ values: [MONTHLY_REPORT_HEADERS] }),
      });
    }
  }

  async function apiSaveReportNote(p) {
    if (!p || !p.period || !p.memberId) throw new Error('缺少期別或成員資訊');
    await ensureMonthlyReportsSheet();
    const res = await sheetsFetch('/values/' + encodeURIComponent('Monthly_Reports!A2:B500') + '?valueRenderOption=UNFORMATTED_VALUE');
    const rows = (res && res.values) || [];
    const idx = rows.findIndex(function (r) {
      return String(r[0] || '').trim() === String(p.period).trim() && String(r[1] || '').trim() === String(p.memberId).trim();
    });
    const noteText = String(p.notes || '');
    if (idx >= 0) {
      const rowNum = idx + 2;
      await sheetsFetch('/values/' + encodeURIComponent('Monthly_Reports!X' + rowNum) + '?valueInputOption=RAW', {
        method: 'PUT', body: JSON.stringify({ values: [[noteText]] }),
      });
    } else {
      const emptyRow = new Array(26).fill('');
      emptyRow[0] = String(p.period).trim();
      emptyRow[1] = String(p.memberId).trim();
      emptyRow[23] = noteText;
      await sheetsFetch('/values/' + encodeURIComponent('Monthly_Reports!A:Z') + ':append?valueInputOption=RAW&insertDataOption=INSERT_ROWS', {
        method: 'POST', body: JSON.stringify({ values: [emptyRow] }),
      });
    }
    return apiGetDashboard();
  }

  async function apiArchiveMonthlyReport(ymStr) {
    const cfg = getCfg();
    if (!ymStr || !/^\d{4}-\d{2}$/.test(ymStr)) throw new Error('請指定正確月份（YYYY-MM）');
    if (cfg.gasUrl && cfg.sheetId) {
      const sep = cfg.gasUrl.indexOf('?') >= 0 ? '&' : '?';
      const url = cfg.gasUrl + sep +
        'action=archiveMonth&sheetId=' + encodeURIComponent(cfg.sheetId) +
        '&period=' + encodeURIComponent(ymStr);
      let res;
      try {
        res = await fetch(url, { method: 'GET', redirect: 'follow' });
      } catch (e) {
        throw new Error('無法連線到 GAS 網址，請確認 Apps Script 已重新部署。');
      }
      const txt = await res.text();
      let data;
      try { data = JSON.parse(txt); } catch (e) {
        throw new Error('GAS 回傳格式異常（請確認已更新貼上最新版 Code.gs 並部署新版本）。');
      }
      if (!data || !data.ok) throw new Error((data && data.error) || '月報結算失敗');
      return apiGetDashboard();
    }
    throw new Error('請先點右上角「帳號 → 連線設定」填入您的 GAS 網址，以便結算封存月報並同步抓取 0050／VOO 大盤基準。');
  }

  // ---- Expose google.script.run compatible bridge ----
  const handlers = {
    getDashboardData: apiGetDashboard,
    triggerManualRefresh: function () {
      // GitHub Pages PWA：點「↻ 更新」直接整頁強制抓最新畫面 + 重新讀取 Google Sheets 最新股價與資料
      try {
        window.location.replace(window.location.pathname + '?v=' + Date.now());
      } catch (e) {
        window.location.reload();
      }
      return new Promise(function () {});
    },
    addTransaction: apiAddTransaction,
    updateTransaction: apiUpdateTransaction,
    deleteTransaction: apiDeleteTransaction,
    addAccount: apiAddAccount,
    reconcileCashAccount: apiReconcileCash,
    saveMemberTargets: apiSaveTargets,
    saveMemberGroups: apiSaveGroups,
    rebuildSnapshotsFrom: apiRebuildSnapshots,
    saveReportNote: apiSaveReportNote,
    archiveMonthlyReport: apiArchiveMonthlyReport,
  };

  function makeRunner() {
    let onOk = function () {}, onErr = function () {};
    const api = {
      withSuccessHandler: function (fn) { onOk = fn; return api; },
      withFailureHandler: function (fn) { onErr = fn; return api; },
    };
    Object.keys(handlers).forEach(function (name) {
      api[name] = function (arg) {
        handlers[name](arg)
          .then(function (res) { onOk(res); })
          .catch(function (err) {
            if (err && err.message === 'NEED_LOGIN') return;
            onErr(err);
          });
      };
    });
    return api;
  }

  window.google = window.google || {};
  window.google.script = {
    run: new Proxy({}, { get: function (_, prop) { return makeRunner()[prop]; } }),
  };
})();
