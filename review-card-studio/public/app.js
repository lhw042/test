const API_SETTINGS_KEY = "review-card-api-settings-v1";
const INBOX_SETTINGS_KEY = "review-card-inbox-settings-v1";
const CAPTURE_SETTINGS_KEY = "review-card-capture-settings-v1";
const DEFAULT_IMAGE_STYLE = "甜美少女风记忆贴纸卡：浅粉色、奶油白、薄荷绿点缀，圆润可爱的小漫画插画，柔和光感，贴纸感构图，一个可爱的学习少女角色和考点意象一起出现，画面温柔、清爽、适合考前复习。";

const state = {
  cards: [],
  currentIndex: 0,
  reviewPageIndex: 0,
  imageDataUrl: "",
  questionType: "",
  revealing: false,
  apiSettings: {
    baseUrl: "https://apinebula.com/v1",
    textApiKey: "",
    imageApiKey: "",
    textModel: "gpt-5.5",
    imageModel: "gpt-image-2",
    imageStyle: DEFAULT_IMAGE_STYLE,
    generateImage: true
  },
  inboxPath: "",
  captureSettings: {
    autoOcrAfterCapture: true
  },
  envSettings: {
    hasEnvKey: false,
    hasTextKey: false,
    hasImageKey: false,
    textModel: "gpt-5.5",
    imageModel: "gpt-image-2",
    imageStyle: DEFAULT_IMAGE_STYLE,
    generateImage: true,
    baseUrl: "https://apinebula.com/v1",
    webMode: false
  }
};

const elements = {
  apiStatus: document.querySelector("#apiStatus"),
  openSettingsButton: document.querySelector("#openSettingsButton"),
  openCaptureSettingsButton: document.querySelector("#openCaptureSettingsButton"),
  settingsModal: document.querySelector("#settingsModal"),
  closeSettingsButton: document.querySelector("#closeSettingsButton"),
  saveSettingsButton: document.querySelector("#saveSettingsButton"),
  clearSettingsButton: document.querySelector("#clearSettingsButton"),
  testSettingsButton: document.querySelector("#testSettingsButton"),
  testSettingsResult: document.querySelector("#testSettingsResult"),
  apiBaseUrlInput: document.querySelector("#apiBaseUrlInput"),
  textApiKeyInput: document.querySelector("#textApiKeyInput"),
  imageApiKeyInput: document.querySelector("#imageApiKeyInput"),
  textModelInput: document.querySelector("#textModelInput"),
  imageModelInput: document.querySelector("#imageModelInput"),
  imageStyleInput: document.querySelector("#imageStyleInput"),
  generateImageInput: document.querySelector("#generateImageInput"),
  captureSettingsModal: document.querySelector("#captureSettingsModal"),
  closeCaptureSettingsButton: document.querySelector("#closeCaptureSettingsButton"),
  saveCaptureSettingsButton: document.querySelector("#saveCaptureSettingsButton"),
  startCaptureFromSettingsButton: document.querySelector("#startCaptureFromSettingsButton"),
  autoOcrAfterCaptureInput: document.querySelector("#autoOcrAfterCaptureInput"),
  imageInput: document.querySelector("#imageInput"),
  previewImage: document.querySelector("#previewImage"),
  dropText: document.querySelector("#dropText"),
  dropzone: document.querySelector("#dropzone"),
  answerInput: document.querySelector("#answerInput"),
  questionText: document.querySelector("#questionText"),
  manualHint: document.querySelector("#manualHint"),
  captureButton: document.querySelector("#captureButton"),
  ocrButton: document.querySelector("#ocrButton"),
  generateButton: document.querySelector("#generateButton"),
  resetFormButton: document.querySelector("#resetFormButton"),
  workStatus: document.querySelector("#workStatus"),
  autoImportPanel: document.querySelector(".auto-import-panel"),
  autoImportState: document.querySelector("#autoImportState"),
  autoImportPath: document.querySelector("#autoImportPath"),
  autoImportMessage: document.querySelector("#autoImportMessage"),
  inboxPathInput: document.querySelector("#inboxPathInput"),
  rescanInboxButton: document.querySelector("#rescanInboxButton"),
  tabs: document.querySelectorAll("[data-view]"),
  panels: document.querySelectorAll("[data-panel]"),
  prevButton: document.querySelector("#prevButton"),
  nextButton: document.querySelector("#nextButton"),
  cardCounter: document.querySelector("#cardCounter"),
  reviewPlan: document.querySelector("#reviewPlan"),
  studyCard: document.querySelector("#studyCard"),
  emptyState: document.querySelector("#emptyState"),
  emptyTitle: document.querySelector("#emptyTitle"),
  emptyDescription: document.querySelector("#emptyDescription"),
  cardImage: document.querySelector("#cardImage"),
  layerPanels: document.querySelectorAll("[data-layer-panel]"),
  originalQuestionText: document.querySelector("#originalQuestionText"),
  recallPrompt: document.querySelector("#recallPrompt"),
  answerSheet: document.querySelector("#answerSheet"),
  reviewAnswer: document.querySelector("#reviewAnswer"),
  reviewSentence: document.querySelector("#reviewSentence"),
  pagePrevButton: document.querySelector("#pagePrevButton"),
  pageNextButton: document.querySelector("#pageNextButton"),
  pageCounter: document.querySelector("#pageCounter"),
  pageLabel: document.querySelector("#pageLabel"),
  reviewPageCard: document.querySelector("#reviewPageCard"),
  pageEyebrow: document.querySelector("#pageEyebrow"),
  pageTitle: document.querySelector("#pageTitle"),
  pageBody: document.querySelector("#pageBody"),
  pageChips: document.querySelector("#pageChips"),
  revealButton: document.querySelector("#revealButton"),
  wrongButton: document.querySelector("#wrongButton"),
  correctButton: document.querySelector("#correctButton"),
  libraryGrid: document.querySelector("#libraryGrid")
};

function bootIcons() {
  if (window.lucide) window.lucide.createIcons();
}

function cleanText(value, fallback = "") {
  const cleaned = String(value ?? "").replace(/\s+/g, " ").trim();
  return cleaned || fallback;
}

function setStatus(message, busy = false) {
  elements.workStatus.textContent = message;
  [elements.captureButton, elements.ocrButton, elements.generateButton].forEach(button => {
    if (button) button.disabled = busy;
  });
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: { "content-type": "application/json", ...(options.headers || {}) },
    ...options
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error || "请求失败");
  }
  return payload;
}

function dueCards() {
  return state.cards.filter(isDue);
}

function nextDueAtText() {
  if (!state.cards.length) return "";
  const nextCard = sortCardsForReview(state.cards).find(card => !isDue(card));
  return nextCard ? formatDueTime(nextCard) : "";
}

