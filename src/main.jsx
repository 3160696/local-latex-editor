import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import CodeMirror from "@uiw/react-codemirror";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { StreamLanguage } from "@codemirror/language";
import { stex } from "@codemirror/legacy-modes/mode/stex";
import { openSearchPanel, search } from "@codemirror/search";
import { EditorView } from "@codemirror/view";
import * as pdfjs from "pdfjs-dist";
import pdfWorker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import {
  Blocks, Check, ChevronDown, ChevronLeft, ChevronRight, CircleAlert, Clipboard,
  Columns2, Copy, Download, ExternalLink, File, FileCode2, FileImage, FileJson,
  FilePlus2, FileText, Folder, FolderOpen, FolderPlus, Grid2X2, HardDrive,
  LoaderCircle, LockKeyhole, Maximize2, Minimize2, MoreHorizontal, PanelLeftClose, PanelLeftOpen,
  Pencil, Plus, Printer, RefreshCw, RotateCcw, RotateCw, Save, Search, Settings,
  Square, TerminalSquare, Trash2, Upload, WrapText, X, ZoomIn, ZoomOut,
} from "lucide-react";
import "./styles.css";

const latexLanguage = StreamLanguage.define(stex);
const editableExtensions = new Set(["tex", "bib", "md", "txt", "json", "csv", "sty", "cls", "yaml", "yml"]);
pdfjs.GlobalWorkerOptions.workerSrc = pdfWorker;

async function api(url, options) {
  const response = await fetch(url, options);
  const contentType = response.headers.get("content-type") || "";
  const data = contentType.includes("application/json") ? await response.json() : await response.text();
  if (!response.ok) {
    const error = new Error(data?.error || `请求失败 (${response.status})`);
    error.status = response.status;
    error.data = data;
    throw error;
  }
  return data;
}

function storedNumber(key, fallback) {
  const stored = localStorage.getItem(key);
  if (stored === null || stored.trim() === "") return fallback;
  const value = Number(stored);
  return Number.isFinite(value) ? value : fallback;
}

function basename(filePath) {
  return filePath.replaceAll("\\", "/").split("/").pop() || filePath;
}

function dirname(filePath) {
  const parts = filePath.replaceAll("\\", "/").split("/");
  parts.pop();
  return parts.join("/");
}

function joinPath(parent, name) {
  return [parent, name].filter(Boolean).join("/").replace(/\/{2,}/g, "/");
}

function extensionOf(name) {
  return name.includes(".") ? name.split(".").pop().toLowerCase() : "";
}

function canEdit(name) {
  return editableExtensions.has(extensionOf(name));
}

function fileIcon(name, size = 17) {
  const extension = extensionOf(name);
  if (["tex", "sty", "cls", "bib"].includes(extension)) return <FileCode2 size={size} />;
  if (["png", "jpg", "jpeg", "gif", "svg", "webp", "pdf"].includes(extension)) return <FileImage size={size} />;
  if (extension === "json") return <FileJson size={size} />;
  if (["md", "txt"].includes(extension)) return <FileText size={size} />;
  return <File size={size} />;
}

function findTreeNode(nodes, targetPath) {
  for (const node of nodes) {
    if (node.path === targetPath) return node;
    if (node.children) {
      const found = findTreeNode(node.children, targetPath);
      if (found) return found;
    }
  }
  return null;
}

function filterTree(nodes, query) {
  if (!query.trim()) return nodes;
  const needle = query.trim().toLocaleLowerCase("zh-CN");
  return nodes.flatMap((node) => {
    if (node.type === "file") return node.name.toLocaleLowerCase("zh-CN").includes(needle) ? [node] : [];
    const children = filterTree(node.children || [], query);
    return node.name.toLocaleLowerCase("zh-CN").includes(needle) || children.length ? [{ ...node, children }] : [];
  });
}

function cleanOutlineTitle(value) {
  return value
    .replace(/\\(?:textbf|textit|emph|protect|MakeUppercase|texorpdfstring)\s*\{([^}]*)\}/g, "$1")
    .replace(/\\[a-zA-Z@]+\*?(?:\[[^\]]*\])?/g, "")
    .replace(/[{}]/g, "")
    .trim();
}

function getOutline(content) {
  const expression = /\\(section|subsection|subsubsection)\*?(?:\[[^\]]*\])?\{([^\n{}]*(?:\{[^\n{}]*\}[^\n{}]*)*)\}/g;
  const result = [];
  for (const match of content.matchAll(expression)) {
    const title = cleanOutlineTitle(match[2]);
    if (!title) continue;
    result.push({
      line: content.slice(0, match.index).split("\n").length,
      depth: { section: 0, subsection: 1, subsubsection: 2 }[match[1]],
      title,
    });
  }
  return result;
}

function compileIssues(log = "") {
  const issues = [];
  const seen = new Set();
  const expression = /^(.+?\.tex):(\d+):\s*([^\r\n]+)/gm;
  for (const match of log.matchAll(expression)) {
    const issue = { path: match[1].replace(/^\.\//, "").replaceAll("\\", "/"), line: Number(match[2]), message: match[3].trim() };
    const key = `${issue.path}:${issue.line}:${issue.message}`;
    if (!seen.has(key)) {
      seen.add(key);
      issues.push(issue);
    }
  }
  return issues.slice(0, 40);
}

function IconButton({ label, children, className = "", ...props }) {
  return <button className={`icon-button ${className}`} title={label} aria-label={label} type="button" {...props}>{children}</button>;
}

function Popover({ menu, onClose, children, className = "" }) {
  const ref = useRef(null);
  useEffect(() => {
    const close = (event) => {
      if (event.key === "Escape" || (event.type === "pointerdown" && !ref.current?.contains(event.target))) onClose();
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", close);
    };
  }, [onClose]);
  return (
    <div
      ref={ref}
      className={`popover ${className}`}
      role="menu"
      style={{ left: menu.x, top: menu.y }}
      onPointerDown={(event) => event.stopPropagation()}
    >
      {children}
    </div>
  );
}

function MenuButton({ icon, children, danger = false, selected = false, ...props }) {
  return (
    <button type="button" role="menuitem" className={`menu-button ${danger ? "danger" : ""} ${selected ? "selected" : ""}`} {...props}>
      {icon}<span>{children}</span>{selected && <Check size={16} className="menu-check" />}
    </button>
  );
}

function Modal({ title, children, onClose, footer, width = 460 }) {
  useEffect(() => {
    const close = (event) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [onClose]);
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="modal" role="dialog" aria-modal="true" aria-label={title} style={{ width }}>
        <header><h2>{title}</h2><IconButton label="关闭" onClick={onClose}><X size={19} /></IconButton></header>
        <div className="modal-body">{children}</div>
        {footer && <footer>{footer}</footer>}
      </section>
    </div>
  );
}

function PathDialog({ dialog, onClose, onSubmit }) {
  const [value, setValue] = useState(dialog.value || "");
  const [busy, setBusy] = useState(false);
  const label = dialog.kind === "rename" ? "新名称" : dialog.kind === "folder" ? "文件夹名称" : "文件名";
  const title = dialog.kind === "rename" ? "重命名" : dialog.kind === "folder" ? "新建文件夹" : "新建文件";
  const submit = async (event) => {
    event.preventDefault();
    if (!value.trim()) return;
    setBusy(true);
    const completed = await onSubmit(value.trim());
    if (!completed) setBusy(false);
  };
  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={<><button className="button secondary" type="button" onClick={onClose}>取消</button><button className="button primary" type="submit" form="path-form" disabled={busy || !value.trim()}>{busy ? "处理中..." : "确定"}</button></>}
    >
      <form id="path-form" onSubmit={submit}>
        <label className="field-label" htmlFor="path-name">{label}</label>
        <input id="path-name" className="text-input" value={value} onChange={(event) => setValue(event.target.value)} autoFocus spellCheck="false" />
        {dialog.parent && <p className="field-hint">位置：{dialog.parent}</p>}
      </form>
    </Modal>
  );
}

function ConfirmDialog({ dialog, onClose, onConfirm }) {
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      title="删除项目"
      onClose={onClose}
      footer={<><button className="button secondary" type="button" onClick={onClose}>取消</button><button className="button danger-button" type="button" disabled={busy} onClick={async () => { setBusy(true); const done = await onConfirm(); if (!done) setBusy(false); }}>{busy ? "删除中..." : "删除"}</button></>}
    >
      <p className="confirm-copy">确定删除 <strong>{dialog.path}</strong>？{dialog.type === "directory" ? "文件夹内的所有内容也会被删除。" : "此操作无法撤销。"}</p>
    </Modal>
  );
}

