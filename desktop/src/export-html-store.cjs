const { randomUUID } = require("node:crypto");

const EXPORT_HTML_PREFIX = "/__desktop_export/";
const EXPORT_HTML_TTL_MS = 5 * 60 * 1000;

const entries = new Map();
let protocolRegistered = false;

function pruneExpired(now = Date.now()) {
  for (const [token, entry] of entries) {
    if (now - entry.createdAt > EXPORT_HTML_TTL_MS) {
      entries.delete(token);
    }
  }
}

function setExportHtmlProtocolEnabled(enabled = true) {
  protocolRegistered = Boolean(enabled);
}

function isExportHtmlProtocolEnabled() {
  return protocolRegistered;
}

function registerExportHtml(html) {
  pruneExpired();
  const token = randomUUID();
  entries.set(token, { html: String(html), createdAt: Date.now() });
  return token;
}

function getExportHtml(token) {
  pruneExpired();
  return entries.get(token)?.html;
}

function deleteExportHtml(token) {
  entries.delete(token);
}

function exportHtmlPath(token) {
  return `${EXPORT_HTML_PREFIX}${token}.html`;
}

function parseExportHtmlToken(pathname) {
  if (!pathname.startsWith(EXPORT_HTML_PREFIX) || !pathname.endsWith(".html")) {
    return undefined;
  }
  const token = pathname.slice(EXPORT_HTML_PREFIX.length, -".html".length);
  return /^[a-f0-9-]+$/i.test(token) ? token : undefined;
}

module.exports = {
  EXPORT_HTML_PREFIX,
  setExportHtmlProtocolEnabled,
  isExportHtmlProtocolEnabled,
  registerExportHtml,
  getExportHtml,
  deleteExportHtml,
  exportHtmlPath,
  parseExportHtmlToken,
};