function clampReviewIndex() {
  const due = dueCards();
  if (!due.length) {
    state.currentIndex = 0;
    return;
  }
  if (state.currentIndex >= due.length) state.currentIndex = due.length - 1;
  if (state.currentIndex < 0) state.currentIndex = 0;
}

function currentCard() {
  const due = dueCards();
  return due[state.currentIndex] || null;
}

function dueTime(card) {
  const raw = card?.stats?.dueAt || card?.createdAt || new Date().toISOString();
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : Date.now();
}

function isDue(card) {
  return dueTime(card) <= Date.now();
}

function sortCardsForReview(cards) {
  return [...cards].sort((a, b) => {
    const dueDelta = Number(isDue(b)) - Number(isDue(a));
    if (dueDelta) return dueDelta;
    const timeDelta = dueTime(a) - dueTime(b);
    if (timeDelta) return timeDelta;
    return Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0);
  });
}

function formatDueTime(card) {
  const diffMs = dueTime(card) - Date.now();
  if (diffMs <= 0) return "现在";
  const minutes = Math.ceil(diffMs / 60000);
  if (minutes < 60) return `${minutes} 分钟后`;
  const hours = Math.ceil(minutes / 60);
  if (hours < 24) return `${hours} 小时后`;
  return `${Math.ceil(hours / 24)} 天后`;
}

function reviewPlanText(card) {
  if (!card) return "待复习 0";
  const stats = card.stats || {};
  const prefix = isDue(card) ? "本轮该复习" : "下次复习";
  return `${prefix}：${formatDueTime(card)} · 连对 ${stats.streak || 0}`;
}

function renderReview() {
  clampReviewIndex();
  const card = currentCard();
  const dueCount = dueCards().length;
  elements.cardCounter.textContent = dueCount ? `${state.currentIndex + 1} / ${dueCount}` : `0 / ${state.cards.length}`;
  elements.reviewPlan.textContent = card ? reviewPlanText(card) : `待复习 ${dueCount}`;
  elements.prevButton.disabled = dueCount < 2;
  elements.nextButton.disabled = dueCount < 2;
  elements.revealButton.disabled = !card;
  elements.wrongButton.disabled = !card;
  elements.correctButton.disabled = !card;
  elements.pagePrevButton.disabled = !card;
  elements.pageNextButton.disabled = !card;

  if (!card) {
    elements.emptyState.hidden = false;
    if (state.cards.length) {
      elements.emptyTitle.textContent = "本轮复习完成";
      elements.emptyDescription.textContent = nextDueAtText()
        ? `答过的题已经进入艾宾浩斯排程，下次复习：${nextDueAtText()}。`
        : "答过的题已经进入复习排程。";
    } else {
      elements.emptyTitle.textContent = "还没有判断卡";
      elements.emptyDescription.textContent = "上传一张题目截图开始。";
    }
    elements.layerPanels.forEach(panel => panel.hidden = true);
    elements.answerSheet.hidden = true;
    return;
  }

  elements.emptyState.hidden = true;
  elements.layerPanels.forEach(panel => {
    panel.hidden = false;
    panel.classList.add("active");
  });
  if (card.imageUrl) {
    elements.cardImage.src = card.imageUrl;
    elements.cardImage.alt = `${card.topic} 回忆线索图`;
  } else {
    elements.cardImage.removeAttribute("src");
    elements.cardImage.alt = "";
  }
  elements.originalQuestionText.textContent = card.questionText || "没有保存原题文本。";
  elements.reviewAnswer.textContent = displayAnswer(card.answer);
  elements.reviewSentence.textContent = extractAnswerChoiceText(card.questionText, card.answer) || `正确答案 ${displayAnswer(card.answer)}`;
  renderReviewPage(card);
  elements.answerSheet.hidden = !state.revealing;
  elements.revealButton.innerHTML = state.revealing
    ? '<i data-lucide="eye-off"></i> 收起答案'
    : '<i data-lucide="eye"></i> 翻答案';
  bootIcons();
}

function normalizePageItem(page, fallback, defaultLabel, defaultTitle, defaultBody, fallbackChips = []) {
  const item = page && typeof page === "object" ? page : {};
  const chips = Array.isArray(item.chips) && item.chips.length ? item.chips : fallbackChips;
  return {
    label: cleanText(fallback.label || defaultLabel),
    title: cleanText(item.title, fallback.title || defaultTitle),
    body: cleanText(item.body, fallback.body || defaultBody),
    chips: chips.map(chip => cleanText(chip)).filter(Boolean).slice(0, 4),
    kind: item.kind || fallback.kind || ""
  };
}

function buildMetaphorPage(card, fallbackPage = {}) {
  const metaphor = card.metaphor && typeof card.metaphor === "object" ? card.metaphor : {};
  const roles = Array.isArray(metaphor.roles) ? metaphor.roles : [];
  const roleText = roles.length
    ? roles
        .map(role => {
          const label = cleanText(role.label);
          const text = cleanText(role.text, "选项");
          const sceneRole = cleanText(role.role || role.visual, "画面角色");
          return `${label ? `${label}. ` : ""}${text} = ${sceneRole}`;
        })
        .join("；")
    : "";
  const analogyBody = [
    metaphor.abstractRelation ? `抽象关系：${metaphor.abstractRelation}` : "",
    metaphor.analogy || metaphor.frame ? `类比抓手：${metaphor.analogy || metaphor.frame}` : "",
    metaphor.whyFit || metaphor.answerVisual ? `为什么准：${metaphor.whyFit || metaphor.answerVisual}` : "",
    metaphor.reverseAnswer || metaphor.memoryRule || card.rule ? `反推答案：${metaphor.reverseAnswer || metaphor.memoryRule || card.rule}` : "",
    !metaphor.abstractRelation && !metaphor.analogy && roleText ? `选项映射：${roleText}` : ""
  ].filter(Boolean).join(" ");
  return normalizePageItem(
    {
      label: "类比抓手",
      title: metaphor.title || fallbackPage.title || card.rule,
      body: analogyBody,
      chips: [metaphor.domain, metaphor.concept, "关系骨架", ...(card.keywords || [])].filter(Boolean)
    },
    { label: "类比抓手" },
    "类比抓手",
    "类比抓手",
    fallbackPage.body || "用一个熟悉场景复刻题目的关系骨架。",
    card.keywords || []
  );
}

function buildImagePage(card, fallbackPage = {}) {
  const metaphor = card.metaphor && typeof card.metaphor === "object" ? card.metaphor : {};
  return normalizePageItem(
    {
      label: "记忆图",
      title: fallbackPage.title || "类比画面",
      body: metaphor.imageScene || card.scene || fallbackPage.body,
      chips: [metaphor.recallQuestion || card.recallQuestion, metaphor.title, "看图回忆"].filter(Boolean),
      kind: "image"
    },
    { kind: "image" },
    "记忆图",
    "类比画面",
    "用第二页的类比抓手生成一张回忆图。",
    []
  );
}

