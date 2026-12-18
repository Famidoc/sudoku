// ==========================================
// 數獨通知微服務 - Google Apps Script (v1.1.0)
// ==========================================
const SERVICE_VERSION = "1.1.0";
const ADMIN_EMAIL = "famidoctor@gmail.com";
const ALLOWED_TYPES = ["new_message", "new_puzzle"];
const MAX_POST_BYTES = 4000;
const MAX_AUTHOR_LENGTH = 50;
const MAX_CONTENT_LENGTH = 500;
const RATE_WINDOW_SECONDS = 600;
const RATE_WINDOW_LIMIT = 10;
const HOURLY_MAIL_LIMIT = 15;
const MAIL_MIN_REMAINING_QUOTA = 20;

function _jsonResponse(payload) {
  return ContentService.createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}

function _cleanText(str, maxLen, allowNewline) {
  let cleaned = String(str || "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
  if (allowNewline) {
    cleaned = cleaned.replace(/\r\n?/g, "\n");
  } else {
    cleaned = cleaned.replace(/[\r\n]+/g, " ");
  }
  return cleaned.trim().slice(0, maxLen);
}

function _consumeRateLimit(key, limit, ttlSeconds) {
  try {
    const cache = CacheService.getScriptCache();
    const raw = cache.get(key);
    const count = raw ? parseInt(raw, 10) : 0;
    if (!isNaN(count) && count >= limit) {
      return false;
    }
    const next = (isNaN(count) ? 0 : count) + 1;
    cache.put(key, String(next), ttlSeconds);
    return true;
  } catch (e) {
    console.warn("RateLimit CacheService 例外，暫時放行:", e);
    return true;
  }
}

function _isDuplicate(key, ttlSeconds) {
  try {
    const cache = CacheService.getScriptCache();
    if (cache.get(key)) {
      return true;
    }
    cache.put(key, "1", ttlSeconds);
    return false;
  } catch (e) {
    return false;
  }
}

function _canSendNotification() {
  try {
    const remaining = MailApp.getRemainingDailyQuota();
    if (remaining <= MAIL_MIN_REMAINING_QUOTA) {
      console.warn("剩餘每日寄信配額偏低 (" + remaining + ")，略過寄信。");
      return false;
    }
    const windowBucket = Math.floor(Date.now() / (RATE_WINDOW_SECONDS * 1000));
    if (!_consumeRateLimit("sudoku_rl_" + windowBucket, RATE_WINDOW_LIMIT, RATE_WINDOW_SECONDS)) {
      console.warn("已達 10 分鐘寄信速率上限，略過寄信。");
      return false;
    }
    const hourKey = Utilities.formatDate(new Date(), "Asia/Taipei", "yyyyMMddHH");
    if (!_consumeRateLimit("sudoku_hr_" + hourKey, HOURLY_MAIL_LIMIT, 3600)) {
      console.warn("已達每小時寄信上限，略過寄信。");
      return false;
    }
    return true;
  } catch (e) {
    console.warn("檢查寄信配額失敗:", e);
    return false;
  }
}

function doGet(e) {
  return _jsonResponse({
    status: "ok",
    service: "Sudoku Notify Webhook",
    version: SERVICE_VERSION
  });
}

function doPost(e) {
  const raw = (e && e.postData && typeof e.postData.contents === "string") ? e.postData.contents : "";
  if (!raw) {
    return _jsonResponse({ status: "error", code: 400, message: "無效的請求內容" });
  }
  if (raw.length > MAX_POST_BYTES) {
    return _jsonResponse({ status: "error", code: 413, message: "請求內容過大" });
  }

  let data;
  try {
    data = JSON.parse(raw);
  } catch (err) {
    return _jsonResponse({ status: "error", code: 400, message: "無效的 JSON 格式" });
  }

  if (!data || typeof data !== "object") {
    return _jsonResponse({ status: "error", code: 400, message: "無效的 JSON 格式" });
  }

  const type = String(data.type || "").trim();
  if (ALLOWED_TYPES.indexOf(type) === -1) {
    return _jsonResponse({ status: "error", code: 400, message: "不支援的通知類型" });
  }

  const rawContentNormalized = String(data.content || "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/\r\n?/g, "\n")
    .trim();

  if (!rawContentNormalized || rawContentNormalized.length > MAX_CONTENT_LENGTH) {
    return _jsonResponse({ status: "error", code: 400, message: "內容為空或超過字數上限" });
  }

  const author = _cleanText(data.author, MAX_AUTHOR_LENGTH, false) || "匿名玩家";
  const content = _cleanText(rawContentNormalized, MAX_CONTENT_LENGTH, true);

  const dedupDigest = Utilities.base64EncodeWebSafe(
    Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, type + "::" + author + "::" + content)
  ).slice(0, 24);
  if (_isDuplicate("sudoku_dup_" + dedupDigest, 60)) {
    return _jsonResponse({ status: "ignored", reason: "duplicate" });
  }

  if (!_canSendNotification()) {
    return _jsonResponse({ status: "throttled", reason: "rate_limit_or_quota" });
  }

  let subject = "";
  let body = "";
  if (type === "new_puzzle") {
    subject = "🧩 [數獨平台] 玩家上傳了新題目！";
    body = "玩家：" + author + "\n標籤：" + content + "\n\n快去平台上看看吧！";
  } else if (type === "new_message") {
    subject = "💬 [數獨平台] 有新的社群留言！";
    body = "玩家：" + author + "\n留言內容：\n" + content;
  }

  try {
    MailApp.sendEmail(ADMIN_EMAIL, subject, body);
    return _jsonResponse({ status: "success" });
  } catch (error) {
    return _jsonResponse({ status: "error", message: error.toString() });
  }
}
