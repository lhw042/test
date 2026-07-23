import http from "node:http";
import { execFile as execFileCallback } from "node:child_process";
import { watch as watchDirectory } from "node:fs";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

await loadLocalEnv();

const PORT = Number(process.env.PORT || 5177);
const IS_WEB_DEPLOYMENT = process.env.REVIEW_CARD_WEB_MODE === "true";
const ACCESS_PASSWORD = cleanText(process.env.REVIEW_CARD_ACCESS_PASSWORD || "");
const HAS_EXTERNAL_STORAGE = Boolean(process.env.REVIEW_CARD_STORAGE_DIR);
const STORAGE_ROOT = process.env.REVIEW_CARD_STORAGE_DIR
  ? path.resolve(process.env.REVIEW_CARD_STORAGE_DIR)
  : __dirname;
const DATA_DIR = HAS_EXTERNAL_STORAGE ? path.join(STORAGE_ROOT, "data") : path.join(__dirname, "data");
const CARDS_FILE = path.join(DATA_DIR, "cards.json");
const INBOX_SETTINGS_FILE = path.join(DATA_DIR, "inbox-settings.json");
const PUBLIC_DIR = path.join(__dirname, "public");
const GENERATED_DIR = HAS_EXTERNAL_STORAGE ? path.join(STORAGE_ROOT, "generated") : path.join(PUBLIC_DIR, "generated");
const INBOX_DIR = HAS_EXTERNAL_STORAGE ? path.join(STORAGE_ROOT, "inbox") : path.join(__dirname, "inbox");
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp"]);
const REVIEW_INTERVAL_MINUTES = [10, 24 * 60, 3 * 24 * 60, 7 * 24 * 60, 15 * 24 * 60, 30 * 24 * 60];
const CARD_GROUP_SIZE = 100;
const DEFAULT_IMAGE_STYLE = "甜美少女风记忆贴纸卡：浅粉色、奶油白、薄荷绿点缀，圆润可爱的小漫画插画，柔和光感，贴纸感构图，一个可爱的学习少女角色和考点意象一起出现，画面温柔、清爽、适合考前复习。";
const inboxJobs = [];
const inboxProcessing = new Set();
let inboxSettings = {};
let inboxRoot = INBOX_DIR;
let inboxWatcher;
let cardWriteQueue = Promise.resolve();
const execFile = promisify(execFileCallback);

const MIME_TYPES = new Map([
  [".html", "text/html; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".png", "image/png"],
  [".svg", "image/svg+xml; charset=utf-8"],
  [".webp", "image/webp"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"]
]);

async function loadLocalEnv() {
  const envPath = path.join(__dirname, ".env");
  try {
    const raw = await fs.readFile(envPath, "utf8");
    for (const line of raw.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const separatorIndex = trimmed.indexOf("=");
      if (separatorIndex === -1) continue;
      const key = trimmed.slice(0, separatorIndex).trim();
      const value = trimmed.slice(separatorIndex + 1).trim().replace(/^["']|["']$/g, "");
      if (key && process.env[key] == null) process.env[key] = value;
    }
  } catch {
    // .env is optional; the page can also send a session-only key.
  }
}

async function ensureStorage() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.mkdir(GENERATED_DIR, { recursive: true });
  await ensureInboxDirectories(INBOX_DIR);
  try {
    await fs.access(CARDS_FILE);
  } catch {
    await fs.writeFile(CARDS_FILE, "[]\n", "utf8");
  }
}

async function readCards() {
  await ensureStorage();
  const raw = await fs.readFile(CARDS_FILE, "utf8");
  try {
    return JSON.parse(raw).map(normalizeCardReviewStats);
  } catch {
    return [];
  }
}

async function writeCards(cards) {
  await ensureStorage();
  await fs.writeFile(CARDS_FILE, `${JSON.stringify(cards.map(normalizeCardReviewStats), null, 2)}\n`, "utf8");
}

async function withCardWriteLock(task) {
  const previousTask = cardWriteQueue;
  let release;
  cardWriteQueue = new Promise(resolve => {
    release = resolve;
  });

  await previousTask;
  try {
    return await task();
  } finally {
    release();
  }
}

function cardGroupForSequence(sequence) {
  const safeSequence = Math.max(1, Number(sequence) || 1);
  const groupNumber = Math.ceil(safeSequence / CARD_GROUP_SIZE);
  const start = (groupNumber - 1) * CARD_GROUP_SIZE + 1;
  const end = groupNumber * CARD_GROUP_SIZE;
  const id = `group-${String(groupNumber).padStart(3, "0")}`;
  return {
    id,
    name: `第 ${groupNumber} 组`,
    sequence: safeSequence,
    rangeStart: start,
    rangeEnd: end,
    size: CARD_GROUP_SIZE
  };
}

function normalizeCardReviewStats(card) {
  const item = card && typeof card === "object" ? card : {};
  const stats = item.stats && typeof item.stats === "object" ? item.stats : {};
  const createdAt = cleanText(item.createdAt) || new Date().toISOString();
  return {
    ...item,
    stats: {
      seen: Number(stats.seen || 0),
      correct: Number(stats.correct || 0),
      wrong: Number(stats.wrong || 0),
      streak: Number(stats.streak || 0),
      lapses: Number(stats.lapses || 0),
      intervalMinutes: Number(stats.intervalMinutes || 0),
      dueAt: cleanText(stats.dueAt) || createdAt,
      lastReviewedAt: cleanText(stats.lastReviewedAt),
      lastResult: cleanText(stats.lastResult)
    }
  };
}

function addMinutes(date, minutes) {
  return new Date(date.getTime() + minutes * 60 * 1000);
}

function scheduleReview(card, result) {
  const now = new Date();
  card.stats = normalizeCardReviewStats(card).stats;
  card.stats.seen += 1;
  card.stats.lastReviewedAt = now.toISOString();
  card.stats.lastResult = result;

  if (result === "correct") {
    card.stats.correct += 1;
    card.stats.streak += 1;
    const intervalIndex = Math.min(card.stats.streak - 1, REVIEW_INTERVAL_MINUTES.length - 1);
    const baseInterval = REVIEW_INTERVAL_MINUTES[intervalIndex];
    const scaledInterval = intervalIndex === REVIEW_INTERVAL_MINUTES.length - 1
      ? Math.max(baseInterval, card.stats.intervalMinutes * 2)
      : baseInterval;
    card.stats.intervalMinutes = scaledInterval;
    card.stats.dueAt = addMinutes(now, scaledInterval).toISOString();
    return;
  }

  card.stats.wrong += 1;
  card.stats.lapses += 1;
  card.stats.streak = 0;
  card.stats.intervalMinutes = 3;
  card.stats.dueAt = addMinutes(now, 3).toISOString();
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body)
  });
  res.end(body);
}

function sendUnauthorized(res) {
  res.writeHead(401, {
    "www-authenticate": 'Basic realm="Review Card Studio"',
    "content-type": "text/plain; charset=utf-8"
  });
  res.end("需要访问密码。");
}

function hasAccess(req, res) {
  if (!ACCESS_PASSWORD) return true;
  const header = String(req.headers.authorization || "");
  if (!header.startsWith("Basic ")) {
    sendUnauthorized(res);
    return false;
  }

  let decoded = "";
  try {
    decoded = Buffer.from(header.slice("Basic ".length), "base64").toString("utf8");
  } catch {
    sendUnauthorized(res);
    return false;
  }

  const separatorIndex = decoded.indexOf(":");
  const password = separatorIndex === -1 ? decoded : decoded.slice(separatorIndex + 1);
  if (password === ACCESS_PASSWORD) return true;
  sendUnauthorized(res);
  return false;
}

function readJsonBody(req, limitBytes = 14 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", chunk => {
      size += chunk.length;
      if (size > limitBytes) {
        reject(new Error("请求内容太大，建议换一张更小的截图。"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("请求 JSON 解析失败。"));
      }
    });
    req.on("error", reject);
  });
}