function deriveReviewPages(card) {
  if (card.essence || card.directAnswer || card.relation || card.memoryTip) {
    const excludeReason = cleanText(card.excludeReason);
    const relationBody = cleanText(card.relation, card.principle || "抓题干关键词，看哪个选项和它关系最紧。");
    return [
      {
        label: "本质",
        title: "这题问啥",
        body: cleanText(card.essence, `这题本质是在问：${card.questionStem || card.topic || "题干要考什么"}。`),
        chips: ["本质"]
      },
      {
        label: "答案",
        title: "直接答案",
        body: cleanText(card.directAnswer, `答案 ${displayAnswer(card.answer)}。${card.whyAnswer || ""}`),
        chips: [`答案 ${displayAnswer(card.answer)}`]
      },
      {
        label: "关联",
        title: "为什么连得上",
        body: excludeReason ? `${relationBody} 不选原因：${excludeReason}` : relationBody,
        chips: excludeReason ? ["关联度", "排除"] : ["关联度"]
      },
      {
        label: "记法",
        title: "怎么记",
        body: cleanText(card.memoryTip, card.hook || card.rule || "把题干关键词和答案绑成一句话。"),
        chips: ["记法"]
      }
    ];
  }

  const reviewPages = Array.isArray(card.reviewPages) ? card.reviewPages : [];
  if (reviewPages.length >= 3 && cleanText(reviewPages[0]?.label) === "讲透") {
    return [
      normalizePageItem(reviewPages[0], {}, "讲透", "大白话讲透", "先把题目翻译成人话。", card.keywords || []),
      buildMetaphorPage(card, reviewPages[1]),
      buildImagePage(card, reviewPages[2])
    ];
  }
  if (reviewPages.length >= 4) {
    const concept = normalizePageItem(reviewPages[0], {}, "考点", "提取考点", "先抓考点、题型动作和关键词。", card.keywords || []);
    const principle = normalizePageItem(reviewPages[1], {}, "原则", "底层原则", "用原则解释为什么这样选。", []);
    return [
      {
        label: "讲透",
        title: concept.title || "大白话讲透",
        body: [concept.body, principle.title, principle.body].filter(Boolean).join(" "),
        chips: [...(concept.chips || []), ...(principle.chips || [])].slice(0, 4)
      },
      buildMetaphorPage(card, reviewPages[2]),
      buildImagePage(card, reviewPages[3])
    ];
  }

  const steps = Array.isArray(card.steps) ? card.steps : [];
  const keywords = Array.isArray(card.keywords) ? card.keywords : [];
  const what = steps[0] || {
    title: cleanText(card.questionType, card.topic || "这道题"),
    body: cleanText(card.explanation, "先把题干动作和考点先抓出来。"),
    chips: keywords.slice(0, 3)
  };
  const judge = steps[1] || {
    title: cleanText(card.principle, card.whyAnswer || "判断原则"),
    body: cleanText(card.whyAnswer, "为什么这个答案对，为什么别的错。"),
    chips: [card.answer ? `答案 ${card.answer}` : "", card.questionStem || ""].filter(Boolean)
  };
  const memory = steps[2] || {
    title: cleanText(card.rule, card.hook || "秒杀规则"),
    body: cleanText(card.sentence, card.recallQuestion || "把规则压成一句话。"),
    chips: [card.hook, card.scene].filter(Boolean).slice(0, 3)
  };
  return [
    {
      label: "讲透",
      title: cleanText(what.title, "大白话讲透"),
      body: [what.body, judge.title, judge.body].filter(Boolean).join(" "),
      chips: [...(what.chips || []), ...(judge.chips || [])].slice(0, 4)
    },
    buildMetaphorPage(card, memory),
    buildImagePage(card, {})
  ];
}

function renderReviewPage(card) {
  const pages = deriveReviewPages(card);
  if (state.reviewPageIndex >= pages.length) state.reviewPageIndex = pages.length - 1;
  if (state.reviewPageIndex < 0) state.reviewPageIndex = 0;
  const page = pages[state.reviewPageIndex] || pages[0];
  const isImagePage = page.kind === "image" || state.reviewPageIndex === pages.length - 1;

  elements.pageCounter.textContent = `${state.reviewPageIndex + 1} / ${pages.length}`;
  elements.pageLabel.textContent = page.label || "";
  elements.pageEyebrow.textContent = `${state.reviewPageIndex + 1}. ${page.label || ""}`;
  elements.pageTitle.textContent = page.title || "-";
  elements.pageBody.textContent = page.body || "";
  elements.pageChips.innerHTML = (page.chips || []).length
    ? page.chips.map(chip => `<span>${escapeHtml(chip)}</span>`).join("")
    : "";
  elements.studyCard.hidden = !isImagePage || !card.imageUrl;
  elements.recallPrompt.hidden = !isImagePage;
  elements.recallPrompt.textContent = card.metaphor?.recallQuestion || card.recallQuestion || "只看图，说出讲透逻辑和类比抓手。";
}

function extractAnswerChoiceText(questionText, answer) {
  const raw = String(answer || "").trim().toUpperCase();
  const letters = raw.match(/[A-H]/g) || [];
  if (!letters.length) return raw;
  const text = String(questionText || "");
  const lines = text.split("\n").map(line => line.trim()).filter(Boolean);
  const found = letters.map(letter => {
    const linePattern = new RegExp(`^${letter}[\\.、\\s]+(.+)$`, "i");
    const lineMatch = lines.map(line => line.match(linePattern)).find(Boolean);
    if (lineMatch) return `${letter}. ${lineMatch[1]}`;
    const inlinePattern = new RegExp(`${letter}[\\.、\\s]+([^A-H]+)`, "i");
    const inlineMatch = text.match(inlinePattern);
    return inlineMatch ? `${letter}. ${inlineMatch[1].trim()}` : "";
  }).filter(Boolean);
  return found.join("；");
}

function displayAnswer(answer) {
  const normalized = String(answer || "").trim().toUpperCase();
  if (/^[A-H]{2,}$/.test(normalized)) return normalized.split("").join("、");
  return String(answer || "").trim();
}

function cardCreatedTime(card) {
  const parsed = Date.parse(card?.createdAt || "");
  return Number.isFinite(parsed) ? parsed : 0;
}

