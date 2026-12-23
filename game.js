/**
 * GeoCapital — Lógica Principal, Persistência e UI
 */

(() => {
  const STORAGE_KEY = "geocapital_save_v1";
  const DATA = window.GEO_DATA;

  const DEFAULT_SETTINGS = {
    nickname: "Explorador",
    avatar: "🧭",
    inputMode: "choice", // "choice" | "typing"
    timerSeconds: 15, // 0 = no limit
    startingLives: 3, // 99 = infinite
    questionsPerRound: 10, // 10 | 15 | 25
    unlockAll: false,
    soundEnabled: true,
    volume: 60,
    theme: "dark",
    showContinent: false,
    reducedMotion: false
  };

  const DEFAULT_PROGRESS = {
    totalXp: 0,
    bestScore: 0,
    bestStreak: 0,
    totalAnswered: 0,
    totalCorrect: 0,
    unlockedLevel: 1,
    masteredIso: [],
    levelStats: {}, // { [lvl]: { stars: 0..3, bestScore: 0 } }
    leaderboard: [] // player runs
  };

  let state = loadState();
  let lbFilter = "all";
  let cloudSyncTimer = null;
  let globalLeaderboardCache = [];
  let authMode = "login"; // "login" | "signup"
  let pendingRoomInvite = new URLSearchParams(window.location.search).get("room");

  // Multiplayer room state
  let mpState = {
    room: null,
    players: [],
    ready: false,
    optionsByIso: {},
    advanceTimer: null,
    advancingForIndex: -1
  };

  // Active match state
  let match = null;
  let timerInterval = null;
  const TIMER_CIRCUMFERENCE = 2 * Math.PI * 20; // r=20 -> 125.66

  // ==================== PERSISTENCE ====================
  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          settings: { ...DEFAULT_SETTINGS, ...(parsed.settings || {}) },
          progress: { ...DEFAULT_PROGRESS, ...(parsed.progress || {}) }
        };
      }
    } catch (_) {
      // ignore corrupted storage
    }
    return {
      settings: { ...DEFAULT_SETTINGS },
      progress: { ...DEFAULT_PROGRESS }
    };
  }

  function saveState(syncToCloud = true) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (_) {
      // ignore quota errors
    }
    if (syncToCloud) {
      scheduleCloudSync();
    }
  }

  function setSyncIndicator(mode, label) {
    const dot = $("sync-dot");
    const lbl = $("sync-label");
    if (dot) {
      dot.classList.remove("online", "syncing");
      if (mode === "online") dot.classList.add("online");
      if (mode === "syncing") dot.classList.add("syncing");
    }
    if (lbl) lbl.textContent = label;
  }

  function scheduleCloudSync() {
    const user = window.GeoCloud && window.GeoCloud.getUser();
    if (!user) return;
    setSyncIndicator("syncing", "Salvando...");
    clearTimeout(cloudSyncTimer);
    cloudSyncTimer = setTimeout(async () => {
      try {
        await window.GeoCloud.upsertProfile(user.id, state);
        setSyncIndicator("online", "Nuvem");
        const lastSync = $("auth-last-sync");
        if (lastSync) {
          lastSync.textContent = `Última sincronização: ${new Date().toLocaleTimeString("pt-BR")}`;
        }
      } catch (err) {
        console.warn("Cloud sync error:", err);
        setSyncIndicator("offline", "Erro Sync");
      }
    }, 650);
  }

  function mergeCloudProfile(cloud) {
    if (!cloud) return;
    const p = state.progress;

    p.totalXp = Math.max(p.totalXp, Number(cloud.total_xp) || 0);
    p.bestScore = Math.max(p.bestScore, Number(cloud.best_score) || 0);
    p.bestStreak = Math.max(p.bestStreak, Number(cloud.best_streak) || 0);
    p.totalAnswered = Math.max(p.totalAnswered, Number(cloud.total_answered) || 0);
    p.totalCorrect = Math.max(p.totalCorrect, Number(cloud.total_correct) || 0);
    p.unlockedLevel = Math.max(p.unlockedLevel, Number(cloud.unlocked_level) || 1);

    const cloudIso = Array.isArray(cloud.mastered_iso) ? cloud.mastered_iso : [];
    p.masteredIso = Array.from(new Set([...(p.masteredIso || []), ...cloudIso]));

    const cloudStats = cloud.level_stats || {};
    const mergedStats = { ...(p.levelStats || {}) };
    for (const [lvl, st] of Object.entries(cloudStats)) {
      const cur = mergedStats[lvl] || { stars: 0, bestScore: 0 };
      mergedStats[lvl] = {
        stars: Math.max(cur.stars || 0, Number(st.stars) || 0),
        bestScore: Math.max(cur.bestScore || 0, Number(st.bestScore) || 0)
      };
    }
    p.levelStats = mergedStats;

    if (cloud.settings && typeof cloud.settings === "object") {
      state.settings = { ...state.settings, ...cloud.settings };
    }
    if (cloud.nickname && state.settings.nickname === DEFAULT_SETTINGS.nickname) {
      state.settings.nickname = cloud.nickname;
    }
    if (cloud.avatar && state.settings.avatar === DEFAULT_SETTINGS.avatar) {
      state.settings.avatar = cloud.avatar;
    }
  }

  async function handleAuthChange(user) {
    const guestPanel = $("auth-guest-panel");
    const userPanel = $("auth-user-panel");
    const guestBanner = $("auth-guest-banner");
    const visitorBox = $("auth-visitor-box");
    const authDivider = $("auth-divider");
    const signupTab = $("tab-auth-signup");
    const forgotBtn = $("btn-forgot-password");
    const statusText = $("settings-cloud-status");
    const headerLogoutBtn = $("btn-header-logout");
    const settingsLogoutBtn = $("btn-settings-logout");

    if (user) {
      const isAnon = Boolean(user.is_anonymous);
      setSyncIndicator("syncing", "Sincronizando...");
      localStorage.setItem("geocapital_auth_seen", "1");
      if (headerLogoutBtn) headerLogoutBtn.classList.remove("hidden");
      if (settingsLogoutBtn) settingsLogoutBtn.classList.remove("hidden");

      if (isAnon) {
        if (guestPanel) guestPanel.classList.remove("hidden");
        if (userPanel) userPanel.classList.add("hidden");
        if (guestBanner) guestBanner.classList.remove("hidden");
        if (visitorBox) visitorBox.classList.add("hidden");
        if (authDivider) authDivider.classList.add("hidden");
        if (signupTab) signupTab.textContent = "Vincular E-mail";
        if (forgotBtn) forgotBtn.classList.toggle("hidden", authMode !== "login");
        if (statusText) {
          statusText.textContent =
            "Conectado como Visitante Online (Supabase). Vincule um e-mail para proteger sua conta entre dispositivos.";
        }
      } else {
        if (guestPanel) guestPanel.classList.add("hidden");
        if (userPanel) userPanel.classList.remove("hidden");
        if (guestBanner) guestBanner.classList.add("hidden");
        if (visitorBox) visitorBox.classList.add("hidden");
        if (authDivider) authDivider.classList.add("hidden");
        if (signupTab) signupTab.textContent = "Criar Conta";
        if ($("auth-user-email")) $("auth-user-email").textContent = user.email || user.id;
        if (statusText) {
          statusText.textContent = `Conectado como ${user.email || "usuário Supabase"}. Progresso sincronizado na nuvem.`;
        }
      }

      try {
        const cloudProfile = await window.GeoCloud.fetchProfile(user.id);
        if (cloudProfile) {
          mergeCloudProfile(cloudProfile);
        }
        await window.GeoCloud.upsertProfile(user.id, state);
        saveState(false);
        setSyncIndicator("online", isAnon ? "Visitante ☁️" : "Nuvem");
      } catch (err) {
        console.warn("Erro ao sincronizar perfil:", err);
        setSyncIndicator("offline", "Offline");
      }

      applySettingsToUI();
      renderLevelsView();
      if ($("view-ranking").classList.contains("active")) {
        renderLeaderboardList();
      }
      if (pendingRoomInvite) {
        const inviteCode = pendingRoomInvite;
        pendingRoomInvite = null;
        switchView("multiplayer");
        joinMpRoom(inviteCode);
      }
    } else {
      setSyncIndicator("offline", "Entrar");
      if (headerLogoutBtn) headerLogoutBtn.classList.add("hidden");
      if (settingsLogoutBtn) settingsLogoutBtn.classList.add("hidden");
      if (guestPanel) guestPanel.classList.remove("hidden");
      if (userPanel) userPanel.classList.add("hidden");
      if (guestBanner) guestBanner.classList.add("hidden");
      if (visitorBox) visitorBox.classList.remove("hidden");
      if (authDivider) authDivider.classList.remove("hidden");
      if (signupTab) signupTab.textContent = "Criar Conta";
      if (forgotBtn) forgotBtn.classList.toggle("hidden", authMode !== "login");
      if (statusText) {
        statusText.textContent =
          "Entre com uma conta para salvar na nuvem ou jogue como Visitante (inclusive no Multiplayer Online).";
      }

      // If invited directly to a room, auto-join as visitor immediately
      if (pendingRoomInvite) {
        const inviteCode = pendingRoomInvite;
        pendingRoomInvite = null;
        switchView("multiplayer");
        joinMpRoom(inviteCode);
        return;
      }

      // Show Login / Visitor portal on first visit
      if (!localStorage.getItem("geocapital_auth_seen")) {
        if ($("auth-nickname")) $("auth-nickname").value = state.settings.nickname || "Explorador";
        if ($("auth-modal")) $("auth-modal").classList.remove("hidden");
      }
    }
  }

  // ==================== HELPERS ====================
  function $(id) {
    return document.getElementById(id);
  }

  function shuffle(arr) {
    const copy = [...arr];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function normalizeText(str) {
    return String(str || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function flagUrl(iso2) {
    return `https://flagcdn.com/${iso2.toLowerCase()}.svg`;
  }

  function getRankForXp(xp) {
    const ranks = DATA.RANKS;
    let current = ranks[0];
    let next = null;
    for (let i = 0; i < ranks.length; i++) {
      if (xp >= ranks[i].minXp) {
        current = ranks[i];
        next = ranks[i + 1] || null;
      }
    }
    return { current, next };
  }

  function spawnFloatingScore(text, isPenalty = false) {
    if (state.settings.reducedMotion) return;
    const container = $("floating-fx");
    const card = $("question-card");
    if (!container || !card) return;

    const rect = card.getBoundingClientRect();
    const el = document.createElement("div");
    el.className = `float-score${isPenalty ? " penalty" : ""}`;
    el.textContent = text;
    el.style.left = `${rect.left + rect.width / 2}px`;
    el.style.top = `${rect.top + rect.height * 0.42}px`;
    container.appendChild(el);
    setTimeout(() => el.remove(), 1000);
  }

  // ==================== THEME & SETTINGS SYNC ====================
  function applySettingsToUI() {
    const s = state.settings;
    document.documentElement.setAttribute("data-theme", s.theme);
    document.body.classList.toggle("reduced-motion", Boolean(s.reducedMotion));

    window.SoundFX.configure(s.soundEnabled, s.volume);

    // Header sound icon & avatar
    $("sound-icon-on").classList.toggle("hidden", !s.soundEnabled);
    $("sound-icon-off").classList.toggle("hidden", s.soundEnabled);
    $("header-avatar").textContent = s.avatar;

    // Settings inputs
    $("set-nickname").value = s.nickname;
    $("set-input-mode").value = s.inputMode;
    $("set-timer").value = String(s.timerSeconds);
    $("set-lives").value = String(s.startingLives);
    $("set-questions-per-round").value = String(s.questionsPerRound);
    $("set-unlock-all").checked = Boolean(s.unlockAll);
    $("set-sound-enabled").checked = Boolean(s.soundEnabled);
    $("set-volume").value = String(s.volume);
    $("set-volume-val").textContent = `${s.volume}%`;
    $("set-theme").value = s.theme;
    $("set-show-continent").checked = Boolean(s.showContinent);
    $("set-reduced-motion").checked = Boolean(s.reducedMotion);

    document.querySelectorAll(".avatar-opt").forEach((btn) => {
      btn.classList.toggle("selected", btn.dataset.avatar === s.avatar);
    });
  }

  // ==================== NAVIGATION ====================
  function switchView(viewName) {
    if (viewName !== "play") {
      clearTimer();
    }

    document.querySelectorAll(".view").forEach((v) => v.classList.remove("active"));
    const target = $(`view-${viewName}`);
    if (target) target.classList.add("active");

    document.querySelectorAll(".nav-tab").forEach((tab) => {
      tab.classList.toggle("active", tab.dataset.view === viewName);
    });

    if (viewName === "levels") renderLevelsView();
    if (viewName === "multiplayer") renderMultiplayerView();
    if (viewName === "ranking") renderRankingView();
    if (viewName === "atlas") renderAtlasView();
    if (viewName === "settings") applySettingsToUI();

    window.scrollTo({ top: 0, behavior: state.settings.reducedMotion ? "auto" : "smooth" });
  }

  // ==================== HEADER & HERO ====================
  function renderHeaderAndHero() {
    const p = state.progress;
    const { current, next } = getRankForXp(p.totalXp);

    $("header-rank").textContent = current.name;
    $("header-xp").textContent = `${p.totalXp.toLocaleString("pt-BR")} XP`;

    $("hero-rank-badge").textContent = `${current.icon} Patente: ${current.name}`;
    $("hero-mastered-badge").textContent = `${p.masteredIso.length} / ${DATA.COUNTRIES.length} Países Dominados`;

    $("stat-total-xp").textContent = p.totalXp.toLocaleString("pt-BR");
    $("stat-best-score").textContent = p.bestScore.toLocaleString("pt-BR");
    $("stat-best-streak").textContent = `${p.bestStreak}x`;

    const acc = p.totalAnswered > 0 ? Math.round((p.totalCorrect / p.totalAnswered) * 100) : 0;
    $("stat-accuracy").textContent = `${acc}%`;

    if (next) {
      const span = next.minXp - current.minXp;
      const gained = p.totalXp - current.minXp;
      const pct = Math.max(0, Math.min(100, Math.round((gained / span) * 100)));
      $("rank-next-label").textContent = `Próxima patente: ${next.icon} ${next.name} (${next.minXp.toLocaleString("pt-BR")} XP)`;
      $("rank-progress-pct").textContent = `${pct}%`;
      $("rank-progress-fill").style.width = `${pct}%`;
    } else {
      $("rank-next-label").textContent = `Patente máxima alcançada! 👑`;
      $("rank-progress-pct").textContent = `100%`;
      $("rank-progress-fill").style.width = `100%`;
    }

    const nextCampaignLvl = Math.min(DATA.LEVEL_META.length, p.unlockedLevel);
    $("btn-continue-campaign").querySelector("span").textContent = `Jogar Nível ${nextCampaignLvl}`;
  }

  // ==================== LEVELS VIEW ====================
  function renderLevelsView() {
    renderHeaderAndHero();

    const p = state.progress;
    const grid = $("levels-grid");
    grid.innerHTML = "";

    let totalStars = 0;

    DATA.LEVEL_META.forEach((meta) => {
      const isUnlocked = state.settings.unlockAll || meta.level <= p.unlockedLevel;
      const lvlCountries = DATA.COUNTRIES.filter((c) => c.level === meta.level);
      const masteredCount = lvlCountries.filter((c) => p.masteredIso.includes(c.iso2)).length;
      const stats = p.levelStats[meta.level] || { stars: 0, bestScore: 0 };
      totalStars += stats.stars || 0;

      const card = document.createElement("article");
      card.className = `level-card glass${isUnlocked ? "" : " locked"}`;
      card.setAttribute("tabindex", isUnlocked ? "0" : "-1");

      const starsHtml = [1, 2, 3]
        .map((n) => (n <= (stats.stars || 0) ? "⭐" : "☆"))
        .join("");

      const previewFlags = lvlCountries
        .slice(0, 5)
        .map(
          (c) =>
            `<img class="mini-flag" src="${flagUrl(c.iso2)}" alt="${c.name}" loading="lazy" onerror="this.style.display='none'" />`
        )
        .join("");

      card.innerHTML = `
        <div class="level-card-top">
          <span class="level-num-pill" style="color:${meta.color}; background:${meta.color}22">
            Nível ${meta.level} · ${meta.difficulty}
          </span>
          <span class="level-stars" aria-label="${stats.stars || 0} de 3 estrelas">${starsHtml}</span>
        </div>
        <div>
          <h3 class="level-title">${meta.title}</h3>
          <p class="level-desc">${meta.subtitle}</p>
        </div>
        <div class="level-flags-preview">
          ${previewFlags}
          <span class="mini-flag-more">+${lvlCountries.length - 5} países</span>
        </div>
        <div class="level-footer">
          <span class="muted">${masteredCount}/${lvlCountries.length} dominados · Recorde: <strong class="mono">${stats.bestScore || 0}</strong></span>
          <span class="level-play-cta">${isUnlocked ? "Jogar →" : "🔒 Bloqueado"}</span>
        </div>
      `;

      if (isUnlocked) {
        const start = () => {
          window.SoundFX.click();
          startMatch({ mode: "campaign", level: meta.level });
        };
        card.addEventListener("click", start);
        card.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            start();
          }
        });
      }

      grid.appendChild(card);
    });

    $("total-stars-count").textContent = String(totalStars);
  }

  // ==================== MATCH ENGINE ====================
  function startMatch({ mode, level = 1 }) {
    clearTimer();

    const s = state.settings;
    let pool = [];

    if (mode === "survival") {
      // Escalate from Level 1 up to Level 6
      for (let lvl = 1; lvl <= 6; lvl++) {
        pool.push(...shuffle(DATA.COUNTRIES.filter((c) => c.level === lvl)));
      }
    } else {
      const lvlPool = DATA.COUNTRIES.filter((c) => c.level === level);
      // Prioritize unmastered countries first for variety
      const unmastered = shuffle(lvlPool.filter((c) => !state.progress.masteredIso.includes(c.iso2)));
      const mastered = shuffle(lvlPool.filter((c) => state.progress.masteredIso.includes(c.iso2)));
      pool = [...unmastered, ...mastered].slice(0, Number(s.questionsPerRound));
    }

    match = {
      mode,
      level,
      questions: pool,
      index: 0,
      score: 0,
      streak: 0,
      bestStreak: 0,
      correctCount: 0,
      lives: Number(s.startingLives),
      maxLives: Number(s.startingLives),
      lifelines: { fifty: 2, hint: 2 },
      answered: false,
      hintUsed: false,
      history: [],
      timeLeft: Number(s.timerSeconds),
      startRank: getRankForXp(state.progress.totalXp).current
    };

    switchView("play");
    renderLives();
    renderQuestion();
  }

  function renderLives() {
    const container = $("hud-lives");
    if (match && match.mode === "multiplayer") {
      container.innerHTML = `<span class="badge badge-accent">⚔️ Duelo Online</span>`;
      return;
    }
    if (match.maxLives >= 99) {
      container.innerHTML = `<span class="badge badge-subtle">∞ Treino</span>`;
      return;
    }

    container.innerHTML = "";
    for (let i = 0; i < match.maxLives; i++) {
      const span = document.createElement("span");
      span.className = `heart${i >= match.lives ? " lost" : ""}`;
      span.textContent = "❤️";
      container.appendChild(span);
    }
  }

  function getMultiplier(streak) {
    if (streak >= 8) return 2.5;
    if (streak >= 5) return 2.0;
    if (streak >= 3) return 1.5;
    if (streak >= 2) return 1.25;
    return 1.0;
  }

  function buildOptions(country) {
    // Prefer distractors from same level or continent so options aren't trivially obvious
    const candidates = DATA.COUNTRIES.filter(
      (c) => c.iso2 !== country.iso2 && c.capital !== country.capital
    );
    const sameTierOrContinent = shuffle(
      candidates.filter((c) => c.level === country.level || c.continent === country.continent)
    );
    const others = shuffle(
      candidates.filter((c) => c.level !== country.level && c.continent !== country.continent)
    );

    const distractors = [];
    const seenCapitals = new Set([country.capital]);

    for (const c of [...sameTierOrContinent, ...others]) {
      if (!seenCapitals.has(c.capital)) {
        seenCapitals.add(c.capital);
        distractors.push(c.capital);
      }
      if (distractors.length === 3) break;
    }

    return shuffle([country.capital, ...distractors]);
  }

  function renderQuestion() {
    if (!match || match.index >= match.questions.length) {
      finishMatch(true);
      return;
    }

    const q = match.questions[match.index];
    const isMp = match.mode === "multiplayer";
    const totalLabel = match.mode === "survival" ? "∞" : match.questions.length;
    const meta = DATA.LEVEL_META.find((m) => m.level === q.level);

    match.answered = false;
    match.hintUsed = false;
    match.currentOptions =
      isMp && mpState.optionsByIso[q.iso2] ? mpState.optionsByIso[q.iso2] : buildOptions(q);

    // Live multiplayer bar
    $("mp-live-bar").classList.toggle("hidden", !isMp);
    if (isMp) renderMpLiveBar();

    // HUD updates
    $("hud-level-tag").textContent = isMp
      ? `Duelo · ${mpState.room.code}`
      : match.mode === "survival"
      ? `Sobrevivência · Nv ${q.level}`
      : `Nível ${match.level}: ${meta.title}`;
    $("hud-q-counter").textContent = `${match.index + 1} / ${totalLabel}`;
    $("hud-score").textContent = match.score.toLocaleString("pt-BR");
    $("hud-streak").textContent = String(match.streak);
    $("hud-mult").textContent = `x${getMultiplier(match.streak).toFixed(1)}`;

    const pct =
      match.mode === "survival"
        ? Math.min(100, ((match.index + 1) / 30) * 100)
        : ((match.index + 1) / match.questions.length) * 100;
    $("hud-progress-fill").style.width = `${pct}%`;

    // Card animation
    const card = $("question-card");
    card.classList.remove("card-enter", "shake");
    void card.offsetWidth;
    card.classList.add("card-enter");

    // Chips
    const contChip = $("q-continent-chip");
    contChip.textContent = q.continent;
    contChip.classList.toggle("hidden", !state.settings.showContinent);

    $("q-difficulty-chip").textContent = `Nível ${q.level} · ${meta.difficulty}`;

    // Flag loading with graceful fallback
    const img = $("q-flag-img");
    const fallback = $("q-flag-fallback");
    img.classList.remove("hidden");
    fallback.classList.add("hidden");
    img.alt = `Bandeira de ${q.name}`;
    img.src = flagUrl(q.iso2);
    img.onerror = () => {
      img.classList.add("hidden");
      fallback.classList.remove("hidden");
      fallback.innerHTML = `<span>${q.iso2.toUpperCase()}</span><small style="font-size:0.8rem;opacity:0.75">${q.continent}</small>`;
    };

    $("q-country-name").textContent = q.name;

    // Reset hint & feedback
    $("q-hint-banner").classList.add("hidden");
    $("feedback-inline").classList.add("hidden");
    $("lifelines-group").classList.toggle("hidden", isMp);

    // Lifelines state
    const isTyping = !isMp && state.settings.inputMode === "typing";
    $("btn-lifeline-5050").classList.toggle("hidden", isTyping);
    $("btn-lifeline-5050").disabled = match.lifelines.fifty <= 0;
    $("count-5050").textContent = String(match.lifelines.fifty);

    $("btn-lifeline-hint").disabled = match.lifelines.hint <= 0;
    $("count-hint").textContent = String(match.lifelines.hint);

    // Options vs Typing
    const optionsGrid = $("options-grid");
    const typingForm = $("typing-form");

    if (isTyping) {
      optionsGrid.classList.add("hidden");
      typingForm.classList.remove("hidden");
      const input = $("typing-input");
      input.value = "";
      input.disabled = false;
      $("btn-submit-typing").disabled = false;
      setTimeout(() => input.focus(), 60);
    } else {
      typingForm.classList.add("hidden");
      optionsGrid.classList.remove("hidden");
      optionsGrid.innerHTML = "";

      match.currentOptions.forEach((capital, idx) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "option-btn";
        btn.dataset.capital = capital;
        btn.innerHTML = `
          <span class="option-key">${idx + 1}</span>
          <span class="option-label">${capital}</span>
        `;
        btn.addEventListener("click", () => handleAnswer(capital, btn));
        optionsGrid.appendChild(btn);
      });
    }

    startTimer();
  }

  // ==================== TIMER ====================
  function clearTimer() {
    if (timerInterval) {
      clearInterval(timerInterval);
      timerInterval = null;
    }
  }

  function startTimer() {
    clearTimer();
    const limit =
      match && match.mode === "multiplayer"
        ? Number(match.timerLimit || 15)
        : Number(state.settings.timerSeconds);
    const wrap = $("timer-wrap");
    const circle = $("timer-circle");
    const text = $("hud-timer");

    if (limit <= 0) {
      wrap.classList.add("hidden");
      match.timeLeft = 0;
      return;
    }

    wrap.classList.remove("hidden");
    match.timeLeft = limit;
    const startTs = performance.now();

    circle.classList.remove("danger");
    circle.style.strokeDashoffset = "0";
    text.textContent = String(limit);

    timerInterval = setInterval(() => {
      const elapsed = (performance.now() - startTs) / 1000;
      const remaining = Math.max(0, limit - elapsed);
      match.timeLeft = remaining;

      const frac = remaining / limit;
      circle.style.strokeDashoffset = String(TIMER_CIRCUMFERENCE * (1 - frac));
      text.textContent = String(Math.ceil(remaining));

      if (remaining <= 4) {
        circle.classList.add("danger");
      }

      if (remaining <= 0) {
        clearTimer();
        handleAnswer(null, null, true);
      }
    }, 80);
  }

  // ==================== ANSWER HANDLING ====================
  function isTypingMatch(userText, country) {
    const normUser = normalizeText(userText);
    if (!normUser) return false;
    const valid = [country.capital, ...(country.alt || [])].map(normalizeText);
    return valid.includes(normUser);
  }

  function handleAnswer(selectedCapital, clickedBtn = null, timedOut = false) {
    if (!match || match.answered) return;
    match.answered = true;
    clearTimer();

    const q = match.questions[match.index];
    const isMp = match.mode === "multiplayer";
    const isTyping = !isMp && state.settings.inputMode === "typing";
    const isCorrect = timedOut
      ? false
      : isTyping
      ? isTypingMatch(selectedCapital, q)
      : selectedCapital === q.capital;

    // Reveal continent chip on answer for educational value
    $("q-continent-chip").classList.remove("hidden");

    // Disable inputs & highlight buttons
    if (isTyping) {
      $("typing-input").disabled = true;
      $("btn-submit-typing").disabled = true;
    } else {
      document.querySelectorAll(".option-btn").forEach((btn) => {
        btn.disabled = true;
        if (btn.dataset.capital === q.capital) {
          btn.classList.add("correct");
        } else if (clickedBtn && btn === clickedBtn && !isCorrect) {
          btn.classList.add("wrong");
        }
      });
    }

    // Scoring & Lives
    state.progress.totalAnswered += 1;

    let earned = 0;
    if (isCorrect) {
      match.correctCount += 1;
      match.streak += 1;
      if (match.streak > match.bestStreak) match.bestStreak = match.streak;
      if (match.streak > state.progress.bestStreak) state.progress.bestStreak = match.streak;

      const meta = DATA.LEVEL_META.find((m) => m.level === q.level);
      const base = meta.basePoints;
      const timerLimit = isMp ? Number(match.timerLimit || 15) : Number(state.settings.timerSeconds);
      const speedBonus = timerLimit > 0 ? Math.round((match.timeLeft / timerLimit) * 60) : 20;
      const typingBonus = isTyping ? 50 : 0;
      const mult = getMultiplier(match.streak);
      const hintPenalty = match.hintUsed ? 0.75 : 1;

      earned = Math.round((base + speedBonus + typingBonus) * mult * hintPenalty);
      match.score += earned;
      state.progress.totalCorrect += 1;

      if (!state.progress.masteredIso.includes(q.iso2)) {
        state.progress.masteredIso.push(q.iso2);
      }

      window.SoundFX.correct(match.streak);
      spawnFloatingScore(`+${earned} pts`);

      const streakPill = $("hud-streak-pill");
      streakPill.classList.remove("hot");
      void streakPill.offsetWidth;
      if (match.streak >= 2) streakPill.classList.add("hot");

      if (match.streak > 0 && match.streak % 5 === 0) {
        window.ConfettiFX.burst(40);
      }
    } else {
      match.streak = 0;
      if (!isMp && match.maxLives < 99) {
        match.lives = Math.max(0, match.lives - 1);
        renderLives();
        const hearts = $("hud-lives").querySelectorAll(".heart");
        if (hearts[match.lives]) hearts[match.lives].classList.add("pop");
      }

      window.SoundFX.wrong();
      spawnFloatingScore(timedOut ? "Tempo Esgotado!" : "Errou!", true);

      const card = $("question-card");
      card.classList.remove("shake");
      void card.offsetWidth;
      card.classList.add("shake");
    }

    match.history.push({
      iso2: q.iso2,
      name: q.name,
      capital: q.capital,
      correct: isCorrect
    });

    // Update HUD
    $("hud-score").textContent = match.score.toLocaleString("pt-BR");
    $("hud-streak").textContent = String(match.streak);
    $("hud-mult").textContent = `x${getMultiplier(match.streak).toFixed(1)}`;

    // Show inline feedback
    $("lifelines-group").classList.add("hidden");
    const fbInline = $("feedback-inline");
    fbInline.classList.remove("hidden");

    const fbMsg = $("feedback-msg");
    if (isCorrect) {
      fbMsg.innerHTML = `<strong class="ok">Correto! (+${earned} pts)</strong> · ${q.hint}`;
    } else {
      const reason = timedOut ? "Tempo esgotado!" : "Resposta incorreta.";
      fbMsg.innerHTML = `<strong class="err">${reason}</strong> Capital: <strong>${q.capital}</strong>`;
    }

    const nextBtn = $("btn-next-question");
    if (isMp) {
      nextBtn.classList.add("hidden");
      fbMsg.innerHTML += ` · <span class="muted">Sincronizando rodada...</span>`;
      window.GeoCloud.trackRoomState(buildMpPresencePayload({ answeredIndex: match.index }));
    } else {
      nextBtn.classList.remove("hidden");
      const nextSpan = nextBtn.querySelector("span");
      const outOfLives = match.maxLives < 99 && match.lives <= 0;
      const isLast = match.index + 1 >= match.questions.length;
      nextSpan.textContent = outOfLives || isLast ? "Ver Resultado" : "Próxima";
    }

    saveState();
  }

  function advanceQuestion() {
    if (!match || match.mode === "multiplayer") return;
    window.SoundFX.click();

    if (match.maxLives < 99 && match.lives <= 0) {
      finishMatch(false);
      return;
    }

    match.index += 1;
    if (match.index >= match.questions.length) {
      finishMatch(true);
    } else {
      renderQuestion();
    }
  }

  // ==================== LIFELINES ====================
  function useFiftyFifty() {
    if (!match || match.answered || match.lifelines.fifty <= 0) return;
    const q = match.questions[match.index];
    const wrongBtns = Array.from(document.querySelectorAll(".option-btn")).filter(
      (b) => b.dataset.capital !== q.capital && !b.classList.contains("eliminated")
    );
    if (wrongBtns.length < 2) return;

    shuffle(wrongBtns)
      .slice(0, 2)
      .forEach((b) => {
        b.classList.add("eliminated");
        b.disabled = true;
      });

    match.lifelines.fifty -= 1;
    $("count-5050").textContent = String(match.lifelines.fifty);
    $("btn-lifeline-5050").disabled = match.lifelines.fifty <= 0;
    window.SoundFX.lifeline();
  }

  function useHint() {
    if (!match || match.answered || match.lifelines.hint <= 0 || match.hintUsed) return;
    const q = match.questions[match.index];
    match.lifelines.hint -= 1;
    match.hintUsed = true;

    $("q-continent-chip").classList.remove("hidden");
    $("q-hint-text").textContent = `${q.continent} — ${q.hint}`;
    $("q-hint-banner").classList.remove("hidden");

    $("count-hint").textContent = String(match.lifelines.hint);
    $("btn-lifeline-hint").disabled = true;
    window.SoundFX.lifeline();
  }

  // ==================== MATCH FINISH ====================
  function finishMatch(completed) {
    clearTimer();
    const p = state.progress;
    const totalQ = match.history.length || 1;
    const accuracy = Math.round((match.correctCount / totalQ) * 100);

    // XP gained
    const xpGained = match.score;
    p.totalXp += xpGained;
    if (match.score > p.bestScore) p.bestScore = match.score;

    // Stars & level unlock (campaign)
    let stars = 0;
    if (completed && accuracy >= 50) {
      stars = accuracy >= 90 ? 3 : accuracy >= 70 ? 2 : 1;
    }

    if (match.mode === "campaign") {
      const prev = p.levelStats[match.level] || { stars: 0, bestScore: 0 };
      p.levelStats[match.level] = {
        stars: Math.max(prev.stars, stars),
        bestScore: Math.max(prev.bestScore, match.score)
      };

      if (stars >= 1 && match.level >= p.unlockedLevel && match.level < DATA.LEVEL_META.length) {
        p.unlockedLevel = match.level + 1;
      }
    }

    // Save to local leaderboard & Supabase if score > 0
    if (match.score > 0) {
      const runRecord = {
        name: state.settings.nickname || "Explorador",
        avatar: state.settings.avatar || "🧭",
        mode: match.mode,
        level: match.mode === "campaign" ? match.level : null,
        score: match.score,
        levelLabel: match.mode === "survival" ? "Sobrevivência" : `Nível ${match.level}`,
        accuracy,
        bestStreak: match.bestStreak,
        date: new Date().toLocaleDateString("pt-BR"),
        isBot: false
      };

      p.leaderboard.push(runRecord);
      p.leaderboard.sort((a, b) => b.score - a.score);
      p.leaderboard = p.leaderboard.slice(0, 20);

      const user = window.GeoCloud && window.GeoCloud.getUser();
      if (user) {
        window.GeoCloud.insertRun(user.id, runRecord).catch((err) => {
          console.warn("Erro ao salvar partida no ranking Supabase:", err);
        });
      }
    }

    saveState();

    // Rank up check
    const endRank = getRankForXp(p.totalXp).current;
    const promoted = endRank.id !== match.startRank.id;

    // Render summary view
    switchView("summary");

    if (stars >= 1 || (match.mode === "survival" && match.correctCount >= 5)) {
      window.SoundFX.victory();
      window.ConfettiFX.burst(110);
    } else {
      window.SoundFX.gameOver();
    }

    const starsEl = $("summary-stars");
    if (match.mode === "survival") {
      starsEl.textContent = "⚡";
    } else {
      starsEl.textContent = [1, 2, 3].map((n) => (n <= stars ? "⭐" : "☆")).join(" ");
    }

    const badge = $("summary-status-badge");
    if (match.mode === "survival") {
      badge.textContent = "Fim do Modo Sobrevivência";
      $("summary-title").textContent = `${match.correctCount} Países Superados!`;
      $("summary-subtitle").textContent = `Você somou ${xpGained.toLocaleString("pt-BR")} XP nesta jornada global.`;
    } else if (stars >= 1) {
      badge.textContent = "Nível Concluído!";
      $("summary-title").textContent = stars === 3 ? "Perfeição Geográfica!" : "Ótimo Desempenho!";
      $("summary-subtitle").textContent =
        match.level < DATA.LEVEL_META.length
          ? `Você garantiu ${stars} estrela(s) e avançou na campanha.`
          : "Você conquistou o nível máximo da campanha!";
    } else {
      badge.textContent = "Fim de Jogo";
      $("summary-title").textContent = "Quase lá!";
      $("summary-subtitle").textContent = "Alcance pelo menos 50% de precisão com vidas restantes para avançar.";
    }

    $("sum-score").textContent = match.score.toLocaleString("pt-BR");
    $("sum-correct").textContent = `${match.correctCount}/${totalQ}`;
    $("sum-accuracy").textContent = `${accuracy}%`;
    $("sum-streak").textContent = `${match.bestStreak}x`;

    const rankBanner = $("sum-rank-up");
    rankBanner.classList.toggle("hidden", !promoted);
    if (promoted) {
      $("sum-rank-up-text").textContent = `Você subiu para ${endRank.icon} ${endRank.name}!`;
    }

    // Review list
    const reviewList = $("summary-review-list");
    reviewList.innerHTML = match.history
      .map(
        (item) => `
      <div class="review-item ${item.correct ? "ok" : "err"}">
        <img src="${flagUrl(item.iso2)}" alt="${item.name}" onerror="this.style.display='none'" />
        <div>
          <strong>${item.name}</strong><br />
          <span class="muted">${item.capital}</span>
        </div>
      </div>
    `
      )
      .join("");

    // Next level button visibility
    const nextBtn = $("btn-sum-next");
    const canNext =
      match.mode === "campaign" &&
      match.level < DATA.LEVEL_META.length &&
      (state.settings.unlockAll || match.level + 1 <= p.unlockedLevel);
    nextBtn.classList.toggle("hidden", !canNext);

    renderHeaderAndHero();
  }

  // ==================== RANKING VIEW ====================
  function renderRankingView() {
    const p = state.progress;
    const { current } = getRankForXp(p.totalXp);
    $("ranking-your-xp").textContent = `${p.totalXp.toLocaleString("pt-BR")} XP`;

    const ladder = $("rank-ladder");
    ladder.innerHTML = DATA.RANKS.map((rank) => {
      const isCurrent = rank.id === current.id;
      const achieved = p.totalXp >= rank.minXp;
      return `
        <div class="rank-tier-row ${isCurrent ? "current" : achieved ? "achieved" : "locked"}">
          <div class="rank-tier-left">
            <span class="rank-tier-icon">${rank.icon}</span>
            <div>
              <strong>${rank.name}</strong> ${isCurrent ? '<span class="badge badge-accent">Atual</span>' : ""}
              <p class="muted small">${rank.desc}</p>
            </div>
          </div>
          <span class="mono small">${rank.minXp.toLocaleString("pt-BR")} XP</span>
        </div>
      `;
    }).join("");

    renderLeaderboardList();
  }

  async function renderLeaderboardList() {
    const list = $("leaderboard-list");
    const user = window.GeoCloud && window.GeoCloud.getUser();

    if (lbFilter === "all" && window.GeoCloud && window.GeoCloud.isAvailable()) {
      try {
        const rows = await window.GeoCloud.fetchGlobalLeaderboard(20);
        globalLeaderboardCache = rows.map((r) => ({
          name: r.nickname,
          avatar: r.avatar || "🧭",
          score: r.score,
          levelLabel: r.level_label,
          accuracy: r.accuracy,
          isPlayer: Boolean(user && r.user_id === user.id),
          isBot: false,
          isCloud: true
        }));
      } catch (err) {
        console.warn("Falha ao buscar ranking global:", err);
      }
    }

    let combined = [];
    if (lbFilter === "player") {
      combined = [...state.progress.leaderboard].map((e) => ({ ...e, isPlayer: true }));
    } else if (globalLeaderboardCache.length > 0) {
      combined = [...globalLeaderboardCache, ...DATA.RIVAL_LEADERBOARD];
    } else {
      combined = [
        ...state.progress.leaderboard.map((e) => ({ ...e, isPlayer: true })),
        ...DATA.RIVAL_LEADERBOARD
      ];
    }

    combined.sort((a, b) => b.score - a.score);
    const top = combined.slice(0, 12);

    if (top.length === 0) {
      list.innerHTML = `<p class="muted small">Você ainda não registrou nenhuma partida. Jogue um nível para entrar no placar!</p>`;
      return;
    }

    list.innerHTML = top
      .map((entry, idx) => {
        const medal = idx === 0 ? "🥇" : idx === 1 ? "🥈" : idx === 2 ? "🥉" : `#${idx + 1}`;
        const tag = entry.isPlayer ? " (Você)" : entry.isCloud ? " ☁️" : "";
        return `
          <div class="lb-row ${entry.isPlayer ? "is-player" : ""}">
            <div class="lb-left">
              <span class="lb-pos mono">${medal}</span>
              <span class="lb-avatar">${entry.avatar}</span>
              <div class="lb-meta">
                <span class="lb-name">${entry.name}${tag}</span>
                <span class="lb-detail">${entry.levelLabel} · ${entry.accuracy}% precisão</span>
              </div>
            </div>
            <span class="lb-score mono">${entry.score.toLocaleString("pt-BR")} pts</span>
          </div>
        `;
      })
      .join("");
  }

  // ==================== ATLAS VIEW ====================
  function renderAtlasView() {
    const query = normalizeText($("atlas-search").value);
    const lvlFilter = $("atlas-level-filter").value;
    const contFilter = $("atlas-continent-filter").value;
    const hideCaps = $("atlas-hide-capitals").checked;

    const filtered = DATA.COUNTRIES.filter((c) => {
      if (lvlFilter !== "all" && String(c.level) !== lvlFilter) return false;
      if (contFilter !== "all" && c.continent !== contFilter) return false;
      if (query) {
        const hay = normalizeText(`${c.name} ${c.capital}`);
        if (!hay.includes(query)) return false;
      }
      return true;
    });

    $("atlas-total-count").textContent = String(filtered.length);
    const grid = $("atlas-grid");

    if (filtered.length === 0) {
      grid.innerHTML = `<p class="muted">Nenhum país encontrado com esses filtros.</p>`;
      return;
    }

    grid.innerHTML = filtered
      .map((c) => {
        const mastered = state.progress.masteredIso.includes(c.iso2);
        return `
          <article class="atlas-card glass-sm">
            <div class="atlas-card-flag">
              <img src="${flagUrl(c.iso2)}" alt="Bandeira de ${c.name}" loading="lazy" onerror="this.style.display='none'" />
            </div>
            <div class="atlas-card-head">
              <div>
                <div class="atlas-country">${c.name}</div>
                <div class="atlas-capital ${hideCaps ? "hidden-cap" : ""}">${c.capital}</div>
              </div>
              <span class="badge badge-subtle">Nv ${c.level}${mastered ? " ✓" : ""}</span>
            </div>
            <div class="atlas-meta">${c.continent}</div>
          </article>
        `;
      })
      .join("");
  }

  // ==================== MULTIPLAYER ONLINE ====================
  function showMpScreen(subScreen) {
    $("mp-lobby").classList.toggle("hidden", subScreen !== "lobby");
    $("mp-waiting").classList.toggle("hidden", subScreen !== "waiting");
    $("mp-podium").classList.toggle("hidden", subScreen !== "podium");
  }

  function renderMultiplayerView() {
    if (mpState.room && mpState.room.status === "waiting") {
      showMpScreen("waiting");
      renderMpWaitingRoom();
    } else if (mpState.room && mpState.room.status === "finished") {
      showMpScreen("podium");
    } else {
      showMpScreen("lobby");
      refreshOpenRooms();
    }
  }

  function showMpLobbyError(msg) {
    const el = $("mp-lobby-error");
    if (!msg) {
      el.classList.add("hidden");
      return;
    }
    el.className = "auth-feedback err";
    el.textContent = msg;
    el.classList.remove("hidden");
  }

  function pickMpQuestionIsos(difficulty, count) {
    let pool = [];
    if (difficulty === "mixed") {
      for (let lvl = 1; lvl <= 6; lvl++) {
        pool.push(...shuffle(DATA.COUNTRIES.filter((c) => c.level === lvl)).slice(0, 3));
      }
      pool = pool.slice(0, count);
    } else {
      const lvl = Number(difficulty) || 1;
      pool = shuffle(DATA.COUNTRIES.filter((c) => c.level === lvl)).slice(0, count);
    }
    return pool.map((c) => c.iso2);
  }

  function buildMpPresencePayload(overrides = {}) {
    const user = window.GeoCloud && window.GeoCloud.getUser();
    return {
      userId: user ? user.id : "local",
      nickname: state.settings.nickname || "Explorador",
      avatar: state.settings.avatar || "🧭",
      ready: mpState.ready,
      score: match && match.mode === "multiplayer" ? match.score : 0,
      streak: match && match.mode === "multiplayer" ? match.streak : 0,
      answeredIndex: overrides.answeredIndex !== undefined ? overrides.answeredIndex : -1,
      isHost: Boolean(mpState.room && user && mpState.room.host_user_id === user.id),
      ...overrides
    };
  }

  async function ensureMpUser() {
    if (!window.GeoCloud || !window.GeoCloud.isAvailable()) {
      throw new Error("Supabase indisponível. Verifique sua conexão.");
    }
    let user = window.GeoCloud.getUser();
    if (!user) {
      await window.GeoCloud.signInAsGuest();
      user = window.GeoCloud.getUser();
    }
    if (!user) throw new Error("Não foi possível autenticar no Supabase.");
    return user;
  }

  async function refreshOpenRooms() {
    const container = $("mp-open-rooms");
    if (!window.GeoCloud || !window.GeoCloud.isAvailable()) {
      container.innerHTML = `<p class="muted small">Conecte-se à internet para listar salas online.</p>`;
      return;
    }

    try {
      const rooms = await window.GeoCloud.listOpenRooms(10);
      if (!rooms.length) {
        container.innerHTML = `<p class="muted small">Nenhuma sala aberta no momento. Crie a primeira!</p>`;
        return;
      }

      container.innerHTML = rooms
        .map((r) => {
          const diffLabel = r.difficulty === "mixed" ? "Misto" : `Nv ${r.difficulty}`;
          return `
            <div class="mp-open-room-row">
              <div>
                <strong>Sala <span class="mono">${r.code}</span></strong> · <span>${r.host_name}</span>
                <p class="muted small">${diffLabel} · ${r.question_count} bandeiras · ${r.timer_seconds}s</p>
              </div>
              <button type="button" class="btn btn-secondary" data-join-code="${r.code}">Entrar</button>
            </div>
          `;
        })
        .join("");

      container.querySelectorAll("[data-join-code]").forEach((btn) => {
        btn.addEventListener("click", () => {
          window.SoundFX.click();
          joinMpRoom(btn.dataset.joinCode);
        });
      });
    } catch (err) {
      container.innerHTML = `<p class="muted small">Erro ao carregar salas: ${err?.message || err}</p>`;
    }
  }

  async function createMpRoom() {
    showMpLobbyError("");
    const btn = $("btn-mp-create");
    btn.disabled = true;
    btn.textContent = "Criando sala...";

    try {
      const user = await ensureMpUser();
      const difficulty = $("mp-difficulty").value;
      const questionCount = Number($("mp-question-count").value);
      const timerSeconds = Number($("mp-timer").value);
      const questionIsos = pickMpQuestionIsos(difficulty, questionCount);

      const room = await window.GeoCloud.createRoom({
        hostUserId: user.id,
        hostName: state.settings.nickname || "Explorador",
        difficulty,
        questionCount,
        timerSeconds,
        questionIsos
      });

      enterMpRoom(room, user);
    } catch (err) {
      showMpLobbyError(err?.message || "Erro ao criar sala online.");
    } finally {
      btn.disabled = false;
      btn.textContent = "Criar Sala Online";
    }
  }

  async function joinMpRoom(code) {
    showMpLobbyError("");
    const clean = String(code || "").trim().toUpperCase();
    if (!clean) {
      showMpLobbyError("Digite um código de sala válido.");
      return;
    }

    try {
      const user = await ensureMpUser();
      const room = await window.GeoCloud.getRoom(clean);
      if (!room) {
        showMpLobbyError(`Sala "${clean}" não encontrada.`);
        return;
      }
      if (room.status !== "waiting") {
        showMpLobbyError(`A sala "${clean}" já iniciou ou foi encerrada.`);
        return;
      }

      enterMpRoom(room, user);
    } catch (err) {
      showMpLobbyError(err?.message || "Não foi possível entrar na sala.");
    }
  }

  function flattenPresence(presenceState) {
    const list = [];
    for (const [key, entries] of Object.entries(presenceState || {})) {
      if (Array.isArray(entries) && entries.length > 0) {
        list.push({ ...entries[entries.length - 1], key });
      }
    }
    list.sort((a, b) => (b.score || 0) - (a.score || 0) || (a.userId || "").localeCompare(b.userId || ""));
    return list;
  }

  function isMpCoordinator() {
    const user = window.GeoCloud && window.GeoCloud.getUser();
    if (!user || !mpState.room) return false;
    if (mpState.room.host_user_id === user.id) return true;
    const hostStillHere = mpState.players.some((p) => p.userId === mpState.room.host_user_id);
    if (hostStillHere) return false;
    const sortedIds = mpState.players.map((p) => p.userId).sort();
    return sortedIds[0] === user.id;
  }

  function enterMpRoom(room, user) {
    clearTimeout(mpState.advanceTimer);
    mpState = {
      room,
      players: [],
      ready: room.host_user_id === user.id,
      optionsByIso: {},
      advanceTimer: null,
      advancingForIndex: -1
    };

    showMpScreen("waiting");
    renderMpWaitingRoom();

    window.GeoCloud.joinRoomChannel(room.code, user.id, buildMpPresencePayload(), {
      onPresenceSync(presenceState) {
        mpState.players = flattenPresence(presenceState);
        if (!$("mp-waiting").classList.contains("hidden")) {
          renderMpWaitingRoom();
        }
        if (match && match.mode === "multiplayer") {
          renderMpLiveBar();
          maybeAdvanceMpRound();
        }
      },

      onMatchStart(payload) {
        startMpGameplay(payload);
      },

      onNextQuestion(payload) {
        if (!match || match.mode !== "multiplayer") return;
        clearTimeout(mpState.advanceTimer);
        if (payload.nextIndex > match.index) {
          match.index = payload.nextIndex;
          if (match.index >= match.questions.length) {
            finishMpMatch();
          } else {
            renderQuestion();
          }
        }
      },

      onMatchEnd() {
        if (match && match.mode === "multiplayer") {
          finishMpMatch();
        }
      },

      onReturnLobby(payload) {
        if (payload?.room) {
          mpState.room = payload.room;
        } else if (mpState.room) {
          mpState.room.status = "waiting";
        }
        mpState.ready = mpState.room?.host_user_id === user.id;
        window.GeoCloud.trackRoomState(buildMpPresencePayload({ score: 0, streak: 0, answeredIndex: -1 }));
        switchView("multiplayer");
        showMpScreen("waiting");
        renderMpWaitingRoom();
      }
    });
  }

  function renderMpWaitingRoom() {
    const room = mpState.room;
    if (!room) return;
    const user = window.GeoCloud && window.GeoCloud.getUser();
    const isHost = Boolean(user && room.host_user_id === user.id);

    const diffLabel = room.difficulty === "mixed" ? "Misto (Nv 1–6)" : `Nível ${room.difficulty}`;
    $("mp-room-meta").textContent = `${diffLabel} · ${room.question_count} Bandeiras · ${room.timer_seconds}s`;
    $("mp-room-code").textContent = room.code;
    $("mp-player-count").textContent = String(mpState.players.length);

    const listEl = $("mp-players-list");
    listEl.innerHTML = mpState.players
      .map((pl) => {
        const isMe = user && pl.userId === user.id;
        return `
          <div class="mp-player-card ${pl.ready ? "ready" : ""}">
            <div class="mp-player-left">
              <span class="lb-avatar">${pl.avatar || "🧭"}</span>
              <div>
                <strong>${pl.nickname || "Explorador"}${isMe ? " (Você)" : ""}</strong>
                <p class="muted small">${pl.isHost ? "👑 Anfitrião" : "Desafiante"}</p>
              </div>
            </div>
            <span class="badge ${pl.ready ? "badge-accent" : "badge-subtle"}">
              ${pl.ready ? "Pronto ✓" : "Aguardando"}
            </span>
          </div>
        `;
      })
      .join("");

    $("btn-mp-ready").textContent = mpState.ready ? "Cancelar Pronto" : "Ficar Pronto ✓";
    $("btn-mp-start").classList.toggle("hidden", !isHost);
    const allReady = mpState.players.length > 0 && mpState.players.every((p) => p.ready);
    $("btn-mp-start").disabled = !allReady;

    $("mp-waiting-hint").textContent =
      mpState.players.length < 2
        ? "Convide amigos com o código ou link (você também pode iniciar sozinho para testar)."
        : allReady
        ? "Todos prontos! O anfitrião pode iniciar o duelo."
        : "Aguardando todos os jogadores ficarem prontos...";
  }

  function renderMpLiveBar() {
    const bar = $("mp-live-bar");
    if (!bar || !match) return;
    const user = window.GeoCloud && window.GeoCloud.getUser();

    bar.innerHTML = mpState.players
      .map((pl) => {
        const isMe = user && pl.userId === user.id;
        const answeredCur = (pl.answeredIndex ?? -1) >= match.index;
        return `
          <div class="mp-live-chip ${isMe ? "me" : ""} ${answeredCur ? "answered" : ""}">
            <span>${pl.avatar || "🧭"}</span>
            <strong>${pl.nickname}</strong>
            <span class="mono accent">${(pl.score || 0).toLocaleString("pt-BR")}</span>
            <span>${answeredCur ? "✓" : "⏳"}</span>
          </div>
        `;
      })
      .join("");
  }

  function maybeAdvanceMpRound() {
    if (!match || match.mode !== "multiplayer" || !isMpCoordinator()) return;
    if (mpState.advancingForIndex === match.index) return;
    if (!mpState.players.length) return;

    const everyoneAnswered = mpState.players.every((p) => (p.answeredIndex ?? -1) >= match.index);
    if (!everyoneAnswered) return;

    mpState.advancingForIndex = match.index;
    clearTimeout(mpState.advanceTimer);
    mpState.advanceTimer = setTimeout(() => {
      if (!match || match.mode !== "multiplayer") return;
      const nextIndex = match.index + 1;
      if (nextIndex >= match.questions.length) {
        if (mpState.room) {
          window.GeoCloud.updateRoom(mpState.room.code, { status: "finished" }).catch(() => {});
        }
        window.GeoCloud.broadcastRoomEvent("match_end", {});
      } else {
        window.GeoCloud.broadcastRoomEvent("next_question", { nextIndex });
      }
    }, 1500);
  }

  async function hostStartMpMatch() {
    if (!mpState.room) return;
    const btn = $("btn-mp-start");
    btn.disabled = true;

    try {
      const isos =
        mpState.room.question_isos && mpState.room.question_isos.length
          ? mpState.room.question_isos
          : pickMpQuestionIsos(mpState.room.difficulty, mpState.room.question_count);

      const optionsByIso = {};
      isos.forEach((iso) => {
        const c = DATA.COUNTRIES.find((x) => x.iso2 === iso);
        if (c) optionsByIso[iso] = buildOptions(c);
      });

      await window.GeoCloud.updateRoom(mpState.room.code, {
        status: "playing",
        question_isos: isos
      });

      await window.GeoCloud.broadcastRoomEvent("match_start", {
        questionIsos: isos,
        optionsByIso,
        timerSeconds: mpState.room.timer_seconds
      });
    } catch (err) {
      alert("Erro ao iniciar duelo: " + (err?.message || err));
      btn.disabled = false;
    }
  }

  function startMpGameplay(payload) {
    clearTimer();
    clearTimeout(mpState.advanceTimer);

    const questions = (payload.questionIsos || [])
      .map((iso) => DATA.COUNTRIES.find((c) => c.iso2 === iso))
      .filter(Boolean);

    mpState.optionsByIso = payload.optionsByIso || {};
    mpState.advancingForIndex = -1;
    if (mpState.room) mpState.room.status = "playing";

    match = {
      mode: "multiplayer",
      level: 1,
      questions,
      index: 0,
      score: 0,
      streak: 0,
      bestStreak: 0,
      correctCount: 0,
      lives: 99,
      maxLives: 99,
      lifelines: { fifty: 0, hint: 0 },
      answered: false,
      hintUsed: false,
      history: [],
      timerLimit: Number(payload.timerSeconds || 15),
      timeLeft: Number(payload.timerSeconds || 15),
      startRank: getRankForXp(state.progress.totalXp).current
    };

    window.GeoCloud.trackRoomState(buildMpPresencePayload({ score: 0, streak: 0, answeredIndex: -1 }));
    switchView("play");
    renderLives();
    renderQuestion();
  }

  function finishMpMatch() {
    clearTimer();
    clearTimeout(mpState.advanceTimer);

    const totalQ = match ? match.questions.length : 1;
    const accuracy = match ? Math.round((match.correctCount / Math.max(1, totalQ)) * 100) : 0;
    const finalScore = match ? match.score : 0;
    const myBestStreak = match ? match.bestStreak : 0;

    if (finalScore > 0) {
      state.progress.totalXp += finalScore;
      if (finalScore > state.progress.bestScore) state.progress.bestScore = finalScore;
      const runRecord = {
        name: state.settings.nickname || "Explorador",
        avatar: state.settings.avatar || "🧭",
        mode: "campaign",
        level: 1,
        score: finalScore,
        levelLabel: `Duelo (${mpState.room?.code || "Online"})`,
        accuracy,
        bestStreak: myBestStreak,
        date: new Date().toLocaleDateString("pt-BR"),
        isBot: false
      };
      state.progress.leaderboard.push(runRecord);
      state.progress.leaderboard.sort((a, b) => b.score - a.score);
      state.progress.leaderboard = state.progress.leaderboard.slice(0, 20);

      const user = window.GeoCloud && window.GeoCloud.getUser();
      if (user) {
        window.GeoCloud.insertRun(user.id, runRecord).catch(() => {});
      }
      saveState();
    }

    if (mpState.room) mpState.room.status = "finished";
    match = null;

    const sorted = [...mpState.players].sort((a, b) => (b.score || 0) - (a.score || 0));
    const user = window.GeoCloud && window.GeoCloud.getUser();
    const isWinner = sorted.length > 0 && user && sorted[0].userId === user.id;

    switchView("multiplayer");
    showMpScreen("podium");

    if (isWinner) {
      window.SoundFX.victory();
      window.ConfettiFX.burst(120);
    } else {
      window.SoundFX.click();
    }

    $("mp-podium-title").textContent =
      sorted.length > 0 ? `🏆 ${sorted[0].nickname} Venceu!` : "Duelo Encerrado";
    $("mp-podium-subtitle").textContent = `Você somou +${finalScore.toLocaleString("pt-BR")} XP nesta partida.`;

    $("mp-podium-list").innerHTML = sorted
      .map((pl, idx) => {
        const medal = idx === 0 ? "🥇" : idx === 1 ? "🥈" : idx === 2 ? "🥉" : `#${idx + 1}`;
        const isMe = user && pl.userId === user.id;
        return `
          <div class="lb-row ${isMe ? "is-player" : ""}">
            <div class="lb-left">
              <span class="lb-pos mono">${medal}</span>
              <span class="lb-avatar">${pl.avatar || "🧭"}</span>
              <div class="lb-meta">
                <span class="lb-name">${pl.nickname}${isMe ? " (Você)" : ""}</span>
                <span class="lb-detail">Combo: ${pl.streak || 0}x</span>
              </div>
            </div>
            <span class="lb-score mono">${(pl.score || 0).toLocaleString("pt-BR")} pts</span>
          </div>
        `;
      })
      .join("");

    const isHost = Boolean(user && mpState.room && mpState.room.host_user_id === user.id);
    $("btn-mp-rematch").classList.toggle("hidden", !isHost);
    renderHeaderAndHero();
  }

  function leaveMpRoom() {
    clearTimer();
    clearTimeout(mpState.advanceTimer);
    const user = window.GeoCloud && window.GeoCloud.getUser();
    if (mpState.room && user && mpState.room.host_user_id === user.id && mpState.room.status === "waiting") {
      window.GeoCloud.deleteRoom(mpState.room.code).catch(() => {});
    }
    window.GeoCloud.leaveRoomChannel();
    mpState.room = null;
    mpState.players = [];
    match = null;
    showMpScreen("lobby");
    refreshOpenRooms();
  }

  // ==================== EVENT BINDINGS ====================
  function bindEvents() {
    // Top nav
    document.querySelectorAll(".nav-tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        window.SoundFX.click();
        switchView(tab.dataset.view);
      });
    });

    $("brand-home").addEventListener("click", () => {
      window.SoundFX.click();
      switchView("levels");
    });

    $("quick-sound-btn").addEventListener("click", () => {
      state.settings.soundEnabled = !state.settings.soundEnabled;
      saveState();
      applySettingsToUI();
      if (state.settings.soundEnabled) window.SoundFX.click();
    });

    // Hero CTAs
    $("btn-continue-campaign").addEventListener("click", () => {
      window.SoundFX.click();
      const lvl = Math.min(DATA.LEVEL_META.length, state.progress.unlockedLevel);
      startMatch({ mode: "campaign", level: lvl });
    });

    $("btn-survival-mode").addEventListener("click", () => {
      window.SoundFX.click();
      startMatch({ mode: "survival" });
    });

    $("btn-hero-multiplayer").addEventListener("click", () => {
      window.SoundFX.click();
      switchView("multiplayer");
    });

    // Multiplayer controls
    $("btn-mp-create").addEventListener("click", () => {
      window.SoundFX.click();
      createMpRoom();
    });

    $("mp-join-form").addEventListener("submit", (e) => {
      e.preventDefault();
      window.SoundFX.click();
      joinMpRoom($("mp-join-code").value);
    });

    $("btn-mp-refresh").addEventListener("click", () => {
      window.SoundFX.click();
      refreshOpenRooms();
    });

    $("btn-mp-copy-code").addEventListener("click", async () => {
      if (!mpState.room) return;
      try {
        await navigator.clipboard.writeText(mpState.room.code);
        $("btn-mp-copy-code").textContent = "Copiado ✓";
        setTimeout(() => ($("btn-mp-copy-code").textContent = "Copiar Código"), 1500);
      } catch (_) {}
    });

    $("btn-mp-copy-link").addEventListener("click", async () => {
      if (!mpState.room) return;
      const url = `${window.location.origin}${window.location.pathname}?room=${mpState.room.code}`;
      try {
        await navigator.clipboard.writeText(url);
        $("btn-mp-copy-link").textContent = "Link Copiado ✓";
        setTimeout(() => ($("btn-mp-copy-link").textContent = "Copiar Link"), 1500);
      } catch (_) {}
    });

    $("btn-mp-ready").addEventListener("click", () => {
      window.SoundFX.click();
      mpState.ready = !mpState.ready;
      window.GeoCloud.trackRoomState(buildMpPresencePayload());
      renderMpWaitingRoom();
    });

    $("btn-mp-start").addEventListener("click", () => {
      window.SoundFX.click();
      hostStartMpMatch();
    });

    $("btn-mp-leave").addEventListener("click", () => {
      window.SoundFX.click();
      leaveMpRoom();
    });

    $("btn-mp-back-lobby").addEventListener("click", () => {
      window.SoundFX.click();
      leaveMpRoom();
    });

    $("btn-mp-rematch").addEventListener("click", async () => {
      if (!mpState.room) return;
      window.SoundFX.click();
      const newIsos = pickMpQuestionIsos(mpState.room.difficulty, mpState.room.question_count);
      try {
        const updated = await window.GeoCloud.updateRoom(mpState.room.code, {
          status: "waiting",
          question_isos: newIsos
        });
        await window.GeoCloud.broadcastRoomEvent("return_lobby", { room: updated });
      } catch (err) {
        alert("Erro ao reiniciar sala: " + (err?.message || err));
      }
    });

    // Arena controls
    $("btn-exit-game").addEventListener("click", () => {
      window.SoundFX.click();
      clearTimer();
      if (match && match.mode === "multiplayer") {
        leaveMpRoom();
        switchView("multiplayer");
        return;
      }
      match = null;
      switchView("levels");
    });

    $("btn-next-question").addEventListener("click", advanceQuestion);
    $("btn-lifeline-5050").addEventListener("click", useFiftyFifty);
    $("btn-lifeline-hint").addEventListener("click", useHint);

    $("typing-form").addEventListener("submit", (e) => {
      e.preventDefault();
      if (!match || match.answered) return;
      const val = $("typing-input").value.trim();
      if (!val) return;
      handleAnswer(val);
    });

    // Keyboard shortcuts during gameplay
    document.addEventListener("keydown", (e) => {
      if (!$("view-play").classList.contains("active") || !match) return;

      if (!match.answered && state.settings.inputMode === "choice") {
        if (["1", "2", "3", "4"].includes(e.key)) {
          const idx = Number(e.key) - 1;
          const btns = document.querySelectorAll(".option-btn");
          if (btns[idx] && !btns[idx].disabled) {
            btns[idx].click();
          }
        }
      } else if (match.answered && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        advanceQuestion();
      }
    });

    // Summary actions
    $("btn-sum-levels").addEventListener("click", () => {
      window.SoundFX.click();
      switchView("levels");
    });
    $("btn-sum-retry").addEventListener("click", () => {
      window.SoundFX.click();
      startMatch({ mode: match.mode, level: match.level });
    });
    $("btn-sum-next").addEventListener("click", () => {
      window.SoundFX.click();
      startMatch({ mode: "campaign", level: Math.min(DATA.LEVEL_META.length, match.level + 1) });
    });

    // Leaderboard filters
    document.querySelectorAll("[data-lb-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        lbFilter = btn.dataset.lbFilter;
        document.querySelectorAll("[data-lb-filter]").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        renderLeaderboardList();
      });
    });

    // Atlas filters
    $("atlas-search").addEventListener("input", renderAtlasView);
    $("atlas-level-filter").addEventListener("change", renderAtlasView);
    $("atlas-continent-filter").addEventListener("change", renderAtlasView);
    $("atlas-hide-capitals").addEventListener("change", renderAtlasView);

    // Settings bindings
    $("set-nickname").addEventListener("input", (e) => {
      state.settings.nickname = e.target.value.trim() || "Explorador";
      saveState();
    });

    document.querySelectorAll(".avatar-opt").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.settings.avatar = btn.dataset.avatar;
        saveState();
        applySettingsToUI();
        window.SoundFX.click();
      });
    });

    const bindSetting = (id, key, transform = (v) => v, onAfter = null) => {
      const el = $(id);
      const eventName = el.type === "range" ? "input" : "change";
      el.addEventListener(eventName, () => {
        const raw = el.type === "checkbox" ? el.checked : el.value;
        state.settings[key] = transform(raw);
        saveState();
        applySettingsToUI();
        if (onAfter) onAfter();
      });
    };

    bindSetting("set-input-mode", "inputMode");
    bindSetting("set-timer", "timerSeconds", Number);
    bindSetting("set-lives", "startingLives", Number);
    bindSetting("set-questions-per-round", "questionsPerRound", Number);
    bindSetting("set-unlock-all", "unlockAll", Boolean);
    bindSetting("set-sound-enabled", "soundEnabled", Boolean, () => window.SoundFX.click());
    bindSetting("set-volume", "volume", Number);
    bindSetting("set-theme", "theme");
    bindSetting("set-show-continent", "showContinent", Boolean);
    bindSetting("set-reduced-motion", "reducedMotion", Boolean);

    $("btn-reset-leaderboard").addEventListener("click", async () => {
      if (confirm("Deseja remover todas as suas partidas do placar?")) {
        state.progress.leaderboard = [];
        const user = window.GeoCloud && window.GeoCloud.getUser();
        if (user) {
          try {
            await window.GeoCloud.deleteOwnRuns(user.id);
          } catch (err) {
            console.warn("Erro ao limpar partidas na nuvem:", err);
          }
        }
        saveState();
        window.SoundFX.click();
        alert("Placar pessoal limpo com sucesso.");
      }
    });

    $("btn-reset-all").addEventListener("click", async () => {
      if (confirm("Tem certeza? Isso apagará seu XP, estrelas, países dominados e placar.")) {
        state.progress = { ...DEFAULT_PROGRESS };
        const user = window.GeoCloud && window.GeoCloud.getUser();
        if (user) {
          try {
            await window.GeoCloud.deleteOwnRuns(user.id);
            await window.GeoCloud.upsertProfile(user.id, state);
          } catch (err) {
            console.warn("Erro ao resetar dados na nuvem:", err);
          }
        }
        saveState(false);
        renderLevelsView();
        window.SoundFX.click();
        alert("Progresso reiniciado.");
      }
    });

    // Cloud Auth Modal controls
    const openAuthModal = () => {
      window.SoundFX.click();
      $("auth-feedback").classList.add("hidden");
      if ($("auth-nickname")) $("auth-nickname").value = state.settings.nickname || "Explorador";
      updateAuthSubmitLabel();
      $("auth-modal").classList.remove("hidden");
    };

    const closeAuthModal = () => {
      localStorage.setItem("geocapital_auth_seen", "1");
      $("auth-modal").classList.add("hidden");
    };

    $("btn-cloud-auth").addEventListener("click", openAuthModal);
    $("btn-close-auth").addEventListener("click", closeAuthModal);
    $("auth-modal").addEventListener("click", (e) => {
      if (e.target === $("auth-modal")) closeAuthModal();
    });

    $("btn-enter-guest").addEventListener("click", async () => {
      const btn = $("btn-enter-guest");
      const nickInput = $("auth-nickname").value.trim();
      if (nickInput) {
        state.settings.nickname = nickInput;
        saveState(false);
        applySettingsToUI();
      }

      btn.disabled = true;
      btn.textContent = "Conectando visitante...";
      try {
        if (window.GeoCloud && window.GeoCloud.isAvailable() && !window.GeoCloud.getUser()) {
          await window.GeoCloud.signInAsGuest();
        }
        closeAuthModal();
        window.SoundFX.click();
      } catch (err) {
        // Fallback: still allow playing locally even if offline
        closeAuthModal();
      } finally {
        btn.disabled = false;
        btn.innerHTML = "🧭 Entrar como Visitante (Solo &amp; Online)";
      }
    });

    const updateAuthSubmitLabel = () => {
      const currentUser = window.GeoCloud && window.GeoCloud.getUser();
      const isAnon = Boolean(currentUser && currentUser.is_anonymous);
      $("btn-auth-submit").textContent =
        authMode === "login"
          ? "Entrar e Sincronizar"
          : isAnon
          ? "Vincular E-mail e Salvar"
          : "Criar Conta e Sincronizar";
      $("btn-forgot-password").classList.toggle("hidden", authMode !== "login");
    };

    $("btn-forgot-password").addEventListener("click", async () => {
      const email = $("auth-email").value.trim();
      const fb = $("auth-feedback");
      if (!email) {
        fb.className = "auth-feedback err";
        fb.textContent = "Digite seu e-mail acima primeiro para recuperar a senha.";
        fb.classList.remove("hidden");
        $("auth-email").focus();
        return;
      }
      try {
        await window.GeoCloud.resetPassword(email);
        fb.className = "auth-feedback ok";
        fb.textContent = "E-mail de recuperação enviado! Confira sua caixa de entrada.";
        fb.classList.remove("hidden");
      } catch (err) {
        fb.className = "auth-feedback err";
        fb.textContent = err?.message || "Erro ao enviar e-mail de recuperação.";
        fb.classList.remove("hidden");
      }
    });

    document.querySelectorAll(".auth-tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        authMode = tab.dataset.authMode;
        document.querySelectorAll(".auth-tab").forEach((t) => t.classList.remove("active"));
        tab.classList.add("active");
        updateAuthSubmitLabel();
        $("auth-feedback").classList.add("hidden");
      });
    });

    $("auth-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const email = $("auth-email").value.trim();
      const password = $("auth-password").value;
      const fb = $("auth-feedback");
      const btn = $("btn-auth-submit");
      const currentUser = window.GeoCloud && window.GeoCloud.getUser();
      const isAnon = Boolean(currentUser && currentUser.is_anonymous);

      fb.classList.add("hidden");
      btn.disabled = true;
      btn.textContent = "Conectando...";

      try {
        if (authMode === "login") {
          await window.GeoCloud.signIn(email, password);
          fb.className = "auth-feedback ok";
          fb.textContent = "Login realizado! Progresso sincronizado.";
          fb.classList.remove("hidden");
          setTimeout(closeAuthModal, 700);
        } else if (isAnon) {
          const res = await window.GeoCloud.linkGuestAccount(email, password);
          fb.className = "auth-feedback ok";
          if (res?.needsEmailConfirmation) {
            fb.textContent = "E-mail enviado! Confirme o link no seu e-mail para finalizar a vinculação.";
          } else {
            fb.textContent = "Conta vinculada com sucesso! Seu progresso foi mantido.";
            await handleAuthChange(window.GeoCloud.getUser());
            setTimeout(closeAuthModal, 800);
          }
          fb.classList.remove("hidden");
        } else {
          const res = await window.GeoCloud.signUp(email, password);
          if (res?.session) {
            fb.className = "auth-feedback ok";
            fb.textContent = "Conta criada e conectada com sucesso!";
            fb.classList.remove("hidden");
            setTimeout(closeAuthModal, 800);
          } else {
            fb.className = "auth-feedback ok";
            fb.textContent = "Conta criada! Verifique seu e-mail para confirmar e depois faça login.";
            fb.classList.remove("hidden");
          }
        }
      } catch (err) {
        fb.className = "auth-feedback err";
        fb.textContent = err?.message || "Não foi possível autenticar. Tente novamente.";
        fb.classList.remove("hidden");
      } finally {
        btn.disabled = false;
        updateAuthSubmitLabel();
      }
    });

    $("btn-force-sync").addEventListener("click", async () => {
      const user = window.GeoCloud && window.GeoCloud.getUser();
      if (!user) return;
      setSyncIndicator("syncing", "Sincronizando...");
      try {
        await window.GeoCloud.upsertProfile(user.id, state);
        setSyncIndicator("online", "Nuvem");
        $("auth-last-sync").textContent = `Sincronizado agora (${new Date().toLocaleTimeString("pt-BR")})`;
        window.SoundFX.click();
      } catch (err) {
        setSyncIndicator("offline", "Erro Sync");
        alert("Falha ao sincronizar: " + (err?.message || err));
      }
    });

    const performLogout = async () => {
      try {
        if (mpState.room) {
          leaveMpRoom();
        }
        await window.GeoCloud.signOut();
        localStorage.removeItem("geocapital_auth_seen");
        window.SoundFX.click();
        openAuthModal();
      } catch (err) {
        alert("Erro ao encerrar sessão: " + (err?.message || err));
      }
    };

    $("btn-auth-logout").addEventListener("click", performLogout);
    $("btn-guest-logout").addEventListener("click", performLogout);
    $("btn-header-logout").addEventListener("click", performLogout);
    $("btn-settings-logout").addEventListener("click", performLogout);
  }

  // ==================== INIT ====================
  function init() {
    applySettingsToUI();
    bindEvents();
    renderLevelsView();
    if (window.GeoCloud) {
      window.GeoCloud.init(handleAuthChange);
    }
  }

  init();
})();
