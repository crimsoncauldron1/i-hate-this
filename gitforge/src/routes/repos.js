const express = require("express");
const path = require("path");
const db = require("../db");
const auth = require("../auth");
const git = require("../git");

const router = express.Router();

const REPO_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/;

function getRepo(ownerName, repoName) {
  return db
    .prepare(
      `SELECT repos.*, users.username AS owner_name
       FROM repos JOIN users ON users.id = repos.owner_id
       WHERE users.username = ? AND repos.name = ?`
    )
    .get(ownerName, repoName);
}

function canRead(repo, user) {
  if (!repo.is_private) return true;
  return user && user.id === repo.owner_id;
}

function canWrite(repo, user) {
  return user && user.id === repo.owner_id;
}

// Loads :owner/:name (repo dir can carry a literal ".git" suffix for the
// smart-HTTP routes, so strip it before the DB lookup).
function loadRepo(req, res, next) {
  const owner = req.params.owner;
  const name = req.params.name.replace(/\.git$/, "");
  const repo = getRepo(owner, name);
  if (!repo) return res.status(404).render("error", { message: "Repository not found." });
  req.repo = repo;
  req.repoName = name;
  req.repoDir = git.repoDir(owner, name);
  next();
}

router.get("/", (req, res) => {
  const repos = db
    .prepare(
      `SELECT repos.*, users.username AS owner_name
       FROM repos JOIN users ON users.id = repos.owner_id
       WHERE repos.is_private = 0 OR repos.owner_id = ?
       ORDER BY repos.created_at DESC`
    )
    .all(req.user ? req.user.id : -1);
  res.render("index", { repos });
});

router.get("/new", auth.requireLogin, (req, res) => {
  res.render("repo-new", { error: null });
});

router.post("/repos", auth.requireLogin, async (req, res) => {
  const name = (req.body.name || "").trim();
  const description = (req.body.description || "").trim().slice(0, 500);
  const isPrivate = req.body.is_private ? 1 : 0;

  if (!REPO_NAME_RE.test(name)) {
    return res.status(400).render("repo-new", {
      error: "Repo name: 1-100 chars, letters/digits/dot/hyphen/underscore.",
    });
  }
  if (getRepo(req.user.username, name)) {
    return res.status(409).render("repo-new", { error: "You already have a repo with that name." });
  }

  db.prepare(
    "INSERT INTO repos (owner_id, name, description, is_private) VALUES (?, ?, ?, ?)"
  ).run(req.user.id, name, description, isPrivate);

  await git.initBareRepo(req.user.username, name);
  res.redirect(`/${req.user.username}/${name}`);
});

// --- Smart HTTP git transport ---
// These must come before the human-facing :owner/:name routes below since
// they match on a literal ".git" path segment.

function parseBasicAuth(req) {
  const hdr = req.headers.authorization || "";
  const m = /^Basic\s+(.+)$/i.exec(hdr);
  if (!m) return null;
  const decoded = Buffer.from(m[1], "base64").toString("utf8");
  const idx = decoded.indexOf(":");
  if (idx === -1) return null;
  return { username: decoded.slice(0, idx), password: decoded.slice(idx + 1) };
}

async function requireGitAuth(req, res) {
  const creds = parseBasicAuth(req);
  if (!creds) {
    res.setHeader("WWW-Authenticate", 'Basic realm="gitforge"');
    res.status(401).end("Authentication required.");
    return null;
  }
  const user = auth.findUserByName(creds.username);
  if (!user || !(await auth.verifyPassword(user, creds.password))) {
    res.setHeader("WWW-Authenticate", 'Basic realm="gitforge"');
    res.status(401).end("Invalid credentials.");
    return null;
  }
  return user;
}

router.get("/:owner/:name/info/refs", loadRepo, async (req, res) => {
  const service = (req.query.service || "").replace(/^git-/, "");
  const isWrite = service === "receive-pack";

  let gitUser = "";
  if (isWrite || !canRead(req.repo, null)) {
    const user = await requireGitAuth(req, res);
    if (!user) return;
    if (isWrite && !canWrite(req.repo, user)) {
      return res.status(403).end("You do not have push access to this repository.");
    }
    if (!isWrite && !canRead(req.repo, user)) {
      return res.status(403).end("You do not have read access to this repository.");
    }
    gitUser = user.username;
  }

  req.gitUser = gitUser;
  req.gitPathInfo = "/info/refs";
  git.smartHttpBackend(req, res, req.repoDir, service);
});

