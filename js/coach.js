console.log("Athlevo Coach Loaded");

var _pendingActivityContext = null;

/* ══════════════ Anonymous → signup pending-message handoff ══════════
 * When a signed-out visitor types (or taps a starter) and tries to send,
 * we must not call the model or consume quota. We stash the exact
 * question, send them to canonical signup/auth, and recover it once they
 * are authenticated and land back in Coach. session-safe, self-expiring,
 * single-use (cleared as soon as it is read) so it never re-sends on a
 * refresh or duplicates a request. */
var COACH_PENDING_MESSAGE_KEY = "athlevo_coach_pending_message";
var COACH_PENDING_MESSAGE_TTL_MS = 30 * 60 * 1000; // 30 minutes

function savePendingCoachMessage(question) {
  try {
    sessionStorage.setItem(COACH_PENDING_MESSAGE_KEY, JSON.stringify({
      question: String(question || "").slice(0, 4000),
      at: Date.now()
    }));
  } catch (e) {}
}

/* Reads and immediately clears the pending message (single-use). Returns
   null when there is none, or it has expired. */
function consumePendingCoachMessage() {
  try {
    var raw = sessionStorage.getItem(COACH_PENDING_MESSAGE_KEY);
    sessionStorage.removeItem(COACH_PENDING_MESSAGE_KEY);
    if (!raw) return null;
    var parsed = JSON.parse(raw);
    if (!parsed || !parsed.question) return null;
    if (typeof parsed.at === "number" && (Date.now() - parsed.at) > COACH_PENDING_MESSAGE_TTL_MS) {
      return null;
    }
    return parsed.question;
  } catch (e) {
    return null;
  }
}

function hasPendingCoachMessage() {
  try {
    var raw = sessionStorage.getItem(COACH_PENDING_MESSAGE_KEY);
    if (!raw) return false;
    var parsed = JSON.parse(raw);
    return !!(parsed && parsed.question &&
      (typeof parsed.at !== "number" || (Date.now() - parsed.at) <= COACH_PENDING_MESSAGE_TTL_MS));
  } catch (e) {
    return false;
  }
}
window.savePendingCoachMessage = savePendingCoachMessage;
window.consumePendingCoachMessage = consumePendingCoachMessage;
window.hasPendingCoachMessage = hasPendingCoachMessage;

/* Auto-sent at most once per page life, guarding against double-recovery
   (e.g. enterCoachScreen firing twice during post-auth routing). */
var _coachPendingMessageRecovered = false;
function recoverPendingCoachMessageIfAny() {
  if (_coachPendingMessageRecovered) return;
  if (!window.athlevoSessionUserId) return; // only once truly signed in
  if (typeof hasPendingCoachMessage === "function" && !hasPendingCoachMessage()) return;
  _coachPendingMessageRecovered = true;
  var question = typeof consumePendingCoachMessage === "function"
    ? consumePendingCoachMessage()
    : null;
  if (question && typeof askCoach === "function") {
    askCoach(question);
  }
}
window.recoverPendingCoachMessageIfAny = recoverPendingCoachMessageIfAny;

/* ══════════════ Empty state + contextual starters ══════════════ */

function setCoachConversationState(isEmpty) {
  const screen = document.getElementById("screen-coachai");
  if (!screen) return;
  screen.classList.toggle("coach-is-empty", !!isEmpty);
  screen.classList.toggle("coach-is-active", !isEmpty);
}

function buildCoachStarterPrompts() {
  const directionCard = document.getElementById("dailyBriefCard");
  const planState = directionCard?.dataset?.planState || "unknown";

  if (planState === "workout") {
    return [
      "Should I complete today’s workout?",
      "How should I pace this session?",
      "Am I recovering well?"
    ];
  }

  if (planState === "no-workout") {
    return [
      "What should I focus on today?",
      "Am I recovering well?",
      "How is my week progressing?"
    ];
  }

  if (planState === "no-plan") {
    return [
      "What should I focus on today?",
      "Am I recovering well?",
      "How should I start training this week?"
    ];
  }

  return [
    "What should I focus on today?",
    "Am I recovering well?",
    "How is my recent training load?"
  ];
}

function renderCoachStarterPrompts() {
  const container = document.getElementById("coachStarters");
  if (!container) return;
  container.innerHTML = "";

  buildCoachStarterPrompts().slice(0, 3).forEach((prompt, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = index === 0 ? "coach-suggestion coach-suggestion--recommended" : "coach-suggestion";
    button.dataset.prompt = prompt;
    button.textContent = prompt;
    container.appendChild(button);
  });
}

function hideCoachEmptyState() {
  const el = document.getElementById("coachEmptyState");
  if (el) el.style.display = "none";
  setCoachConversationState(false);
}

function showCoachEmptyState() {
  const el = document.getElementById("coachEmptyState");
  if (el) el.style.display = "";
  setCoachConversationState(true);
  renderCoachStarterPrompts();
  if (typeof renderSuggestedReplies === "function") renderSuggestedReplies([]);
}

/* Kept as a stable public hook for existing callers. The new workspace
   intentionally uses one calm prompt rather than a personalized salutation. */
function personalizeCoachGreeting() {
  const greetEl = document.getElementById("coachEmptyGreeting");
  if (greetEl) greetEl.textContent = "What should we work on?";
}

/* Bind starter-prompt buttons (one-time, delegated). */
function bindCoachStarters() {
  const container = document.getElementById("coachStarters");
  if (!container || container.dataset.bound === "true") return;
  container.dataset.bound = "true";
  container.addEventListener("click", function (e) {
    var btn = e.target.closest(".coach-suggestion");
    if (!btn) return;
    var prompt = btn.dataset.prompt;
    if (prompt) askCoach(prompt);
  });
}

/* ══════════════ Thinking indicator with rotating labels ══════════ */

var _coachThinkingTimer = null;

/* Labels rotate only while a real request is pending and reflect data
   that was actually assembled into the coach context. */
var COACH_THINKING_LABELS = [
  "Reviewing your training…",
  "Checking your recent workload…",
  "Looking at today's session…",
  "Preparing your recommendation…"
];

function createCoachThinkingEl() {
  var wrap = document.createElement("div");
  wrap.className = "coach-thinking";
  wrap.setAttribute("role", "status");
  wrap.setAttribute("aria-label", "Coach is thinking");
  // No Athlevo mark / AE icon / avatar next to transient loading text —
  // brand mark stays only in the top header.
  wrap.innerHTML =
    '<span class="coach-thinking-label">' + COACH_THINKING_LABELS[0] + '</span>';
  return wrap;
}

function startThinkingLabelRotation(labelEl) {
  if (!labelEl) return;
  var idx = 0;
  _coachThinkingTimer = setInterval(function () {
    idx = (idx + 1) % COACH_THINKING_LABELS.length;
    labelEl.style.opacity = "0";
    setTimeout(function () {
      labelEl.textContent = COACH_THINKING_LABELS[idx];
      labelEl.style.opacity = "1";
    }, 160);
  }, 2800);
}

function stopThinkingLabelRotation() {
  if (_coachThinkingTimer) {
    clearInterval(_coachThinkingTimer);
    _coachThinkingTimer = null;
  }
}

/* ══════════════ Streaming helpers ══════════════════════════════ */

/*
 * Extracts the partial "direct_answer" string value from an accumulating
 * JSON string produced by the structured-output model. Returns null when
 * the field has not started appearing yet, or the decoded text so far.
 * Handles JSON string escapes (\\n, \\", \\\\, \\uXXXX, etc.).
 */
function extractPartialDirectAnswer(json) {
  var marker = '"direct_answer":"';
  var idx = json.indexOf(marker);
  if (idx === -1) return null;

  var start = idx + marker.length;
  var result = "";
  var i = start;

  while (i < json.length) {
    var ch = json.charAt(i);
    if (ch === "\\" && i + 1 < json.length) {
      var next = json.charAt(i + 1);
      if (next === "n")  { result += "\n"; i += 2; continue; }
      if (next === '"')  { result += '"';  i += 2; continue; }
      if (next === "\\") { result += "\\"; i += 2; continue; }
      if (next === "t")  { result += "\t"; i += 2; continue; }
      if (next === "/")  { result += "/";  i += 2; continue; }
      if (next === "r")  { result += "\r"; i += 2; continue; }
      if (next === "b")  { result += "\b"; i += 2; continue; }
      if (next === "f")  { result += "\f"; i += 2; continue; }
      if (next === "u" && i + 5 < json.length) {
        var hex = json.substring(i + 2, i + 6);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          result += String.fromCharCode(parseInt(hex, 16));
          i += 6;
          continue;
        }
      }
      // Incomplete escape at the edge of the buffer — stop here.
      break;
    }
    if (ch === '"') break; // End of string value.
    result += ch;
    i++;
  }

  return result;
}