function cleanText(value, fallback = "") {
  return String(value || fallback)
    .replace(/\r/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function cleanBaseUrl(value, fallback = "https://apinebula.com/v1") {
  const cleaned = cleanText(value, fallback).replace(/\/+$/, "");
  if (!/^https?:\/\/[^/\s]+/i.test(cleaned)) return fallback.replace(/\/+$/, "");
  return cleaned;
}

function userError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function captureRegionScreenshotAsDataUrl() {
  if (process.platform !== "darwin") {
    throw userError("区域截图目前只支持 macOS。", 400);
  }

  try {
    await execFile("screencapture", ["-i", "-c", "-x"], {
      maxBuffer: 1024 * 1024
    });
  } catch (error) {
    const stderr = cleanText(error?.stderr || error?.message);
    if (/cancel/i.test(stderr) || /cancel/i.test(String(error?.message || ""))) {
      throw userError("区域截图已取消。", 400);
    }
    throw new Error(`启动系统截图失败：${stderr || "请确认系统允许截屏。"}`);
  }

  let clipboard;
  try {
    clipboard = await execFile("pbpaste", ["-Prefer", "png"], {
      encoding: "buffer",
      maxBuffer: 20 * 1024 * 1024
    });
  } catch (error) {
    const stderr = cleanText(error?.stderr || error?.message);
    throw new Error(`读取截图剪贴板失败：${stderr || "请重试一次。"}`);
  }

  const buffer = Buffer.isBuffer(clipboard.stdout) ? clipboard.stdout : Buffer.from(clipboard.stdout || []);
  if (!buffer.length) {
    throw new Error("剪贴板里没有可用截图。");
  }

  return `data:image/png;base64,${buffer.toString("base64")}`;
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

function answerLabels(answer) {
  return new Set((cleanText(answer).toUpperCase().match(/[A-H]/g) || []));
}

function answerMatchesLabel(answer, label) {
  return answerLabels(answer).has(cleanText(label).toUpperCase());
}

function displayAnswer(answer) {
  const normalized = cleanText(answer);
  if (/^[A-H]{2,}$/.test(normalized)) return normalized.split("").join("、");
  return normalized;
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
  const lines = cleanText(text).split("\n");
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
  const lines = cleanText(text).split("\n");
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

function extractAnswerChoice(questionText, answer) {
  const letters = [...answerLabels(answer)];
  if (!letters.length) return cleanText(answer);
  const lines = questionText.split("\n").map(line => line.trim()).filter(Boolean);
  const found = letters.map(letter => {
    const pattern = new RegExp(`^${letter}[\\.、\\s:：)]*\\s*(.+)$`, "i");
    for (const line of lines) {
      const match = line.match(pattern);
      if (match) return `${letter}. ${match[1].trim()}`;
    }
    const inlinePattern = new RegExp(`${letter}[\\.、\\s:：)]*([^A-H\\n]{2,80})`, "i");
    const inlineMatch = questionText.match(inlinePattern);
    return inlineMatch ? `${letter}. ${inlineMatch[1].trim()}` : "";
  }).filter(Boolean);
  return found.join("；");
}

function extractChoices(questionText) {
  const choices = [];
  const lines = questionText.split("\n").map(line => line.trim()).filter(Boolean);
  for (const line of lines) {
    const match = line.match(/^([A-H])[.、\s:：)]*\s*(.+)$/i);
    if (match) {
      choices.push({ label: match[1].toUpperCase(), text: match[2].trim() });
    }
  }
  return choices;
}

function firstQuestionLine(questionText) {
  const lines = questionText.split("\n").map(line => line.trim()).filter(Boolean);
  const contentLines = lines.filter(line => !/^(单\s*选|多\s*选|判\s*断|单项选择|多项选择|正误题|对错题)/.test(line));
  const question = contentLines.find(line => /[?？。]/.test(line) || /下列|以下|属于|不属于|正确|错误/.test(line));
  return question || lines[0] || "这道选择题";
}

function makeThreeSteps({ topic, questionType, whatBody, principle, whyAnswer, optionSummary, rule, keywords, hook, scene, sentence, answer, metaphor }) {
  const cleanKeywords = normalizeStringArray(keywords, []);
  const metaphorTitle = cleanText(metaphor?.title || metaphor?.domain);
  const metaphorRule = cleanText(metaphor?.memoryRule || metaphor?.frame);
  return [
    {
      label: "考什么",
      title: topic || "这道题",
      body: whatBody || `${questionType || "选择题"}：先抓题干动作，再抓考点。`,
      chips: [questionType, ...cleanKeywords].filter(Boolean).slice(0, 4)
    },
    {
      label: "怎么判断",
      title: principle || "先还原底层原则",
      body: [whyAnswer, optionSummary].filter(Boolean).join(" "),
      chips: [`答案 ${answer}`, "原则", "排除干扰"].filter(Boolean)
    },
    {
      label: "怎么记住",
      title: metaphorTitle || rule || hook || "压成类比抓手",
      body: [metaphorRule, hook, sentence, scene].filter(Boolean).join(" "),
      chips: [metaphorTitle, ...cleanKeywords].filter(Boolean).slice(0, 4)
    }
  ];
}

function makeReviewPages({ topic, questionType, whatBody, principle, whyAnswer, optionSummary, rule, keywords, hook, scene, recallQuestion, sentence, answer, metaphor }) {
  const cleanKeywords = normalizeStringArray(keywords, []);
  const metaphorTitle = cleanText(metaphor?.title || metaphor?.domain, "类比抓手");
  const abstractRelation = cleanText(metaphor?.abstractRelation || metaphor?.concept || principle, "先找题干里的动作关系。");
  const analogy = cleanText(metaphor?.analogy || metaphor?.frame || hook || rule, "把陌生概念接到一个熟悉场景。");
  const whyFit = cleanText(metaphor?.whyFit || metaphor?.answerVisual, "这个类比要保留原题的关系骨架。");
  const reverseAnswer = cleanText(metaphor?.reverseAnswer || metaphor?.memoryRule || rule || sentence, "用这个类比反推正确选项。");
  const metaphorBody = [
    `抽象关系：${abstractRelation}`,
    `类比抓手：${analogy}`,
    `为什么准：${whyFit}`,
    `反推答案：${reverseAnswer}`
  ].filter(Boolean).join(" ");
  const explainBody = [
    whatBody || `${questionType || "选择题"}：先把题目翻译成人话，抓住考点和题干动作。`,
    principle ? `底层逻辑：${principle}` : "",
    whyAnswer,
    optionSummary
  ].filter(Boolean).join(" ");
  return [
    {
      label: "讲透",
      title: topic || "大白话讲透",
      body: explainBody,
      chips: [questionType, ...cleanKeywords].filter(Boolean).slice(0, 4)
    },
    {
      label: "类比抓手",
      title: metaphorTitle,
      body: metaphorBody || [hook, sentence].filter(Boolean).join(" "),
      chips: [cleanText(metaphor?.domain), cleanText(metaphor?.concept), ...cleanKeywords].filter(Boolean).slice(0, 4)
    },
    {
      label: "记忆图",
      title: "类比画面",
      body: cleanText(metaphor?.imageScene || scene, "最后用一张画面把类比抓手和规则钩住。"),
      chips: [cleanText(metaphor?.recallQuestion || recallQuestion), "看图回忆"].filter(Boolean).slice(0, 4),
      kind: "image"
    }
  ];
}

function makeSimpleStudy({ questionText, answer, answerText, questionType, principle, whyAnswer, rule, hook }) {
  const stem = firstQuestionLine(questionText);
  const directAnswer = answerText
    ? `答案选 ${answer}：${answerText}。${whyAnswer || "它最贴合题干要找的那个点。"}`
    : `答案选 ${answer}。${whyAnswer || "它最贴合题干要找的那个点。"}`;
  return {
    essence: `这题本质是在问：${stem.replace(/[?？。]*$/, "")}。`,
    directAnswer,
    relation: principle || `${questionType || "选择题"}先抓题干关键词，再看哪个选项和这个关键词关系最紧。`,
    memoryTip: hook || rule || `记住：先抓题干要找什么，再选和它关系最直接的那个。`
  };
}

function summarizeOptions(choices, answer) {
  if (!choices.length) return "";
  const correctLabels = [...answerLabels(answer)];
  const correct = choices.filter(choice => answerMatchesLabel(answer, choice.label)).map(choice => choice.label).join("/");
  const distractors = choices.filter(choice => !answerMatchesLabel(answer, choice.label)).map(choice => choice.label).join("/");
  if (correct && distractors) return `${correctLabels.length > 1 ? displayAnswer(answer) : correct} 命中题干要求；${distractors} 是干扰项，用同一个标准排除。`;
  if (correct) return `${displayAnswer(answer)} 命中题干要求。`;
  return "逐个选项都要回到题干要求和底层原则。";
}

function summarizeExclusions(optionAnalysis, answer, questionType = "") {
  const items = Array.isArray(optionAnalysis) ? optionAnalysis : [];
  const rejected = items
    .filter(item => {
      const label = cleanText(item?.label).toUpperCase();
      return label && !answerMatchesLabel(answer, label);
    })
    .map(item => {
      const label = cleanText(item?.label).toUpperCase();
      const reason = cleanText(item?.reason, "没有满足题干的核心标准。");
      return `${label} 不选：${reason}`;
    })
    .slice(0, 5);
  if (rejected.length) return rejected.join("；");

  return "";
}

function inferQuestionFocus(questionText, answerText, isNegative) {
  const text = `${questionText}\n${answerText}`;
  if (/标准|规范|规则|准则|尺度|衡量|质量|评价|指标/.test(text)) {
    return {
      domain: "质检验货",
      title: "拿质检尺验货",
      concept: "衡量尺度",
      correctRole: "质检尺/验收标准",
      wrongRoles: ["贴标签动作", "进货来源", "货架分区", "加工步骤"]
    };
  }
  if (/采集|收集|来源|获取|爬取|问卷|传感器/.test(text)) {
    return {
      domain: "进货入库",
      title: "从仓库进原料",
      concept: "数据来源",
      correctRole: "进货入口/收货单",
      wrongRoles: ["贴好的标签", "质检尺", "货架分类", "加工机器"]
    };
  }
  if (/标注|标签|注释|人工标|标记/.test(text)) {
    return {
      domain: "贴标签",
      title: "给商品贴名牌",
      concept: "命名动作",
      correctRole: "贴标签的人",
      wrongRoles: ["进货车", "质检尺", "货架分区", "成品报告"]
    };
  }
  if (/分类|类别|分组|聚类|归类/.test(text)) {
    return {
      domain: "货架分拣",
      title: "把货物放进货架",
      concept: "分到类别",
      correctRole: "分拣货架/分类篮",
      wrongRoles: ["进货入口", "质检尺", "贴标签动作", "清洗水槽"]
    };
  }
  if (/清洗|去重|缺失|异常|噪声|预处理/.test(text)) {
    return {
      domain: "洗菜备菜",
      title: "把菜洗干净再下锅",
      concept: "去掉脏东西",
      correctRole: "洗菜水槽/挑拣筐",
      wrongRoles: ["菜谱", "餐桌分类", "采购车", "评分表"]
    };
  }
  if (/训练|学习|模型|算法|预测|回归|识别/.test(text)) {
    return {
      domain: "教学生做题",
      title: "老师带学生刷例题",
      concept: "学会判断",
      correctRole: "被训练的学生/练习本",
      wrongRoles: ["成绩单", "教材目录", "入学名单", "考场座位"]
    };
  }
  return {
    domain: isNegative ? "安检找违禁品" : "钥匙开锁",
    title: isNegative ? "安检员找不合规物品" : "用钥匙开对锁",
    concept: isNegative ? "找反例" : "找匹配项",
    correctRole: isNegative ? "警报响起的违禁品" : "能打开题干这把锁的钥匙",
    wrongRoles: isNegative ? ["正常行李", "通行证", "安全托盘", "登记表"] : ["形状相似的假钥匙", "门牌", "钥匙串", "说明书"]
  };
}

function buildMetaphor({ questionText, answer, answerText, choices, isNegative, rule, principle }) {
  const focus = inferQuestionFocus(questionText, answerText, isNegative);
  const normalizedAnswer = cleanText(answer).toUpperCase();
  const optionRole = (choiceText, fallbackRole) => {
    const text = cleanText(choiceText);
    if (/标准|规范|规则|准则|尺度|指标|质量/.test(text)) return "质检尺/验收标准";
    if (/标注|标签|标记|注释/.test(text)) return "贴标签动作";
    if (/采集|收集|来源|获取|爬取|问卷|传感器/.test(text)) return "进货来源/收货入口";
    if (/分类|类别|分组|聚类|归类/.test(text)) return "货架分区/分拣篮";
    if (/清洗|去重|缺失|异常|噪声|预处理/.test(text)) return "洗菜水槽/挑拣筐";
    if (/训练|学习|模型|算法|预测|回归|识别/.test(text)) return "练题学生/训练本";
    if (/评估|评价|测试|准确率|召回率|F1|考试|得分/.test(text)) return "考试成绩单/评分表";
    return fallbackRole;
  };
  const roles = (choices.length ? choices : [{ label: normalizedAnswer, text: answerText || "正确项" }]).map((choice, index) => {
    const isCorrect = answerMatchesLabel(normalizedAnswer, choice.label);
    const fallbackWrongRole = focus.wrongRoles[index % focus.wrongRoles.length] || "干扰道具";
    const role = isCorrect ? optionRole(choice.text, focus.correctRole) : optionRole(choice.text, fallbackWrongRole);
    return {
      label: choice.label,
      text: cleanText(choice.text, answerMatchesLabel(normalizedAnswer, choice.label) ? answerText : "选项"),
      role,
      visual: isCorrect
        ? `${role}发光，表示它正好回答“${focus.concept}”`
        : `${role}放在旁边，提醒它只是干扰`
    };
  });
  const answerRole = roles.find(role => answerMatchesLabel(normalizedAnswer, role.label))?.role || focus.correctRole;
  const frame = `把这题想成“${focus.domain}”：题干问的是“${focus.concept}”，不是让你背抽象词。`;
  const memoryRule = `看到题干核心词，先问它在场景里要找什么道具；能承担“${focus.concept}”的，就是${answerRole}。`;
  const abstractRelation = `题干的核心关系是：从选项里找出能承担“${focus.concept}”这个功能/动作的对象。`;
  const analogy = `把题目想成“${focus.domain}”，选项不是文字，而是场景里的不同道具或动作。`;
  const whyFit = `${focus.domain}这个场景保留了原题关系：题干提出功能需求，选项负责匹配或不匹配这个功能。`;
  const reverseAnswer = `考试时先问“题干到底要找${focus.concept}吗？”再选那个在场景里真正承担这个功能的道具。`;
  const imageScene = [
    `一个清爽的${focus.domain}小场景。`,
    `中央是${answerRole}发光，旁边摆着${roles.filter(role => !answerMatchesLabel(normalizedAnswer, role.label)).map(role => role.role).slice(0, 3).join("、") || "几个干扰道具"}。`,
    `画面用箭头表现：题干问题 -> ${focus.concept} -> ${answerRole}。`,
    rule ? `底部只写大字提示“${rule.slice(0, 22)}”。` : "底部只写一个短提示，不泄露答案字母。"
  ].join("");
  return {
    domain: focus.domain,
    title: focus.title,
    frame,
    concept: focus.concept,
    abstractRelation,
    analogy,
    whyFit,
    reverseAnswer,
    roles,
    answerVisual: `${normalizedAnswer} 对应${answerRole}，因为它承担了“${focus.concept}”这个动作/功能。`,
    memoryRule,
    imageScene,
    recallQuestion: `看图先说：题干要找的“${focus.concept}”在画面里是哪一个道具？为什么？`,
    principle: cleanText(principle),
    rule: cleanText(rule)
  };
}

function buildStudyText({ questionText, answer, questionType: inputQuestionType, manualHint }) {
  const normalizedAnswer = String(answer || "").trim().toUpperCase();
  const answerText = extractAnswerChoice(questionText, normalizedAnswer);
  const choices = extractChoices(questionText);
  const stem = firstQuestionLine(questionText);
  const explicitQuestionType = normalizeQuestionType(inputQuestionType, questionText);
  const isNegative = /不属于|不正确|错误|不能|不是|不应|禁止/.test(questionText);
  const leakPattern = /竞争对手|出售|分享|泄露|泄密|商业秘密|雇主|客户/.test(answerText + questionText);

  if (leakPattern) {
    const topic = "职业道德边界";
    const questionType = explicitQuestionType || "反向判断题";
    const principle = "职业道德的底层，是保护受托关系中的信任、安全和利益。";
    const whyAnswer = `选 ${normalizedAnswer}，因为把开发中的项目交给竞争对手，本质是泄密和背叛受托关系。它直接损害雇主与客户的利益，所以不属于应遵守的道德准则。`;
    const rule = "职业道德题先问：这个行为是在维护信任，还是在背叛信任？";
    const keywords = ["正在开发", "出售/分享", "竞争对手", "泄密"];
    const explanation = "这题考的是职业道德里最基本的边界：认真负责、保护客户、发现风险及时处理都属于正向行为；把项目交给竞争对手会伤害雇主和客户，属于泄密。";
    const hook = "看到“正在开发”“出售/分享”“竞争对手”，直接联想到泄密。";
    const scene = "一个人抱着写有“未完成项目”的保险箱，偷偷递给门牌写着“竞争对手”的人，身后客户和老板亮起红色警报。";
    const sentence = "保护客户是道德，把项目给竞争对手是泄密，选 " + normalizedAnswer + "。";
    const metaphor = {
      domain: "信任保险箱",
      title: "把项目当成保险箱",
      frame: "把职业道德想成守保险箱：认真负责、保护客户、揭露威胁，都是守门；把项目给竞争对手，就是把保险箱钥匙递出去。",
      concept: "维护受托信任",
      abstractRelation: "题干在问：哪些行为维护受托信任，哪个行为破坏受托信任。",
      analogy: "把项目和客户利益想成保险箱，职业道德就是守住保险箱的门锁。",
      whyFit: "保险箱对应受托项目，守门对应保护客户和雇主利益，递钥匙对应泄密给竞争对手，关系一一对应。",
      reverseAnswer: "看到谁把钥匙递给外人，就反推出它破坏信任，因此是“不属于职业道德”的选项。",
      roles: choices.map(choice => ({
        label: choice.label,
        text: choice.text,
        role: answerMatchesLabel(normalizedAnswer, choice.label) ? "把保险箱递给竞争对手的人" : "守住保险箱的护栏",
        visual: answerMatchesLabel(normalizedAnswer, choice.label) ? "红色警报亮起" : "护栏发出绿色光"
      })),
      answerVisual: `${normalizedAnswer} 是红色警报，因为它把受托项目交出去了。`,
      memoryRule: "职业道德题先看这个行为是在守保险箱，还是把钥匙递给外人。",
      imageScene: "一个写着“项目/客户利益”的保险箱在画面中央，三个绿色护栏守着它，另一个人把钥匙递向写着“竞争对手”的门，红色警报响起。不要写答案字母。",
      recallQuestion: "看图先说：谁在守保险箱，谁把钥匙递出去了？这破坏了什么原则？",
      principle,
      rule
    };
    return {
      topic,
      questionType,
      principle,
      whyAnswer,
      optionAnalysis: choices.map(choice => ({
        ...choice,
        verdict: answerMatchesLabel(normalizedAnswer, choice.label) ? "破坏信任" : "维护信任",
        reason:
          answerMatchesLabel(normalizedAnswer, choice.label)
            ? "把受托项目交给竞争对手，造成泄密和利益损害。"
            : choice.label === "A"
              ? "认真负责是在履行受托职责。"
              : choice.label === "B"
                ? "维护雇主和客户利益是在保护受托关系。"
                : "发现威胁后揭露，是在保护系统与公众安全。"
      })),
      rule,
      keywords,
      explanation,
      hook,
      scene,
      recallQuestion: "这幅“交出保险箱”的画面破坏了什么原则？应该选哪个选项？",
      sentence,
      metaphor,
      steps: makeThreeSteps({
        topic,
        questionType,
        whatBody: "题干问“不属于”，本质是找破坏职业道德边界的行为。",
        principle,
        whyAnswer,
        optionSummary: "A/B/D 都是在维护职责、客户或安全；C 是把项目交给竞争对手，属于泄密。",
        rule,
        keywords,
        hook,
        scene,
        sentence,
        answer: normalizedAnswer,
        metaphor
      }),
      reviewPages: makeReviewPages({
        topic,
        questionType,
        whatBody: "题干问“不属于”，本质是找破坏职业道德边界的行为。",
        principle,
        whyAnswer,
        optionSummary: "A/B/D 都是在维护职责、客户或安全；C 是把项目交给竞争对手，属于泄密。",
        rule,
        keywords,
        hook,
      scene,
      recallQuestion: "这幅“交出保险箱”的画面破坏了什么原则？应该选哪个选项？",
      sentence,
      answer: normalizedAnswer,
      metaphor
    }),
    ...makeSimpleStudy({
      questionText,
      answer: normalizedAnswer,
      answerText,
      questionType,
      principle,
      whyAnswer,
      rule,
      hook
    })
    };
  }

  const answerPart = answerText ? `正确项“${answerText}”` : `正确答案 ${normalizedAnswer}`;
  const direction = isNegative ? "题目在找反例，不是在找最像正确原则的选项。" : "题目在找最贴近概念定义的选项。";
  const manual = cleanText(manualHint);
  const topic = stem.replace(/^\d+[.、\s]*/, "").slice(0, 22);
  const questionType = explicitQuestionType || (isNegative ? "反向判断题" : "正向判断题");
  const principle = manual || `先确定题干要求，再用概念定义检验每个选项；${isNegative ? "反向题要找破坏规则的反例。" : "正向题要找最符合定义的选项。"}`;
  const whyAnswer = `${answerPart} 与题干要求最匹配。${direction}`;
  const rule = isNegative ? "先圈出题干里的“不/错误/不能”，再找唯一破坏原则的选项。" : "先说出概念定义，再选与定义重合度最高的选项。";
  const keywords = isNegative ? ["不属于", "不正确", "反例", normalizedAnswer] : ["概念定义", "核心条件", normalizedAnswer];
  const explanation = manual || `这题先看题干关键词，再对照选项。${direction} ${answerPart} 是本题要抓住的核心。`;
  const hook = answerText ? `看到“${answerText.slice(0, 18)}”，就把它和答案 ${normalizedAnswer} 绑定。` : `看到题干核心词，就先回到答案 ${normalizedAnswer}。`;
  const scene = answerText ? `把答案画成一个大标签“${normalizedAnswer}”，旁边只保留关键词“${answerText.slice(0, 18)}”，其他选项像灰色噪音一样退到背景里。` : `把答案 ${normalizedAnswer} 想成一个醒目的路标，题干关键词一路指向它。`;
  const sentence = answerText ? `${answerText.slice(0, 24)}，记住选 ${normalizedAnswer}。` : `抓关键词，答案选 ${normalizedAnswer}。`;
  const metaphor = buildMetaphor({
    questionText,
    answer: normalizedAnswer,
    answerText,
    choices,
    isNegative,
    rule,
    principle
  });

  return {
    topic,
    questionType,
    principle,
    whyAnswer,
    optionAnalysis: choices.map(choice => ({
      ...choice,
      verdict: answerMatchesLabel(normalizedAnswer, choice.label) ? "正确项" : "干扰项",
      reason: answerMatchesLabel(normalizedAnswer, choice.label) ? "最符合题干要求。" : "与题干要求或核心定义不完全匹配。"
    })),
    rule,
    keywords,
    explanation,
    hook,
    scene,
    recallQuestion: "只看记忆画面，说出底层原则、判断规则和正确选项。",
    sentence,
    metaphor,
    ...makeSimpleStudy({
      questionText,
      answer: normalizedAnswer,
      answerText,
      questionType,
      principle,
      whyAnswer,
      rule,
      hook
    }),
    steps: makeThreeSteps({
      topic,
      questionType,
      whatBody: `${questionType}。先看题干是在找“符合项”还是“反例”。`,
      principle,
      whyAnswer,
      optionSummary: summarizeOptions(choices, normalizedAnswer),
      rule,
      keywords,
      hook,
      scene,
      sentence,
      answer: normalizedAnswer,
      metaphor
    }),
    reviewPages: makeReviewPages({
      topic,
      questionType,
      whatBody: `${questionType}。先看题干是在找“符合项”还是“反例”。`,
      principle,
      whyAnswer,
      optionSummary: summarizeOptions(choices, normalizedAnswer),
      rule,
      keywords,
      hook,
      scene,
      recallQuestion: "只看记忆画面，说出底层原则、判断规则和正确选项。",
      sentence,
      answer: normalizedAnswer,
      metaphor
    })
  };
}

function extractJsonObject(text) {
  const raw = cleanText(text);
  if (!raw) throw new Error("文本模型返回为空。");
  try {
    return JSON.parse(raw);
  } catch {
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start === -1 || end === -1 || end <= start) throw new Error("文本模型没有返回 JSON。");
    return JSON.parse(raw.slice(start, end + 1));
  }
}

function normalizeStringArray(value, fallback = []) {
  if (!Array.isArray(value)) return fallback;
  return value.map(item => cleanText(item)).filter(Boolean).slice(0, 8);
}

function normalizeOptionAnalysis(value, choices, answer) {
  const byLabel = new Map();
  if (Array.isArray(value)) {
    for (const item of value) {
      const label = cleanText(item?.label).toUpperCase();
      if (!label) continue;
      byLabel.set(label, {
        label,
        text: cleanText(item?.text),
        verdict: cleanText(item?.verdict, answerMatchesLabel(answer, label) ? "正确项" : "干扰项"),
        reason: cleanText(item?.reason, answerMatchesLabel(answer, label) ? "符合题干要求。" : "不符合题干要求。")
      });
    }
  }
  if (!choices.length) return [...byLabel.values()];
  return choices.map(choice => ({
    label: choice.label,
    text: cleanText(byLabel.get(choice.label)?.text, choice.text),
    verdict: cleanText(byLabel.get(choice.label)?.verdict, answerMatchesLabel(answer, choice.label) ? "正确项" : "干扰项"),
    reason: cleanText(byLabel.get(choice.label)?.reason, answerMatchesLabel(answer, choice.label) ? "符合题干要求。" : "不符合题干要求。")
  }));
}

function normalizeSteps(value, fallback) {
  const labels = ["考什么", "怎么判断", "怎么记住"];
  const fallbackSteps = Array.isArray(fallback.steps) ? fallback.steps : [];
  const inputSteps = Array.isArray(value) ? value : [];
  return labels.map((label, index) => {
    const item = inputSteps[index] && typeof inputSteps[index] === "object" ? inputSteps[index] : {};
    const fallbackItem = fallbackSteps[index] || {};
    return {
      label,
      title: cleanText(item.title, fallbackItem.title || label),
      body: cleanText(item.body, fallbackItem.body || ""),
      chips: normalizeStringArray(item.chips, fallbackItem.chips || []).slice(0, 4)
    };
  });
}

function normalizeReviewPages(value, fallback) {
  const labels = ["讲透", "类比抓手", "记忆图"];
  const fallbackPages = Array.isArray(fallback.reviewPages) ? fallback.reviewPages : [];
  const inputPages = Array.isArray(value) ? value : [];
  return labels.map((label, index) => {
    const item = inputPages[index] && typeof inputPages[index] === "object" ? inputPages[index] : {};
    const fallbackItem = fallbackPages[index] || {};
    return {
      label,
      title: cleanText(item.title, fallbackItem.title || label),
      body: cleanText(item.body, fallbackItem.body || ""),
      chips: normalizeStringArray(item.chips, fallbackItem.chips || []).slice(0, 4),
      kind: index === 2 ? "image" : cleanText(item.kind || fallbackItem.kind)
    };
  });
}

function normalizeMetaphor(value, fallback = {}) {
  const item = value && typeof value === "object" ? value : {};
  const fallbackItem = fallback && typeof fallback === "object" ? fallback : {};
  const rawRoles = Array.isArray(item.roles) && item.roles.length ? item.roles : fallbackItem.roles;
  const roles = Array.isArray(rawRoles) ? rawRoles : [];
  return {
    domain: cleanText(item.domain, fallbackItem.domain),
    title: cleanText(item.title, fallbackItem.title || fallbackItem.domain || "类比抓手"),
    frame: cleanText(item.frame, fallbackItem.frame),
    concept: cleanText(item.concept, fallbackItem.concept),
    abstractRelation: cleanText(item.abstractRelation, fallbackItem.abstractRelation || fallbackItem.concept),
    analogy: cleanText(item.analogy, fallbackItem.analogy || fallbackItem.frame),
    whyFit: cleanText(item.whyFit, fallbackItem.whyFit || fallbackItem.answerVisual),
    reverseAnswer: cleanText(item.reverseAnswer, fallbackItem.reverseAnswer || fallbackItem.memoryRule),
    roles: roles.map(role => ({
      label: cleanText(role?.label).toUpperCase(),
      text: cleanText(role?.text),
      role: cleanText(role?.role),
      visual: cleanText(role?.visual)
    })).filter(role => role.label || role.text || role.role).slice(0, 8),
    answerVisual: cleanText(item.answerVisual, fallbackItem.answerVisual),
    memoryRule: cleanText(item.memoryRule, fallbackItem.memoryRule),
    imageScene: cleanText(item.imageScene, fallbackItem.imageScene),
    recallQuestion: cleanText(item.recallQuestion, fallbackItem.recallQuestion),
    principle: cleanText(item.principle, fallbackItem.principle),
    rule: cleanText(item.rule, fallbackItem.rule)
  };
}

function normalizeModelStudyText(modelOutput, fallback, { questionText, answer }) {
  const choices = extractChoices(questionText);
  const metaphor = normalizeMetaphor(modelOutput.metaphor, fallback.metaphor);
  const normalizedQuestionType = normalizeQuestionType(modelOutput.questionType || fallback.questionType, questionText);
  const optionAnalysis = normalizeOptionAnalysis(modelOutput.optionAnalysis, choices, answer);
  const excludeReason = cleanText(modelOutput.excludeReason, fallback.excludeReason || summarizeExclusions(optionAnalysis, answer, normalizedQuestionType));
  const simpleStudy = {
    essence: cleanText(modelOutput.essence),
    directAnswer: cleanText(modelOutput.directAnswer),
    relation: cleanText(modelOutput.relation),
    memoryTip: cleanText(modelOutput.memoryTip),
    excludeReason
  };

  const stem = firstQuestionLine(questionText).replace(/[?？。]*$/, "");
  const invalidSimpleValues = Object.entries(simpleStudy)
    .filter(([key, value]) => {
      if (key === "excludeReason" && !/^(多选题|判断题)$/.test(normalizedQuestionType)) return false;
      if (!value) return true;
      if (/等同于|复用|题目到底在问什么|一句大白话|正确答案之间靠什么关系|最容易背/.test(value)) return true;
      if (/^这题本质是在问[:：]/.test(value)) return true;
      if (stem && value.includes(stem.slice(0, 18))) return true;
      return false;
    })
    .map(([key]) => key);
  if (invalidSimpleValues.length) {
    throw userError(`文本模型没有给出有效的四句分析/排除理由：${invalidSimpleValues.join(", ")}。请换文本模型或重试。`);
  }

  const reviewPages = normalizeReviewPages(modelOutput.reviewPages, {
    ...fallback,
    reviewPages: makeReviewPages({
      topic: cleanText(modelOutput.topic, fallback.topic),
      questionType: cleanText(modelOutput.questionType, fallback.questionType),
      whatBody: cleanText(modelOutput.explanation, fallback.explanation),
      principle: cleanText(modelOutput.principle, fallback.principle),
      whyAnswer: cleanText(modelOutput.whyAnswer, fallback.whyAnswer),
      optionSummary: summarizeOptions(choices, answer),
      rule: cleanText(modelOutput.rule, fallback.rule),
      keywords: normalizeStringArray(modelOutput.keywords, fallback.keywords),
      hook: cleanText(modelOutput.hook, fallback.hook),
      scene: cleanText(modelOutput.scene, fallback.scene),
      recallQuestion: cleanText(modelOutput.recallQuestion, fallback.recallQuestion),
      sentence: cleanText(modelOutput.sentence, fallback.sentence),
      answer,
      metaphor
    })
  });
  return {
    topic: cleanText(modelOutput.topic, fallback.topic).slice(0, 32),
    questionType: cleanText(modelOutput.questionType, fallback.questionType),
    ...simpleStudy,
    principle: cleanText(modelOutput.principle, fallback.principle),
    whyAnswer: cleanText(modelOutput.whyAnswer, fallback.whyAnswer),
    optionAnalysis,
    rule: cleanText(modelOutput.rule, fallback.rule),
    keywords: normalizeStringArray(modelOutput.keywords, fallback.keywords),
    explanation: cleanText(modelOutput.explanation, fallback.explanation),
    hook: cleanText(modelOutput.hook, fallback.hook),
    scene: cleanText(modelOutput.scene, fallback.scene),
    recallQuestion: cleanText(modelOutput.recallQuestion, fallback.recallQuestion),
    sentence: cleanText(modelOutput.sentence, fallback.sentence),
    metaphor,
    steps: normalizeSteps(modelOutput.steps, fallback),
    reviewPages
  };
}

function buildAnalysisPrompt({ questionText, answer, questionType, manualHint }) {
  const choices = extractChoices(questionText);
  const normalizedQuestionType = normalizeQuestionType(questionType, questionText) || (choices.length ? "单选题" : "判断题");
  const typeGuidance = {
    "单选题": [
      "单选题解释标准：核心是找最贴近题干核心条件的一项。",
      "本质要讲题干在找哪个核心条件；答案要讲为什么这个选项最贴；关联要讲关键词如何指向答案；记法要讲下次怎么抓最贴项。"
    ],
    "多选题": [
      "多选题解释标准：核心不是找最优项，而是用同一个标准逐项过筛。",
      "本质要讲筛选标准；答案必须列出全部正确项，并说明它们共同满足什么条件；关联要讲每个正确项怎样连上题干标准，错误项卡在哪里；excludeReason 必须讲清楚未选项为什么不选；记法要提醒先定标准、逐项打勾，防漏选和沾边项。"
    ],
    "判断题": [
      "判断题解释标准：核心是检查一句话有没有和原理完全对齐。",
      "本质要讲在查主体、范围、条件、因果、顺序或绝对化；答案必须直接说正确/错误。若错误，要指出错因并给出一句改正说法；若正确，要讲成立条件为什么完整。excludeReason 必须讲为什么不判成相反答案。记法要教下次先圈绝对词、范围词、因果词。"
    ]
  }[normalizedQuestionType];
  return [
    "你是一个考试突击教练，擅长把任何题型拆成最容易记住的大白话。",
    "用户会提供 OCR 题目文字和正确答案。正确答案已经给定，你不要重新猜答案，也不要质疑答案；你的任务是解释为什么这个答案成立。",
    `本题题型：${normalizedQuestionType}。请按这个题型解释，不要套错单选题话术。`,
    ...typeGuidance,
    "请从第一性原理拆题，但最终优先压成四句大白话：本质、答案、关联、记法。",
    "不要写教材式长解析，不要堆概念，不要为了漂亮硬凑类比。",
    "输出必须是严格 JSON，不能包含 Markdown，不能包含代码块，不能包含 JSON 外的解释。",
    "JSON 结构必须完全符合：",
    JSON.stringify({
      topic: "考点标题，12字以内优先",
      questionType: normalizedQuestionType,
      essence: "本质：这题不是考名词，是考你能不能看出题干在找哪个核心条件。",
      directAnswer: "答案：选 B，因为 B 正好满足这个核心条件，其他项只是沾边。",
      relation: "关联：题干关键词越直接指向这个条件，和答案的关联度就越高。",
      excludeReason: "排除：A/D 不选，因为它们只沾到关键词，没有满足题干的核心条件。",
      memoryTip: "记法：先抓题干要找的功能，再选最像这把钥匙的选项。",
      metaphor: {
        domain: "生活场景，例如质检验货/进货入库/贴标签/货架分拣/洗菜备菜/教学生做题",
        title: "一句画面标题，例如拿质检尺验货",
        frame: "一句话说明：把这题想成什么场景，题干到底在找什么功能",
        concept: "题干要找的抽象功能，例如衡量尺度/数据来源/命名动作/分到类别",
        abstractRelation: "抽象关系：题干真正考的动作关系，例如A支撑B/A约束B/A衡量B/A导致B",
        analogy: "类比抓手：用一个熟悉场景复刻这个关系，不能只写漂亮话",
        whyFit: "为什么这个类比准：逐点说明类比里的元素如何对应题干关系",
        reverseAnswer: "反推答案：考试时凭这个类比如何推出正确项",
        roles: [
          { label: "A", text: "选项原文", role: "这个选项在类比场景里的道具或动作", visual: "画面中怎么表现它" }
        ],
        answerVisual: "正确项在画面中为什么发光，但不要泄露答案字母",
        memoryRule: "用类比抓手压出来的判断句，看题干关键词怎么找正确道具",
        imageScene: "第三页图片生成要用的完整画面描述，必须来自同一个类比抓手",
        recallQuestion: "只看图时问自己的问题，不要直接泄露答案字母"
      },
      reviewPages: [
        { label: "本质", title: "这题问啥", body: "这题不是考名词，是考你能不能看出题干在找哪个核心条件。", chips: ["本质"] },
        { label: "答案", title: "直接答案", body: "答案选 B，因为 B 正好满足这个核心条件，其他项只是沾边。", chips: ["答案"] },
        { label: "关联", title: "为什么连得上", body: "题干关键词越直接指向这个条件，和答案的关联度就越高。", chips: ["关联"] },
        { label: "记法", title: "怎么记", body: "先抓题干要找的功能，再选最像这把钥匙的选项。", chips: ["记法"] }
      ],
      steps: [
        { label: "考什么", title: "考点/题型", body: "这题考什么，以及题干动作是什么", chips: ["考点", "题型", "陷阱词"] },
        { label: "怎么判断", title: "底层原则", body: "用一句原则解释为什么正确项成立，为什么其他项不成立", chips: ["答案", "原则", "排除"] },
        { label: "怎么记住", title: "秒杀规则", body: "下次看到哪些关键词怎么秒杀，并给出脑内画面", chips: ["关键词1", "关键词2", "画面"] }
      ],
      principle: "底层原则，用一句人话讲清楚",
      whyAnswer: "为什么正确答案成立，必须结合题干和正确选项",
      optionAnalysis: [
        { label: "A", text: "选项原文", verdict: "正确项/干扰项/维护原则/破坏原则", reason: "为什么" }
      ],
      rule: "下次遇到类似题的秒杀判断规则",
      keywords: ["关键词1", "关键词2", "关键词3"],
      explanation: "白话解释",
      hook: "答案抓手，必须来自 metaphor.memoryRule",
      scene: "脑内记忆画面，必须来自 metaphor.imageScene，不能直接泄露答案字母",
      recallQuestion: "只看图时应该问自己的问题，不能直接泄露答案字母",
      sentence: "一句话速背，可以包含答案字母"
    }, null, 2),
    "",
    `题型：${normalizedQuestionType}`,
    `正确答案：${answer}`,
    `题目文字：\n${questionText}`,
    choices.length ? `选项：\n${choices.map(choice => `${choice.label}. ${choice.text}`).join("\n")}` : "",
    manualHint ? `用户额外提示：${manualHint}` : "",
    "",
    "重要约束：",
    "1. essence/directAnswer/relation/memoryTip 必须全部填写，每项只写 1 句，最多 45 个汉字左右。",
    "2. directAnswer 必须直接讲答案，可以包含正确答案字母。",
    "3. relation 要讲“题干关键词”和“答案”之间的关联度，不要泛泛而谈。",
    "4. memoryTip 要像给朋友考前突击，不要像教材定义。",
    "5. reviewPages 必须刚好 4 项，label 必须依次是“本质”“答案”“关联”“记法”，body 分别复用四句。",
    "6. optionAnalysis 可以简短，但选择题必须覆盖题目中出现的每个选项；多选题要标出每项该选/不该选及原因。",
    "7. 禁止把题干换个说法当本质；本质必须讲出底层判断逻辑，例如“考核心条件/考边界/考因果/考流程位置/考正反例”。",
    "8. 判断题如果答案是错误，whyAnswer 或 directAnswer 必须指出错因，并给一句“应改为……”的正确说法。",
    "9. 多选题和判断题的 excludeReason 必须填写：多选题写未选项卡在哪个条件上；判断题写为什么不判相反答案。",
    "10. 如果 OCR 有轻微错字，按最合理题意解释，但不要编造题目没有的信息。"
  ].filter(Boolean).join("\n");
}

async function generateWithTextApi({
  questionText,
  answer,
  questionType,
  manualHint,
  fallbackStudyText,
  apiKeyFromRequest,
  baseUrlFromRequest,
  modelFromRequest
}) {
  const apiKey = cleanText(apiKeyFromRequest || process.env.APINEBULA_TEXT_API_KEY || process.env.APINEBULA_API_KEY);
  if (!apiKey) throw userError("生成本质分析需要文本 API 密钥。请先在接口设置里保存文本密钥。");

  const baseUrl = cleanBaseUrl(baseUrlFromRequest || process.env.APINEBULA_BASE_URL);
  const model = cleanText(modelFromRequest || process.env.APINEBULA_TEXT_MODEL, "gpt-5.5");
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "authorization": `Bearer ${apiKey}`,
      "content-type": "application/json"
    },
    body: JSON.stringify({
      model,
      messages: [
        {
          role: "system",
          content: "你只输出严格 JSON。你是中文考试突击教练，必须调用推理能力把题拆成四句：本质、答案、关联、记法。禁止复述题干冒充本质。"
        },
        {
          role: "user",
          content: buildAnalysisPrompt({ questionText, answer, questionType, manualHint })
        }
      ],
      temperature: 0.25,
      response_format: { type: "json_object" }
    })
  });

  const raw = await response.text();
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    throw new Error(`文本接口返回非 JSON：${raw.slice(0, 180)}`);
  }
  if (!response.ok) {
    const message = payload?.error?.message || payload?.message || response.statusText;
    throw new Error(`文本接口失败：${message}`);
  }

  const content =
    payload?.choices?.[0]?.message?.content ||
    payload?.output_text ||
    payload?.data?.[0]?.content ||
    payload?.content;
  const modelOutput = typeof content === "string" ? extractJsonObject(content) : content;
  if (!modelOutput || typeof modelOutput !== "object") throw new Error("文本模型返回格式不正确。");

  return {
    studyText: normalizeModelStudyText(modelOutput, fallbackStudyText, { questionText, answer }),
    source: "api",
    model
  };
}