function SettingsDialog({ settings, onChange, onClose }) {
  return (
    <Modal title="编辑器设置" onClose={onClose} width={500} footer={<button className="button primary" type="button" onClick={onClose}>完成</button>}>
      <div className="settings-list">
        <label className="setting-row">
          <span><strong>编辑器字号</strong><small>{settings.fontSize}px</small></span>
          <input aria-label="编辑器字号" type="range" min="12" max="22" step="1" value={settings.fontSize} onChange={(event) => onChange({ fontSize: Number(event.target.value) })} />
        </label>
        <label className="setting-row compact">
          <span><strong>自动换行</strong><small>长行在编辑器宽度内折行</small></span>
          <input type="checkbox" role="switch" checked={settings.lineWrap} onChange={(event) => onChange({ lineWrap: event.target.checked })} />
        </label>
        <label className="setting-row compact">
          <span><strong>自动保存</strong><small>停止输入 1 秒后写入磁盘</small></span>
          <input type="checkbox" role="switch" checked={settings.autoSave} onChange={(event) => onChange({ autoSave: event.target.checked })} />
        </label>
        <label className="setting-row compact">
          <span><strong>实时编译</strong><small>停止修改 1.8 秒后重新生成 PDF</small></span>
          <input type="checkbox" role="switch" checked={settings.autoCompile} onChange={(event) => onChange({ autoCompile: event.target.checked })} />
        </label>
        <label className="setting-row compact">
          <span><strong>默认编译器</strong><small>当前论文推荐 XeLaTeX</small></span>
          <select value={settings.compiler} onChange={(event) => onChange({ compiler: event.target.value })}>
            <option value="xelatex">XeLaTeX</option>
            <option value="pdflatex">pdfLaTeX</option>
            <option value="lualatex">LuaLaTeX</option>
          </select>
        </label>
      </div>
    </Modal>
  );
}

