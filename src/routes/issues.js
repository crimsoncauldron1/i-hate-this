const express = require("express");
const db = require("../db");
const auth = require("../auth");
const { loadRepo, canRead } = require("./repos");

const router = express.Router();

router.get("/:owner/:name/issues", loadRepo, (req, res) => {
  if (!canRead(req.repo, req.user)) {
    return res.status(404).render("error", { message: "Repository not found." });
  }
  const state = req.query.state === "closed" ? "closed" : "open";
  const issues = db
    .prepare(
      `SELECT issues.*, users.username AS author_name
       FROM issues JOIN users ON users.id = issues.author_id
       WHERE issues.repo_id = ? AND issues.state = ?
       ORDER BY issues.number DESC`
    )
    .all(req.repo.id, state);
  res.render("issue-list", { repo: req.repo, issues, state });
});

router.get("/:owner/:name/issues/new", loadRepo, auth.requireLogin, (req, res) => {
  if (!canRead(req.repo, req.user)) {
    return res.status(404).render("error", { message: "Repository not found." });
  }
  res.render("issue-new", { repo: req.repo, error: null });
});

router.post("/:owner/:name/issues", loadRepo, auth.requireLogin, (req, res) => {
  if (!canRead(req.repo, req.user)) {
    return res.status(404).render("error", { message: "Repository not found." });
  }
  const title = (req.body.title || "").trim();
  const body = (req.body.body || "").trim().slice(0, 10000);
  if (!title) {
    return res.status(400).render("issue-new", { repo: req.repo, error: "Title is required." });
  }

  const insert = db.transaction(() => {
    const row = db
      .prepare("SELECT COALESCE(MAX(number), 0) + 1 AS next FROM issues WHERE repo_id = ?")
      .get(req.repo.id);
    db.prepare(
      `INSERT INTO issues (repo_id, number, author_id, title, body)
       VALUES (?, ?, ?, ?, ?)`
    ).run(req.repo.id, row.next, req.user.id, title, body);
    return row.next;
  });
  const number = insert();
  res.redirect(`/${req.params.owner}/${req.repoName}/issues/${number}`);
});

function loadIssue(req, res, next) {
  const issue = db
    .prepare(
      `SELECT issues.*, users.username AS author_name
       FROM issues JOIN users ON users.id = issues.author_id
       WHERE issues.repo_id = ? AND issues.number = ?`
    )
    .get(req.repo.id, req.params.number);
  if (!issue) return res.status(404).render("error", { message: "Issue not found." });
  req.issue = issue;
  next();
}

router.get("/:owner/:name/issues/:number", loadRepo, loadIssue, (req, res) => {
  if (!canRead(req.repo, req.user)) {
    return res.status(404).render("error", { message: "Repository not found." });
  }
  const comments = db
    .prepare(
      `SELECT comments.*, users.username AS author_name
       FROM comments JOIN users ON users.id = comments.author_id
       WHERE comments.issue_id = ?
       ORDER BY comments.created_at ASC`
    )
    .all(req.issue.id);
  res.render("issue-view", { repo: req.repo, issue: req.issue, comments });
});

router.post(
  "/:owner/:name/issues/:number/comments",
  loadRepo,
  loadIssue,
  auth.requireLogin,
  (req, res) => {
    if (!canRead(req.repo, req.user)) {
      return res.status(404).render("error", { message: "Repository not found." });
    }
    const body = (req.body.body || "").trim().slice(0, 10000);
    if (body) {
      db.prepare(
        "INSERT INTO comments (issue_id, author_id, body) VALUES (?, ?, ?)"
      ).run(req.issue.id, req.user.id, body);
    }
    res.redirect(`/${req.params.owner}/${req.repoName}/issues/${req.params.number}`);
  }
);

router.post(
  "/:owner/:name/issues/:number/state",
  loadRepo,
  loadIssue,
  auth.requireLogin,
  (req, res) => {
    if (req.user.id !== req.repo.owner_id && req.user.id !== req.issue.author_id) {
      return res.status(403).render("error", { message: "Not permitted to change this issue." });
    }
    const next = req.body.state === "closed" ? "closed" : "open";
    db.prepare("UPDATE issues SET state = ? WHERE id = ?").run(next, req.issue.id);
    res.redirect(`/${req.params.owner}/${req.repoName}/issues/${req.params.number}`);
  }
);

module.exports = router;
