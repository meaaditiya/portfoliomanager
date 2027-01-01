const jwt = require("jsonwebtoken");
const https = require("https");
const { Document } = require("../models/Document");
const User = require("../models/userSchema");
const BlacklistedToken = require("../models/blacklistedtoken");

const VIEW_LEVELS = ["everyone", "users", "premium", "admin"];
const DOWNLOAD_LEVELS = ["everyone", "users", "premium", "nobody"];

const getToken = (req) => req.cookies?.token || req.headers.authorization?.split(" ")[1];

const isPdf = (doc) => doc?.type === "file" && Boolean(doc.mimeType?.includes("pdf"));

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

const verifyTurnstile = (token) =>
  new Promise((resolve) => {
    const postData = new URLSearchParams({
      secret: process.env.TURNSTILE_SECRET_KEY,
      response: String(token)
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
            resolve(false);
          }
        });
      }
    );

    request.on("error", () => resolve(false));
    request.write(postData);
    request.end();
  });

const stricter = (levels, a, b) => (levels.indexOf(b) > levels.indexOf(a) ? b : a);

const allows = (level, user) => {
  if (user.isAdmin || level === "everyone") return true;
  if (level === "users") return Boolean(user.isAuthenticated);
  if (level === "premium") return Boolean(user.isPremium);
  return false;
};

const getPath = async (documentId) => {
  const path = [];
  let current = await Document.findById(documentId).select("-jsonData -embedding -rowCheckmarks");
  while (current) {
    path.unshift(current);
    current = current.parent
      ? await Document.findById(current.parent).select("-jsonData -embedding -rowCheckmarks")
      : null;
  }
  return path;
};

const checkFullPathAccess = async (documentId, userId, linkId = null, isAdmin = false, isPremium = false) => {
  const path = await getPath(documentId);
  if (!path.length) return { hasAccess: false, reason: "Document not found" };

  const viewBy = path.reduce((level, d) => stricter(VIEW_LEVELS, level, d.viewBy || "everyone"), "everyone");
  const downloadBy = path.reduce(
    (level, d) => stricter(DOWNLOAD_LEVELS, level, d.downloadBy || "everyone"),
    "everyone"
  );

  const user = { isAuthenticated: Boolean(userId), isAdmin, isPremium };
  const canDownload = allows(downloadBy, user);

  if (isAdmin) return { hasAccess: true, canDownload: true };

  if (!allows(viewBy, user)) {
    const reasons = {
      users: "Please log in to view this",
      premium: "Premium members only",
      admin: "Not available"
    };
    return { hasAccess: false, reason: reasons[viewBy], hidden: viewBy === "admin" };
  }

  if (isPremium) return { hasAccess: true, canDownload };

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

  return { hasAccess: true, canDownload };
};

module.exports = {
  VIEW_LEVELS,
  DOWNLOAD_LEVELS,
  getToken,
  isPdf,
  resolveUser,
  verifyTurnstile,
  checkFullPathAccess
};