function TreeNode({ node, activePath, onOpen, onMenu, onAdd, depth = 0, forceExpanded = false }) {
  const [expanded, setExpanded] = useState(depth === 0 && node.name !== "graph");
  const isExpanded = forceExpanded || expanded;
  if (node.type === "directory") {
    return (
      <div className="tree-branch">
        <div className="tree-row tree-folder" style={{ paddingLeft: `${14 + depth * 16}px` }}>
          <button className="tree-main" type="button" onClick={() => setExpanded((value) => !value)} title={node.path}>
            {isExpanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
            {isExpanded ? <FolderOpen size={18} /> : <Folder size={18} />}
            <span>{node.name}</span>
          </button>
          <IconButton label={`在 ${node.name} 中添加`} className="tree-action" onClick={(event) => onAdd(event, node.path)}><Plus size={16} /></IconButton>
          <IconButton label={`${node.name} 更多操作`} className="tree-action" onClick={(event) => onMenu(event, node)}><MoreHorizontal size={16} /></IconButton>
        </div>
        {isExpanded && node.children?.map((child) => (
          <TreeNode key={child.path} node={child} activePath={activePath} onOpen={onOpen} onMenu={onMenu} onAdd={onAdd} depth={depth + 1} forceExpanded={forceExpanded} />
        ))}
      </div>
    );
  }
  return (
    <div className={`tree-row tree-file ${activePath === node.path ? "active" : ""}`} style={{ paddingLeft: `${31 + depth * 16}px` }}>
      <button className="tree-main" type="button" onClick={() => onOpen(node.path)} onDoubleClick={() => onOpen(node.path)} title={node.path}>
        {fileIcon(node.name)}<span>{node.name}</span>
      </button>
      <IconButton label={`${node.name} 更多操作`} className="tree-action" onClick={(event) => onMenu(event, node)}><MoreHorizontal size={16} /></IconButton>
    </div>
  );
}

function OutlineList({ items, onOpen }) {
  const [collapsed, setCollapsed] = useState(() => new Set());
  const visible = [];
  const hiddenDepths = [];
  items.forEach((item, index) => {
    while (hiddenDepths.length && item.depth <= hiddenDepths.at(-1)) hiddenDepths.pop();
    const hidden = hiddenDepths.length > 0;
    if (!hidden) visible.push({ ...item, index });
    if (collapsed.has(index)) hiddenDepths.push(item.depth);
  });
  if (!items.length) return <div className="outline-empty">当前文件没有章节标题</div>;
  return visible.map((item) => {
    const hasChildren = items[item.index + 1]?.depth > item.depth;
    return (
      <div className="outline-row" key={`${item.line}-${item.index}`} style={{ paddingLeft: `${16 + item.depth * 22}px` }}>
        {hasChildren ? (
          <IconButton label={collapsed.has(item.index) ? "展开章节" : "折叠章节"} onClick={() => setCollapsed((current) => { const next = new Set(current); if (next.has(item.index)) next.delete(item.index); else next.add(item.index); return next; })}>
            {collapsed.has(item.index) ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
          </IconButton>
        ) : <span className="outline-spacer" />}
        <button type="button" onClick={() => onOpen(item.line)} title={`第 ${item.line} 行`}>{item.title}</button>
      </div>
    );
  });
}

function BinaryPreview({ filePath }) {
  const extension = extensionOf(filePath);
  const source = `/api/raw?path=${encodeURIComponent(filePath)}`;
  const isImage = ["png", "jpg", "jpeg", "gif", "svg", "webp"].includes(extension);
  return (
    <div className="binary-preview">
      {isImage ? <img src={source} alt={basename(filePath)} /> : extension === "pdf" ? <iframe src={source} title={basename(filePath)} /> : (
        <div className="binary-empty">{fileIcon(filePath, 36)}<strong>{basename(filePath)}</strong><span>该文件不能以文本方式编辑</span></div>
      )}
      <a className="button secondary" href={`${source}&download=1`}><Download size={17} />下载文件</a>
    </div>
  );
}

function PdfCanvas({ pdfDocument, pageNumber, width, rotation }) {
  const canvasRef = useRef(null);
  const textLayerRef = useRef(null);
  const [size, setSize] = useState({ width, height: Math.round(width * 1.414) });

  useEffect(() => {
    let cancelled = false;
    let renderTask = null;
    let textLayer = null;
    const render = async () => {
      const page = await pdfDocument.getPage(pageNumber);
      if (cancelled) return;
      const unitViewport = page.getViewport({ scale: 1, rotation });
      const cssScale = width / unitViewport.width;
      const cssViewport = page.getViewport({ scale: cssScale, rotation });
      const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
      const renderViewport = page.getViewport({ scale: cssScale * pixelRatio, rotation });
      const canvas = canvasRef.current;
      const textContainer = textLayerRef.current;
      if (!canvas || !textContainer) return;
      setSize({ width: Math.floor(cssViewport.width), height: Math.floor(cssViewport.height), scale: cssViewport.scale });
      canvas.width = Math.floor(renderViewport.width);
      canvas.height = Math.floor(renderViewport.height);
      canvas.style.width = `${Math.floor(cssViewport.width)}px`;
      canvas.style.height = `${Math.floor(cssViewport.height)}px`;
      renderTask = page.render({ canvas, canvasContext: canvas.getContext("2d"), viewport: renderViewport });
      textContainer.replaceChildren();
      await renderTask.promise;
      if (cancelled) return;
      textLayer = new pdfjs.TextLayer({
        textContentSource: page.streamTextContent({ includeMarkedContent: true, disableNormalization: true }),
        container: textContainer,
        viewport: cssViewport,
      });
      await textLayer.render();
    };
    render().catch((error) => {
      if (!cancelled && !["RenderingCancelledException", "AbortException"].includes(error?.name)) console.error(error);
    });
    return () => {
      cancelled = true;
      renderTask?.cancel();
      textLayer?.cancel();
    };
  }, [pdfDocument, pageNumber, rotation, width]);

  return (
    <div
      className="pdf-page"
      id={`pdf-page-${pageNumber}`}
      style={{ width: size.width, height: size.height, "--scale-factor": size.scale || 1, "--total-scale-factor": size.scale || 1 }}
    >
      <canvas ref={canvasRef} aria-label={`PDF 第 ${pageNumber} 页`} />
      <div ref={textLayerRef} className="textLayer" />
    </div>
  );
}

function PdfPageSlot({ pdfDocument, pageNumber, width, rotation, scrollRef }) {
  const slotRef = useRef(null);
  const [nearViewport, setNearViewport] = useState(pageNumber === 1);
  const rotated = Math.abs(rotation % 180) === 90;
  const estimatedHeight = Math.round(width * (rotated ? 0.707 : 1.414));

  useEffect(() => {
    const slot = slotRef.current;
    const root = scrollRef.current;
    if (!slot || !root) return undefined;
    const observer = new IntersectionObserver(([entry]) => {
      setNearViewport((current) => current === entry.isIntersecting ? current : entry.isIntersecting);
    }, { root, rootMargin: "400px 0px", threshold: 0 });
    observer.observe(slot);
    return () => observer.disconnect();
  }, [scrollRef]);

  return (
    <div
      ref={slotRef}
      className="pdf-page-slot"
      data-page={pageNumber}
      style={{ width, height: estimatedHeight }}
    >
      {nearViewport && <PdfCanvas pdfDocument={pdfDocument} pageNumber={pageNumber} width={width} rotation={rotation} />}
    </div>
  );
}

function PdfPreview({ version, zoom, onZoomChange, rotation, onRotationChange, fitMode, onFitModeChange }) {
  const scrollRef = useRef(null);
  const [pdfDocument, setPdfDocument] = useState(null);
  const [viewportSize, setViewportSize] = useState({ width: 520, height: 720 });
  const [error, setError] = useState("");
  const [currentPage, setCurrentPage] = useState(1);
  const [pageInput, setPageInput] = useState("1");

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return undefined;
    let resizeFrame = null;
    const update = () => {
      const next = { width: Math.max(240, element.clientWidth - 28), height: Math.max(260, element.clientHeight - 28) };
      setViewportSize((current) => current.width === next.width && current.height === next.height ? current : next);
    };
    const updateVisibleSize = () => {
      update();
      if (element.clientWidth > 0 && element.scrollTop < 4) {
        setCurrentPage(1);
        setPageInput("1");
      }
    };
    const scheduleUpdate = () => {
      if (document.body.classList.contains("resize-column") || resizeFrame !== null) return;
      resizeFrame = window.requestAnimationFrame(() => {
        resizeFrame = null;
        updateVisibleSize();
      });
    };
    const observer = new ResizeObserver(scheduleUpdate);
    observer.observe(element);
    updateVisibleSize();
    window.addEventListener("latex-editor:main-resize-end", scheduleUpdate);
    return () => {
      observer.disconnect();
      window.removeEventListener("latex-editor:main-resize-end", scheduleUpdate);
      if (resizeFrame !== null) window.cancelAnimationFrame(resizeFrame);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    let task = null;
    let loadedDocument = null;
    setPdfDocument(null);
    setError("");
    fetch(`/api/pdf?v=${version}`, { cache: "no-store" })
      .then((response) => {
        if (!response.ok) throw new Error(response.status === 404 ? "尚未生成 PDF" : `PDF 加载失败 (${response.status})`);
        return response.arrayBuffer();
      })
      .then((data) => {
        task = pdfjs.getDocument({ data });
        return task.promise;
      })
      .then((pdf) => {
        loadedDocument = pdf;
        if (!cancelled) setPdfDocument(pdf);
      })
      .catch((loadError) => { if (!cancelled) setError(loadError.message); });
    return () => {
      cancelled = true;
      if (loadedDocument) loadedDocument.destroy();
      else task?.destroy();
    };
  }, [version]);

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller || !pdfDocument) return undefined;
    const observer = new IntersectionObserver(() => {
      const rootRect = scroller.getBoundingClientRect();
      const visibleScore = (element) => {
        const rect = element.getBoundingClientRect();
        const visibleHeight = Math.max(0, Math.min(rect.bottom, rootRect.bottom) - Math.max(rect.top, rootRect.top));
        return visibleHeight / Math.max(1, Math.min(rect.height, rootRect.height));
      };
      const visible = Array.from(scroller.querySelectorAll("[data-page]"))
        .map((element) => ({ element, score: visibleScore(element) }))
        .filter((entry) => entry.score > 0)
        .sort((a, b) => b.score - a.score);
      if (visible[0]) {
        const page = Number(visible[0].element.dataset.page);
        setCurrentPage(page);
        setPageInput(String(page));
      }
    }, { root: scroller, threshold: [0.2, 0.5, 0.75] });
    scroller.querySelectorAll("[data-page]").forEach((element) => observer.observe(element));
    return () => observer.disconnect();
  }, [pdfDocument, rotation, zoom, fitMode]);

  const goToPage = (page, behavior = "smooth") => {
    const next = Math.min(pdfDocument?.numPages || 1, Math.max(1, Number(page) || 1));
    const scroller = scrollRef.current;
    const target = scroller?.querySelector(`[data-page="${next}"]`);
    if (scroller && target) {
      const top = target.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
      scroller.scrollTo({ top, behavior });
    }
    setCurrentPage(next);
    setPageInput(String(next));
  };

  const rotated = Math.abs(rotation % 180) === 90;
  const pageRatio = rotated ? 1.414 : 0.707;
  const fittedWidth = fitMode === "page"
    ? Math.min(viewportSize.width, viewportSize.height * pageRatio)
    : viewportSize.width;
  const pageWidth = Math.max(220, fittedWidth * zoom);
  const zoomPercent = Math.round(zoom * 100);

  return (
    <div className="pdf-preview-shell">
      <div className="pdf-stage" ref={scrollRef} tabIndex="0" aria-label="PDF 预览">
        {!pdfDocument && !error && <div className="pdf-loading"><LoaderCircle size={24} className="spin" /><span>正在加载 PDF</span></div>}
        {error && <div className="pdf-loading error"><CircleAlert size={21} /><span>{error}</span></div>}
        {pdfDocument && (
          <div className="pdf-pages">
            {Array.from({ length: pdfDocument.numPages }, (_, index) => (
              <PdfPageSlot
                key={index + 1}
                pdfDocument={pdfDocument}
                pageNumber={index + 1}
                width={pageWidth}
                rotation={rotation}
                scrollRef={scrollRef}
              />
            ))}
          </div>
        )}
      </div>
      {pdfDocument && (
        <div className="pdf-floating-controls" aria-label="PDF 控制栏">
          <IconButton label="向左旋转" onClick={() => onRotationChange((rotation - 90 + 360) % 360)}><RotateCcw size={18} /></IconButton>
          <IconButton label="向右旋转" onClick={() => onRotationChange((rotation + 90) % 360)}><RotateCw size={18} /></IconButton>
          <span className="pdf-control-divider" />
          <IconButton label="缩小" onClick={() => onZoomChange(Math.max(0.5, zoom - 0.1))} disabled={zoom <= 0.5}><ZoomOut size={19} /></IconButton>
          <button className="zoom-label" type="button" title="切换适合宽度/适合页面" onClick={() => { onFitModeChange(fitMode === "width" ? "page" : "width"); onZoomChange(1); }}>{zoomPercent}%</button>
          <IconButton label="放大" onClick={() => onZoomChange(Math.min(2, zoom + 0.1))} disabled={zoom >= 2}><ZoomIn size={19} /></IconButton>
          <span className="pdf-control-divider" />
          <IconButton label="上一页" onClick={() => goToPage(currentPage - 1)} disabled={currentPage <= 1}><ChevronLeft size={20} /></IconButton>
          <input
            className="page-input"
            aria-label="当前页码"
            inputMode="numeric"
            value={pageInput}
            onChange={(event) => setPageInput(event.target.value.replace(/\D/g, ""))}
            onBlur={() => goToPage(pageInput, "auto")}
            onKeyDown={(event) => { if (event.key === "Enter") { goToPage(pageInput, "auto"); event.currentTarget.blur(); } }}
          />
          <span className="page-total">/ {pdfDocument.numPages}</span>
          <IconButton label="下一页" onClick={() => goToPage(currentPage + 1)} disabled={currentPage >= pdfDocument.numPages}><ChevronRight size={20} /></IconButton>
        </div>
      )}
    </div>
  );
}

