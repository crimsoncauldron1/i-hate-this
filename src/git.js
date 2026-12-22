const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const REPO_ROOT = path.join(__dirname, "..", "data", "repos");

function repoDir(owner, name) {
  // owner/name are DB-validated identifiers (see routes/repos.js), never raw
  // user path segments, so this cannot escape REPO_ROOT.
  return path.join(REPO_ROOT, owner, `${name}.git`);
}

function repoExists(owner, name) {
  return fs.existsSync(repoDir(owner, name));
}

function initBareRepo(owner, name) {
  const dir = repoDir(owner, name);
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  return run("git", ["init", "--bare", "--initial-branch=main", dir]);
}

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { ...opts });
    let stdout = Buffer.alloc(0);
    let stderr = "";
    child.stdout.on("data", (d) => (stdout = Buffer.concat([stdout, d])));
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`${cmd} ${args.join(" ")} exited ${code}: ${stderr}`));
      } else {
        resolve({ stdout, stderr });
      }
    });
  });
}

// HEAD may not exist yet on a freshly-initialized bare repo with no commits.
async function hasCommits(dir) {
  try {
    await run("git", ["--git-dir", dir, "rev-parse", "--verify", "HEAD"]);
    return true;
  } catch {
    return false;
  }
}

async function defaultBranch(dir) {
  try {
    const { stdout } = await run("git", [
      "--git-dir",
      dir,
      "symbolic-ref",
      "--short",
      "HEAD",
    ]);
    return stdout.toString().trim();
  } catch {
    return "main";
  }
}

async function listBranches(dir) {
  try {
    const { stdout } = await run("git", [
      "--git-dir",
      dir,
      "for-each-ref",
      "--format=%(refname:short)",
      "refs/heads",
    ]);
    return stdout.toString().trim().split("\n").filter(Boolean);
  } catch {
    return [];
  }
}

// Lists entries of a tree at `ref:subpath`. Returns [] if the ref/path
// doesn't resolve (empty repo, bad path) rather than throwing.
async function listTree(dir, ref, subpath = "") {
  const treeish = subpath ? `${ref}:${subpath}` : `${ref}`;
  try {
    const { stdout } = await run("git", [
      "--git-dir",
      dir,
      "ls-tree",
      "-l",
      treeish,
    ]);
    return stdout
      .toString()
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        // mode SP type SP sha SP size TAB name
        const [meta, name] = line.split("\t");
        const parts = meta.trim().split(/\s+/);
        const [mode, type, sha, size] = parts;
        return { mode, type, sha, size, name };
      })
      .sort((a, b) => {
        if (a.type !== b.type) return a.type === "tree" ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
  } catch {
    return [];
  }
}

async function readFile(dir, ref, filepath) {
  const { stdout } = await run("git", [
    "--git-dir",
    dir,
    "show",
    `${ref}:${filepath}`,
  ]);
  return stdout;
}

const LOG_FORMAT = "%H%x1f%an%x1f%ae%x1f%ad%x1f%s%x1e";

async function commitLog(dir, ref, limit = 50) {
  try {
    const { stdout } = await run("git", [
      "--git-dir",
      dir,
      "log",
      `--max-count=${limit}`,
      "--date=iso-strict",
      `--pretty=format:${LOG_FORMAT}`,
      ref,
    ]);
    return stdout
      .toString()
      .split("\x1e")
      .map((r) => r.trim())
      .filter(Boolean)
      .map((rec) => {
        const [hash, author, email, date, subject] = rec.split("\x1f");
        return { hash, author, email, date, subject };
      });
  } catch {
    return [];
  }
}

async function commitDiff(dir, hash) {
  const { stdout } = await run("git", [
    "--git-dir",
    dir,
    "show",
    "--format=",
    "--unified=3",
    hash,
  ]);
  return stdout.toString();
}

// --- Smart HTTP transport (the actual push/pull wire protocol) ---
// Mirrors what `git http-backend` expects via CGI-style env vars, piping
// the request body in and the response straight back out.
function smartHttpBackend(req, res, dir, service) {
  const env = {
    ...process.env,
    GIT_PROJECT_ROOT: path.dirname(dir),
    GIT_HTTP_EXPORT_ALL: "1",
    REMOTE_USER: req.gitUser || "",
    REQUEST_METHOD: req.method,
    PATH_INFO: `/${path.basename(dir)}${req.gitPathInfo}`,
    QUERY_STRING: req.url.split("?")[1] || "",
    CONTENT_TYPE: req.headers["content-type"] || "",
    GIT_HTTP_BACKEND_SERVICE: service || "",
  };

  const child = spawn("git", ["http-backend"], { env });

  let headerBuf = Buffer.alloc(0);
  let headersDone = false;

  child.stdout.on("data", (chunk) => {
    if (headersDone) {
      res.write(chunk);
      return;
    }
    headerBuf = Buffer.concat([headerBuf, chunk]);
    const sep = headerBuf.indexOf("\r\n\r\n");
    if (sep !== -1) {
      const headerText = headerBuf.slice(0, sep).toString("latin1");
      const body = headerBuf.slice(sep + 4);
      for (const line of headerText.split("\r\n")) {
        const idx = line.indexOf(":");
        if (idx === -1) continue;
        const key = line.slice(0, idx).trim();
        const val = line.slice(idx + 1).trim();
        if (/^status$/i.test(key)) {
          res.statusCode = parseInt(val, 10) || 200;
        } else {
          res.setHeader(key, val);
        }
      }
      headersDone = true;
      if (body.length) res.write(body);
    }
  });

  child.stderr.on("data", (d) => process.stderr.write(`git-http-backend: ${d}`));

  child.on("close", (code) => {
    if (!headersDone) {
      // No full header block ever arrived (e.g. empty backend output) —
      // fail closed instead of hanging the client.
      res.statusCode = code === 0 ? 200 : 500;
    }
    res.end();
  });

  child.on("error", (err) => {
    if (!res.headersSent) res.statusCode = 500;
    res.end(`git-http-backend failed to start: ${err.message}`);
  });

  req.pipe(child.stdin);
}

module.exports = {
  REPO_ROOT,
  repoDir,
  repoExists,
  initBareRepo,
  hasCommits,
  defaultBranch,
  listBranches,
  listTree,
  readFile,
  commitLog,
  commitDiff,
  smartHttpBackend,
};