/*
 * Consumes an SSE stream from /api/coach, progressively rendering the
 * direct_answer text into `container`. Returns an object:
 *   { answer, interrupted }
 * - answer: the final validated answer object (or a partial one)
 * - interrupted: true if the stream failed after partial content was shown
 * Throws if the stream fails before any content is visible.
 */
async function consumeCoachStream(response, container) {
  var reader = response.body.getReader();
  var decoder = new TextDecoder();
  var sseBuffer = "";
  var accumulated = "";
  var lastRenderedLen = 0;
  var streamingStarted = false;
  var finalAnswer = null;
  var streamErrorMsg = null;
  var renderPending = false;
  var wasNearBottom = coachIsNearBottom();

  function scheduleRender() {
    if (renderPending) return;
    renderPending = true;
    requestAnimationFrame(function () {
      renderPending = false;
      var text = extractPartialDirectAnswer(accumulated);
      if (text && text.length > lastRenderedLen) {
        if (!streamingStarted) {
          streamingStarted = true;
          stopThinkingLabelRotation();
        }
        container.innerHTML = "";
        container.classList.add("coach-rich-response");
        // Use the existing prose renderer for consistent styling.
        if (typeof appendCoachProse === "function") {
          appendCoachProse(container, text, "coach-response-lead");
        } else {
          container.textContent = text;
        }
        lastRenderedLen = text.length;
        if (wasNearBottom || coachIsNearBottom()) {
          coachSmartScroll();
        }
      }
    });
  }

  try {
    while (true) {
      var readResult = await reader.read();
      if (readResult.done) break;

      sseBuffer += decoder.decode(readResult.value, { stream: true });
      var lines = sseBuffer.split("\n");
      sseBuffer = lines.pop() || "";

      for (var li = 0; li < lines.length; li++) {
        var line = lines[li];
        if (!line || line.indexOf("data:") !== 0) continue;
        var payload = line.slice(5).trim();
        if (!payload) continue;

        var evt;
        try { evt = JSON.parse(payload); } catch { continue; }

        if (evt.type === "delta" && evt.text) {
          accumulated += evt.text;
          scheduleRender();
        }
        if (evt.type === "done" && evt.answer) {
          finalAnswer = evt.answer;
        }
        if (evt.type === "error") {
          streamErrorMsg = evt.message || "Coach could not complete this response.";
        }
      }
    }
  } catch (readErr) {
    if (!streamErrorMsg) {
      streamErrorMsg = "Connection interrupted.";
    }
  }

  // Let any pending RAF render flush before we finalize.
  await new Promise(function (resolve) { requestAnimationFrame(resolve); });

  // ── Stream error handling ──
  if (streamErrorMsg) {
    if (streamingStarted && lastRenderedLen > 0) {
      // Partial text is already visible. Keep it and append a notice.
      var notice = document.createElement("p");
      notice.className = "coach-stream-interrupted";
      notice.textContent = streamErrorMsg;
      notice.setAttribute("role", "alert");
      container.appendChild(notice);

      // Build a minimal answer from what was received.
      var partialText = extractPartialDirectAnswer(accumulated) || "";
      return {
        answer: {
          response_type: "standard",
          headline: null,
          direct_answer: partialText,
          compliment: null,
          sections: [],
          mission: null,
          confidence: null,
          closing: null,
          suggested_replies: [],
          actions: [],
          _partial: true
        },
        interrupted: true
      };
    }
    // Nothing was shown yet — throw so the caller's error UI handles it.
    var err = new Error(streamErrorMsg);
    err.coachCode = "COACH_REQUEST_FAILED";
    throw err;
  }

  // ── Success ──
  if (finalAnswer) return { answer: finalAnswer, interrupted: false };

  // Fallback: parse from accumulated deltas (server may not have sent done).
  try {
    return { answer: JSON.parse(accumulated), interrupted: false };
  } catch {
    if (accumulated) {
      return {
        answer: {
          response_type: "standard",
          headline: null,
          direct_answer: accumulated,
          compliment: null,
          sections: [],
          mission: null,
          confidence: null,
          closing: null,
          suggested_replies: [],
          actions: []
        },
        interrupted: false
      };
    }
    var emptyErr = new Error("Coach returned an empty response.");
    emptyErr.coachCode = "COACH_REQUEST_FAILED";
    throw emptyErr;
  }
}

/* ══════════════ Textarea auto-grow ═══════════════════════════════ */

function autoGrowComposer() {
  var el = document.getElementById("chatInput");
  if (!el || el.tagName !== "TEXTAREA") return;
  el.style.height = "auto";
  el.style.height = Math.min(el.scrollHeight, 120) + "px";
}

/* ══════════════ Chat message rendering ═══════════════════════════ */

function addChatMessage(role, text) {
  const chatlog = document.getElementById("chatlog");

  if (!chatlog) {
    console.error("Chat log not found.");
    return null;
  }

  // Hide the empty state as soon as the first message is added.
  hideCoachEmptyState();

  const message = document.createElement("div");
  message.className = `msg ${role}`;

  if (role === "user") {
    message.innerHTML = `
      <span class="call">You</span>
      <div class="change"></div>
    `;
  } else {
    message.innerHTML = `
      <span class="call">Athlevo Coach</span>
      <div class="change"></div>
    `;
  }

  message.querySelector(".change").textContent = text;
  chatlog.appendChild(message);

  // Smart-scroll: only auto-scroll if the athlete is near the bottom.
  // For user messages, always scroll (they just typed it).
  if (role === "user") {
    requestAnimationFrame(() => {
      const cl = document.getElementById("chatlog");
      if (cl) cl.scrollTo({
        top: cl.scrollHeight,
        behavior: coachScrollBehavior()
      });
    });
  } else {
    requestAnimationFrame(coachSmartScroll);
  }
  return message;
}
/* ══════════════ Thread state ════════════════════════════════════ */

var _activeThreadId = null;

function getActiveThreadId() { return _activeThreadId; }
function setActiveThreadId(id) { _activeThreadId = id; }

async function ensureActiveThread() {
  if (_activeThreadId) return _activeThreadId;

  const { data: { user } } = await supabaseClient.auth.getUser();
  if (!user) return null;

  // Try to restore latest thread.
  const { data: latest } = await supabaseClient
    .from("coach_threads")
    .select("id")
    .eq("user_id", user.id)
    .order("last_message_at", { ascending: false })
    .limit(1)
    .single();

  if (latest) {
    _activeThreadId = latest.id;
    return _activeThreadId;
  }

  // No threads exist — will be created on first message.
  return null;
}

async function createThread(title) {
  const { data: { user } } = await supabaseClient.auth.getUser();
  if (!user) return null;

  const { data, error } = await supabaseClient
    .from("coach_threads")
    .insert([{ user_id: user.id, title: title || null }])
    .select("id")
    .single();

  if (error) {
    console.error("Could not create thread:", error.message);
    return null;
  }
  _activeThreadId = data.id;
  return data.id;
}