function fallbackGroupForSequence(sequence) {
  const safeSequence = Math.max(1, Number(sequence) || 1);
  const groupNumber = Math.ceil(safeSequence / 100);
  return {
    id: `group-${String(groupNumber).padStart(3, "0")}`,
    name: `第 ${groupNumber} 组`,
    rangeStart: (groupNumber - 1) * 100 + 1,
    rangeEnd: groupNumber * 100,
    sequence: safeSequence
  };
}

function resolveCardGroup(card, fallbackSequence) {
  const group = card?.group && typeof card.group === "object" ? card.group : {};
  return {
    id: cleanText(group.id, fallbackGroupForSequence(fallbackSequence).id),
    name: cleanText(group.name, fallbackGroupForSequence(fallbackSequence).name),
    rangeStart: Number(group.rangeStart || fallbackGroupForSequence(fallbackSequence).rangeStart),
    rangeEnd: Number(group.rangeEnd || fallbackGroupForSequence(fallbackSequence).rangeEnd),
    sequence: Number(group.sequence || fallbackSequence || 1)
  };
}

function buildLibraryGroups() {
  const sequenceById = new Map(
    [...state.cards]
      .sort((a, b) => cardCreatedTime(a) - cardCreatedTime(b))
      .map((card, index) => [card.id, index + 1])
  );
  const groups = new Map();
  const cards = [...state.cards].sort((a, b) => cardCreatedTime(b) - cardCreatedTime(a));
  for (const card of cards) {
    const group = resolveCardGroup(card, sequenceById.get(card.id));
    if (!groups.has(group.id)) {
      groups.set(group.id, { ...group, cards: [] });
    }
    groups.get(group.id).cards.push(card);
  }
  return [...groups.values()].sort((a, b) => b.rangeStart - a.rangeStart);
}

function renderLibrary() {
  elements.libraryGrid.innerHTML = "";
  if (!state.cards.length) {
    elements.libraryGrid.innerHTML = '<div class="empty-state"><i data-lucide="archive"></i><strong>题库为空</strong><span>生成后的卡片会出现在这里。</span></div>';
    bootIcons();
    return;
  }

  const totalDue = state.cards.filter(isDue).length;
  const summary = document.createElement("section");
  summary.className = "library-summary";
  summary.innerHTML = `
    <strong>题库 ${state.cards.length} 题</strong>
    <span>每 100 题自动成组 · 当前该复习 ${totalDue} 题 · 图片和题库都存在本地项目文件夹</span>
  `;
  elements.libraryGrid.appendChild(summary);

  for (const group of buildLibraryGroups()) {
    const section = document.createElement("section");
    section.className = "library-group";
    const dueCount = group.cards.filter(isDue).length;
    const cardItems = group.cards.map(card => {
      const index = state.cards.findIndex(item => item.id === card.id);
      return `
        <article class="library-card">
          ${card.imageUrl
            ? `<img src="${card.imageUrl}" alt="${escapeHtml(card.topic)} 复习卡" />`
            : '<div class="library-image-placeholder">未生成图片</div>'}
          <h3>${escapeHtml(card.topic)}</h3>
          <div class="library-meta">
            <span>答案 ${escapeHtml(card.answer)}</span>
            <span>错 ${card.stats?.wrong || 0} / 对 ${card.stats?.correct || 0}</span>
            <span>${escapeHtml(isDue(card) ? "该复习" : formatDueTime(card))}</span>
          </div>
          <footer>
            <button class="select-button" type="button" data-select="${index}">复习</button>
            <button class="danger-button" type="button" data-delete="${card.id}">删除</button>
          </footer>
        </article>
      `;
    }).join("");
    section.innerHTML = `
      <header class="library-group-head">
        <div>
          <strong>${escapeHtml(group.name)}</strong>
          <span>${group.rangeStart}-${group.rangeEnd} 题</span>
        </div>
        <span>${group.cards.length} 题 · 该复习 ${dueCount}</span>
      </header>
      <div class="library-grid">${cardItems}</div>
    `;
    elements.libraryGrid.appendChild(section);
  }
}

function renderAll() {
  renderReview();
  renderLibrary();
  bootIcons();
}

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function loadCards() {
  const payload = await api("/api/cards");
  state.cards = sortCardsForReview(payload.cards || []);
  state.currentIndex = 0;
  renderAll();
}

async function loadSettings() {
  const settings = await api("/api/settings");
  state.envSettings = {
    hasEnvKey: Boolean(settings.hasEnvKey),
    hasTextKey: Boolean(settings.hasTextKey),
    hasImageKey: Boolean(settings.hasImageKey),
    textModel: settings.textModel || "gpt-5.5",
    imageModel: settings.imageModel || "gpt-image-2",
    imageStyle: settings.imageStyle || DEFAULT_IMAGE_STYLE,
    generateImage: settings.generateImage !== false,
    baseUrl: settings.baseUrl || "https://apinebula.com/v1",
    webMode: Boolean(settings.webMode)
  };
  const saved = readLocalApiSettings();
  const legacyApiKey = saved.apiKey || "";
  const savedImageModel = saved.imageModel === "image-2.0" ? "" : saved.imageModel;
  state.apiSettings = {
    baseUrl: saved.baseUrl || state.envSettings.baseUrl,
    textApiKey: saved.textApiKey || legacyApiKey,
    imageApiKey: saved.imageApiKey || legacyApiKey,
    textModel: saved.textModel || state.envSettings.textModel,
    imageModel: savedImageModel || state.envSettings.imageModel,
    imageStyle: saved.imageStyle || state.envSettings.imageStyle,
    generateImage: saved.generateImage
  };
  state.inboxPath = readLocalInboxSettings().inboxPath;
  state.captureSettings = {
    ...state.captureSettings,
    ...readLocalCaptureSettings()
  };
  syncSettingsForm();
  syncCaptureSettingsForm();
  syncInboxPathForm();
  applyDeploymentMode();
  renderApiStatus();
  if (!state.envSettings.webMode) {
    await syncInboxSettings().catch(() => {});
  } else {
    renderInboxStatus({ disabled: true, webMode: true });
  }
}

function readLocalApiSettings() {
  try {
    const parsed = JSON.parse(localStorage.getItem(API_SETTINGS_KEY) || "{}");
    return {
      baseUrl: String(parsed.baseUrl || ""),
      apiKey: String(parsed.apiKey || ""),
      textApiKey: String(parsed.textApiKey || ""),
      imageApiKey: String(parsed.imageApiKey || ""),
      textModel: String(parsed.textModel || ""),
      imageModel: String(parsed.imageModel || ""),
      imageStyle: String(parsed.imageStyle || ""),
      generateImage: parsed.generateImage !== false
    };
  } catch {
    return {};
  }
}

function persistApiSettings() {
  localStorage.setItem(API_SETTINGS_KEY, JSON.stringify(state.apiSettings));
}

