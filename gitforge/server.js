const path = require("path");
const crypto = require("crypto");
const fs = require("fs");
const express = require("express");
const session = require("express-session");
const SqliteStoreFactory = require("better-sqlite3-session-store");

const db = require("./src/db");
const { attachUser } = require("./src/auth");
const authRoutes = require("./src/routes/auth-routes");
const { router: repoRoutes } = require("./src/routes/repos");
const issueRoutes = require("./src/routes/issues");

const SqliteStore = SqliteStoreFactory(session);

const SECRET_PATH = path.join(__dirname, "data", "session-secret");
function sessionSecret() {
  if (fs.existsSync(SECRET_PATH)) return fs.readFileSync(SECRET_PATH, "utf8");
  const secret = crypto.randomBytes(32).toString("hex");
  fs.mkdirSync(path.dirname(SECRET_PATH), { recursive: true });
  fs.writeFileSync(SECRET_PATH, secret, { mode: 0o600 });
  return secret;
}

const app = express();
app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "src", "views"));
app.disable("x-powered-by");

app.use(express.static(path.join(__dirname, "public")));

app.use(
  session({
    store: new SqliteStore({ client: db, expired: { clear: true, intervalMs: 900000 } }),
    secret: sessionSecret(),
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: "lax",
      maxAge: 7 * 24 * 60 * 60 * 1000,
    },
  })
);

// Git's smart-HTTP body is a raw packfile stream, not form data — only
// parse bodies on the human-facing form routes, identified by content-type.
app.use((req, res, next) => {
  const ct = req.headers["content-type"] || "";
  if (ct.includes("application/x-www-form-urlencoded")) {
    return express.urlencoded({ extended: false, limit: "1mb" })(req, res, next);
  }
  next();
});

app.use(attachUser);

app.use("/", authRoutes);
app.use("/", repoRoutes);
app.use("/", issueRoutes);

app.use((req, res) => {
  res.status(404).render("error", { message: "Page not found." });
});

app.use((err, req, res, next) => {
  console.error(err);
  if (res.headersSent) return next(err);
  res.status(500).render("error", { message: "Something went wrong." });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`GitForge listening on http://localhost:${PORT}`);
});
