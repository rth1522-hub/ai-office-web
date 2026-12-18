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

  const MAX_FILE_BYTES = 25 * 1024 * 1024;
  const MAX_FILES = 10;
  let pendingAttachments = [];
  let hintTimer = null;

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
      const qText = stripTurn1Prefix(it.message);
      return `
        <div class="direct-card">
          <div class="direct-meta"><span>${who}</span><span>${status}</span></div>
          ${qText ? `<div class="copy-wrap"><div class="direct-q copyable" data-copy="${escapeAttr(qText)}">${escapeHtml(qText)}</div>${it.reply ? "" : copyMiniBtn()}</div>` : ""}
          ${renderAttachments(it.attachments)}
          ${it.reply ? `<div class="copy-wrap"><div class="direct-a copyable" data-copy="${escapeAttr(it.reply)}">${escapeHtml(it.reply)}</div>${copyMiniBtn()}</div>` : ""}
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
              <div class="sender">${badgeText}<span>나</span>${qText ? copyMiniBtn() : ""}</div>
              ${qText ? `<div class="bubble me copyable" data-copy="${escapeAttr(qText)}">${escapeHtml(qText)}</div>` : ""}
              ${renderAttachments(it.attachments)}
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
              <div class="sender"><span>${name}</span>${badgeText}${copyMiniBtn()}</div>
              <div class="bubble ${cls} copyable" data-copy="${escapeAttr(it.reply)}">${escapeHtml(it.reply)}</div>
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

  function escapeAttr(str) {
    return escapeHtml(str).replace(/'/g, "&#39;");
  }

  // small "복사" chip rendered in the sender / meta row of each bubble
  function copyMiniBtn() {
    return `<button type="button" class="copy-mini" aria-label="말풍선 내용 복사">복사</button>`;
  }

  // ---------------------------------------------------------------- attachments
  function fileUrl(att, download) {
    const path = (att && att.url) || `/api/agent-chat/files/${(att && att.id) || ""}`;
    const params = new URLSearchParams();
    const token = getToken();
    if (token) params.set("token", token);
    if (download) params.set("download", "1");
    return `${cfg.RELAY_URL}${path}?${params.toString()}`;
  }

  function humanSize(bytes) {
    const n = Number(bytes);
    if (!isFinite(n) || n < 0) return "";
    if (n < 1024) return `${n}B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)}KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)}MB`;
    return `${(n / 1024 / 1024 / 1024).toFixed(1)}GB`;
  }

  function fileIcon(mime) {
    const m = (mime || "").toLowerCase();
    if (m.startsWith("video/")) return "🎬";
    if (m.startsWith("audio/")) return "🎵";
    if (m === "application/pdf") return "📕";
    if (m.startsWith("image/")) return "🖼️";
    if (m.includes("zip") || m.includes("compress") || m.includes("rar") || m.includes("7z")) return "🗜️";
    return "📄";
  }

  function renderAttachments(atts) {
    if (!atts || !atts.length) return "";
    const chips = atts.map((a) => {
      const mime = (a.mime || "").toLowerCase();
      const name = escapeHtml(a.name || "첨부 파일");
      const url = fileUrl(a);
      if (mime.startsWith("image/")) {
        return `<a class="att-thumb" href="${url}" target="_blank" rel="noopener" title="${name}">
          <img src="${url}" alt="${name}" loading="lazy" />
        </a>`;
      }
      if (mime.startsWith("video/")) {
        return `<video class="att-video" src="${url}" controls playsinline preload="metadata"></video>`;
      }
      if (mime.startsWith("audio/")) {
        return `<audio class="att-audio" src="${url}" controls preload="metadata"></audio>`;
      }
      return `<span class="att-file">
        <span class="att-icon">${fileIcon(mime)}</span>
        <a class="att-open" href="${url}" target="_blank" rel="noopener">
          <span class="att-name">${name}</span>
          <span class="att-size">${humanSize(a.size)}</span>
        </a>
        <a class="att-dl" href="${fileUrl(a, true)}" title="내려받기">⬇</a>
      </span>`;
    }).join("");
    return `<div class="att-list">${chips}</div>`;
  }

  function updateSendState() {
    const btn = $("room-send");
    if (!btn) return;
    const uploading = pendingAttachments.some((p) => p.status === "uploading");
    btn.disabled = uploading;
    btn.textContent = uploading ? "업로드 중…" : "전송";
  }

  function renderQueue() {
    const box = $("attach-queue");
    if (!box) return;
    if (!pendingAttachments.length) {
      box.classList.add("hidden");
      box.innerHTML = "";
      updateSendState();
      return;
    }
    box.classList.remove("hidden");
    box.innerHTML = pendingAttachments.map((p) => {
      const mime = (p.mime || "").toLowerCase();
      const thumb = mime.startsWith("image/") && p.preview
        ? `<img class="q-thumb" src="${p.preview}" alt="" />`
        : `<span class="q-icon">${fileIcon(mime)}</span>`;
      const bar = p.status === "uploading"
        ? `<span class="q-bar"><span style="width:${p.progress}%"></span></span>`
        : "";
      const state = p.status === "uploading"
        ? `<span class="q-pct">${p.progress}%</span>`
        : p.status === "error" ? `<span class="q-err" title="${escapeHtml(p.error || "")}">실패</span>` : "";
      return `<div class="q-item ${p.status}">
        ${thumb}
        <span class="q-meta">
          <span class="q-name">${escapeHtml(p.name)}</span>
          <span class="q-size">${humanSize(p.size)}</span>
          ${bar}
        </span>
        ${state}
        <button type="button" class="q-del" data-key="${p.key}" aria-label="첨부 취소">✕</button>
      </div>`;
    }).join("");
    updateSendState();
  }

  function clearQueue() {
    pendingAttachments.forEach((p) => { if (p.preview) URL.revokeObjectURL(p.preview); });
    pendingAttachments = [];
    renderQueue();
  }

  function flashHint(msg) {
    const el = $("mode-hint");
    if (!el) return;
    el.textContent = msg;
    el.classList.add("warn");
    clearTimeout(hintTimer);
    hintTimer = setTimeout(() => { el.classList.remove("warn"); updateModeUI(); }, 4000);
  }

  function uploadOne(entry) {
    return new Promise((resolve) => {
      const token = getToken();
      const xhr = new XMLHttpRequest();
      xhr.open("POST", `${cfg.RELAY_URL}/api/agent-chat/upload`);
      if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) {
          entry.progress = Math.min(99, Math.round((e.loaded / e.total) * 100));
          renderQueue();
        }
      };
      xhr.onload = () => {
        let data = null;
        try { data = JSON.parse(xhr.responseText || "{}"); } catch (_) {}
        if (xhr.status === 401) {
          logout("세션이 만료되었어요. 다시 로그인해 주세요.");
          resolve(false);
          return;
        }
        if (xhr.status === 200 && data && data.attachment) {
          entry.status = "done";
          entry.progress = 100;
          entry.id = data.attachment.id;
          entry.url = data.attachment.url;
          entry.mime = data.attachment.mime || entry.mime;
          if (data.attachment.size != null) entry.size = data.attachment.size;
          resolve(true);
        } else {
          entry.status = "error";
          entry.error = (data && data.detail) || `업로드 실패 (${xhr.status})`;
          resolve(false);
        }
        renderQueue();
      };
      xhr.onerror = () => {
        entry.status = "error";
        entry.error = "네트워크 오류";
        renderQueue();
        resolve(false);
      };
      const form = new FormData();
      form.append("file", entry.file, entry.name);
      xhr.send(form);
    });
  }

  function addFiles(fileList) {
    Array.from(fileList || []).forEach((file) => {
      if (pendingAttachments.length >= MAX_FILES) {
        flashHint(`한 번에 최대 ${MAX_FILES}개까지 첨부할 수 있어요.`);
        return;
      }
      if (file.size > MAX_FILE_BYTES) {
        flashHint(`${file.name} — 25MB를 넘어 첨부할 수 없어요.`);
        return;
      }
      if (!file.size) {
        flashHint(`${file.name} — 빈 파일은 첨부할 수 없어요.`);
        return;
      }
      const entry = {
        key: `q_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        file,
        name: file.name || "file",
        mime: (file.type || "").toLowerCase(),
        size: file.size,
        status: "uploading",
        progress: 0,
        id: null,
        url: null,
        preview: (file.type || "").startsWith("image/") ? URL.createObjectURL(file) : null,
      };
      pendingAttachments.push(entry);
      renderQueue();
      uploadOne(entry);
    });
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
    if (pendingAttachments.some((p) => p.status === "uploading")) {
      flashHint("업로드가 끝난 뒤에 전송할 수 있어요.");
      return;
    }
    const ready = pendingAttachments.filter((p) => p.status === "done" && p.id);
    if (!text && !ready.length) {
      flashHint("메시지를 입력하거나 사진·영상·파일을 첨부해 주세요.");
      return;
    }
    const turns = mode === "meeting" ? meetingTurns : 1;
    const payload = {
      message: text,
      source: "agent-room",
      meeting_turns: turns,
      attachments: ready.map((p) => ({ id: p.id, name: p.name, mime: p.mime, size: p.size })),
    };
    $("room-send").disabled = true;
    try {
      await api("/api/muse-chat/send", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      $("room-input").value = "";
      clearQueue();
      syncRoom();
    } catch (err) {
      if (String(err && err.message) !== "Unauthorized") flashHint((err && err.message) || "전송에 실패했어요.");
    } finally {
      updateSendState();
    }
  });

  // Attachment picker
  const attachMenu = $("attach-menu");
  function closeAttachMenu() {
    if (attachMenu) attachMenu.classList.add("hidden");
  }
  if ($("btn-attach")) {
    $("btn-attach").addEventListener("click", (e) => {
      e.stopPropagation();
      if (attachMenu) attachMenu.classList.toggle("hidden");
    });
  }
  if (attachMenu) {
    attachMenu.querySelectorAll(".attach-opt").forEach((b) => {
      b.addEventListener("click", () => {
        closeAttachMenu();
        const input = b.dataset.pick === "media" ? $("file-media") : $("file-any");
        if (input) input.click();
      });
    });
  }
  document.addEventListener("click", (e) => {
    if (attachMenu && !attachMenu.classList.contains("hidden")) {
      if (!e.target.closest || !e.target.closest(".attach-wrap")) closeAttachMenu();
    }
  });
  ["file-media", "file-any"].forEach((id) => {
    const input = $(id);
    if (!input) return;
    input.addEventListener("change", () => {
      addFiles(input.files);
      input.value = "";
    });
  });
  if ($("attach-queue")) {
    $("attach-queue").addEventListener("click", (e) => {
      const btn = e.target.closest && e.target.closest(".q-del");
      if (!btn) return;
      const key = btn.dataset.key;
      const item = pendingAttachments.find((p) => p.key === key);
      if (item && item.preview) URL.revokeObjectURL(item.preview);
      pendingAttachments = pendingAttachments.filter((p) => p.key !== key);
      renderQueue();
    });
  }
  // Drop files onto the chat feed (desktop)
  const feedBox = $("chat-feed");
  if (feedBox) {
    ["dragover", "dragenter"].forEach((ev) => feedBox.addEventListener(ev, (e) => {
      e.preventDefault();
      feedBox.classList.add("drop-active");
    }));
    ["dragleave", "dragend"].forEach((ev) => feedBox.addEventListener(ev, () => feedBox.classList.remove("drop-active")));
    feedBox.addEventListener("drop", (e) => {
      e.preventDefault();
      feedBox.classList.remove("drop-active");
      if (e.dataTransfer && e.dataTransfer.files) addFiles(e.dataTransfer.files);
    });
  }

  // ---------------------------------------------------------------- long-press copy
  // 길게 누르면(450ms) 말풍선 본문 전체를 클립보드로 복사한다.
  const LONG_PRESS_MS = 450;
  const MOVE_TOLERANCE = 10;
  const NO_PRESS_SEL = "a, video, audio, button, input, textarea, select, label, .att-list, .copy-mini";

  let press = null;
  let toastTimer = null;
  let suppressClickUntil = 0;
  let lastTouchAt = 0;

  function copyTargetOf(node) {
    const start = node && node.nodeType === 3 ? node.parentElement : node;
    if (!start || !start.closest) return null;
    if (start.closest(NO_PRESS_SEL)) return null;
    return start.closest(".copyable");
  }

  function showCopyToast(msg, ok) {
    let el = document.getElementById("copy-toast");
    if (!el) {
      el = document.createElement("div");
      el.id = "copy-toast";
      el.className = "copy-toast";
      el.setAttribute("role", "status");
      el.setAttribute("aria-live", "polite");
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.classList.toggle("err", ok === false);
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 1900);
  }

  function flashCopied(el) {
    if (!el) return;
    el.classList.remove("copied");
    void el.offsetWidth;
    el.classList.add("copied");
    setTimeout(() => el.classList.remove("copied"), 720);
  }

  // iOS/Android 웹뷰·비보안 컨텍스트용 폴백
  function legacyCopy(text) {
    let ok = false;
    let ta = null;
    try {
      ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.setAttribute("aria-hidden", "true");
      ta.style.position = "fixed";
      ta.style.top = "0";
      ta.style.left = "0";
      ta.style.width = "1px";
      ta.style.height = "1px";
      ta.style.opacity = "0";
      ta.style.fontSize = "16px";
      ta.style.border = "0";
      ta.style.padding = "0";
      document.body.appendChild(ta);
      const sel = document.getSelection && document.getSelection();
      const saved = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
      ta.focus({ preventScroll: true });
      ta.select();
      if (typeof ta.setSelectionRange === "function") ta.setSelectionRange(0, String(text).length);
      ok = document.execCommand("copy");
      if (saved && sel) {
        sel.removeAllRanges();
        sel.addRange(saved);
      }
    } catch (_) {
      ok = false;
    }
    if (ta && ta.parentNode) ta.parentNode.removeChild(ta);
    return ok;
  }

  function copyFrom(el, onResult) {
    if (!el) return;
    const raw = el.dataset && el.dataset.copy != null ? el.dataset.copy : (el.textContent || "");
    const text = String(raw);
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      if (onResult) onResult(ok);
      if (ok) {
        showCopyToast("말풍선 내용이 복사됐어요");
        flashCopied(el);
      } else {
        showCopyToast("복사하지 못했어요. 본문을 직접 길게 눌러 선택해 주세요.", false);
      }
    };
    if (!text.trim()) {
      settled = true;
      showCopyToast("복사할 내용이 없어요", false);
      return;
    }
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(
          () => finish(true),
          () => finish(legacyCopy(text))
        );
        return;
      }
    } catch (_) { /* 아래 폴백으로 */ }
    finish(legacyCopy(text));
  }

  function beginPress(el, x, y, kind) {
    cancelPress();
    const p = { el, x, y, kind, fired: false, copyOk: null, timer: null };
    press = p;
    el.classList.add("pressing");
    p.timer = setTimeout(() => {
      if (press !== p) return;
      p.fired = true;
      el.classList.remove("pressing");
      suppressClickUntil = Date.now() + 900;
      try { if (navigator.vibrate) navigator.vibrate(12); } catch (_) {}
      copyFrom(el, (ok) => { if (press === p) p.copyOk = ok; });
    }, LONG_PRESS_MS);
  }

  function endPress() {
    const p = press;
    if (!p) return;
    clearTimeout(p.timer);
    p.el.classList.remove("pressing");
    press = null;
    if (!p.fired) return;
    suppressClickUntil = Date.now() + 900;
    // 타이머 시점에 클립보드가 막혔던 경우(iOS 등) 손을 뗀 제스처 안에서 한 번 더 시도
    if (p.copyOk === false) copyFrom(p.el);
  }

  function cancelPress() {
    if (!press) return;
    clearTimeout(press.timer);
    press.el.classList.remove("pressing");
    press = null;
  }

  document.addEventListener("touchstart", (e) => {
    lastTouchAt = Date.now();
    if (e.touches && e.touches.length > 1) { cancelPress(); return; }
    const el = copyTargetOf(e.target);
    if (!el) { cancelPress(); return; }
    const t = (e.touches && e.touches[0]) || e;
    beginPress(el, t.clientX, t.clientY, "touch");
  }, { passive: true });

  document.addEventListener("touchmove", (e) => {
    if (!press) return;
    const t = e.touches && e.touches[0];
    if (!t || Math.abs(t.clientX - press.x) > MOVE_TOLERANCE || Math.abs(t.clientY - press.y) > MOVE_TOLERANCE) cancelPress();
  }, { passive: true });

  document.addEventListener("touchend", () => {
    lastTouchAt = Date.now();
    if (press) endPress();
  }, { passive: true });

  document.addEventListener("touchcancel", () => {
    lastTouchAt = Date.now();
    cancelPress();
  }, { passive: true });

  document.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    if (Date.now() - lastTouchAt < 800) return; // 터치 뒤 따라오는 합성 마우스 이벤트는 무시
    const el = copyTargetOf(e.target);
    if (!el) { cancelPress(); return; }
    beginPress(el, e.clientX, e.clientY, "mouse");
  });

  document.addEventListener("mousemove", (e) => {
    if (!press || press.kind !== "mouse") return;
    if (Math.abs(e.clientX - press.x) > MOVE_TOLERANCE || Math.abs(e.clientY - press.y) > MOVE_TOLERANCE) cancelPress();
  });

  document.addEventListener("mouseup", () => { if (press) endPress(); });

  // 드래그로 직접 선택하려는 경우(선택 영역이 생기면) 길게 누르기 복사를 양보한다
  document.addEventListener("selectionchange", () => {
    if (!press || press.kind !== "mouse" || press.fired) return;
    const sel = document.getSelection && document.getSelection();
    if (sel && !sel.isCollapsed && String(sel).length > 0) cancelPress();
  });

  window.addEventListener("scroll", () => { if (press) cancelPress(); }, true);
  window.addEventListener("wheel", () => { if (press) cancelPress(); }, { passive: true });

  // 길게 눌러 복사한 직후의 탭/클릭은 삼킨다
  document.addEventListener("click", (e) => {
    if (Date.now() >= suppressClickUntil) return;
    const el = e.target && e.target.closest && e.target.closest(".copyable");
    if (!el) return;
    e.preventDefault();
    e.stopPropagation();
  }, true);

  document.addEventListener("contextmenu", (e) => {
    if (Date.now() >= suppressClickUntil) return;
    if (e.target && e.target.closest && e.target.closest(".copyable")) e.preventDefault();
  });

  // 작은 "복사" 버튼
  document.addEventListener("click", (e) => {
    const btn = e.target && e.target.closest && e.target.closest(".copy-mini");
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    const scope = btn.closest(".msg-col, .copy-wrap, .direct-card");
    const target = scope && scope.querySelector(".copyable");
    copyFrom(target);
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