async function saveConversationMessage(role, message) {
  const {
    data: { user },
    error: userError
  } = await supabaseClient.auth.getUser();

  if (userError || !user) {
    console.error("Cannot save message: no authenticated user.", userError);
    return;
  }

  // Ensure we have an active thread; create one on-demand if needed.
  if (!_activeThreadId) {
    const title = role === "user" ? deriveThreadTitle(message) : null;
    const threadId = await createThread(title);
    if (!threadId) {
      console.error("Cannot save message: failed to create thread.");
      return;
    }
  }

  // Do not log message content (private data).
  const { error } = await supabaseClient
    .from("coach_conversations")
    .insert([
      {
        user_id: user.id,
        role,
        message,
        thread_id: _activeThreadId
      }
    ]);

  if (error) {
    console.error("Could not save conversation message:", error.message);
    return;
  }

  // Update thread timestamps.
  await supabaseClient
    .from("coach_threads")
    .update({ last_message_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq("id", _activeThreadId);

  // Set thread title from first user message if not yet set.
  if (role === "user") {
    const { data: thread } = await supabaseClient
      .from("coach_threads")
      .select("title")
      .eq("id", _activeThreadId)
      .single();
    if (thread && !thread.title) {
      const title = deriveThreadTitle(message);
      if (title) {
        await supabaseClient
          .from("coach_threads")
          .update({ title })
          .eq("id", _activeThreadId);
      }
    }
  }
}

function deriveThreadTitle(message) {
  if (!message || typeof message !== "string") return null;
  const text = message.replace(/\s+/g, " ").trim();
  if (text.length <= 3) return null;
  // Skip trivial greetings.
  const lower = text.toLowerCase();
  if (/^(hi|hey|hello|yo|sup|thanks|ok|okay)[\s!.?]*$/i.test(lower)) return null;
  return text.length > 55 ? text.slice(0, 52) + "…" : text;
}

async function loadConversationHistory() {
  const {
    data: { user },
    error: userError
  } = await supabaseClient.auth.getUser();

  if (userError || !user) {
    console.error("Cannot load history: no authenticated user.", userError);
    return [];
  }

  // Ensure we have a thread selected.
  await ensureActiveThread();

  if (!_activeThreadId) {
    // No threads at all — new user.
    return [];
  }

  const { data, error } = await supabaseClient
    .from("coach_conversations")
    .select("role, message, created_at")
    .eq("user_id", user.id)
    .eq("thread_id", _activeThreadId)
    .order("created_at", { ascending: true });

  if (error) {
    console.error("Could not load conversation history:", error);
    return [];
  }

  return data || [];
}
async function renderConversationHistory() {
  if (
    window.AthlevoAthleteMode &&
    (window.AthlevoAthleteMode.isManaged() || window.AthlevoAthleteMode.isUnknown())
  ) {
    return [];
  }
  const chatlog = document.getElementById("chatlog");

  if (!chatlog) {
    console.error("Chat log not found.");
    return;
  }

  const history = await loadConversationHistory();
  chatlog.querySelectorAll(".msg").forEach(message => message.remove());

  if (!history.length) {
    // No history: show the workspace prompt and relevant starter actions.
    showCoachEmptyState();
    personalizeCoachGreeting();
    return;
  }

  hideCoachEmptyState();
  renderSuggestedReplies([]);

  history.forEach(item => {
  const role =
    item.role === "assistant" ? "ai" : "user";

  const messageElement = addChatMessage(
    role,
    item.message
  );

  if (item.role === "assistant") {
    const responseContainer =
      messageElement?.querySelector(".change");

    if (responseContainer) {
      renderCoachResponse(
        responseContainer,
        item.message
      );
    }
  }
});

const latestAssistantMessage =
  [...history]
    .reverse()
    .find(
      item => item.role === "assistant"
    );

if (latestAssistantMessage) {
  try {
    const parsed =
      JSON.parse(
        latestAssistantMessage.message
      );

    renderSuggestedReplies(
      parsed.suggested_replies || []
    );
  } catch (error) {
    renderSuggestedReplies([]);
  }
}

  chatlog.scrollTop = chatlog.scrollHeight;
  syncCoachScrollUi();

  // Any proposal cards restored from history that were already applied
  // must show Applied (and lose their buttons) so nothing re-applies.
  markAppliedProposals();
}

function formatThreadDate(dateStr) {
  try {
    const d = new Date(dateStr);
    const now = new Date();
    const diff = now - d;
    if (diff < 86400000 && d.getDate() === now.getDate()) return "Today";
    const yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);
    if (d.getDate() === yesterday.getDate() && d.getMonth() === yesterday.getMonth()) return "Yesterday";
    return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  } catch (e) { return ""; }
}

async function loadThreadList() {
  const { data: { user } } = await supabaseClient.auth.getUser();
  if (!user) return [];

  const { data, error } = await supabaseClient
    .from("coach_threads")
    .select("id, title, last_message_at, created_at")
    .eq("user_id", user.id)
    .order("last_message_at", { ascending: false });

  if (error) {
    console.error("Could not load threads:", error);
    return [];
  }
  return data || [];
}

async function renderCoachHistoryList() {
  const list = document.getElementById("coachSidePanelChatList");
  if (!list) return [];

  const threads = await loadThreadList();
  list.replaceChildren();

  if (!threads.length) {
    const empty = document.createElement("p");
    empty.className = "coach-history-empty";
    empty.textContent = "No conversations yet.";
    list.appendChild(empty);
    return [];
  }

  threads.forEach((thread) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "coach-history-item";
    const isActive = thread.id === _activeThreadId;
    if (isActive) button.classList.add("coach-history-item--active");
    button.setAttribute("aria-label", `Open conversation: ${thread.title || "Untitled"}`);
    button.dataset.threadId = thread.id;

    const label = document.createElement("strong");
    label.textContent = thread.title || "Untitled conversation";
    const dateSpan = document.createElement("span");
    dateSpan.textContent = formatThreadDate(thread.last_message_at || thread.created_at);
    button.append(label, dateSpan);
    button.addEventListener("click", () => selectThread(thread.id));
    list.appendChild(button);
  });

  return threads;
}

async function selectThread(threadId) {
  _activeThreadId = threadId;

  const reveal = async () => {
    await renderConversationHistory();
    // Scroll to latest.
    const cl = document.getElementById("chatlog");
    if (cl) cl.scrollTo({ top: cl.scrollHeight, behavior: coachScrollBehavior() });
  };

  if (typeof window.closeCoachMenu === "function") {
    window.closeCoachMenu({ restoreFocus: false, onAfterClose: reveal });
  } else {
    reveal();
  }
}

// Legacy compat — kept for any external callers.
function selectCoachHistoryMessage(index) {
  selectThread(_activeThreadId);
}

/* Start a new Coach conversation thread. Previous threads and messages are
 * preserved — the user can return to them through the Chats panel. */
async function startNewCoachConversation() {
  if (coachRequestInFlight) {
    if (typeof toast === "function") toast("Wait for Coach to finish responding.");
    return false;
  }

  try {
  // Clear active thread so a fresh one is created on the first message.
  _activeThreadId = null;
  _pendingActivityContext = null;
  _coachLastQuestion = null;
  window.__coachProposals = {};
  stopThinkingLabelRotation();

  const chatlog = document.getElementById("chatlog");
  if (chatlog) {
    chatlog.querySelectorAll(".msg, .coach-error").forEach(node => node.remove());
    chatlog.scrollTop = 0;
  }
  const input = document.getElementById("chatInput");
  if (input) {
    input.value = "";
    input.style.height = "auto";
  }
  renderSuggestedReplies([]);
  showCoachEmptyState();
  personalizeCoachGreeting();
  syncCoachScrollUi();
  if (typeof toast === "function") toast("New chat started");
  return true;
  } catch (error) {
    console.error("Could not start a new Coach conversation.");
    if (typeof toast === "function") toast("Could not start a new chat. Please try again.");
    return false;
  }
}
async function extractAthleteMemoryFromMessage(message) {
  try {
    const {
      data: { session },
      error: sessionError
    } = await supabaseClient.auth.getSession();

    if (sessionError) {
      throw sessionError;
    }

    if (!session?.access_token) {
      console.log(
        "Memory extraction skipped: no authenticated session."
      );

      return {
        memories: [],
        extractedCount: 0
      };
    }

    const response = await fetch(
      "/api/memory/extract",
      {
        method: "POST",

        headers: {
          "Content-Type": "application/json",
          Authorization:
            `Bearer ${session.access_token}`
        },

        body: JSON.stringify({
          message
        })
      }
    );

    const result = await response.json();

    if (!response.ok) {
      throw new Error(
        result?.error ||
        "Could not extract athlete memory."
      );
    }

    console.log(
      "Athlete memory extraction:",
      result
    );

    return result;
  } catch (error) {
    /*
     * Memory extraction must never prevent the
     * athlete from receiving a coaching response.
     */
    console.error(
      "Athlete memory extraction failed:",
      error
    );

    return {
      memories: [],
      extractedCount: 0,
      error:
        error?.message ||
        "Memory extraction failed."
    };
  }
}
async function loadWeekExecutionForCoach() {
  try {
    const {
      data: { session }
    } = await supabaseClient.auth.getSession();

    if (!session?.access_token) {
      return null;
    }

    const res = await fetch("/api/training/get-week", {
      headers: {
        Authorization: `Bearer ${session.access_token}`
      }
    });

    if (!res.ok) {
      return null;
    }

    const data = await res.json();

    if (!data?.hasPlan || !Array.isArray(data.sessions)) {
      return null;
    }

    const sessions = data.sessions.map(item => {
      const record = item.execution || null;

      const entry = {
        // Exposed so the coach can target a specific session in an
        // action proposal. Server re-verifies ownership before applying.
        session_id: item.id || null,
        date: item.session_date || null,
        title: item.title || null,
        type: item.session_type || null,
        status: record?.status || "planned"
      };

      if (record) {
        entry.feedback = {
          asPrescribed: record.as_prescribed,
          actualDurationMinutes: record.actual_duration_minutes,
          actualDistanceKm: record.actual_distance_km,
          actualAveragePace: record.actual_average_pace,
          actualAverageHr: record.actual_average_hr,
          rpe: record.actual_rpe,
          feeling: record.overall_feeling,
          painPresent: record.pain_present === true,
          painLocation: record.pain_location,
          painSeverity: record.pain_severity,
          skipReason: record.skip_reason,
          modificationReason: record.modification_reason,
          notes: record.athlete_notes
        };

        // Drop empty keys so the model never sees null/undefined.
        Object.keys(entry.feedback).forEach(key => {
          const value = entry.feedback[key];

          if (
            value === null ||
            value === undefined ||
            value === "" ||
            value === false
          ) {
            delete entry.feedback[key];
          }
        });
      }

      return entry;
    });

    return {
      weekStart: data.weekStart || null,
      phase: data.plan?.phase || null,
      sessions
    };
  } catch (error) {
    console.error(
      "Could not load week execution for coach:",
      error
    );
    return null;
  }
}

/*
 * Loads today's readiness and shapes it (factual, no invented score) for
 * the coach context. Returns null when none is logged.
 */
