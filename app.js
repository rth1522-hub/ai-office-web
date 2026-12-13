(function () {
  const cfg = window.AI_OFFICE_CONFIG || {};
  const TOKEN_KEY = "ai_office_token";
  const USER_KEY = "ai_office_user";
  const MODE_KEY = "ai_office_mode";
  const TURNS_KEY = "ai_office_turns";

  let directTarget = "agent-room";
  let mode = sessionStorage.getItem(MODE_KEY) || "single";
  let meetingTurns = parseInt(sessionStorage.getItem(TURNS_KEY) || "3", 10);
  if (![3, 6, 9].includes(meetingTurns)) meetingTurns = 3;

  let hiddenCutoff = 0;
  let lastItems = [];

  const $ = (id) => document.getElementById(id);

  function getToken() { return sessionStorage.getItem(TOKEN_KEY); }

  function logout(msg) {
    sessionStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(USER_KEY);
    $("app").classList.add("hidden");
    $("login-gate").classList.remove("hidden");
    if (msg) {
      $("login-error").textContent = msg;
      $("login-error").classList.remove("hidden");
    }
  }

  async function api(path, options = {}) {
    const token = getToken();
    const headers = Object.assign({ "Content-Type": "application/json" }, options.headers || {});
    if (token) headers["Authorization"] = `Bearer ${token}`;
    const res = await fetch(`${cfg.RELAY_URL}${path}`, Object.assign({}, options, { headers }));
    if (res.status === 401) {
      logout("세션이 만료되었어요. 다시 로그인해 주세요.");
      throw new Error("Unauthorized");
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  function stripTurn1Prefix(text) {
    return (text || "").replace(/^\[자동 회의\s+\d+\/\d+\]\s*주제:\s*/i, "");
  }

  function renderDirect(items) {
    const root = $("direct-list");
    if (!items.length) {
      root.innerHTML = `<div class="relay-badge">아직 지시 내역이 없어요.</div>`;
      return;
    }
    root.innerHTML = items.slice().reverse().map((it) => {
      const who = it.source === "pickle" ? "피클 AI" : it.source === "gemini" ? "제미나이" : "메타 뮤즈";
      const status = it.status === "done" ? "답변 완료" : "대기 중";
      return `
        <div class="direct-card">
          <div class="direct-meta"><span>${who}</span><span>${status}</span></div>
          <div class="direct-q">${escapeHtml(stripTurn1Prefix(it.message))}</div>
          ${it.reply ? `<div class="direct-a">${escapeHtml(it.reply)}</div>` : ""}
        </div>
      `;
    }).join("");
  }

  function renderRoom(items) {
    lastItems = items;
    const visible = items.slice(hiddenCutoff);
    const hasPending = items.some((it) => it.status === "pending");
    $("room-status").textContent = hasPending ? "다음 답변을 기다려요" : "대화 대기 중";
    $("btn-restore-view").classList.toggle("hidden", hiddenCutoff === 0);

    const feed = $("chat-feed");
    if (!visible.length) {
      feed.innerHTML = `<div class="relay-badge">대화를 시작해 보세요.</div>`;
      return;
    }

    const html = [];
    for (const it of visible) {
      const turn = it.turn_index || 1;
      const maxT = it.max_turns || 1;
      const isMeeting = Boolean(it.meeting_id && maxT >= 2);
      const badgeText = isMeeting ? `<span class="turn-tag">회의 ${turn}/${maxT}</span>` : "";

      if (!isMeeting || turn === 1) {
        const qText = isMeeting ? stripTurn1Prefix(it.message) : it.message;
        html.push(`
          <div class="msg-row me">
            <div class="msg-col">
              <div class="sender">${badgeText}<span>나</span></div>
              <div class="bubble me">${escapeHtml(qText)}</div>
            </div>
          </div>
        `);
      } else {
        const nextWho = it.source === "pickle" ? "피클AI" : it.source === "gemini" ? "제미나이" : "메타 뮤즈";
        html.push(`<div class="relay-badge">🤝 회의 ${turn}/${maxT} · ${nextWho}에게 전달 중</div>`);
      }

      if (it.status === "done" && it.reply) {
        const isPickle = it.source === "pickle";
        const isGemini = it.source === "gemini";
        const cls = isPickle ? "pickle" : isGemini ? "gemini" : "muse";
        const avatar = isPickle ? "ㅌ" : isGemini ? "G" : "M";
        const name = isPickle ? "피클AI" : isGemini ? "제미나이" : "메타 뮤즈";
        html.push(`
          <div class="msg-row">
            <div class="avatar ${cls}">${avatar}</div>
            <div class="msg-col">
              <div class="sender"><span>${name}</span>${badgeText}</div>
              <div class="bubble ${cls}">${escapeHtml(it.reply)}</div>
            </div>
          </div>
        `);
      }
    }
    feed.innerHTML = html.join("");
    feed.scrollTop = feed.scrollHeight;
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  async function syncDirect() {
    if (!getToken()) return;
    try {
      const [repRes, feedRes] = await Promise.all([
        api("/api/muse-chat/replies"),
        api("/api/agent-chat/feed"),
      ]);
      const unacked = (repRes.items || []).map((it) => it.id);
      if (unacked.length) {
        await api("/api/muse-chat/ack", {
          method: "POST",
          body: JSON.stringify({ ids: unacked }),
        });
      }
      const singles = (feedRes.items || []).filter((it) => !it.meeting_id);
      renderDirect(singles);
    } catch (_) {}
  }

  async function syncRoom() {
    if (!getToken()) return;
    try {
      const res = await api("/api/agent-chat/feed");
      renderRoom(res.items || []);
    } catch (_) {}
  }

  function updateModeUI() {
    document.querySelectorAll(".mode-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.mode === mode);
    });
    document.querySelectorAll(".pill").forEach((p) => {
      p.classList.toggle("active", parseInt(p.dataset.turns, 10) === meetingTurns);
    });
    const isMeeting = mode === "meeting";
    $("turn-pills").classList.toggle("hidden", !isMeeting);
    $("mode-hint").textContent = isMeeting
      ? `메타 뮤즈·피클AI·제미나이가 ${meetingTurns}턴 동안 3자 자동 회의를 진행합니다.`
      : "메타 뮤즈에게 1회 질문을 보냅니다.";
    $("room-input").placeholder = isMeeting
      ? `${meetingTurns}턴 자동 회의 주제를 입력하세요...`
      : "1회 질문 메시지를 입력하세요...";
  }

  function enterApp() {
    const user = JSON.parse(sessionStorage.getItem(USER_KEY) || "{}");
    $("user-email").textContent = user.email || "";
    $("login-gate").classList.add("hidden");
    $("app").classList.remove("hidden");
    updateModeUI();
    syncDirect();
    syncRoom();
  }

  window.handleCredentialResponse = async function (response) {
    try {
      const res = await fetch(`${cfg.RELAY_URL}/api/auth/google`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ credential: response.credential }),
      });
      if (!res.ok) throw new Error(`로그인 실패 (${res.status})`);
      const data = await res.json();
      sessionStorage.setItem(TOKEN_KEY, data.token);
      sessionStorage.setItem(USER_KEY, JSON.stringify(data.user || {}));
      $("login-error").classList.add("hidden");
      enterApp();
    } catch (err) {
      $("login-error").textContent = err.message || "로그인에 실패했어요.";
      $("login-error").classList.remove("hidden");
    }
  };

  window.addEventListener("load", () => {
    if (window.google && google.accounts && google.accounts.id) {
      google.accounts.id.initialize({
        client_id: cfg.GOOGLE_CLIENT_ID,
        callback: window.handleCredentialResponse,
      });
      google.accounts.id.renderButton($("g_id_signin"), {
        theme: "outline",
        size: "large",
        width: 280,
      });
    }
    if (getToken()) enterApp();
  });

  document.querySelectorAll(".tab").forEach((t) => {
    t.addEventListener("click", () => {
      document.querySelectorAll(".tab").forEach((x) => x.classList.remove("active"));
      document.querySelectorAll(".panel").forEach((x) => x.classList.remove("active"));
      t.classList.add("active");
      $(`tab-${t.dataset.tab}`).classList.add("active");
    });
  });

  document.querySelectorAll(".seg").forEach((s) => {
    s.addEventListener("click", () => {
      document.querySelectorAll(".seg").forEach((x) => x.classList.remove("active"));
      s.classList.add("active");
      directTarget = s.dataset.target;
    });
  });

  document.querySelectorAll(".mode-btn").forEach((b) => {
    b.addEventListener("click", () => {
      mode = b.dataset.mode;
      sessionStorage.setItem(MODE_KEY, mode);
      updateModeUI();
    });
  });

  document.querySelectorAll(".pill").forEach((p) => {
    p.addEventListener("click", () => {
      meetingTurns = parseInt(p.dataset.turns, 10);
      sessionStorage.setItem(TURNS_KEY, String(meetingTurns));
      updateModeUI();
    });
  });

  $("direct-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = $("direct-input").value.trim();
    if (!text) return;
    $("direct-input").value = "";
    await api("/api/muse-chat/send", {
      method: "POST",
      body: JSON.stringify({ message: text, source: directTarget, meeting_turns: 1 }),
    });
    syncDirect();
  });

  $("room-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = $("room-input").value.trim();
    if (!text) return;
    $("room-input").value = "";
    const turns = mode === "meeting" ? meetingTurns : 1;
    await api("/api/muse-chat/send", {
      method: "POST",
      body: JSON.stringify({ message: text, source: "agent-room", meeting_turns: turns }),
    });
    syncRoom();
  });

  $("btn-clear-view").addEventListener("click", () => {
    hiddenCutoff = lastItems.length;
    renderRoom(lastItems);
  });
  $("btn-restore-view").addEventListener("click", () => {
    hiddenCutoff = 0;
    renderRoom(lastItems);
  });
  $("btn-refresh").addEventListener("click", () => { syncDirect(); syncRoom(); });
  $("btn-logout").addEventListener("click", () => logout());

  setInterval(syncDirect, 25000);
  setInterval(syncRoom, 28000);
})();