function readLocalInboxSettings() {
  try {
    const parsed = JSON.parse(localStorage.getItem(INBOX_SETTINGS_KEY) || "{}");
    return { inboxPath: String(parsed.inboxPath || "") };
  } catch {
    return { inboxPath: "" };
  }
}

function persistInboxSettings() {
  localStorage.setItem(INBOX_SETTINGS_KEY, JSON.stringify({ inboxPath: state.inboxPath }));
}

function readLocalCaptureSettings() {
  try {
    const parsed = JSON.parse(localStorage.getItem(CAPTURE_SETTINGS_KEY) || "{}");
    return {
      autoOcrAfterCapture: parsed.autoOcrAfterCapture !== false
    };
  } catch {
    return {
      autoOcrAfterCapture: true
    };
  }
}

function persistCaptureSettings() {
  localStorage.setItem(CAPTURE_SETTINGS_KEY, JSON.stringify(state.captureSettings));
}

function applyDeploymentMode() {
  if (!state.envSettings.webMode) return;

  elements.captureButton.hidden = true;
  elements.openCaptureSettingsButton.hidden = true;
  elements.autoImportPanel.hidden = true;
  elements.captureButton.disabled = true;
  elements.inboxPathInput.disabled = true;
  elements.rescanInboxButton.disabled = true;
  elements.dropText.textContent = state.imageDataUrl ? "" : "上传或粘贴题目截图";
  setStatus("公网模式已开启：请上传、拖拽或粘贴题目截图。");
}

function syncSettingsForm() {
  elements.apiBaseUrlInput.value = state.apiSettings.baseUrl;
  elements.textApiKeyInput.value = state.apiSettings.textApiKey;
  elements.imageApiKeyInput.value = state.apiSettings.imageApiKey;
  elements.textModelInput.value = state.apiSettings.textModel;
  elements.imageModelInput.value = state.apiSettings.imageModel;
  elements.imageStyleInput.value = state.apiSettings.imageStyle;
  elements.generateImageInput.checked = state.apiSettings.generateImage !== false;
}

function syncInboxPathForm() {
  elements.inboxPathInput.value = state.inboxPath;
}

function collectInboxPathFromForm() {
  return elements.inboxPathInput.value.trim();
}

function renderApiStatus() {
  const hasTextKey = Boolean(state.apiSettings.textApiKey) || Boolean(state.envSettings.hasTextKey);
  const imageEnabled = state.apiSettings.generateImage !== false;
  const hasImageKey = imageEnabled && (Boolean(state.apiSettings.imageApiKey) || Boolean(state.envSettings.hasImageKey));
  const hasAnyKey = hasTextKey || hasImageKey;
  elements.apiStatus.textContent = hasAnyKey
    ? `文本${hasTextKey ? "已配" : "未配"} / 图片${imageEnabled ? hasImageKey ? "已配" : "未配" : "关闭"}`
    : "未配置密钥";
  elements.apiStatus.classList.toggle("ready", hasAnyKey);
}

function openSettings() {
  syncSettingsForm();
  elements.testSettingsResult.innerHTML = "";
  elements.settingsModal.hidden = false;
  elements.apiBaseUrlInput.focus();
}

function closeSettings() {
  elements.settingsModal.hidden = true;
}

function saveSettings() {
  state.apiSettings = {
    baseUrl: elements.apiBaseUrlInput.value.trim() || "https://apinebula.com/v1",
    textApiKey: elements.textApiKeyInput.value.trim(),
    imageApiKey: elements.imageApiKeyInput.value.trim(),
    textModel: elements.textModelInput.value.trim() || "gpt-5.5",
    imageModel: elements.imageModelInput.value.trim() || "gpt-image-2",
    imageStyle: elements.imageStyleInput.value.trim() || DEFAULT_IMAGE_STYLE,
    generateImage: elements.generateImageInput.checked
  };
  persistApiSettings();
  renderApiStatus();
  syncInboxSettings().catch(error => setStatus(`自动导入设置同步失败：${error.message}`));
  closeSettings();
  setStatus("接口设置已保存。");
}

function clearSettings() {
  state.apiSettings = {
    baseUrl: state.envSettings.baseUrl,
    textApiKey: "",
    imageApiKey: "",
    textModel: state.envSettings.textModel,
    imageModel: state.envSettings.imageModel,
    imageStyle: state.envSettings.imageStyle,
    generateImage: state.envSettings.generateImage
  };
  localStorage.removeItem(API_SETTINGS_KEY);
  syncSettingsForm();
  renderApiStatus();
  syncInboxSettings().catch(() => {});
  setStatus("本地接口设置已清空。");
}

function syncCaptureSettingsForm() {
  elements.autoOcrAfterCaptureInput.checked = state.captureSettings.autoOcrAfterCapture !== false;
}

function openCaptureSettings() {
  syncCaptureSettingsForm();
  elements.captureSettingsModal.hidden = false;
  elements.autoOcrAfterCaptureInput.focus();
}

function closeCaptureSettings() {
  elements.captureSettingsModal.hidden = true;
}

function saveCaptureSettings() {
  state.captureSettings = {
    autoOcrAfterCapture: elements.autoOcrAfterCaptureInput.checked
  };
  persistCaptureSettings();
  closeCaptureSettings();
  setStatus(`截图设置已保存，快捷键是 Command+Shift+S。`);
}

function collectSettingsFromForm() {
  return {
    baseUrl: elements.apiBaseUrlInput.value.trim() || "https://apinebula.com/v1",
    textApiKey: elements.textApiKeyInput.value.trim(),
    imageApiKey: elements.imageApiKeyInput.value.trim(),
    textModel: elements.textModelInput.value.trim() || "gpt-5.5",
    imageModel: elements.imageModelInput.value.trim() || "gpt-image-2",
    imageStyle: elements.imageStyleInput.value.trim() || DEFAULT_IMAGE_STYLE,
    generateImage: elements.generateImageInput.checked
  };
}

function renderTestResults(results) {
  const text = results.text || {};
  const image = results.image || {};
  const row = (label, item) => `
    <div class="test-row ${item.ok ? "ok" : "fail"}">
      <strong>${label}</strong>
      <span>${escapeHtml(item.message || "未返回结果")}</span>
    </div>
  `;
  elements.testSettingsResult.innerHTML = row("文本接口", text) + row("图片接口", image);
}

