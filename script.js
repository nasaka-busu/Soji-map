// ===== 設定 =====
// apiKey だけ、Firebaseコンソールの値に書き換えてください(他の値もコンソールの表示と見比べて確認)
const firebaseConfig = {
  apiKey: "AIzaSyDdlgR4e4wW-IWSWn9GW12MfNc82OxzQhw",
  authDomain: "soji-map.firebaseapp.com",
  projectId: "soji-map",
  appId: "1:791879190531:web:1df919c600d2ebb43ea636"
};
const TOP_N = 3;          // ピンクにするブロック数(同票は全部ピンク)
const STALE_DAYS = 7;     // 青にする放置日数
const RESET_DAY = 4;      // 週の切り替え曜日(0=日, 1=月, 2=火, 3=水, 4=木, 5=金, 6=土)
// ================

const $ = id => document.getElementById(id);
const names = [];
for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) names.push("ABCD"[c] + (r + 1));

const store = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
};
// id は Google ログインで決まる uid。表示名は uid ごとにこの端末へ覚えておく
const me = { id: "", name: "" };
$("name").addEventListener("change", e => {
  me.name = e.target.value.trim();
  if (me.id) store.set("souji_name_" + me.id, me.name);
  render();
});

const state = { blocks: {}, votes: [], users: {} };
const configured = firebaseConfig.apiKey !== "YOUR_API_KEY";
let db = null, started = false, isAdmin = false;

function showBanner(msg) { $("banner").textContent = msg; $("banner").hidden = false; }

function startListening() {
  if (started) return;
  started = true;
  const fail = e => say("通信エラー: " + e.message);
  db.collection("blocks").onSnapshot(snap => {
    state.blocks = {}; snap.forEach(d => state.blocks[d.id] = d.data()); render();
  }, fail);
  db.collection("votes").onSnapshot(snap => {
    state.votes = snap.docs.map(d => d.data()); render();
  }, fail);
  db.collection("users").onSnapshot(snap => {
    state.users = {}; snap.forEach(d => state.users[d.id] = d.data()); render();
  }, fail);
}

if (!configured) {
  $("banner").hidden = false;
} else {
  firebase.initializeApp(firebaseConfig);
  db = firebase.firestore();
  const auth = firebase.auth();
  auth.languageCode = "ja";
  const provider = new firebase.auth.GoogleAuthProvider();

  auth.onAuthStateChanged(user => {
    $("login").hidden = !!user;
    $("app").hidden = !user;
    if (user) {
      me.id = user.uid;
      me.name = store.get("souji_name_" + user.uid) || (user.displayName || "").slice(0, 20);
      $("name").value = me.name;
      if (me.name) store.set("souji_name_" + user.uid, me.name);
      startListening();
      checkAdmin(user);
    } else {
      me.id = ""; me.name = ""; $("name").value = "";
      setAdmin(false);
    }
    render();
  });

  $("btn-login").onclick = () => {
    say("");
    auth.signInWithPopup(provider).catch(e => {
      if (e.code === "auth/popup-closed-by-user" || e.code === "auth/cancelled-popup-request") return;
      const hint = {
        "auth/operation-not-allowed": "FirebaseコンソールのAuthenticationで、Googleログインを有効にしてください。",
        "auth/unauthorized-domain": "Authenticationの設定の「承認済みドメイン」に、このサイトのドメインを追加してください。",
        "auth/popup-blocked": "ブラウザのポップアップを許可して、もう一度押してください。"
      }[e.code] || "";
      showBanner("ログインに失敗しました(" + e.code + ")。" + hint);
    });
  };
  $("btn-logout").onclick = () => auth.signOut();
}

