const state = {
  events: [],
  activeTab: "all",
  favorites: JSON.parse(localStorage.getItem("fav_matches") || "[]"),
  analyses: {}
};

const dateInput = document.getElementById("dateInput");
const countryInput = document.getElementById("countryInput");
const searchInput = document.getElementById("searchInput");
const loadBtn = document.getElementById("loadBtn");
const notifyBtn = document.getElementById("notifyBtn");
const statusBar = document.getElementById("statusBar");
const matchesContainer = document.getElementById("matchesContainer");

dateInput.value = new Date().toISOString().slice(0, 10);

function saveFavorites() {
  localStorage.setItem("fav_matches", JSON.stringify(state.favorites));
}

function toggleFavorite(matchId) {
  if (state.favorites.includes(matchId)) {
    state.favorites = state.favorites.filter((id) => id !== matchId);
  } else {
    state.favorites.push(matchId);
  }
  saveFavorites();
  render();
}

async function requestAnalysis(match) {
  state.analyses[match.id] = { loading: true };
  render();

  try {
    const res = await fetch("/api/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ match })
    });
    const data = await res.json();
    state.analyses[match.id] = {
      loading: false,
      data: data.analysis,
      error: data.error
    };
  } catch (err) {
    state.analyses[match.id] = {
      loading: false,
      error: "تعذر جلب التحليل"
    };
  }
  render();
}

function checkLiveFavoritesNotification() {
  if (!("Notification" in window) || Notification.permission !== "granted") {
    return;
  }
  const liveFavs = state.events.filter(
    (ev) => ev.statusType === "inprogress" && state.favorites.includes(ev.id)
  );
  if (liveFavs.length > 0) {
    const first = liveFavs[0];
    new Notification("تحديث مباراة مفضلة", {
      body: `${first.home.name} ${first.home.score ?? 0} - ${first.away.score ?? 0} ${first.away.name}`
    });
  }
}

async function loadMatches() {
  const date = dateInput.value || new Date().toISOString().slice(0, 10);
  const country = countryInput.value.trim().toUpperCase();
  statusBar.textContent = "جاري جلب المباريات...";

  try {
    const query = new URLSearchParams({ date });
    if (country) query.set("country", country);

    const res = await fetch(`/api/matches?${query.toString()}`);
    const data = await res.json();

    if (!res.ok) {
      statusBar.textContent = data.error || "تعذر جلب المباريات";
      return;
    }

    state.events = data.events || [];
    statusBar.textContent = `تم تحميل ${state.events.length} مباراة (${data.source === "cache" ? "من الكاش" : "مباشر"})`;
    checkLiveFavoritesNotification();
    render();
  } catch (err) {
    statusBar.textContent = "حدث خطأ أثناء الاتصال بالخادم";
  }
}

function getFilteredEvents() {
  const q = searchInput.value.trim().toLowerCase();

  return state.events.filter((ev) => {
    if (state.activeTab === "live" && ev.statusType !== "inprogress") {
      return false;
    }
    if (state.activeTab === "favorites" && !state.favorites.includes(ev.id)) {
      return false;
    }
    if (!q) return true;

    const hay = `${ev.home.name} ${ev.away.name} ${ev.leagueName} ${ev.countryName}`.toLowerCase();
    return hay.includes(q);
  });
}

function render() {
  const list = getFilteredEvents();

  if (list.length === 0) {
    matchesContainer.innerHTML = `<div class="status-bar">لا توجد مباريات مطابقة للعرض حالياً.</div>`;
    return;
  }

  const groups = new Map();
  for (const ev of list) {
    const key = `${ev.countryName ? ev.countryName + " - " : ""}${ev.leagueName}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(ev);
  }

  matchesContainer.innerHTML = "";

  for (const [leagueTitle, items] of groups.entries()) {
    const groupEl = document.createElement("section");
    groupEl.className = "league-group";

    groupEl.innerHTML = `
      <div class="league-header">
        <span>${leagueTitle}</span>
        <span>${items.length}</span>
      </div>
    `;

    for (const ev of items) {
      const isFav = state.favorites.includes(ev.id);
      const analysisState = state.analyses[ev.id];
      const homeScore = ev.home.score ?? "-";
      const awayScore = ev.away.score ?? "-";
      const minuteLabel =
        ev.minute !== null && ev.minute !== undefined ? ` · ${ev.minute}'` : "";

      const card = document.createElement("div");
      card.className = "match-card";

      let analysisHtml = "";
      if (analysisState?.loading) {
        analysisHtml = `<div class="analysis-box">جاري حساب النسب والشرح...</div>`;
      } else if (analysisState?.error) {
        analysisHtml = `<div class="analysis-box">${analysisState.error}</div>`;
      } else if (analysisState?.data) {
        const p = analysisState.data.probabilities;
        const hNum = Number(ev.home?.score ?? 0);
        const aNum = Number(ev.away?.score ?? 0);
        const isGGDone = Boolean(analysisState.data.ggAchieved) || (hNum > 0 && aNum > 0);
        const isOver25Done = Boolean(analysisState.data.over25Achieved) || ((hNum + aNum) >= 3);
        const ngProb = isGGDone ? 0 : Math.max(5, Math.min(95, 100 - Number(p.bttsYes || 50)));

        analysisHtml = `
          <div class="analysis-box">
            <div class="prob-grid">
              <div class="prob-pill">فوز 1: <strong>${p.homeWin}%</strong></div>
              <div class="prob-pill">تعادل: <strong>${p.draw}%</strong></div>
              <div class="prob-pill">فوز 2: <strong>${p.awayWin}%</strong></div>
              <div class="prob-pill">Over 2.5: <strong>${isOver25Done ? "تحقق ✓" : `${p.over25}%`}</strong></div>
              <div class="prob-pill">GG: <strong>${isGGDone ? "تحقق ✓" : `${p.bttsYes}%`}</strong></div>
              <div class="prob-pill">NG: <strong>${ngProb}%</strong></div>
            </div>
            <div>${analysisState.data.summary}</div>
            <div class="disclaimer">${analysisState.data.disclaimer}</div>
          </div>
        `;
      }

      card.innerHTML = `
        <div class="match-top">
          <span>${ev.statusDesc || ev.statusType}${minuteLabel}</span>
          <span>${ev.roundName || ""}</span>
        </div>
        <div class="match-row">
          <span>${ev.home.name}</span>
          <span class="score-box">${homeScore} : ${awayScore}</span>
          <span>${ev.away.name}</span>
        </div>
        <div class="match-actions">
          <button type="button" data-fav="${ev.id}">${isFav ? "★ في المفضلة" : "☆ مفضلة"}</button>
          <button type="button" data-analyze="${ev.id}">النسب والشرح</button>
        </div>
        ${analysisHtml}
      `;

      card.querySelector("[data-fav]").addEventListener("click", () => toggleFavorite(ev.id));
      card.querySelector("[data-analyze]").addEventListener("click", () => requestAnalysis(ev));

      groupEl.appendChild(card);
    }

    matchesContainer.appendChild(groupEl);
  }
}

document.querySelectorAll(".tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    state.activeTab = btn.dataset.tab;
    render();
  });
});

notifyBtn.addEventListener("click", async () => {
  if (!("Notification" in window)) {
    alert("المتصفح لا يدعم التنبيهات");
    return;
  }
  const perm = await Notification.requestPermission();
  notifyBtn.textContent = perm === "granted" ? "التنبيهات مفعّلة" : "التنبيهات مرفوضة";
});

loadBtn.addEventListener("click", loadMatches);
searchInput.addEventListener("input", render);

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}

loadMatches();
