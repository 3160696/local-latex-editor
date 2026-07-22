import express from "express";
import { spawn } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const app = express();
const here = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(process.env.LATEX_PROJECT_ROOT || path.join(here, "example-project"));
const buildDir = path.join(projectRoot, ".latex-build");
const archiveDir = path.join(projectRoot, "outputs", "pdf_versions");
const mainTex = path.join(projectRoot, "main.tex");
const editorStateFile = path.join(projectRoot, ".latex-editor-state.json");
const lockTarget = "main.tex";
const port = Number(process.env.PORT || 3002);
const host = "127.0.0.1";
const textExtensions = new Set([
  ".tex", ".bib", ".md", ".txt", ".json", ".csv", ".sty", ".cls", ".yaml", ".yml",
]);
const hiddenDirectories = new Set([".latex-build", "outputs", "history_versions", "tmp"]);
const hiddenRootFiles = new Set(["main.aux", "main.log", "main.out", "main.pdf"]);
const compilerCommands = {
  xelatex: process.env.XELATEX_PATH || "xelatex",
  pdflatex: process.env.PDFLATEX_PATH || "pdflatex",
  lualatex: process.env.LUALATEX_PATH || "lualatex",
};
let compiling = false;
let compileCancelled = false;
let activeCompilerProcess = null;
let lastCompile = null;

app.use(express.json({ limit: "32mb" }));

function normalizeRelativePath(value) {
  const clean = String(value || "").replaceAll("\\", "/").replace(/^\/+/, "");
  if (clean.includes("\0")) throw new Error("路径包含无效字符");
  return clean;
}

function resolveProjectPath(relativePath, { allowRoot = false } = {}) {
  const clean = normalizeRelativePath(relativePath);
  if (!clean && !allowRoot) throw new Error("路径不能为空");
  const resolved = path.resolve(projectRoot, clean);
  const relative = path.relative(projectRoot, resolved);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("路径超出了 LaTeX 项目目录");
  }
  return resolved;
}

function toProjectPath(absolutePath) {
  return path.relative(projectRoot, absolutePath).replaceAll("\\", "/");
}

function assertVisiblePath(relativePath) {
  const parts = normalizeRelativePath(relativePath).split("/").filter(Boolean);
  if (parts.some((part) => part.startsWith("."))) throw new Error("不能操作隐藏路径");
  if (parts.some((part) => hiddenDirectories.has(part))) throw new Error("不能操作编辑器管理的目录");
}

