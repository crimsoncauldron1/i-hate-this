const bcrypt = require("bcrypt");
const db = require("./db");

const USERNAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9-_]{1,38}$/;
const BCRYPT_ROUNDS = 12;

function validUsername(name) {
  return typeof name === "string" && USERNAME_RE.test(name);
}

async function createUser(username, password) {
  const hash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  const stmt = db.prepare(
    "INSERT INTO users (username, password_hash) VALUES (?, ?)"
  );
  const info = stmt.run(username, hash);
  return { id: info.lastInsertRowid, username };
}

function findUserByName(username) {
  return db.prepare("SELECT * FROM users WHERE username = ?").get(username);
}

function findUserById(id) {
  return db.prepare("SELECT * FROM users WHERE id = ?").get(id);
}

async function verifyPassword(user, password) {
  return bcrypt.compare(password, user.password_hash);
}

function currentUser(req) {
  if (!req.session || !req.session.userId) return null;
  return findUserById(req.session.userId) || null;
}

function attachUser(req, res, next) {
  req.user = currentUser(req);
  res.locals.user = req.user;
  next();
}

function requireLogin(req, res, next) {
  if (!req.user) return res.redirect("/login");
  next();
}

module.exports = {
  validUsername,
  createUser,
  findUserByName,
  findUserById,
  verifyPassword,
  attachUser,
  requireLogin,
};