async function testTextApi({ baseUrl, apiKey, model }) {
  const key = cleanText(apiKey || process.env.APINEBULA_TEXT_API_KEY || process.env.APINEBULA_API_KEY);
  if (!key) return { ok: false, message: "未填写文本 API 密钥。" };

  const response = await fetch(`${cleanBaseUrl(baseUrl || process.env.APINEBULA_BASE_URL)}/chat/completions`, {
    method: "POST",
    headers: {
      "authorization": `Bearer ${key}`,
      "content-type": "application/json"
    },
    body: JSON.stringify({
      model: cleanText(model || process.env.APINEBULA_TEXT_MODEL, "gpt-5.5"),
      messages: [{ role: "user", content: "回复 OK" }],
      temperature: 0
    })
  });
  const raw = await response.text();
  if (!response.ok) {
    let payload;
    try {
      payload = JSON.parse(raw);
    } catch {
      payload = {};
    }
    return { ok: false, message: payload?.error?.message || payload?.message || response.statusText };
  }
  return { ok: true, message: "文本模型可用。" };
}

async function testImageApi({ baseUrl, apiKey, model }) {
  const key = cleanText(apiKey || process.env.APINEBULA_IMAGE_API_KEY || process.env.APINEBULA_API_KEY);
  if (!key) return { ok: false, message: "未填写图片 API 密钥。" };

  const response = await fetch(`${cleanBaseUrl(baseUrl || process.env.APINEBULA_BASE_URL)}/images/generations`, {
    method: "POST",
    headers: {
      "authorization": `Bearer ${key}`,
      "content-type": "application/json"
    },
    body: JSON.stringify({
      model: cleanText(model || process.env.APINEBULA_IMAGE_MODEL, "gpt-image-2"),
      prompt: "生成一张极简白底绿色对勾图标，不要文字。",
      n: 1,
      size: "1024x1024",
      response_format: "b64_json"
    })
  });
  const raw = await response.text();
  if (!response.ok) {
    let payload;
    try {
      payload = JSON.parse(raw);
    } catch {
      payload = {};
    }
    return { ok: false, message: payload?.error?.message || payload?.message || response.statusText };
  }
  return { ok: true, message: "图片模型可用，测试已调用一次图片生成。" };
}