async function loadTodayReadinessForCoach() {
  try {
    // Reuse the readiness module so the coach receives the SAME
    // calculated score/status/explanation the athlete sees on Today.
    if (typeof window.getReadinessForCoach === "function") {
      return await window.getReadinessForCoach();
    }

    return null;
  } catch (error) {
    console.error("Could not load today's readiness for coach:", error);
    return null;
  }
}

/*
 * Loads a SHORT recent-conversation window (not the whole history) for
 * continuity across turns. Assistant messages are compressed to their
 * one-line answer so the model gets concise context, not a data dump.
 */
async function loadRecentConversationForCoach(limit = 8) {
  try {
    const {
      data: { user }
    } = await supabaseClient.auth.getUser();

    if (!user) return [];

    // Scope to the active thread so only current-conversation context
    // reaches the model. Cross-thread knowledge lives in athlete memory.
    let query = supabaseClient
      .from("coach_conversations")
      .select("role, message, created_at")
      .eq("user_id", user.id);

    if (_activeThreadId) {
      query = query.eq("thread_id", _activeThreadId);
    }

    const { data, error } = await query
      .order("created_at", { ascending: false })
      .limit(limit);

    if (error || !Array.isArray(data)) return [];

    return data
      .reverse()
      .map(row => {
        let text = row.message;

        if (row.role === "assistant") {
          try {
            const parsed = JSON.parse(row.message);
            text = parsed.direct_answer || parsed.headline || "(coaching reply)";
          } catch (e) {
            /* legacy plain-text assistant message */
          }
        }

        return {
          role: row.role === "assistant" ? "coach" : "athlete",
          text: String(text || "").slice(0, 500)
        };
      });
  } catch (error) {
    console.error("Could not load recent conversation for coach:", error);
    return [];
  }
}

/*
 * Builds the compact "Coach Context" summary shown above a reply. Every
 * item reflects context that was actually assembled and sent — nothing
 * is invented. Items are omitted when the underlying data is absent.
 */
function buildCoachContextSummary(context) {
  const items = [];

  if (context?.todayReadiness) {
    items.push("Reviewed today's readiness");
  }

  if (context?.todayWeather?.weather) {
    items.push("Checked today's weather");
  }

  const week = context?.currentWeekExecution || null;
  const sessions = Array.isArray(week?.sessions) ? week.sessions : [];

  const now = new Date();
  const todayKey =
    `${now.getFullYear()}-` +
    `${String(now.getMonth() + 1).padStart(2, "0")}-` +
    `${String(now.getDate()).padStart(2, "0")}`;

  const hasToday = sessions.some(
    session => String(session.date || "").slice(0, 10) === todayKey
  );

  if (hasToday) {
    items.push("Reviewed today's workout");
  }

  if (sessions.length > 0) {
    items.push("Checked your weekly plan");
  }

  const recentCount =
    Number(context?.importedTrainingData?.totalImportedActivities) ||
    (Array.isArray(context?.importedTrainingData?.recentActivities)
      ? context.importedTrainingData.recentActivities.length
      : 0);

  if (recentCount > 0) {
    items.push("Reviewed recent training");
  }

  const hasExecution = sessions.some(
    session => session.status && session.status !== "planned"
  );

  if (hasExecution) {
    items.push("Considered workout execution");
  }

  const phase =
    typeof week?.phase === "string" && week.phase.trim()
      ? week.phase.trim()
      : "";

  if (phase) {
    const label = phase.charAt(0).toUpperCase() + phase.slice(1);
    items.push(`Current phase: ${label}`);
  }

  return items;
}

let coachRequestInFlight = false;

function claimCoachRequest() {
  if (coachRequestInFlight) return false;
  coachRequestInFlight = true;
  return true;
}

/* Track the last question so retry can replay it. */
var _coachLastQuestion = null;
var _coachRetryInFlight = false;

/* ══════════════ Smart scroll + jump-to-latest ═══════════════════ */

var _coachScrollListener = null;
var _coachJumpingToLatest = false;

function coachIsNearBottom() {
  var cl = document.getElementById("chatlog");
  if (!cl) return true;
  return cl.scrollHeight - cl.scrollTop - cl.clientHeight < 80;
}

function coachScrollBehavior() {
  if (typeof window !== "undefined" && typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    return "auto";
  }
  return "smooth";
}

function setCoachFollowUpsVisible(visible) {
  var chips = document.getElementById("chips");
  if (!chips) return;
  var hasSuggestions =
    chips.dataset.hasSuggestions === "true" && chips.children.length > 0;
  chips.style.display = visible && hasSuggestions ? "grid" : "none";
}

function syncCoachScrollUi() {
  var screen = document.getElementById("screen-coachai");
  if (screen && screen.classList.contains("coach-is-empty")) {
    hideJumpToLatest();
    setCoachFollowUpsVisible(false);
    return;
  }

  if (coachIsNearBottom()) {
    _coachJumpingToLatest = false;
    hideJumpToLatest();
    setCoachFollowUpsVisible(!coachRequestInFlight);
    return;
  }

  setCoachFollowUpsVisible(false);
  if (_coachJumpingToLatest) hideJumpToLatest();
  else showJumpToLatest();
}

function coachSmartScroll(forceLatest) {
  var shouldFollowLatest = forceLatest === true || coachIsNearBottom();
  if (shouldFollowLatest) {
    var cl = document.getElementById("chatlog");
    if (cl) {
      if (forceLatest === true && !coachIsNearBottom()) {
        _coachJumpingToLatest = true;
        hideJumpToLatest();
        setCoachFollowUpsVisible(false);
      }
      cl.scrollTo({
        top: cl.scrollHeight,
        behavior: coachScrollBehavior()
      });
    }
  } else {
    syncCoachScrollUi();
  }
}

function showJumpToLatest() {
  var btn = document.getElementById("coachJumpLatest");
  if (btn) btn.hidden = false;
}

function hideJumpToLatest() {
  var el = document.getElementById("coachJumpLatest");
  if (el) el.hidden = true;
}

function jumpToLatestCoachMessage() {
  var cl = document.getElementById("chatlog");
  if (!cl) return;
  _coachJumpingToLatest = true;
  hideJumpToLatest();
  setCoachFollowUpsVisible(false);
  cl.scrollTo({
    top: cl.scrollHeight,
    behavior: coachScrollBehavior()
  });
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(syncCoachScrollUi);
  }
}

function bindCoachScrollWatcher() {
  var cl = document.getElementById("chatlog");
  if (!cl) return;
  // Clean up any previous listener.
  if (_coachScrollListener) {
    cl.removeEventListener("scroll", _coachScrollListener);
  }
  var scrollFrame = null;
  _coachScrollListener = function () {
    if (scrollFrame !== null) return;
    scrollFrame = requestAnimationFrame(function () {
      scrollFrame = null;
      syncCoachScrollUi();
    });
  };
  cl.addEventListener("scroll", _coachScrollListener, { passive: true });

  var jumpButton = document.getElementById("coachJumpLatest");
  if (jumpButton && jumpButton.dataset.bound !== "true") {
    jumpButton.dataset.bound = "true";
    jumpButton.addEventListener("click", jumpToLatestCoachMessage);
  }
  syncCoachScrollUi();
}

/* ══════════════ Follow-up actions ═══════════════════════════════ */

/*
 * Selects up to 2 contextual follow-up actions based on the response
 * type and existing app state. Actions must genuinely work — either
 * sending a useful follow-up prompt or navigating via existing routing.
 */
function buildFollowUpActions(answer) {
  var actions = [];
  var type = answer && answer.response_type || "standard";

  // Always offer a conversational deepener.
  actions.push({ label: "Explain further", type: "prompt",
    prompt: "Can you explain that in more detail?" });

  // Week-impact question when we know a plan exists.
  if (type === "plan_change" || type === "workout_analysis" ||
      (answer && answer.actions && answer.actions.length > 0)) {
    actions.push({ label: "How does this affect my week?", type: "prompt",
      prompt: "How does this affect the rest of my week?" });
  } else {
    actions.push({ label: "How is my week progressing?", type: "prompt",
      prompt: "How is my week progressing?" });
  }

  // Readiness check (navigates to Today).
  actions.push({ label: "Check my readiness", type: "navigate",
    screen: "screen-today" });

  return actions.slice(0, 2);
}