async function testSettings() {
  const draftSettings = collectSettingsFromForm();
  elements.testSettingsButton.disabled = true;
  elements.testSettingsResult.innerHTML = draftSettings.generateImage
    ? '<div class="test-row"><strong>测试中</strong><span>正在分别测试文本和图片接口。图片测试会调用一次图片模型。</span></div>'
    : '<div class="test-row"><strong>测试中</strong><span>正在测试文本接口；图片生成已关闭。</span></div>';
  try {
    const payload = await api("/api/test-settings", {
      method: "POST",
      body: JSON.stringify({ apiSettings: draftSettings })
    });
    renderTestResults(payload.results || {});
  } catch (error) {
    elements.testSettingsResult.innerHTML = `<div class="test-row fail"><strong>测试失败</strong><span>${escapeHtml(error.message)}</span></div>`;
  } finally {
    elements.testSettingsButton.disabled = false;
  }
}

async function syncInboxSettings() {
  if (state.envSettings.webMode) {
    renderInboxStatus({ disabled: true, webMode: true });
    return;
  }

  state.inboxPath = collectInboxPathFromForm();
  persistInboxSettings();
  const payload = await api("/api/inbox/settings", {
    method: "POST",
    body: JSON.stringify({ apiSettings: state.apiSettings, inboxPath: state.inboxPath })
  });
  renderInboxStatus(payload.status || {});
}

function renderInboxStatus(status) {
  if (status.disabled || status.webMode) {
    elements.autoImportState.textContent = "已关闭";
    elements.autoImportPath.textContent = "公网模式不监听本地文件夹";
    elements.autoImportMessage.textContent = status.message || "请上传、拖拽或粘贴截图。";
    elements.autoImportState.classList.remove("ok");
    return;
  }

  const jobs = Array.isArray(status.jobs) ? status.jobs : [];
  const latest = jobs[0];
  const keyState = status.hasTextKey ? "已监听" : "缺文本密钥";
  elements.autoImportState.textContent = keyState;
  elements.autoImportPath.textContent = `监听文件夹：${status.inboxPath || "-"}`;
  if (status.inboxPath && document.activeElement !== elements.inboxPathInput) {
    state.inboxPath = status.inboxPath;
    elements.inboxPathInput.value = status.inboxPath;
    persistInboxSettings();
  }
  elements.autoImportState.classList.toggle("ok", Boolean(status.hasTextKey));
  if (!latest) {
    elements.autoImportMessage.textContent = status.hasTextKey
      ? "把截图保存到这个文件夹会自动 OCR；也可以点解析文件夹批量处理已有截图。"
      : "先保存文本 API 密钥，自动导入才可以读图。";
    return;
  }
  const prefix = latest.status === "done" ? "已完成" : latest.status === "error" ? "失败" : "处理中";
  elements.autoImportMessage.textContent = `${prefix}：${latest.fileName} - ${latest.message}`;
}

async function loadInboxStatus({ refreshCards = false } = {}) {
  if (state.envSettings.webMode) return;

  const beforeDoneIds = new Set((state.lastInboxJobs || []).filter(job => job.status === "done").map(job => job.id));
  const status = await api("/api/inbox/status");
  renderInboxStatus(status);
  const jobs = Array.isArray(status.jobs) ? status.jobs : [];
  const hasNewDone = jobs.some(job => job.status === "done" && !beforeDoneIds.has(job.id));
  state.lastInboxJobs = jobs;
  if (refreshCards || hasNewDone) await loadCards();
}

async function rescanInbox() {
  if (state.envSettings.webMode) {
    setStatus("公网模式不支持监听本地截图文件夹，请上传或粘贴截图。");
    return;
  }

  state.inboxPath = collectInboxPathFromForm();
  persistInboxSettings();
  elements.rescanInboxButton.disabled = true;
  elements.autoImportMessage.textContent = "正在应用文件夹路径并扫描图片。";
  try {
    const status = await api("/api/inbox/rescan", {
      method: "POST",
      body: JSON.stringify({ inboxPath: state.inboxPath })
    });
    renderInboxStatus(status);
    await loadInboxStatus({ refreshCards: true });
  } catch (error) {
    elements.autoImportMessage.textContent = `扫描失败：${error.message}`;
  } finally {
    elements.rescanInboxButton.disabled = false;
  }
}

function setImage(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    applyImageDataUrl(reader.result, "截图已载入，可以 OCR 或直接粘题目文字。");
  };
  reader.readAsDataURL(file);
}

function applyImageDataUrl(dataUrl, statusText = "截图已载入，可以 OCR 或直接粘题目文字。") {
  state.imageDataUrl = dataUrl;
  elements.previewImage.src = state.imageDataUrl;
  elements.previewImage.hidden = false;
  elements.dropText.hidden = true;
  setStatus(statusText);
}

async function captureRegionScreenshot() {
  setStatus("请先框选区域，松开鼠标后会自动载入截图。", true);
  try {
    const payload = await api("/api/capture-region", {
      method: "POST"
    });
    if (!payload.imageDataUrl) {
      throw new Error("没有拿到截图数据。");
    }
    applyImageDataUrl(payload.imageDataUrl, "区域截图已载入，正在 OCR。");
    if (state.captureSettings.autoOcrAfterCapture !== false) {
      await runOcr();
    } else {
      setStatus("区域截图已载入，可以手动 OCR。");
    }
  } catch (error) {
    setStatus(`区域截图失败：${error.message}`);
  }
}

async function runLocalOcr() {
  if (!window.Tesseract) {
    throw new Error("本地 OCR 脚本没有加载成功。");
  }
  const result = await window.Tesseract.recognize(state.imageDataUrl, "chi_sim+eng", {
    logger: message => {
      if (message.status === "recognizing text") {
        const progress = Math.round((message.progress || 0) * 100);
        elements.workStatus.textContent = `本地 OCR 兜底识别中 ${progress}%`;
      }
    }
  });
  return parseOcrQuestion(result.data.text);
}

async function runOcr() {
  if (!state.imageDataUrl) {
    setStatus("请先上传截图。");
    return;
  }
  setStatus("GPT 视觉 OCR 识别中，会比本地 OCR 稳一些。", true);
  try {
    const payload = await api("/api/ocr", {
      method: "POST",
      body: JSON.stringify({ imageDataUrl: state.imageDataUrl, apiSettings: state.apiSettings })
    });
    const parsed = parseOcrQuestion(payload.questionText || "");
    state.questionType = payload.questionType || parsed.questionType || "";
    elements.questionText.value = parsed.questionText || payload.questionText || "";
    const answer = payload.answer || parsed.answer;
    if (answer) elements.answerInput.value = answer;
    const typeText = state.questionType ? `，题型 ${state.questionType}` : "";
    setStatus(answer ? `GPT 视觉 OCR 完成${typeText}，已识别答案 ${answer}。` : `GPT 视觉 OCR 完成${typeText}，未自动识别答案，可以手动修正。`);
  } catch (visionError) {
    try {
      setStatus(`GPT 视觉 OCR 失败：${visionError.message}。正在用本地 OCR 兜底。`, true);
      const parsed = await runLocalOcr();
      state.questionType = parsed.questionType || "";
      elements.questionText.value = parsed.questionText;
      if (parsed.answer) elements.answerInput.value = parsed.answer;
      const typeText = state.questionType ? `，题型 ${state.questionType}` : "";
      setStatus(parsed.answer ? `本地 OCR 兜底完成${typeText}，已识别答案 ${parsed.answer}。` : `本地 OCR 兜底完成${typeText}，未自动识别答案，可以手动修正。`);
    } catch (localError) {
      setStatus(`OCR 失败：GPT 视觉：${visionError.message}；本地：${localError.message}`);
    }
  } finally {
    elements.captureButton.disabled = false;
    elements.ocrButton.disabled = false;
    elements.generateButton.disabled = false;
  }
}

