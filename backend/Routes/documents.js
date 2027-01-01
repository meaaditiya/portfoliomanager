const express = require("express");
const multer = require("multer")();
const XLSX = require("xlsx");
const { PDFDocument } = require("pdf-lib");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const https = require("https");
const { Readable } = require("stream");
const authenticateToken = require("../middlewares/authMiddleware");
const drive = require("../services/driveService");
const { Document, AccessRequest } = require("../models/Document");
const { generateQueryEmbedding, cosineSimilarity } = require("../services/embeddingService");
const User = require("../models/userSchema");
const sendEmail = require("../utils/email");
const getReplyEmailTemplate2 = require("../EmailTemplates/getReplyTemplate2");
const BlacklistedToken = require("../models/blacklistedtoken");

const router = express.Router();
const ADMIN_EMAIL = process.env.FROM_EMAIL;
const CHECKMARK_TYPES = ["checkbox", "check", "circle", "star", "heart"];

const getClientUrl = () => process.env.CLIENT_URL || "http://localhost:3000";

const getToken = (req) => req.cookies?.token || req.headers.authorization?.split(" ")[1];

const escapeHtml = (value) =>
  String(value ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[c]));

const verifyTurnstile = (token) =>
  new Promise((resolve) => {
    const postData = new URLSearchParams({
      secret: process.env.TURNSTILE_SECRET_KEY,
      response: token
    }).toString();

    const request = https.request(
      {
        hostname: "challenges.cloudflare.com",
        port: 443,
        path: "/turnstile/v0/siteverify",
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "Content-Length": Buffer.byteLength(postData)
        }
      },
      (response) => {
        let data = "";
        response.on("data", (chunk) => {
          data += chunk;
        });
        response.on("end", () => {
          try {
            resolve(JSON.parse(data).success === true);
          } catch (error) {
            console.error("Error parsing Turnstile response:", error);
            resolve(false);
          }
        });
      }
    );

    request.on("error", (error) => {
      console.error("Turnstile request error:", error);
      resolve(false);
    });

    request.write(postData);
    request.end();
  });

const anonymousUser = () => ({ isAuthenticated: false, isAdmin: false, isPremium: false });

const resolveUser = async (token) => {
  if (!token) return anonymousUser();

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    if (await BlacklistedToken.findOne({ token })) return anonymousUser();

    if (decoded.admin_id || decoded.role === "admin") {
      return {
        id: String(decoded.admin_id),
        _id: String(decoded.admin_id),
        email: decoded.email,
        name: decoded.name,
        isAdmin: true,
        isPremium: true,
        isAuthenticated: true,
        type: "admin"
      };
    }

    const user = decoded.user_id ? await User.findById(decoded.user_id) : null;
    if (!user) return anonymousUser();

    return {
      id: String(user._id),
      _id: String(user._id),
      email: user.email,
      name: user.name,
      isAdmin: false,
      isPremium: user.isPremium || false,
      isAuthenticated: true,
      type: "user"
    };
  } catch (err) {
    console.error("Token verification failed:", err.message);
    return anonymousUser();
  }
};

const optionalAuth = async (req, res, next) => {
  try {
    req.user = await resolveUser(getToken(req));
    next();
  } catch (err) {
    next(err);
  }
};

const requireAdmin = async (req, res, next) => {
  try {
    const user = await resolveUser(getToken(req));
    if (!user.isAdmin) return res.status(403).json({ message: "Admin access required" });
    next();
  } catch (err) {
    next(err);
  }
};

const adminOnly = [authenticateToken, requireAdmin];