// ----- 管理者 -----
// 管理者は Firestore の admins コレクション(ドキュメントID=メールアドレス)で決まります。
// ここでの判定は表示の切り替え用で、実際の制限は Firestore のルールが行います。
function setAdmin(v) {
  isAdmin = v;
  $("tab-admin").hidden = !v;
  if (!v && !$("admin").hidden) showTab("vote");
  render();
}
function checkAdmin(user) {
  setAdmin(false);
  if (!user.email) return;
  db.collection("admins").doc(user.email).get()
    .then(d => setAdmin(d.exists))
    .catch(() => setAdmin(false));
}
function showTab(t) {
  document.querySelectorAll("nav button").forEach(b => b.setAttribute("aria-selected", b.dataset.tab === t));
  ["vote", "result", "admin"].forEach(x => $(x).hidden = x !== t);
  say("");
}

// ----- 集計 -----
function periodStart() {
  const d = new Date(); d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() - RESET_DAY + 7) % 7)); // 直近の切り替え曜日の0時
  return d.getTime();
}
function cleanedAt(nm) { return (state.blocks[nm] && state.blocks[nm].lastCleanedAt) || 0; }
function since(nm) { return Math.max(periodStart(), cleanedAt(nm)); }
function count(nm) { return state.votes.filter(v => v.blockId === nm && v.createdAt > since(nm)).length; }
function voted(nm) { return !!me.id && state.votes.some(v => v.blockId === nm && v.userId === me.id && v.createdAt > since(nm)); }
function days(nm) {
  const t = cleanedAt(nm);
  return t ? Math.floor((Date.now() - t) / 86400000) : null;
}
// 今期(切り替え曜日から)の票数。掃除済みにしても減らない(順位の決定用)
function periodCount(nm) { return state.votes.filter(v => v.blockId === nm && v.createdAt > periodStart()).length; }
// ピンク候補: 今期の票数が上位 TOP_N 位以内のブロック(同票は全部含む)
function pinkSet() {
  const counts = names.map(periodCount).filter(c => c > 0).sort((a, b) => b - a);
  if (!counts.length) return new Set();
  const threshold = counts[Math.min(TOP_N, counts.length) - 1];
  return new Set(names.filter(n => periodCount(n) >= threshold));
}
function level(nm, pinks) {
  // 今期に掃除済みのブロックは、ピンクから外れる(次の順位のブロックは繰り上がらない)
  if (pinks.has(nm) && cleanedAt(nm) < periodStart()) return "pink";
  const d = days(nm);
  if (d === null || d >= STALE_DAYS) return "blue";
  return "";
}

// ----- 表示 -----
function say(t) { $("toast").textContent = t; }

function build(id, handler, mode) {
  const g = $(id); g.innerHTML = "";
  const pinks = mode === "result" ? pinkSet() : null;
  names.forEach(nm => {
    const b = document.createElement("button");
    const d = days(nm), dt = d === null ? "記録なし" : d + "日";
    const mine = mode === "vote" && voted(nm);
    b.className = "cell" + (mode === "result" ? " " + level(nm, pinks) : "") + (mine ? " mine" : "");
    b.setAttribute("aria-label", nm + "ブロック" + (mine ? "(投票済み。タップで取り消し)" : ""));
    b.innerHTML = mode === "result"
      ? `<small>${nm}</small><span class="n">${count(nm)}票</span><small>${dt}</small>`
      : mode === "vote"
        ? `<small>${nm}</small><span class="n">${count(nm)}</span>${mine ? '<small class="chk">✓投票済</small>' : ""}`
        : `<small>${nm}</small><span class="n">${dt}</span>`;
    b.onclick = () => handler(nm);
    g.appendChild(b);
  });
}

function render() {
  const mine = state.users[me.id];
  $("pts").textContent = (mine ? mine.points : 0) + " pt";
  build("g-vote", toggleVote, "vote");
  build("g-result", nm => say(`${nm}: ${count(nm)}票 / ${days(nm) === null ? "掃除の記録なし" : days(nm) + "日掃除なし"}`), "result");
  build("g-admin", clean, "admin");
}

// ----- 操作 -----
function ready() {
  if (!db) { say("先にFirebaseを設定してください"); return false; }
  if (!me.id) { say("ログイン中です。少し待ってからもう一度押してください"); return false; }
  return true;
}

