/*
 * SUPER_NEKO.exe × そうじマップ 共通処理
 * 3つのページ(index / vote / admin)で共通の、ログイン・Firestoreとの同期・
 * ポイント計算・場所の集計・メニューをまとめています。
 * 各ページの js は、最後に boot({...}) を呼んで開始します。
 */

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
const EXEMPT_AT = 50;     // この点数で掃除免除1回(Firestoreのルールにも 50 / 49 が書かれています)
const ROUND_VOTER_PT = 1; // 人への投票: 投票した人に入る点数
const ROUND_WIN_PT = 5;   // 人への投票: 最多票の人に入る点数
// 場所への投票は +1pt 固定です(ルールの仕様)
// ================

const $ = id => document.getElementById(id);
const names = [];
for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) names.push("ABCD"[c] + (r + 1));

const me = { id: "", name: "" };
const state = {
  blocks: {}, votes: [], users: {}, personVotes: {},
  meta: { number: 1, lastResult: "" }, logs: []
};
const configured = firebaseConfig.apiKey !== "YOUR_API_KEY";
let db = null, started = false, logsStarted = false;
let isAdmin = false;
let adminState = null;   // null=確認中, true=管理者, false=管理者ではない
let PAGE = { id: "", listen: [] };

function say(t) { $("toast").textContent = t; }
function showBanner(msg) { $("banner").textContent = msg; $("banner").hidden = false; }
function esc(s) { return String(s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])); }
function nameOf(uid) { return state.users[uid] ? state.users[uid].name : "(退会済み)"; }
function byName(a, b) { return a[1].name.localeCompare(b[1].name, "ja"); }
// 名前やポイントが欠けている古いデータも、安全に扱えるように整える
function normUser(d) {
  d = d || {};
  return { name: d.name || "名無し", points: d.points || 0, exemptions: d.exemptions || 0 };
}
function myUser() { return state.users[me.id] || { points: 0, exemptions: 0 }; }

// ===== メニュー(ページ間の移動) =====
const PAGES = [
  { id: "index", label: "場所投票" },
  { id: "vote", label: "投票所" },
  { id: "admin", label: "管理画面", adminOnly: true }
];
// 1ファイル版(○○_single.html)でも、同じ名前のページ同士でつながるようにします
const PAGE_SUFFIX = /_single\.html$/.test(location.pathname) ? "_single" : "";

function buildMenu() {
  $("menu").innerHTML = "<h2>&lt;&lt;メニュー&gt;&gt;</h2>"
    + PAGES.map(p => `<a id="menu-${p.id}" href="${p.id}${PAGE_SUFFIX}.html" class="${p.id === PAGE.id ? "current" : ""}"${p.adminOnly ? " hidden" : ""}>${p.label}</a>`).join("")
    + '<div class="side-note">SYSTEM<br>ONLINE...</div>'
    + '<p class="small">データはクラウド(Firestore)に保存され、みんなで共有されます。</p>';
}

// ===== ポイント計算(画面に依存しない部分) =====
// 点数を加減します。EXEMPT_AT 以上になったら免除を1回付けて 0pt に戻します(0未満は0で止めます)
function addPoints(u, amount) {
  let points = Math.max(0, (u.points || 0) + amount);
  let exemptions = u.exemptions || 0;
  let reached = 0;
  if (points >= EXEMPT_AT) { reached = points; exemptions += 1; points = 0; }
  return { points, exemptions, reached };
}

// ラウンドの集計。users: {uid:{name,points,exemptions}}, votes: [{from,to}]
function computeRound(users, votes) {
  const counts = {};
  Object.keys(users).forEach(id => counts[id] = 0);
  votes.forEach(v => { counts[v.to] += 1; });
  const max = Math.max(0, ...Object.values(counts));
  const winners = max > 0 ? Object.keys(counts).filter(id => counts[id] === max) : [];
  const next = {}, touched = new Set(), logs = [];
  Object.keys(users).forEach(id => { next[id] = { ...users[id] }; });
  const give = (id, amount, reason) => {
    const n = addPoints(next[id], amount);
    next[id] = { ...next[id], points: n.points, exemptions: n.exemptions };
    touched.add(id);
    if (n.reached) logs.push([next[id].name, `${EXEMPT_AT}pt到達:掃除一回免除 +1(${n.reached}ptをリセット)`]);
    logs.push([next[id].name, `+${amount}pt ${reason}`]);
  };
  votes.forEach(v => give(v.from, ROUND_VOTER_PT, "投票参加"));
  winners.forEach(id => give(id, ROUND_WIN_PT, "最多票ボーナス"));
  return { counts, winners, next, touched: [...touched], logs };
}

// ===== Firestore =====
function startListening() {
  if (started) return;
  started = true;
  const fail = e => say("通信エラー: " + e.message);
  const want = n => PAGE.listen.includes(n);
  if (want("blocks")) db.collection("blocks").onSnapshot(s => { state.blocks = {}; s.forEach(d => state.blocks[d.id] = d.data()); refresh(); }, fail);
  if (want("votes")) db.collection("votes").onSnapshot(s => { state.votes = s.docs.map(d => d.data()); refresh(); }, fail);
  if (want("users")) db.collection("users").onSnapshot(s => { state.users = {}; s.forEach(d => state.users[d.id] = normUser(d.data())); refresh(); }, fail);
  if (want("personVotes")) db.collection("personVotes").onSnapshot(s => { state.personVotes = {}; s.forEach(d => state.personVotes[d.id] = d.data()); refresh(); }, fail);
  if (want("meta")) db.collection("meta").doc("round").onSnapshot(d => {
    state.meta = d.exists ? { number: d.data().number || 1, lastResult: d.data().lastResult || "" } : { number: 1, lastResult: "" };
    refresh();
  }, fail);
}
function startLogs() {
  if (logsStarted || !PAGE.listen.includes("logs")) return;
  logsStarted = true;
  db.collection("logs").orderBy("date", "desc").limit(30)
    .onSnapshot(s => { state.logs = s.docs.map(d => d.data()); refresh(); }, e => say("履歴を読み込めません: " + e.message));
}
const logRef = () => db.collection("logs").doc();
const logEntry = (person, detail) => ({ date: Date.now(), person: String(person || "名無し"), detail: String(detail || "") });

