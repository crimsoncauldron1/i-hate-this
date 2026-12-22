const express = require("express");
const auth = require("../auth");

const router = express.Router();

router.get("/register", (req, res) => {
  if (req.user) return res.redirect("/");
  res.render("register", { error: null });
});

router.post("/register", async (req, res) => {
  const { username, password, password2 } = req.body || {};
  if (!auth.validUsername(username)) {
    return res.status(400).render("register", {
      error:
        "Username: 2-39 chars, letters/digits/hyphen/underscore, must start alphanumeric.",
    });
  }
  if (typeof password !== "string" || password.length < 8) {
    return res
      .status(400)
      .render("register", { error: "Password must be at least 8 characters." });
  }
  if (password !== password2) {
    return res.status(400).render("register", { error: "Passwords don't match." });
  }
  if (auth.findUserByName(username)) {
    return res.status(409).render("register", { error: "Username already taken." });
  }
  const user = await auth.createUser(username, password);
  req.session.userId = user.id;
  res.redirect("/");
});

router.get("/login", (req, res) => {
  if (req.user) return res.redirect("/");
  res.render("login", { error: null });
});

router.post("/login", async (req, res) => {
  const { username, password } = req.body || {};
  const user = auth.findUserByName(username || "");
  const ok = user && (await auth.verifyPassword(user, password || ""));
  if (!ok) {
    return res.status(401).render("login", { error: "Invalid username or password." });
  }
  req.session.regenerate((err) => {
    if (err) return res.status(500).send("Session error.");
    req.session.userId = user.id;
    res.redirect("/");
  });
});

router.post("/logout", (req, res) => {
  req.session.destroy(() => res.redirect("/"));
});

module.exports = router;