function buildImagePrompt(card, imageStyle = DEFAULT_IMAGE_STYLE) {
  const metaphor = card.metaphor && typeof card.metaphor === "object" ? card.metaphor : {};
  const roles = Array.isArray(metaphor.roles)
    ? metaphor.roles.map(role => `${role.label || ""} ${role.text || ""} -> ${role.role || role.visual || ""}`.trim()).filter(Boolean)
    : [];
  const pages = Array.isArray(card.reviewPages)
    ? card.reviewPages.map(page => `${page.label || ""}：${page.title || ""} ${page.body || ""}`.trim()).filter(Boolean)
    : [];
  const style = cleanText(imageStyle, DEFAULT_IMAGE_STYLE);
  return [
    "生成一张中文考试复习记忆卡片，不要复制原截图，不要复现原题排版，不要使用密集小字。",
    `统一图片风格：${style}`,
    "画面比例 4:5，像一张可收藏的学习贴纸卡，边角柔和，构图干净，有轻漫画和可爱信息图气质。",
    "中心必须是清晰的视觉记忆画面：严格沿用下方“类比抓手”，用角色、道具、表情和考点符号来表达底层逻辑，不能只是装饰。",
    "中文文字要少而大，必须可读。不要出现水印、二维码、乱码、英文说明。",
    "图片只做回忆线索，不得写出正确选项字母，不得直接写出最终答案，不得展示 A/B/C/D 选项列表。",
    `顶部只写一个简洁题目：${card.questionStem || card.topic}`,
    pages.length ? `三块内容：\n${pages.join("\n")}` : "",
    `类比抓手标题：${metaphor.title || card.rule}`,
    `类比场景：${metaphor.domain || ""}`,
    `抽象关系：${metaphor.abstractRelation || metaphor.concept || ""}`,
    `为什么这个类比准：${metaphor.whyFit || metaphor.answerVisual || ""}`,
    `如何反推答案：${metaphor.reverseAnswer || metaphor.memoryRule || card.rule}`,
    `题干要找的功能：${metaphor.concept || ""}`,
    roles.length ? `选项在画面里的角色：\n${roles.join("\n")}` : "",
    `必须画出的核心场景：${metaphor.imageScene || card.scene}`,
    `卡片主题：${card.topic}`,
    `底层原则：${card.principle}`,
    `判断规则：${metaphor.memoryRule || card.rule}`,
    `回忆问题：${metaphor.recallQuestion || card.recallQuestion}`,
    "版式要求：顶部只保留这一道题的简洁提问；中间画类比画面；底部写回忆问题。不要泄露答案。"
  ].join("\n");
}

