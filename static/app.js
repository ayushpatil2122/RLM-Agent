(() => {
  "use strict";

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

  const dom = {
    sidebar: $("#sidebar"),
    sidebarToggle: $("#sidebar-toggle"),
    sidebarClose: $("#sidebar-close"),
    backdrop: $("#mobile-backdrop"),
    apiDot: $("#api-dot"),
    apiStatus: $("#api-status"),
    keyHint: $("#key-hint"),
    modelInput: $("#model-input"),
    modelList: $("#model-list"),
    maxSteps: $("#max-steps"),
    stepsValue: $("#steps-value"),
    maxDepth: $("#max-depth"),
    depthValue: $("#depth-value"),
    statCalls: $("#stat-calls"),
    statTokens: $("#stat-tokens"),
    statTime: $("#stat-time"),
    statCost: $("#stat-cost"),
    exportBtn: $("#export-btn"),
    runLabel: $("#run-label"),
    contextPill: $("#context-pill"),
    contextPillText: $("#context-pill-text"),
    newRunBtn: $("#new-run-btn"),
    scrollArea: $("#scroll-area"),
    hero: $("#hero"),
    runView: $("#run-view"),
    setupBanner: $("#setup-banner"),
    taskText: $("#task-text"),
    taskTime: $("#task-time"),
    contextDetails: $("#context-details"),
    contextSummary: $("#context-summary"),
    contextPreview: $("#context-preview"),
    trace: $("#trace"),
    activity: $("#activity"),
    activityText: $("#activity-text"),
    finalCard: $("#final-card"),
    finalBody: $("#final-body"),
    finalSub: $("#final-sub"),
    finalMeta: $("#final-meta"),
    copyAnswer: $("#copy-answer"),
    downloadAnswer: $("#download-answer"),
    traceEnd: $("#trace-end"),
    runForm: $("#run-form"),
    taskInput: $("#task-input"),
    contextPanel: $("#context-panel"),
    contextInput: $("#context-input"),
    contextCount: $("#context-count"),
    clearContext: $("#clear-context"),
    toggleContext: $("#toggle-context"),
    toggleContextLabel: $("#toggle-context-label"),
    attachBtn: $("#attach-btn"),
    fileInput: $("#file-input"),
    fileStatus: $("#file-status"),
    runBtn: $("#run-btn"),
    runBtnLabel: $("#run-btn-label"),
    runSpinner: $("#run-spinner"),
    stopBtn: $("#stop-btn"),
    toast: $("#toast"),
  };

  const state = {
    status: null,
    running: false,
    controller: null,
    runSerial: 0,
    runId: null,
    events: [],
    startedAt: 0,
    timer: null,
    usage: { calls: 0, total_tokens: 0, cost: 0 },
    codeCards: new Map(),
    subcalls: new Map(),
    subagentByDepth: new Map(),
    finalAnswer: "",
    lastTask: "",
    lastContext: "",
    completed: false,
    hadError: false,
    stopped: false,
    autoFollow: true,
    programmaticScroll: false,
    toastTimer: null,
  };

  /* ------------------------------------------------------------------------
     Small utilities
     ------------------------------------------------------------------------ */
  const formatNumber = (value) => {
    const number = Number(value) || 0;
    return new Intl.NumberFormat("en-US").format(number);
  };

  const formatTokens = (value) => {
    const number = Number(value) || 0;
    if (number >= 1000000) return `${(number / 1000000).toFixed(1)}M`;
    if (number >= 10000) return `${(number / 1000).toFixed(1)}k`;
    return formatNumber(number);
  };

  const formatCost = (value) => {
    const number = Number(value) || 0;
    if (!number) return "$0.00";
    if (number < 0.01) return `$${number.toFixed(4)}`;
    return `$${number.toFixed(2)}`;
  };

  const formatDuration = (ms) => {
    const seconds = Math.max(0, Math.floor(ms / 1000));
    if (seconds < 60) return `${seconds}s`;
    const minutes = Math.floor(seconds / 60);
    return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  };

  const clipText = (value, limit) => {
    const text = String(value ?? "");
    return text.length > limit ? `${text.slice(0, limit)}…` : text;
  };

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  const escapeHtml = (value) =>
    String(value ?? "").replace(/[&<>"']/g, (character) => {
      return {
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      }[character];
    });

  function safeUrl(value) {
    try {
      const url = new URL(value, window.location.origin);
      if (["http:", "https:", "mailto:"].includes(url.protocol)) return url.href;
    } catch (_) {
      /* ignore */
    }
    return "#";
  }

  function copyText(text, successMessage = "Copied to clipboard") {
    const value = String(text ?? "");
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard
        .writeText(value)
        .then(() => showToast(successMessage))
        .catch(() => fallbackCopy(value, successMessage));
    } else {
      fallbackCopy(value, successMessage);
    }
  }

  function fallbackCopy(value, successMessage) {
    const area = document.createElement("textarea");
    area.value = value;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    try {
      document.execCommand("copy");
      showToast(successMessage);
    } catch (_) {
      showToast("Copy failed. Select the text manually.", "error");
    }
    area.remove();
  }

  function showToast(message, type = "") {
    window.clearTimeout(state.toastTimer);
    dom.toast.textContent = message;
    dom.toast.className = `toast show${type ? ` ${type}` : ""}`;
    state.toastTimer = window.setTimeout(() => {
      dom.toast.classList.remove("show");
    }, 4200);
  }

  /* ------------------------------------------------------------------------
     Settings and status
     ------------------------------------------------------------------------ */
  function readSavedSettings() {
    try {
      const saved = JSON.parse(localStorage.getItem("rlm.settings") || "null");
      return saved && typeof saved === "object" ? saved : null;
    } catch (_) {
      return null;
    }
  }

  function persistSettings() {
    try {
      localStorage.setItem(
        "rlm.settings",
        JSON.stringify({
          model: dom.modelInput.value.trim(),
          maxSteps: Number(dom.maxSteps.value),
          maxDepth: Number(dom.maxDepth.value),
        }),
      );
    } catch (_) {
      /* localStorage can be disabled */
    }
  }

  function paintRange(input) {
    const min = Number(input.min) || 0;
    const max = Number(input.max) || 100;
    const value = Number(input.value) || 0;
    const percent = max === min ? 0 : ((value - min) / (max - min)) * 100;
    input.style.setProperty("--fill", `${percent}%`);
  }

  function syncSettingsLabels() {
    dom.stepsValue.textContent = dom.maxSteps.value;
    dom.depthValue.textContent = dom.maxDepth.value;
    paintRange(dom.maxSteps);
    paintRange(dom.maxDepth);
  }

  function applySettings(saved) {
    if (saved) {
      if (typeof saved.model === "string" && saved.model.trim()) {
        dom.modelInput.value = saved.model.trim();
      }
      if (Number.isFinite(Number(saved.maxSteps))) {
        dom.maxSteps.value = String(Math.max(4, Math.min(24, Number(saved.maxSteps))));
      }
      if (Number.isFinite(Number(saved.maxDepth))) {
        dom.maxDepth.value = String(Math.max(0, Math.min(3, Number(saved.maxDepth))));
      }
    }
    syncSettingsLabels();
  }

  function setRunAvailability() {
    if (state.running) {
      dom.runBtn.disabled = true;
      return;
    }
    const configured = Boolean(state.status && state.status.configured);
    dom.runBtn.disabled = !configured;
    dom.runBtn.title = configured
      ? "Run the agent"
      : "Add OPENROUTER_API_KEY to .env and restart the server.";
  }

  async function loadStatus() {
    try {
      const response = await fetch("/api/status", { headers: { Accept: "application/json" } });
      if (!response.ok) throw new Error(`Status request failed (${response.status})`);
      const data = await response.json();
      state.status = data;

      dom.modelList.replaceChildren();
      (data.models || []).forEach((model) => {
        const option = document.createElement("option");
        option.value = model;
        dom.modelList.appendChild(option);
      });

      if (!dom.modelInput.value.trim()) {
        dom.modelInput.value = data.model || "";
      }

      if (data.configured) {
        dom.apiDot.className = "status-dot ok";
        dom.apiStatus.textContent = "OpenRouter connected";
        dom.keyHint.textContent = data.key_hint || "";
        dom.setupBanner.hidden = true;
        dom.runBtn.disabled = false;
      } else {
        dom.apiDot.className = "status-dot error";
        dom.apiStatus.textContent = "API key missing";
        dom.keyHint.textContent = "";
        dom.setupBanner.hidden = false;
        dom.runBtn.disabled = true;
        dom.runBtn.title = "Add OPENROUTER_API_KEY to .env and restart the server.";
      }
    } catch (error) {
      state.status = { configured: false };
      dom.apiDot.className = "status-dot error";
      dom.apiStatus.textContent = "Server unavailable";
      dom.keyHint.textContent = "";
      dom.runBtn.disabled = true;
      dom.setupBanner.hidden = false;
      const heading = dom.setupBanner.querySelector("strong");
      const copy = dom.setupBanner.querySelector("p");
      if (heading) heading.textContent = "Cannot reach the Flask server.";
      if (copy) copy.textContent = "Start app.py, then refresh this page.";
      showToast(error.message || "Could not reach the Flask server.", "error");
    }
    setRunAvailability();
  }

  /* ------------------------------------------------------------------------
     Context and composer
     ------------------------------------------------------------------------ */
  function updateContextMeta() {
    const length = dom.contextInput.value.length;
    dom.contextCount.textContent = `${formatNumber(length)} chars`;
    dom.contextPillText.textContent = `${formatNumber(length)} chars`;
    dom.contextPill.classList.toggle("has-context", length > 0);
    if (length > 1400000) {
      dom.contextCount.style.color = "var(--amber)";
    } else {
      dom.contextCount.style.color = "";
    }
  }

  function autoResizeTask() {
    dom.taskInput.style.height = "auto";
    dom.taskInput.style.height = `${Math.min(dom.taskInput.scrollHeight, 150)}px`;
  }

  function openContextPanel(focus = true) {
    dom.contextPanel.hidden = false;
    dom.toggleContext.setAttribute("aria-expanded", "true");
    dom.toggleContextLabel.textContent = "Hide context";
    if (focus) {
      window.setTimeout(() => dom.contextInput.focus(), 20);
    }
  }

  function closeContextPanel() {
    dom.contextPanel.hidden = true;
    dom.toggleContext.setAttribute("aria-expanded", "false");
    dom.toggleContextLabel.textContent = "Paste context";
  }

  function toggleContextPanel() {
    if (dom.contextPanel.hidden) openContextPanel(true);
    else closeContextPanel();
  }

  function clearContext() {
    dom.contextInput.value = "";
    dom.fileStatus.textContent = "";
    updateContextMeta();
    dom.contextInput.focus();
  }

  async function handleFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;

    let total = dom.contextInput.value.length;
    const blocks = [];
    let skipped = 0;

    for (const file of files) {
      if (file.size > 2_000_000) {
        skipped += 1;
        continue;
      }
      try {
        const text = await file.text();
        const block = `\n\n--- FILE: ${file.name} ---\n\n${text}`;
        if (total + block.length > 1_500_000) {
          skipped += 1;
          continue;
        }
        blocks.push(block);
        total += block.length;
      } catch (_) {
        skipped += 1;
      }
    }

    if (blocks.length) {
      dom.contextInput.value += blocks.join("");
      updateContextMeta();
      openContextPanel(false);
      dom.fileStatus.textContent = `${blocks.length} file${blocks.length === 1 ? "" : "s"} loaded${
        skipped ? ` · ${skipped} skipped` : ""
      }`;
      showToast(`${blocks.length} file${blocks.length === 1 ? "" : "s"} added to context.`);
    } else {
      showToast(
        skipped ? "Those files could not be loaded or would exceed the context limit." : "No files selected.",
        "error",
      );
    }
    dom.fileInput.value = "";
  }

  function chooseExample(button) {
    const task = button.dataset.task || "";
    dom.taskInput.value = task;
    autoResizeTask();
    persistSettings();
    if (button.dataset.needsContext === "true" && !dom.contextInput.value.trim()) {
      openContextPanel(true);
      showToast("Paste the material this question should explore.");
    } else {
      dom.taskInput.focus();
      dom.taskInput.setSelectionRange(task.length, task.length);
    }
  }

  /* ------------------------------------------------------------------------
     Markdown rendering (escaped, dependency-free)
     ------------------------------------------------------------------------ */
  function renderInline(value) {
    let text = escapeHtml(value);
    const codeSpans = [];

    text = text.replace(/`([^`]+)`/g, (_match, code) => {
      codeSpans.push(code);
      return `\u0000${codeSpans.length - 1}\u0000`;
    });

    text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_match, label, url) => {
      const href = escapeHtml(safeUrl(url));
      return `<a href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>`;
    });
    text = text.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    text = text.replace(/__([^_]+)__/g, "<strong>$1</strong>");
    text = text.replace(/(^|[\s(])\*([^*\n]+)\*/g, "$1<em>$2</em>");
    text = text.replace(/~~([^~]+)~~/g, "<del>$1</del>");
    text = text.replace(/\u0000(\d+)\u0000/g, (_match, index) => {
      return `<code>${codeSpans[Number(index)]}</code>`;
    });
    return text;
  }

  function splitTableRow(row) {
    return row
      .trim()
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((cell) => cell.trim());
  }

  function isBlockStart(line) {
    return /^\s*(#{1,4}\s|```|>|[-*+]\s+|\d+[.)]\s+|---+\s*$|\*\*\*+\s*$|___+\s*$)/.test(line);
  }

  function renderMarkdown(markdown) {
    const lines = String(markdown ?? "").replace(/\r\n/g, "\n").split("\n");
    const output = [];
    let index = 0;

    while (index < lines.length) {
      const line = lines[index];

      if (!line.trim()) {
        index += 1;
        continue;
      }

      if (/^```/.test(line.trim())) {
        const language = line.trim().slice(3).trim().replace(/[^a-zA-Z0-9_-]/g, "");
        index += 1;
        const code = [];
        while (index < lines.length && !/^```/.test(lines[index].trim())) {
          code.push(lines[index]);
          index += 1;
        }
        if (index < lines.length) index += 1;
        output.push(
          `<pre><code${language ? ` class="language-${language}"` : ""}>${escapeHtml(
            code.join("\n"),
          )}</code></pre>`,
        );
        continue;
      }

      if (/^\s*(---+|\*\*\*+|___+)\s*$/.test(line)) {
        output.push("<hr>");
        index += 1;
        continue;
      }

      const heading = line.match(/^(#{1,4})\s+(.+)$/);
      if (heading) {
        const level = heading[1].length;
        output.push(`<h${level}>${renderInline(heading[2].trim())}</h${level}>`);
        index += 1;
        continue;
      }

      if (/^\s*>\s?/.test(line)) {
        const quote = [];
        while (index < lines.length && /^\s*>\s?/.test(lines[index])) {
          quote.push(lines[index].replace(/^\s*>\s?/, ""));
          index += 1;
        }
        output.push(`<blockquote>${renderMarkdown(quote.join("\n"))}</blockquote>`);
        continue;
      }

      if (/^\s*[-*+]\s+/.test(line)) {
        const items = [];
        while (index < lines.length && /^\s*[-*+]\s+/.test(lines[index])) {
          let item = lines[index].replace(/^\s*[-*+]\s+/, "");
          index += 1;
          while (
            index < lines.length &&
            lines[index].trim() &&
            !/^\s*[-*+]\s+/.test(lines[index]) &&
            !isBlockStart(lines[index])
          ) {
            item += ` ${lines[index].trim()}`;
            index += 1;
          }
          items.push(item);
        }
        output.push(`<ul>${items.map((item) => `<li>${renderInline(item)}</li>`).join("")}</ul>`);
        continue;
      }

      if (/^\s*\d+[.)]\s+/.test(line)) {
        const items = [];
        while (index < lines.length && /^\s*\d+[.)]\s+/.test(lines[index])) {
          let item = lines[index].replace(/^\s*\d+[.)]\s+/, "");
          index += 1;
          while (
            index < lines.length &&
            lines[index].trim() &&
            !/^\s*\d+[.)]\s+/.test(lines[index]) &&
            !isBlockStart(lines[index])
          ) {
            item += ` ${lines[index].trim()}`;
            index += 1;
          }
          items.push(item);
        }
        output.push(`<ol>${items.map((item) => `<li>${renderInline(item)}</li>`).join("")}</ol>`);
        continue;
      }

      if (
        line.includes("|") &&
        index + 1 < lines.length &&
        /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(lines[index + 1])
      ) {
        const headers = splitTableRow(line);
        index += 2;
        const rows = [];
        while (index < lines.length && lines[index].includes("|") && lines[index].trim()) {
          rows.push(splitTableRow(lines[index]));
          index += 1;
        }
        const head = headers
          .map((cell) => `<th>${renderInline(cell)}</th>`)
          .join("");
        const body = rows
          .map(
            (row) =>
              `<tr>${headers
                .map((_header, cellIndex) => `<td>${renderInline(row[cellIndex] || "")}</td>`)
                .join("")}</tr>`,
          )
          .join("");
        output.push(`<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`);
        continue;
      }

      const paragraph = [line];
      index += 1;
      while (
        index < lines.length &&
        lines[index].trim() &&
        !isBlockStart(lines[index]) &&
        !(
          lines[index].includes("|") &&
          index + 1 < lines.length &&
          /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(lines[index + 1])
        )
      ) {
        paragraph.push(lines[index]);
        index += 1;
      }
      output.push(`<p>${paragraph.map((part) => renderInline(part)).join("<br>")}</p>`);
    }

    return output.join("\n");
  }

  /* ------------------------------------------------------------------------
     Trace rendering
     ------------------------------------------------------------------------ */
  function containerForDepth(depth) {
    if (!depth) return dom.trace;
    for (let level = depth; level >= 1; level -= 1) {
      const sub = state.subagentByDepth.get(level);
      if (sub) return sub.body;
    }
    return dom.trace;
  }

  function depthClass(depth) {
    return depth > 0 ? ` depth-${Math.min(depth, 3)}` : "";
  }

  function setStepStatus(card, status, label) {
    const node = card.querySelector(".step-status");
    if (!node) return;
    node.className = `step-status ${status || ""}`.trim();
    node.replaceChildren();
    if (status === "running") {
      node.appendChild(el("span", "mini-orb"));
    }
    node.appendChild(document.createTextNode(label));
  }

  function addCodeCard(event) {
    const card = el("article", `trace-card has-body${depthClass(event.depth)}`);
    const head = el("div", "trace-head");
    head.appendChild(el("span", "step-badge", String(event.step).padStart(2, "0")));
    head.appendChild(el("span", "step-kind", "REPL / Python"));
    const metaParts = [];
    if (event.depth) metaParts.push(`depth ${event.depth}`);
    metaParts.push(`${formatNumber(String(event.code || "").length)} chars`);
    head.appendChild(el("span", "step-meta", metaParts.join(" · ")));
    const status = el("span", "step-status running");
    status.appendChild(el("span", "mini-orb"));
    status.appendChild(document.createTextNode("running"));
    head.appendChild(status);
    card.appendChild(head);

    const pre = el("pre", "code-block");
    pre.appendChild(el("span", "code-label", "input"));
    const code = document.createElement("code");
    code.textContent = event.code || "";
    pre.appendChild(code);
    card.appendChild(pre);

    containerForDepth(event.depth).appendChild(card);
    state.codeCards.set(`${event.depth}:${event.step}`, card);
  }

  function updateObservation(event) {
    const card = state.codeCards.get(`${event.depth}:${event.step}`);
    if (!card) {
      addNotice("warn", `Observation received for step ${event.step}, but its code card was not found.`);
      return;
    }
    card.querySelector(".output-block")?.remove();
    const hasError = Boolean(event.error);
    const block = el("div", `output-block${hasError ? " error" : ""}`);
    const head = el("div", "output-head");
    head.appendChild(
      el(
        "span",
        "",
        hasError
          ? `error · ${formatDuration(event.duration_ms || 0)}`
          : `observation · ${formatDuration(event.duration_ms || 0)}`,
      ),
    );
    const copy = el("button", "copy-mini", "copy");
    copy.type = "button";
    copy.addEventListener("click", () => copyText(event.error || event.output || "", "Observation copied"));
    head.appendChild(copy);
    block.appendChild(head);

    const pre = document.createElement("pre");
    pre.textContent = event.error || event.output || "(no output)";
    block.appendChild(pre);
    card.appendChild(block);
    setStepStatus(card, hasError ? "error" : "ok", hasError ? "error" : "complete");
  }

  function addSubcallCard(event) {
    const card = el("article", `trace-card subcall-card${depthClass(event.depth)}`);
    const head = el("div", "trace-head");
    head.appendChild(el("span", "step-badge", "LLM"));
    head.appendChild(el("span", "step-kind", event.kind === "rlm" ? "Recursive sub-agent" : "Sub-LLM call"));
    head.appendChild(el("span", "step-meta", `${formatNumber(event.context_chars)} chars`));
    const status = el("span", "step-status running");
    status.appendChild(el("span", "mini-orb"));
    status.appendChild(document.createTextNode("waiting"));
    head.appendChild(status);
    card.appendChild(head);

    const prompt = el("div", "subcall-prompt");
    prompt.textContent = event.prompt ? `“${event.prompt}”` : "Focused sub-query";
    card.appendChild(prompt);

    if (event.note) {
      card.appendChild(el("div", "subcall-answer", event.note));
    }

    const answer = el("div", "subcall-answer");
    answer.hidden = true;
    const label = el("strong", "", "response");
    const body = el("span", "", "");
    answer.append(label, body);
    card.appendChild(answer);

    containerForDepth(event.depth).appendChild(card);
    const stack = state.subcalls.get(event.depth) || [];
    stack.push({ card, answer, body });
    state.subcalls.set(event.depth, stack);
  }

  function finishSubcall(event) {
    const stack = state.subcalls.get(event.depth) || [];
    const pending = stack.pop();
    if (!pending) return;
    pending.answer.hidden = false;
    if (event.error) {
      pending.body.textContent = event.error;
      pending.card.classList.add("has-error");
      setStepStatus(pending.card, "error", "failed");
    } else {
      pending.body.textContent = event.answer_preview || "(empty response)";
      setStepStatus(
        pending.card,
        "ok",
        `${formatDuration(event.duration_ms || 0)}${event.tokens ? ` · ${formatTokens(event.tokens)} tok` : ""}`,
      );
    }
    state.subcalls.set(event.depth, stack);
  }

  function addSubagent(event) {
    const card = el("article", `trace-card subagent${depthClass(event.depth)}`);
    const head = el("div", "subagent-head");
    head.appendChild(el("span", "subagent-icon", "↳"));
    const titleWrap = el("div", "");
    titleWrap.appendChild(el("div", "subagent-title", `Sub-agent · depth ${event.depth}`));
    titleWrap.appendChild(el("div", "subagent-task", clipText(event.task, 240)));
    head.appendChild(titleWrap);
    head.appendChild(el("span", "subagent-meta", `${formatNumber(event.context_chars)} chars · running`));
    card.appendChild(head);

    const body = el("div", "subagent-body");
    card.appendChild(body);

    containerForDepth(event.depth - 1).appendChild(card);
    state.subagentByDepth.set(event.depth, { card, body });
  }

  function finishSubagent(event) {
    const sub = state.subagentByDepth.get(event.depth);
    if (!sub) return;
    const meta = sub.card.querySelector(".subagent-meta");
    if (meta) meta.textContent = `${meta.textContent.replace(/ · running$/, "")} · complete`;
    state.subagentByDepth.delete(event.depth);
  }

  function failSubagent(event) {
    const sub = state.subagentByDepth.get(event.depth);
    if (sub) {
      const meta = sub.card.querySelector(".subagent-meta");
      if (meta) meta.textContent = `${meta.textContent.replace(/ · running$/, "")} · failed`;
      addNotice("error", event.message, sub.body);
    }
    state.subagentByDepth.delete(event.depth);
  }

  function addNotice(kind, message, container = dom.trace, detail = "") {
    const card = el("div", `notice-card ${kind}`);
    card.appendChild(el("span", "notice-icon", kind === "error" ? "!" : kind === "warn" ? "!" : "i"));
    const body = el("div", "notice-text");
    body.appendChild(document.createTextNode(message));
    if (detail) {
      const details = document.createElement("details");
      const summary = document.createElement("summary");
      summary.textContent = "Show raw output";
      const pre = document.createElement("pre");
      pre.textContent = detail;
      details.append(summary, pre);
      body.appendChild(details);
    }
    card.appendChild(body);
    container.appendChild(card);
    return card;
  }

  function setActivity(visible, text) {
    dom.activity.hidden = !visible;
    if (visible && text) dom.activityText.textContent = text;
  }

  function handleFinal(event) {
    if (event.depth > 0) {
      const sub = state.subagentByDepth.get(event.depth);
      if (!sub) return;
      const box = el("div", "subagent-final");
      box.appendChild(el("span", "subagent-final-label", `final · ${event.steps} steps`));
      const markdown = el("div", "markdown");
      markdown.innerHTML = renderMarkdown(event.answer);
      box.appendChild(markdown);
      sub.body.appendChild(box);
      const meta = sub.card.querySelector(".subagent-meta");
      if (meta) meta.textContent = `${meta.textContent.replace(/ · running$/, "")} · final`;
      return;
    }

    state.finalAnswer = event.answer || "";
    state.completed = true;
    dom.finalBody.innerHTML = renderMarkdown(state.finalAnswer);
    dom.finalCard.hidden = false;
    const usage = event.usage || state.usage;
    dom.finalSub.textContent = `${event.steps || 0} steps${
      usage.total_tokens ? ` · ${formatTokens(usage.total_tokens)} tokens` : ""
    }`;
    dom.finalMeta.replaceChildren();
    const metaItems = [
      `${formatNumber(usage.calls || 0)} model calls`,
      `${formatTokens(usage.total_tokens || 0)} tokens`,
      formatCost(usage.cost || 0),
      state.runId ? `run ${state.runId}` : "",
      event.fallback ? "partial synthesis" : "completed",
    ].filter(Boolean);
    metaItems.forEach((item) => dom.finalMeta.appendChild(el("span", "", item)));
    dom.copyAnswer.disabled = false;
    dom.downloadAnswer.disabled = false;
    dom.exportBtn.disabled = false;
    setActivity(false);
    if (state.autoFollow) {
      const areaTop = dom.scrollArea.getBoundingClientRect().top;
      const cardTop = dom.finalCard.getBoundingClientRect().top;
      const finalTop = dom.scrollArea.scrollTop + cardTop - areaTop;
      const maxScroll = dom.scrollArea.scrollHeight - dom.scrollArea.clientHeight;
      // If the answer fits, bottom-align it so it is fully visible. If it is
      // taller than the viewport, show the beginning instead.
      const target =
        dom.finalCard.offsetHeight < dom.scrollArea.clientHeight
          ? maxScroll
          : Math.min(finalTop - 14, maxScroll);
      dom.scrollArea.scrollTop = Math.max(0, target);
    }
    state.autoFollow = false;
    if (event.fallback) {
      addNotice("warn", "The step or call budget ran out, so this answer was synthesized from the trace.");
    }
  }

  function updateUsage(usage) {
    state.usage = {
      calls: Number(usage.calls) || 0,
      total_tokens: Number(usage.total_tokens) || 0,
      cost: Number(usage.cost) || 0,
    };
    dom.statCalls.textContent = formatNumber(state.usage.calls);
    dom.statTokens.textContent = formatTokens(state.usage.total_tokens);
    dom.statCost.textContent = formatCost(state.usage.cost);
  }

  function startTimer() {
    stopTimer();
    state.startedAt = Date.now();
    dom.statTime.textContent = "0s";
    state.timer = window.setInterval(() => {
      dom.statTime.textContent = formatDuration(Date.now() - state.startedAt);
    }, 1000);
  }

  function stopTimer() {
    if (state.timer) {
      window.clearInterval(state.timer);
      state.timer = null;
    }
  }

  function updateElapsedFinal() {
    if (state.startedAt) {
      dom.statTime.textContent = formatDuration(Date.now() - state.startedAt);
    }
  }

  function nearBottom() {
    const area = dom.scrollArea;
    return area.scrollHeight - area.scrollTop - area.clientHeight < 170;
  }

  function followScroll() {
    if (!state.autoFollow) return;
    state.programmaticScroll = true;
    dom.scrollArea.scrollTop = dom.scrollArea.scrollHeight;
    window.requestAnimationFrame(() => {
      state.programmaticScroll = false;
    });
  }

  /* ------------------------------------------------------------------------
     Run lifecycle
     ------------------------------------------------------------------------ */
  function resetStats() {
    state.usage = { calls: 0, total_tokens: 0, cost: 0 };
    updateUsage(state.usage);
    dom.statTime.textContent = "0s";
  }

  function resetRunView(task, context) {
    state.events = [];
    state.codeCards.clear();
    state.subcalls.clear();
    state.subagentByDepth.clear();
    state.finalAnswer = "";
    state.completed = false;
    state.hadError = false;
    state.stopped = false;
    state.autoFollow = true;
    state.lastTask = task;
    state.lastContext = context;
    state.runId = null;

    dom.hero.hidden = true;
    dom.runView.hidden = false;
    dom.trace.replaceChildren();
    dom.activity.hidden = true;
    dom.finalCard.hidden = true;
    dom.traceEnd.hidden = true;
    dom.finalBody.replaceChildren();
    dom.finalMeta.replaceChildren();
    dom.finalSub.textContent = "";
    dom.exportBtn.disabled = true;
    dom.copyAnswer.disabled = true;
    dom.downloadAnswer.disabled = true;
    dom.taskText.textContent = task;
    dom.taskTime.textContent = new Date().toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });

    if (context) {
      dom.contextDetails.hidden = false;
      dom.contextSummary.textContent = `Context · ${formatNumber(context.length)} chars`;
      dom.contextPreview.textContent =
        context.slice(0, 6000) + (context.length > 6000 ? "\n\n… [preview truncated]" : "");
    } else {
      dom.contextDetails.hidden = true;
      dom.contextPreview.textContent = "";
    }

    resetStats();
    dom.runLabel.textContent = "Preparing run…";
    dom.scrollArea.scrollTop = 0;
    window.setTimeout(() => {
      dom.scrollArea.scrollTop = dom.scrollArea.scrollHeight;
      state.autoFollow = true;
    }, 80);
  }

  function setRunning(running) {
    state.running = running;
    dom.runSpinner.hidden = !running;
    dom.runBtnLabel.textContent = running ? "Running" : "Run agent";
    dom.stopBtn.hidden = !running;
    dom.stopBtn.disabled = false;
    dom.runBtn.disabled = running || !(state.status && state.status.configured);
    dom.taskInput.disabled = running;
    dom.contextInput.disabled = running;
    dom.attachBtn.disabled = running;
    dom.toggleContext.disabled = running;
    dom.modelInput.disabled = running;
    dom.maxSteps.disabled = running;
    dom.maxDepth.disabled = running;
  }

  function finishRun(serial, options = {}) {
    if (serial !== state.runSerial) return;
    if (!state.running) return;
    state.running = false;
    stopTimer();
    updateElapsedFinal();
    setRunning(false);
    state.controller = null;
    setActivity(false);
    if (state.events.length) dom.exportBtn.disabled = false;
    dom.stopBtn.hidden = true;

    const cancelled = Boolean(options.cancelled);
    const failed = Boolean(options.failed);
    if (!state.finalAnswer && !cancelled && !failed && !state.hadError) {
      addNotice("warn", "The stream ended before the agent produced a final answer.");
    }

    dom.traceEnd.hidden = false;
    const label = dom.traceEnd.querySelector("p");
    if (label) {
      label.textContent = cancelled
        ? "Run stopped"
        : failed || state.hadError
          ? "Run ended with errors"
          : "Run complete";
    }
  }

  function newRun() {
    if (state.running) {
      state.runSerial += 1;
      if (state.controller) state.controller.abort();
      state.running = false;
      stopTimer();
      setRunning(false);
    }
    state.runSerial += 1;
    state.controller = null;
    state.events = [];
    state.finalAnswer = "";
    state.completed = false;
    state.hadError = false;
    state.stopped = false;
    state.codeCards.clear();
    state.subcalls.clear();
    state.subagentByDepth.clear();
    state.lastTask = "";
    state.lastContext = "";
    state.runId = null;
    state.startedAt = 0;
    state.autoFollow = true;

    dom.hero.hidden = false;
    dom.runView.hidden = true;
    dom.trace.replaceChildren();
    dom.finalCard.hidden = true;
    dom.traceEnd.hidden = true;
    dom.activity.hidden = true;
    dom.runLabel.textContent = "New run";
    dom.exportBtn.disabled = true;
    dom.copyAnswer.disabled = true;
    dom.downloadAnswer.disabled = true;
    dom.taskInput.disabled = false;
    dom.contextInput.disabled = false;
    dom.attachBtn.disabled = false;
    dom.toggleContext.disabled = false;
    dom.modelInput.disabled = false;
    dom.maxSteps.disabled = false;
    dom.maxDepth.disabled = false;
    dom.taskInput.value = "";
    dom.contextInput.value = "";
    dom.fileStatus.textContent = "";
    autoResizeTask();
    updateContextMeta();
    resetStats();
    setRunAvailability();
    closeSidebar();
    dom.scrollArea.scrollTop = 0;
    dom.taskInput.focus();
  }

  async function startRun(event) {
    event.preventDefault();
    if (state.running) return;

    const task = dom.taskInput.value.trim();
    const context = dom.contextInput.value;
    if (!task) {
      showToast("Write a task for the agent first.", "error");
      dom.taskInput.focus();
      return;
    }
    if (context.length > 1_500_000) {
      showToast("Context exceeds the 1.5M character limit.", "error");
      return;
    }
    if (!state.status || !state.status.configured) {
      showToast("Add OPENROUTER_API_KEY to .env and restart the server.", "error");
      return;
    }

    state.runSerial += 1;
    const serial = state.runSerial;
    state.controller = new AbortController();
    state.runId = null;
    resetRunView(task, context);
    closeContextPanel();
    setRunning(true);
    startTimer();
    setActivity(true, "Sending task to the agent");
    closeSidebar();

    const payload = {
      task,
      context,
      model: dom.modelInput.value.trim() || (state.status && state.status.model) || "",
      max_steps: Number(dom.maxSteps.value),
      max_depth: Number(dom.maxDepth.value),
    };

    try {
      const response = await fetch("/api/run", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        body: JSON.stringify(payload),
        signal: state.controller.signal,
      });

      if (!response.ok) {
        let message = `Request failed (${response.status})`;
        try {
          const data = await response.json();
          if (data && data.error) message = data.error;
        } catch (_) {
          /* keep the status message */
        }
        throw new Error(message);
      }

      if (response.body) {
        await consumeStream(response.body, serial);
      } else {
        const text = await response.text();
        processSseText(text, serial);
      }

      if (serial === state.runSerial && state.running) {
        finishRun(serial, { failed: state.hadError });
      }
    } catch (error) {
      if (serial !== state.runSerial) return;
      if (error && error.name === "AbortError") {
        state.stopped = true;
        addNotice("warn", "Run stopped. The server discards any in-flight request.");
        finishRun(serial, { cancelled: true });
        showToast("Run stopped.");
        return;
      }
      state.hadError = true;
      addNotice("error", error.message || "The run failed.");
      showToast(error.message || "The run failed.", "error");
      setActivity(false);
      finishRun(serial, { failed: true });
    }
  }

  async function consumeStream(stream, serial) {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { value, done } = await reader.read();
      if (serial !== state.runSerial) {
        try {
          await reader.cancel();
        } catch (_) {
          /* ignore */
        }
        return;
      }
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      buffer = processSseBuffer(buffer, serial);
    }
    buffer += decoder.decode();
    processSseBuffer(buffer, serial, true);
  }

  function processSseText(text, serial) {
    processSseBuffer(String(text || "").replace(/\r\n/g, "\n"), serial, true);
  }

  function processSseBuffer(buffer, serial, flush = false) {
    const normalized = buffer.replace(/\r\n/g, "\n");
    const blocks = normalized.split("\n\n");
    const remainder = flush ? "" : blocks.pop() || "";

    for (const block of blocks) {
      if (serial !== state.runSerial) return "";
      if (!block.trim() || block.trim().startsWith(":")) continue;
      const data = block
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n");
      if (!data) continue;
      try {
        const event = JSON.parse(data);
        handleEvent(event, serial);
      } catch (error) {
        console.warn("Could not parse SSE event", error);
      }
    }
    return remainder;
  }

  function handleEvent(event, serial) {
    if (serial !== state.runSerial) return;
    state.events.push(event);
    if (event.usage) updateUsage(event.usage);

    switch (event.type) {
      case "run_start":
        state.runId = event.run_id;
        dom.runLabel.textContent = `Run · ${event.run_id}`;
        setActivity(true, "Agent is inspecting the environment");
        break;
      case "step_start":
        setActivity(true, `Step ${event.step} · choosing a move`);
        break;
      case "model_start":
        setActivity(true, `Step ${event.step} · model is reasoning`);
        break;
      case "model_end":
        setActivity(true, `Step ${event.step} · preparing an action`);
        break;
      case "python":
        addCodeCard(event);
        setActivity(true, `Step ${event.step} · running REPL code`);
        break;
      case "observation":
        updateObservation(event);
        setActivity(true, event.error ? "REPL error · adapting" : "Observation received · reasoning");
        break;
      case "parse_error":
        addNotice("warn", event.message || "The model returned an invalid action.", dom.trace, event.raw || "");
        setActivity(true, "Correcting the action format");
        break;
      case "subcall_start":
        addSubcallCard(event);
        setActivity(true, "Delegating to a sub-LLM");
        break;
      case "subcall_end":
        finishSubcall(event);
        setActivity(true, "Sub-LLM returned · reasoning");
        break;
      case "subagent_start":
        addSubagent(event);
        setActivity(true, `Sub-agent · depth ${event.depth} · exploring`);
        break;
      case "subagent_end":
        finishSubagent(event);
        setActivity(true, "Sub-agent returned · reasoning");
        break;
      case "subagent_error":
        failSubagent(event);
        setActivity(true, "Sub-agent failed · adapting");
        break;
      case "depth_limit":
        addNotice("warn", event.message || "Recursion depth limit reached.", containerForDepth(event.depth));
        break;
      case "limit":
        addNotice("warn", event.message || "Step limit reached.");
        break;
      case "final":
        handleFinal(event);
        break;
      case "cancelled":
        state.stopped = true;
        addNotice("warn", event.message || "Run stopped.");
        break;
      case "error":
        state.hadError = true;
        addNotice("error", event.message || "The agent reported an error.");
        showToast(event.message || "The agent reported an error.", "error");
        setActivity(false);
        break;
      case "done":
        if (event.usage) updateUsage(event.usage);
        finishRun(serial, {
          cancelled: Boolean(event.cancelled) || state.stopped,
          failed: state.hadError,
        });
        break;
      default:
        break;
    }

    followScroll();
  }

  /* ------------------------------------------------------------------------
     Export
     ------------------------------------------------------------------------ */
  function fence(code, language = "") {
    const text = String(code ?? "");
    const ticks = text.includes("```") ? "````" : "```";
    return `${ticks}${language}\n${text}\n${ticks}`;
  }

  function buildTraceMarkdown() {
    const lines = [];
    lines.push("# RLM Studio run", "");
    lines.push(`**Task:** ${state.lastTask}`, "");
    lines.push(`**Context:** ${formatNumber(state.lastContext.length)} chars`);
    lines.push(`**Model:** ${dom.modelInput.value.trim() || "unknown"}`);
    lines.push(`**Run:** ${state.runId || "unknown"}`);
    lines.push(`**Tokens:** ${formatTokens(state.usage.total_tokens)}`);
    lines.push(`**Cost:** ${formatCost(state.usage.cost)}`, "");
    lines.push("## Trace", "");

    for (const event of state.events) {
      if (event.type === "python") {
        lines.push(`### Step ${event.step}${event.depth ? ` · depth ${event.depth}` : ""} — REPL`, "");
        lines.push(fence(event.code, "python"), "");
      } else if (event.type === "observation") {
        if (event.error) {
          lines.push("**Error:**", "", fence(event.error, "text"), "");
        } else if (event.output) {
          lines.push("**Observation:**", "", fence(event.output, "text"), "");
        }
      } else if (event.type === "subcall_start") {
        lines.push(`### Sub-LLM call${event.depth ? ` · depth ${event.depth}` : ""}`, "");
        lines.push(`> ${event.prompt || ""}`, "");
      } else if (event.type === "subcall_end" && !event.error) {
        lines.push(fence(event.answer_preview || "", "text"), "");
      } else if (event.type === "subagent_start") {
        lines.push(`### Sub-agent · depth ${event.depth}`, "", `Task: ${event.task}`, "");
      } else if (event.type === "parse_error" || event.type === "error" || event.type === "limit") {
        lines.push(`> ${event.message || event.type}`, "");
      } else if (event.type === "final" && event.depth === 0) {
        lines.push("## Final answer", "", event.answer || "", "");
      }
    }
    return lines.join("\n");
  }

  function download(filename, content) {
    const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function exportTrace() {
    if (!state.events.length) {
      showToast("Run the agent before exporting a trace.", "error");
      return;
    }
    const id = state.runId || "draft";
    download(`rlm-trace-${id}.md`, buildTraceMarkdown());
    showToast("Trace downloaded.");
  }

  function downloadAnswer() {
    if (!state.finalAnswer) return;
    const content = `# RLM answer\n\n**Task:** ${state.lastTask}\n\n${state.finalAnswer}\n`;
    download(`rlm-answer-${state.runId || "run"}.md`, content);
  }

  /* ------------------------------------------------------------------------
     Sidebar
     ------------------------------------------------------------------------ */
  function openSidebar() {
    dom.sidebar.classList.add("open");
    dom.backdrop.hidden = false;
    dom.sidebarToggle.setAttribute("aria-expanded", "true");
  }

  function closeSidebar() {
    dom.sidebar.classList.remove("open");
    dom.backdrop.hidden = true;
    dom.sidebarToggle.setAttribute("aria-expanded", "false");
  }

  /* ------------------------------------------------------------------------
     Events
     ------------------------------------------------------------------------ */
  function bindEvents() {
    dom.runForm.addEventListener("submit", startRun);
    dom.taskInput.addEventListener("input", autoResizeTask);

    dom.contextInput.addEventListener("input", updateContextMeta);
    dom.toggleContext.addEventListener("click", toggleContextPanel);
    dom.clearContext.addEventListener("click", clearContext);
    dom.attachBtn.addEventListener("click", () => dom.fileInput.click());
    dom.fileInput.addEventListener("change", () => handleFiles(dom.fileInput.files));

    $$(".prompt-card").forEach((button) => {
      button.addEventListener("click", () => chooseExample(button));
    });

    dom.modelInput.addEventListener("input", persistSettings);
    dom.maxSteps.addEventListener("input", () => {
      syncSettingsLabels();
      persistSettings();
    });
    dom.maxDepth.addEventListener("input", () => {
      syncSettingsLabels();
      persistSettings();
    });

    dom.newRunBtn.addEventListener("click", newRun);
    dom.exportBtn.addEventListener("click", exportTrace);
    dom.copyAnswer.addEventListener("click", () => copyText(state.finalAnswer, "Answer copied"));
    dom.downloadAnswer.addEventListener("click", downloadAnswer);

    dom.stopBtn.addEventListener("click", () => {
      if (!state.controller || !state.running) return;
      dom.stopBtn.hidden = true;
      dom.runBtnLabel.textContent = "Stopping…";
      dom.stopBtn.disabled = true;
      state.stopped = true;
      state.controller.abort();
      showToast("Stopping the run…");
    });

    dom.sidebarToggle.addEventListener("click", openSidebar);
    dom.sidebarClose.addEventListener("click", closeSidebar);
    dom.backdrop.addEventListener("click", closeSidebar);

    dom.scrollArea.addEventListener("scroll", () => {
      if (!state.programmaticScroll) {
        state.autoFollow = nearBottom();
      }
    });

    const composer = dom.runForm;
    ["dragenter", "dragover"].forEach((name) => {
      composer.addEventListener(name, (event) => {
        event.preventDefault();
        composer.classList.add("dragging");
      });
    });
    ["dragleave", "drop"].forEach((name) => {
      composer.addEventListener(name, (event) => {
        event.preventDefault();
        composer.classList.remove("dragging");
      });
    });
    composer.addEventListener("drop", (event) => {
      if (event.dataTransfer && event.dataTransfer.files.length) {
        handleFiles(event.dataTransfer.files);
      }
    });

    document.addEventListener("keydown", (event) => {
      const modifier = event.metaKey || event.ctrlKey;
      if (modifier && event.key === "Enter") {
        event.preventDefault();
        if (!state.running) dom.runForm.requestSubmit();
      }
      if (modifier && event.key.toLowerCase() === "k") {
        event.preventDefault();
        newRun();
      }
      if (event.key === "Escape") {
        closeSidebar();
      }
    });

    window.addEventListener("resize", () => {
      if (window.innerWidth > 900) closeSidebar();
    });

    dom.modelInput.addEventListener("blur", () => {
      if (!dom.modelInput.value.trim() && state.status) {
        dom.modelInput.value = state.status.model || "";
      }
      persistSettings();
    });
  }

  function init() {
    const saved = readSavedSettings();
    applySettings(saved);
    bindEvents();
    updateContextMeta();
    autoResizeTask();
    loadStatus();
  }

  init();
})();
