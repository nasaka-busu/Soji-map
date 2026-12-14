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
let db = null, started = false, logsStarted = false, isAdmin = false;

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

// ===== Firebase =====
function startListening() {
  if (started) return;
  started = true;
  const fail = e => say("通信エラー: " + e.message);
  db.collection("blocks").onSnapshot(s => { state.blocks = {}; s.forEach(d => state.blocks[d.id] = d.data()); render(); }, fail);
  db.collection("votes").onSnapshot(s => { state.votes = s.docs.map(d => d.data()); render(); }, fail);
  db.collection("users").onSnapshot(s => { state.users = {}; s.forEach(d => state.users[d.id] = normUser(d.data())); render(); }, fail);
  db.collection("personVotes").onSnapshot(s => { state.personVotes = {}; s.forEach(d => state.personVotes[d.id] = d.data()); render(); }, fail);
  db.collection("meta").doc("round").onSnapshot(d => {
    state.meta = d.exists ? { number: d.data().number || 1, lastResult: d.data().lastResult || "" } : { number: 1, lastResult: "" };
    render();
  }, fail);
}
function startLogs() {
  if (logsStarted) return;
  logsStarted = true;
  db.collection("logs").orderBy("date", "desc").limit(30)
    .onSnapshot(s => { state.logs = s.docs.map(d => d.data()); render(); }, e => say("履歴を読み込めません: " + e.message));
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

if (!configured) {
  $("banner").hidden = false;
} else {
  firebase.initializeApp(firebaseConfig);
  db = firebase.firestore();
  const auth = firebase.auth();
  auth.languageCode = "ja";
  const provider = new firebase.auth.GoogleAuthProvider();

  auth.onAuthStateChanged(async user => {
    $("login").hidden = !!user;
    $("tabs").hidden = !user;
    $("app").hidden = !user;
    if (user) {
      me.id = user.uid;
      startListening();
      checkAdmin(user);
      await ensureUser(user);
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

$("name").addEventListener("change", async e => {
  if (!db || !me.id) return;
  const nm = e.target.value.trim().slice(0, 20);
  if (!nm) { e.target.value = me.name; say("表示名を入力してください"); return; }
  try {
    await db.runTransaction(async tx => {
      const ref = db.collection("users").doc(me.id);
      const s = await tx.get(ref);
      const u = normUser(s.data());
      tx.set(ref, { name: nm, points: u.points || 0, exemptions: u.exemptions || 0 });
    });
    me.name = nm; say("表示名を変更しました");
  } catch (err) { say("変更に失敗しました: " + err.message); }
});

// ----- 管理者 -----
// 管理者は Firestore の admins コレクション(ドキュメントID=メールアドレス)で決まります。
// ここでの判定は表示の切り替え用で、実際の制限は Firestore のルールが行います。
function setAdmin(v) {
  isAdmin = v;
  $("tab-admin").hidden = !v;
  if (!v && !$("admin").hidden) showTab("vote");
  if (v) startLogs();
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
  ["vote", "result", "people", "points", "admin"].forEach(x => $(x).hidden = x !== t);
  say("");
}

// ----- 場所投票の集計 -----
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

// ----- 表示 -----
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

// 選択肢を作り直しても、選んでいた値は残す
function fillSelect(sel, entries, emptyText) {
  const cur = sel.value;
  sel.innerHTML = entries.length
    ? entries.map(([id, u]) => `<option value="${esc(id)}">${esc(u.name)}</option>`).join("")
    : `<option value="">${emptyText}</option>`;
  if (entries.some(([id]) => id === cur)) sel.value = cur;
}

function roundVotes() {
  const n = state.meta.number;
  return Object.entries(state.personVotes)
    .filter(([from, v]) => v.round === n && state.users[from] && state.users[v.to])
    .map(([from, v]) => ({ from, to: v.to }));
}

function renderPeople() {
  const others = Object.entries(state.users).filter(([id]) => id !== me.id).sort(byName);
  fillSelect($("candidateSelect"), others, "投票できる相手がいません");
  const mine = state.personVotes[me.id];
  const done = !!(mine && mine.round === state.meta.number);
  $("personVoteBtn").disabled = !others.length || done;
  $("personVoteBtn").textContent = done ? "今回は投票済みです" : "この人に投票する";

  const votes = roundVotes();
  const rows = Object.entries(state.users).sort(byName).map(([id, u]) =>
    `<tr><td>${esc(u.name)}</td><td>${votes.filter(v => v.to === id).length}票</td></tr>`).join("");
  $("roundStatus").innerHTML = `
    <p>第${state.meta.number}ラウンド / 投票済み:${votes.length}人</p>
    ${rows ? `<table><thead><tr><th>投票先</th><th>獲得票</th></tr></thead><tbody>${rows}</tbody></table>` : '<p class="empty">参加者がいません。</p>'}
    <p class="small">投票済み:${votes.length ? votes.map(v => esc(nameOf(v.from))).join("、") : "まだいません"}</p>`;
  $("lastResult").textContent = state.meta.lastResult ? "前回の結果:" + state.meta.lastResult : "";
}

function renderScores() {
  const rows = Object.entries(state.users).sort(byName).map(([id, u]) =>
    `<tr class="${id === me.id ? "me" : ""}"><td>${esc(u.name)}</td><td>${u.points || 0}pt</td><td>${u.exemptions || 0}回</td></tr>`).join("");
  $("scoreBoard").innerHTML = rows
    ? `<table><thead><tr><th>名前</th><th>ポイント</th><th>掃除免除</th></tr></thead><tbody>${rows}</tbody></table>`
    : '<p class="empty">参加者はまだいません。</p>';
}

function renderAdmin() {
  if (!isAdmin) return;
  const people = Object.entries(state.users).sort(byName);
  $("adminRound").innerHTML = `<p class="small">第${state.meta.number}ラウンド / 投票済み:${roundVotes().length}人</p>`;
  $("finishRoundBtn").disabled = roundVotes().length === 0;
  fillSelect($("adjustPerson"), people, "参加者がいません");
  $("peopleAdmin").innerHTML = people.length ? people.map(([id, u]) => `
    <div class="person-row"><span>${esc(u.name)} <span class="small">(${u.points || 0}pt / 免除${u.exemptions || 0}回)</span></span>
    <button class="retro danger" data-remove="${esc(id)}">削除</button></div>`).join("")
    : '<p class="empty">参加者はまだいません。</p>';
  $("exemptionAdmin").innerHTML = people.length ? people.map(([id, u]) => `
    <div class="person-row"><span>${esc(u.name)}:免除 ${u.exemptions || 0}回</span>
    <button class="retro" data-use="${esc(id)}" ${(u.exemptions || 0) < 1 ? "disabled" : ""}>免除を1回使用</button></div>`).join("")
    : '<p class="empty">参加者がいません。</p>';
  $("historyList").innerHTML = state.logs.length ? state.logs.map(l => `
    <div class="person-row"><span>${esc(l.person)}:${esc(l.detail)}</span>
    <span class="small">${new Date(l.date).toLocaleString("ja-JP")}</span></div>`).join("")
    : '<p class="empty">履歴はありません。</p>';
}

function render() {
  const u = myUser();
  $("pts").textContent = (u.points || 0) + " pt / 免除" + (u.exemptions || 0) + "回";
  build("g-vote", toggleVote, "vote");
  build("g-result", nm => say(`${nm}: ${count(nm)}票 / ${days(nm) === null ? "掃除の記録なし" : days(nm) + "日掃除なし"}`), "result");
  build("g-admin", clean, "admin");
  renderPeople();
  renderScores();
  renderAdmin();
}

// ----- 場所投票の操作 -----
function ready() {
  if (!db) { say("先にFirebaseを設定してください"); return false; }
  if (!me.id) { say("ログイン中です。少し待ってからもう一度押してください"); return false; }
  return true;
}
function needAdmin() {
  if (!db || !isAdmin) { say("この操作は、管理者だけができます"); return false; }
  return true;
}

function toggleVote(nm) {
  if (!ready()) return;
  if (voted(nm)) cancelVote(nm); else vote(nm);
}

async function vote(nm) {
  let reached = 0;
  try {
    await db.runTransaction(async tx => {
      const ref = db.collection("users").doc(me.id);
      const s = await tx.get(ref);
      const u = normUser(s.exists ? s.data() : { name: me.name });
      const n = addPoints(u, 1);
      reached = n.reached;
      tx.set(db.collection("votes").doc(nm + "_" + me.id), { blockId: nm, userId: me.id, createdAt: Date.now() });
      tx.set(ref, { name: u.name, points: n.points, exemptions: n.exemptions });
    });
    say(nm + "に投票しました +1pt" + (reached ? `(${EXEMPT_AT}pt到達!掃除免除を1回ゲットしました)` : ""));
  } catch (e) { say("投票に失敗しました: " + e.message); }
}

async function cancelVote(nm) {
  let deducted = false;
  try {
    await db.runTransaction(async tx => {
      const ref = db.collection("users").doc(me.id);
      const s = await tx.get(ref);
      tx.delete(db.collection("votes").doc(nm + "_" + me.id));
      if (s.exists && (s.data().points || 0) >= 1) {
        const u = normUser(s.data());
        tx.set(ref, { name: u.name, points: u.points - 1, exemptions: u.exemptions || 0 });
        deducted = true;
      }
    });
    say(nm + "への投票を取り消しました" + (deducted ? " -1pt" : ""));
  } catch (e) { say("取り消しに失敗しました: " + e.message); }
}

// ----- 人への投票 -----
async function votePerson() {
  if (!ready()) return;
  const to = $("candidateSelect").value;
  if (!to) { say("投票先を選んでください"); return; }
  if (to === me.id) { say("自分自身には投票できません"); return; }
  const mine = state.personVotes[me.id];
  if (mine && mine.round === state.meta.number) { say("今回はすでに投票済みです"); return; }
  try {
    await db.collection("personVotes").doc(me.id).set({ to, round: state.meta.number, createdAt: Date.now() });
    say(nameOf(to) + "さんに投票しました");
  } catch (e) { say("投票に失敗しました: " + e.message); }
}

// ----- 管理者の操作 -----
async function finishRound() {
  if (!needAdmin()) return;
  if (!confirm("投票を締め切って、ポイントを反映しますか?")) return;
  let summary = "";
  try {
    await db.runTransaction(async tx => {
      const mref = db.collection("meta").doc("round");
      const ms = await tx.get(mref);
      const number = ms.exists ? (ms.data().number || 1) : 1;
      const ids = Object.keys(state.users);
      const usnaps = await Promise.all(ids.map(id => tx.get(db.collection("users").doc(id))));
      const vsnaps = await Promise.all(ids.map(id => tx.get(db.collection("personVotes").doc(id))));
      const users = {};
      usnaps.forEach(s => { if (s.exists) users[s.id] = normUser(s.data()); });
      const votes = [];
      vsnaps.forEach(s => {
        if (s.exists && s.data().round === number && users[s.id] && users[s.data().to]) votes.push({ from: s.id, to: s.data().to });
      });
      if (!votes.length) throw new Error("今回の投票がありません");
      const r = computeRound(users, votes);
      r.touched.forEach(id => {
        const u = r.next[id];
        tx.set(db.collection("users").doc(id), { name: u.name, points: u.points, exemptions: u.exemptions || 0 });
      });
      r.logs.forEach(([person, detail]) => tx.set(logRef(), logEntry(person, detail)));
      const winnerNames = r.winners.map(id => users[id].name).join("、");
      summary = `第${number}ラウンド 最多票:${winnerNames}(各+${ROUND_WIN_PT}pt)/ 投票者${votes.length}人(各+${ROUND_VOTER_PT}pt)`;
      tx.set(logRef(), logEntry("ラウンド", summary));
      tx.set(mref, { number: number + 1, lastResult: summary });
    });
    say("ラウンドを確定しました。" + summary);
  } catch (e) { say("確定に失敗しました: " + e.message); }
}

async function adjustPoints() {
  if (!needAdmin()) return;
  const uid = $("adjustPerson").value;
  const amount = Number($("adjustAmount").value);
  const reason = $("adjustReason").value.trim() || "管理者による調整";
  if (!uid) { say("対象者を選んでください"); return; }
  if (!Number.isInteger(amount) || amount === 0) { say("点数は0以外の整数で入力してください"); return; }
  try {
    let name = "";
    await db.runTransaction(async tx => {
      const ref = db.collection("users").doc(uid);
      const s = await tx.get(ref);
      if (!s.exists) throw new Error("参加者が見つかりません");
      const u = normUser(s.data()); name = u.name;
      const n = addPoints(u, amount);
      tx.set(ref, { name: u.name, points: n.points, exemptions: n.exemptions });
      if (n.reached) tx.set(logRef(), logEntry(u.name, `${EXEMPT_AT}pt到達:掃除一回免除 +1(${n.reached}ptをリセット)`));
      tx.set(logRef(), logEntry(u.name, `${amount > 0 ? "+" : ""}${amount}pt ${reason}`));
    });
    $("adjustReason").value = "";
    say(name + "さんのポイントを変更しました");
  } catch (e) { say("変更に失敗しました: " + e.message); }
}

async function useExemption(uid) {
  if (!needAdmin()) return;
  const u0 = state.users[uid];
  if (!u0 || !confirm(`${u0.name}さんの掃除免除を1回使用済みにしますか?`)) return;
  try {
    await db.runTransaction(async tx => {
      const ref = db.collection("users").doc(uid);
      const s = await tx.get(ref);
      if (!s.exists || (s.data().exemptions || 0) < 1) throw new Error("免除が残っていません");
      const u = normUser(s.data());
      tx.set(ref, { name: u.name, points: u.points, exemptions: u.exemptions - 1 });
      tx.set(logRef(), logEntry(u.name, "掃除一回免除を使用"));
    });
    say(u0.name + "さんの免除を1回使用しました");
  } catch (e) { say("操作に失敗しました: " + e.message); }
}

async function removePerson(uid) {
  if (!needAdmin()) return;
  const u = state.users[uid];
  if (!u || !confirm(`${u.name}さんを参加者から削除しますか?\n今回の投票も取り消されます。`)) return;
  try {
    const b = db.batch();
    b.delete(db.collection("users").doc(uid));
    b.delete(db.collection("personVotes").doc(uid));
    b.set(logRef(), logEntry(u.name, "参加者を削除"));
    await b.commit();
    say(u.name + "さんを削除しました");
  } catch (e) { say("削除に失敗しました: " + e.message); }
}

async function clearHistory() {
  if (!needAdmin()) return;
  if (!confirm("操作履歴をすべて削除しますか?\nポイント・免除回数は残ります。")) return;
  try {
    const docs = (await db.collection("logs").get()).docs;
    for (let i = 0; i < docs.length; i += 400) {
      const b = db.batch();
      docs.slice(i, i + 400).forEach(d => b.delete(d.ref));
      await b.commit();
    }
    say("履歴を削除しました");
  } catch (e) { say("削除に失敗しました: " + e.message); }
}

async function clean(nm) {
  if (!needAdmin()) return;
  try {
    const b = db.batch();
    b.set(db.collection("blocks").doc(nm), { lastCleanedAt: Date.now() });
    b.set(logRef(), logEntry(nm + "ブロック", "掃除済みにしました"));
    await b.commit();
    say(nm + "を掃除済みにしました");
  } catch (e) { say("保存に失敗しました: " + e.message); }
}

// ----- 時計 -----
function startClock() {
  const el = $("clock");
  const tick = () => { el.textContent = `現在時刻は、${new Date().toLocaleTimeString("ja-JP")} だお。`; };
  tick();
  setInterval(tick, 1000);
}

// ----- ボタンの登録 -----
document.querySelectorAll("nav button").forEach(btn => btn.onclick = () => showTab(btn.dataset.tab));
$("personVoteBtn").onclick = votePerson;
$("finishRoundBtn").onclick = finishRound;
$("adjustBtn").onclick = adjustPoints;
$("clearHistoryBtn").onclick = clearHistory;
$("peopleAdmin").addEventListener("click", e => {
  const b = e.target.closest("[data-remove]"); if (b) removePerson(b.dataset.remove);
});
$("exemptionAdmin").addEventListener("click", e => {
  const b = e.target.closest("[data-use]"); if (b) useExemption(b.dataset.use);
});
startClock();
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

  // 電卓が開いている間のキーボード操作
  document.addEventListener("keydown", e => {
    if (box.hidden || e.ctrlKey || e.metaKey || e.altKey) return;
    let k = null;
    if (/^[0-9]$/.test(e.key) || ("+-*/^.".includes(e.key) && e.key.length === 1)) k = e.key;
    else if (e.key === "Enter" || e.key === " ") k = "enter";
    else if (e.key === "Backspace") k = "back";
    else if (e.key === "Escape") { close(); e.preventDefault(); return; }
    else if (e.key === "Tab") return;
    if (k) { e.preventDefault(); press(k); }
  });

  // 起動: コナミコマンド(キーボード)
  let seq = 0;
  document.addEventListener("keydown", e => {
    if (!box.hidden) { seq = 0; return; }
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    seq = k === CODE[seq] ? seq + 1 : (k === CODE[0] ? 1 : 0);
    if (seq === CODE.length) { seq = 0; open(); }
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