/* 管理画面ページ(admin.html): 管理者だけが使えます */

function renderPage() {
  // 管理者の確認が終わるまでは、どちらも出さない
  $("adminBody").hidden = adminState !== true;
  $("denied").hidden = adminState !== false;
  if (adminState !== true) return;

  build("g-admin", clean, "admin");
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

$("finishRoundBtn").onclick = finishRound;
$("adjustBtn").onclick = adjustPoints;
$("clearHistoryBtn").onclick = clearHistory;
$("peopleAdmin").addEventListener("click", e => {
  const b = e.target.closest("[data-remove]"); if (b) removePerson(b.dataset.remove);
});
$("exemptionAdmin").addEventListener("click", e => {
  const b = e.target.closest("[data-use]"); if (b) useExemption(b.dataset.use);
});
boot({ id: "admin", listen: ["blocks", "users", "personVotes", "meta", "logs"] });
