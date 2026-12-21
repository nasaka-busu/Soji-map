/* 投票所ページ(vote.html): 人への投票と、ポイント・免除の状況 */

function renderPage() {
  renderPeople();
  renderScores();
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

$("personVoteBtn").onclick = votePerson;
boot({ id: "vote", listen: ["users", "personVotes", "meta"] });