function toggleVote(nm) {
  if (!ready()) return;
  if (voted(nm)) cancelVote(nm); else vote(nm);
}

function vote(nm) {
  if (!me.name) { say("先に名前を入力してください"); $("name").focus(); return; }
  const batch = db.batch();
  batch.set(db.collection("votes").doc(nm + "_" + me.id),
    { blockId: nm, userId: me.id, createdAt: Date.now() });
  batch.set(db.collection("users").doc(me.id),
    { name: me.name, points: firebase.firestore.FieldValue.increment(1) }, { merge: true });
  batch.commit().then(() => say(nm + "に投票しました +1pt"))
    .catch(e => say("投票に失敗しました: " + e.message));
}

function cancelVote(nm) {
  const mine = state.users[me.id];
  if (!mine || mine.points < 1) { say("取り消せませんでした"); return; }
  const batch = db.batch();
  batch.delete(db.collection("votes").doc(nm + "_" + me.id));
  batch.set(db.collection("users").doc(me.id),
    { name: mine.name, points: firebase.firestore.FieldValue.increment(-1) }, { merge: true });
  batch.commit().then(() => say(nm + "への投票を取り消しました -1pt"))
    .catch(e => say("取り消しに失敗しました: " + e.message));
}

function clean(nm) {
  if (!ready()) return;
  if (!isAdmin) { say("掃除済みにできるのは、管理者だけです"); return; }
  db.collection("blocks").doc(nm).set({ lastCleanedAt: Date.now() })
    .then(() => say(nm + "を掃除済みにしました"))
    .catch(e => say("保存に失敗しました: " + e.message));
}

document.querySelectorAll("nav button").forEach(btn => btn.onclick = () => showTab(btn.dataset.tab));
render();

