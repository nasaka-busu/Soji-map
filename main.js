/* 場所投票ページ(index.html): ごみが多い場所に投票し、結果をマップで見る */

function renderPage() {
  build("g-vote", toggleVote, "vote");
  build("g-result", nm => say(`${nm}: ${count(nm)}票 / ${days(nm) === null ? "掃除の記録なし" : days(nm) + "日掃除なし"}`), "result");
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
        tx.set(ref, { name: u.name, points: u.points - 1, exemptions: u.exemptions });
        deducted = true;
      }
    });
    say(nm + "への投票を取り消しました" + (deducted ? " -1pt" : ""));
  } catch (e) { say("取り消しに失敗しました: " + e.message); }
}

boot({ id: "index", listen: ["blocks", "votes", "users"] });
