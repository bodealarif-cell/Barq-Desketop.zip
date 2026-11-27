'use strict';
/* واجهة برق لسطح المكتب — بلا أطر خارجية. كل النصوص القادمة من الشبكة تمرّ عبر esc(). */
(function () {
  var api = window.barq;
  var S = {
    self: { name: '', addresses: [], port: 0 }, peers: [], selected: null, queue: [], tab: 'send',
    transfer: { phase: 'idle' }, offer: null, received: [], editingName: false, lastSend: null, trust: false
  };
  var $ = function (id) { return document.getElementById(id); };
  var SEGS = 40;
  var VOLT = '#FFC21A', ARC = '#6FE3D0', OK = '#6BE39A', DANGER = '#FF6B5B';

  // ───────── أدوات ─────────
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function num(s) { return '<span class="num">' + esc(s) + '</span>'; }
  function fmtSize(n) {
    if (n < 0) return 'غير معروف';
    if (n < 1024) return n + ' بايت';
    if (n < 1048576) return (n / 1024).toFixed(1) + ' كيلوبايت';
    if (n < 1073741824) return (n / 1048576).toFixed(1) + ' ميجابايت';
    return (n / 1073741824).toFixed(2) + ' جيجابايت';
  }
  function fmtDur(sec) {
    if (!isFinite(sec) || sec < 0) return '—';
    sec = Math.round(sec);
    if (sec < 60) return sec + ' ث';
    var m = Math.floor(sec / 60), s = sec % 60;
    if (m < 60) return m + ':' + (s < 10 ? '0' : '') + s + ' د';
    var h = Math.floor(m / 60); m = m % 60;
    return h + ':' + (m < 10 ? '0' : '') + m + ' س';
  }
  function fname(name) {
    var i = name.lastIndexOf('.');
    if (i <= 0 || i === name.length - 1) return '<bdi>' + esc(name) + '</bdi>';
    return '<bdi>' + esc(name.slice(0, i)) + '</bdi><span dir="ltr" style="unicode-bidi:isolate">' + esc(name.slice(i)) + '</span>';
  }
  function platLabel(p) { return p === 'android' ? 'أندرويد' : p === 'windows' ? 'ويندوز' : esc(p); }
  function kindOf(name) {
    var ext = (name.lastIndexOf('.') >= 0 ? name.slice(name.lastIndexOf('.') + 1) : '').toLowerCase();
    if (/^(jpe?g|png|gif|webp|heic|bmp)$/.test(ext)) return { l: ext.toUpperCase(), c: VOLT };
    if (/^(mp4|mov|mkv|avi|webm|3gp)$/.test(ext)) return { l: ext.toUpperCase(), c: ARC };
    if (/^(mp3|wav|m4a|aac|flac|ogg)$/.test(ext)) return { l: ext.toUpperCase(), c: OK };
    if (ext === 'pdf') return { l: 'PDF', c: DANGER };
    if (/apk|barqapp/.test(ext)) return { l: 'APK', c: VOLT };
    return { l: ext ? ext.slice(0, 4).toUpperCase() : 'FILE', c: '#8E929C' };
  }
  function ftag(name) {
    var k = kindOf(name);
    return '<span class="ftag" style="background:' + k.c + '24;color:' + k.c + '">' + esc(k.l) + '</span>';
  }
  var ICON = {
    send: '<path d="M5 3h14M12 20V8M6 14l6-6 6 6"/>',
    close: '<path d="M6 6l12 12M18 6L6 18"/>',
    fileup: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/><path d="M12 17v-6M9.5 13.5L12 11l2.5 2.5"/>',
    folder: '<path d="M3 6h6l2 2h10v11H3z"/>',
    check: '<path d="M5 12.5l5 5L19 7"/>',
    open: '<path d="M11 13l9-9M14 4h6v6M18 14v6H4V6h6"/>',
    phone: '<rect x="6.5" y="2.5" width="11" height="19" rx="2.8"/><path d="M10.5 18h3"/>',
    pc: '<rect x="3" y="4" width="18" height="12" rx="1.5"/><path d="M8 20h8M12 16v4"/>'
  };
  function ic(name, cls) { return '<svg class="ic ' + (cls || '') + '" viewBox="0 0 24 24">' + ICON[name] + '</svg>'; }
  var BOLT = 'M36 0L0 54h24L18 96l38-58H32z';
  function toast(msg) {
    var t = $('toast'); t.textContent = msg; t.classList.add('on');
    clearTimeout(toast.h); toast.h = setTimeout(function () { t.classList.remove('on'); }, 3200);
  }
  function selPeer() { for (var i = 0; i < S.peers.length; i++) if (S.peers[i].id === S.selected) return S.peers[i]; return null; }
  function queueBytes() { return S.queue.reduce(function (a, f) { return a + f.size; }, 0); }

  // ───────── الشريط الجانبي ─────────
  function renderSelf() {
    var addr = S.self.addresses && S.self.addresses.length ? S.self.addresses[0] : '';
    var nameHtml = S.editingName
      ? '<input class="name" id="nameInput" maxlength="24" value="' + esc(S.self.name) + '">'
      : '<div class="name ellipsis" title="' + esc(S.self.name) + '">' + esc(S.self.name) + '</div>';
    $('selfcard').innerHTML =
      '<div class="row"><span class="tag mute">جهازك</span>' +
      (S.editingName ? '' : '<button class="link" data-act="editName">تعديل</button>') + '</div>' + nameHtml +
      (addr ? '<div class="mute" style="font-size:12px">' + num(addr) + '</div>' : '<div class="mute" style="font-size:12px">لا توجد شبكة</div>') +
      '<div class="status' + (addr ? '' : ' off') + '" style="' + (addr ? '' : 'color:var(--mute)') + '"><span class="dot' + (addr ? '' : ' off') + '"></span>' +
      (addr ? 'جاهز لاستقبال الملفات من الجوال' : 'اتصل بشبكة Wi-Fi أو نقطة اتصال') + '</div>';
    if (S.editingName) {
      var inp = $('nameInput'); inp.focus(); inp.select();
      var done = false;
      var finish = function (save) {
        if (done) return; done = true;
        var v = inp.value.trim();
        S.editingName = false;
        if (save && v) api.setName(v).then(function (n) { S.self.name = n; renderSelf(); });
        else renderSelf();
      };
      inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') finish(true); else if (e.key === 'Escape') finish(false); });
      inp.addEventListener('blur', function () { finish(true); });
    }
  }

  function renderPeers() {
    var box = $('peers');
    if (!S.peers.length) {
      box.innerHTML = '<div class="empty-peers">لا توجد أجهزة ظاهرة. افتح برق على الجوال وأيقونة الحاسوب.</div>';
      return;
    }
    box.innerHTML = S.peers.map(function (p) {
      var sel = p.id === S.selected;
      var col = p.platform === 'android' ? OK : ARC;
      return '<button class="peer slash bordered' + (sel ? ' sel' : '') + '" data-act="selectPeer" data-id="' + esc(p.id) + '">' +
        '<span class="mono">' + esc(p.name.trim().charAt(0).toUpperCase() || '؟') + '</span>' +
        '<span class="meta"><div class="pname ellipsis">' + esc(p.name) + '</div>' +
        '<span class="pill" style="color:' + col + '">' + platLabel(p.platform) + '</span></span></button>';
    }).join('');
  }

  // ───────── المنطقة الرئيسية ─────────
  function renderMain() {
    var t = S.transfer;
    if (t.phase !== 'idle') { renderTransfer(); return; }
    var tabs = '<div class="tabs">' +
      '<button class="tab' + (S.tab === 'send' ? ' on' : '') + '" data-act="tab" data-tab="send">إرسال</button>' +
      '<button class="tab arc' + (S.tab === 'received' ? ' on' : '') + '" data-act="tab" data-tab="received">المستلمة' + (S.received.length ? ' ' + num(S.received.length) : '') + '</button>' +
      '<span class="spacer"></span>' +
      '<button class="link arc" data-act="openFolder">' + ic('folder', '') .replace('class="ic "', 'class="ic" style="width:16px;height:16px;vertical-align:-3px"') + ' فتح مجلد برق</button></div>';
    $('main').innerHTML = tabs + '<div class="panel" id="panel"></div>';
    if (S.tab === 'received') renderReceived(); else renderSend();
  }

  function renderSend() {
    var p = $('panel'), peer = selPeer();
    if (!S.peers.length) {
      p.innerHTML = '<div class="hero"><div class="radar"><i></i><i></i><i></i><span class="mark"><svg viewBox="0 0 56 96"><path d="' + BOLT + '"/></svg></span></div>' +
        '<h2>نبحث عن جوالك…</h2><p>الحاسوب جاهز. لا تحتاج إنترنت، يكفي أن يكون الجهازان على نفس الشبكة.</p>' +
        '<div class="steps">' +
        '<div class="step slash bordered"><b>1</b>افتح برق على الجوال</div>' +
        '<div class="step slash bordered"><b>2</b>اضغط أيقونة الحاسوب أعلى الشاشة</div>' +
        '<div class="step slash bordered"><b>3</b>تأكد أنهما على نفس الشبكة</div></div>' +
        '<p style="font-size:12px;margin-top:16px">إذا سألك ويندوز عن جدار الحماية، اختر <b style="color:var(--bone)">السماح</b> للشبكات الخاصة.</p></div>';
      return;
    }
    if (!peer) {
      p.innerHTML = '<div class="hero"><div class="radar"><i></i><i></i><i></i><span class="mark"><svg viewBox="0 0 56 96"><path d="' + BOLT + '"/></svg></span></div>' +
        '<h2>اختر الجهاز</h2><p>اختر جوالك من القائمة على اليمين لتبدأ الإرسال.</p></div>';
      return;
    }
    var has = S.queue.length > 0;
    p.innerHTML =
      '<div class="target"><span class="mono" style="background:var(--volt);color:var(--ink)">' + esc(peer.name.trim().charAt(0).toUpperCase() || '؟') + '</span>' +
      '<h2>إرسال إلى <span>' + esc(peer.name) + '</span></h2></div>' +
      '<div class="dropzone slash bordered' + (has ? ' compact' : '') + '" data-act="pick" tabindex="0">' +
      '<span class="dz-in"></span>' + ic('fileup') +
      (has ? '<span class="big">أضف المزيد</span><span class="mute">اسحب ملفات أو اضغط للاختيار</span>'
           : '<span class="big">اسحب الملفات وأفلتها هنا</span><span class="mute">أو اضغط لاختيار ملفات من الحاسوب</span>') + '</div>' +
      (has ? '<div class="queue scroll">' + S.queue.map(function (f, i) {
        return '<div class="frow slash bordered">' + ftag(f.name) + '<div class="meta"><div class="ellipsis">' + fname(f.name) + '</div><div class="tag mute">' + esc(fmtSize(f.size)) + '</div></div>' +
          '<button class="iconbtn" data-act="removeFile" data-i="' + i + '" aria-label="إزالة">' + ic('close') + '</button></div>';
      }).join('') + '</div>' +
        '<div class="sendbar"><div class="sum">' + num(S.queue.length) + ' ملف • ' + esc(fmtSize(queueBytes())) + '</div>' +
        '<button class="btn" data-act="send">أرسل إلى ' + esc(peer.name) + '</button></div>' : '<div style="flex:1"></div>');
  }

  function renderReceived() {
    var p = $('panel');
    if (!S.received.length) {
      p.innerHTML = '<div class="empty"><div><div class="mark slash"><svg viewBox="0 0 56 96"><path d="' + BOLT + '"/></svg></div><b>ما وصلك شي عبر برق لحد الحين</b>أي ملف يوصلك من الجوال يظهر هنا مباشرة</div></div>';
      return;
    }
    p.innerHTML = '<div class="scroll" style="display:flex;flex-direction:column;gap:8px;padding-inline-end:4px">' + S.received.map(function (f, i) {
      return '<div class="rrow slash bordered">' + ftag(f.name) + '<div class="meta"><div class="ellipsis">' + fname(f.name) + '</div>' +
        '<div class="tag mute">' + esc(fmtSize(f.size)) + ' • ' + num(new Date(f.mtime).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' })) + '</div></div>' +
        '<div class="acts"><button class="btn small arc" data-act="openFile" data-i="' + i + '">فتح</button>' +
        '<button class="link" data-act="reveal" data-i="' + i + '">إظهار</button></div></div>';
    }).join('') + '</div>';
  }

  // ───────── لوحة النقل ─────────
  function boltSvg(color, broken) {
    if (!broken) return '<svg class="bolt" viewBox="-4 -4 64 104"><path pathLength="1" d="' + BOLT + '" stroke="' + color + '" fill="' + color + '"/></svg>';
    return '<svg class="bolt broken" viewBox="-4 -4 72 112"><defs><clipPath id="cu"><rect x="-10" y="-10" width="90" height="56"/></clipPath><clipPath id="cl"><rect x="-10" y="46" width="90" height="70"/></clipPath></defs>' +
      '<g clip-path="url(#cu)"><path pathLength="1" d="' + BOLT + '" stroke="' + color + '" fill="' + color + '"/></g>' +
      '<g transform="translate(8 10)"><g clip-path="url(#cl)"><path class="low" pathLength="1" d="' + BOLT + '" stroke="' + color + '" fill="' + color + '"/></g></g></svg>';
  }

  function renderTransfer() {
    var t = S.transfer, send = t.direction === 'send', accent = send ? VOLT : ARC;
    var m = $('main');
    if (t.phase === 'active') {
      var segs = ''; for (var i = 0; i < SEGS; i++) segs += '<span class="seg" style="--i:' + i + '"></span>';
      m.innerHTML = '<div class="xfer" style="--accent:' + accent + '">' +
        '<div class="who">' + (send ? 'يرسل إلى' : 'يستقبل من') + '<b>' + esc(t.peerName) + '</b></div>' +
        '<div class="numeral" id="x-num" style="color:' + accent + '"></div>' +
        '<div class="charge" id="x-charge">' + segs + '</div>' +
        '<div class="file"><span class="ellipsis" id="x-file" style="flex:1"></span><span class="cnt" id="x-cnt"></span></div>' +
        '<div class="stats"><div class="stat"><div class="k">السرعة</div><div class="v" id="x-speed">—</div></div>' +
        '<div class="stat"><div class="k">تم نقله</div><div class="v" id="x-done">—</div><div class="sub" id="x-of"></div></div>' +
        '<div class="stat"><div class="k">المتبقي</div><div class="v" id="x-eta">—</div></div></div>' +
        '<div><button class="btn ghost" data-act="cancel">إلغاء النقل</button></div></div>';
      updateProgress();
      return;
    }
    if (t.phase === 'done') {
      var recv = !send;
      m.innerHTML = '<div class="xfer result">' + boltSvg(OK, false) + '<h2 style="color:var(--ok)">تم بحمد الله</h2>' +
        '<p>' + (send ? 'وصلت ملفاتك إلى ' : 'استلمنا ملفاتك من ') + esc(t.peerName) + '</p>' +
        '<div class="stats"><div class="stat"><div class="k">الملفات</div><div class="v">' + num(t.count) + '</div></div>' +
        '<div class="stat"><div class="k">الحجم</div><div class="v">' + esc(fmtSize(t.done)) + '</div></div>' +
        '<div class="stat"><div class="k">متوسط السرعة</div><div class="v">' + esc(fmtSize(t.avgSpeed || 0)) + '/ث</div></div></div>' +
        '<div class="actions">' + (recv ? '<button class="btn arc" data-act="openFolder">فتح المجلد</button><button class="btn ghost" data-act="dismiss">تم</button>'
          : '<button class="btn" data-act="dismiss">تم</button>') + '</div></div>';
      return;
    }
    var cancelled = t.phase === 'cancelled';
    m.innerHTML = '<div class="xfer result">' + boltSvg(cancelled ? '#8E929C' : DANGER, true) +
      '<h2 style="color:' + (cancelled ? 'var(--mute)' : 'var(--danger)') + '">' + (cancelled ? 'تم الإلغاء' : 'ما كمل النقل') + '</h2>' +
      '<p>' + esc(t.error || '') + '</p><div class="actions" style="margin-top:20px">' +
      (send && S.lastSend ? '<button class="btn" data-act="retry">حاول مرة ثانية</button>' : '') +
      '<button class="btn ghost" data-act="dismiss">رجوع</button></div></div>';
  }

  function updateProgress() {
    var t = S.transfer; if (t.phase !== 'active' || !$('x-num')) return;
    var known = t.total > 0, pct = known ? Math.min(1, t.done / t.total) : 0;
    var numEl = $('x-num');
    if (known) numEl.innerHTML = '<span class="num">' + Math.floor(pct * 100) + '</span><span class="pct">٪</span>';
    else numEl.innerHTML = '<span class="word">جارٍ النقل</span>';
    numEl.className = 'numeral' + (known ? '' : ' word');
    var ch = $('x-charge'); ch.className = 'charge' + (known ? '' : ' indet');
    if (known) {
      var segs = ch.children, filled = pct * SEGS, accent = t.direction === 'send' ? VOLT : ARC;
      for (var i = 0; i < segs.length; i++) {
        var a = Math.max(0, Math.min(1, filled - i));
        segs[i].style.backgroundColor = a > 0 ? accent : '';
        segs[i].style.opacity = a > 0 ? String(0.35 + 0.65 * a) : '1';
      }
    }
    $('x-file').innerHTML = t.fileName ? fname(t.fileName) : '…';
    $('x-cnt').textContent = (t.index + 1) + ' / ' + t.count;
    $('x-speed').textContent = t.speed > 0 ? fmtSize(t.speed) + '/ث' : '—';
    $('x-done').textContent = fmtSize(t.done);
    $('x-of').textContent = known ? 'من ' + fmtSize(t.total) : '';
    $('x-eta').textContent = known && t.speed > 0 ? fmtDur((t.total - t.done) / t.speed) : '—';
  }

  // ───────── نافذة الموافقة ─────────
  function showOffer() {
    var o = S.offer, ov = $('overlay');
    if (!o) { ov.classList.remove('on'); ov.innerHTML = ''; return; }
    S.trust = false;
    ov.innerHTML = '<div class="dialog slash bordered"><h2>' + esc(o.peerName) + ' يريد أن يرسل لك</h2>' +
      '<div class="lead">' + num(o.count) + ' ملف • ' + esc(fmtSize(o.total)) + ' • ' + platLabel(o.platform) + '</div>' +
      '<div class="list">' + o.files.map(function (f) { return '<div class="li">' + ftag(f.name) + '<span class="ellipsis">' + fname(f.name) + '</span></div>'; }).join('') +
      (o.more ? '<div class="mute" style="font-size:13px">و ' + num(o.more) + ' ملفات أخرى</div>' : '') + '</div>' +
      '<div class="check" data-act="toggleTrust" role="checkbox" tabindex="0"><span class="box" id="trustBox"></span>اسمح دائماً لهذا الجهاز (بدون سؤال)</div>' +
      '<div class="btns"><button class="btn arc" data-act="accept">قبول</button><button class="btn ghost" data-act="reject">رفض</button></div></div>';
    ov.classList.add('on');
  }

  // ───────── إجراءات ─────────
  function addFiles(infos) {
    var seen = {}; S.queue.forEach(function (f) { seen[f.path] = 1; });
    infos.forEach(function (f) { if (!seen[f.path]) { S.queue.push(f); seen[f.path] = 1; } });
    S.tab = 'send'; renderMain();
  }
  function doSend() {
    var peer = selPeer(); if (!peer || !S.queue.length) return;
    var paths = S.queue.map(function (f) { return f.path; });
    S.lastSend = { peerId: peer.id, paths: paths };
    api.send({ peerId: peer.id, paths: paths }).then(function (r) {
      if (r && r.error) toast(r.error); else S.queue = [];
    });
  }
  var actions = {
    tab: function (el) { S.tab = el.dataset.tab; renderMain(); },
    selectPeer: function (el) { S.selected = el.dataset.id; S.tab = 'send'; renderPeers(); if (S.transfer.phase === 'idle') renderMain(); },
    refresh: function () { api.refresh(); toast('نبحث عن الأجهزة…'); },
    pick: function () { api.pickFiles().then(function (infos) { if (infos && infos.length) addFiles(infos); }); },
    removeFile: function (el) { S.queue.splice(Number(el.dataset.i), 1); renderMain(); },
    send: doSend,
    cancel: function () { api.cancel(); },
    dismiss: function () { api.dismissTransfer(); },
    retry: function () {
      if (!S.lastSend) return;
      api.dismissTransfer().then(function () { return api.send(S.lastSend); }).then(function (r) { if (r && r.error) toast(r.error); });
    },
    openFolder: function () { api.openFolder(); },
    openFile: function (el) { var f = S.received[Number(el.dataset.i)]; if (f) api.openFile(f.path); },
    reveal: function (el) { var f = S.received[Number(el.dataset.i)]; if (f) api.reveal(f.path); },
    editName: function () { S.editingName = true; renderSelf(); },
    accept: function () { if (S.offer) api.respondOffer({ id: S.offer.id, accept: true, trust: S.trust }); S.offer = null; showOffer(); },
    reject: function () { if (S.offer) api.respondOffer({ id: S.offer.id, accept: false, trust: false }); S.offer = null; showOffer(); },
    toggleTrust: function () {
      S.trust = !S.trust; var b = $('trustBox');
      b.className = 'box' + (S.trust ? ' on' : ''); b.innerHTML = S.trust ? ic('check') : '';
    }
  };
  document.addEventListener('click', function (e) {
    var el = e.target.closest('[data-act]');
    if (el && actions[el.dataset.act]) actions[el.dataset.act](el);
  });
  document.addEventListener('keydown', function (e) {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.dataset && e.target.dataset.act === 'pick') { e.preventDefault(); actions.pick(); }
  });

  // سحب وإفلات الملفات
  var dragDepth = 0;
  function hasFiles(e) { return e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types || [], 'Files') >= 0; }
  window.addEventListener('dragenter', function (e) { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; $('dropveil').classList.add('on'); });
  window.addEventListener('dragover', function (e) { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener('dragleave', function (e) { if (!hasFiles(e)) return; dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $('dropveil').classList.remove('on'); });
  window.addEventListener('drop', function (e) {
    e.preventDefault(); dragDepth = 0; $('dropveil').classList.remove('on');
    if (!hasFiles(e)) return;
    if (S.transfer.phase !== 'idle') { toast('انتظر انتهاء النقل الجاري'); return; }
    var paths = Array.prototype.map.call(e.dataTransfer.files, function (f) { return f.path; }).filter(Boolean);
    if (!selPeer()) {
      if (S.peers.length === 1) S.selected = S.peers[0].id;
      else { toast(S.peers.length ? 'اختر جهازاً من القائمة أولاً' : 'لا توجد أجهزة قريبة بعد'); return; }
      renderPeers();
    }
    api.statFiles(paths).then(function (infos) { if (infos.length) addFiles(infos); else toast('اختر ملفات وليس مجلدات'); });
  });

  // ───────── الأحداث القادمة من المحرك ─────────
  function setPeers(list) {
    S.peers = list;
    if (S.selected && !selPeer()) S.selected = null;
    if (!S.selected && list.length === 1) S.selected = list[0].id;
    renderPeers();
    if (S.transfer.phase === 'idle' && S.tab === 'send') renderMain();
  }
  function loadReceived() { return api.listReceived().then(function (l) { S.received = l; if (S.transfer.phase === 'idle') renderMain(); }); }

  api.onPeers(setPeers);
  api.onSelf(function (s) { S.self = s; if (!S.editingName) renderSelf(); });
  api.onTransfer(function (t) {
    var changed = t.phase !== S.transfer.phase || t.direction !== S.transfer.direction;
    S.transfer = t;
    if (changed) { if (t.phase === 'idle') renderMain(); else renderTransfer(); if (t.phase === 'done') loadReceived(); } else updateProgress();
  });
  api.onOffer(function (o) { S.offer = o; showOffer(); });
  api.onOfferClosed(function (id) { if (S.offer && S.offer.id === id) { S.offer = null; showOffer(); } });
  api.onReceived(function () { loadReceived(); });

  api.getState().then(function (st) {
    S.self = st.self; S.transfer = st.transfer;
    renderSelf(); setPeers(st.peers); renderMain(); loadReceived();
    if (st.offers && st.offers.length) { S.offer = st.offers[0]; showOffer(); }
  });
})();