function escapeXml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function wrapText(text, maxChars, maxLines = 4) {
  const clean = cleanText(text);
  const chunks = [];
  let line = "";
  for (const char of clean) {
    if (line.length >= maxChars || char === "\n") {
      chunks.push(line);
      line = char === "\n" ? "" : char;
      if (chunks.length >= maxLines) break;
    } else {
      line += char;
    }
  }
  if (line && chunks.length < maxLines) chunks.push(line);
  return chunks;
}

function fallbackSvg(card) {
  const metaphor = card.metaphor && typeof card.metaphor === "object" ? card.metaphor : {};
  const principle = wrapText(card.principle || card.explanation, 22, 3);
  const recallQuestion = wrapText(metaphor.recallQuestion || card.recallQuestion || "说出类比抓手、底层原则和正确选项。", 20, 2);
  const scene = wrapText(metaphor.imageScene || card.scene, 18, 3);
  const metaphorTitle = wrapText(metaphor.title || "类比抓手", 12, 1);
  const metaphorConcept = wrapText(metaphor.concept || card.rule || "题干要找什么", 14, 1);
  const roles = Array.isArray(metaphor.roles) ? metaphor.roles.slice(0, 4) : [];
  const title = wrapText(card.questionStem || card.topic, 16, 2);

  const textLines = (lines, x, y, size, color, lineHeight = size * 1.45) =>
    lines.map((line, index) => `<text x="${x}" y="${y + index * lineHeight}" font-size="${size}" fill="${color}">${escapeXml(line)}</text>`).join("");
  const roleCards = roles.map((role, index) => {
    const x = 128 + index * 194;
    const roleText = wrapText(role.role || role.visual || role.text, 7, 2);
    const fill = index % 2 === 0 ? "#f4fff9" : "#fff8df";
    const stroke = index % 2 === 0 ? "#bfeeda" : "#ffe3a1";
    return `
      <rect x="${x}" y="556" width="156" height="124" rx="20" fill="${fill}" stroke="${stroke}" stroke-width="3"/>
      <text x="${x + 78}" y="600" text-anchor="middle" font-size="34" font-weight="700" fill="#26704f" font-family="PingFang SC, Microsoft YaHei, sans-serif">${escapeXml(role.label || "")}</text>
      ${textLines(roleText, x + 18, 636, 21, "#493036", 28)}
    `;
  }).join("");

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1280" viewBox="0 0 1024 1280">
  <rect width="1024" height="1280" fill="#fff4f8"/>
  <rect x="52" y="52" width="920" height="1176" rx="34" fill="#fffdf9" stroke="#ffd6e3" stroke-width="4"/>
  <circle cx="108" cy="100" r="18" fill="#ffd2df"/>
  <circle cx="916" cy="112" r="24" fill="#c9f3df"/>
  <path d="M832 72 C846 44 888 52 890 86 C892 126 838 138 812 104 C798 84 810 62 832 72Z" fill="#ffe38f" opacity="0.8"/>
  <rect x="84" y="84" width="856" height="164" rx="24" fill="#ff8fb3"/>
  <text x="116" y="142" font-size="30" fill="#fff7cf" font-family="PingFang SC, Microsoft YaHei, sans-serif">题目</text>
  ${textLines(title, 116, 202, 44, "#ffffff", 52)}
  <circle cx="848" cy="166" r="66" fill="#ffffff" opacity="0.95"/>
  <text x="848" y="183" text-anchor="middle" font-size="42" font-weight="700" fill="#ffffff" font-family="PingFang SC, Microsoft YaHei, sans-serif">想</text>
  <text x="848" y="183" text-anchor="middle" font-size="42" font-weight="700" fill="#ff6f9f" font-family="PingFang SC, Microsoft YaHei, sans-serif">想</text>

  <rect x="84" y="286" width="856" height="590" rx="28" fill="#fff0f6" stroke="#ffc6d8" stroke-width="3"/>
  <circle cx="512" cy="438" r="72" fill="#ffd3e0"/>
  <path d="M438 440 C438 354 586 354 586 440 C584 506 548 544 512 544 C476 544 440 506 438 440Z" fill="#6d4a54"/>
  <circle cx="512" cy="454" r="58" fill="#ffe5d2"/>
  <circle cx="490" cy="452" r="7" fill="#493036"/>
  <circle cx="534" cy="452" r="7" fill="#493036"/>
  <path d="M494 484 C508 496 524 496 538 484" fill="none" stroke="#493036" stroke-width="5" stroke-linecap="round"/>
  <path d="M454 548 C486 518 538 518 570 548 L612 638 L412 638 Z" fill="#ff9fbd"/>
  <rect x="626" y="406" width="164" height="114" rx="20" fill="#fffdf9" stroke="#ffc6d8" stroke-width="4"/>
  ${textLines(metaphorTitle, 656, 474, 28, "#ff6f9f", 34)}
  <path d="M264 440 C280 408 326 418 328 456 C330 500 274 510 246 474 C230 452 242 428 264 440Z" fill="#c9f3df"/>
  <path d="M716 570 C728 548 762 554 764 580 C766 610 726 620 706 594 C694 578 702 562 716 570Z" fill="#ffe38f"/>
  <rect x="346" y="334" width="332" height="58" rx="18" fill="#ffffff" stroke="#ffc6d8" stroke-width="3"/>
  ${textLines(metaphorConcept, 386, 373, 26, "#7a3b51", 34)}
  ${roleCards}
  <text x="150" y="722" font-size="28" fill="#7a3b51" font-family="PingFang SC, Microsoft YaHei, sans-serif">类比画面：</text>
  ${textLines(scene, 150, 768, 30, "#7a3b51", 44)}

  <rect x="84" y="900" width="856" height="142" rx="22" fill="#fff8df" stroke="#ffe3a1" stroke-width="3"/>
  <text x="122" y="952" font-size="30" font-weight="700" fill="#9a5d00" font-family="PingFang SC, Microsoft YaHei, sans-serif">先回忆底层原则</text>
  ${textLines(principle, 122, 998, 28, "#493036", 38)}

  <rect x="84" y="1062" width="856" height="106" rx="22" fill="#f4fff9" stroke="#bfeeda" stroke-width="3"/>
  <text x="122" y="1108" font-size="28" font-weight="700" fill="#26704f" font-family="PingFang SC, Microsoft YaHei, sans-serif">再回答</text>
  ${textLines(recallQuestion, 270, 1108, 26, "#493036", 36)}

  <rect x="84" y="1194" width="856" height="54" rx="18" fill="#ff8fb3"/>
  <text x="512" y="1230" text-anchor="middle" font-size="28" fill="#ffffff" font-family="PingFang SC, Microsoft YaHei, sans-serif">先说原因，再翻答案</text>
</svg>`;
}

async function generateWithImageApi(card, { apiKeyFromRequest, baseUrlFromRequest, modelFromRequest, imageStyleFromRequest } = {}) {
  const apiKey = cleanText(apiKeyFromRequest || process.env.APINEBULA_IMAGE_API_KEY || process.env.APINEBULA_API_KEY);
  if (!apiKey) {
    return { imageBuffer: Buffer.from(fallbackSvg(card)), extension: "svg", source: "fallback" };
  }

  const baseUrl = cleanBaseUrl(baseUrlFromRequest || process.env.APINEBULA_BASE_URL);
  const model = cleanText(modelFromRequest || process.env.APINEBULA_IMAGE_MODEL, "gpt-image-2");
  const response = await fetch(`${baseUrl}/images/generations`, {
    method: "POST",
    headers: {
      "authorization": `Bearer ${apiKey}`,
      "content-type": "application/json"
    },
    body: JSON.stringify({
      model,
      prompt: buildImagePrompt(card, imageStyleFromRequest),
      n: 1,
      size: "1024x1024",
      response_format: "b64_json"
    })
  });

  const raw = await response.text();
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    throw new Error(`图片接口返回非 JSON：${raw.slice(0, 180)}`);
  }
  if (!response.ok) {
    const message = payload?.error?.message || payload?.message || response.statusText;
    throw new Error(`图片接口失败：${message}`);
  }

  const item = payload?.data?.[0] || payload?.output?.[0] || payload;
  const base64 =
    item?.b64_json ||
    item?.image?.b64_json ||
    item?.content?.find?.(part => part?.type === "image" && part?.b64_json)?.b64_json ||
    item?.content?.find?.(part => part?.image_base64)?.image_base64;

  if (base64) {
    return { imageBuffer: Buffer.from(base64, "base64"), extension: "png", source: "api" };
  }

  const imageUrl = item?.url || item?.image_url || item?.content?.find?.(part => part?.image_url)?.image_url;
  if (imageUrl) {
    const imageResponse = await fetch(imageUrl);
    if (!imageResponse.ok) throw new Error("图片 URL 下载失败。");
    const contentType = imageResponse.headers.get("content-type") || "";
    const extension = contentType.includes("webp") ? "webp" : contentType.includes("jpeg") ? "jpg" : "png";
    return { imageBuffer: Buffer.from(await imageResponse.arrayBuffer()), extension, source: "api" };
  }

  throw new Error("图片接口返回中没有可用图片。");
}

async function createCardFromInput(body) {
  const apiSettings = body.apiSettings && typeof body.apiSettings === "object" ? body.apiSettings : {};
  const requestTextApiKey = cleanText(apiSettings.textApiKey || apiSettings.apiKey || body.apiKey);
  const requestImageApiKey = cleanText(apiSettings.imageApiKey || apiSettings.apiKey || body.apiKey);
  const requestBaseUrl = cleanText(apiSettings.baseUrl);
  const requestTextModel = cleanText(apiSettings.textModel);
  const requestImageModel = cleanText(apiSettings.imageModel);
  const requestImageStyle = cleanText(apiSettings.imageStyle, DEFAULT_IMAGE_STYLE);
  const requestGenerateImage = apiSettings.generateImage !== false;
  const rawQuestionText = cleanText(body.questionText);
  const questionType = normalizeQuestionType(body.questionType, rawQuestionText) || "单选题";
  const detectedAnswer = extractAnswerFromText(rawQuestionText, questionType);
  const cleanedQuestionText = stripAnswerAndReviewNoise(rawQuestionText) || rawQuestionText;
  const questionText = normalizeOptionLabels(cleanedQuestionText);
  const questionStem = firstQuestionLine(questionText);
  const answer = normalizeAnswerValue(body.answer, questionType) || detectedAnswer;
  if (!questionText) {
    throw userError("请先提供题目文字，可以 OCR 后再手动修一下。");
  }
  if (questionType === "判断题") {
    if (!/^(正确|错误)$/.test(answer)) {
      throw userError("没有自动识别到判断题答案，请手动填 正确 或 错误。");
    }
  } else if (questionType === "多选题") {
    if (!/^[A-H]{2,}$/.test(answer)) {
      throw userError("没有自动识别到多选题答案，请手动填多个选项，例如 ACD。");
    }
  } else if (!/^[A-H]$/.test(answer)) {
    throw userError("没有自动识别到单选题答案，请手动填 A、B、C 或 D。");
  }

  const fallbackStudyText = buildStudyText({
    questionText,
    answer,
    questionType,
    manualHint: body.manualHint
  });
  const warnings = [];
  const analysisResult = await generateWithTextApi({
    questionText,
    answer,
    questionType,
    manualHint: cleanText(body.manualHint),
    fallbackStudyText,
    apiKeyFromRequest: requestTextApiKey,
    baseUrlFromRequest: requestBaseUrl,
    modelFromRequest: requestTextModel
  });
  const studyText = analysisResult.studyText;
  const analysisSource = analysisResult.source;
  const analysisModel = analysisResult.model || "";

  return withCardWriteLock(async () => {
    const cards = await readCards();
    const group = cardGroupForSequence(cards.length + 1);
    const id = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
    const card = {
      id,
      createdAt: new Date().toISOString(),
      group,
      answer,
      questionType,
      questionText,
      questionStem,
      originalImage: cleanText(body.originalImage),
      importSource: cleanText(body.importSource),
      ...studyText,
      analysisSource,
      analysisModel,
      stats: {
        seen: 0,
        correct: 0,
        wrong: 0,
        streak: 0,
        lapses: 0,
        intervalMinutes: 0,
        dueAt: new Date().toISOString(),
        lastReviewedAt: "",
        lastResult: ""
      }
    };

    if (requestGenerateImage) {
      let imageResult;
      try {
        imageResult = await generateWithImageApi(card, {
          apiKeyFromRequest: requestImageApiKey,
          baseUrlFromRequest: requestBaseUrl,
          modelFromRequest: requestImageModel,
          imageStyleFromRequest: requestImageStyle
        });
      } catch (error) {
        imageResult = { imageBuffer: Buffer.from(fallbackSvg(card)), extension: "svg", source: "fallback", warning: error.message };
      }

      const filename = `${id}.${imageResult.extension}`;
      const groupDir = path.join(GENERATED_DIR, group.id);
      await fs.mkdir(groupDir, { recursive: true });
      await fs.writeFile(path.join(groupDir, filename), imageResult.imageBuffer);
      card.imageUrl = `/generated/${group.id}/${filename}`;
      card.imageSource = imageResult.source;
      if (imageResult.warning) warnings.push(imageResult.warning);
    } else {
      card.imageUrl = "";
      card.imageSource = "disabled";
      card.imageDisabled = true;
    }
    if (warnings.length) card.warning = warnings.join("；");

    cards.unshift(card);
    await writeCards(cards);
    return card;
  });
}

async function handleGenerate(req, res) {
  try {
    const body = await readJsonBody(req);
    const card = await createCardFromInput(body);
    sendJson(res, 201, { card });
  } catch (error) {
    if (error.statusCode) {
      sendJson(res, error.statusCode, { error: error.message });
      return;
    }
    sendJson(res, 400, { error: error.message || "文本模型分析失败，未生成复习卡。" });
  }
}

function imageMimeType(filePath) {
  const extension = path.extname(filePath).toLowerCase();
  if (extension === ".jpg" || extension === ".jpeg") return "image/jpeg";
  if (extension === ".webp") return "image/webp";
  return "image/png";
}

async function fileToDataUrl(filePath) {
  const buffer = await fs.readFile(filePath);
  return `data:${imageMimeType(filePath)};base64,${buffer.toString("base64")}`;
}

async function waitForStableFile(filePath) {
  let lastSize = -1;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const stat = await fs.stat(filePath);
    if (stat.size > 0 && stat.size === lastSize) return;
    lastSize = stat.size;
    await sleep(450);
  }
}

function pushInboxJob(job) {
  inboxJobs.unshift(job);
  if (inboxJobs.length > 30) inboxJobs.length = 30;
}

function normalizeInboxPath(value = "") {
  const raw = cleanText(value);
  if (!raw) return INBOX_DIR;
  const expanded = raw === "~" ? process.env.HOME || raw : raw.replace(/^~(?=\/)/, process.env.HOME || "~");
  return path.resolve(path.isAbsolute(expanded) ? expanded : path.join(__dirname, expanded));
}

async function ensureInboxDirectories(root = inboxRoot) {
  await fs.mkdir(root, { recursive: true });
  const stat = await fs.stat(root);
  if (!stat.isDirectory()) {
    throw new Error(`截图文件夹不是目录：${root}`);
  }
  await fs.mkdir(path.join(root, "done"), { recursive: true });
  await fs.mkdir(path.join(root, "failed"), { recursive: true });
}

function getInboxStatus() {
  if (IS_WEB_DEPLOYMENT) {
    return {
      inboxPath: "",
      ready: false,
      disabled: true,
      webMode: true,
      message: "公网部署模式不支持服务器监听用户电脑里的截图文件夹，请使用上传或粘贴图片。",
      hasTextKey: Boolean(cleanText(process.env.APINEBULA_TEXT_API_KEY || process.env.APINEBULA_API_KEY)),
      hasImageKey: Boolean(cleanText(process.env.APINEBULA_IMAGE_API_KEY || process.env.APINEBULA_API_KEY)),
      jobs: []
    };
  }

  return {
    inboxPath: inboxRoot,
    ready: true,
    hasTextKey: Boolean(cleanText(inboxSettings.textApiKey || process.env.APINEBULA_TEXT_API_KEY || process.env.APINEBULA_API_KEY)),
    hasImageKey: Boolean(cleanText(inboxSettings.imageApiKey || process.env.APINEBULA_IMAGE_API_KEY || process.env.APINEBULA_API_KEY)),
    jobs: inboxJobs.slice(0, 12)
  };
}

function normalizeInboxApiSettings(apiSettings = {}) {
  return {
    baseUrl: cleanText(apiSettings.baseUrl),
    textApiKey: cleanText(apiSettings.textApiKey || apiSettings.apiKey),
    imageApiKey: cleanText(apiSettings.imageApiKey || apiSettings.apiKey),
    textModel: cleanText(apiSettings.textModel),
    imageModel: cleanText(apiSettings.imageModel),
    imageStyle: cleanText(apiSettings.imageStyle, DEFAULT_IMAGE_STYLE),
    generateImage: apiSettings.generateImage !== false
  };
}

async function loadPersistedInboxSettings() {
  try {
    const raw = await fs.readFile(INBOX_SETTINGS_FILE, "utf8");
    const parsed = JSON.parse(raw);
    inboxSettings = normalizeInboxApiSettings(parsed.apiSettings || {});
    inboxRoot = normalizeInboxPath(parsed.inboxPath);
  } catch {
    inboxSettings = {};
    inboxRoot = INBOX_DIR;
  }
}

async function writePersistedInboxSettings() {
  await fs.writeFile(INBOX_SETTINGS_FILE, `${JSON.stringify({
    inboxPath: inboxRoot,
    apiSettings: inboxSettings,
    savedAt: new Date().toISOString()
  }, null, 2)}\n`, "utf8");
}

async function analyzeScreenshotDataUrlWithTextApi(dataUrl, apiSettings = {}) {
  const apiKey = cleanText(apiSettings.textApiKey || apiSettings.apiKey || process.env.APINEBULA_TEXT_API_KEY || process.env.APINEBULA_API_KEY);
  if (!apiKey) {
    throw new Error("GPT 视觉 OCR 需要文本 API 密钥。请先在接口设置里保存文本密钥，或在 .env 配置 APINEBULA_TEXT_API_KEY。");
  }
  const baseUrl = cleanBaseUrl(apiSettings.baseUrl || process.env.APINEBULA_BASE_URL);
  const model = cleanText(apiSettings.textModel || process.env.APINEBULA_TEXT_MODEL, "gpt-5.5");
  const prompt = [
    "请读取这张中文考试题截图，完成 OCR 和结构化提取。",
    "只输出严格 JSON，不要 Markdown，不要解释。",
    "优先读取截图左上角小标题作为题型，只能归一为：单选题、多选题、判断题。常见同义词包括单项选择题/多项选择题/正误题/对错题。",
    "JSON 必须是：",
    JSON.stringify({
      questionType: "单选题/多选题/判断题；如果截图没有题型标题，按题意判断",
      questionText: "题干和 A/B/C/D 选项。去掉解析、统计、您选择、对勾叉图标等噪音。",
      answer: "正确答案。单选填 B；多选填 ACD；判断题填 正确 或 错误；如果截图没有正确答案，留空"
    }),
    "如果选项前是对勾、叉、圆点或其他图标，请按从上到下重标为 A、B、C、D。",
    "尽量保留原题的题干和全部选项，不要只摘关键词。",
    "不要编造截图里没有的题目内容。"
  ].join("\n");

  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "authorization": `Bearer ${apiKey}`,
      "content-type": "application/json"
    },
    body: JSON.stringify({
      model,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: prompt },
            { type: "image_url", image_url: { url: dataUrl } }
          ]
        }
      ],
      temperature: 0,
      response_format: { type: "json_object" }
    })
  });

  const raw = await response.text();
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    throw new Error(`GPT 视觉 OCR 返回非 JSON：${raw.slice(0, 180)}`);
  }
  if (!response.ok) {
    const message = payload?.error?.message || payload?.message || response.statusText;
    throw new Error(`GPT 视觉 OCR 失败：${message}`);
  }
  const content =
    payload?.choices?.[0]?.message?.content ||
    payload?.output_text ||
    payload?.data?.[0]?.content ||
    payload?.content;
  const parsed = typeof content === "string" ? extractJsonObject(content) : content;
  const questionText = cleanText(parsed?.questionText);
  const questionType = normalizeQuestionType(parsed?.questionType, questionText);
  const answer = normalizeAnswerValue(parsed?.answer, questionType) || extractAnswerFromText(questionText, questionType);
  if (!questionText) throw new Error("GPT 视觉 OCR 没有识别到题目文字。");
  return { questionText, questionType, answer, model, source: "gpt-vision" };
}

async function analyzeScreenshotWithTextApi(filePath, dataUrl) {
  return analyzeScreenshotDataUrlWithTextApi(dataUrl, inboxSettings);
}

async function handleOcr(req, res) {
  const body = await readJsonBody(req);
  const apiSettings = body.apiSettings && typeof body.apiSettings === "object" ? body.apiSettings : {};
  const dataUrl = cleanText(body.imageDataUrl || body.originalImage);
  if (!dataUrl.startsWith("data:image/")) {
    sendJson(res, 400, { error: "请先上传一张图片再 OCR。" });
    return;
  }
  const result = await analyzeScreenshotDataUrlWithTextApi(dataUrl, apiSettings);
  sendJson(res, 200, result);
}

async function handleRegionCapture(req, res) {
  if (IS_WEB_DEPLOYMENT) {
    sendJson(res, 400, {
      error: "公网部署模式不支持服务器区域截图，请在浏览器里上传或粘贴截图。"
    });
    return;
  }

  try {
    const imageDataUrl = await captureRegionScreenshotAsDataUrl();
    sendJson(res, 200, {
      imageDataUrl,
      source: "macos-screencapture"
    });
  } catch (error) {
    sendJson(res, error.statusCode || 500, {
      error: error.message || "区域截图失败。"
    });
  }
}

async function moveInboxFile(filePath, targetDir) {
  const extension = path.extname(filePath);
  const basename = path.basename(filePath, extension);
  const targetPath = path.join(targetDir, `${basename}-${Date.now()}${extension}`);
  await fs.rename(filePath, targetPath);
  return targetPath;
}

function stripInboxMoveSuffix(fileName) {
  return String(fileName || "").replace(/(?:-\d{10,})+(?=\.[^.]+$)/, "");
}

function inboxSourceMatches(candidateName, importSource) {
  if (!candidateName || !importSource) return false;
  return candidateName === importSource || stripInboxMoveSuffix(candidateName) === stripInboxMoveSuffix(importSource);
}

async function removeMatchingInboxFiles(importSource) {
  const sourceName = path.basename(cleanText(importSource));
  if (!sourceName) return [];

  const roots = new Set([
    inboxRoot,
    INBOX_DIR,
    path.dirname(path.join(INBOX_DIR, sourceName))
  ]);
  const removed = [];

  for (const root of roots) {
    for (const folder of [root, path.join(root, "done"), path.join(root, "failed")]) {
      let entries = [];
      try {
        entries = await fs.readdir(folder);
      } catch {
        continue;
      }

      for (const entry of entries) {
        if (!inboxSourceMatches(entry, sourceName)) continue;
        const target = path.join(folder, entry);
        await fs.rm(target, { force: true }).catch(() => {});
        removed.push(target);
      }
    }
  }

  return removed;
}

async function removeGeneratedImage(imageUrl) {
  if (!String(imageUrl || "").startsWith("/generated/")) return "";

  const relativePath = String(imageUrl).replace(/^\/generated\//, "");
  const target = path.join(GENERATED_DIR, relativePath);
  if (!target.startsWith(GENERATED_DIR)) return "";

  await fs.rm(target, { force: true }).catch(() => {});
  return target;
}

async function processInboxFile(filePath) {
  const fileName = path.basename(filePath);
  if (inboxProcessing.has(filePath)) return;
  inboxProcessing.add(filePath);
  const sourceRoot = path.dirname(filePath);
  const job = {
    id: `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
    fileName,
    status: "processing",
    message: "正在读取截图并自动 OCR。",
    inboxPath: sourceRoot,
    createdAt: new Date().toISOString()
  };
  pushInboxJob(job);

  try {
    await waitForStableFile(filePath);
    const dataUrl = await fileToDataUrl(filePath);
    const ocr = await analyzeScreenshotWithTextApi(filePath, dataUrl);
    job.message = "OCR 完成，正在拆题生成复习卡。";
    const card = await createCardFromInput({
      questionText: ocr.questionText,
      questionType: ocr.questionType,
      answer: ocr.answer,
      originalImage: dataUrl,
      importSource: fileName,
      apiSettings: inboxSettings
    });
    await ensureInboxDirectories(sourceRoot);
    const movedPath = await moveInboxFile(filePath, path.join(sourceRoot, "done"));
    job.status = "done";
    job.message = `已生成：${card.topic || card.questionStem}`;
    job.cardId = card.id;
    job.donePath = movedPath;
    job.finishedAt = new Date().toISOString();
  } catch (error) {
    job.status = "error";
    job.message = error.message;
    job.finishedAt = new Date().toISOString();
    try {
      await ensureInboxDirectories(sourceRoot);
      job.failedPath = await moveInboxFile(filePath, path.join(sourceRoot, "failed"));
    } catch {
      // The file may have been moved or deleted by the user.
    }
  } finally {
    inboxProcessing.delete(filePath);
  }
}