function renderFollowUpActions(answer) {
  var chipsContainer = document.getElementById("chips");
  if (!chipsContainer) return;

  var actions = buildFollowUpActions(answer);
  if (!actions.length) {
    chipsContainer.dataset.hasSuggestions = "false";
    chipsContainer.style.display = "none";
    syncCoachScrollUi();
    return;
  }

  chipsContainer.innerHTML = "";

  actions.forEach(function (action) {
    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "coach-suggestion";
    btn.textContent = action.label;
    btn.dataset.followupType = action.type;
    btn.addEventListener("click", function () {
      // Analytics: follow-up clicked.
      try {
        if (window.AthlevoProductAnalytics) {
          AthlevoProductAnalytics.trackAthlevoEvent("coach_followup_clicked", {
            followup_type: action.type, action_type: action.label
          });
        }
      } catch (e) {}

      if (action.type === "navigate") {
        if (typeof showScreen === "function") showScreen(action.screen);
        if (typeof go === "function") {
          var tabBtn = document.querySelector("[data-screen=\"" + action.screen + "\"]");
          if (tabBtn) go(tabBtn);
        }
      } else if (action.type === "prompt" && action.prompt) {
        askCoach(action.prompt);
      }
    });
    chipsContainer.appendChild(btn);
  });

  chipsContainer.dataset.hasSuggestions =
    chipsContainer.children.length > 0 ? "true" : "false";
  syncCoachScrollUi();
}


/* ══════════════ Coach -> weekly plan (canonical action) ══════════ */

function weekStateFromExecution(currentWeekExecution) {
  if (!currentWeekExecution) return { hasPlan: false, hasMeaningfulPlan: false };
  var todayKey = new Date().toISOString().slice(0, 10);
  var sessions = Array.isArray(currentWeekExecution.sessions) ? currentWeekExecution.sessions : [];
  var hasFuturePlanned = sessions.some(function (s) {
    return s && s.date && s.date >= todayKey && (!s.status || s.status === "planned");
  });
  return { hasPlan: true, hasMeaningfulPlan: hasFuturePlanned };
}

function maybeRenderBuildPlanAction(answer, question, currentWeekExecution) {
  try {
    if (!window.AthlevoPlanIntent || !window.AthlevoBuildWeekPlan) return;

    var weekState = weekStateFromExecution(currentWeekExecution);
    var decision = window.AthlevoPlanIntent.shouldOfferBuildPlan(question, answer, weekState);
    if (!decision.offer) return;

    var chipsContainer = document.getElementById("chips");
    if (!chipsContainer) return;

    var tier = (window.AthlevoAccessGuard && typeof AthlevoAccessGuard.cachedAccessState === "function")
      ? AthlevoAccessGuard.cachedAccessState() : "unknown";

    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "coach-suggestion coach-suggestion--recommended";
    btn.textContent = "Build this week's plan";
    btn.dataset.planAction = "build_week_plan";

    btn.addEventListener("click", async function () {
      if (btn.disabled) return;

      if (btn.dataset.planAction === "view_calendar") {
        if (typeof showScreen === "function") showScreen("screen-train");
        var tabBtn = document.querySelector('[data-screen="screen-train"]');
        if (tabBtn && typeof go === "function") go(tabBtn);
        return;
      }

      btn.disabled = true;
      btn.textContent = "Building your week…";
      var result = null;
      try {
        result = await window.AthlevoBuildWeekPlan.trigger("coach");
      } catch (e) {
        result = { ok: false };
      }
      if (result && result.ok) {
        btn.textContent = "View Calendar";
        btn.dataset.planAction = "view_calendar";
        btn.disabled = false;
      } else {
        btn.disabled = false;
        btn.textContent = "Build this week's plan";
      }
    });

    chipsContainer.insertBefore(btn, chipsContainer.firstChild);
    chipsContainer.style.display = "";
    chipsContainer.dataset.hasSuggestions = "true";

    try {
      if (window.AthlevoProductAnalytics) {
        AthlevoProductAnalytics.trackAthlevoEvent("plan_action_shown", {
          source: "coach",
          authenticated: !!window.athlevoSessionUserId,
          tier: tier,
          had_existing_plan: !!weekState.hasMeaningfulPlan
        });
      }
    } catch (e) {}
  } catch (e) {
    console.error("Build-plan action failed to render:", e);
  }
}

/* ══════════════ Inline error + retry ════════════════════════════ */

function trackCoachEvent(name, accessTier, failureCategory) {
  var props = {
    access_tier: accessTier || "unknown",
    source_surface: "coach"
  };
  if (failureCategory) props.failure_category = failureCategory;
  try {
    if (window.AthlevoProductAnalytics) {
      AthlevoProductAnalytics.trackAthlevoEvent(name, props);
    }
  } catch (e) {}
}

async function resolveCoachAccessState() {
  if (!window.AthlevoAccessGuard) return "unknown";
  var cached = typeof AthlevoAccessGuard.cachedAccessState === "function"
    ? AthlevoAccessGuard.cachedAccessState()
    : "unknown";
  if (cached !== "unknown") return cached;
  if (typeof toast === "function") toast("Checking your Athlevo access…");
  if (typeof AthlevoAccessGuard.accessState !== "function") return "unknown";
  var resolved = await AthlevoAccessGuard.accessState();
  return resolved === "free" ||
    resolved === "paid_active" ||
    resolved === "paid_inactive"
    ? resolved
    : "unknown";
}

function classifyCoachFailure(code, status) {
  var value = String(code || "");
  var map = {
    COACH_LIMIT_REACHED: {
      category: "coach_limit", retryable: false,
      message: "You’ve used this month’s messages. You get new ones on the 1st."
    },
    COACH_WEEKLY_LIMIT_REACHED: {
      category: "coach_limit", retryable: false,
      message: "You’ve used this month’s messages. You get new ones on the 1st."
    },
    PERFORMANCE_REQUIRED: {
      category: "premium_required", retryable: false,
      message: "This isn’t available right now."
    },
    AUTH_REQUIRED: {
      category: "auth", retryable: false,
      message: "Please sign in again."
    },
    RATE_LIMITED: {
      category: "rate_limit",
      message: "Coach has received too many requests. Try again shortly."
    },
    COACH_TIMEOUT: {
      category: "timeout",
      message: "Athlevo Coach is taking too long to respond. Try again."
    },
    COACH_PROVIDER_UNAVAILABLE: {
      category: "provider_unavailable",
      message: "Coach is temporarily unavailable."
    },
    INVALID_COACH_MESSAGE: {
      category: "invalid_input", retryable: false,
      message: "Ask a more specific training question."
    },
    COACH_CONTEXT_UNAVAILABLE: {
      category: "context_unavailable", retryable: false,
      message: "Coach needs your athlete profile before answering."
    },
    ACCESS_UNAVAILABLE: {
      category: "access_unavailable",
      message: "We couldn't verify your access. Try again."
    },
    COACH_REQUEST_FAILED: {
      category: "server",
      message: "Coach couldn't complete that request. Try again."
    }
  };
  if (map[value]) return map[value];
  if (status === 401) return map.AUTH_REQUIRED;
  if (status === 429) return map.RATE_LIMITED;
  if (status >= 500) return map.COACH_REQUEST_FAILED;
  return {
    category: "network",
    message: "Coach couldn't complete that request. Try again."
  };
}

function restoreCoachDraft(question, userMessage, loadingMessage) {
  if (userMessage && typeof userMessage.remove === "function") {
    userMessage.remove();
  }
  if (loadingMessage && typeof loadingMessage.remove === "function") {
    loadingMessage.remove();
  }
  var input = document.getElementById("chatInput");
  if (input && !input.value.trim()) {
    input.value = question;
    if (input.tagName === "TEXTAREA") autoGrowComposer();
  }
}

function showCoachLimitUpgrade(accessTier, serverPayload) {
  // A Pro athlete hitting the (higher) Pro Coach limit is offered Pro+;
  // a Free athlete hitting the Free limit is offered Pro. serverPayload
  // is the 402 JSON body from api/coach.js (lib/server/freemium.js).
  var isProLimit = !!(serverPayload && serverPayload.paid === true);
  var upgradeCopy = isProLimit
    ? {
        title: "You’ve reached your Pro Coach limit",
        body: (serverPayload && serverPayload.error) ||
          "You’ve used your 30 Athlevo Pro Coach messages for this month. Athlevo Pro+ gives you unlimited coaching.",
        primary: "Upgrade to Athlevo Pro+"
      }
    : {
        title: "Keep coaching with Athlevo",
        body: (serverPayload && serverPayload.error) ||
          "You’ve used your free Coach messages for this month. Unlock full AI coaching, personalized training adjustments, and complete performance insights.",
        primary: "Upgrade to Athlevo Pro"
      };

  if (window.AthlevoAccessGuard &&
      typeof AthlevoAccessGuard.openPaywall === "function") {
    AthlevoAccessGuard.openPaywall("coach-limit");
    return true;
  }
  if (window.AthlevoAccessGuard &&
      typeof AthlevoAccessGuard.showUpgradeSheet === "function") {
    AthlevoAccessGuard.showUpgradeSheet("coach_message", "coach", {
      title: upgradeCopy.title,
      body: upgradeCopy.body,
      primary: upgradeCopy.primary,
      secondary: "Not now",
      hideBenefits: true
    }, "coach_limit");
    return true;
  }
  return false;
}