async function ensureUser(user) {
  try {
    const ref = db.collection("users").doc(user.uid);
    const snap = await ref.get();
    if (snap.exists) {
      me.name = snap.data().name || "";
    } else {
      me.name = (user.displayName || (user.email || "").split("@")[0] || "名無し").slice(0, 20);
      await ref.set({ name: me.name, points: 0, exemptions: 0 });
    }
    $("name").value = me.name;
  } catch (e) {
    say("参加者の登録に失敗しました: " + e.message);
  }
}

// 画面の共通部分(ポイント表示)を更新して、ページごとの描画を呼ぶ
function refresh() {
  const u = myUser();
  $("pts").textContent = (u.points || 0) + " pt / 免除" + (u.exemptions || 0) + "回";
  if (typeof renderPage === "function") renderPage();
}

// ===== 管理者 =====
// 管理者は Firestore の admins コレクション(ドキュメントID=メールアドレス)で決まります。
// ここでの判定は表示の切り替え用で、実際の制限は Firestore のルールが行います。
function setAdmin(v) {
  isAdmin = v;
  adminState = v;
  $("menu-admin").hidden = !v;
  if (v) startLogs();
  refresh();
}
function checkAdmin(user) {
  adminState = null; isAdmin = false;
  if (!user.email) { setAdmin(false); return; }
  db.collection("admins").doc(user.email).get()
    .then(d => setAdmin(d.exists))
    .catch(() => setAdmin(false));
}

function ready() {
  if (!db) { say("先にFirebaseを設定してください"); return false; }
  if (!me.id) { say("ログイン中です。少し待ってからもう一度押してください"); return false; }
  return true;
}
function needAdmin() {
  if (!db || !isAdmin) { say("この操作は、管理者だけができます"); return false; }
  return true;
}

// 選択肢を作り直しても、選んでいた値は残す
function fillSelect(sel, entries, emptyText) {
  const cur = sel.value;
  sel.innerHTML = entries.length
    ? entries.map(([id, u]) => `<option value="${esc(id)}">${esc(u.name)}</option>`).join("")
    : `<option value="">${emptyText}</option>`;
  if (entries.some(([id]) => id === cur)) sel.value = cur;
}

// 今回のラウンドの有効な投票
function roundVotes() {
  const n = state.meta.number;
  return Object.entries(state.personVotes)
    .filter(([from, v]) => v.round === n && state.users[from] && state.users[v.to])
    .map(([from, v]) => ({ from, to: v.to }));
}

// ===== 場所の集計 =====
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
// 今期の票数。掃除済みにしても減らない(順位の決定用)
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

// マップ(4×4)を描く。mode: "vote" / "result" / "admin"
function build(id, handler, mode) {
  const g = $(id); g.innerHTML = "";
  const pinks = mode === "result" ? pinkSet() : null;
  names.forEach(nm => {
    const b = document.createElement("button");
    const d = days(nm), dt = d === null ? "未記録" : d + "日";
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

// ===== 時計 =====
function startClock() {
  const el = $("clock");
  const tick = () => { el.textContent = `現在時刻は、${new Date().toLocaleTimeString("ja-JP")} だお。`; };
  tick();
  setInterval(tick, 1000);
}

// ===== 表示名の変更 =====
$("name").addEventListener("change", async e => {
  if (!db || !me.id) return;
  const nm = e.target.value.trim().slice(0, 20);
  if (!nm) { e.target.value = me.name; say("表示名を入力してください"); return; }
  try {
    await db.runTransaction(async tx => {
      const ref = db.collection("users").doc(me.id);
      const s = await tx.get(ref);
      const u = normUser(s.data());
      tx.set(ref, { name: nm, points: u.points, exemptions: u.exemptions });
    });
    me.name = nm; say("表示名を変更しました");
  } catch (err) { say("変更に失敗しました: " + err.message); }
});

// ===== 開始(各ページの最後に呼びます) =====
// page: { id: "index" | "vote" | "admin", listen: ["blocks","votes","users","personVotes","meta","logs"] }
function boot(page) {
  PAGE = page;
  buildMenu();
  startClock();
  if (!configured) { $("banner").hidden = false; refresh(); return; }

  firebase.initializeApp(firebaseConfig);
  db = firebase.firestore();
  const auth = firebase.auth();
  auth.languageCode = "ja";
  const provider = new firebase.auth.GoogleAuthProvider();

  auth.onAuthStateChanged(async user => {
    $("login").hidden = !!user;
    $("menu").hidden = !user;
    $("app").hidden = !user;
    if (user) {
      me.id = user.uid;
      startListening();
      checkAdmin(user);
      await ensureUser(user);
    } else {
      me.id = ""; me.name = ""; $("name").value = "";
      adminState = null; isAdmin = false;
      $("menu-admin").hidden = true;
    }
    refresh();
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