async function enqueueInboxFile(fileName) {
  if (!fileName || fileName.startsWith(".")) return;
  const filePath = path.join(inboxRoot, fileName);
  const extension = path.extname(fileName).toLowerCase();
  if (!IMAGE_EXTENSIONS.has(extension)) return;
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) return;
  } catch {
    return;
  }
  processInboxFile(filePath);
}

async function scanInbox() {
  await ensureStorage();
  await ensureInboxDirectories(inboxRoot);
  const entries = await fs.readdir(inboxRoot);
  for (const entry of entries) {
    await enqueueInboxFile(entry);
  }
}

async function startInboxWatcher({ force = false } = {}) {
  if (IS_WEB_DEPLOYMENT) return;
  if (inboxWatcher && !force) return;
  if (inboxWatcher) {
    inboxWatcher.close();
    inboxWatcher = undefined;
  }
  await ensureInboxDirectories(inboxRoot);
  inboxWatcher = watchDirectory(inboxRoot, { persistent: true }, (_eventType, fileName) => {
    enqueueInboxFile(String(fileName || ""));
  });
  scanInbox().catch(error => {
    pushInboxJob({
      id: `${Date.now()}-scan`,
      fileName: path.basename(inboxRoot) || "inbox",
      status: "error",
      message: error.message,
      createdAt: new Date().toISOString()
    });
  });
}