const requireUser = async (req, res, next) => {
  try {
    if (!getToken(req)) {
      return res.status(401).json({ message: "Authentication required. Please log in." });
    }
    const user = await resolveUser(getToken(req));
    if (!user.isAuthenticated) return res.status(401).json({ message: "Invalid or expired token" });
    if (user.type !== "user") return res.status(403).json({ message: "Invalid user token" });
    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
};

const getUserId = (req) => (req.user?.isAuthenticated ? req.user.id : null);

const isPrivileged = (req) => Boolean(req.user?.isAdmin || req.user?.isPremium);

const passesHumanCheck = async (req, res) => {
  if (isPrivileged(req)) return true;

  const token = req.headers["x-turnstile-token"] || req.body?.turnstileToken || req.query.turnstileToken;

  if (!token) {
    res.status(403).json({ message: "Turnstile verification required", requiresTurnstile: true });
    return false;
  }

  if (!(await verifyTurnstile(token))) {
    res.status(403).json({ message: "Turnstile verification failed", requiresTurnstile: true });
    return false;
  }

  return true;
};

const getOpenSecret = () => {
  if (!process.env.JWT_SECRET) throw new Error("JWT_SECRET is not set");
  return crypto.createHmac("sha256", process.env.JWT_SECRET).update("open-link").digest("hex");
};

const buildGateUrl = (req, docId, key) => {
  const ticket = jwt.sign(
    { doc: String(docId), key: key || null, uid: getUserId(req) },
    getOpenSecret(),
    { expiresIn: "2h" }
  );
  const protocol = req.headers["x-forwarded-proto"]?.split(",")[0] || req.protocol;
  const base = process.env.BACKEND_URL || `${protocol}://${req.get("host")}`;
  return `${base.replace(/\/$/, "")}${req.baseUrl}/api/open/${ticket}`;
};

const linkFor = (req, item, key) => {
  if (isPrivileged(req)) return item.url;
  if (item.type === "link") return buildGateUrl(req, item._id, key);
  return undefined;
};

const toPublicItem = (req, item, key) => ({
  _id: item._id,
  name: item.name,
  originalName: item.originalName,
  type: item.type,
  url: linkFor(req, item, key),
  mimeType: item.mimeType,
  size: item.size,
  rowCount: item.rowCount,
  columnCount: item.columnCount,
  parent: item.parent,
  path: item.path,
  createdAt: item.createdAt,
  updatedAt: item.updatedAt,
  accessLevel: item.accessLevel,
  bookmarkEnabled: item.bookmarkEnabled || false,
  previewEnabled: item.previewEnabled || false,
  previewPageCount: item.previewPageCount || 2
});

const toLockedItem = (item, reason) => ({
  _id: item._id,
  name: item.name,
  type: item.type,
  size: item.size,
  parent: item.parent,
  createdAt: item.createdAt,
  accessLevel: item.accessLevel,
  hasAccess: false,
  canRequestAccess: true,
  accessDeniedReason: reason,
  previewEnabled: item.previewEnabled || false,
  previewPageCount: item.previewPageCount || 2
});

const checkFullPathAccess = async (documentId, userId, linkId = null, isAdmin = false, isPremium = false) => {
  if (isAdmin || isPremium) return { hasAccess: true };

  const doc = await Document.findById(documentId);
  if (!doc) return { hasAccess: false, reason: "Document not found" };

  const path = [];
  let current = doc;

  while (current) {
    path.unshift(current);
    current = current.parent ? await Document.findById(current.parent) : null;
  }

  for (const ancestor of path) {
    if (ancestor.accessLevel === "locked") {
      return { hasAccess: false, reason: "Parent folder is locked", lockedItem: ancestor.name };
    }

    if (ancestor.accessLevel === "private") {
      let allowed = false;

      if (linkId) {
        allowed = ancestor.privateAccessLinks.some(
          (l) =>
            l.linkId === linkId &&
            l.isActive &&
            (!l.expiresAt || l.expiresAt > new Date()) &&
            (!l.maxAccessCount || l.accessCount < l.maxAccessCount)
        );
      }

      if (!allowed && userId) {
        allowed = ancestor.grantedUsers.some((g) => g.userId.toString() === userId.toString());
      }

      if (!allowed) {
        return { hasAccess: false, reason: "Parent folder is private", privateItem: ancestor.name };
      }
    }
  }

  return { hasAccess: true };
};

const countLinkUse = async (doc, key) => {
  if (!key) return null;
  const link = doc.privateAccessLinks.find((l) => l.linkId === key);
  if (link && link.isActive) {
    link.accessCount += 1;
    await doc.save();
  }
  return link;
};

async function buildPreviewPdf(fileBuffer, pageCount) {
  const srcDoc = await PDFDocument.load(fileBuffer);
  const n = Math.min(pageCount, srcDoc.getPageCount());
  const previewDoc = await PDFDocument.create();
  const copiedPages = await previewDoc.copyPages(srcDoc, [...Array(n).keys()]);
  copiedPages.forEach((p) => previewDoc.addPage(p));
  return Buffer.from(await previewDoc.save());
}

function calculateTextScore(doc, query) {
  const queryLower = query.toLowerCase();
  const nameLower = (doc.name || "").toLowerCase();
  const originalNameLower = (doc.originalName || "").toLowerCase();
  let score = 0;

  if (nameLower === queryLower || originalNameLower === queryLower) {
    score += 10;
  } else if (nameLower.startsWith(queryLower) || originalNameLower.startsWith(queryLower)) {
    score += 5;
  } else if (nameLower.includes(queryLower) || originalNameLower.includes(queryLower)) {
    score += 3;
  }

  queryLower.split(/\s+/).forEach((word) => {
    if (nameLower.includes(word)) score += 1;
    if (originalNameLower.includes(word)) score += 1;
  });

  return score;
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function getAllDescendantIds(parentId) {
  const descendants = [];
  const queue = [parentId];

  while (queue.length > 0) {
    const currentId = queue.shift();
    const children = await Document.find({ parent: currentId, type: "folder" }).select("_id").lean();

    for (const child of children) {
      descendants.push(child._id);
      queue.push(child._id);
    }
  }

  return descendants;
}

async function updateChildrenPaths(folderId) {
  const children = await Document.find({ parent: folderId });
  for (const child of children) {
    await child.save();
    if (child.type === "folder") await updateChildrenPaths(child._id);
  }
}

async function deleteDriveFile(fileId) {
  try {
    await drive.files.delete({ fileId });
  } catch (driveErr) {
    console.error("Drive deletion error:", driveErr);
  }
}

async function deleteRecursive(folderId) {
  const children = await Document.find({ parent: folderId });

  for (const child of children) {
    if (child.type === "folder") {
      await deleteRecursive(child._id);
    } else if (child.type === "file" && child.driveFileId) {
      await deleteDriveFile(child.driveFileId);
    }
    await Document.findByIdAndDelete(child._id);
  }

  await Document.findByIdAndDelete(folderId);
}

router.get("/api/open/:ticket", async (req, res) => {
  try {
    let payload;
    try {
      payload = jwt.verify(req.params.ticket, getOpenSecret());
    } catch (e) {
      return res.status(410).send("This link has expired. Go back, refresh the page and try again.");
    }

    const doc = await Document.findById(payload.doc);
    if (!doc || doc.type !== "link") return res.status(404).send("Not found");

    const access = await checkFullPathAccess(doc._id, payload.uid, payload.key);
    if (!access.hasAccess) return res.status(403).send("You do not have access to this link.");

    res.set("Cache-Control", "no-store");
    res.set("Referrer-Policy", "no-referrer");

    const response = req.query["cf-turnstile-response"];

    if (typeof response === "string" && (await verifyTurnstile(response))) {
      await countLinkUse(doc, payload.key);
      return res.redirect(303, doc.url);
    }

    const nonce = crypto.randomBytes(16).toString("base64");
    res.set(
      "Content-Security-Policy",
      `default-src 'none'; script-src 'nonce-${nonce}' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; connect-src https://challenges.cloudflare.com; style-src 'unsafe-inline'`
    );

    res.type("html").send(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Security Verification</title>
<style>body{font-family:system-ui,sans-serif;background:#f5f3f0;color:#0f172a;display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:100vh;margin:0}</style>
<script nonce="${nonce}">function onVerified(){document.getElementById("gate").submit();}</script>
<script nonce="${nonce}" src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>
</head>
<body>
<h2>Security Verification</h2>
<p>Please verify you're human to continue</p>
<form id="gate" method="get">
<div class="cf-turnstile" data-sitekey="${escapeHtml(process.env.TURNSTILE_SITE_KEY)}" data-callback="onVerified"></div>
</form>
</body>
</html>`);
  } catch (err) {
    console.error("Open link error:", err);
    res.status(500).send("Something went wrong");
  }
});

router.post("/api/admin/excel/upload", adminOnly, multer.single("file"), async (req, res) => {
  try {
    const file = req.file;
    const { parentId } = req.body;

    if (!file) return res.status(400).json({ message: "No file uploaded" });

    const validMimeTypes = [
      "application/vnd.ms-excel",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "text/csv"
    ];

    if (!validMimeTypes.includes(file.mimetype)) {
      return res.status(400).json({ message: "Only Excel (.xlsx, .xls) or CSV files are allowed" });
    }

    if (parentId) {
      const parent = await Document.findById(parentId);
      if (!parent) return res.status(404).json({ message: "Parent folder not found" });
      if (parent.type !== "folder") return res.status(400).json({ message: "Parent must be a folder" });
    }

    const workbook = XLSX.read(file.buffer, { type: "buffer" });
    const sheetNames = workbook.SheetNames;
    const jsonData = {};
    let totalRows = 0;
    let maxColumns = 0;

    sheetNames.forEach((sheetName) => {
      const worksheet = workbook.Sheets[sheetName];
      let rows = XLSX.utils.sheet_to_json(worksheet, { defval: null });
      const range = worksheet["!ref"] ? XLSX.utils.decode_range(worksheet["!ref"]) : null;

      if (range && rows.length > 0) {
        const withLinks = rows.map((row, rowIndex) => {
          const newRow = { ...row };

          Object.keys(row).forEach((header, colIndex) => {
            const cellAddress = XLSX.utils.encode_cell({ r: rowIndex + 1, c: colIndex });
            const cell = worksheet[cellAddress];

            if (cell && cell.l && cell.l.Target) {
              newRow[header] = cell.l.Target;
            } else if (cell && typeof cell.f === "string") {
              const match = cell.f.match(/HYPERLINK\("([^"]+)"/i);
              if (match && match[1]) newRow[header] = match[1];
            }
          });

          return newRow;
        });

        const usedKeys = new Set();
        withLinks.forEach((row) => {
          Object.entries(row).forEach(([key, val]) => {
            if (val !== null && val !== undefined && val !== "") usedKeys.add(key);
          });
        });

        rows = withLinks.map((row) =>
          Object.fromEntries(Object.entries(row).filter(([key]) => usedKeys.has(key)))
        );
      }

      jsonData[sheetName] = rows;
      totalRows += rows.length;
      if (rows.length > 0) maxColumns = Math.max(maxColumns, Object.keys(rows[0]).length);
    });

    const existing = await Document.findOne({
      name: file.originalname,
      parent: parentId || null,
      type: "excel"
    });

    if (existing) {
      return res.status(400).json({ message: "Excel file with this name already exists in this folder" });
    }

    const embedding = await generateQueryEmbedding(file.originalname);

    const doc = await Document.create({
      name: file.originalname,
      type: "excel",
      originalName: file.originalname,
      mimeType: file.mimetype,
      size: file.size,
      jsonData,
      sheetNames,
      rowCount: totalRows,
      columnCount: maxColumns,
      embedding,
      parent: parentId || null,
      createdBy: req.user.id
    });

    res.json({
      message: "Excel file uploaded and converted to JSON",
      id: doc._id,
      sheetNames,
      rowCount: totalRows,
      columnCount: maxColumns
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/api/excel/:id/metadata", optionalAuth, async (req, res) => {
  try {
    const { key } = req.query;
    const doc = await Document.findById(req.params.id)
      .select("-jsonData -embedding")
      .populate("parent", "name type path");

    if (!doc) return res.status(404).json({ message: "Excel file not found" });
    if (doc.type !== "excel") return res.status(400).json({ message: "This is not an Excel file" });

    if (req.user.isAdmin) return res.json(doc);

    const access = await checkFullPathAccess(doc._id, getUserId(req), key, false, req.user.isPremium);
    if (!access.hasAccess) return res.status(403).json({ message: access.reason, canRequestAccess: true });

    res.json({ ...toPublicItem(req, doc, key), sheetNames: doc.sheetNames });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/api/admin/folder/create", adminOnly, async (req, res) => {
  try {
    const { name, parentId } = req.body;

    if (!name) return res.status(400).json({ message: "Folder name required" });

    if (parentId) {
      const parent = await Document.findById(parentId);
      if (!parent) return res.status(404).json({ message: "Parent folder not found" });
      if (parent.type !== "folder") return res.status(400).json({ message: "Parent must be a folder" });
    }

    const existing = await Document.findOne({ name, parent: parentId || null, type: "folder" });
    if (existing) return res.status(400).json({ message: "Folder with this name already exists" });

    const folder = await Document.create({
      name,
      type: "folder",
      parent: parentId || null,
      createdBy: req.user.id
    });

    res.json({ message: "Folder created", folder });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/api/item/:id/breadcrumb", async (req, res) => {
  try {
    const item = await Document.findById(req.params.id);
    if (!item) return res.status(404).json({ message: "Not found" });

    const breadcrumb = [];
    let current = item;

    while (current) {
      breadcrumb.unshift({ id: current._id, name: current.name, type: current.type });
      current = current.parent ? await Document.findById(current.parent) : null;
    }

    res.json({ breadcrumb });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/api/excel/:id/data", optionalAuth, async (req, res) => {
  try {
    const { key } = req.query;

    if (!(await passesHumanCheck(req, res))) return;

    const doc = await Document.findById(req.params.id);
    if (!doc) return res.status(404).json({ message: "Excel file not found" });
    if (doc.type !== "excel") return res.status(400).json({ message: "This is not an Excel file" });

    const userId = getUserId(req);
    const { isAdmin, isPremium, isAuthenticated } = req.user;
    const access = await checkFullPathAccess(doc._id, userId, key, isAdmin, isPremium);

    if (!access.hasAccess) {
      return res.status(403).json({
        message: access.reason,
        documentInfo: { id: doc._id, name: doc.name, type: doc.type, size: doc.size },
        canRequestAccess: true,
        details: access.lockedItem || access.privateItem
      });
    }

    await countLinkUse(doc, key);

    res.json({
      id: doc._id,
      name: doc.name,
      sheetNames: doc.sheetNames,
      rowCount: doc.rowCount,
      columnCount: doc.columnCount,
      data: doc.jsonData,
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
      checkmarkFields: doc.excelCheckmarkFields || [],
      userCheckmarks: userId ? doc.rowCheckmarks?.[userId] || {} : {},
      isAuthenticated,
      accessLevel: doc.accessLevel,
      isAdmin
    });
  } catch (err) {
    console.error("Excel data error:", err);
    res.status(500).json({ error: err.message });
  }
});

router.get("/api/preview/:id", optionalAuth, async (req, res) => {
  try {
    const { key } = req.query;
    const doc = await Document.findById(req.params.id)
      .select("previewEnabled previewPageCount type mimeType driveFileId");

    if (!doc) return res.status(404).json({ message: "Not found" });
    if (doc.type !== "file" || !doc.mimeType?.includes("pdf")) {
      return res.status(400).json({ message: "Preview not supported for this file type" });
    }
    if (!doc.previewEnabled) {
      return res.status(403).json({ message: "Preview not enabled for this document" });
    }

    const access = await checkFullPathAccess(
      doc._id,
      getUserId(req),
      key,
      req.user.isAdmin,
      req.user.isPremium
    );

    if (!access.hasAccess) return res.status(403).json({ message: access.reason });
    if (!doc.driveFileId) return res.status(400).json({ message: "Preview source unavailable" });

    const driveRes = await drive.files.get(
      { fileId: doc.driveFileId, alt: "media" },
      { responseType: "arraybuffer" }
    );
    const originalBuffer = Buffer.from(driveRes.data);
    const previewBuffer = await buildPreviewPdf(originalBuffer, doc.previewPageCount || 2);
    originalBuffer.fill(0);

    res.set("Content-Type", "application/pdf");
    res.set("Content-Disposition", 'inline; filename="preview.pdf"');
    res.set("Cache-Control", "no-store");
    return res.send(previewBuffer);
  } catch (err) {
    console.error("Preview error:", err);
    return res.status(500).json({ message: "Failed to generate preview" });
  }
});

router.get("/api/folder/contents", optionalAuth, async (req, res) => {
  try {
    const { parentId, key } = req.query;
    const userId = getUserId(req);
    const { isAdmin, isPremium, isAuthenticated } = req.user;

    if (parentId) {
      const access = await checkFullPathAccess(parentId, userId, key, isAdmin, isPremium);
      if (!access.hasAccess) {
        return res.status(403).json({
          message: access.reason,
          details: access.lockedItem || access.privateItem,
          canRequestAccess: true
        });
      }
    }

    const items = await Document.find({ parent: parentId || null })
      .select("-embedding -jsonData -rowCheckmarks")
      .sort({ type: 1, name: 1 });

    const currentFolder = parentId
      ? await Document.findById(parentId).select("-embedding -jsonData -rowCheckmarks")
      : null;

    const itemsWithAccess = await Promise.all(
      items.map(async (item) => {
        const access = await checkFullPathAccess(item._id, userId, key, isAdmin, isPremium);
        if (!access.hasAccess) return toLockedItem(item, access.reason);

        return {
          ...toPublicItem(req, item, key),
          hasAccess: true,
          isBookmarked: userId ? item.bookmarks.some((b) => String(b.userId) === userId) : false,
          bookmarkCount: item.bookmarks?.length || 0
        };
      })
    );

    res.json({
      currentFolder: currentFolder
        ? {
            _id: currentFolder._id,
            name: currentFolder.name,
            type: currentFolder.type,
            parent: currentFolder.parent,
            path: currentFolder.path,
            createdAt: currentFolder.createdAt,
            updatedAt: currentFolder.updatedAt,
            bookmarkEnabled: currentFolder.bookmarkEnabled || false,
            accessLevel: currentFolder.accessLevel
          }
        : null,
      items: itemsWithAccess,
      path: currentFolder ? currentFolder.path : "/",
      isAuthenticated,
      isAdmin
    });
  } catch (err) {
    console.error("Folder contents error:", err);
    res.status(500).json({ error: err.message });
  }
});

router.get("/api/item/:id", optionalAuth, async (req, res) => {
  try {
    const { key } = req.query;
    const item = await Document.findById(req.params.id)
      .populate("parent", "name type path")
      .select("-embedding -jsonData -rowCheckmarks");

    if (!item) return res.status(404).json({ message: "Not found" });

    const userId = getUserId(req);
    const { isAdmin, isPremium, isAuthenticated } = req.user;
    const access = await checkFullPathAccess(item._id, userId, key, isAdmin, isPremium);

    if (!access.hasAccess) {
      return res.status(403).json({
        message: access.reason,
        documentInfo: {
          id: item._id,
          name: item.name,
          type: item.type,
          size: item.size,
          accessLevel: item.accessLevel
        },
        canRequestAccess: true,
        details: access.lockedItem || access.privateItem
      });
    }

    const response = {
      ...(isAdmin ? item.toObject() : toPublicItem(req, item, key)),
      isBookmarked: userId ? item.bookmarks.some((b) => String(b.userId) === userId) : false,
      bookmarkCount: item.bookmarks.length,
      bookmarks: undefined,
      isAuthenticated,
      hasAccess: true,
      isAdmin
    };

    if (item.type === "excel") response.checkmarkFields = item.excelCheckmarkFields || [];

    res.json(response);
  } catch (err) {
    console.error("Get item error:", err);
    res.status(500).json({ error: err.message });
  }
});

router.get("/api/search", optionalAuth, async (req, res) => {
  try {
    const startTime = Date.now();
    const { q, parentId, limit = 10, key } = req.query;

    if (typeof q !== "string" || !q.trim()) return res.status(400).json({ message: "Query missing" });

    const userId = getUserId(req);
    const { isAdmin, isPremium } = req.user;

    if (parentId) {
      const access = await checkFullPathAccess(parentId, userId, key, isAdmin, isPremium);
      if (!access.hasAccess) {
        return res.status(403).json({
          message: access.reason,
          details: access.lockedItem || access.privateItem
        });
      }
    }

    const normalizedQuery = q.trim();
    const limitNum = Math.min(Math.max(parseInt(limit, 10) || 10, 1), 50);

    let queryEmbedding;
    try {
      queryEmbedding = await generateQueryEmbedding(normalizedQuery);
    } catch (err) {
      console.error("Embedding generation failed:", err);
      return res.status(500).json({ message: "Search failed" });
    }

    let folderMatch = {};
    if (parentId) {
      const descendants = await getAllDescendantIds(parentId);
      folderMatch = { parent: { $in: [parentId, ...descendants] } };
    }

    const fields =
      "name originalName type url mimeType size parent embedding rowCount createdAt updatedAt bookmarkEnabled bookmarks accessLevel previewEnabled previewPageCount";

    const vectorCandidates = await Document.find({ ...folderMatch, embedding: { $exists: true, $ne: [] } })
      .select(fields)
      .populate("parent", "name type")
      .limit(200)
      .lean();

    const textRegex = new RegExp(normalizedQuery.split(/\s+/).map(escapeRegex).join("|"), "i");
    const textCandidates = await Document.find({
      ...folderMatch,
      $or: [{ name: textRegex }, { originalName: textRegex }]
    })
      .select(fields)
      .populate("parent", "name type")
      .limit(100)
      .lean();

    const idToDoc = new Map();

    for (const doc of vectorCandidates) {
      let vectorSim = 0;
      if (doc.embedding?.length > 0) {
        try {
          vectorSim = cosineSimilarity(queryEmbedding, doc.embedding);
        } catch (e) {
          console.error("Cosine similarity error:", e);
        }
      }
      idToDoc.set(doc._id.toString(), { doc, vectorSim, textScore: 0 });
    }

    for (const doc of textCandidates) {
      const id = doc._id.toString();
      const textScore = calculateTextScore(doc, normalizedQuery);
      if (idToDoc.has(id)) {
        idToDoc.get(id).textScore = textScore;
      } else {
        idToDoc.set(id, { doc, vectorSim: 0, textScore });
      }
    }

    const merged = Array.from(idToDoc.values());
    const maxVec = Math.max(...merged.map((m) => m.vectorSim), 0.001);
    const maxText = Math.max(...merged.map((m) => m.textScore), 0.001);

    merged.forEach((m) => {
      m.fusedScore = 0.7 * (m.vectorSim / maxVec) + 0.3 * (m.textScore / maxText);
    });

    merged.sort((a, b) => b.fusedScore - a.fusedScore);

    const results = await Promise.all(
      merged.slice(0, limitNum).map(async ({ doc, fusedScore, vectorSim, textScore }) => {
        const access = await checkFullPathAccess(doc._id, userId, key, isAdmin, isPremium);

        if (!access.hasAccess) {
          return { ...toLockedItem(doc, access.reason), relevanceScore: fusedScore };
        }

        return {
          ...toPublicItem(req, doc, key),
          hasAccess: true,
          isBookmarked: userId ? Boolean(doc.bookmarks?.some((b) => String(b.userId) === userId)) : false,
          relevanceScore: fusedScore,
          vectorScore: vectorSim,
          textScore
        };
      })
    );

    res.json({
      results,
      searchMetadata: {
        query: normalizedQuery,
        totalResults: results.length,
        processingTime: `${Date.now() - startTime}ms`,
        searchType: "hybrid_vector_text",
        inFolder: !!parentId,
        isAdmin
      }
    });
  } catch (err) {
    console.error("Search error:", err);
    res.status(500).json({ error: err.message });
  }
});

router.patch("/api/admin/item/:id/move", adminOnly, async (req, res) => {
  try {
    const { newParentId } = req.body;
    const item = await Document.findById(req.params.id);
    if (!item) return res.status(404).json({ message: "Item not found" });

    if (newParentId) {
      const newParent = await Document.findById(newParentId);
      if (!newParent) return res.status(404).json({ message: "New parent folder not found" });
      if (newParent.type !== "folder") return res.status(400).json({ message: "New parent must be a folder" });

      if (item.type === "folder") {
        let checkParent = newParent;
        while (checkParent) {
          if (checkParent._id.toString() === item._id.toString()) {
            return res.status(400).json({ message: "Cannot move folder into itself or its children" });
          }
          checkParent = checkParent.parent ? await Document.findById(checkParent.parent) : null;
        }
      }
    }

    item.parent = newParentId || null;
    await item.save();

    if (item.type === "folder") await updateChildrenPaths(item._id);

    res.json({ message: "Moved successfully", item });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.patch("/api/admin/item/:id/rename", adminOnly, async (req, res) => {
  try {
    const { newName } = req.body;
    if (!newName) return res.status(400).json({ message: "New name required" });

    const item = await Document.findById(req.params.id);
    if (!item) return res.status(404).json({ message: "Item not found" });

    const existing = await Document.findOne({
      name: newName,
      parent: item.parent,
      type: item.type,
      _id: { $ne: item._id }
    });

    if (existing) return res.status(400).json({ message: "Item with this name already exists in this folder" });

    item.name = newName;
    await item.save();

    if (item.type === "folder") await updateChildrenPaths(item._id);

    res.json({ message: "Renamed successfully", item });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete("/api/admin/folder/:id/recursive", adminOnly, async (req, res) => {
  try {
    const folder = await Document.findById(req.params.id);
    if (!folder) return res.status(404).json({ message: "Folder not found" });
    if (folder.type !== "folder") return res.status(400).json({ message: "Not a folder" });

    await deleteRecursive(folder._id);

    res.json({ message: "Folder and all contents deleted successfully" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/api/admin/document/upload", adminOnly, multer.single("file"), async (req, res) => {
  try {
    const file = req.file;
    const { parentId } = req.body;

    if (!file) return res.status(400).json({ message: "No file uploaded" });

    if (parentId) {
      const parent = await Document.findById(parentId);
      if (!parent) return res.status(404).json({ message: "Parent folder not found" });
      if (parent.type !== "folder") return res.status(400).json({ message: "Parent must be a folder" });
    }

    const driveResponse = await drive.files.create({
      requestBody: { name: file.originalname, parents: [process.env.GOOGLE_DRIVE_FOLDER_ID] },
      media: { mimeType: file.mimetype, body: Readable.from(file.buffer) },
      fields: "id, mimeType, size, webViewLink, webContentLink"
    });

    const driveFileId = driveResponse.data.id;

    await drive.permissions.create({
      fileId: driveFileId,
      requestBody: { role: "reader", type: "anyone" }
    });

    const embedding = await generateQueryEmbedding(file.originalname);

    const doc = await Document.create({
      name: file.originalname,
      type: "file",
      originalName: file.originalname,
      mimeType: file.mimetype,
      size: parseInt(driveResponse.data.size, 10) || file.size,
      url: driveResponse.data.webViewLink,
      downloadUrl: driveResponse.data.webContentLink,
      driveFileId,
      storageProvider: "drive",
      embedding,
      parent: parentId || null,
      createdBy: req.user.id
    });

    res.json({ message: "Uploaded", id: doc._id, document: doc });
  } catch (err) {
    console.error("Upload error:", err);
    res.status(500).json({ error: err.message });
  }
});

router.get("/api/download/:id", optionalAuth, async (req, res) => {
  try {
    const { key } = req.query;

    if (!(await passesHumanCheck(req, res))) return;

    const doc = await Document.findById(req.params.id);
    if (!doc) return res.status(404).json({ message: "Not found" });
    if (doc.type !== "file") return res.status(400).json({ message: "Cannot download this item type" });

    const access = await checkFullPathAccess(
      doc._id,
      getUserId(req),
      key,
      req.user.isAdmin,
      req.user.isPremium
    );

    if (!access.hasAccess) {
      return res.status(403).json({
        message: access.reason,
        details: access.lockedItem || access.privateItem
      });
    }

    await countLinkUse(doc, key);

    res.set("Cache-Control", "no-store");
    res.json({
      viewUrl: doc.url,
      downloadUrl: doc.downloadUrl || doc.url,
      filename: doc.originalName
    });
  } catch (err) {
    console.error("Download error:", err);
    res.status(500).json({ error: err.message });
  }
});

router.delete("/api/admin/item/:id", adminOnly, async (req, res) => {
  try {
    const item = await Document.findById(req.params.id);
    if (!item) return res.status(404).json({ message: "Not found" });

    if (item.type === "folder") {
      const children = await Document.countDocuments({ parent: item._id });
      if (children > 0) {
        return res.status(400).json({
          message: "Cannot delete folder with contents. Delete or move contents first."
        });
      }
    } else if (item.type === "file" && item.driveFileId) {
      await deleteDriveFile(item.driveFileId);
    }

    await Document.findByIdAndDelete(req.params.id);

    res.json({ message: "Deleted successfully" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/api/folder/tree", async (req, res) => {
  try {
    const { rootId } = req.query;

    const buildTree = async (parentId) => {
      const folders = await Document.find({ parent: parentId || null, type: "folder" })
        .select("name type")
        .sort({ name: 1 })
        .lean();

      return Promise.all(
        folders.map(async (folder) => ({
          _id: folder._id,
          name: folder.name,
          type: folder.type,
          children: await buildTree(folder._id)
        }))
      );
    };

    res.json({ tree: await buildTree(rootId) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/api/admin/link/create", adminOnly, async (req, res) => {
  try {
    const { name, url, parentId } = req.body;

    if (!name) return res.status(400).json({ message: "Link name required" });
    if (!url) return res.status(400).json({ message: "URL required" });

    try {
      if (!["http:", "https:"].includes(new URL(url).protocol)) {
        return res.status(400).json({ message: "Invalid URL format" });
      }
    } catch (e) {
      return res.status(400).json({ message: "Invalid URL format" });
    }

    if (parentId) {
      const parent = await Document.findById(parentId);
      if (!parent) return res.status(404).json({ message: "Parent folder not found" });
      if (parent.type !== "folder") return res.status(400).json({ message: "Parent must be a folder" });
    }

    const existing = await Document.findOne({ name, parent: parentId || null, type: "link" });
    if (existing) return res.status(400).json({ message: "Link with this name already exists" });

    const embedding = await generateQueryEmbedding(name + " " + url);

    const link = await Document.create({
      name,
      type: "link",
      url,
      mimeType: "link",
      storedName: name,
      embedding,
      parent: parentId || null,
      createdBy: req.user.id
    });

    res.json({ message: "Link created", link });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.patch("/api/admin/item/:id/bookmark-toggle", adminOnly, async (req, res) => {
  try {
    const { enabled } = req.body;

    if (typeof enabled !== "boolean") {
      return res.status(400).json({ message: "enabled field must be boolean" });
    }

    const item = await Document.findById(req.params.id);
    if (!item) return res.status(404).json({ message: "Item not found" });

    item.bookmarkEnabled = enabled;
    await item.save();

    res.json({
      message: `Bookmarking ${enabled ? "enabled" : "disabled"}`,
      item: { id: item._id, name: item.name, bookmarkEnabled: item.bookmarkEnabled }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.patch("/api/admin/item/:id/preview-toggle", adminOnly, async (req, res) => {
  try {
    const { enabled, pageCount } = req.body;

    if (typeof enabled !== "boolean") {
      return res.status(400).json({ message: "enabled field must be boolean" });
    }
    if (pageCount !== undefined && (typeof pageCount !== "number" || pageCount < 1 || pageCount > 3)) {
      return res.status(400).json({ message: "pageCount must be a number between 1 and 3" });
    }

    const doc = await Document.findById(req.params.id);
    if (!doc) return res.status(404).json({ message: "Item not found" });
    if (doc.type !== "file") return res.status(400).json({ message: "Preview is only supported for files" });

    doc.previewEnabled = enabled;
    if (pageCount !== undefined) doc.previewPageCount = pageCount;
    await doc.save();

    res.json({
      message: `Preview ${enabled ? "enabled" : "disabled"}`,
      item: {
        id: doc._id,
        name: doc.name,
        previewEnabled: doc.previewEnabled,
        previewPageCount: doc.previewPageCount
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/api/admin/excel/:id/checkmark-fields", adminOnly, async (req, res) => {
  try {
    const doc = await Document.findById(req.params.id).select("type excelCheckmarkFields");
    if (!doc) return res.status(404).json({ message: "Excel file not found" });
    if (doc.type !== "excel") return res.status(400).json({ message: "This is not an Excel file" });

    res.json({ checkmarkFields: doc.excelCheckmarkFields || [] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/api/admin/excel/:id/checkmark-fields", adminOnly, async (req, res) => {
  try {
    const { fields } = req.body;

    if (!Array.isArray(fields)) return res.status(400).json({ message: "fields must be an array" });
    if (fields.some((f) => !f?.fieldName?.trim() || !f?.fieldId)) {
      return res.status(400).json({ message: "Each field must have fieldName and fieldId" });
    }
    if (fields.some((f) => f.checkmarkType && !CHECKMARK_TYPES.includes(f.checkmarkType))) {
      return res.status(400).json({ message: `checkmarkType must be one of: ${CHECKMARK_TYPES.join(", ")}` });
    }
    if (new Set(fields.map((f) => f.fieldId)).size !== fields.length) {
      return res.status(400).json({ message: "fieldId must be unique" });
    }

    const doc = await Document.findById(req.params.id);
    if (!doc) return res.status(404).json({ message: "Excel file not found" });
    if (doc.type !== "excel") return res.status(400).json({ message: "This is not an Excel file" });

    const existing = new Map((doc.excelCheckmarkFields || []).map((f) => [f.fieldId, f]));

    doc.excelCheckmarkFields = fields.map((f) => ({
      fieldName: f.fieldName.trim(),
      fieldId: f.fieldId,
      checkmarkType: f.checkmarkType || "checkbox",
      createdAt: existing.get(f.fieldId)?.createdAt || new Date()
    }));

    await doc.save();

    res.json({ message: "Checkmark fields updated", fields: doc.excelCheckmarkFields });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete("/api/admin/excel/:id/checkmark-field/:fieldId", adminOnly, async (req, res) => {
  try {
    const { id, fieldId } = req.params;

    const doc = await Document.findById(id);
    if (!doc) return res.status(404).json({ message: "Excel file not found" });
    if (doc.type !== "excel") return res.status(400).json({ message: "This is not an Excel file" });

    if (!doc.excelCheckmarkFields.some((f) => f.fieldId === fieldId)) {
      return res.status(404).json({ message: "Checkmark field not found" });
    }

    doc.excelCheckmarkFields = doc.excelCheckmarkFields.filter((f) => f.fieldId !== fieldId);

    Object.values(doc.rowCheckmarks || {}).forEach((rows) => {
      Object.values(rows || {}).forEach((ticks) => {
        if (ticks) delete ticks[fieldId];
      });
    });
    doc.markModified("rowCheckmarks");

    await doc.save();

    res.json({ message: "Checkmark field removed", fields: doc.excelCheckmarkFields });
  } catch (err) {
    console.error("Delete checkmark field error:", err);
    res.status(500).json({ error: err.message });
  }
});

router.post("/api/user/bookmark/:id", requireUser, async (req, res) => {
  try {
    const item = await Document.findById(req.params.id);
    if (!item) return res.status(404).json({ message: "Item not found" });

    if (!item.bookmarkEnabled) {
      return res.status(403).json({ message: "Bookmarking is not enabled for this item" });
    }

    if (item.bookmarks.some((b) => String(b.userId) === req.user.id)) {
      return res.status(400).json({ message: "Already bookmarked" });
    }

    item.bookmarks.push({ userId: req.user.id, bookmarkedAt: new Date() });
    await item.save();

    res.json({ message: "Bookmarked successfully", bookmarked: true, bookmarkCount: item.bookmarks.length });
  } catch (err) {
    console.error("Bookmark error:", err);
    res.status(500).json({ error: err.message });
  }
});

router.delete("/api/user/bookmark/:id", requireUser, async (req, res) => {
  try {
    const item = await Document.findById(req.params.id);
    if (!item) return res.status(404).json({ message: "Item not found" });

    const index = item.bookmarks.findIndex((b) => String(b.userId) === req.user.id);
    if (index > -1) {
      item.bookmarks.splice(index, 1);
      await item.save();
    }

    res.json({ message: "Bookmark removed", bookmarked: false, bookmarkCount: item.bookmarks.length });
  } catch (err) {
    console.error("Unbookmark error:", err);
    res.status(500).json({ error: err.message });
  }
});

router.get("/api/user/bookmarks", requireUser, async (req, res) => {
  try {
    const userId = req.user.id;
    const items = await Document.find({ "bookmarks.userId": userId })
      .select("-embedding -jsonData -rowCheckmarks")
      .populate("parent", "name type")
      .sort({ updatedAt: -1 });

    const bookmarks = await Promise.all(
      items.map(async (item) => {
        const access = await checkFullPathAccess(item._id, userId, null, false, req.user.isPremium);
        const bookmarkedAt = item.bookmarks.find((b) => String(b.userId) === userId)?.bookmarkedAt;
        const view = access.hasAccess
          ? { ...toPublicItem(req, item), hasAccess: true }
          : toLockedItem(item, access.reason);
        return { ...view, bookmarkedAt };
      })
    );

    res.json({ bookmarks, count: bookmarks.length });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/api/user/excel/:id/row-checkmark", requireUser, async (req, res) => {
  try {
    const { rowIndex, fieldId, checked } = req.body;

    if (!Number.isInteger(rowIndex) || rowIndex < 0 || typeof checked !== "boolean") {
      return res.status(400).json({ message: "rowIndex (number) and checked (boolean) required" });
    }
    if (!fieldId) return res.status(400).json({ message: "fieldId is required" });

    const doc = await Document.findById(req.params.id);
    if (!doc) return res.status(404).json({ message: "Excel file not found" });
    if (doc.type !== "excel") return res.status(400).json({ message: "This is not an Excel file" });

    if (!doc.excelCheckmarkFields.some((f) => f.fieldId === fieldId)) {
      return res.status(400).json({ message: "Invalid fieldId. Field does not exist." });
    }

    const userId = req.user.id;
    if (!doc.rowCheckmarks) doc.rowCheckmarks = {};
    if (!doc.rowCheckmarks[userId]) doc.rowCheckmarks[userId] = {};
    if (!doc.rowCheckmarks[userId][rowIndex]) doc.rowCheckmarks[userId][rowIndex] = {};
    doc.rowCheckmarks[userId][rowIndex][fieldId] = checked;

    doc.markModified("rowCheckmarks");
    await doc.save();

    res.json({ message: "Checkmark updated", rowIndex, fieldId, checked });
  } catch (err) {
    console.error("Row checkmark error:", err);
    res.status(500).json({ error: err.message });
  }
});

router.get("/api/user/excel/:id/checkmarks", requireUser, async (req, res) => {
  try {
    const doc = await Document.findById(req.params.id)
      .select("excelCheckmarkFields rowCheckmarks name type");

    if (!doc) return res.status(404).json({ message: "Excel file not found" });
    if (doc.type !== "excel") return res.status(400).json({ message: "This is not an Excel file" });

    res.json({
      checkmarkFields: doc.excelCheckmarkFields || [],
      userCheckmarks: doc.rowCheckmarks?.[req.user.id] || {}
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.patch("/api/admin/excel/:id/edit", adminOnly, async (req, res) => {
  try {
    const { action, data } = req.body;
    const doc = await Document.findById(req.params.id);

    if (!doc) return res.status(404).json({ message: "Excel file not found" });
    if (doc.type !== "excel") return res.status(400).json({ message: "This is not an Excel file" });

    const { sheetName, rowIndex, columnName, newValue, newColumnName, newRowData } = data;

    if (!doc.jsonData[sheetName]) return res.status(400).json({ message: "Invalid sheet" });

    const rows = doc.jsonData[sheetName];

    switch (action) {
      case "UPDATE_CELL":
        if (rows[rowIndex] === undefined) return res.status(400).json({ message: "Invalid sheet or row" });
        rows[rowIndex][columnName] = newValue;
        break;

      case "UPDATE_HEADER":
        doc.jsonData[sheetName] = rows.map((row) =>
          Object.fromEntries(
            Object.entries(row).map(([key, val]) => [key === columnName ? newColumnName : key, val])
          )
        );
        break;

      case "DELETE_ROW":
        rows.splice(rowIndex, 1);
        doc.rowCount = Math.max(0, (doc.rowCount || 0) - 1);
        break;

      case "DELETE_COLUMN":
        doc.jsonData[sheetName] = rows.map((row) => {
          const newRow = { ...row };
          delete newRow[columnName];
          return newRow;
        });
        if (doc.jsonData[sheetName].length > 0) {
          doc.columnCount = Object.keys(doc.jsonData[sheetName][0]).length;
        }
        break;

      case "ADD_ROW": {
        const headers = rows.length > 0 ? Object.keys(rows[0]) : [];
        rows.push(newRowData || Object.fromEntries(headers.map((h) => [h, ""])));
        doc.rowCount = (doc.rowCount || 0) + 1;
        break;
      }

      case "ADD_COLUMN": {
        const colName = newColumnName || `Column_${Date.now()}`;
        doc.jsonData[sheetName] = rows.map((row) => ({ ...row, [colName]: "" }));
        doc.columnCount = (doc.columnCount || 0) + 1;
        break;
      }

      case "UPDATE_SHEET":
        if (!data.sheetData) return res.status(400).json({ message: "Sheet data required" });
        doc.jsonData[sheetName] = data.sheetData;
        doc.rowCount = data.sheetData.length;
        doc.columnCount = data.sheetData.length > 0 ? Object.keys(data.sheetData[0]).length : 0;
        break;

      default:
        return res.status(400).json({ message: "Invalid action" });
    }

    doc.markModified("jsonData");
    doc.updatedAt = new Date();
    await doc.save();

    res.json({
      message: "Excel data updated successfully",
      data: doc.jsonData[sheetName],
      rowCount: doc.rowCount,
      columnCount: doc.columnCount
    });
  } catch (err) {
    console.error("Excel edit error:", err);
    res.status(500).json({ error: err.message });
  }
});

router.patch("/api/admin/access/:id/level", adminOnly, async (req, res) => {
  try {
    const { accessLevel, inheritParentAccess } = req.body;

    if (!["public", "private", "locked"].includes(accessLevel)) {
      return res.status(400).json({ message: "Invalid access level. Must be: public, private, or locked" });
    }

    const doc = await Document.findById(req.params.id);
    if (!doc) return res.status(404).json({ message: "Document not found" });

    doc.accessLevel = accessLevel;
    if (typeof inheritParentAccess === "boolean") doc.inheritParentAccess = inheritParentAccess;
    await doc.save();

    res.json({
      message: `Access level set to ${accessLevel}`,
      document: {
        id: doc._id,
        name: doc.name,
        type: doc.type,
        accessLevel: doc.accessLevel,
        inheritParentAccess: doc.inheritParentAccess
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/api/admin/access/:id/generate-link", adminOnly, async (req, res) => {
  try {
    const { expiryHours, maxAccessCount } = req.body;

    const doc = await Document.findById(req.params.id);
    if (!doc) return res.status(404).json({ message: "Document not found" });
    if (doc.accessLevel !== "private") {
      return res.status(400).json({ message: "Can only generate links for private documents" });
    }

    const linkId = crypto.randomBytes(32).toString("hex");
    const expiresAt = expiryHours ? new Date(Date.now() + expiryHours * 60 * 60 * 1000) : null;

    doc.privateAccessLinks.push({
      linkId,
      expiresAt,
      maxAccessCount: maxAccessCount || null,
      createdBy: req.user.id,
      isActive: true,
      accessCount: 0
    });

    await doc.save();

    res.json({
      message: "Private access link generated",
      linkId,
      accessUrl: `${getClientUrl()}/access/${doc._id}?key=${linkId}`,
      expiresAt,
      maxAccessCount
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete("/api/admin/access/:id/link/:linkId", adminOnly, async (req, res) => {
  try {
    const doc = await Document.findById(req.params.id);
    if (!doc) return res.status(404).json({ message: "Document not found" });

    const link = doc.privateAccessLinks.find((l) => l.linkId === req.params.linkId);
    if (!link) return res.status(404).json({ message: "Link not found" });

    link.isActive = false;
    await doc.save();

    res.json({ message: "Access link revoked" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/api/admin/access/:id/grant-user", adminOnly, async (req, res) => {
  try {
    const { userId } = req.body;
    if (!userId) return res.status(400).json({ message: "User ID required" });

    const user = await User.findById(userId);
    if (!user) return res.status(404).json({ message: "User not found" });

    const doc = await Document.findById(req.params.id);
    if (!doc) return res.status(404).json({ message: "Document not found" });

    if (doc.grantedUsers.some((g) => g.userId.toString() === userId)) {
      return res.status(400).json({ message: "User already has access" });
    }

    doc.grantedUsers.push({ userId, grantedBy: req.user.id, grantedAt: new Date() });
    await doc.save();

    const documentUrl = `${getClientUrl()}/documents/${doc._id}`;
    const message = `You have been granted access to "${escapeHtml(doc.name)}".`;
    const body = `
      <p>An administrator has granted you access to the following document:</p>
      <p><strong>Document:</strong> ${escapeHtml(doc.name)}</p>
      <p><strong>Type:</strong> ${doc.type}</p>
      <p>You can now access this document at: <a href="${documentUrl}">${documentUrl}</a></p>
    `;

    await sendEmail(
      user.email,
      "Access Granted - Document Portal",
      getReplyEmailTemplate2(escapeHtml(user.name), message, body)
    );

    res.json({
      message: "Access granted to user",
      user: { id: user._id, name: user.name, email: user.email }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete("/api/admin/access/:id/revoke-user/:userId", adminOnly, async (req, res) => {
  try {
    const doc = await Document.findById(req.params.id);
    if (!doc) return res.status(404).json({ message: "Document not found" });

    doc.grantedUsers = doc.grantedUsers.filter((g) => g.userId.toString() !== req.params.userId);
    await doc.save();

    res.json({ message: "User access revoked" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/api/admin/access-requests", adminOnly, async (req, res) => {
  try {
    const { status, limit = 50 } = req.query;
    const query = ["pending", "approved", "rejected"].includes(status) ? { status } : {};

    const requests = await AccessRequest.find(query)
      .populate("documentId", "name type size accessLevel")
      .populate("userId", "name email")
      .sort({ requestedAt: -1 })
      .limit(parseInt(limit, 10) || 50);

    res.json({ requests, count: requests.length });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/api/admin/access-requests/:requestId/approve", adminOnly, async (req, res) => {
  try {
    const { expiryHours, adminResponse } = req.body;

    const request = await AccessRequest.findById(req.params.requestId).populate("documentId");
    if (!request) return res.status(404).json({ message: "Request not found" });
    if (request.status !== "pending") return res.status(400).json({ message: "Request already processed" });

    const doc = request.documentId;
    if (!doc) return res.status(404).json({ message: "Document not found" });

    const linkId = crypto.randomBytes(32).toString("hex");
    const expiresAt = new Date(Date.now() + (expiryHours || 30 * 24) * 60 * 60 * 1000);

    doc.privateAccessLinks.push({
      linkId,
      expiresAt,
      maxAccessCount: null,
      createdBy: req.user.id,
      isActive: true,
      accessCount: 0
    });
    await doc.save();

    const accessUrl = `${getClientUrl()}/access/${doc._id}?key=${linkId}`;

    request.status = "approved";
    request.adminResponse = adminResponse || "Your access request has been approved.";
    request.respondedAt = new Date();
    request.respondedBy = req.user.id;
    request.accessLink = accessUrl;
    request.accessLinkId = linkId;
    request.accessLinkExpiry = expiresAt;
    request.responseEmailSent = true;
    await request.save();

    const message = `Your access request for "${escapeHtml(doc.name)}" has been approved!`;
    const body = `
      <p>Good news! Your request to access the following document has been approved:</p>
      <p><strong>Document:</strong> ${escapeHtml(doc.name)}</p>
      <p><strong>Type:</strong> ${doc.type}</p>
      ${adminResponse ? `<p><strong>Admin Message:</strong> ${escapeHtml(adminResponse)}</p>` : ""}
      <br>
      <p>Click the link below to access the document:</p>
      <a href="${accessUrl}" style="display: inline-block; padding: 12px 24px; background-color: #2c2c2c; color: white; text-decoration: none; border-radius: 5px; margin: 15px 0;">Access Document</a>
      <p><strong>Link expires:</strong> ${expiresAt.toLocaleString()}</p>
      <p><em>Note: Please save this link as you'll need it to access the document.</em></p>
    `;

    await sendEmail(
      request.userEmail,
      "Access Request Approved - Document Portal",
      getReplyEmailTemplate2(escapeHtml(request.userName), message, body)
    );

    res.json({ message: "Access request approved and email sent", request, accessUrl });
  } catch (err) {
    console.error("Approve request error:", err);
    res.status(500).json({ error: err.message });
  }
});

router.post("/api/admin/access-requests/:requestId/reject", adminOnly, async (req, res) => {
  try {
    const { adminResponse } = req.body;

    const request = await AccessRequest.findById(req.params.requestId).populate("documentId", "name type");
    if (!request) return res.status(404).json({ message: "Request not found" });
    if (request.status !== "pending") return res.status(400).json({ message: "Request already processed" });

    request.status = "rejected";
    request.adminResponse = adminResponse || "Your access request has been rejected.";
    request.respondedAt = new Date();
    request.respondedBy = req.user.id;
    request.responseEmailSent = true;
    await request.save();

    const name = escapeHtml(request.documentId?.name);
    const message = `Your access request for "${name}" has been reviewed.`;
    const body = `
      <p>We have reviewed your request to access "${name}".</p>
      <p>Unfortunately, we are unable to grant access at this time.</p>
      ${adminResponse ? `<p><strong>Reason:</strong> ${escapeHtml(adminResponse)}</p>` : ""}
      <p>If you have any questions, please contact the administrator.</p>
    `;

    await sendEmail(
      request.userEmail,
      "Access Request Update - Document Portal",
      getReplyEmailTemplate2(escapeHtml(request.userName), message, body)
    );

    res.json({ message: "Access request rejected and email sent", request });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/api/admin/access/:id/settings", adminOnly, async (req, res) => {
  try {
    const doc = await Document.findById(req.params.id)
      .populate("grantedUsers.userId", "name email")
      .populate("grantedUsers.grantedBy", "name email")
      .populate("privateAccessLinks.createdBy", "name email");

    if (!doc) return res.status(404).json({ message: "Document not found" });

    res.json({
      document: {
        id: doc._id,
        name: doc.name,
        type: doc.type,
        accessLevel: doc.accessLevel,
        inheritParentAccess: doc.inheritParentAccess
      },
      grantedUsers: doc.grantedUsers,
      privateAccessLinks: doc.privateAccessLinks.map((link) => ({
        linkId: link.linkId,
        createdAt: link.createdAt,
        expiresAt: link.expiresAt,
        accessCount: link.accessCount,
        maxAccessCount: link.maxAccessCount,
        isActive: link.isActive,
        createdBy: link.createdBy,
        accessUrl: `${getClientUrl()}/access/${doc._id}?key=${link.linkId}`
      }))
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/api/user/request-access/:id", async (req, res) => {
  try {
    const { name, email, message, userId } = req.body;

    if ([name, email, message].some((v) => typeof v !== "string" || !v.trim())) {
      return res.status(400).json({ message: "Name, email, and message are required" });
    }

    const doc = await Document.findById(req.params.id);
    if (!doc) return res.status(404).json({ message: "Document not found" });
    if (doc.accessLevel === "public") return res.status(400).json({ message: "This document is already public" });

    const existingRequest = await AccessRequest.findOne({
      documentId: doc._id,
      userEmail: email,
      status: "pending"
    });

    if (existingRequest) {
      return res.status(400).json({ message: "You already have a pending request for this document" });
    }

    const request = await AccessRequest.create({
      documentId: doc._id,
      userName: name,
      userEmail: email,
      userId: /^[a-f0-9]{24}$/i.test(userId) ? userId : null,
      requestMessage: message,
      requestedAt: new Date(),
      status: "pending"
    });

    const safeName = escapeHtml(name);
    const safeMessage = escapeHtml(message);
    const safeDocName = escapeHtml(doc.name);

    const adminBody = `
      <h3>Access Request Details</h3>
      <p><strong>Document:</strong> ${safeDocName}</p>
      <p><strong>Type:</strong> ${doc.type}</p>
      <p><strong>Requested by:</strong> ${safeName} (${escapeHtml(email)})</p>
      <p><strong>Message:</strong></p>
      <p style="background: #f5f5f5; padding: 15px; border-radius: 5px;">${safeMessage}</p>
      <br>
      <p>To review and respond to this request, please log in to your admin dashboard:</p>
      <a href="${process.env.CLIENT_URL || "https://connectwithaaditiyaadmin.onrender.com"}/admin/access-requests" style="display: inline-block; padding: 12px 24px; background-color: #2c2c2c; color: white; text-decoration: none; border-radius: 5px; margin: 15px 0;">View Access Requests</a>
      <p><strong>Request ID:</strong> ${request._id}</p>
    `;

    await sendEmail(
      ADMIN_EMAIL,
      "New Access Request - Document Portal",
      getReplyEmailTemplate2("Admin", `New access request received for document: ${safeDocName}`, adminBody)
    );

    const userBody = `
      <p>Thank you for your interest in accessing "${safeDocName}".</p>
      <p>Your request has been forwarded to the administrator and is currently pending review.</p>
      <p><strong>Your Message:</strong></p>
      <p style="background: #f5f5f5; padding: 15px; border-radius: 5px;">${safeMessage}</p>
      <p>You will receive an email notification once your request has been reviewed.</p>
      <p><strong>Request ID:</strong> ${request._id}</p>
    `;

    await sendEmail(
      email,
      "Access Request Submitted - Document Portal",
      getReplyEmailTemplate2(safeName, `Your access request for "${safeDocName}" has been submitted.`, userBody)
    );

    request.requestEmailSent = true;
    await request.save();

    res.json({ message: "Access request submitted successfully", requestId: request._id });
  } catch (err) {
    console.error("Request access error:", err);
    res.status(500).json({ error: err.message });
  }
});

router.get("/api/user/my-access-requests", requireUser, async (req, res) => {
  try {
    const requests = await AccessRequest.find({ userEmail: req.user.email })
      .populate("documentId", "name type size")
      .sort({ requestedAt: -1 });

    res.json({ requests, count: requests.length });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/api/user/check-access/:id", optionalAuth, async (req, res) => {
  try {
    const { linkId } = req.query;
    const doc = await Document.findById(req.params.id)
      .select("name type size accessLevel inheritParentAccess");

    if (!doc) return res.status(404).json({ message: "Document not found" });

    const access = await checkFullPathAccess(
      doc._id,
      getUserId(req),
      linkId,
      req.user.isAdmin,
      req.user.isPremium
    );

    res.json({
      hasAccess: access.hasAccess,
      reason: access.reason,
      accessLevel: doc.accessLevel,
      documentInfo: { name: doc.name, type: doc.type, size: doc.size }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/api/user/access-via-link/:id", optionalAuth, async (req, res) => {
  try {
    const { linkId } = req.body;
    if (!linkId) return res.status(400).json({ message: "Link ID required" });

    if (!(await passesHumanCheck(req, res))) return;

    const doc = await Document.findById(req.params.id);
    if (!doc) return res.status(404).json({ message: "Document not found" });

    const access = await checkFullPathAccess(doc._id, getUserId(req), linkId);
    if (!access.hasAccess) {
      return res.status(403).json({
        message: access.reason,
        details: access.lockedItem || access.privateItem
      });
    }

    const link = await countLinkUse(doc, linkId);

    res.json({ message: "Access granted", accessCount: link ? link.accessCount : 0 });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;