function timestamp(date = new Date()) {
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function revisionFor(stats) {
  return `${Math.round(stats.mtimeMs)}-${stats.size}`;
}

function isEditable(filePath) {
  return textExtensions.has(path.extname(filePath).toLowerCase());
}

async function readEditableFile(filePath) {
  const raw = await fs.readFile(filePath, "utf8");
  const hasBom = raw.charCodeAt(0) === 0xfeff;
  return { content: hasBom ? raw.slice(1) : raw, hasBom };
}

async function fileExists(filePath) {
  try {
    await fs.access(filePath, fsConstants.F_OK);
    return true;
  } catch {
    return false;
  }
}

function defaultEditorState() {
  return {
    locked: false,
    path: lockTarget,
    owner: null,
    lockedAt: null,
    unlockedAt: null,
    pdfPath: null,
  };
}

async function readEditorState() {
  try {
    const stored = JSON.parse(await fs.readFile(editorStateFile, "utf8"));
    return {
      ...defaultEditorState(),
      ...stored,
      locked: Boolean(stored.locked),
      path: lockTarget,
    };
  } catch (error) {
    if (error.code === "ENOENT") return defaultEditorState();
    if (error instanceof SyntaxError) return { ...defaultEditorState(), locked: true, owner: "state-file-error" };
    throw error;
  }
}

async function writeEditorState(state) {
  const next = { ...defaultEditorState(), ...state, path: lockTarget };
  await fs.writeFile(editorStateFile, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  return next;
}

async function resolvePdfPath(relativePath) {
  const normalized = normalizeRelativePath(relativePath);
  if (path.extname(normalized).toLowerCase() !== ".pdf") throw new Error("预览文件必须是 PDF");
  const absolute = resolveProjectPath(normalized);
  const stats = await fs.stat(absolute);
  if (!stats.isFile()) throw new Error("PDF 路径不是文件");
  return { absolute, relative: toProjectPath(absolute), stats };
}

async function newestProjectPdf() {
  const candidates = [path.join(buildDir, "main.pdf"), path.join(projectRoot, "main.pdf")];
  try {
    const entries = await fs.readdir(archiveDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isFile() && path.extname(entry.name).toLowerCase() === ".pdf") candidates.push(path.join(archiveDir, entry.name));
    }
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  const available = (await Promise.all(candidates.map(async (absolute) => {
    try {
      const stats = await fs.stat(absolute);
      return stats.isFile() ? { absolute, relative: toProjectPath(absolute), stats } : null;
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  }))).filter(Boolean);
  return available.sort((a, b) => b.stats.mtimeMs - a.stats.mtimeMs)[0] || null;
}

async function selectedPdf(state, { newest = false } = {}) {
  if (!newest && state.pdfPath) {
    try {
      return await resolvePdfPath(state.pdfPath);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  if (newest) return newestProjectPdf();
  const compiled = path.join(buildDir, "main.pdf");
  if (await fileExists(compiled)) return resolvePdfPath(toProjectPath(compiled));
  const imported = path.join(projectRoot, "main.pdf");
  return await fileExists(imported) ? resolvePdfPath(toProjectPath(imported)) : null;
}

async function editorLockPayload(state) {
  const mainStats = await fs.stat(mainTex);
  const pdf = await selectedPdf(state);
  const pdfVersion = pdf ? revisionFor(pdf.stats) : null;
  return {
    locked: state.locked,
    path: lockTarget,
    owner: state.owner,
    lockedAt: state.lockedAt,
    unlockedAt: state.unlockedAt,
    fileRevision: revisionFor(mainStats),
    pdfPath: pdf?.relative || null,
    pdfVersion,
    pdfUrl: pdf ? `/api/pdf?v=${encodeURIComponent(pdfVersion)}` : null,
  };
}

async function requireFrontendUnlocked(_request, response, next) {
  try {
    const state = await readEditorState();
    if (state.locked) return response.status(423).json({ error: `${lockTarget} 已被 ${state.owner || "Codex"} 锁定，前端写入已禁止` });
    next();
  } catch (error) {
    next(error);
  }
}

async function buildTree(directory, relative = "") {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const result = [];
  entries.sort((a, b) => {
    if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
    if (a.name === "main.tex") return -1;
    if (b.name === "main.tex") return 1;
    return a.name.localeCompare(b.name, "zh-CN", { numeric: true });
  });

  for (const entry of entries) {
    if (entry.isSymbolicLink() || entry.name.startsWith(".") || hiddenDirectories.has(entry.name)) continue;
    if (!relative && hiddenRootFiles.has(entry.name)) continue;
    const entryRelative = path.posix.join(relative.replaceAll("\\", "/"), entry.name);
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      result.push({
        type: "directory",
        name: entry.name,
        path: entryRelative,
        children: await buildTree(absolute, entryRelative),
      });
    } else {
      const stats = await fs.stat(absolute);
      result.push({
        type: "file",
        name: entry.name,
        path: entryRelative,
        size: stats.size,
        editable: isEditable(absolute),
      });
    }
  }
  return result;
}

async function collectSearchResults(directory, query, relative = "", results = []) {
  if (results.length >= 120) return results;
  const entries = await fs.readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    if (results.length >= 120) break;
    if (entry.isSymbolicLink() || entry.name.startsWith(".") || hiddenDirectories.has(entry.name)) continue;
    if (!relative && hiddenRootFiles.has(entry.name)) continue;
    const entryRelative = path.posix.join(relative, entry.name);
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      await collectSearchResults(absolute, query, entryRelative, results);
      continue;
    }
    const nameMatch = entry.name.toLocaleLowerCase("zh-CN").includes(query);
    if (!isEditable(absolute)) {
      if (nameMatch) results.push({ path: entryRelative, name: entry.name, kind: "name" });
      continue;
    }
    const stats = await fs.stat(absolute);
    if (stats.size > 2 * 1024 * 1024) {
      if (nameMatch) results.push({ path: entryRelative, name: entry.name, kind: "name" });
      continue;
    }
    const content = await fs.readFile(absolute, "utf8");
    const lines = content.split(/\r?\n/);
    let contentMatches = 0;
    for (let index = 0; index < lines.length && contentMatches < 6 && results.length < 120; index += 1) {
      const column = lines[index].toLocaleLowerCase("zh-CN").indexOf(query);
      if (column === -1) continue;
      results.push({
        path: entryRelative,
        name: entry.name,
        kind: "content",
        line: index + 1,
        column: column + 1,
        preview: lines[index].trim().slice(0, 220),
      });
      contentMatches += 1;
    }
    if (nameMatch && contentMatches === 0) results.push({ path: entryRelative, name: entry.name, kind: "name" });
  }
  return results;
}

function runLaTeX(pass, engine) {
  return new Promise((resolve) => {
    const args = [
      "-interaction=nonstopmode",
      "-halt-on-error",
      "-file-line-error",
      "-synctex=1",
      "-output-directory=.latex-build",
      "main.tex",
    ];
    const child = spawn(compilerCommands[engine], args, {
      cwd: projectRoot,
      windowsHide: true,
      env: { ...process.env, max_print_line: "120" },
    });
    activeCompilerProcess = child;
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk.toString(); });
    child.stderr.on("data", (chunk) => { output += chunk.toString(); });
    child.on("error", (error) => resolve({ pass, code: -1, output: `${output}\n${error.message}` }));
    child.on("close", (code) => {
      if (activeCompilerProcess === child) activeCompilerProcess = null;
      resolve({ pass, code: code ?? -1, output });
    });
  });
}