async function handleInboxSettings(req, res) {
  if (IS_WEB_DEPLOYMENT) {
    sendJson(res, 200, { ok: true, status: getInboxStatus() });
    return;
  }

  const body = await readJsonBody(req);
  const apiSettings = body.apiSettings && typeof body.apiSettings === "object" ? body.apiSettings : {};
  const nextInboxRoot = body.inboxPath == null ? inboxRoot : normalizeInboxPath(body.inboxPath);
  inboxSettings = normalizeInboxApiSettings(apiSettings);
  if (nextInboxRoot !== inboxRoot) {
    inboxRoot = nextInboxRoot;
    await startInboxWatcher({ force: true });
  } else {
    await ensureInboxDirectories(inboxRoot);
  }
  await writePersistedInboxSettings();
  sendJson(res, 200, { ok: true, status: getInboxStatus() });
}

async function handleInboxRescan(req, res) {
  if (IS_WEB_DEPLOYMENT) {
    sendJson(res, 200, getInboxStatus());
    return;
  }

  const body = await readJsonBody(req).catch(() => ({}));
  if (body.inboxPath != null) {
    const nextInboxRoot = normalizeInboxPath(body.inboxPath);
    if (nextInboxRoot !== inboxRoot) {
      inboxRoot = nextInboxRoot;
      await startInboxWatcher({ force: true });
    }
  }
  await scanInbox();
  sendJson(res, 200, getInboxStatus());
}