// ===== 隠し機能: 逆ポーランド記法(RPN)電卓 =====
// コナミコマンド(↑↑↓↓←→←→BA)を入力すると開く。スマホでは、画面を ↑↑↓↓←→←→ の順にスワイプ
(function () {
  const CODE = ["ArrowUp", "ArrowUp", "ArrowDown", "ArrowDown", "ArrowLeft", "ArrowRight", "ArrowLeft", "ArrowRight", "b", "a"];
  const SWIPES = CODE.slice(0, 8), MIN_SWIPE = 40;
  const box = $("rpn"), stackEl = $("rpn-stack"), entryEl = $("rpn-entry"), msgEl = $("rpn-msg");
  let stack = [], entry = "";

  const bin = {
    "+": (a, b) => a + b, "-": (a, b) => a - b, "*": (a, b) => a * b,
    "/": (a, b) => { if (b === 0) throw "0では割れません"; return a / b; },
    "^": (a, b) => Math.pow(a, b)
  };
  const keys = [
    ["AC", "ac"], ["⌫", "back"], ["DROP", "drop"], ["SWAP", "swap"],
    ["7"], ["8"], ["9"], ["÷", "/", "op"],
    ["4"], ["5"], ["6"], ["×", "*", "op"],
    ["1"], ["2"], ["3"], ["−", "-", "op"],
    ["0"], ["."], ["√", "sqrt"], ["^", "^", "op"],
    ["ENTER", "enter", "op wide"], ["+", "+", "op"]
  ];
  const fmt = n => String(parseFloat(n.toPrecision(12)));

  function draw() {
    const rows = [];
    for (let i = 4; i >= 1; i--) {
      const v = stack[stack.length - i];
      rows.push(`<div class="row"><span>${i}:</span><b>${v === undefined ? "" : fmt(v)}</b></div>`);
    }
    stackEl.innerHTML = rows.join("");
    entryEl.textContent = entry || "0";
  }
  function commit() {
    if (entry && entry !== ".") stack.push(Number(entry));
    entry = "";
  }
  function press(k) {
    msgEl.textContent = "";
    try {
      if (/^[0-9]$/.test(k)) {
        if (entry.replace(".", "").length < 15) entry = entry === "0" ? k : entry + k;
      } else if (k === ".") {
        if (!entry.includes(".")) entry = (entry || "0") + ".";
      } else if (k === "enter") {
        if (entry) commit(); else if (stack.length) stack.push(stack[stack.length - 1]);
      } else if (k === "back") {
        entry = entry.slice(0, -1);
      } else if (k === "ac") {
        stack = []; entry = "";
      } else if (k === "drop") {
        if (entry) entry = ""; else stack.pop();
      } else if (k === "swap") {
        commit();
        if (stack.length < 2) throw "数が2つ必要です";
        stack.push(stack.pop(), stack.pop());
      } else if (k === "sqrt") {
        commit();
        if (!stack.length) throw "数が1つ必要です";
        const a = stack.pop();
        if (a < 0) { stack.push(a); throw "負の数の平方根は計算できません"; }
        stack.push(Math.sqrt(a));
      } else if (bin[k]) {
        commit();
        if (stack.length < 2) throw "数が2つ必要です";
        const b = stack.pop(), a = stack.pop();
        let r;
        try { r = bin[k](a, b); } catch (e) { stack.push(a, b); throw e; }
        if (!isFinite(r)) { stack.push(a, b); throw "計算できません"; }
        stack.push(r);
      }
    } catch (e) { msgEl.textContent = typeof e === "string" ? e : "エラー"; }
    draw();
  }

  const keyEl = $("rpn-keys");
  keys.forEach(([label, k, cls]) => {
    const b = document.createElement("button");
    b.textContent = label;
    if (cls) b.className = cls;
    b.onclick = () => press(k || label);
    keyEl.appendChild(b);
  });

  function open() { stack = []; entry = ""; msgEl.textContent = ""; draw(); box.hidden = false; $("rpn-close").focus(); }
  function close() { box.hidden = true; }
  $("rpn-close").onclick = close;
  box.addEventListener("click", e => { if (e.target === box) close(); });

  document.addEventListener("keydown", e => {
    if (box.hidden || e.ctrlKey || e.metaKey || e.altKey) return;
    let k = null;
    if (/^[0-9]$/.test(e.key) || "+-*/^.".includes(e.key) && e.key.length === 1) k = e.key;
    else if (e.key === "Enter" || e.key === " ") k = "enter";
    else if (e.key === "Backspace") k = "back";
    else if (e.key === "Escape") { close(); e.preventDefault(); return; }
    else if (e.key === "Tab") return;
    if (k) { e.preventDefault(); press(k); }
  });

  // 起動: コナミコマンド(キーボード)
  let seq = 0;
  function feed(k, code) {
    if (!box.hidden) { seq = 0; return; }
    seq = k === code[seq] ? seq + 1 : (k === code[0] ? 1 : 0);
    if (seq === code.length) { seq = 0; open(); }
  }
  document.addEventListener("keydown", e => {
    if (/^(INPUT|TEXTAREA)$/.test(e.target.tagName)) return;
    feed(e.key.length === 1 ? e.key.toLowerCase() : e.key, CODE);
  });

  // 起動: スワイプ版(スマホ用)
  let sx = 0, sy = 0, sw = 0;
  document.addEventListener("touchstart", e => {
    if (e.touches.length === 1) { sx = e.touches[0].clientX; sy = e.touches[0].clientY; }
  }, { passive: true });
  document.addEventListener("touchend", e => {
    const t = e.changedTouches[0], dx = t.clientX - sx, dy = t.clientY - sy;
    if (Math.max(Math.abs(dx), Math.abs(dy)) < MIN_SWIPE) return; // タップは無視(順番はリセットしない)
    const d = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "ArrowRight" : "ArrowLeft") : (dy > 0 ? "ArrowDown" : "ArrowUp");
    if (!box.hidden) { sw = 0; return; }
    sw = d === SWIPES[sw] ? sw + 1 : (d === SWIPES[0] ? 1 : 0);
    if (sw === SWIPES.length) { sw = 0; open(); }
  }, { passive: true });
})();