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
const ATTEND_PT = 1;      // 出勤の記録で入る点数
const LEAVE_PT = 1;       // 退勤の記録で入る点数
// 場所への投票は +1pt 固定です(ルールの仕様)
// ================

const $ = id => document.getElementById(id);
const names = [];
for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) names.push("ABCD"[c] + (r + 1));

const me = { id: "", name: "" };
const state = {
  blocks: {}, votes: [], users: {}, personVotes: {},
  meta: { number: 1, lastResult: "" }, logs: [],
  studentNos: {}, myAtt: null, attendance: [], pendingIn: [], pendingOut: []
};
const configured = firebaseConfig.apiKey !== "YOUR_API_KEY";
let db = null, started = false, logsStarted = false, isAdmin = false;
let qrShown = null, myAttKey = "", myAttUnsub = null, attUnsub = null, pendingStarted = false, awarding = false, awardAgain = false;

function say(t) { $("toast").textContent = t; }
function showBanner(msg) { $("banner").textContent = msg; $("banner").hidden = false; }
function esc(s) { return String(s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])); }
function nameOf(uid) { return state.users[uid] ? state.users[uid].name : "(退会済み)"; }
function byName(a, b) { return a[1].name.localeCompare(b[1].name, "ja"); }
// 名前やポイントが欠けている古いデータも、安全に扱えるように整える
function normUser(d) {
  d = d || {};
  return { name: d.name || "名無し", points: d.points || 0, exemptions: d.exemptions || 0, studentNo: d.studentNo || null };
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
  db.collection("studentNos").onSnapshot(s => { state.studentNos = {}; s.forEach(d => state.studentNos[d.id] = d.data().uid); render(); }, fail);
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
      tx.set(ref, { name: nm, points: u.points || 0, exemptions: u.exemptions || 0 }, { merge: true });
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
  if (v) { startLogs(); startPendingWatch(); initAttendanceAdmin(); }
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
  ["vote", "result", "people", "points", "qr", "admin"].forEach(x => $(x).hidden = x !== t);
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
    <div class="person-row"><span>${esc(u.name)} <span class="small">(${u.points || 0}pt / 免除${u.exemptions || 0}回 / ${u.studentNo ? u.studentNo + "番" : "番号未登録"})</span></span>
    <span>${u.studentNo ? `<button class="retro secondary" data-unno="${esc(id)}">番号解除</button>` : ""}<button class="retro danger" data-remove="${esc(id)}">削除</button></span></div>`).join("")
    : '<p class="empty">参加者はまだいません。</p>';
  $("exemptionAdmin").innerHTML = people.length ? people.map(([id, u]) => `
    <div class="person-row"><span>${esc(u.name)}:免除 ${u.exemptions || 0}回</span>
    <button class="retro" data-use="${esc(id)}" ${(u.exemptions || 0) < 1 ? "disabled" : ""}>免除を1回使用</button></div>`).join("")
    : '<p class="empty">参加者がいません。</p>';
  $("historyList").innerHTML = state.logs.length ? state.logs.map(l => `
    <div class="person-row"><span>${esc(l.person)}:${esc(l.detail)}</span>
    <span class="small">${new Date(l.date).toLocaleString("ja-JP")}</span></div>`).join("")
    : '<p class="empty">履歴はありません。</p>';
  renderAttendanceAdmin();
}

function render() {
  const u = myUser();
  $("pts").textContent = (u.points || 0) + " pt / 免除" + (u.exemptions || 0) + "回";
  build("g-vote", toggleVote, "vote");
  build("g-result", nm => say(`${nm}: ${count(nm)}票 / ${days(nm) === null ? "掃除の記録なし" : days(nm) + "日掃除なし"}`), "result");
  build("g-admin", clean, "admin");
  renderPeople();
  renderScores();
  renderQr();
  syncMyAttendance();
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
      tx.set(ref, { name: u.name, points: n.points, exemptions: n.exemptions }, { merge: true });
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
        tx.set(ref, { name: u.name, points: u.points - 1, exemptions: u.exemptions || 0 }, { merge: true });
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
        tx.set(db.collection("users").doc(id), { name: u.name, points: u.points, exemptions: u.exemptions || 0 }, { merge: true });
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
      tx.set(ref, { name: u.name, points: n.points, exemptions: n.exemptions }, { merge: true });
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
      tx.set(ref, { name: u.name, points: u.points, exemptions: u.exemptions - 1 }, { merge: true });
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
    if (u.studentNo) b.delete(db.collection("studentNos").doc(String(u.studentNo)));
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

// ----- 出退勤(QR) -----
function dateStr(d) {
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}
function timeStr(ms) { return new Date(ms).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" }); }

// 学生番号を登録する(先着順。登録後は本人では変更できない)
async function registerStudentNo() {
  if (!ready()) return;
  const raw = $("studentNoInput").value.trim();
  const no = Number(raw);
  if (!/^[0-9]{1,2}$/.test(raw) || no < 1) { say("学生番号は、1〜99の数字で入力してください"); return; }
  if (!confirm(`学生番号を ${no}番 で登録します。\n登録後は、自分では変更できません。よろしいですか?`)) return;
  try {
    await db.runTransaction(async tx => {
      const nref = db.collection("studentNos").doc(String(no));
      const uref = db.collection("users").doc(me.id);
      const [ns, us] = await Promise.all([tx.get(nref), tx.get(uref)]);
      const u = normUser(us.exists ? us.data() : { name: me.name });
      if (u.studentNo) throw new Error("すでに学生番号が登録されています");
      if (ns.exists) throw new Error(`${no}番は、すでに他の人が登録しています。間違いの場合は管理者に連絡してください`);
      tx.set(nref, { uid: me.id });
      tx.set(uref, { name: u.name, points: u.points, exemptions: u.exemptions, studentNo: no }, { merge: true });
    });
    $("studentNoInput").value = "";
    say(`学生番号 ${no}番 を登録しました`);
  } catch (e) { say("登録に失敗しました: " + e.message); }
}

function renderQr() {
  const no = myUser().studentNo;
  $("studentNoForm").hidden = !!no || !me.id;
  $("qrBox").hidden = !no;
  if (!no) { qrShown = null; return; }
  $("myStudentNo").textContent = `学生番号:${no}番`;
  if (qrShown !== no) {   // 作り直すとチラつくので、番号が変わったときだけ描く
    qrShown = no;
    $("qrcode").innerHTML = "";
    if (typeof QRCode !== "undefined") new QRCode($("qrcode"), { text: String(no), width: 200, height: 200 });
    else $("qrcode").textContent = "QRコードの部品を読み込めませんでした。通信を確認して、再読み込みしてください。";
  }
  const a = state.myAtt;
  $("myAttendance").textContent =
    `今日(${dateStr(new Date())})の記録:出勤 ${a && a.attendedAt ? timeStr(a.attendedAt) : "—"} / 退勤 ${a && a.leftAt ? timeStr(a.leftAt) : "—"}`;
}

// 自分の今日の出退勤を見張る(日付が変わったら見張り直す)
function syncMyAttendance() {
  const no = myUser().studentNo;
  const key = db && me.id && no ? `${dateStr(new Date())}_${no}` : "";
  if (key === myAttKey) return;
  myAttKey = key;
  if (myAttUnsub) { myAttUnsub(); myAttUnsub = null; }
  state.myAtt = null;
  if (key) {
    myAttUnsub = db.collection("attendance").doc(key).onSnapshot(
      d => { state.myAtt = d.exists ? d.data() : null; renderQr(); },
      e => say("出退勤の記録を読み込めません: " + e.message));
  }
  renderQr();
}

// ----- 出退勤(管理者) -----
function initAttendanceAdmin() {
  if (!$("attDate").value) $("attDate").value = dateStr(new Date());
  watchAttendanceDate();
}
function watchAttendanceDate() {
  const date = $("attDate").value;
  if (!db || !isAdmin || !date) return;
  if (attUnsub) attUnsub();
  attUnsub = db.collection("attendance").where("date", "==", date).onSnapshot(
    s => { state.attendance = s.docs.map(d => d.data()); renderAttendanceAdmin(); },
    e => say("出退勤を読み込めません: " + e.message));
}
function startPendingWatch() {
  if (pendingStarted) return;
  pendingStarted = true;
  const fail = e => say("出退勤を読み込めません: " + e.message);
  const watch = (field, key) => db.collection("attendance").where(field, "==", false).onSnapshot(
    s => { state[key] = s.docs.map(d => d.id); awardPending(); renderAttendanceAdmin(); }, fail);
  watch("attendedPointed", "pendingIn");
  watch("leftPointed", "pendingOut");
}

function renderAttendanceAdmin() {
  if (!isAdmin) return;
  const byNo = {};
  state.attendance.forEach(a => { byNo[a.studentNo] = a; });
  const nos = [...new Set([...Object.keys(byNo), ...Object.keys(state.studentNos)])].map(Number).sort((x, y) => x - y);
  const nameByNo = no => { const uid = state.studentNos[no]; return uid && state.users[uid] ? state.users[uid].name : null; };
  const pt = (done, at, no) => !at ? "—" : done ? "反映済" : (state.studentNos[no] ? "未反映" : "保留(番号未登録)");
  $("attSummary").textContent =
    `出勤 ${state.attendance.filter(a => a.attendedAt).length}人 / 退勤 ${state.attendance.filter(a => a.leftAt).length}人`;
  $("attTable").innerHTML = nos.length
    ? `<table><thead><tr><th>番号</th><th>名前</th><th>出勤</th><th>退勤</th><th>ポイント</th></tr></thead><tbody>${nos.map(no => {
        const a = byNo[no] || {};
        return `<tr><td>${no}番</td><td>${esc(nameByNo(no) || "(未登録)")}</td>
          <td>${a.attendedAt ? timeStr(a.attendedAt) : "—"}</td><td>${a.leftAt ? timeStr(a.leftAt) : "—"}</td>
          <td class="small">出勤:${pt(a.attendedPointed, a.attendedAt, no)}<br>退勤:${pt(a.leftPointed, a.leftAt, no)}</td></tr>`;
      }).join("")}</tbody></table>`
    : '<p class="empty">この日の記録はありません。</p>';
  const pending = new Set([...state.pendingIn, ...state.pendingOut]).size;
  $("attPending").textContent = `ポイント未反映の記録(全日付):${pending}件 / 出勤 +${ATTEND_PT}pt・退勤 +${LEAVE_PT}pt`;
}

// 1件分の出退勤ポイントを、本人(学生番号→アカウント)に反映する。反映したら true
async function awardOne(docId) {
  let awarded = false;
  await db.runTransaction(async tx => {
    awarded = false;
    const aref = db.collection("attendance").doc(docId);
    const as = await tx.get(aref);
    if (!as.exists) return;
    const a = as.data();
    const needIn = !!a.attendedAt && a.attendedPointed === false;
    const needOut = !!a.leftAt && a.leftPointed === false;
    if (!needIn && !needOut) return;
    const ns = await tx.get(db.collection("studentNos").doc(String(a.studentNo)));
    if (!ns.exists) return;                       // 番号が未登録なら、登録されるまで保留
    const uref = db.collection("users").doc(ns.data().uid);
    const us = await tx.get(uref);
    if (!us.exists) return;
    let u = normUser(us.data());
    const flags = {}, entries = [];
    const give = (amount, label, flag) => {
      const n = addPoints(u, amount);
      u = { ...u, points: n.points, exemptions: n.exemptions };
      flags[flag] = true;
      if (n.reached) entries.push(`${EXEMPT_AT}pt到達:掃除一回免除 +1(${n.reached}ptをリセット)`);
      entries.push(`+${amount}pt ${label}(${a.date})`);
    };
    if (needIn) give(ATTEND_PT, "出勤", "attendedPointed");
    if (needOut) give(LEAVE_PT, "退勤", "leftPointed");
    tx.set(uref, { name: u.name, points: u.points, exemptions: u.exemptions }, { merge: true });
    tx.update(aref, flags);
    entries.forEach(d => tx.set(logRef(), logEntry(u.name, d)));
    awarded = true;
  });
  return awarded;
}

async function awardPending(manual) {
  if (!db || !isAdmin) return 0;
  if (awarding) { awardAgain = true; return 0; }
  awarding = true;
  let count = 0;
  try {
    do {
      awardAgain = false;
      const ids = [...new Set([...state.pendingIn, ...state.pendingOut])];
      for (const id of ids) { if (await awardOne(id)) count++; }
    } while (awardAgain);
  } catch (e) { say("出退勤ポイントの反映に失敗しました: " + e.message); }
  awarding = false;
  if (manual) say(count ? `${count}件の出退勤ポイントを反映しました` : "反映できる出退勤はありません(番号が未登録の分は、登録されるまで保留されます)");
  return count;
}

async function unlinkStudentNo(uid) {
  if (!needAdmin()) return;
  const u = state.users[uid];
  if (!u || !u.studentNo) return;
  if (!confirm(`${u.name}さんの学生番号(${u.studentNo}番)を解除しますか?\n本人が、もう一度登録できるようになります。`)) return;
  try {
    const b = db.batch();
    b.delete(db.collection("studentNos").doc(String(u.studentNo)));
    b.set(db.collection("users").doc(uid), { studentNo: firebase.firestore.FieldValue.delete() }, { merge: true });
    b.set(logRef(), logEntry(u.name, `学生番号(${u.studentNo}番)を解除`));
    await b.commit();
    say(`${u.name}さんの学生番号を解除しました`);
  } catch (e) { say("解除に失敗しました: " + e.message); }
}

// ----- 時計 -----
function startClock() {
  const el = $("clock");
  const tick = () => { el.textContent = `現在時刻は、${new Date().toLocaleTimeString("ja-JP")} だお。`; syncMyAttendance(); };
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
$("studentNoBtn").onclick = registerStudentNo;
$("awardBtn").onclick = () => awardPending(true);
$("attDate").addEventListener("change", watchAttendanceDate);
$("peopleAdmin").addEventListener("click", e => {
  const b = e.target.closest("[data-unno]"); if (b) unlinkStudentNo(b.dataset.unno);
});
$("exemptionAdmin").addEventListener("click", e => {
  const b = e.target.closest("[data-use]"); if (b) useExemption(b.dataset.use);
});
startClock();
render();