async function handleTestSettings(req, res) {
  const body = await readJsonBody(req);
  const apiSettings = body.apiSettings && typeof body.apiSettings === "object" ? body.apiSettings : {};
  const baseUrl = cleanText(apiSettings.baseUrl);
  const legacyApiKey = cleanText(apiSettings.apiKey);
  const textApiKey = cleanText(apiSettings.textApiKey || legacyApiKey);
  const imageApiKey = cleanText(apiSettings.imageApiKey || legacyApiKey);
  const textModel = cleanText(apiSettings.textModel);
  const imageModel = cleanText(apiSettings.imageModel);
  const generateImage = apiSettings.generateImage !== false;

  const [text, image] = await Promise.all([
    testTextApi({ baseUrl, apiKey: textApiKey, model: textModel }).catch(error => ({ ok: false, message: error.message })),
    generateImage
      ? testImageApi({ baseUrl, apiKey: imageApiKey, model: imageModel }).catch(error => ({ ok: false, message: error.message }))
      : Promise.resolve({ ok: true, message: "图片生成已关闭，不测试图片模型。" })
  ]);

  sendJson(res, 200, { results: { text, image } });
}

async function handlePatchStats(req, res, id) {
  const body = await readJsonBody(req);
  const cards = await readCards();
  const card = cards.find(item => item.id === id);
  if (!card) {
    sendJson(res, 404, { error: "没有找到这张卡片。" });
    return;
  }
  if (!["correct", "wrong"].includes(body.result)) {
    sendJson(res, 400, { error: "复习结果必须是 correct 或 wrong。" });
    return;
  }
  scheduleReview(card, body.result);
  await writeCards(cards);
  sendJson(res, 200, { card });
}

async function handleDeleteCard(res, id) {
  const cards = await readCards();
  const card = cards.find(item => item.id === id);
  const nextCards = cards.filter(item => item.id !== id);
  const removedImagePath = card ? await removeGeneratedImage(card.imageUrl) : "";
  const removedInboxPaths = card ? await removeMatchingInboxFiles(card.importSource) : [];
  await writeCards(nextCards);
  sendJson(res, 200, { ok: true, removedImagePath, removedInboxPaths });
}

async function serveStatic(req, res) {
  const requestedUrl = new URL(req.url, `http://${req.headers.host}`);
  const rawPath = decodeURIComponent(requestedUrl.pathname === "/" ? "/index.html" : requestedUrl.pathname);
  const safePath = path.normalize(rawPath).replace(/^(\.\.[/\\])+/, "");
  const filePath = path.join(PUBLIC_DIR, safePath);
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) throw new Error("not file");
    const extension = path.extname(filePath).toLowerCase();
    res.writeHead(200, { "content-type": MIME_TYPES.get(extension) || "application/octet-stream" });
    res.end(await fs.readFile(filePath));
  } catch {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("Not found");
  }
}

async function serveGenerated(req, res) {
  const requestedUrl = new URL(req.url, `http://${req.headers.host}`);
  const rawPath = decodeURIComponent(requestedUrl.pathname.replace(/^\/generated\/?/, ""));
  const safePath = path.normalize(rawPath).replace(/^(\.\.[/\\])+/, "");
  const filePath = path.join(GENERATED_DIR, safePath);
  const relativePath = path.relative(GENERATED_DIR, filePath);
  if (relativePath.startsWith("..") || path.isAbsolute(relativePath)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) throw new Error("not file");
    const extension = path.extname(filePath).toLowerCase();
    res.writeHead(200, { "content-type": MIME_TYPES.get(extension) || "application/octet-stream" });
    res.end(await fs.readFile(filePath));
  } catch {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("Not found");
  }
}

async function route(req, res) {
  const requestUrl = new URL(req.url, `http://${req.headers.host}`);
  const pathname = requestUrl.pathname;

  try {
    if ((req.method === "GET" || req.method === "HEAD") && pathname === "/healthz") {
      sendJson(res, 200, { ok: true });
      return;
    }

    if (!hasAccess(req, res)) return;

    if (req.method === "GET" && pathname === "/api/settings") {
      sendJson(res, 200, {
        hasEnvKey: Boolean(process.env.APINEBULA_API_KEY || process.env.APINEBULA_TEXT_API_KEY || process.env.APINEBULA_IMAGE_API_KEY),
        hasTextKey: Boolean(process.env.APINEBULA_TEXT_API_KEY || process.env.APINEBULA_API_KEY),
        hasImageKey: Boolean(process.env.APINEBULA_IMAGE_API_KEY || process.env.APINEBULA_API_KEY),
        baseUrl: process.env.APINEBULA_BASE_URL || "https://apinebula.com/v1",
        textModel: process.env.APINEBULA_TEXT_MODEL || "gpt-5.5",
        imageModel: process.env.APINEBULA_IMAGE_MODEL || "gpt-image-2",
        imageStyle: process.env.REVIEW_CARD_IMAGE_STYLE || DEFAULT_IMAGE_STYLE,
        generateImage: process.env.REVIEW_CARD_GENERATE_IMAGE === "false" ? false : true,
        webMode: IS_WEB_DEPLOYMENT,
        accessProtected: Boolean(ACCESS_PASSWORD),
        storageConfigured: HAS_EXTERNAL_STORAGE
      });
      return;
    }
    if (req.method === "GET" && pathname === "/api/cards") {
      sendJson(res, 200, { cards: await readCards() });
      return;
    }
    if (req.method === "POST" && pathname === "/api/generate-card") {
      await handleGenerate(req, res);
      return;
    }
    if (req.method === "POST" && pathname === "/api/ocr") {
      await handleOcr(req, res);
      return;
    }
    if (req.method === "POST" && pathname === "/api/capture-region") {
      await handleRegionCapture(req, res);
      return;
    }
    if (req.method === "POST" && pathname === "/api/test-settings") {
      await handleTestSettings(req, res);
      return;
    }
    if (req.method === "GET" && pathname === "/api/inbox/status") {
      sendJson(res, 200, getInboxStatus());
      return;
    }
    if (req.method === "POST" && pathname === "/api/inbox/settings") {
      await handleInboxSettings(req, res);
      return;
    }
    if (req.method === "POST" && pathname === "/api/inbox/rescan") {
      await handleInboxRescan(req, res);
      return;
    }
    const statsMatch = pathname.match(/^\/api\/cards\/([^/]+)\/stats$/);
    if (req.method === "PATCH" && statsMatch) {
      await handlePatchStats(req, res, statsMatch[1]);
      return;
    }
    const deleteMatch = pathname.match(/^\/api\/cards\/([^/]+)$/);
    if (req.method === "DELETE" && deleteMatch) {
      await handleDeleteCard(res, deleteMatch[1]);
      return;
    }
    if (pathname.startsWith("/api/")) {
      sendJson(res, 404, { error: "接口不存在。" });
      return;
    }
    if (pathname.startsWith("/generated/")) {
      await serveGenerated(req, res);
      return;
    }
    await serveStatic(req, res);
  } catch (error) {
    sendJson(res, 500, { error: error.message || "服务器错误。" });
  }
}

await ensureStorage();
await loadPersistedInboxSettings();
await startInboxWatcher();
http.createServer(route).listen(PORT, () => {
  console.log(`Review Card Studio running at http://localhost:${PORT}`);
  console.log(`Web deployment mode: ${IS_WEB_DEPLOYMENT ? "enabled" : "disabled"}`);
  console.log(`Storage root: ${HAS_EXTERNAL_STORAGE ? STORAGE_ROOT : "project-local"}`);
  console.log(`Access password: ${ACCESS_PASSWORD ? "enabled" : "disabled"}`);
  console.log(`Auto import inbox: ${inboxRoot}`);
});