function renderCoachError(container, question, failure) {
  if (!container) return;
  container.innerHTML = "";
  container.classList.add("coach-rich-response");

  var wrap = document.createElement("div");
  wrap.className = "coach-error";
  wrap.setAttribute("role", "alert");

  var msg = document.createElement("p");
  msg.className = "coach-error-msg";
  msg.textContent = failure?.message ||
    "Coach couldn't complete that request. Try again.";
  wrap.appendChild(msg);

  if (failure?.retryable === false) {
    container.appendChild(wrap);
    return;
  }

  var retryBtn = document.createElement("button");
  retryBtn.type = "button";
  retryBtn.className = "coach-error-retry";
  retryBtn.textContent = "Try again";
  retryBtn.addEventListener("click", function () {
    if (_coachRetryInFlight || coachRequestInFlight) return;
    _coachRetryInFlight = true;
    retryBtn.disabled = true;
    retryBtn.textContent = "Retrying…";
    // Remove the error bubble entirely, then replay.
    var msgEl = container.closest(".msg");
    if (msgEl) msgEl.remove();
    askCoach(question);
    _coachRetryInFlight = false;
  });
  wrap.appendChild(retryBtn);

  container.appendChild(wrap);
}

/* Flip the send button into its "is-sending" state so the athlete gets
 * instant visual confirmation the tap registered — even before any of the
 * network work starts. Safe to call when the button isn't on screen. */
function setCoachSendingState(isSending) {
  const sendBtn = document.querySelector(".coach-composer .send");
  if (sendBtn) {
    sendBtn.classList.toggle("is-sending", !!isSending);
    sendBtn.disabled = !!isSending;
    sendBtn.setAttribute("aria-busy", isSending ? "true" : "false");
  }

  if (isSending && typeof document.getElementById === "function") {
    const chips = document.getElementById("chips");
    if (chips) {
      chips.innerHTML = "";
      chips.dataset.hasSuggestions = "false";
    }
  }
  if (typeof document.getElementById === "function") syncCoachScrollUi();
}