function cleanOcrText(text) {
  return String(text || "")
    .replace(/[|｜]/g, "I")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function normalizeQuestionType(value = "", questionText = "") {
  const raw = cleanText(value || questionText);
  if (/多\s*选|多项选择/.test(raw)) return "多选题";
  if (/判\s*断|正误|对错/.test(raw)) return "判断题";
  if (/单\s*选|单项选择/.test(raw)) return "单选题";
  return "";
}

function normalizeAnswerValue(value, questionType = "") {
  const raw = cleanText(value).toUpperCase();
  const type = normalizeQuestionType(questionType);
  if (!raw) return "";
  if (type === "判断题" || /^(正确|错误|对|错|TRUE|FALSE|T|F|√|✓|✔|×|✕|✖)$/.test(raw)) {
    if (/^(正确|对|TRUE|T|√|✓|✔)$/.test(raw)) return "正确";
    if (/^(错误|错|FALSE|F|×|✕|✖)$/.test(raw)) return "错误";
  }
  const letters = raw.match(/[A-H]/g) || [];
  if (!letters.length) return "";
  const unique = [...new Set(letters)];
  return type === "多选题" ? unique.join("") : unique[0];
}

function extractAnswerFromText(text, questionType = "") {
  const clean = String(text || "").replace(/\s+/g, " ");
  const patterns = [
    /正确\s*答案\s*[:：]?\s*([A-H](?:[\s,，、]*[A-H])*)/i,
    /答案\s*[:：]?\s*([A-H](?:[\s,，、]*[A-H])*)/i,
    /正确\s*选项\s*[:：]?\s*([A-H](?:[\s,，、]*[A-H])*)/i,
    /正确\s*答案\s*[:：]?\s*(正确|错误|对|错|TRUE|FALSE|T|F|√|✓|✔|×|✕|✖)/i,
    /答案\s*[:：]?\s*(正确|错误|对|错|TRUE|FALSE|T|F|√|✓|✔|×|✕|✖)/i
  ];
  for (const pattern of patterns) {
    const match = clean.match(pattern);
    if (match) return normalizeAnswerValue(match[1], questionType);
  }
  return "";
}

function stripAnswerAndReviewNoise(text) {
  const lines = cleanOcrText(text).split("\n");
  const kept = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^(正确\s*答案|您\s*选择|我的\s*选择|试题详解|解析|统计|难\s*度|收藏|答题卡|试题纠错)/i.test(trimmed)) break;
    if (/正确\s*答案\s*[:：]?\s*(?:[A-H](?:[\s,，、]*[A-H])*|正确|错误|对|错|TRUE|FALSE|T|F|√|✓|✔|×|✕|✖)/i.test(trimmed)) break;
    kept.push(line);
  }
  return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function normalizeOptionLabels(text) {
  const labels = "ABCDEFGH".split("");
  let optionIndex = 0;
  const lines = cleanOcrText(text).split("\n");
  const markerPattern = /^[✓✔√☑□■○●◯◉×✕✖✗][\s.、:：)）-]*/;
  const latinMarkerPattern = /^[vVxX][\s.、:：)）-]+/;
  const labeledPattern = /^([A-H])[\s.、:：)）-]+(.+)$/i;

  const normalized = lines.map(line => {
    const trimmed = line.trim();
    if (!trimmed || optionIndex >= labels.length) return line;

    let content = "";
    const withoutIcon = trimmed.replace(markerPattern, "").replace(latinMarkerPattern, "").trim();
    const labeledMatch = withoutIcon.match(labeledPattern);

    if (labeledMatch) {
      content = labeledMatch[2].trim();
    } else if (withoutIcon !== trimmed) {
      content = withoutIcon;
    }

    if (!content) return line;
    const label = labels[optionIndex];
    optionIndex += 1;
    return `${label} ${content}`;
  });

  return normalized.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function parseOcrQuestion(text) {
  const questionText = stripAnswerAndReviewNoise(text) || cleanOcrText(text);
  const questionType = normalizeQuestionType(text);
  return {
    questionType,
    answer: extractAnswerFromText(text, questionType),
    questionText: normalizeOptionLabels(questionText)
  };
}

async function generateCard() {
  const parsed = parseOcrQuestion(elements.questionText.value);
  const questionType = state.questionType || parsed.questionType;
  const answer = normalizeAnswerValue(elements.answerInput.value, questionType) || parsed.answer;
  const questionText = parsed.questionText;
  if (!questionText) {
    setStatus("先 OCR 或粘贴题目文字。");
    elements.questionText.focus();
    return;
  }
  if (answer) {
    elements.answerInput.value = answer;
  }

  setStatus("正在生成复习卡，API 慢的时候需要等一会儿。", true);
  try {
    const payload = await api("/api/generate-card", {
      method: "POST",
      body: JSON.stringify({
        answer,
        questionType,
        questionText,
        manualHint: elements.manualHint.value.trim(),
        originalImage: state.imageDataUrl,
        apiSettings: state.apiSettings
      })
    });
    state.cards = sortCardsForReview([payload.card, ...state.cards]);
    state.currentIndex = 0;
    state.reviewPageIndex = 0;
    state.revealing = false;
    renderAll();
    setStatus(payload.card.warning ? `复习卡已加入题库；记忆图片使用兜底：${payload.card.warning}` : "复习卡已加入题库。");
  } catch (error) {
    setStatus(error.message);
  } finally {
    elements.captureButton.disabled = false;
    elements.ocrButton.disabled = false;
    elements.generateButton.disabled = false;
  }
}

function resetForm() {
  state.imageDataUrl = "";
  state.questionType = "";
  elements.imageInput.value = "";
  elements.previewImage.removeAttribute("src");
  elements.previewImage.hidden = true;
  elements.dropText.hidden = false;
  elements.answerInput.value = "";
  elements.questionText.value = "";
  elements.manualHint.value = "";
  setStatus("表单已清空。");
}