router.post(
  "/:owner/:name/git-upload-pack",
  loadRepo,
  async (req, res) => {
    let gitUser = "";
    if (!canRead(req.repo, null)) {
      const user = await requireGitAuth(req, res);
      if (!user) return;
      if (!canRead(req.repo, user)) {
        return res.status(403).end("You do not have read access to this repository.");
      }
      gitUser = user.username;
    }
    req.gitUser = gitUser;
    req.gitPathInfo = "/git-upload-pack";
    res.setHeader("Content-Type", "application/x-git-upload-pack-result");
    git.smartHttpBackend(req, res, req.repoDir, "upload-pack");
  }
);

router.post(
  "/:owner/:name/git-receive-pack",
  loadRepo,
  async (req, res) => {
    const user = await requireGitAuth(req, res);
    if (!user) return;
    if (!canWrite(req.repo, user)) {
      return res.status(403).end("You do not have push access to this repository.");
    }
    req.gitUser = user.username;
    req.gitPathInfo = "/git-receive-pack";
    res.setHeader("Content-Type", "application/x-git-receive-pack-result");
    git.smartHttpBackend(req, res, req.repoDir, "receive-pack");
  }
);

// --- Human-facing browse views ---

router.get("/:owner/:name", loadRepo, async (req, res) => {
  if (!canRead(req.repo, req.user)) {
    return res.status(404).render("error", { message: "Repository not found." });
  }
  const hasCommits = await git.hasCommits(req.repoDir);
  const branch = hasCommits ? await git.defaultBranch(req.repoDir) : null;
  const branches = hasCommits ? await git.listBranches(req.repoDir) : [];
  const entries = hasCommits ? await git.listTree(req.repoDir, branch, "") : [];
  const log = hasCommits ? await git.commitLog(req.repoDir, branch, 1) : [];
  const cloneUrl = `${req.protocol}://${req.get("host")}/${req.params.owner}/${req.repoName}.git`;

  res.render("repo-view", {
    repo: req.repo,
    hasCommits,
    branch,
    branches,
    entries,
    path: "",
    lastCommit: log[0] || null,
    cloneUrl,
  });
});

router.get("/:owner/:name/tree/:branch/:subpath(.*)?", loadRepo, async (req, res) => {
  if (!canRead(req.repo, req.user)) {
    return res.status(404).render("error", { message: "Repository not found." });
  }
  const branch = req.params.branch;
  const subpath = req.params.subpath || "";
  const entries = await git.listTree(req.repoDir, branch, subpath);
  const branches = await git.listBranches(req.repoDir);
  const log = await git.commitLog(req.repoDir, branch, 1);
  const cloneUrl = `${req.protocol}://${req.get("host")}/${req.params.owner}/${req.repoName}.git`;

  res.render("repo-view", {
    repo: req.repo,
    hasCommits: true,
    branch,
    branches,
    entries,
    path: subpath,
    lastCommit: log[0] || null,
    cloneUrl,
  });
});

router.get("/:owner/:name/blob/:branch/:filepath(.*)", loadRepo, async (req, res) => {
  if (!canRead(req.repo, req.user)) {
    return res.status(404).render("error", { message: "Repository not found." });
  }
  const { branch, filepath } = req.params;
  let content;
  try {
    content = await git.readFile(req.repoDir, branch, filepath);
  } catch {
    return res.status(404).render("error", { message: "File not found." });
  }
  const isBinary = content.includes(0);
  res.render("file-view", {
    repo: req.repo,
    branch,
    filepath,
    content: isBinary ? null : content.toString("utf8"),
    isBinary,
    size: content.length,
  });
});

router.get("/:owner/:name/commits/:branch", loadRepo, async (req, res) => {
  if (!canRead(req.repo, req.user)) {
    return res.status(404).render("error", { message: "Repository not found." });
  }
  const log = await git.commitLog(req.repoDir, req.params.branch, 100);
  res.render("commits", { repo: req.repo, branch: req.params.branch, log });
});

router.get("/:owner/:name/commit/:hash", loadRepo, async (req, res) => {
  if (!canRead(req.repo, req.user)) {
    return res.status(404).render("error", { message: "Repository not found." });
  }
  let diff;
  try {
    diff = await git.commitDiff(req.repoDir, req.params.hash);
  } catch {
    return res.status(404).render("error", { message: "Commit not found." });
  }
  res.render("commit-diff", { repo: req.repo, hash: req.params.hash, diff });
});

module.exports = { router, loadRepo, canRead, canWrite, getRepo };