async function askCoach(question) {
  // Coach-led app (js/appMode.js): the AI Coach chat is off. Questions go to
  // the athlete's human coach through the Coach tab.
  if (window.ATHLEVO_COACH_LED === true) return;
  if (
    window.AthlevoAthleteMode &&
    (window.AthlevoAthleteMode.isManaged() || window.AthlevoAthleteMode.isUnknown())
  ) {
    return;
  }
  const cleanQuestion = question?.trim();

  if (!cleanQuestion) return;

  // AI-processing consent gate. Runs before ANYTHING else — before the
  // composer is cleared, before a message bubble is added — so a decline
  // leaves the athlete's typed message untouched and sends no request.
  // Covers both the anonymous and authenticated paths below, since both
  // ultimately hit an AI-backed endpoint. See js/aiConsent.js.
  if (window.AthlevoAiConsent && typeof window.AthlevoAiConsent.ensure === "function") {
    const isAuthenticated = !!window.athlevoSessionUserId;
    const consentGranted = await window.AthlevoAiConsent.ensure({
      authenticated: isAuthenticated,
      source: isAuthenticated ? "coach" : "anonymous_coach"
    });
    if (!consentGranted) return;
  }

  // Signed-out visitor: never call the authenticated model, never touch
  // the free-message quota, never save into coach_threads. Instead hand
  // off to the anonymous Coach preview conversation (js/anonymousCoach.js)
  // so the visitor can actually experience Athlevo before signing up. The
  // permanent header "Sign up" button remains the fast path for anyone
  // ready to convert immediately.
  // Reused everywhere askCoach is invoked (typed Send AND starter taps),
  // so there is exactly one gate to keep in sync.
  if (!window.athlevoSessionUserId) {
    var anonComposer = document.getElementById("chatInput");
    if (anonComposer && anonComposer.value.trim() === cleanQuestion) {
      anonComposer.value = "";
      if (anonComposer.tagName === "TEXTAREA") anonComposer.style.height = "auto";
    }
    if (typeof trackCoachEvent === "function") {
      trackCoachEvent("coach_anonymous_message_submitted", "anonymous");
    }
    if (window.AthlevoAnonymousCoach && typeof window.AthlevoAnonymousCoach.ask === "function") {
      window.AthlevoAnonymousCoach.ask(cleanQuestion);
      return;
    }
    // Anonymous chat module failed to load — fall back to the previous
    // signup-first behaviour rather than silently dropping the message.
    if (typeof savePendingCoachMessage === "function") {
      savePendingCoachMessage(cleanQuestion);
    }
    if (typeof openSignup === "function") openSignup(true);
    else if (typeof openLogin === "function") openLogin(true, "coach_preview");
    return;
  }

  // Prevent duplicate submissions (double-tap / repeated Enter) from
  // creating duplicate stored messages.
  if (!claimCoachRequest()) return;
  _coachLastQuestion = cleanQuestion;
  setCoachSendingState(true);
  var coachAccessTier = "unknown";
  var coachSession = null;
  var userMessage = null;
  var loadingMessage = null;

  // A persisted Supabase session can contain a token that has not yet been
  // checked by Auth. Verify it before any profile/entitlement query; a known
  // temporal JWT rejection gets one refresh-token exchange and one recheck.
  try {
    var verifiedCoachSession = window.AthlevoSession &&
      typeof AthlevoSession.getVerifiedSession === "function"
      ? await AthlevoSession.getVerifiedSession(supabaseClient)
      : null;
    coachSession = verifiedCoachSession && verifiedCoachSession.session;
    if (!coachSession) {
      var sessionError = new Error(
        verifiedCoachSession && verifiedCoachSession.reason === "unavailable"
          ? "We couldn't verify access right now. Please try again."
          : "Please sign in again."
      );
      sessionError.coachCode = verifiedCoachSession &&
        verifiedCoachSession.reason === "unavailable"
        ? "ACCESS_UNAVAILABLE"
        : "AUTH_REQUIRED";
      throw sessionError;
    }
  } catch (error) {
    var earlyFailure = classifyCoachFailure(error.coachCode, 0);
    if (typeof toast === "function") toast(earlyFailure.message);
    coachRequestInFlight = false;
    setCoachSendingState(false);
    return;
  }

  // Do not classify unresolved entitlement as Free. Keep the duplicate-submit
  // guard active while the verified subscription state loads.
  try {
    coachAccessTier = await resolveCoachAccessState();
  } catch (error) {
    coachAccessTier = "unknown";
  }
  if (coachAccessTier === "unknown") {
    trackCoachEvent(
      "coach_request_failed",
      "unknown",
      "access_unavailable"
    );
    if (typeof toast === "function") {
      toast("We couldn't verify your access. Try again.");
    }
    coachRequestInFlight = false;
    setCoachSendingState(false);
    return;
  }

  // Analytics is categorical only. The question is never included.
  trackCoachEvent("coach_message_submitted", coachAccessTier);

  // The composer is cleared only after entitlement resolves. A blocked limit
  // response restores this exact draft without creating a duplicate message.
  var composerInput = document.getElementById("chatInput");
  if (composerInput && composerInput.value.trim() === cleanQuestion) {
    composerInput.value = "";
    if (composerInput.tagName === "TEXTAREA") composerInput.style.height = "auto";
  }

  // ──────────────────────────────────────────────────────────────────
  // INSTANT FEEDBACK PHASE
  // Everything the user needs to see immediately happens synchronously,
  // in this order, before any await hits the event loop:
  //   1. their own message appears
  //   2. the open "coach is thinking" status appears
  //   3. the send button flips to its sending state
  // ──────────────────────────────────────────────────────────────────
  userMessage = addChatMessage("user", cleanQuestion);

  // Quiet thinking indicator — small Athlevo mark with a breathing pulse
  // and a rotating contextual label. Replaces the bouncing dots.
  loadingMessage = addChatMessage("ai", "");
  {
    const changeEl = loadingMessage && loadingMessage.querySelector(".change");
    if (changeEl) {
      const thinkingEl = createCoachThinkingEl();
      changeEl.innerHTML = "";
      changeEl.appendChild(thinkingEl);
      const labelEl = thinkingEl.querySelector(".coach-thinking-label");
      startThinkingLabelRotation(labelEl);
    }
  }

  try {
    // Memory extraction MUST stay awaited because loadAthleteMemory()
    // below reads what this call writes — firing-and-forgetting would
    // race the two and change the coach's context. But it now runs
    // AFTER the typing indicator is on screen, so the athlete never
    // stares at a blank composer during it.
    await extractAthleteMemoryFromMessage(cleanQuestion);

    const profile =
  await AthlevoBrain.loadAthleteProfile();

if (!profile) {
  var profileError = new Error("Coach needs your athlete profile before answering.");
  profileError.coachCode = "COACH_CONTEXT_UNAVAILABLE";
  throw profileError;
}

const activities =
  await AthlevoBrain.loadAthleteActivities("history");

const activitySummary =
  AthlevoBrain.buildActivitySummary(activities);

const athleteMemory =
  await AthlevoMemory.loadAthleteMemory();

const context =
  AthlevoBrain.buildCoachingContext(
    profile,
    activities,
    activitySummary
  );

if (!context) {
  var contextError = new Error("Coach needs your athlete profile before answering.");
  contextError.coachCode = "COACH_CONTEXT_UNAVAILABLE";
  throw contextError;
}

// Weather is supplied only when brain.js has already verified self-guided
// mode and has a real normalized observation. Managed athletes never reach
// the AI Coach path and never receive weather-derived AI instructions.
if (context.weather) {
  context.todayWeather = {
    weather: context.weather,
    risk: context.weatherRisk || null
  };
}

// Durable athlete memory — concise, active facts only. Internal fields
// (id, confidence, importance) are NOT sent to the model. An unverified
// flag lets the coach treat a fact as tentative.
context.longTermMemory = athleteMemory
  .filter(memory => memory.is_active !== false)
  .slice(0, 40)
  .map(memory => {
    const fact = {
      category: memory.category,
      fact: memory.content,
      lastConfirmed:
        memory.last_confirmed_at || memory.updated_at || undefined
    };
    if (memory.verification_state === "unverified") {
      fact.unverified = true;
    }
    return fact;
  });

// This week's prescribed sessions plus the athlete's own execution
// feedback (completed / skipped / modified, with pain and RPE). Best
// effort: coaching must still work if this is unavailable.
context.currentWeekExecution =
  await loadWeekExecutionForCoach();

// Today's readiness — the athlete's own report — is coaching input the
// coach must receive alongside the objective training data.
context.todayReadiness = await loadTodayReadinessForCoach();

// ── Training State: compact trend metrics for AI Coach ──────────
// Cached (5-min TTL) — subsequent messages reuse the same object.
// Non-fatal: if trainingState cannot be built, Coach continues without it.
try {
  if (typeof AthlevoTrainingState !== "undefined" &&
      typeof AthlevoTrainingState.getTrainingState === "function") {
    const trainingState = await AthlevoTrainingState.getTrainingState({
      activities: activities,
      executions: [],
      races: [],
      profile: profile
    });
    if (trainingState) {
      context.trainingState = trainingState;
    }
  }
} catch (tsErr) {
  console.warn("[coach] trainingState enrichment failed:", tsErr);
}

// A short recent-conversation window for continuity (not the full
// history). Drop the just-sent question so it isn't duplicated.
context.recentConversation = (await loadRecentConversationForCoach())
  .filter(
    (m, i, arr) =>
      !(i === arr.length - 1 && m.role === "athlete" && m.text === cleanQuestion)
  );
    // ── Target activity context (from Today card "Analyze" CTA) ──────
    if (_pendingActivityContext) {
      if (_pendingActivityContext.activity) {
        context.targetActivity = _pendingActivityContext.activity;
      }
      if (_pendingActivityContext.session) {
        context.targetSession = _pendingActivityContext.session;
      }
      if (_pendingActivityContext.analysisIntent) {
        context.analysisIntent = _pendingActivityContext.analysisIntent;
      }
      if (_pendingActivityContext.sourceSurface) {
        context.sourceSurface = _pendingActivityContext.sourceSurface;
      }
      _pendingActivityContext = null;
    }

    // The coach endpoint now requires a valid Athlevo session (it spends AI
    // budget), so send the Supabase access token like every other endpoint.
    if (!coachSession) {
      var authError = new Error("Please sign in again.");
      authError.coachCode = "AUTH_REQUIRED";
      throw authError;
    }

    const response = await fetch("/api/coach", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${coachSession.access_token}`
      },
      body: JSON.stringify({
        question: cleanQuestion,
        context
      })
    });

    // Pre-streaming error responses arrive as JSON (auth, rate-limit,
    // entitlement, validation). Handle them exactly as before.
    if (!response.ok) {
      let data;
      try {
        data = await response.json();
      } catch (error) {
        data = {};
      }
      const failure = classifyCoachFailure(data.code, response.status);
      // The app is free: a limit is said plainly in the chat, never as an offer.
      if (failure.category === "coach_limit" && failure.upgrade !== true) {
        trackCoachEvent("coach_limit_reached", coachAccessTier);
      }
      if (failure.upgrade === true) {
        stopThinkingLabelRotation();
        restoreCoachDraft(cleanQuestion, userMessage, loadingMessage);
        if (failure.category === "coach_limit") {
          trackCoachEvent("coach_limit_reached", coachAccessTier);
        }
        showCoachLimitUpgrade(coachAccessTier, data);
        return;
      }
      var responseError = new Error(failure.message);
      responseError.coachCode = data.code || "COACH_REQUEST_FAILED";
      responseError.coachStatus = response.status;
      throw responseError;
    }

    const responseContainer = loadingMessage.querySelector(".change");
    const wasAtLatestBeforeResponse = coachIsNearBottom();

    // ── Determine response type and consume ──
    var answer;
    var streamInterrupted = false;

    var isStreaming =
      (response.headers.get("content-type") || "").indexOf("text/event-stream") !== -1;

    if (isStreaming && response.body && typeof response.body.getReader === "function") {
      // ── STREAMING PATH ──
      // The backend passed all checks and is streaming the AI response.
      // consumeCoachStream renders direct_answer progressively and
      // returns the final validated answer when the stream completes.
      var streamResult = await consumeCoachStream(response, responseContainer);
      answer = streamResult.answer;
      streamInterrupted = streamResult.interrupted;
    } else {
      // ── NON-STREAMING FALLBACK ──
      // Handles legacy/non-streaming responses (e.g. from a cached proxy).
      let data;
      try {
        data = await response.json();
      } catch (error) {
        var responseParseError = new Error(
          "Coach couldn't complete that request. Try again."
        );
        responseParseError.coachCode = "COACH_REQUEST_FAILED";
        responseParseError.coachStatus = response.status || 500;
        throw responseParseError;
      }

      if (!data.answer || typeof data.answer !== "object") {
        var malformedError = new Error("Coach couldn't complete that request. Try again.");
        malformedError.coachCode = "COACH_REQUEST_FAILED";
        malformedError.coachStatus = 500;
        throw malformedError;
      }
      answer = data.answer;
    }

    // ── Stream interrupted: partial content visible ──
    if (streamInterrupted) {
      trackCoachEvent("coach_message_interrupted", coachAccessTier);
      // Don't persist partial responses or show follow-ups. The user
      // can see what arrived and ask again if needed.
      // (coachRequestInFlight and sendingState reset in finally.)
      return;
    }

    // ── Normal completion (streaming or non-streaming) ──

    // Attach the truthful Coach Context summary so it renders above the
    // reply and persists with the saved conversation history.
    answer.coach_context = buildCoachContextSummary(context);

    stopThinkingLabelRotation();

    // Final render with the complete structured response — sections,
    // actions, mission, and any other fields that couldn't be shown
    // during progressive streaming.
    renderCoachResponse(responseContainer, answer);

    // Follow-up actions (contextual chips in the active tools slot above
    // composer). Model-suggested replies take priority; fall back to
    // built-in actions.
    if (Array.isArray(answer.suggested_replies) && answer.suggested_replies.length > 0) {
      renderSuggestedReplies(answer.suggested_replies);
    } else {
      renderFollowUpActions(answer);
    }

    // Canonical "Build this week's plan" action — additive to whichever
    // chip set rendered above, shown only when contextually warranted
    // (see js/planActionHeuristics.js). Coach -> plan -> Calendar reuses
    // the SAME generation path Calendar's empty state uses
    // (js/buildWeekPlan.js) — no second plan engine.
    maybeRenderBuildPlanAction(answer, cleanQuestion, context.currentWeekExecution);

    // Analytics: successful response.
    try { if (window.AthlevoAnalytics) AthlevoAnalytics.track("first_coach_message_sent"); } catch (e) {}
    trackCoachEvent("coach_message_completed", coachAccessTier);

    // Smart-scroll after response renders.
    coachSmartScroll(wasAtLatestBeforeResponse);

    // Persist the completed exchange. One user row + one assistant row.
    await saveConversationMessage("user", cleanQuestion);
    await saveConversationMessage("assistant", JSON.stringify(answer));

  } catch (error) {
    console.error("Athlevo Coach request failed.");
    stopThinkingLabelRotation();

    const failure = classifyCoachFailure(
      error?.coachCode,
      error?.coachStatus || 0
    );
    trackCoachEvent(
      "coach_request_failed",
      coachAccessTier,
      failure.category
    );

    // Inline error with retry button (preserves the user's message above).
    const errorContainer = loadingMessage.querySelector(".change");
    renderCoachError(errorContainer, cleanQuestion, failure);
  } finally {
    coachRequestInFlight = false;
    setCoachSendingState(false);
    // Keep the composer ready for the next question. Refocus is safe on
    // desktop; on iOS Safari the keyboard only reopens if the user was
    // already interacting with the input (a documented, intentional gate).
    const input = document.getElementById("chatInput");
    if (input && document.activeElement !== input) {
      // Do not steal focus from a user who has tapped elsewhere.
      const composerHasFocus = document.activeElement &&
        document.activeElement.closest &&
        document.activeElement.closest(".coach-composer");
      if (composerHasFocus) input.focus();
    }
  }
}

function ask(question) {
  askCoach(question);
}

function sendMsg() {
  const input = document.getElementById("chatInput");

  if (!input) {
    console.error("Chat input not found.");
    return;
  }

  // Second line of defence against double submissions.
  if (coachRequestInFlight) return;

  const question = input.value.trim();

  if (!question) return;

  // askCoach clears the composer only after entitlement resolves, so a
  // loading/error state cannot erase the athlete's draft.
  askCoach(question);
}

/* Bind Enter-to-send, Shift+Enter for newline, and auto-grow on the
 * composer textarea. Also wires up the empty-state starter prompts. */
function bindCoachComposer() {
  const input = document.getElementById("chatInput");
  if (!input || input.dataset.coachBound === "true") return;
  input.dataset.coachBound = "true";

  input.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      sendMsg();
    }
  });

  // Auto-grow for textarea.
  if (input.tagName === "TEXTAREA") {
    input.addEventListener("input", autoGrowComposer);
  }

  // Wire up starter prompts, personalize greeting, start scroll watcher.
  bindCoachStarters();
  personalizeCoachGreeting();
  bindCoachScrollWatcher();
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bindCoachComposer);
  } else {
    bindCoachComposer();
  }
}

/* ══════════════ structured coach actions ══════════════ */

function setActionCardStatus(cardEl, label, cls) {
  const status = cardEl.querySelector(".ca-status");

  if (status) {
    status.textContent = label;
    status.className = "ca-status" + (cls ? " " + cls : "");
  }
}

/* "today at 2:40 PM" or "Jul 13 at 2:40 PM" from an applied timestamp. */
function formatAppliedTime(value) {
  const date = value ? new Date(value) : new Date();

  if (Number.isNaN(date.getTime())) {
    return "";
  }

  const time = date.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit"
  });

  const isToday =
    date.toDateString() === new Date().toDateString();

  if (isToday) {
    return `today at ${time}`;
  }

  const day = date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric"
  });

  return `${day} at ${time}`;
}

/*
 * Locks a proposal card into its Applied state: status pill, an applied
 * timestamp line, and no action buttons — so the same proposal can never
 * be applied again (from this render or after a chat reload).
 */
function markCardApplied(cardEl, appliedAt) {
  if (!cardEl) {
    return;
  }

  cardEl.dataset.status = "applied";
  setActionCardStatus(cardEl, "Applied", "applied");

  const applyBtn = cardEl.querySelector(".ca-apply");
  const cancelBtn = cardEl.querySelector(".ca-cancel");

  if (applyBtn) applyBtn.remove();
  if (cancelBtn) cancelBtn.remove();

  const message = cardEl.querySelector(".ca-msg");

  if (message) {
    const when = formatAppliedTime(appliedAt);
    message.className = "ca-msg ca-applied";
    message.textContent = "✔ Applied" + (when ? ` · ${when}` : "");
  }
}

/*
 * On chat (re)load, reconcile rendered proposal cards with the stored
 * applied proposals so already-applied changes show Applied and cannot
 * be re-applied. Read-only; user-owned rows via RLS.
 */
async function markAppliedProposals() {
  try {
    const {
      data: { user }
    } = await supabaseClient.auth.getUser();

    if (!user) {
      return;
    }

    const { data, error } = await supabaseClient
      .from("coach_action_proposals")
      .select("id, applied_at, status")
      .eq("user_id", user.id)
      .eq("status", "applied");

    if (error || !Array.isArray(data)) {
      return;
    }

    data.forEach(row => {
      const card = document.querySelector(
        `.coach-action[data-proposal-id="${row.id}"]`
      );

      if (card && card.dataset.status !== "applied") {
        markCardApplied(card, row.applied_at);
      }
    });
  } catch (error) {
    console.error("Could not reconcile applied proposals:", error);
  }
}

window.markAppliedProposals = markAppliedProposals;

/*
 * Applies a confirmed coach proposal through the authenticated training
 * endpoint. The server re-validates ownership and every field before it
 * changes anything. Idempotent: a repeated tap can't double-apply.
 */
async function applyCoachAction(proposalId, cardEl) {
  if (
    window.AthlevoAthleteMode &&
    (window.AthlevoAthleteMode.isManaged() || window.AthlevoAthleteMode.isUnknown())
  ) {
    return;
  }
  if (!cardEl || cardEl.dataset.status === "applied") {
    return;
  }

  const proposal =
    (window.__coachProposals || {})[proposalId] || null;

  const applyBtn = cardEl.querySelector(".ca-apply");
  const cancelBtn = cardEl.querySelector(".ca-cancel");
  const message = cardEl.querySelector(".ca-msg");

  if (!proposal) {
    if (message) {
      message.textContent = "This proposal is no longer available.";
    }
    return;
  }

  if (applyBtn) {
    applyBtn.disabled = true;
    applyBtn.textContent = "Applying…";
  }
  if (cancelBtn) {
    cancelBtn.disabled = true;
  }
  if (message) {
    message.textContent = "";
  }

  try {
    const {
      data: { session }
    } = await supabaseClient.auth.getSession();

    if (!session?.access_token) {
      throw new Error("Please log in again to apply this change.");
    }

    const res = await fetch("/api/training/get-week", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${session.access_token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        intent: "apply_coach_action",
        proposal
      })
    });

    const data = await res.json();

    if (!res.ok) {
      throw new Error(data.error || "That change could not be applied.");
    }

    // Lock the card into Applied (with timestamp) so it can't re-apply.
    markCardApplied(cardEl, data?.proposal?.applied_at);

    if (typeof toast === "function") {
      toast("Workout updated");
    }

    // Refresh the surfaces the change affects: Train, Today, and Coach's
    // own view of the week (used on the next reply).
    if (window.AthlevoBrain?.refreshAthleteUI) {
      await window.AthlevoBrain.refreshAthleteUI();
    }
    if (typeof window.loadWeeklyPlan === "function") {
      await window.loadWeeklyPlan();
    }
  } catch (error) {
    console.error("Apply coach action failed:", error);

    if (message) {
      message.textContent =
        error.message || "Could not apply. Please try again.";
    }
    if (applyBtn) {
      applyBtn.disabled = false;
      applyBtn.textContent = "Apply changes";
    }
    if (cancelBtn) {
      cancelBtn.disabled = false;
    }
  }
}

/* Cancel is client-only — it changes no stored data. */
function cancelCoachAction(proposalId, cardEl) {
  if (!cardEl || cardEl.dataset.status === "applied") {
    return;
  }

  cardEl.dataset.status = "cancelled";
  setActionCardStatus(cardEl, "Cancelled", "cancelled");

  const applyBtn = cardEl.querySelector(".ca-apply");
  const cancelBtn = cardEl.querySelector(".ca-cancel");
  const message = cardEl.querySelector(".ca-msg");

  if (applyBtn) applyBtn.remove();
  if (cancelBtn) cancelBtn.remove();
  if (message) message.textContent = "No changes were made.";
}

/* ══ AthlevoCoachChat: activity-aware Coach entry point ══════════════ */
function openWithContext(opts) {
  if (!opts) return;
  _pendingActivityContext = {
    activity: opts.activity || null,
    session: opts.session || null,
    analysisIntent: opts.analysisIntent || "activity_analysis",
    sourceSurface: opts.sourceSurface || "today"
  };

  // Navigate to Coach tab
  var coachTab = document.querySelector('.tab[data-screen="screen-coachai"]');
  if (coachTab && typeof go === "function") go(coachTab);

  // Auto-send the analysis question after tab transition
  var question = opts.question || "";
  if (question) {
    setTimeout(function () { askCoach(question); }, 150);
  }
}

window.AthlevoCoachChat = { openWithContext: openWithContext };
window.askCoach = askCoach;
window.ask = ask;
window.sendMsg = sendMsg;
window.loadConversationHistory = loadConversationHistory;
window.saveConversationMessage = saveConversationMessage;
window.renderConversationHistory = renderConversationHistory;
window.renderCoachHistoryList = renderCoachHistoryList;
window.selectCoachHistoryMessage = selectCoachHistoryMessage;
window.selectThread = selectThread;
window.loadThreadList = loadThreadList;
window.startNewCoachConversation = startNewCoachConversation;
window.ensureActiveThread = ensureActiveThread;
window.getActiveThreadId = getActiveThreadId;
window.createThread = createThread;
window.applyCoachAction = applyCoachAction;
window.cancelCoachAction = cancelCoachAction;
window.personalizeCoachGreeting = personalizeCoachGreeting;
window.hideCoachEmptyState = hideCoachEmptyState;
window.showCoachEmptyState = showCoachEmptyState;
window.renderFollowUpActions = renderFollowUpActions;
window.coachSmartScroll = coachSmartScroll;
window.syncCoachScrollUi = syncCoachScrollUi;
