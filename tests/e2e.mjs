import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, "..");
const projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), "latex-editor-e2e-"));
const port = 3217;
const baseUrl = `http://127.0.0.1:${port}`;
const chromePath = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const screenshots = path.join(appRoot, "tmp");

await fs.mkdir(path.join(projectRoot, "assets"), { recursive: true });
const scrollFixture = Array.from({ length: 120 }, (_, index) => `% scroll fixture line ${index + 1}`).join("\n");
const mainFixture = String.raw`\documentclass{article}
\usepackage{fontspec}
\setmainfont{Arial}
\title{Editor acceptance test}
\author{Example Author}
\begin{document}
\maketitle
\section{Introduction}
This sentence is searchable and selectable in both source and PDF.
\subsection{Details}
The editor must preserve every interaction.
\section{Results}
${scrollFixture}
Compilation should produce a usable preview.
\newpage
\section{Appendix}
The second page verifies page navigation and current-page tracking.
\newpage
\section{Virtualized Page Three}
Only pages near the viewport should allocate a canvas.
\newpage
\section{Virtualized Page Four}
Distant pages remain lightweight placeholders.
\newpage
\section{Virtualized Page Five}
Scrolling mounts this page on demand.
\newpage
\section{Virtualized Page Six}
Returning to the first page releases distant canvases.
\end{document}
`;
await fs.writeFile(path.join(projectRoot, "main.tex"), `\ufeff${mainFixture}`, "utf8");
await fs.writeFile(path.join(projectRoot, "notes.md"), "# Notes\n\nTemporary test document.\n", "utf8");
await fs.writeFile(path.join(projectRoot, "assets", "existing.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="80" height="40" fill="#4aa3b5"/></svg>', "utf8");

const server = spawn(process.execPath, ["server.mjs"], {
  cwd: appRoot,
  env: { ...process.env, PORT: String(port), LATEX_PROJECT_ROOT: projectRoot },
  windowsHide: true,
  stdio: ["ignore", "pipe", "pipe"],
});
let serverOutput = "";
server.stdout.on("data", (chunk) => { serverOutput += chunk.toString(); });
server.stderr.on("data", (chunk) => { serverOutput += chunk.toString(); });

async function waitForServer() {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      const response = await fetch(`${baseUrl}/api/status`);
      if (response.ok) return;
    } catch {
      // The child process is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Test server did not start.\n${serverOutput}`);
}

async function drag(page, locator, deltaX, deltaY) {
  const box = await locator.boundingBox();
  assert.ok(box, "Resize handle must be visible");
  const startX = box.x + box.width / 2;
  const startY = box.y + box.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + deltaX, startY + deltaY, { steps: 8 });
  await page.mouse.up();
}

await waitForServer();
let browser;
try {
  browser = await chromium.launch({ headless: true, executablePath: chromePath });
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, acceptDownloads: true });
  const page = await context.newPage();
  const browserErrors = [];
  const failedResponses = [];
  page.on("pageerror", (error) => browserErrors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") browserErrors.push(message.text()); });
  page.on("response", (response) => { if (response.status() >= 400) failedResponses.push({ status: response.status(), url: response.url() }); });

  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await page.locator(".cm-editor").waitFor();
  assert.equal(await page.evaluate(() => window.__latexEditor.state.doc.sliceString(0, 1)), "\\", "UTF-8 BOM must not render as an editor character");

  const sourceBox = await page.locator(".source-pane").boundingBox();
  const pdfBox = await page.locator(".pdf-pane").boundingBox();
  assert.ok(sourceBox.width > 600, "Editor must have a useful initial width");
  assert.ok(pdfBox.width > 300, "PDF pane must have a useful initial width");

  const firstLine = page.locator(".cm-line").first();
  const firstLineBox = await firstLine.boundingBox();
  await page.mouse.move(firstLineBox.x + 18, firstLineBox.y + firstLineBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(firstLineBox.x + 150, firstLineBox.y + firstLineBox.height / 2, { steps: 10 });
  await page.mouse.up();
  assert.ok(await page.evaluate(() => window.__latexEditor.state.selection.main.to > window.__latexEditor.state.selection.main.from), "Mouse drag must select editor text");
  assert.equal(await firstLine.evaluate((element) => getComputedStyle(element).backgroundColor), "rgba(0, 0, 0, 0)", "The active-line background must not cover a same-line selection");

  const editorScroller = page.locator(".cm-scroller");
  const editorScrollSize = await editorScroller.evaluate((element) => ({ clientHeight: element.clientHeight, scrollHeight: element.scrollHeight }));
  assert.ok(editorScrollSize.scrollHeight > editorScrollSize.clientHeight + 500, "A long document must overflow inside the editor scroller");
  await editorScroller.hover();
  await page.mouse.wheel(0, 700);
  await page.waitForFunction(() => document.querySelector(".cm-scroller").scrollTop > 0);
  assert.ok(await editorScroller.evaluate((element) => element.scrollTop) > 0, "The mouse wheel must scroll the source editor");
  await editorScroller.evaluate((element) => { element.scrollTop = 0; });

  const originalSourceWidth = (await page.locator(".source-pane").boundingBox()).width;
  await drag(page, page.getByRole("separator", { name: "调整源码和 PDF 宽度" }), -110, 0);
  const resizedSourceWidth = (await page.locator(".source-pane").boundingBox()).width;
  assert.ok(resizedSourceWidth < originalSourceWidth - 70, "Main divider must resize editor and PDF panes");
  assert.equal(await page.locator("body").getAttribute("class"), "", "Resize mode must be cleaned up after pointer release");
  const resizedFirstLineBox = await firstLine.boundingBox();
  await page.mouse.move(resizedFirstLineBox.x + 18, resizedFirstLineBox.y + resizedFirstLineBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(resizedFirstLineBox.x + 130, resizedFirstLineBox.y + resizedFirstLineBox.height / 2, { steps: 8 });
  await page.mouse.up();
  assert.ok(await page.evaluate(() => window.__latexEditor.state.selection.main.to > window.__latexEditor.state.selection.main.from), "Text selection must still work after resizing");

  const treeBefore = (await page.locator(".tree-section").boundingBox()).height;
  await drag(page, page.getByRole("separator", { name: "调整文件区和大纲区高度" }), 0, 90);
  const treeAfter = (await page.locator(".tree-section").boundingBox()).height;
  assert.ok(treeAfter > treeBefore + 50, "Sidebar divider must resize files and outline areas");
  await page.getByRole("separator", { name: "调整文件区和大纲区高度" }).focus();
  await page.keyboard.press("ArrowUp");
  assert.ok((await page.locator(".tree-section").boundingBox()).height < treeAfter, "Sidebar divider must support keyboard resizing");

  await page.getByRole("button", { name: "大纲" }).click();
  assert.equal(await page.locator(".outline-scroll").count(), 0, "Outline heading must collapse the outline");
  await page.getByRole("button", { name: "大纲" }).click();
  await page.locator(".outline-scroll").waitFor();

  await page.getByLabel("收起侧栏").click();
  await page.waitForFunction(() => document.querySelector(".sidebar").classList.contains("closed"));
  await page.getByTitle("展开侧栏").click();
  await page.waitForFunction(() => document.querySelector(".sidebar").classList.contains("open"));

  await page.locator(".project-heading > button").first().click();
  await page.getByRole("menuitem", { name: "刷新文件列表" }).click();
  await page.locator(".account-row").click();
  assert.ok(await page.getByRole("menuitem", { name: "编辑器设置" }).isVisible(), "Account menu must expose editor settings");
  await page.keyboard.press("Escape");

  await firstLine.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("\n% saved by end-to-end test");
  await page.keyboard.press("Control+s");
  await page.getByText("已保存", { exact: true }).waitFor();
  const savedMain = await fs.readFile(path.join(projectRoot, "main.tex"), "utf8");
  assert.equal(savedMain.charCodeAt(0), 0xfeff, "Saving must preserve the original UTF-8 BOM");
  assert.match(savedMain, /saved by end-to-end test/);

  await page.keyboard.type("\n% unsaved browser version");
  await fs.appendFile(path.join(projectRoot, "main.tex"), "\n% external disk version\n", "utf8");
  await page.getByRole("button", { name: "加载磁盘版本" }).waitFor({ timeout: 7000 });
  await page.getByRole("button", { name: "加载磁盘版本" }).click();
  await page.waitForFunction(() => window.__latexEditor.state.doc.toString().includes("external disk version"));
  assert.ok(!await page.evaluate(() => window.__latexEditor.state.doc.toString().includes("unsaved browser version")), "Reloading an external change must replace the unsaved browser version");

  await page.getByLabel("添加文件或文件夹").click();
  await page.getByRole("menuitem", { name: "新建文件", exact: true }).click();
  await page.getByLabel("文件名").fill("chapter.tex");
  await page.getByRole("button", { name: "确定" }).click();
  await page.locator(".document-tab").filter({ hasText: "chapter.tex" }).waitFor();
  assert.equal(await fs.readFile(path.join(projectRoot, "chapter.tex"), "utf8"), "");

  await page.getByLabel("添加文件或文件夹").click();
  await page.getByRole("menuitem", { name: "新建文件夹", exact: true }).click();
  await page.getByLabel("文件夹名称").fill("sections");
  await page.getByRole("button", { name: "确定" }).click();
  await page.locator(".tree-folder").filter({ hasText: "sections" }).waitFor();

  await page.getByLabel("添加文件或文件夹").click();
  const chooserPromise = page.waitForEvent("filechooser");
  await page.getByRole("menuitem", { name: "上传文件" }).click();
  const chooser = await chooserPromise;
  await chooser.setFiles({ name: "uploaded.svg", mimeType: "image/svg+xml", buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="60" height="30"><circle cx="15" cy="15" r="12" fill="#bf4a55"/></svg>') });
  const uploadedRow = page.locator(".tree-file").filter({ hasText: "uploaded.svg" });
  await uploadedRow.waitFor();
  await uploadedRow.locator(".tree-main").click();
  await page.locator(".binary-preview img").waitFor();
  assert.ok(await page.locator(".binary-preview img").evaluate((image) => image.complete && image.naturalWidth > 0), "Uploaded image must render in preview");
  const uploadedTab = page.locator(".document-tab").filter({ hasText: "uploaded.svg" });
  await uploadedTab.getByLabel("关闭 uploaded.svg").click();
  await uploadedTab.waitFor({ state: "detached" });
  await page.locator(".cm-editor").waitFor();

  const chapterRow = page.locator(".tree-file").filter({ hasText: "chapter.tex" });
  await chapterRow.hover();
  await chapterRow.getByLabel("chapter.tex 更多操作").click();
  await page.getByRole("menuitem", { name: "重命名" }).click();
  await page.getByLabel("新名称").fill("renamed.tex");
  await page.getByRole("button", { name: "确定" }).click();
  await page.locator(".tree-file").filter({ hasText: "renamed.tex" }).waitFor();
  await assert.rejects(fs.stat(path.join(projectRoot, "chapter.tex")));
  await fs.stat(path.join(projectRoot, "renamed.tex"));

  await page.getByLabel("搜索项目").click();
  await page.getByPlaceholder("搜索文件和内容").fill("searchable");
  const searchResult = page.locator(".search-results button").filter({ hasText: "main.tex" }).first();
  await searchResult.waitFor();
  await searchResult.click();
  await page.waitForFunction(() => window.__latexEditor.state.doc.lineAt(window.__latexEditor.state.selection.main.head).number >= 8);
  await page.getByLabel("清除搜索").click();

  await page.getByRole("button", { name: "工具" }).click();
  await page.getByRole("menuitem", { name: "查找与替换" }).click();
  await page.locator(".cm-search").waitFor();
  await page.keyboard.press("Escape");

  await page.getByLabel("布局").click();
  await page.getByRole("menuitem", { name: "仅编辑器" }).click();
  assert.equal(await page.locator(".pdf-pane").count(), 0, "Editor-only layout must hide PDF pane");
  await page.getByLabel("布局").click();
  await page.getByRole("menuitem", { name: "并排显示" }).click();
  await page.locator(".pdf-pane").waitFor();
  await page.getByLabel("布局").click();
  await page.getByRole("menuitem", { name: "仅 PDF" }).click();
  assert.equal(await page.locator(".source-pane").count(), 0, "PDF-only layout must hide the editor");
  await page.getByLabel("布局").click();
  await page.getByRole("menuitem", { name: "并排显示" }).click();
  await page.locator(".source-pane").waitFor();

  await page.getByLabel("设置").click();
  const fontSlider = page.getByLabel("编辑器字号");
  await fontSlider.fill("18");
  await page.locator(".setting-row").filter({ hasText: "自动保存" }).getByRole("switch").check();
  await page.getByRole("button", { name: "完成" }).click();
  assert.equal(await page.locator(".source-pane").evaluate((element) => element.style.getPropertyValue("--editor-font-size")), "18px");
  await firstLine.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("\n% automatically saved");
  await page.waitForFunction(async (root) => (await (await fetch("/api/file?path=main.tex")).json()).content.includes("automatically saved"), projectRoot, { timeout: 10000 });

  await page.getByRole("button", { name: "编译", exact: true }).click();
  await page.getByRole("button", { name: "已编译" }).waitFor({ timeout: 60000 });
  await page.locator(".pdf-page canvas").first().waitFor({ timeout: 30000 });
  await page.locator(".textLayer span").first().waitFor({ timeout: 30000 });
  assert.ok(await page.locator(".textLayer span").count() > 5, "PDF text layer must render selectable text");
  assert.equal(await page.locator(".pdf-page-slot").count(), 6, "Every PDF page must keep a scrollable placeholder");
  assert.ok(await page.locator(".pdf-page canvas").count() < 6, "Distant PDF pages must not allocate canvases");
  assert.equal(await page.getByLabel("当前页码").inputValue(), "1", "PDF preview must start on page one");
  await page.getByLabel("下一页").click();
  await page.waitForFunction(() => document.querySelector(".page-input").value === "2");
  await page.getByLabel("上一页").click();
  await page.waitForFunction(() => document.querySelector(".page-input").value === "1");
  await page.getByLabel("当前页码").fill("6");
  await page.getByLabel("当前页码").press("Enter");
  await page.locator("#pdf-page-6 canvas").waitFor({ timeout: 10000 });
  assert.ok(await page.locator(".pdf-page canvas").count() < 6, "Virtualization must remain active after navigating to the last page");
  await page.getByLabel("当前页码").fill("1");
  await page.getByLabel("当前页码").press("Enter");
  await page.locator("#pdf-page-1 canvas").waitFor({ timeout: 10000 });
  await page.locator("#pdf-page-1 .textLayer span").first().waitFor({ timeout: 10000 });
  const selectedPdfText = await page.evaluate(() => {
    const span = document.querySelector(".textLayer span");
    const range = document.createRange();
    range.selectNodeContents(span);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return selection.toString();
  });
  assert.ok(selectedPdfText.length > 0, "PDF text must be selectable through the native text layer");

  const compileCompletedBeforeLock = (await (await page.request.get(`${baseUrl}/api/status`)).json()).lastCompile.completedAt;
  const lockResponse = await page.request.post(`${baseUrl}/api/editor-lock/lock`, { data: { path: "main.tex", owner: "Codex E2E" } });
  assert.ok(lockResponse.ok(), "Lock endpoint must accept a manual main.tex lock");
  assert.equal((await lockResponse.json()).locked, true);
  await page.waitForFunction(() => document.querySelector(".cm-content")?.getAttribute("contenteditable") === "false");
  const lockedDocument = await (await page.request.get(`${baseUrl}/api/file?path=main.tex`)).json();
  const lockedWrite = await page.request.put(`${baseUrl}/api/file`, {
    data: { path: "main.tex", content: `${lockedDocument.content}\n% rejected locked write`, revision: lockedDocument.revision, hasBom: lockedDocument.hasBom },
  });
  assert.equal(lockedWrite.status(), 423, "Frontend writes must be rejected while main.tex is locked");

  const codexPdfRelative = "outputs/pdf_versions/main_codex_e2e.pdf";
  await fs.mkdir(path.join(projectRoot, "outputs", "pdf_versions"), { recursive: true });
  await fs.copyFile(path.join(projectRoot, ".latex-build", "main.pdf"), path.join(projectRoot, ...codexPdfRelative.split("/")));
  await fs.appendFile(path.join(projectRoot, "main.tex"), "\n% external Codex locked update\n", "utf8");
  const unlockResponse = await page.request.post(`${baseUrl}/api/editor-lock/unlock`, { data: { path: "main.tex", pdfPath: codexPdfRelative } });
  assert.ok(unlockResponse.ok(), "Unlock endpoint must accept the Codex-generated PDF path");
  const unlocked = await unlockResponse.json();
  assert.equal(unlocked.locked, false);
  assert.equal(unlocked.pdfPath, codexPdfRelative);
  await page.waitForFunction(() => window.__latexEditor.state.doc.toString().includes("external Codex locked update"));
  await page.waitForFunction(() => document.querySelector(".cm-content")?.getAttribute("contenteditable") === "true");
  assert.equal((await (await page.request.get(`${baseUrl}/api/status`)).json()).lastCompile.completedAt, compileCompletedBeforeLock, "Unlocking must not trigger a frontend compile");

  const pdfResizeHandle = page.getByRole("separator", { name: "调整源码和 PDF 宽度" });
  const pdfResizeHandleBox = await pdfResizeHandle.boundingBox();
  const pdfCanvas = page.locator(".pdf-page canvas").first();
  const canvasWidthBeforeResize = await pdfCanvas.evaluate((canvas) => canvas.width);
  const sourceWidthBeforeLiveResize = (await page.locator(".source-pane").boundingBox()).width;
  const resizeStartX = pdfResizeHandleBox.x + pdfResizeHandleBox.width / 2;
  const resizeStartY = pdfResizeHandleBox.y + pdfResizeHandleBox.height / 2;
  await page.mouse.move(resizeStartX, resizeStartY);
  await page.mouse.down();
  await page.mouse.move(resizeStartX - 90, resizeStartY, { steps: 12 });
  assert.ok(Math.abs((await page.locator(".source-pane").boundingBox()).width - sourceWidthBeforeLiveResize) < 2, "Source and PDF layout must stay frozen while the pointer is held");
  const resizeGuideBox = await page.locator(".resize-guide.column").boundingBox();
  assert.ok(resizeGuideBox && resizeGuideBox.x < resizeStartX - 60, "A compositor-only guide must follow the pointer during resize");
  assert.equal(await pdfCanvas.evaluate((canvas) => canvas.width), canvasWidthBeforeResize, "PDF pages must not restart rendering during a live divider drag");
  await page.mouse.up();
  await page.waitForFunction((previousWidth) => document.querySelector(".source-pane").getBoundingClientRect().width < previousWidth - 60, sourceWidthBeforeLiveResize);
  assert.equal(await page.locator(".resize-guide").count(), 0, "Resize guide must be removed after pointer release");
  await page.waitForFunction((previousWidth) => document.querySelector(".pdf-page canvas").width !== previousWidth, canvasWidthBeforeResize);

  const cleanCompileBefore = (await (await page.request.get(`${baseUrl}/api/status`)).json()).lastCompile.completedAt;
  await page.getByLabel("编译选项").click();
  await page.getByRole("menuitem", { name: "清理后重新编译" }).click();
  await page.waitForFunction(async (previous) => { const status = await (await fetch("/api/status")).json(); return !status.compiling && status.lastCompile?.completedAt !== previous; }, cleanCompileBefore, { timeout: 60000 });
  await page.getByLabel("编译选项").click();
  await page.getByRole("menuitem", { name: "查看编译日志" }).click();
  await page.locator(".log-drawer pre").waitFor();
  assert.match(await page.locator(".log-drawer pre").textContent(), /pass 1/);
  await page.locator(".log-header").getByRole("button", { name: "关闭" }).click();

  const liveCompileBefore = (await (await page.request.get(`${baseUrl}/api/status`)).json()).lastCompile.completedAt;
  await page.getByLabel("编译选项").click();
  await page.getByRole("menuitem", { name: "实时编译" }).click();
  await firstLine.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("\n% live compiled");
  await page.waitForFunction(async (previous) => { const status = await (await fetch("/api/status")).json(); return !status.compiling && status.lastCompile?.completedAt !== previous; }, liveCompileBefore, { timeout: 60000 });
  await page.getByLabel("编译选项").click();
  await page.getByRole("menuitem", { name: "实时编译" }).click();

  const pdfPageBefore = await page.locator(".pdf-page").first().boundingBox();
  await page.getByLabel("放大").click();
  await page.waitForTimeout(600);
  const pdfPageAfterZoom = await page.locator(".pdf-page").first().boundingBox();
  assert.ok(pdfPageAfterZoom.width > pdfPageBefore.width, "PDF zoom control must change page size");
  await page.getByLabel("向右旋转").click();
  await page.waitForTimeout(600);
  const pdfPageAfterRotate = await page.locator(".pdf-page").first().boundingBox();
  assert.ok(pdfPageAfterRotate.width > pdfPageAfterRotate.height, "PDF rotation must swap page orientation");
  await page.getByLabel("刷新 PDF").click();
  await page.locator(".textLayer span").first().waitFor({ timeout: 30000 });

  await page.getByLabel("全屏预览").click();
  assert.ok(await page.locator(".app-shell").evaluate((element) => element.classList.contains("pdf-expanded")), "Fullscreen preview must hide editor chrome");
  await page.getByLabel("退出全屏预览").click();

  await page.getByLabel("更多 PDF 操作").click();
  assert.ok(await page.getByRole("menuitem", { name: "打印 PDF" }).isVisible(), "PDF action menu must expose printing");
  await page.getByRole("menuitem", { name: "重置预览" }).click();
  await page.waitForTimeout(500);
  const resetPdfPage = await page.locator(".pdf-page").first().boundingBox();
  assert.ok(resetPdfPage.height > resetPdfPage.width, "Reset preview must restore portrait orientation");

  const renamedRow = page.locator(".tree-file").filter({ hasText: "renamed.tex" });
  await renamedRow.hover();
  await renamedRow.getByLabel("renamed.tex 更多操作").click();
  await page.getByRole("menuitem", { name: "删除" }).click();
  await page.getByRole("button", { name: "删除", exact: true }).click();
  await renamedRow.waitFor({ state: "detached" });
  await assert.rejects(fs.stat(path.join(projectRoot, "renamed.tex")));

  const sectionsRow = page.locator(".tree-folder").filter({ hasText: "sections" });
  await sectionsRow.hover();
  await sectionsRow.getByLabel("sections 更多操作").click();
  await page.getByRole("menuitem", { name: "删除" }).click();
  await page.getByRole("button", { name: "删除", exact: true }).click();
  await sectionsRow.waitFor({ state: "detached" });

  const onlyTab = page.locator(".document-tab").filter({ hasText: "main.tex" });
  await onlyTab.getByLabel("关闭 main.tex").click();
  await page.locator(".cm-editor").waitFor();
  assert.ok(await page.evaluate(() => window.__latexEditor.state.doc.toString().includes("external disk version")), "Closing the only tab must reload the entrypoint");

  await page.screenshot({ path: path.join(screenshots, "e2e-desktop.png") });
  const unexpectedBrowserErrors = browserErrors.filter((error) => !/Failed to load resource: the server responded with a status of 404/.test(error));
  const unexpectedResponses = failedResponses.filter((response) => !response.url.includes("/api/pdf"));
  assert.deepEqual(unexpectedResponses, [], `Unexpected failed requests:\n${JSON.stringify(unexpectedResponses, null, 2)}\nServer output:\n${serverOutput}`);
  assert.deepEqual(unexpectedBrowserErrors, [], `Browser emitted errors:\n${unexpectedBrowserErrors.join("\n")}`);

  const traversal = await page.request.get(`${baseUrl}/api/file?path=../outside.tex`);
  assert.ok(traversal.status() >= 400, "Path traversal must be rejected");

  console.log("E2E acceptance passed: editor scrolling and selection, file system, resizing, search, layouts, compilation, and PDF.");
} finally {
  await browser?.close();
  server.kill();
  await fs.rm(projectRoot, { recursive: true, force: true });
}