async function mark(result) {
  const card = currentCard();
  if (!card) return;
  const reviewedId = card.id;
  try {
    const payload = await api(`/api/cards/${card.id}/stats`, {
      method: "PATCH",
      body: JSON.stringify({ result })
    });
    state.cards = sortCardsForReview(state.cards.map(item => item.id === reviewedId ? payload.card : item));
    const nextDue = dueCards();
    if (state.currentIndex >= nextDue.length) state.currentIndex = Math.max(nextDue.length - 1, 0);
    state.reviewPageIndex = 0;
    state.revealing = false;
    renderAll();
    const action = result === "correct" ? "已记住" : "已标记不会";
    const nextTime = formatDueTime(payload.card);
    setStatus(`${action}。这张卡下次复习：${nextTime}。`);
  } catch (error) {
    setStatus(error.message);
  }
}

function moveCard(step) {
  const due = dueCards();
  if (!due.length) return;
  state.currentIndex = (state.currentIndex + step + due.length) % due.length;
  state.reviewPageIndex = 0;
  state.revealing = false;
  renderAll();
}

function moveReviewPage(step) {
  const card = currentCard();
  if (!card) return;
  const pages = deriveReviewPages(card);
  state.reviewPageIndex = (state.reviewPageIndex + step + pages.length) % pages.length;
  renderReview();
}

function switchPanel(view) {
  elements.tabs.forEach(tab => tab.classList.toggle("active", tab.dataset.view === view));
  elements.panels.forEach(panel => panel.classList.toggle("active", panel.dataset.panel === view));
}

function wireEvents() {
  elements.imageInput.addEventListener("change", event => setImage(event.target.files?.[0]));
  elements.dropzone.addEventListener("dragover", event => {
    event.preventDefault();
    elements.dropzone.classList.add("dragging");
  });
  elements.dropzone.addEventListener("dragleave", () => elements.dropzone.classList.remove("dragging"));
  elements.dropzone.addEventListener("drop", event => {
    event.preventDefault();
    elements.dropzone.classList.remove("dragging");
    setImage(event.dataTransfer.files?.[0]);
  });
  window.addEventListener("paste", event => {
    const imageItem = [...(event.clipboardData?.items || [])].find(item => item.type.startsWith("image/"));
    const file = imageItem?.getAsFile();
    if (file) {
      event.preventDefault();
      setImage(file);
    }
  });
  elements.captureButton.addEventListener("click", captureRegionScreenshot);
  elements.ocrButton.addEventListener("click", runOcr);
  elements.generateButton.addEventListener("click", generateCard);
  elements.resetFormButton.addEventListener("click", resetForm);
  elements.inboxPathInput.addEventListener("change", () => {
    state.inboxPath = collectInboxPathFromForm();
    persistInboxSettings();
    syncInboxSettings().catch(error => {
      elements.autoImportMessage.textContent = `监听文件夹设置失败：${error.message}`;
    });
  });
  elements.inboxPathInput.addEventListener("keydown", event => {
    if (event.key === "Enter") {
      event.preventDefault();
      rescanInbox();
    }
  });
  elements.rescanInboxButton.addEventListener("click", rescanInbox);
  elements.openCaptureSettingsButton.addEventListener("click", openCaptureSettings);
  elements.closeCaptureSettingsButton.addEventListener("click", closeCaptureSettings);
  elements.saveCaptureSettingsButton.addEventListener("click", saveCaptureSettings);
  elements.startCaptureFromSettingsButton.addEventListener("click", () => {
    state.captureSettings = {
      autoOcrAfterCapture: elements.autoOcrAfterCaptureInput.checked
    };
    persistCaptureSettings();
    closeCaptureSettings();
    captureRegionScreenshot();
  });
  elements.openSettingsButton.addEventListener("click", openSettings);
  elements.closeSettingsButton.addEventListener("click", closeSettings);
  elements.saveSettingsButton.addEventListener("click", saveSettings);
  elements.clearSettingsButton.addEventListener("click", clearSettings);
  elements.testSettingsButton.addEventListener("click", testSettings);
  elements.settingsModal.addEventListener("click", event => {
    if (event.target === elements.settingsModal) closeSettings();
  });
  elements.captureSettingsModal.addEventListener("click", event => {
    if (event.target === elements.captureSettingsModal) closeCaptureSettings();
  });
  window.addEventListener("keydown", event => {
    const key = String(event.key || "").toLowerCase();
    if (event.metaKey && event.shiftKey && key === "s") {
      event.preventDefault();
      if (!state.envSettings.webMode && !elements.captureButton.disabled) captureRegionScreenshot();
      return;
    }
    if (event.key === "Escape") {
      if (!elements.settingsModal.hidden) closeSettings();
      if (!elements.captureSettingsModal.hidden) closeCaptureSettings();
    }
  });
  elements.prevButton.addEventListener("click", () => moveCard(-1));
  elements.nextButton.addEventListener("click", () => moveCard(1));
  elements.pagePrevButton.addEventListener("click", () => moveReviewPage(-1));
  elements.pageNextButton.addEventListener("click", () => moveReviewPage(1));
  elements.reviewPageCard.addEventListener("click", event => {
    if (event.target.closest("button")) return;
    moveReviewPage(1);
  });
  elements.revealButton.addEventListener("click", () => {
    state.revealing = !state.revealing;
    renderReview();
  });
  elements.wrongButton.addEventListener("click", () => mark("wrong"));
  elements.correctButton.addEventListener("click", () => mark("correct"));
  elements.tabs.forEach(tab => tab.addEventListener("click", () => switchPanel(tab.dataset.view)));
  elements.libraryGrid.addEventListener("click", async event => {
    const select = event.target.closest("[data-select]");
    const remove = event.target.closest("[data-delete]");
    if (select) {
      const selectedCard = state.cards[Number(select.dataset.select)];
      const dueIndex = dueCards().findIndex(card => card.id === selectedCard?.id);
      state.currentIndex = dueIndex >= 0 ? dueIndex : 0;
      state.reviewPageIndex = 0;
      state.revealing = false;
      switchPanel("review");
      renderAll();
      if (selectedCard && dueIndex < 0) {
        setStatus(`这张卡还没到复习时间，下次复习：${formatDueTime(selectedCard)}。`);
      }
    }
    if (remove) {
      await api(`/api/cards/${remove.dataset.delete}`, { method: "DELETE" });
      await loadCards();
    }
  });
}

wireEvents();
bootIcons();
loadSettings().catch(() => {
  elements.apiStatus.textContent = "接口未连接";
});
loadCards().catch(error => setStatus(error.message));
loadInboxStatus().catch(error => {
  elements.autoImportMessage.textContent = `自动导入状态读取失败：${error.message}`;
});
setInterval(() => {
  loadInboxStatus().catch(() => {});
}, 4000);