app.get("/api/project", async (_request, response, next) => {
  try {
    const stats = await fs.stat(mainTex);
    response.json({
      name: path.basename(projectRoot),
      entrypoint: "main.tex",
      root: projectRoot,
      revision: revisionFor(stats),
      tree: await buildTree(projectRoot),
      compilers: Object.keys(compilerCommands),
    });
  } catch (error) {
    next(error);
  }
});

app.get("/api/editor-lock", async (_request, response, next) => {
  try {
    response.json(await editorLockPayload(await readEditorState()));
  } catch (error) {
    next(error);
  }
});

app.post("/api/editor-lock/lock", async (request, response, next) => {
  try {
    const requestedPath = normalizeRelativePath(request.body?.path || lockTarget);
    if (requestedPath !== lockTarget) return response.status(400).json({ error: `锁定接口只允许锁定 ${lockTarget}` });
    const current = await readEditorState();
    const state = await writeEditorState({
      ...current,
      locked: true,
      owner: String(request.body?.owner || "Codex").slice(0, 80),
      lockedAt: current.locked ? current.lockedAt : new Date().toISOString(),
      unlockedAt: null,
    });
    response.json(await editorLockPayload(state));
  } catch (error) {
    next(error);
  }
});

app.post("/api/editor-lock/unlock", async (request, response, next) => {
  try {
    const requestedPath = normalizeRelativePath(request.body?.path || lockTarget);
    if (requestedPath !== lockTarget) return response.status(400).json({ error: `锁定接口只允许解锁 ${lockTarget}` });
    const current = await readEditorState();
    const pdf = request.body?.pdfPath
      ? await resolvePdfPath(request.body.pdfPath)
      : await selectedPdf(current, { newest: true });
    const state = await writeEditorState({
      ...current,
      locked: false,
      owner: null,
      unlockedAt: new Date().toISOString(),
      pdfPath: pdf?.relative || current.pdfPath,
    });
    response.json(await editorLockPayload(state));
  } catch (error) {
    next(error);
  }
});

app.get("/api/file", async (request, response, next) => {
  try {
    const relativePath = normalizeRelativePath(request.query.path);
    assertVisiblePath(relativePath);
    const absolute = resolveProjectPath(relativePath);
    if (!isEditable(absolute)) return response.status(415).json({ error: "该文件不能作为文本编辑" });
    const stats = await fs.stat(absolute);
    if (stats.size > 6 * 1024 * 1024) return response.status(413).json({ error: "文本文件超过 6 MB" });
    const file = await readEditableFile(absolute);
    response.json({
      path: relativePath,
      content: file.content,
      hasBom: file.hasBom,
      revision: revisionFor(stats),
      modifiedAt: stats.mtime.toISOString(),
      size: stats.size,
    });
  } catch (error) {
    next(error);
  }
});