function App() {
  const [tree, setTree] = useState([]);
  const [project, setProject] = useState({ name: "LaTeX Project", root: "", entrypoint: "main.tex" });
  const [documents, setDocuments] = useState({});
  const [activePath, setActivePath] = useState("main.tex");
  const [openTabs, setOpenTabs] = useState(["main.tex"]);
  const [loadingPath, setLoadingPath] = useState("main.tex");
  const [savingPaths, setSavingPaths] = useState(() => new Set());
  const [compiling, setCompiling] = useState(false);
  const [compileResult, setCompileResult] = useState(null);
  const [message, setMessage] = useState("");
  const [pdfVersion, setPdfVersion] = useState(Date.now());
  const [editorLock, setEditorLock] = useState({ locked: true, path: "main.tex", owner: null, pending: true });
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [outlineOpen, setOutlineOpen] = useState(true);
  const [logsOpen, setLogsOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [treeQuery, setTreeQuery] = useState("");
  const [searchResults, setSearchResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [sourceWidth, setSourceWidth] = useState(() => storedNumber("latex-editor-source-width", 62));
  const [treeHeight, setTreeHeight] = useState(() => storedNumber("latex-editor-tree-height", 43));
  const [pdfZoom, setPdfZoom] = useState(1);
  const [pdfRotation, setPdfRotation] = useState(0);
  const [pdfFitMode, setPdfFitMode] = useState("width");
  const [pdfExpanded, setPdfExpanded] = useState(false);
  const [layout, setLayout] = useState(() => localStorage.getItem("latex-editor-layout") || "split");
  const [settings, setSettings] = useState(() => ({
    lineWrap: localStorage.getItem("latex-editor-line-wrap") !== "off",
    fontSize: storedNumber("latex-editor-font-size", 16),
    autoSave: localStorage.getItem("latex-editor-auto-save") === "on",
    autoCompile: localStorage.getItem("latex-editor-auto-compile") === "on",
    compiler: localStorage.getItem("latex-editor-compiler") || "xelatex",
  }));
  const [menu, setMenu] = useState(null);
  const [dialog, setDialog] = useState(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [cursor, setCursor] = useState({ line: 1, column: 1, selected: 0 });
  const uploadInputRef = useRef(null);
  const uploadDirectoryRef = useRef("");
  const editorRef = useRef(null);
  const requestedLineRef = useRef(null);
  const dragCleanupRef = useRef(null);
  const editorLockRef = useRef(editorLock);
  const stateRef = useRef({ documents, activePath, settings });
  const compileRef = useRef(null);
  stateRef.current = { documents, activePath, settings };

  const activeDocument = documents[activePath];
  const editorLocked = editorLock.locked;
  const activeDirty = Boolean(activeDocument?.editable && activeDocument.content !== activeDocument.savedContent);
  const dirtyCount = Object.values(documents).filter((document) => document.editable && document.content !== document.savedContent).length;
  const outline = useMemo(() => getOutline(activeDocument?.editable ? activeDocument.content : ""), [activeDocument]);
  const visibleTree = useMemo(() => filterTree(tree, treeQuery), [tree, treeQuery]);
  const issues = useMemo(() => compileIssues(compileResult?.log), [compileResult]);

  const showMessage = useCallback((text, duration = 2400) => {
    setMessage(text);
    if (duration) window.setTimeout(() => setMessage((current) => current === text ? "" : current), duration);
  }, []);

  const loadTree = useCallback(async () => {
    try {
      const nextProject = await api("/api/project");
      setTree(nextProject.tree);
      setProject(nextProject);
    } catch (error) {
      showMessage(error.message, 0);
    }
  }, [showMessage]);

  const goToLine = useCallback((lineNumber, column = 1, y = "center") => {
    const view = editorRef.current;
    if (!view) return;
    const line = view.state.doc.line(Math.min(Math.max(1, lineNumber), view.state.doc.lines));
    const position = Math.min(line.to, line.from + Math.max(0, column - 1));
    view.dispatch({
      selection: { anchor: position },
      effects: EditorView.scrollIntoView(position, { y, yMargin: 24 }),
    });
    view.focus();
  }, []);

  const openPath = useCallback(async (filePath, line = null, column = 1, { force = false, external = false } = {}) => {
    const known = stateRef.current.documents[filePath];
    if (known && !force) {
      requestedLineRef.current = line ? { line, column } : null;
      setActivePath(filePath);
      setOpenTabs((tabs) => tabs.includes(filePath) ? tabs : [...tabs, filePath]);
      if (line) window.setTimeout(() => goToLine(line, column), 30);
      return true;
    }
    const node = findTreeNode(tree, filePath);
    const editable = node?.editable ?? canEdit(filePath);
    setLoadingPath(filePath);
    try {
      let nextDocument;
      if (editable) {
        const file = await api(`/api/file?path=${encodeURIComponent(filePath)}`);
        nextDocument = { ...file, editable: true, externalChanged: false };
      } else {
        const meta = await api(`/api/file-meta?path=${encodeURIComponent(filePath)}`);
        nextDocument = { ...meta, editable: false, content: "", savedContent: "", externalChanged: false };
      }
      if (nextDocument.editable) nextDocument.savedContent = nextDocument.content;
      setDocuments((current) => ({ ...current, [filePath]: nextDocument }));
      requestedLineRef.current = line ? { line, column } : null;
      setActivePath(filePath);
      setOpenTabs((tabs) => tabs.includes(filePath) ? tabs : [...tabs, filePath]);
      if (external) showMessage("已加载磁盘上的最新版本");
      return true;
    } catch (error) {
      showMessage(error.message, 0);
      return false;
    } finally {
      setLoadingPath("");
    }
  }, [goToLine, showMessage, tree]);

  useEffect(() => {
    loadTree();
    api("/api/file?path=main.tex")
      .then((file) => setDocuments({ "main.tex": { ...file, editable: true, savedContent: file.content, externalChanged: false } }))
      .catch((error) => showMessage(error.message, 0))
      .finally(() => setLoadingPath(""));
    api("/api/status")
      .then((status) => {
        setCompiling(Boolean(status.compiling));
        if (status.lastCompile) setCompileResult(status.lastCompile);
      })
      .catch(() => {});
  }, [loadTree, showMessage]);

  useEffect(() => {
    let cancelled = false;
    let polling = false;
    const refreshLock = async () => {
      if (polling) return;
      polling = true;
      try {
        const next = await api("/api/editor-lock");
        if (cancelled) return;
        const previous = editorLockRef.current;
        if (!previous.pending && previous.locked && !next.locked) {
          const file = await api("/api/file?path=main.tex");
          if (cancelled) return;
          setDocuments((current) => ({
            ...current,
            "main.tex": { ...file, editable: true, savedContent: file.content, externalChanged: false },
          }));
          if (next.pdfVersion) setPdfVersion(next.pdfVersion);
          await loadTree();
          if (!cancelled) showMessage("Codex 编辑已完成，源码和 PDF 已刷新");
        } else if (!previous.pending && !previous.locked && next.locked) {
          showMessage(`${next.owner || "Codex"} 正在编辑，前端已锁定`, 0);
        } else if (previous.pending && next.pdfVersion) {
          setPdfVersion(next.pdfVersion);
        }
        editorLockRef.current = next;
        setEditorLock(next);
      } catch {
        // Keep the editor read-only when lock state cannot be verified.
      } finally {
        polling = false;
      }
    };
    refreshLock();
    const timer = window.setInterval(refreshLock, 500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [loadTree, showMessage]);

  useEffect(() => {
    const timer = window.setInterval(async () => {
      if (editorLockRef.current.locked) return;
      const current = stateRef.current;
      const document = current.documents[current.activePath];
      if (!document?.editable || !document.revision) return;
      try {
        const meta = await api(`/api/file-meta?path=${encodeURIComponent(current.activePath)}`);
        if (meta.revision === document.revision) return;
        if (document.content !== document.savedContent) {
          setDocuments((all) => ({ ...all, [current.activePath]: { ...all[current.activePath], externalChanged: true } }));
          showMessage("磁盘文件已在外部修改，请刷新或另存当前内容", 0);
          return;
        }
        await openPath(current.activePath, null, 1, { force: true, external: true });
      } catch {
        // Temporary file-system errors should not interrupt editing.
      }
    }, 2500);
    return () => window.clearInterval(timer);
  }, [openPath, showMessage]);

  useEffect(() => {
    const beforeUnload = (event) => {
      if (!dirtyCount) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [dirtyCount]);

  useEffect(() => {
    localStorage.setItem("latex-editor-source-width", String(sourceWidth));
    localStorage.setItem("latex-editor-tree-height", String(treeHeight));
    localStorage.setItem("latex-editor-layout", layout);
  }, [layout, sourceWidth, treeHeight]);

  useEffect(() => {
    localStorage.setItem("latex-editor-line-wrap", settings.lineWrap ? "on" : "off");
    localStorage.setItem("latex-editor-font-size", String(settings.fontSize));
    localStorage.setItem("latex-editor-auto-save", settings.autoSave ? "on" : "off");
    localStorage.setItem("latex-editor-auto-compile", settings.autoCompile ? "on" : "off");
    localStorage.setItem("latex-editor-compiler", settings.compiler);
  }, [settings]);

  const saveDocument = useCallback(async (filePath = stateRef.current.activePath, { silent = false } = {}) => {
    if (editorLockRef.current.locked) {
      if (!silent) showMessage("Codex 正在编辑，前端保存已锁定", 0);
      return false;
    }
    const document = stateRef.current.documents[filePath];
    if (!document?.editable || document.content === document.savedContent) return true;
    if (document.externalChanged) {
      showMessage("请先处理磁盘上的外部修改", 0);
      return false;
    }
    const snapshot = document.content;
    setSavingPaths((current) => new Set(current).add(filePath));
    try {
      const result = await api("/api/file", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: filePath, content: snapshot, revision: document.revision, hasBom: document.hasBom }),
      });
      setDocuments((current) => ({
        ...current,
        [filePath]: { ...current[filePath], savedContent: snapshot, revision: result.revision || current[filePath].revision, externalChanged: false },
      }));
      if (!silent) showMessage("已保存");
      return true;
    } catch (error) {
      if (error.status === 409) setDocuments((current) => ({ ...current, [filePath]: { ...current[filePath], externalChanged: true } }));
      showMessage(error.message, 0);
      return false;
    } finally {
      setSavingPaths((current) => { const next = new Set(current); next.delete(filePath); return next; });
    }
  }, [showMessage]);

  const saveAll = useCallback(async () => {
    const paths = Object.entries(stateRef.current.documents)
      .filter(([, document]) => document.editable && document.content !== document.savedContent)
      .map(([filePath]) => filePath);
    for (const filePath of paths) {
      if (!await saveDocument(filePath, { silent: true })) return false;
    }
    return true;
  }, [saveDocument]);

  const compile = useCallback(async ({ clean = false, automatic = false } = {}) => {
    if (editorLockRef.current.locked) {
      if (!automatic) showMessage("Codex 正在编辑，前端编译已锁定", 0);
      return;
    }
    if (compiling) return;
    if (!await saveAll()) return;
    setCompiling(true);
    if (!automatic) setMessage("");
    try {
      const result = await api("/api/compile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ engine: stateRef.current.settings.compiler, clean }),
      });
      setCompileResult(result);
      setPdfVersion(Date.now());
      showMessage(`编译成功 · ${(result.durationMs / 1000).toFixed(1)} 秒`);
    } catch (error) {
      if (error.data && typeof error.data === "object") setCompileResult(error.data);
      showMessage(error.data?.cancelled ? "编译已停止" : error.message, 0);
      if (!automatic) setLogsOpen(true);
    } finally {
      setCompiling(false);
    }
  }, [compiling, saveAll, showMessage]);
  compileRef.current = compile;

  useEffect(() => {
    if (editorLocked || !settings.autoSave || !activeDirty || activeDocument?.externalChanged) return undefined;
    const timer = window.setTimeout(() => saveDocument(activePath, { silent: true }), 1000);
    return () => window.clearTimeout(timer);
  }, [activeDirty, activeDocument?.content, activeDocument?.externalChanged, activePath, editorLocked, saveDocument, settings.autoSave]);

  useEffect(() => {
    if (editorLocked || !settings.autoCompile || !activeDirty || activeDocument?.externalChanged) return undefined;
    const timer = window.setTimeout(() => compileRef.current?.({ automatic: true }), 1800);
    return () => window.clearTimeout(timer);
  }, [activeDirty, activeDocument?.content, activeDocument?.externalChanged, editorLocked, settings.autoCompile]);

  useEffect(() => {
    const keyboard = (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        saveDocument();
      }
      if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
        event.preventDefault();
        compileRef.current?.();
      }
    };
    window.addEventListener("keydown", keyboard);
    return () => window.removeEventListener("keydown", keyboard);
  }, [saveDocument]);

  useEffect(() => {
    if (!searchOpen || treeQuery.trim().length < 2) {
      setSearchResults([]);
      setSearching(false);
      return undefined;
    }
    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(() => {
      api(`/api/search?q=${encodeURIComponent(treeQuery.trim())}`)
        .then((result) => { if (!cancelled) setSearchResults(result.results); })
        .catch((error) => { if (!cancelled) showMessage(error.message, 0); })
        .finally(() => { if (!cancelled) setSearching(false); });
    }, 260);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [searchOpen, showMessage, treeQuery]);

  const updateContent = (value) => {
    if (editorLockRef.current.locked) return;
    setDocuments((current) => ({ ...current, [activePath]: { ...current[activePath], content: value } }));
  };

  const cursorExtension = useMemo(() => EditorView.updateListener.of((update) => {
    if (!update.selectionSet && !update.docChanged) return;
    const selection = update.state.selection.main;
    const line = update.state.doc.lineAt(selection.head);
    setCursor({ line: line.number, column: selection.head - line.from + 1, selected: Math.abs(selection.to - selection.from) });
  }), []);

  const editorExtensions = useMemo(() => {
    const language = /\.(tex|sty|cls)$/i.test(activePath)
      ? [latexLanguage]
      : /\.md$/i.test(activePath)
        ? [markdown()]
        : /\.json$/i.test(activePath)
          ? [json()]
          : [];
    const features = [...language, search({ top: true }), cursorExtension];
    return settings.lineWrap ? [...features, EditorView.lineWrapping] : features;
  }, [activePath, cursorExtension, settings.lineWrap]);

  const onEditorCreate = (view) => {
    editorRef.current = view;
    window.__latexEditor = view;
    const requested = requestedLineRef.current;
    requestedLineRef.current = null;
    if (requested) window.setTimeout(() => goToLine(requested.line, requested.column), 30);
  };

  const closeTab = async (filePath) => {
    const document = stateRef.current.documents[filePath];
    if (document?.editable && document.content !== document.savedContent && !window.confirm(`${basename(filePath)} 尚未保存，确定关闭吗？`)) return;
    const index = openTabs.indexOf(filePath);
    const remainingTabs = openTabs.filter((tab) => tab !== filePath);
    const mustReloadEntrypoint = remainingTabs.length === 0;
    const nextTabs = mustReloadEntrypoint ? [project.entrypoint || "main.tex"] : remainingTabs;
    setOpenTabs(nextTabs);
    setDocuments((current) => { const next = { ...current }; delete next[filePath]; return next; });
    if (activePath === filePath) {
      const nextPath = nextTabs[Math.min(index, nextTabs.length - 1)];
      await openPath(nextPath, null, 1, { force: mustReloadEntrypoint });
    }
  };

  const menuAt = (name, event, payload = {}) => {
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    setMenu({ name, x: Math.max(8, Math.min(window.innerWidth - 250, rect.left)), y: Math.min(window.innerHeight - 300, rect.bottom + 6), ...payload });
  };

  const openCreateMenu = (event, parent = "") => menuAt("add", event, { parent });

  const submitPathDialog = async (value) => {
    try {
      if (dialog.kind === "file") {
        const filePath = joinPath(dialog.parent, value);
        await api("/api/file", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: filePath, content: "" }) });
        await loadTree();
        setDialog(null);
        await openPath(filePath, null, 1, { force: true });
      } else if (dialog.kind === "folder") {
        const folderPath = joinPath(dialog.parent, value);
        await api("/api/folder", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: folderPath }) });
        await loadTree();
        setDialog(null);
        showMessage("文件夹已创建");
      } else {
        const nextPath = joinPath(dirname(dialog.path), value);
        await api("/api/path", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ from: dialog.path, to: nextPath }) });
        const isDirectory = dialog.type === "directory";
        setDocuments((current) => {
          const next = {};
          for (const [key, document] of Object.entries(current)) {
            const renamed = key === dialog.path || (isDirectory && key.startsWith(`${dialog.path}/`)) ? `${nextPath}${key.slice(dialog.path.length)}` : key;
            next[renamed] = { ...document, path: renamed };
          }
          return next;
        });
        setOpenTabs((tabs) => tabs.map((tab) => tab === dialog.path || (isDirectory && tab.startsWith(`${dialog.path}/`)) ? `${nextPath}${tab.slice(dialog.path.length)}` : tab));
        if (activePath === dialog.path || (isDirectory && activePath.startsWith(`${dialog.path}/`))) setActivePath(`${nextPath}${activePath.slice(dialog.path.length)}`);
        await loadTree();
        setDialog(null);
        showMessage("已重命名");
      }
      return true;
    } catch (error) {
      showMessage(error.message, 0);
      return false;
    }
  };

  const confirmDelete = async () => {
    try {
      await api(`/api/path?path=${encodeURIComponent(dialog.path)}`, { method: "DELETE" });
      const prefix = `${dialog.path}/`;
      const removedActive = activePath === dialog.path || activePath.startsWith(prefix);
      setDocuments((current) => Object.fromEntries(Object.entries(current).filter(([key]) => key !== dialog.path && !key.startsWith(prefix))));
      const remaining = openTabs.filter((tab) => tab !== dialog.path && !tab.startsWith(prefix));
      setOpenTabs(remaining.length ? remaining : [project.entrypoint]);
      await loadTree();
      setDialog(null);
      if (removedActive) await openPath(remaining[0] || project.entrypoint, null, 1, { force: true });
      showMessage("已删除");
      return true;
    } catch (error) {
      showMessage(error.message, 0);
      return false;
    }
  };

  const uploadFiles = async (event) => {
    const files = Array.from(event.target.files || []);
    event.target.value = "";
    if (!files.length) return;
    try {
      showMessage("正在上传...", 0);
      const encoded = await Promise.all(files.map((file) => new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve({ name: file.name, data: String(reader.result).split(",")[1] || "" });
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      })));
      const result = await api("/api/upload", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ directory: uploadDirectoryRef.current, files: encoded }),
      });
      await loadTree();
      showMessage(`已上传 ${result.uploaded.length} 个文件`);
      if (result.uploaded.length === 1) await openPath(result.uploaded[0]);
    } catch (error) {
      showMessage(error.message, 0);
    }
  };

  const beginResize = (event, axis) => {
    event.preventDefault();
    dragCleanupRef.current?.();
    const vertical = axis === "vertical";
    const area = event.currentTarget.parentElement;
    if (!area) return;

    const bounds = area.getBoundingClientRect();
    const pointerId = event.pointerId;
    let nextValue = vertical ? treeHeight : sourceWidth;
    let resizeFrame = null;
    let finished = false;
    const guide = document.createElement("div");
    guide.className = `resize-guide ${vertical ? "row" : "column"}`;
    if (vertical) {
      guide.style.left = `${bounds.left}px`;
      guide.style.top = `${bounds.top}px`;
      guide.style.width = `${bounds.width}px`;
    } else {
      guide.style.left = `${bounds.left}px`;
      guide.style.top = `${bounds.top}px`;
      guide.style.height = `${bounds.height}px`;
    }
    document.body.append(guide);

    const positionGuide = () => {
      resizeFrame = null;
      const distance = (vertical ? bounds.height : bounds.width) * nextValue / 100;
      guide.style.transform = vertical
        ? `translate3d(0, ${distance}px, 0)`
        : `translate3d(${distance}px, 0, 0)`;
    };
    positionGuide();

    document.body.classList.add("is-resizing", vertical ? "resize-row" : "resize-column");
    const move = (moveEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      const position = vertical ? moveEvent.clientY - bounds.top : moveEvent.clientX - bounds.left;
      const length = vertical ? bounds.height : bounds.width;
      const min = vertical ? 22 : 28;
      const max = vertical ? 76 : 78;
      nextValue = Math.round(Math.min(max, Math.max(min, (position / length) * 100)) * 1000) / 1000;
      if (resizeFrame === null) resizeFrame = window.requestAnimationFrame(positionGuide);
    };
    const cleanup = () => {
      if (finished) return;
      finished = true;
      if (resizeFrame !== null) window.cancelAnimationFrame(resizeFrame);
      guide.remove();
      document.body.classList.remove("is-resizing", "resize-row", "resize-column");
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", finish, true);
      window.removeEventListener("pointercancel", finish, true);
      window.removeEventListener("blur", cleanup, true);
      dragCleanupRef.current = null;
      if (vertical) {
        setTreeHeight(nextValue);
      } else {
        setSourceWidth(nextValue);
        window.dispatchEvent(new Event("latex-editor:main-resize-end"));
      }
    };
    const finish = (finishEvent) => {
      if (finishEvent.pointerId === pointerId) cleanup();
    };
    dragCleanupRef.current = cleanup;
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", finish, true);
    window.addEventListener("pointercancel", finish, true);
    window.addEventListener("blur", cleanup, true);
  };

  useEffect(() => () => dragCleanupRef.current?.(), []);

  const adjustDividerByKeyboard = (event, kind) => {
    const keys = kind === "sidebar" ? ["ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight"];
    if (!keys.includes(event.key)) return;
    event.preventDefault();
    const direction = ["ArrowUp", "ArrowLeft"].includes(event.key) ? -2 : 2;
    if (kind === "sidebar") setTreeHeight((value) => Math.min(76, Math.max(22, value + direction)));
    else setSourceWidth((value) => Math.min(78, Math.max(28, value + direction)));
  };

  const resetLayout = () => {
    setSourceWidth(62);
    setTreeHeight(43);
    setLayout("split");
    setPdfZoom(1);
    setPdfRotation(0);
    setPdfFitMode("width");
    setPdfExpanded(false);
    setSidebarOpen(true);
    setMenu(null);
    showMessage("布局已重置");
  };

  const copyProjectPath = async () => {
    await navigator.clipboard.writeText(project.root);
    setMenu(null);
    showMessage("项目路径已复制");
  };

  const openSearch = () => {
    setMenu(null);
    if (editorRef.current) openSearchPanel(editorRef.current);
  };

  const stopCompile = async () => {
    try {
      await api("/api/compile/stop", { method: "POST" });
      showMessage("正在停止编译...");
    } catch (error) {
      showMessage(error.message);
    }
  };

  const printPdf = () => {
    const frame = document.createElement("iframe");
    frame.style.display = "none";
    frame.src = `/api/pdf?v=${pdfVersion}`;
    frame.onload = () => {
      frame.contentWindow?.focus();
      frame.contentWindow?.print();
      window.setTimeout(() => frame.remove(), 1500);
    };
    document.body.append(frame);
    setMenu(null);
  };

  const compileTone = compileResult?.success === false ? "error" : compileResult?.success ? "success" : "idle";
  const sourceVisible = !pdfExpanded && layout !== "pdf";
  const pdfVisible = layout !== "source" || pdfExpanded;

  return (
    <div className={`app-shell ${pdfExpanded ? "pdf-expanded" : ""}`}>
      <aside className={`sidebar ${sidebarOpen ? "open" : "closed"}`}>
        <div className="sidebar-top-icons">
          <IconButton label="设置" onClick={() => setSettingsOpen(true)}><Settings size={25} strokeWidth={1.8} /></IconButton>
          <IconButton label="收起侧栏" onClick={() => setSidebarOpen(false)}><PanelLeftClose size={22} strokeWidth={1.8} /></IconButton>
        </div>

        <div className="project-heading">
          <button type="button" onClick={(event) => menuAt("project", event)}><strong>{project.name || "LaTeX Project"}</strong><ChevronDown size={18} /></button>
          <button className="local-badge" type="button" onClick={copyProjectPath} title="复制本地项目路径"><HardDrive size={15} /> 本地</button>
        </div>

        <div className="sidebar-tabs">
          <button className="active" type="button">文件</button>
          <button type="button" disabled title="本地版本未接入 AI 对话">聊天</button>
          <div className="sidebar-tab-actions">
            <IconButton label="搜索项目" className={searchOpen ? "selected" : ""} onClick={() => { setSearchOpen((value) => !value); if (searchOpen) setTreeQuery(""); }}><Search size={19} /></IconButton>
            <IconButton label="添加文件或文件夹" onClick={(event) => openCreateMenu(event)}><Plus size={21} /></IconButton>
          </div>
        </div>

        {searchOpen && (
          <div className="tree-search">
            <Search size={16} />
            <input value={treeQuery} onChange={(event) => setTreeQuery(event.target.value)} placeholder="搜索文件和内容" autoFocus />
            {searching ? <LoaderCircle size={15} className="spin" /> : treeQuery && <IconButton label="清除搜索" onClick={() => setTreeQuery("")}><X size={14} /></IconButton>}
          </div>
        )}

        <div className="sidebar-lower">
          <section className="tree-section" style={{ flexBasis: `${treeHeight}%` }}>
            <div className="tree-scroll" role="tree" aria-label="项目文件">
              {visibleTree.map((node) => (
                <TreeNode key={node.path} node={node} activePath={activePath} onOpen={openPath} onMenu={(event, target) => menuAt("file", event, { node: target })} onAdd={openCreateMenu} forceExpanded={Boolean(treeQuery)} />
              ))}
              {!visibleTree.length && <div className="tree-empty">没有匹配的文件</div>}
            </div>
            {searchOpen && treeQuery.trim().length >= 2 && searchResults.length > 0 && (
              <div className="search-results" aria-label="全文搜索结果">
                <div className="search-results-heading">内容匹配 · {searchResults.length}</div>
                {searchResults.map((result, index) => (
                  <button key={`${result.path}-${result.line || 0}-${index}`} type="button" onClick={() => openPath(result.path, result.line, result.column)}>
                    <span>{fileIcon(result.name, 14)}<strong>{result.name}</strong>{result.line && <em>:{result.line}</em>}</span>
                    <small>{result.preview || result.path}</small>
                  </button>
                ))}
              </div>
            )}
          </section>

          <div
            className="sidebar-resize-handle"
            role="separator"
            aria-label="调整文件区和大纲区高度"
            aria-orientation="horizontal"
            tabIndex="0"
            onPointerDown={(event) => beginResize(event, "vertical")}
            onKeyDown={(event) => adjustDividerByKeyboard(event, "sidebar")}
          ><span /></div>

          <section className={`outline-panel ${outlineOpen ? "open" : "closed"}`}>
            <button className="outline-heading" type="button" onClick={() => setOutlineOpen((value) => !value)}>
              {outlineOpen ? <ChevronDown size={18} /> : <ChevronRight size={18} />}<span>大纲</span><small>{outline.length || ""}</small>
            </button>
            {outlineOpen && <div className="outline-scroll"><OutlineList items={outline} onOpen={goToLine} /></div>}
          </section>
        </div>

        <button className="account-row" type="button" onClick={(event) => menuAt("account", event)}>
          <span className="avatar">L</span><strong>Local user</strong><ChevronDown size={16} />
        </button>
      </aside>

      {!sidebarOpen && !pdfExpanded && (
        <button className="sidebar-reopen" type="button" onClick={() => setSidebarOpen(true)} title="展开侧栏"><PanelLeftOpen size={20} /></button>
      )}

      <main className="workspace">
        <div className="source-preview-area">
          {sourceVisible && (
            <section className="source-pane" style={{ width: layout === "source" ? "100%" : `${sourceWidth}%`, "--editor-font-size": `${settings.fontSize}px` }}>
              <header className="editor-tabs-bar">
                <IconButton label="新建文件" onClick={() => setDialog({ kind: "file", parent: dirname(activePath) })}><Plus size={18} /></IconButton>
                <div className="document-tabs" role="tablist" aria-label="打开的文件">
                  {openTabs.map((tab) => {
                    const document = documents[tab];
                    const dirty = document?.editable && document.content !== document.savedContent;
                    return (
                      <div className={`document-tab ${activePath === tab ? "active" : ""}`} key={tab} role="tab" aria-selected={activePath === tab}>
                        <button className="tab-main" type="button" onClick={() => openPath(tab)} title={tab}>{fileIcon(tab, 17)}<span>{basename(tab)}</span>{dirty && <i />}</button>
                        <IconButton label={`关闭 ${basename(tab)}`} className="tab-close" onClick={() => closeTab(tab)}><X size={14} /></IconButton>
                      </div>
                    );
                  })}
                </div>
                <button className="tools-button" type="button" onClick={(event) => menuAt("tools", event)}>工具 <Blocks size={18} /></button>
                <IconButton label="布局" onClick={(event) => menuAt("layout", event)}><Grid2X2 size={19} /></IconButton>
              </header>

              <div className="editor-status-strip">
                <span className="active-file-path" title={joinPath(project.root, activePath)}>{activePath}</span>
                <div className="editor-meta">
                  {!editorLocked && activeDocument?.externalChanged && <button className="sync-button" type="button" onClick={() => openPath(activePath, null, 1, { force: true, external: true })}>加载磁盘版本</button>}
                  {editorLocked ? (
                    <span className="lock-status" aria-live="polite"><LockKeyhole size={13} />{editorLock.pending ? "正在检查编辑锁" : `${editorLock.owner || "Codex"} 编辑中 · 已锁定`}</span>
                  ) : <span className={`save-status ${activeDocument?.externalChanged ? "error" : ""}`}>{message || (activeDirty ? "未保存" : "已保存")}</span>}
                  {activeDocument?.editable && <span className="cursor-status">行 {cursor.line}，列 {cursor.column}{cursor.selected ? ` · 已选 ${cursor.selected}` : ""}</span>}
                  <IconButton label={settings.lineWrap ? "关闭自动换行" : "开启自动换行"} className={settings.lineWrap ? "selected" : ""} onClick={() => setSettings((current) => ({ ...current, lineWrap: !current.lineWrap }))}><WrapText size={17} /></IconButton>
                  <IconButton label="保存 (Ctrl+S)" onClick={() => saveDocument()} disabled={editorLocked || !activeDirty || savingPaths.has(activePath) || activeDocument?.externalChanged}>
                    {savingPaths.has(activePath) ? <LoaderCircle size={17} className="spin" /> : <Save size={17} />}
                  </IconButton>
                </div>
              </div>

              <div className="editor-wrap">
                {loadingPath === activePath || !activeDocument ? (
                  <div className="loading-state"><LoaderCircle className="spin" size={24} /></div>
                ) : activeDocument.editable ? (
                  <CodeMirror
                    key={activePath}
                    className="editor-root"
                    value={activeDocument.content}
                    height="100%"
                    extensions={editorExtensions}
                    editable={!editorLocked}
                    onChange={updateContent}
                    onCreateEditor={onEditorCreate}
                    theme="light"
                    aria-label="LaTeX 编辑器"
                    basicSetup={{
                      lineNumbers: true,
                      foldGutter: true,
                      highlightActiveLine: true,
                      highlightActiveLineGutter: true,
                      autocompletion: true,
                      bracketMatching: true,
                      closeBrackets: true,
                      rectangularSelection: true,
                      highlightSelectionMatches: true,
                      searchKeymap: true,
                      history: true,
                    }}
                  />
                ) : <BinaryPreview filePath={activePath} />}
              </div>
            </section>
          )}

          {layout === "split" && !pdfExpanded && (
            <div
              className="resize-handle"
              role="separator"
              aria-label="调整源码和 PDF 宽度"
              aria-orientation="vertical"
              tabIndex="0"
              onPointerDown={(event) => beginResize(event, "horizontal")}
              onKeyDown={(event) => adjustDividerByKeyboard(event, "main")}
            ><span /></div>
          )}

          {pdfVisible && (
            <section className="pdf-pane">
              <header className="pdf-toolbar">
                <div className={`compile-group ${compileTone}`}>
                  <button className="render-button" type="button" disabled={editorLocked && !compiling} onClick={() => compiling ? stopCompile() : compileRef.current?.()} title={editorLocked ? "Codex 编辑期间禁止前端编译" : compiling ? "停止编译" : "保存并重新编译"}>
                    {compiling ? <Square size={17} fill="currentColor" /> : compileTone === "error" ? <CircleAlert size={19} /> : compileTone === "success" ? <Check size={19} /> : <RefreshCw size={19} />}
                    <span>{compiling ? "停止" : compileResult?.success ? "已编译" : compileResult?.success === false ? "编译出错" : "编译"}</span>
                  </button>
                  <button className="compile-menu" type="button" disabled={editorLocked} onClick={(event) => menuAt("compile", event)} title="编译选项" aria-label="编译选项"><ChevronDown size={17} /></button>
                </div>
                <div className="pdf-actions">
                  {layout === "pdf" && !pdfExpanded && <IconButton label="布局" onClick={(event) => menuAt("layout", event)}><Grid2X2 size={19} /></IconButton>}
                  <IconButton label="刷新 PDF" onClick={() => setPdfVersion(Date.now())}><RefreshCw size={19} /></IconButton>
                  <IconButton label={pdfExpanded ? "退出全屏预览" : "全屏预览"} onClick={() => setPdfExpanded((value) => !value)}>{pdfExpanded ? <Minimize2 size={19} /> : <Maximize2 size={19} />}</IconButton>
                  <a className="icon-button" href={`/api/pdf?v=${pdfVersion}`} target="_blank" rel="noreferrer" title="在新标签页打开 PDF" aria-label="在新标签页打开 PDF"><ExternalLink size={19} /></a>
                  <a className="icon-button" href="/api/pdf?download=1" title="下载 PDF" aria-label="下载 PDF"><Download size={20} /></a>
                  <IconButton label="更多 PDF 操作" className={menu?.name === "pdf" ? "selected" : ""} onClick={(event) => menuAt("pdf", event)}><MoreHorizontal size={21} /></IconButton>
                </div>
              </header>
              <PdfPreview version={pdfVersion} zoom={pdfZoom} onZoomChange={setPdfZoom} rotation={pdfRotation} onRotationChange={setPdfRotation} fitMode={pdfFitMode} onFitModeChange={setPdfFitMode} />

              {logsOpen && (
                <div className="log-drawer">
                  <div className="log-header">
                    <TerminalSquare size={17} /><strong>编译日志</strong>
                    <span>{compileResult ? `${compileResult.engine || settings.compiler} · ${compileResult.warnings || 0} 条警告 · ${((compileResult.durationMs || 0) / 1000).toFixed(1)} 秒` : "本次会话尚未编译"}</span>
                    <button type="button" onClick={() => setLogsOpen(false)}>关闭</button>
                  </div>
                  {issues.length > 0 && <div className="compile-issues">{issues.map((issue, index) => <button type="button" key={`${issue.path}-${issue.line}-${index}`} onClick={() => { const root = project.root.replaceAll("\\", "/"); const reported = issue.path.replaceAll("\\", "/"); const target = reported.startsWith(`${root}/`) ? reported.slice(root.length + 1) : reported.replace(/^\.\//, ""); setLogsOpen(false); setLayout("split"); openPath(target, issue.line); }}><CircleAlert size={14} /><strong>{basename(issue.path)}:{issue.line}</strong><span>{issue.message}</span></button>)}</div>}
                  <pre>{compileResult?.log || "点击“编译”后，编译器输出会显示在这里。"}</pre>
                </div>
              )}
            </section>
          )}
        </div>
      </main>

      <input ref={uploadInputRef} className="visually-hidden" type="file" multiple onChange={uploadFiles} />

      {menu?.name === "add" && <Popover menu={menu} onClose={() => setMenu(null)}>
        <MenuButton icon={<FilePlus2 size={17} />} onClick={() => { setDialog({ kind: "file", parent: menu.parent }); setMenu(null); }}>新建文件</MenuButton>
        <MenuButton icon={<FolderPlus size={17} />} onClick={() => { setDialog({ kind: "folder", parent: menu.parent }); setMenu(null); }}>新建文件夹</MenuButton>
        <MenuButton icon={<Upload size={17} />} onClick={() => { uploadDirectoryRef.current = menu.parent; uploadInputRef.current?.click(); setMenu(null); }}>上传文件</MenuButton>
      </Popover>}

      {menu?.name === "file" && <Popover menu={menu} onClose={() => setMenu(null)}>
        {menu.node.type === "directory" && <MenuButton icon={<FilePlus2 size={17} />} onClick={() => { setDialog({ kind: "file", parent: menu.node.path }); setMenu(null); }}>在此新建文件</MenuButton>}
        {menu.node.type === "directory" && <MenuButton icon={<Upload size={17} />} onClick={() => { uploadDirectoryRef.current = menu.node.path; uploadInputRef.current?.click(); setMenu(null); }}>上传到此处</MenuButton>}
        {menu.node.type === "file" && <MenuButton icon={<Download size={17} />} onClick={() => { window.location.href = `/api/raw?path=${encodeURIComponent(menu.node.path)}&download=1`; setMenu(null); }}>下载</MenuButton>}
        <MenuButton icon={<Pencil size={17} />} disabled={menu.node.path === project.entrypoint} onClick={() => { setDialog({ kind: "rename", path: menu.node.path, type: menu.node.type, value: menu.node.name }); setMenu(null); }}>重命名</MenuButton>
        <div className="menu-divider" />
        <MenuButton icon={<Trash2 size={17} />} danger disabled={menu.node.path === project.entrypoint} onClick={() => { setDialog({ kind: "delete", path: menu.node.path, type: menu.node.type }); setMenu(null); }}>删除</MenuButton>
      </Popover>}

      {menu?.name === "tools" && <Popover menu={menu} onClose={() => setMenu(null)}>
        <MenuButton icon={<Search size={17} />} onClick={openSearch}>查找与替换</MenuButton>
        <MenuButton icon={<Save size={17} />} onClick={() => { saveDocument(); setMenu(null); }}>保存当前文件</MenuButton>
        <MenuButton icon={<WrapText size={17} />} selected={settings.lineWrap} onClick={() => { setSettings((current) => ({ ...current, lineWrap: !current.lineWrap })); setMenu(null); }}>自动换行</MenuButton>
        <MenuButton icon={<Settings size={17} />} onClick={() => { setSettingsOpen(true); setMenu(null); }}>编辑器设置</MenuButton>
        <div className="menu-divider" />
        <MenuButton icon={<TerminalSquare size={17} />} onClick={() => { setLogsOpen(true); setMenu(null); }}>编译日志</MenuButton>
      </Popover>}

      {menu?.name === "layout" && <Popover menu={menu} onClose={() => setMenu(null)}>
        <MenuButton icon={<Columns2 size={17} />} selected={layout === "split"} onClick={() => { setLayout("split"); setPdfExpanded(false); setMenu(null); }}>并排显示</MenuButton>
        <MenuButton icon={<FileCode2 size={17} />} selected={layout === "source"} onClick={() => { setLayout("source"); setPdfExpanded(false); setMenu(null); }}>仅编辑器</MenuButton>
        <MenuButton icon={<FileText size={17} />} selected={layout === "pdf"} onClick={() => { setLayout("pdf"); setPdfExpanded(false); setMenu(null); }}>仅 PDF</MenuButton>
        <div className="menu-divider" />
        <MenuButton icon={<RefreshCw size={17} />} onClick={resetLayout}>重置布局</MenuButton>
      </Popover>}

      {menu?.name === "compile" && <Popover menu={menu} onClose={() => setMenu(null)}>
        <div className="menu-label">编译器</div>
        {["xelatex", "pdflatex", "lualatex"].map((compiler) => <MenuButton key={compiler} icon={<span className="compiler-dot" />} selected={settings.compiler === compiler} onClick={() => { setSettings((current) => ({ ...current, compiler })); setMenu(null); }}>{compiler === "xelatex" ? "XeLaTeX" : compiler === "pdflatex" ? "pdfLaTeX" : "LuaLaTeX"}</MenuButton>)}
        <div className="menu-divider" />
        <MenuButton icon={<RefreshCw size={17} />} onClick={() => { compileRef.current?.({ clean: true }); setMenu(null); }}>清理后重新编译</MenuButton>
        <MenuButton icon={<TerminalSquare size={17} />} onClick={() => { setLogsOpen(true); setMenu(null); }}>查看编译日志</MenuButton>
        <MenuButton icon={<Check size={17} />} selected={settings.autoCompile} onClick={() => { setSettings((current) => ({ ...current, autoCompile: !current.autoCompile })); setMenu(null); }}>实时编译</MenuButton>
      </Popover>}

      {menu?.name === "pdf" && <Popover menu={menu} onClose={() => setMenu(null)}>
        <MenuButton icon={<Printer size={17} />} onClick={printPdf}>打印 PDF</MenuButton>
        <MenuButton icon={<ExternalLink size={17} />} onClick={() => { window.open(`/api/pdf?v=${pdfVersion}`, "_blank", "noopener"); setMenu(null); }}>在新标签页打开</MenuButton>
        <MenuButton icon={<Download size={17} />} onClick={() => { window.location.href = "/api/pdf?download=1"; setMenu(null); }}>下载 PDF</MenuButton>
        <div className="menu-divider" />
        <MenuButton icon={<RotateCcw size={17} />} onClick={() => { setPdfRotation(0); setPdfZoom(1); setPdfFitMode("width"); setMenu(null); }}>重置预览</MenuButton>
      </Popover>}

      {menu?.name === "project" && <Popover menu={menu} onClose={() => setMenu(null)}>
        <div className="project-menu-title"><strong>{project.name}</strong><small>{project.root}</small></div>
        <MenuButton icon={<RefreshCw size={17} />} onClick={() => { loadTree(); setMenu(null); showMessage("文件列表已刷新"); }}>刷新文件列表</MenuButton>
        <MenuButton icon={<Clipboard size={17} />} onClick={copyProjectPath}>复制项目路径</MenuButton>
        <MenuButton icon={<RefreshCw size={17} />} onClick={resetLayout}>重置布局</MenuButton>
      </Popover>}

      {menu?.name === "account" && <Popover menu={menu} onClose={() => setMenu(null)} className="account-menu">
        <div className="account-summary"><span className="avatar">L</span><div><strong>Local user</strong><small>本地工作区</small></div></div>
        <div className="menu-divider" />
        <MenuButton icon={<Copy size={17} />} onClick={copyProjectPath}>复制项目路径</MenuButton>
        <MenuButton icon={<Settings size={17} />} onClick={() => { setSettingsOpen(true); setMenu(null); }}>编辑器设置</MenuButton>
      </Popover>}

      {dialog && ["file", "folder", "rename"].includes(dialog.kind) && <PathDialog dialog={dialog} onClose={() => setDialog(null)} onSubmit={submitPathDialog} />}
      {dialog?.kind === "delete" && <ConfirmDialog dialog={dialog} onClose={() => setDialog(null)} onConfirm={confirmDelete} />}
      {settingsOpen && <SettingsDialog settings={settings} onChange={(changes) => setSettings((current) => ({ ...current, ...changes }))} onClose={() => setSettingsOpen(false)} />}
    </div>
  );
}

createRoot(document.getElementById("root")).render(<App />);
