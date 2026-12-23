/**
 * GeoCapital — Integração Supabase (Auth Anônimo + Conta Permanente + Persistência Postgres)
 */

window.GeoCloud = (() => {
  const SUPABASE_URL = "https://ztvqognoyonhlsruvmyl.supabase.co";
  const SUPABASE_KEY = "sb_publishable_x45oqYZubggY3eWOGDms7A_owoLQV_G";

  let client = null;
  let currentUser = null;

  function getClient() {
    if (!client && window.supabase && typeof window.supabase.createClient === "function") {
      client = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
    }
    return client;
  }

  async function init(onAuthChanged) {
    const sb = getClient();
    if (!sb) return null;

    try {
      const { data } = await sb.auth.getSession();
      currentUser = data?.session?.user || null;

      if (onAuthChanged) await onAuthChanged(currentUser);

      sb.auth.onAuthStateChange(async (_event, session) => {
        const nextUser = session?.user || null;
        const changed =
          (nextUser?.id || null) !== (currentUser?.id || null) ||
          Boolean(nextUser?.is_anonymous) !== Boolean(currentUser?.is_anonymous);
        currentUser = nextUser;
        if (changed && onAuthChanged) {
          await onAuthChanged(currentUser);
        }
      });
    } catch (err) {
      console.warn("Supabase init warning:", err);
    }

    return currentUser;
  }

  function getUser() {
    return currentUser;
  }

  function isAvailable() {
    return Boolean(getClient());
  }

  async function signInAsGuest() {
    const sb = getClient();
    if (!sb) throw new Error("SDK do Supabase indisponível.");
    const { data, error } = await sb.auth.signInAnonymously();
    if (error) throw error;
    currentUser = data?.user || null;
    return data;
  }

  async function signUp(email, password) {
    const sb = getClient();
    if (!sb) throw new Error("SDK do Supabase indisponível (verifique sua conexão).");
    const { data, error } = await sb.auth.signUp({ email, password });
    if (error) throw error;
    return data;
  }

  async function linkGuestAccount(email, password) {
    const sb = getClient();
    if (!sb) throw new Error("SDK do Supabase indisponível.");

    const { error: emailErr } = await sb.auth.updateUser({ email });
    if (emailErr) throw emailErr;

    const { error: passErr } = await sb.auth.updateUser({ password });
    if (passErr) {
      // If email confirmation is required, email update is pending confirmation
      if (/confirm|email/i.test(passErr.message || "")) {
        return { needsEmailConfirmation: true };
      }
      throw passErr;
    }

    const { data: refreshed } = await sb.auth.refreshSession();
    if (refreshed?.user) currentUser = refreshed.user;
    return { needsEmailConfirmation: false, user: currentUser };
  }

  async function signIn(email, password) {
    const sb = getClient();
    if (!sb) throw new Error("SDK do Supabase indisponível (verifique sua conexão).");
    const { data, error } = await sb.auth.signInWithPassword({ email, password });
    if (error) throw error;
    return data;
  }

  async function signOut() {
    const sb = getClient();
    if (!sb) return;
    const { error } = await sb.auth.signOut();
    if (error) throw error;
    currentUser = null;
  }

  async function resetPassword(email) {
    const sb = getClient();
    if (!sb) throw new Error("SDK do Supabase indisponível.");
    const { error } = await sb.auth.resetPasswordForEmail(email, {
      redirectTo: `${window.location.origin}${window.location.pathname}`
    });
    if (error) throw error;
  }

  async function fetchProfile(userId) {
    const sb = getClient();
    if (!sb || !userId) return null;
    const { data, error } = await sb
      .from("player_profiles")
      .select("*")
      .eq("user_id", userId)
      .maybeSingle();
    if (error) throw error;
    return data;
  }

  async function upsertProfile(userId, localState) {
    const sb = getClient();
    if (!sb || !userId) return null;

    const p = localState.progress;
    const s = localState.settings;
    const payload = {
      user_id: userId,
      nickname: (s.nickname || "Explorador").slice(0, 24),
      avatar: (s.avatar || "🧭").slice(0, 8),
      total_xp: Math.max(0, Number(p.totalXp) || 0),
      best_score: Math.max(0, Number(p.bestScore) || 0),
      best_streak: Math.max(0, Number(p.bestStreak) || 0),
      total_answered: Math.max(0, Number(p.totalAnswered) || 0),
      total_correct: Math.max(0, Number(p.totalCorrect) || 0),
      unlocked_level: Math.min(6, Math.max(1, Number(p.unlockedLevel) || 1)),
      mastered_iso: Array.isArray(p.masteredIso) ? p.masteredIso : [],
      level_stats: p.levelStats || {},
      settings: s || {}
    };

    const { data, error } = await sb
      .from("player_profiles")
      .upsert(payload, { onConflict: "user_id" })
      .select()
      .single();

    if (error) throw error;
    return data;
  }

  async function insertRun(userId, run) {
    const sb = getClient();
    if (!sb || !userId || !run || run.score <= 0) return null;

    const { data, error } = await sb
      .from("leaderboard_runs")
      .insert({
        user_id: userId,
        nickname: (run.name || "Explorador").slice(0, 24),
        avatar: (run.avatar || "🧭").slice(0, 8),
        mode: run.mode,
        level: run.mode === "campaign" ? run.level : null,
        level_label: run.levelLabel,
        score: run.score,
        accuracy: run.accuracy,
        best_streak: run.bestStreak || 0
      })
      .select()
      .single();

    if (error) throw error;
    return data;
  }

  async function fetchGlobalLeaderboard(limit = 20) {
    const sb = getClient();
    if (!sb) return [];

    const { data, error } = await sb
      .from("leaderboard_runs")
      .select("id, user_id, nickname, avatar, mode, level, level_label, score, accuracy, best_streak, created_at")
      .order("score", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(limit);

    if (error) throw error;
    return data || [];
  }

  async function deleteOwnRuns(userId) {
    const sb = getClient();
    if (!sb || !userId) return;
    const { error } = await sb.from("leaderboard_runs").delete().eq("user_id", userId);
    if (error) throw error;
  }

  // ==================== MULTIPLAYER ROOMS & REALTIME ====================
  let roomChannel = null;

  function generateRoomCode() {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let code = "";
    for (let i = 0; i < 6; i++) {
      code += chars[Math.floor(Math.random() * chars.length)];
    }
    return code;
  }

  async function createRoom({ hostUserId, hostName, difficulty, questionCount, timerSeconds, questionIsos }) {
    const sb = getClient();
    if (!sb || !hostUserId) throw new Error("Sessão Supabase necessária para criar sala.");

    const code = generateRoomCode();
    const { data, error } = await sb
      .from("multiplayer_rooms")
      .insert({
        code,
        host_user_id: hostUserId,
        host_name: (hostName || "Explorador").slice(0, 24),
        status: "waiting",
        difficulty,
        question_count: Number(questionCount),
        timer_seconds: Number(timerSeconds),
        question_isos: questionIsos || []
      })
      .select()
      .single();

    if (error) throw error;
    return data;
  }

  async function getRoom(code) {
    const sb = getClient();
    if (!sb) throw new Error("SDK Supabase indisponível.");
    const clean = String(code || "").trim().toUpperCase();
    const { data, error } = await sb
      .from("multiplayer_rooms")
      .select("*")
      .eq("code", clean)
      .maybeSingle();
    if (error) throw error;
    return data;
  }

  async function listOpenRooms(limit = 10) {
    const sb = getClient();
    if (!sb) return [];
    const { data, error } = await sb
      .from("multiplayer_rooms")
      .select("code, host_name, status, difficulty, question_count, timer_seconds, created_at")
      .eq("status", "waiting")
      .order("created_at", { ascending: false })
      .limit(limit);
    if (error) throw error;
    return data || [];
  }

  async function updateRoom(code, patch) {
    const sb = getClient();
    if (!sb) return null;
    const { data, error } = await sb
      .from("multiplayer_rooms")
      .update(patch)
      .eq("code", code)
      .select()
      .single();
    if (error) throw error;
    return data;
  }

  async function deleteRoom(code) {
    const sb = getClient();
    if (!sb || !code) return;
    await sb.from("multiplayer_rooms").delete().eq("code", code);
  }

  function joinRoomChannel(code, userId, initialState, handlers = {}) {
    const sb = getClient();
    if (!sb) throw new Error("SDK Supabase indisponível.");

    leaveRoomChannel();

    const channel = sb.channel(`mp-room-${code}`, {
      config: {
        presence: { key: userId },
        broadcast: { self: true }
      }
    });

    channel.on("presence", { event: "sync" }, () => {
      if (handlers.onPresenceSync) {
        handlers.onPresenceSync(channel.presenceState());
      }
    });

    channel.on("broadcast", { event: "match_start" }, ({ payload }) => {
      if (handlers.onMatchStart) handlers.onMatchStart(payload);
    });

    channel.on("broadcast", { event: "next_question" }, ({ payload }) => {
      if (handlers.onNextQuestion) handlers.onNextQuestion(payload);
    });

    channel.on("broadcast", { event: "match_end" }, ({ payload }) => {
      if (handlers.onMatchEnd) handlers.onMatchEnd(payload);
    });

    channel.on("broadcast", { event: "return_lobby" }, ({ payload }) => {
      if (handlers.onReturnLobby) handlers.onReturnLobby(payload);
    });

    channel.subscribe(async (status) => {
      if (status === "SUBSCRIBED") {
        await channel.track(initialState);
        if (handlers.onSubscribed) handlers.onSubscribed();
      }
    });

    roomChannel = channel;
    return channel;
  }

  async function trackRoomState(statePayload) {
    if (!roomChannel) return;
    await roomChannel.track(statePayload);
  }

  async function broadcastRoomEvent(event, payload) {
    if (!roomChannel) return;
    await roomChannel.send({
      type: "broadcast",
      event,
      payload
    });
  }

  function leaveRoomChannel() {
    const sb = getClient();
    if (roomChannel && sb) {
      try {
        roomChannel.untrack();
        sb.removeChannel(roomChannel);
      } catch (_) {
        // ignore cleanup errors
      }
    }
    roomChannel = null;
  }

  return {
    init,
    getUser,
    isAvailable,
    signInAsGuest,
    signUp,
    linkGuestAccount,
    signIn,
    signOut,
    resetPassword,
    fetchProfile,
    upsertProfile,
    insertRun,
    fetchGlobalLeaderboard,
    deleteOwnRuns,
    createRoom,
    getRoom,
    listOpenRooms,
    updateRoom,
    deleteRoom,
    joinRoomChannel,
    trackRoomState,
    broadcastRoomEvent,
    leaveRoomChannel
  };
})();