app.get("/api/file-meta", async (request, response, next) => {
  try {
    const relativePath = normalizeRelativePath(request.query.path);
    assertVisiblePath(relativePath);
    const stats = await fs.stat(resolveProjectPath(relativePath));
    response.json({ path: relativePath, revision: revisionFor(stats), modifiedAt: stats.mtime.toISOString(), size: stats.size });
  } catch (error) {
    next(error);
  }
});

app.get("/api/raw", async (request, response, next) => {
  try {
    const relativePath = normalizeRelativePath(request.query.path);
    assertVisiblePath(relativePath);
    const absolute = resolveProjectPath(relativePath);
    const stats = await fs.stat(absolute);
    if (!stats.isFile()) return response.sendStatus(404);
    response.setHeader("Cache-Control", "no-store, max-age=0");
    response.sendFile(absolute, {
      headers: request.query.download === "1"
        ? { "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(absolute))}` }
        : undefined,
    });
  } catch (error) {
    next(error);
  }
});

app.get("/api/search", async (request, response, next) => {
  try {
    const query = String(request.query.q || "").trim().toLocaleLowerCase("zh-CN");
    if (query.length < 2) return response.json({ query, results: [] });
    response.json({ query, results: await collectSearchResults(projectRoot, query) });
  } catch (error) {
    next(error);
  }
});

app.put("/api/file", requireFrontendUnlocked, async (request, response, next) => {
  try {
    const relativePath = normalizeRelativePath(request.body.path);
    const content = String(request.body.content ?? "");
    const storedContent = request.body.hasBom ? `\ufeff${content}` : content;
    const expectedRevision = String(request.body.revision || "");
    assertVisiblePath(relativePath);
    const absolute = resolveProjectPath(relativePath);
    if (!isEditable(absolute)) return response.status(415).json({ error: "该文件类型不允许保存" });

    await fs.mkdir(path.dirname(absolute), { recursive: true });
    const exists = await fileExists(absolute);
    const existingStats = exists ? await fs.stat(absolute) : null;
    if (exists && expectedRevision && revisionFor(existingStats) !== expectedRevision) {
      return response.status(409).json({ error: "文件已被 Codex 或其他程序修改，请先刷新后再保存" });
    }
    const existing = exists ? await fs.readFile(absolute, "utf8") : null;
    if (existing === storedContent) {
      return response.json({ saved: false, unchanged: true, revision: revisionFor(existingStats) });
    }

    if (path.resolve(absolute) === path.resolve(mainTex) && existing !== null) {
      const backupDir = path.join(projectRoot, "history_versions");
      await fs.mkdir(backupDir, { recursive: true });
      await fs.copyFile(mainTex, path.join(backupDir, `main_before_local_editor_${timestamp()}.tex`));
    }

    const temporary = `${absolute}.latex-save-${process.pid}-${Date.now()}`;
    await fs.writeFile(temporary, storedContent, "utf8");
    try {
      await fs.rename(temporary, absolute);
    } catch (error) {
      if (!["EPERM", "EBUSY", "EEXIST"].includes(error.code)) throw error;
      await fs.writeFile(absolute, storedContent, "utf8");
      await fs.rm(temporary, { force: true });
    }
    const savedStats = await fs.stat(absolute);
    response.json({
      saved: true,
      path: relativePath,
      savedAt: new Date().toISOString(),
      revision: revisionFor(savedStats),
    });
  } catch (error) {
    next(error);
  }
});

app.post("/api/file", requireFrontendUnlocked, async (request, response, next) => {
  try {
    const relativePath = normalizeRelativePath(request.body.path);
    assertVisiblePath(relativePath);
    const absolute = resolveProjectPath(relativePath);
    if (!isEditable(absolute)) return response.status(415).json({ error: "请为新文本文件使用受支持的扩展名" });
    if (await fileExists(absolute)) return response.status(409).json({ error: "文件已存在" });
    await fs.mkdir(path.dirname(absolute), { recursive: true });
    await fs.writeFile(absolute, String(request.body.content ?? ""), "utf8");
    const stats = await fs.stat(absolute);
    response.status(201).json({ created: true, path: relativePath, revision: revisionFor(stats) });
  } catch (error) {
    next(error);
  }
});

app.post("/api/folder", requireFrontendUnlocked, async (request, response, next) => {
  try {
    const relativePath = normalizeRelativePath(request.body.path);
    assertVisiblePath(relativePath);
    const absolute = resolveProjectPath(relativePath);
    if (await fileExists(absolute)) return response.status(409).json({ error: "文件或文件夹已存在" });
    await fs.mkdir(absolute, { recursive: false });
    response.status(201).json({ created: true, path: relativePath });
  } catch (error) {
    next(error);
  }
});

app.post("/api/upload", requireFrontendUnlocked, async (request, response, next) => {
  try {
    const directory = normalizeRelativePath(request.body.directory);
    if (directory) assertVisiblePath(directory);
    const targetDirectory = resolveProjectPath(directory, { allowRoot: true });
    const files = Array.isArray(request.body.files) ? request.body.files : [];
    if (!files.length || files.length > 50) return response.status(400).json({ error: "请选择 1 到 50 个文件" });
    await fs.mkdir(targetDirectory, { recursive: true });
    const uploaded = [];
    let totalBytes = 0;
    for (const file of files) {
      const name = path.basename(String(file.name || ""));
      if (!name || name.startsWith(".")) throw new Error("上传文件名无效");
      const destination = path.join(targetDirectory, name);
      if (await fileExists(destination)) return response.status(409).json({ error: `${name} 已存在` });
      const bytes = Buffer.from(String(file.data || ""), "base64");
      if (bytes.length > 20 * 1024 * 1024) return response.status(413).json({ error: `${name} 超过 20 MB` });
      totalBytes += bytes.length;
      if (totalBytes > 22 * 1024 * 1024) return response.status(413).json({ error: "本次上传总大小超过 22 MB" });
      await fs.writeFile(destination, bytes);
      uploaded.push(toProjectPath(destination));
    }
    response.status(201).json({ uploaded });
  } catch (error) {
    next(error);
  }
});

app.patch("/api/path", requireFrontendUnlocked, async (request, response, next) => {
  try {
    const from = normalizeRelativePath(request.body.from);
    const to = normalizeRelativePath(request.body.to);
    assertVisiblePath(from);
    assertVisiblePath(to);
    if (from === "main.tex") return response.status(400).json({ error: "入口文件 main.tex 不能重命名" });
    const source = resolveProjectPath(from);
    const destination = resolveProjectPath(to);
    if (!await fileExists(source)) return response.sendStatus(404);
    if (await fileExists(destination)) return response.status(409).json({ error: "目标路径已存在" });
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.rename(source, destination);
    response.json({ renamed: true, from, to });
  } catch (error) {
    next(error);
  }
});

app.delete("/api/path", requireFrontendUnlocked, async (request, response, next) => {
  try {
    const relativePath = normalizeRelativePath(request.query.path);
    assertVisiblePath(relativePath);
    if (relativePath === "main.tex") return response.status(400).json({ error: "入口文件 main.tex 不能删除" });
    const absolute = resolveProjectPath(relativePath);
    if (!await fileExists(absolute)) return response.sendStatus(404);
    await fs.rm(absolute, { recursive: true, force: false });
    response.json({ deleted: true, path: relativePath });
  } catch (error) {
    next(error);
  }
});

app.post("/api/compile", requireFrontendUnlocked, async (request, response, next) => {
  if (compiling) return response.status(409).json({ error: "已有编译任务正在运行" });
  const engine = String(request.body?.engine || "xelatex").toLowerCase();
  if (!compilerCommands[engine]) return response.status(400).json({ error: "不支持该编译器" });
  compiling = true;
  compileCancelled = false;
  const startedAt = Date.now();
  try {
    if (request.body?.clean) {
      const verifiedBuildDir = path.resolve(buildDir);
      if (path.relative(projectRoot, verifiedBuildDir).startsWith("..")) throw new Error("构建目录无效");
      await fs.rm(verifiedBuildDir, { recursive: true, force: true });
    }
    await fs.mkdir(buildDir, { recursive: true });
    const first = await runLaTeX(1, engine);
    const runs = [first];
    if (!compileCancelled && first.code === 0) runs.push(await runLaTeX(2, engine));
    const success = !compileCancelled && runs.every((run) => run.code === 0) && await fileExists(path.join(buildDir, "main.pdf"));
    const combinedLog = runs.map((run) => `===== ${engine} pass ${run.pass} =====\n${run.output}`).join("\n");
    const warnings = (combinedLog.match(/(?:LaTeX|Package .*?) Warning:/g) || []).length;
    let archivedPdf = null;

    if (success) {
      await fs.mkdir(archiveDir, { recursive: true });
      archivedPdf = `main_local_editor_${timestamp()}.pdf`;
      await fs.copyFile(path.join(buildDir, "main.pdf"), path.join(archiveDir, archivedPdf));
      const editorState = await readEditorState();
      await writeEditorState({ ...editorState, pdfPath: toProjectPath(path.join(buildDir, "main.pdf")) });
    }

    lastCompile = {
      success,
      cancelled: compileCancelled,
      engine,
      warnings,
      durationMs: Date.now() - startedAt,
      completedAt: new Date().toISOString(),
      archivedPdf,
      log: combinedLog.slice(-180000),
    };
    response.status(success ? 200 : compileCancelled ? 409 : 422).json(lastCompile);
  } catch (error) {
    next(error);
  } finally {
    activeCompilerProcess = null;
    compiling = false;
  }
});

app.post("/api/compile/stop", (_request, response) => {
  if (!compiling || !activeCompilerProcess) return response.status(409).json({ error: "当前没有编译任务" });
  compileCancelled = true;
  activeCompilerProcess.kill();
  response.json({ stopping: true });
});

app.get("/api/status", (_request, response) => {
  response.json({ compiling, lastCompile, projectRoot });
});

app.get("/api/pdf", async (request, response, next) => {
  try {
    const preview = await selectedPdf(await readEditorState());
    if (!preview) return response.sendStatus(404);
    const pdf = await fs.readFile(preview.absolute);
    const range = request.headers.range;
    response.setHeader("Accept-Ranges", "bytes");
    response.setHeader("Cache-Control", "no-store, max-age=0");
    response.setHeader("Content-Type", "application/pdf");
    if (request.query.download === "1") response.setHeader("Content-Disposition", "attachment; filename=document.pdf");

    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!match) return response.status(416).setHeader("Content-Range", `bytes */${pdf.length}`).end();
      const start = match[1] ? Number(match[1]) : 0;
      const end = match[2] ? Math.min(Number(match[2]), pdf.length - 1) : pdf.length - 1;
      if (start > end || start >= pdf.length) return response.status(416).setHeader("Content-Range", `bytes */${pdf.length}`).end();
      response.status(206);
      response.setHeader("Content-Range", `bytes ${start}-${end}/${pdf.length}`);
      response.setHeader("Content-Length", end - start + 1);
      return response.end(pdf.subarray(start, end + 1));
    }

    response.setHeader("Content-Length", pdf.length);
    response.end(pdf);
  } catch (error) {
    next(error);
  }
});

app.use(express.static(path.join(here, "dist"), { index: false }));
app.use((_request, response) => response.sendFile(path.join(here, "dist", "index.html")));

app.use((error, _request, response, _next) => {
  console.error(error);
  const status = error?.code === "ENOENT" ? 404 : error?.code === "EEXIST" ? 409 : 500;
  response.status(status).json({ error: error.message || "服务器错误" });
});

app.listen(port, host, () => {
  const url = `http://${host}:${port}`;
  console.log(`Local LaTeX Editor is running at ${url}`);
  console.log(`Project: ${projectRoot}`);
  if (process.env.OPEN_BROWSER === "1") {
    const opener = spawn("cmd.exe", ["/c", "start", "", url], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    opener.unref();
  }
});
