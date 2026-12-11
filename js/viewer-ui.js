/**
 * 點雲檢視器 UI 綁定
 * 依賴：render.js, file-parse.js, colormap.js, prefs.js
 * 匯出（全域）：檢視器事件與控制
 */
/* =========================================================================
 *  4. UI 綁定
 * ========================================================================= */

const fileInput = document.getElementById('fileInput');
const progressEl = document.getElementById('progress');
const progressBar = document.getElementById('progressBar');
const statusEl = document.getElementById('status');
const cmapSelect = document.getElementById('colormap');
const viewerEl = document.getElementById('viewer');
const dropIcon = document.getElementById('dropIcon');
const dropText = document.getElementById('dropText');
const toastEl = document.getElementById('toast');
const valueIndicator = document.getElementById('valueIndicator');
const pointSizeAdjust = document.getElementById('pointSizeAdjust');
const pointSizeSlider = document.getElementById('pointSizeSlider');
const pointSizeVal = document.getElementById('pointSizeVal');

/** 點大小控件：僅 Grid 3D / 散點 2D / 散點 3D；不寫入偏好，載入或清除時重設 */
function isPointSizeControlApplicable() {
    if (!currentDataset) return false;
    if (typeof view3dActive !== 'undefined' && view3dActive) return true;
    return isPcdScatterDataset(currentDataset);
}

function formatPointSizeLabel(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '-';
    return (Math.round(n * 10) / 10).toFixed(1);
}

function syncPointSizeControls() {
    if (!pointSizeAdjust || !pointSizeSlider || !pointSizeVal) return;
    const show = isPointSizeControlApplicable();
    pointSizeAdjust.hidden = !show;
    if (!show) return;

    let size;
    if (typeof view3dActive !== 'undefined' && view3dActive && typeof Viewer3D !== 'undefined') {
        size = Viewer3D.getPointSize();
        const lim = Viewer3D.getPointSizeLimits();
        pointSizeSlider.min = String(lim.min);
        pointSizeSlider.max = String(lim.max);
    } else {
        size = getScatterPointSize();
        pointSizeSlider.min = String(SCATTER_POINT_SIZE_MIN);
        pointSizeSlider.max = String(SCATTER_POINT_SIZE_MAX);
    }
    pointSizeSlider.value = String(size);
    pointSizeVal.textContent = formatPointSizeLabel(size);
}

function applyPointSizeFromSlider() {
    if (!pointSizeSlider || !isPointSizeControlApplicable()) return;
    const v = Number(pointSizeSlider.value);
    let size;
    if (typeof view3dActive !== 'undefined' && view3dActive && typeof Viewer3D !== 'undefined') {
        size = Viewer3D.setPointSize(v);
    } else {
        size = setScatterPointSize(v);
    }
    if (pointSizeVal) pointSizeVal.textContent = formatPointSizeLabel(size);
}

function resetViewerPointSizeSession(opts) {
    opts = opts || {};
    if (typeof resetScatterPointSize === 'function') {
        resetScatterPointSize({ redraw: false });
    }
    if (typeof Viewer3D !== 'undefined' && Viewer3D.resetPointSize) {
        // 幾何尚未重建時只重設數值；active 時會 requestDraw，載入流程稍後會 rebuild
        Viewer3D.resetPointSize();
    }
    if (opts.sync !== false) syncPointSizeControls();
}

if (pointSizeSlider) {
    pointSizeSlider.addEventListener('input', applyPointSizeFromSlider);
}

/* 鼠標模式：'pan' = 拖曳平移；'inspect' = 顯示鼠標位置數值 */
let cursorMode = getUserPref('cursorMode');
if (cursorMode !== 'pan' && cursorMode !== 'inspect' && cursorMode !== 'profile'
    && cursorMode !== 'measure' && cursorMode !== 'area') cursorMode = 'pan';

applySelectPref(cmapSelect, 'colormap');
setupColormapPicker(cmapSelect);
applySelectPref(document.getElementById('saveFormat'), 'saveFormat');
applySelectPref(document.getElementById('edColormap'), 'edColormap');
applySelectPref(document.getElementById('edSaveFormat'), 'edSaveFormat');

const SUPPORTED_EXTS = ['bcrf', 'asc', 'tif', 'tiff', 'pcd', 'txt', 'csv', 'bmp', 'png', 'jpg', 'jpeg'];
const SUPPORTED_TEXT = '.bcrf / .asc / .tif / .pcd / .txt / .csv / .bmp / .png / .jpg';

function setProgress(p) {
    progressEl.classList.add('show');
    progressBar.style.width = (p * 100).toFixed(1) + '%';
}
function hideProgress() {
    setTimeout(() => progressEl.classList.remove('show'), 300);
}

/** 切換元素的「處理中」忙碌狀態（轉圈 + 暫時停用） */
function setBusy(el, busy) {
    if (!el) return;
    el.classList.toggle('is-busy', !!busy);
}

const openLabel = fileInput.closest('label.file-btn');

let toastTimer = null;
function showToast(message, type = 'error') {
    toastEl.textContent = message;
    toastEl.classList.remove('info', 'error');
    toastEl.classList.add(type);
    toastEl.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2500);
}

const copyIconTimers = new WeakMap();
const copyBadgeTimers = new WeakMap();

/** 超過這個像素數就先顯示處理中，並把 PNG 壓縮丟到背景，避免畫面停住 */
const COPY_OFFTHREAD_PIXELS = 1_000_000;
let pngEncodeWorker = null;

function canvasToPngBlob(canvas) {
    return new Promise((resolve, reject) => {
        if (!canvas || canvas.width < 1 || canvas.height < 1) {
            reject(new Error('empty'));
            return;
        }
        canvas.toBlob((blob) => {
            if (blob) resolve(blob);
            else reject(new Error('blob'));
        }, 'image/png');
    });
}

function canEncodePngOffThread() {
    return typeof Worker === 'function'
        && typeof OffscreenCanvas === 'function'
        && typeof createImageBitmap === 'function';
}

function getPngEncodeWorker() {
    if (pngEncodeWorker) return pngEncodeWorker;
    const src = `
        self.onmessage = async (event) => {
            const bitmap = event.data && event.data.bitmap;
            try {
                const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
                const ctx = canvas.getContext('2d', { alpha: false });
                ctx.drawImage(bitmap, 0, 0);
                bitmap.close();
                const blob = await canvas.convertToBlob({ type: 'image/png' });
                self.postMessage({ ok: true, blob });
            } catch (err) {
                try { if (bitmap) bitmap.close(); } catch (_) {}
                self.postMessage({ ok: false, message: String(err && err.message || err) });
            }
        };
    `;
    pngEncodeWorker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
    return pngEncodeWorker;
}

/** 大圖在背景執行緒壓成 PNG，主畫面可以繼續轉圈 */
function encodeCanvasPngOffThread(canvas) {
    return createImageBitmap(canvas).then((bitmap) => new Promise((resolve, reject) => {
        const worker = getPngEncodeWorker();
        const finish = (err, blob) => {
            worker.removeEventListener('message', onMsg);
            worker.removeEventListener('error', onErr);
            if (err) reject(err);
            else resolve(blob);
        };
        const onMsg = (event) => {
            const data = event.data || {};
            if (data.ok && data.blob) finish(null, data.blob);
            else finish(new Error(data.message || 'blob'));
        };
        const onErr = () => {
            pngEncodeWorker = null;
            finish(new Error('blob'));
        };
        worker.addEventListener('message', onMsg);
        worker.addEventListener('error', onErr);
        worker.postMessage({ bitmap }, [bitmap]);
    }));
}

/** 把畫布存成 PNG。3D 畫面先補畫一幀再轉成 2D，避免讀到空白緩衝。 */
function rasterCanvasPng(canvas) {
    let source = canvas;
    const is3d = canvas && canvas.id === 'canvas3d'
        && typeof Viewer3D !== 'undefined' && Viewer3D.isActive();
    const isProfile = canvas && canvas.closest
        && canvas.closest('.profile-plot, .ov-profile-plot, .bc-profile-plot');
    if (is3d) {
        if (Viewer3D.paintNow) Viewer3D.paintNow();
        const tmp = document.createElement('canvas');
        tmp.width = Math.max(1, canvas.width);
        tmp.height = Math.max(1, canvas.height);
        tmp.getContext('2d').drawImage(canvas, 0, 0);
        source = tmp;
    } else if (!isProfile) {
        source = canvasWithMarks(canvas);
    }
    const pixels = source.width * source.height;
    if (pixels >= COPY_OFFTHREAD_PIXELS && canEncodePngOffThread()) {
        return encodeCanvasPngOffThread(source).catch(() => canvasToPngBlob(source));
    }
    return canvasToPngBlob(source);
}

function isPainted(el) {
    if (!el) return false;
    const cs = getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden' && parseFloat(cs.opacity) !== 0;
}

/**
 * 依點陣逐格複製。不要用 drawImage：來源畫布被 CSS 縮小顯示時，
 * drawImage 可能抓到畫面上的小圖再放大，複製結果就會又小又糊。
 */
function blitCanvasSharp(src, destCtx, dx, dy) {
    const ox = dx || 0;
    const oy = dy || 0;
    const srcCtx = src.getContext('2d');
    if (!srcCtx) {
        destCtx.imageSmoothingEnabled = false;
        destCtx.drawImage(src, 0, 0, src.width, src.height, ox, oy, src.width, src.height);
        return;
    }
    const chunk = 256;
    for (let y = 0; y < src.height; y += chunk) {
        const h = Math.min(chunk, src.height - y);
        destCtx.putImageData(srcCtx.getImageData(0, y, src.width, h), ox, oy + y);
    }
}

/** 疊加層上有畫到的範圍（viewer CSS 像素）。Max／Min 文字常會超出圖像邊緣。 */
function layerInkCssBounds(layer, cssW, cssH) {
    const w = layer.width;
    const h = layer.height;
    if (w < 2 || h < 2 || cssW < 1 || cssH < 1) return null;
    const ctx = layer.getContext('2d');
    if (!ctx) return null;
    let pixels;
    try {
        pixels = ctx.getImageData(0, 0, w, h).data;
    } catch (_) {
        return null;
    }
    let minX = w, minY = h, maxX = -1, maxY = -1;
    for (let y = 0; y < h; y++) {
        const row = y * w * 4;
        for (let x = 0; x < w; x++) {
            if (pixels[row + x * 4 + 3] < 12) continue;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
        }
    }
    if (maxX < 0) return null;
    const sx = cssW / w;
    const sy = cssH / h;
    return { x: minX * sx, y: minY * sy, x1: (maxX + 1) * sx, y1: (maxY + 1) * sy };
}

/** 圖像在檢視區裡的範圍，再加上伸出圖像外的標記（含文字標籤） */
function copyFrameCss(imageX, imageY, imageW, imageH, viewerW, viewerH, overlays) {
    let x0 = imageX;
    let y0 = imageY;
    let x1 = imageX + imageW;
    let y1 = imageY + imageH;
    const pad = 4;
    overlays.forEach((layer) => {
        const b = layerInkCssBounds(layer, viewerW, viewerH);
        if (!b) return;
        if (b.x < x0) x0 = Math.max(0, b.x - pad);
        if (b.y < y0) y0 = Math.max(0, b.y - pad);
        if (b.x1 > x1) x1 = Math.min(viewerW, b.x1 + pad);
        if (b.y1 > y1) y1 = Math.min(viewerH, b.y1 + pad);
    });
    return { x0, y0, x1, y1 };
}

/** 複製解析度：不小於資料像素，畫面被放大時改依螢幕像素輸出，避免貼上後變成小圖 */
const COPY_UPSCALE_DENSITY = 2;
const COPY_MAX_SIDE = 8192;

function copyOutputSize(canvas) {
    const bitmapW = Math.max(1, canvas.width);
    const bitmapH = Math.max(1, canvas.height);
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return { width: bitmapW, height: bitmapH, rect };
    const density = Math.max(window.devicePixelRatio || 1, COPY_UPSCALE_DENSITY);
    const scaleUp = Math.max((rect.width * density) / bitmapW, (rect.height * density) / bitmapH, 1);
    let width = Math.round(bitmapW * scaleUp);
    let height = Math.round(bitmapH * scaleUp);
    const longest = Math.max(width, height);
    if (scaleUp > 1 && longest > COPY_MAX_SIDE) {
        const fit = COPY_MAX_SIDE / longest;
        width = Math.max(1, Math.round(width * fit));
        height = Math.max(1, Math.round(height * fit));
    }
    return { width, height, rect };
}

/** 把檢視區上的量測標記，依目前縮放與平移對回圖像像素 */
function canvasWithMarks(canvas) {
    const viewer = canvas && canvas.closest ? canvas.closest('.viewer') : null;
    if (!viewer) return canvas;
    const overlays = [...viewer.querySelectorAll('canvas.overlay')].filter((layer) => (
        isPainted(layer) && layer.width > 1 && layer.height > 1
    ));
    const svgs = [...viewer.querySelectorAll('svg.an-line-svg')].filter((svg) => (
        isPainted(svg) && isPainted(svg.parentElement)
    ));
    const shapes = [...viewer.querySelectorAll('.crop-shape')].filter((shape) => (
        isPainted(shape) && isPainted(shape.parentElement)
    ));
    const sized = copyOutputSize(canvas);
    const upscale = sized.width !== canvas.width || sized.height !== canvas.height;
    if (!overlays.length && !svgs.length && !shapes.length && !upscale) return canvas;

    const canvasRect = sized.rect;
    const viewerRect = viewer.getBoundingClientRect();
    if (canvasRect.width < 1 || canvasRect.height < 1 || viewerRect.width < 1) return canvas;

    const scaleX = sized.width / canvasRect.width;
    const scaleY = sized.height / canvasRect.height;
    const imageX = canvasRect.left - viewerRect.left;
    const imageY = canvasRect.top - viewerRect.top;
    const frame = copyFrameCss(
        imageX, imageY, canvasRect.width, canvasRect.height,
        viewerRect.width, viewerRect.height, overlays
    );
    const imgDx = Math.round((imageX - frame.x0) * scaleX);
    const imgDy = Math.round((imageY - frame.y0) * scaleY);
    const outW = Math.max(1, Math.round((frame.x1 - frame.x0) * scaleX));
    const outH = Math.max(1, Math.round((frame.y1 - frame.y0) * scaleY));
    const out = document.createElement('canvas');
    out.width = outW;
    out.height = outH;
    const ctx = out.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    if (imgDx > 0 || imgDy > 0 || outW > sized.width + 1 || outH > sized.height + 1) {
        const bg = getComputedStyle(viewer).backgroundColor;
        ctx.fillStyle = (bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)') ? bg : '#1c1c24';
        ctx.fillRect(0, 0, outW, outH);
    }
    if (upscale) {
        ctx.drawImage(canvas, 0, 0, canvas.width, canvas.height, imgDx, imgDy, sized.width, sized.height);
    } else {
        blitCanvasSharp(canvas, ctx, imgDx, imgDy);
    }
    if (!overlays.length && !svgs.length && !shapes.length) return out;
    ctx.save();
    ctx.setTransform(scaleX, 0, 0, scaleY, imgDx - imageX * scaleX, imgDy - imageY * scaleY);
    overlays.forEach((layer) => {
        ctx.drawImage(layer, 0, 0, layer.width, layer.height, 0, 0, viewerRect.width, viewerRect.height);
    });
    svgs.forEach((svg) => drawSvgMarks(ctx, svg));
    shapes.forEach((shape) => drawCropShapeMark(ctx, shape, viewerRect));
    ctx.restore();
    return out;
}

function svgUserPoint(svg, el, x, y) {
    try {
        const pt = svg.createSVGPoint();
        pt.x = x;
        pt.y = y;
        const from = el.getScreenCTM();
        const to = svg.getScreenCTM();
        if (!from || !to) return { x, y };
        const local = pt.matrixTransform(from).matrixTransform(to.inverse());
        return { x: local.x, y: local.y };
    } catch (_) {
        return { x, y };
    }
}

function applyMarkPaint(ctx, el) {
    const cs = getComputedStyle(el);
    ctx.globalAlpha = parseFloat(cs.opacity);
    if (!(ctx.globalAlpha > 0)) ctx.globalAlpha = 1;
    ctx.strokeStyle = cs.stroke && cs.stroke !== 'none' ? cs.stroke : 'transparent';
    ctx.fillStyle = cs.fill && cs.fill !== 'none' ? cs.fill : 'transparent';
    ctx.lineWidth = parseFloat(cs.strokeWidth) || 1;
    ctx.lineCap = cs.strokeLinecap || 'butt';
    ctx.lineJoin = cs.strokeLinejoin || 'miter';
    if (cs.strokeDasharray && cs.strokeDasharray !== 'none') {
        const dashes = cs.strokeDasharray.split(/[,\s]+/).map(Number).filter((n) => n > 0);
        ctx.setLineDash(dashes);
    } else {
        ctx.setLineDash([]);
    }
    return cs;
}

function drawSvgMarks(ctx, svg) {
    svg.querySelectorAll('line, circle, ellipse, rect, polyline, polygon, path').forEach((el) => {
        if (!isPainted(el) || el.closest('.ov-mark-delete')) return;
        const tag = el.tagName.toLowerCase();
        ctx.save();
        const cs = applyMarkPaint(ctx, el);
        const num = (name) => parseFloat(el.getAttribute(name)) || 0;
        if (tag === 'line') {
            const a = svgUserPoint(svg, el, num('x1'), num('y1'));
            const b = svgUserPoint(svg, el, num('x2'), num('y2'));
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            if (cs.stroke !== 'none') ctx.stroke();
        } else if (tag === 'circle' || tag === 'ellipse') {
            const c = svgUserPoint(svg, el, num('cx'), num('cy'));
            const rx = tag === 'circle' ? num('r') : num('rx');
            const ry = tag === 'circle' ? num('r') : num('ry');
            const edge = svgUserPoint(svg, el, num('cx') + rx, num('cy') + ry);
            ctx.beginPath();
            ctx.ellipse(c.x, c.y, Math.abs(edge.x - c.x) || rx, Math.abs(edge.y - c.y) || ry, 0, 0, Math.PI * 2);
            if (cs.fill !== 'none') ctx.fill();
            if (cs.stroke !== 'none') ctx.stroke();
        } else if (tag === 'rect') {
            const p = svgUserPoint(svg, el, num('x'), num('y'));
            const q = svgUserPoint(svg, el, num('x') + num('width'), num('y') + num('height'));
            const x = Math.min(p.x, q.x);
            const y = Math.min(p.y, q.y);
            const w = Math.abs(q.x - p.x);
            const h = Math.abs(q.y - p.y);
            if (cs.fill !== 'none') ctx.fillRect(x, y, w, h);
            if (cs.stroke !== 'none') ctx.strokeRect(x, y, w, h);
        } else if (tag === 'path' && el.getAttribute('d') && typeof Path2D === 'function') {
            const path = new Path2D(el.getAttribute('d'));
            if (cs.fill !== 'none') ctx.fill(path);
            if (cs.stroke !== 'none') ctx.stroke(path);
        }
        ctx.restore();
    });
}

/** ROI／裁切框：只畫框線與淡填色，不把視窗外的遮罩一起烤進去 */
function drawCropShapeMark(ctx, shape, viewerRect) {
    const rect = shape.getBoundingClientRect();
    const cs = getComputedStyle(shape);
    const x = rect.left - viewerRect.left;
    const y = rect.top - viewerRect.top;
    ctx.save();
    ctx.fillStyle = 'rgba(79, 140, 255, 0.12)';
    ctx.strokeStyle = cs.borderTopColor || '#4f8cff';
    ctx.lineWidth = parseFloat(cs.borderTopWidth) || 1.5;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    if (cs.borderRadius && parseFloat(cs.borderRadius) > rect.width * 0.2) {
        ctx.ellipse(x + rect.width / 2, y + rect.height / 2, rect.width / 2, rect.height / 2, 0, 0, Math.PI * 2);
    } else {
        ctx.rect(x, y, rect.width, rect.height);
    }
    ctx.fill();
    ctx.stroke();
    ctx.restore();
}

function afterNextPaint() {
    return new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(resolve));
    });
}

/** 把目前圖像寫入系統剪貼簿，方便貼到其他軟體 */
async function copyCanvasToClipboard(canvas) {
    if (!navigator.clipboard || typeof ClipboardItem !== 'function') {
        throw new Error('unsupported');
    }
    const blobPromise = rasterCanvasPng(canvas);
    try {
        await navigator.clipboard.write([
            new ClipboardItem({ 'image/png': blobPromise }),
        ]);
    } catch (err) {
        if (err && (err.message === 'blob' || err.message === 'empty')) throw err;
        const blob = await blobPromise;
        await navigator.clipboard.write([
            new ClipboardItem({ 'image/png': blob }),
        ]);
    }
}

/** 複製圖示換成打勾，稍後再回到預設圖示 */
function flashCopyIcon(btn) {
    if (!btn) return;
    const prev = copyIconTimers.get(btn);
    if (prev) clearTimeout(prev);
    btn.classList.remove('is-copied');
    void btn.offsetWidth;
    btn.classList.add('is-copied');
    copyIconTimers.set(btn, setTimeout(() => {
        btn.classList.remove('is-copied');
        copyIconTimers.delete(btn);
    }, 1150));
}

/** 剖面／量測面板或縮放提示打開時，把標籤抬到圖像區的左下角 */
function placeCopyBadge(badge) {
    const host = badge.parentElement;
    if (!host) return;
    const hostRect = host.getBoundingClientRect();
    let bottom = 12;
    host.querySelectorAll('.profile-panel.show, .measure-panel.show, .zoom-hint.show').forEach((panel) => {
        const rect = panel.getBoundingClientRect();
        const cover = hostRect.bottom - rect.top;
        if (cover > 0) bottom = Math.max(bottom, cover + 8);
    });
    badge.style.bottom = bottom + 'px';
}

function copyBadgeLabel(badge) {
    return badge ? badge.querySelector('[data-i18n]') : null;
}

function ensureCopyBadgeSpinner(badge) {
    if (!badge || badge.querySelector('.copy-badge-spin')) return;
    const spin = document.createElement('span');
    spin.className = 'copy-badge-spin';
    spin.setAttribute('aria-hidden', 'true');
    const icon = badge.querySelector('svg');
    if (icon) icon.insertAdjacentElement('afterend', spin);
    else badge.prepend(spin);
}

function clearCopyBadgeTimers(badge) {
    const timers = copyBadgeTimers.get(badge) || {};
    if (timers.hold) clearTimeout(timers.hold);
    if (timers.fade) clearTimeout(timers.fade);
    timers.hold = null;
    timers.fade = null;
    copyBadgeTimers.set(badge, timers);
    return timers;
}

function revealCopyBadge(badge) {
    if (badge.classList.contains('show')) return;
    badge.classList.remove('show');
    void badge.offsetWidth;
    badge.classList.add('show');
}

/** 大圖壓縮時，左下角先顯示「複製中…」 */
function showCopyWorking(badge) {
    if (!badge) return;
    ensureCopyBadgeSpinner(badge);
    const label = copyBadgeLabel(badge);
    if (label) label.textContent = t('copyBadgeWorking');
    badge.classList.add('is-working');
    placeCopyBadge(badge);
    clearCopyBadgeTimers(badge);
    revealCopyBadge(badge);
}

function hideCopyBadge(badge) {
    if (!badge) return;
    clearCopyBadgeTimers(badge);
    badge.classList.remove('show', 'is-working');
    badge.style.bottom = '';
}

/** 圖像左下角顯示「已複製圖像」，停留後慢慢淡出 */
function showCopyBadge(badge) {
    if (!badge) return;
    const label = copyBadgeLabel(badge);
    if (label) label.textContent = t(label.getAttribute('data-i18n') || 'copyBadge');
    badge.classList.remove('is-working');
    placeCopyBadge(badge);
    const timers = clearCopyBadgeTimers(badge);
    revealCopyBadge(badge);
    timers.hold = setTimeout(() => {
        badge.classList.remove('show');
        timers.fade = setTimeout(() => {
            badge.style.bottom = '';
        }, 1800);
    }, 1600);
    copyBadgeTimers.set(badge, timers);
}

function bindCopyImageButton(btn, getCanvas, badge) {
    if (!btn || btn.dataset.copyBound) return;
    btn.dataset.copyBound = '1';
    btn.addEventListener('click', async () => {
        if (btn.disabled || btn.dataset.copying === '1') return;
        const canvas = typeof getCanvas === 'function' ? getCanvas() : null;
        if (!canvas || canvas.width < 1 || canvas.height < 1) {
            showToast(t('toastNoData'), 'error');
            return;
        }
        btn.dataset.copying = '1';
        const large = canvas.width * canvas.height >= COPY_OFFTHREAD_PIXELS;
        if (large) {
            btn.classList.add('is-copying');
            btn.setAttribute('aria-busy', 'true');
            showCopyWorking(badge);
        }
        try {
            if (large) await afterNextPaint();
            await copyCanvasToClipboard(canvas);
            btn.classList.remove('is-copying');
            btn.removeAttribute('aria-busy');
            flashCopyIcon(btn);
            showCopyBadge(badge);
        } catch (err) {
            console.error(err);
            btn.classList.remove('is-copying');
            btn.removeAttribute('aria-busy');
            hideCopyBadge(badge);
            const unsupported = !navigator.clipboard || typeof ClipboardItem !== 'function'
                || (err && err.message === 'unsupported');
            showToast(t(unsupported ? 'copyImageUnsupported' : 'copyImageFailed'), 'error');
        } finally {
            delete btn.dataset.copying;
        }
    });
}

/** 目前滑過的疊圖窗格，Ctrl+C 時優先複製這一側 */
let overlayCopySide = 'a';

function isCopyShortcutBlocked(event) {
    if (event.repeat || event.altKey || event.shiftKey) return true;
    const node = event.target;
    if (node && (node.tagName === 'INPUT' || node.tagName === 'TEXTAREA'
        || node.tagName === 'SELECT' || node.isContentEditable)) return true;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.toString()) return true;
    if (document.querySelector('.info-overlay.show, #calcOverlay.show, #csvUnitOverlay.show')) return true;
    return false;
}

function enabledCopyButton(id) {
    const btn = document.getElementById(id);
    if (!btn || btn.disabled || btn.dataset.copying === '1') return null;
    return btn;
}

/** 依目前頁面決定 Ctrl+C 要按哪一個複製鈕 */
function copyButtonForShortcut() {
    const page = document.querySelector('.page.active');
    const id = page ? page.getAttribute('data-page') : '';
    if (id === 'viewer') return enabledCopyButton('btnCopy');
    if (id === 'editor') return enabledCopyButton('edBtnCopy');
    if (id !== 'analysis') return null;
    const header = document.getElementById('anBtnCopy');
    if (header && header.style.display !== 'none') return enabledCopyButton('anBtnCopy');
    const first = overlayCopySide === 'b' ? 'ovCopyB' : 'ovCopyA';
    const second = overlayCopySide === 'b' ? 'ovCopyA' : 'ovCopyB';
    return enabledCopyButton(first) || enabledCopyButton(second);
}

document.addEventListener('pointerover', (event) => {
    const pane = event.target && event.target.closest && event.target.closest('[data-ov-side]');
    if (!pane) return;
    const side = pane.getAttribute('data-ov-side');
    if (side === 'a' || side === 'b') overlayCopySide = side;
});

/** 滑鼠正在剖面視窗上時，Ctrl+C 複製剖面圖，而不是底下的圖像 */
let hoveredProfileCopyBtn = null;

function profilePanelOf(node) {
    if (!node || !node.closest) return null;
    return node.closest('.profile-panel.show, .ov-profile-panel.show');
}

document.addEventListener('pointerover', (event) => {
    const panel = profilePanelOf(event.target);
    if (!panel) return;
    const btn = panel.querySelector('.profile-copy-btn');
    if (btn) hoveredProfileCopyBtn = btn;
});

document.addEventListener('pointerout', (event) => {
    if (!hoveredProfileCopyBtn) return;
    const panel = hoveredProfileCopyBtn.closest('.profile-panel, .ov-profile-panel');
    if (!panel || !event.target || !panel.contains(event.target)) return;
    const next = event.relatedTarget;
    if (next && panel.contains(next)) return;
    hoveredProfileCopyBtn = null;
});

document.addEventListener('keydown', (event) => {
    if (!(event.ctrlKey || event.metaKey)) return;
    if (event.key !== 'c' && event.key !== 'C') return;
    if (isCopyShortcutBlocked(event)) return;
    const profileBtn = hoveredProfileCopyBtn;
    const profileOpen = profileBtn && profileBtn.offsetParent && !profileBtn.disabled
        && profileBtn.dataset.copying !== '1';
    const btn = profileOpen ? profileBtn : copyButtonForShortcut();
    if (!btn) return;
    event.preventDefault();
    btn.click();
});

bindCopyImageButton(
    document.getElementById('profileCopy'),
    () => document.getElementById('profileCanvas'),
    document.getElementById('profileCopyBadge')
);
bindCopyImageButton(
    document.getElementById('edProfileCopy'),
    () => document.getElementById('edProfileCanvas'),
    document.getElementById('edProfileCopyBadge')
);
bindCopyImageButton(
    document.getElementById('ovProfileCopyA'),
    () => document.getElementById('ovProfileCanvasA'),
    document.getElementById('ovProfileCopyBadgeA')
);
bindCopyImageButton(
    document.getElementById('ovProfileCopyB'),
    () => document.getElementById('ovProfileCanvasB'),
    document.getElementById('ovProfileCopyBadgeB')
);

function getExt(name) {
    const i = name.lastIndexOf('.');
    return i >= 0 ? name.slice(i + 1).toLowerCase() : '';
}

/** 解析檔案為資料集（不更新檢視器 UI，供批次轉檔等用途） */
async function parseFileToDataset(file, onProgress) {
    const ext = getExt(file.name);
    if (!SUPPORTED_EXTS.includes(ext)) {
        throw new Error(t('statusUnsupported', file.name, SUPPORTED_TEXT));
    }
    const result = await readDatasetByExt(ext, file, onProgress);
    const rangeSrc = result.type === 'pcd-scatter' ? result.z : result.data;
    const { vmin, vmax } = rangeSrc.length >= LARGE_PIXEL_THRESHOLD
        ? await computeRangeAsync(rangeSrc)
        : computeRange(rangeSrc);
    return { ...result, vmin, vmax, filename: file.name };
}

async function loadFile(file) {
    if (!file) return;
    const ext = getExt(file.name);
    if (!SUPPORTED_EXTS.includes(ext)) {
        const msg = t('statusUnsupported', file.name, SUPPORTED_TEXT);
        statusEl.textContent = msg;
        showToast(msg, 'error');
        return;
    }

    statusEl.textContent = t('statusReading', file.name);
    setProgress(0);
    setBusy(openLabel, true);
    if (typeof btnSave !== 'undefined' && btnSave) btnSave.disabled = true;
    if (typeof btnCopy !== 'undefined' && btnCopy) btnCopy.disabled = true;

    try {
        currentDataset = await parseFileToDataset(file, setProgress);

        if (typeof clearProfile === 'function') clearProfile();
        resetViewerPointSizeSession({ sync: false });
        resetColorClip(false);
        render(currentDataset, cmapSelect.value, true);
        // 若目前正處於 3D 模式，載入新檔後重建立體點雲
        if (typeof Viewer3D !== 'undefined' && Viewer3D.isActive()) {
            if (!Viewer3D.rebuild()) {
                view3dActive = false;
                document.getElementById('viewer').classList.remove('mode-3d');
                updateViewModeButtons();
            }
        }
        const infoExtra = currentDataset.type === 'pcd-scatter'
            ? { pointCount: currentDataset.pointCount } : null;
        renderInfo(currentDataset.header, currentDataset.width, currentDataset.height, infoExtra);

        if (currentDataset.type === 'pcd-scatter') {
            statusEl.textContent = t('statusLoadedPcd', file.name, currentDataset.pointCount);
        } else {
            statusEl.textContent = t('statusLoaded', file.name, currentDataset.width, currentDataset.height);
        }
        applyPreferredViewMode();
        syncPointSizeControls();
    } catch (err) {
        if (isLoadCancelled(err)) {
            statusEl.textContent = currentDataset
                ? (currentDataset.type === 'pcd-scatter'
                    ? t('statusLoadedPcd', currentDataset.filename, currentDataset.pointCount)
                    : t('statusLoaded', currentDataset.filename, currentDataset.width, currentDataset.height))
                : t('statusIdle');
        } else {
            console.error(err);
            statusEl.textContent = t('statusReadFailed', err.message);
            showToast(t('statusReadFailed', err.message), 'error');
        }
    } finally {
        hideProgress();
        setBusy(openLabel, false);
        if (typeof btnSave !== 'undefined' && btnSave) btnSave.disabled = false;
        if (typeof btnSendMenu !== 'undefined' && btnSendMenu) {
            btnSendMenu.disabled = !currentDataset;
        }
        if (typeof btnClear !== 'undefined' && btnClear) {
            btnClear.disabled = !currentDataset;
        }
        if (typeof btnCopy !== 'undefined' && btnCopy) btnCopy.disabled = !currentDataset;
    }
}

/** 清除檢視器目前載入的資料，回到初始狀態 */
function clearViewerData() {
    if (!currentDataset) return;
    currentDataset = null;

    if (view3dActive) {
        Viewer3D.exit();
        view3dActive = false;
        document.getElementById('viewer').classList.remove('mode-3d');
        updateViewModeButtons();
    }
    if (typeof clearProfile === 'function') clearProfile();
    if (typeof clearMeasureDistance === 'function') clearMeasureDistance();
    if (typeof clearMeasureArea === 'function') clearMeasureArea();

    const canvas = document.getElementById('canvas');
    canvas.style.display = 'none';
    canvas.classList.remove('scatter-view');
    canvas.style.width = '';
    canvas.style.height = '';
    document.getElementById('placeholder').style.display = '';
    document.getElementById('zoomIndicator').classList.remove('show');
    document.getElementById('zoomHint').classList.remove('show');
    if (valueIndicator) valueIndicator.textContent = '';

    const overlay = document.getElementById('overlay');
    if (overlay) {
        const octx = overlay.getContext('2d');
        octx.clearRect(0, 0, overlay.width, overlay.height);
    }

    resetColorClip(false);
    renderColorbar(cmapSelect.value);
    document.getElementById('zMin').textContent = '-';
    document.getElementById('zMax').textContent = '-';
    document.getElementById('infoList').innerHTML = '';
    statusEl.textContent = t('statusIdle');
    fileInput.value = '';

    if (typeof btnSendMenu !== 'undefined' && btnSendMenu) btnSendMenu.disabled = true;
    if (typeof btnClear !== 'undefined' && btnClear) btnClear.disabled = true;
    if (typeof btnCopy !== 'undefined' && btnCopy) btnCopy.disabled = true;
    if (typeof updateModeIndicator === 'function') updateModeIndicator();
    resetViewerPointSizeSession();
    showToast(t('statusCleared'), 'info');
    if (typeof offerCrossLoadAfterClear === 'function') offerCrossLoadAfterClear('viewer');
}

/* 深拷貝資料集以便在檢視器與編輯器之間傳送 */
function cloneDatasetForTransfer(ds) {
    const c = { ...ds };
    delete c.canvasEl;
    if (ds.type === 'pcd-scatter') {
        c.x = ds.x.slice(0); c.y = ds.y.slice(0); c.z = ds.z.slice(0);
        if (ds.bounds) c.bounds = { ...ds.bounds };
    } else if (ds.data) {
        c.data = ds.data.slice(0);
    }
    if (ds.header) c.header = { ...ds.header };
    return c;
}

/**
 * 直接把一個資料集物件載入檢視器（供編輯器／分析頁傳送資料使用）
 * @param {object} ds
 * @param {{ colormap?: string, vmin?: number, vmax?: number }} [opts]
 */
function loadDatasetIntoViewer(ds, opts) {
    if (!ds) return false;
    opts = opts || {};
    if (opts.colormap && [...cmapSelect.options].some((o) => o.value === opts.colormap)) {
        cmapSelect.value = opts.colormap;
        if (typeof syncColormapPicker === 'function') syncColormapPicker(cmapSelect);
    }
    const rangeSrc = ds.type === 'pcd-scatter' ? ds.z : ds.data;
    let vmin, vmax;
    if (Number.isFinite(opts.vmin) && Number.isFinite(opts.vmax) && opts.vmin < opts.vmax) {
        vmin = opts.vmin;
        vmax = opts.vmax;
    } else {
        ({ vmin, vmax } = computeRange(rangeSrc));
    }
    currentDataset = { ...ds, vmin, vmax };
    if (typeof clearProfile === 'function') clearProfile();
    resetViewerPointSizeSession({ sync: false });
    resetColorClip(false);
    render(currentDataset, cmapSelect.value, true);
    if (typeof Viewer3D !== 'undefined' && Viewer3D.isActive()) {
        if (!Viewer3D.rebuild()) {
            view3dActive = false;
            document.getElementById('viewer').classList.remove('mode-3d');
            updateViewModeButtons();
        }
    }
    const infoExtra = ds.type === 'pcd-scatter' ? { pointCount: ds.pointCount } : null;
    renderInfo(ds.header, ds.width, ds.height, infoExtra);
    if (ds.type === 'pcd-scatter') statusEl.textContent = t('statusLoadedPcd', ds.filename, ds.pointCount);
    else statusEl.textContent = t('statusLoaded', ds.filename, ds.width, ds.height);
    applyPreferredViewMode();
    syncPointSizeControls();
    if (typeof btnSendMenu !== 'undefined' && btnSendMenu) btnSendMenu.disabled = false;
    if (typeof btnClear !== 'undefined' && btnClear) btnClear.disabled = false;
    if (typeof btnCopy !== 'undefined' && btnCopy) btnCopy.disabled = false;
    return true;
}

let datasetTransferInProgress = false;

function buildPreviewSendMenuItems(opts) {
    const { file, entry, ds, onBeforeAction } = opts;
    const wrap = (fn) => () => {
        if (onBeforeAction) onBeforeAction();
        fn();
    };
    return [
        {
            label: t('batchEditPreviewSendToViewer'),
            action: wrap(() => transferDatasetToViewer({ file, entry, ds })),
        },
        {
            label: t('batchEditPreviewSendToEditor'),
            action: wrap(() => transferDatasetToEditor({ file, entry, ds })),
        },
        {
            label: t('batchEditPreviewSendToAnalysis'),
            action: wrap(() => transferDatasetToAnalysis({ file, entry, ds })),
        },
        {
            label: t('batchEditPreviewSendToOverlayA'),
            action: wrap(() => transferDatasetToOverlayAnalysis('a', { file, entry, ds })),
        },
        {
            label: t('batchEditPreviewSendToOverlayB'),
            action: wrap(() => transferDatasetToOverlayAnalysis('b', { file, entry, ds })),
        },
    ];
}

/**
 * 非同步載入大型資料集到檢視器，分塊繪製以避免卡住 UI
 * @param {object} ds
 * @param {(p:number)=>void} [onProgress]
 * @param {{ colormap?: string, vmin?: number, vmax?: number }} [opts]
 */
async function loadDatasetIntoViewerAsync(ds, onProgress, opts) {
    if (!ds) return false;
    opts = opts || {};
    if (opts.colormap && [...cmapSelect.options].some((o) => o.value === opts.colormap)) {
        cmapSelect.value = opts.colormap;
        if (typeof syncColormapPicker === 'function') syncColormapPicker(cmapSelect);
    }
    const rangeSrc = ds.type === 'pcd-scatter' ? ds.z : ds.data;
    let vmin, vmax;
    if (Number.isFinite(opts.vmin) && Number.isFinite(opts.vmax) && opts.vmin < opts.vmax) {
        vmin = opts.vmin;
        vmax = opts.vmax;
    } else {
        ({ vmin, vmax } = rangeSrc.length >= LARGE_PIXEL_THRESHOLD
            ? await computeRangeAsync(rangeSrc)
            : computeRange(rangeSrc));
    }
    currentDataset = { ...ds, vmin, vmax };
    if (typeof clearProfile === 'function') clearProfile();
    resetViewerPointSizeSession({ sync: false });
    resetColorClip(false);

    const canvas = document.getElementById('canvas');
    if (ds.type === 'pcd-scatter') {
        canvas.classList.add('scatter-view');
        renderPcdScatter(currentDataset, cmapSelect.value);
        if (onProgress) onProgress(1);
    } else {
        canvas.classList.remove('scatter-view');
        canvas.style.width = '';
        canvas.style.height = '';
        await renderPixelsAsync(currentDataset, cmapSelect.value, onProgress);
    }

    canvas.style.display = 'block';
    document.getElementById('placeholder').style.display = 'none';
    document.getElementById('zoomIndicator').classList.add('show');
    document.getElementById('zoomHint').classList.add('show');
    fitImageToViewer();
    applyTransform();
    renderColorbar(cmapSelect.value);
    document.getElementById('zMin').textContent = currentDataset.vmin.toFixed(4);
    document.getElementById('zMax').textContent = currentDataset.vmax.toFixed(4);
    syncColorbarHandles();
    if (typeof updateModeIndicator === 'function') updateModeIndicator();

    if (typeof Viewer3D !== 'undefined' && Viewer3D.isActive()) {
        if (!Viewer3D.rebuild()) {
            view3dActive = false;
            document.getElementById('viewer').classList.remove('mode-3d');
            updateViewModeButtons();
        }
    }
    const infoExtra = ds.type === 'pcd-scatter' ? { pointCount: ds.pointCount } : null;
    renderInfo(ds.header, ds.width, ds.height, infoExtra);
    if (ds.type === 'pcd-scatter') statusEl.textContent = t('statusLoadedPcd', ds.filename, ds.pointCount);
    else statusEl.textContent = t('statusLoaded', ds.filename, ds.width, ds.height);
    applyPreferredViewMode();
    syncPointSizeControls();
    if (typeof btnSendMenu !== 'undefined' && btnSendMenu) btnSendMenu.disabled = false;
    if (typeof btnClear !== 'undefined' && btnClear) btnClear.disabled = false;
    if (typeof btnCopy !== 'undefined' && btnCopy) btnCopy.disabled = false;
    return true;
}

/**
 * 非同步傳送資料到點雲檢視：先切換頁面並顯示進度，再分塊解析／繪製大型檔案。
 * @param {{ file?: File, entry?: object, ds?: object, colormap?: string, vmin?: number, vmax?: number }} opts
 */
async function transferDatasetToViewer(opts = {}) {
    if (datasetTransferInProgress) return false;
    const { file, entry, ds, colormap, vmin, vmax } = opts;
    const filename = ds?.filename || file?.name || '';
    if (!ds && !file) {
        showToast(t('sendNoData'), 'info');
        return false;
    }

    datasetTransferInProgress = true;

    if (typeof switchPage === 'function') switchPage('viewer');
    statusEl.textContent = t('statusSendingToViewer', filename);
    setProgress(0);
    await yieldToMain();

    const loadOpts = {};
    if (colormap) loadOpts.colormap = colormap;
    if (Number.isFinite(vmin) && Number.isFinite(vmax)) {
        loadOpts.vmin = vmin;
        loadOpts.vmax = vmax;
    }

    try {
        let dataset = ds;
        if (!dataset) {
            statusEl.textContent = t('statusReading', filename);
            dataset = await parseFileToDataset(file, (p) => setProgress(p * 0.65));
            if (entry) entry.previewDs = dataset;
        }
        await yieldToMain();

        statusEl.textContent = t('statusRenderingViewer', filename);
        setProgress(0.7);
        await yieldToMain();

        if (isLargeDataset(dataset)) {
            await loadDatasetIntoViewerAsync(dataset, (p) => setProgress(0.7 + p * 0.3), loadOpts);
        } else {
            loadDatasetIntoViewer(dataset, loadOpts);
            setProgress(1);
        }
        showToast(t('sentToViewer'), 'info');
        return true;
    } catch (err) {
        if (isLoadCancelled(err)) {
            statusEl.textContent = t('statusLoadCancelled');
            return false;
        }
        console.error(err);
        statusEl.textContent = t('statusReadFailed', err.message);
        showToast(t('statusReadFailed', err.message), 'error');
        return false;
    } finally {
        datasetTransferInProgress = false;
        hideProgress();
    }
}

/**
 * 非同步傳送資料到點雲編輯：先切換頁面並顯示進度，再分塊解析／繪製大型檔案。
 * @param {{ file?: File, entry?: object, ds?: object }} opts
 */
async function transferDatasetToEditor(opts = {}) {
    if (datasetTransferInProgress) return false;
    if (typeof editorView === 'undefined' || !editorView.loadDataset) return false;

    const { file, entry, ds } = opts;
    const filename = ds?.filename || file?.name || '';
    if (!ds && !file) {
        showToast(t('sendNoData'), 'info');
        return false;
    }

    const edProgress = document.getElementById('edProgress');
    const edProgressBar = document.getElementById('edProgressBar');
    const edStatus = document.getElementById('edStatus');
    const setEdProgress = (p) => {
        if (edProgress) edProgress.classList.add('show');
        if (edProgressBar) edProgressBar.style.width = (p * 100).toFixed(1) + '%';
    };
    const hideEdProgress = () => {
        setTimeout(() => { if (edProgress) edProgress.classList.remove('show'); }, 300);
    };

    datasetTransferInProgress = true;

    if (typeof switchPage === 'function') switchPage('editor');
    if (edStatus) edStatus.textContent = t('statusSendingToEditor', filename);
    setEdProgress(0);
    await yieldToMain();

    const cmap = document.getElementById('edColormap')?.value || 'jet';

    try {
        let dataset = ds;
        if (!dataset) {
            if (edStatus) edStatus.textContent = t('statusReading', filename);
            dataset = await parseFileToDataset(file, (p) => setEdProgress(p * 0.65));
            if (entry) entry.previewDs = dataset;
        }
        await yieldToMain();

        if (edStatus) edStatus.textContent = t('statusRenderingEditor', filename);
        setEdProgress(0.7);
        await yieldToMain();

        if (isLargeDataset(dataset) && typeof editorView.loadDatasetAsync === 'function') {
            await editorView.loadDatasetAsync(dataset, { colormap: cmap }, (p) => setEdProgress(0.7 + p * 0.3));
        } else {
            editorView.loadDataset(dataset, { colormap: cmap });
            setEdProgress(1);
        }
        showToast(t('sentToEditor'), 'info');
        return true;
    } catch (err) {
        if (isLoadCancelled(err)) {
            if (edStatus) edStatus.textContent = t('statusLoadCancelled');
            return false;
        }
        console.error(err);
        if (edStatus) edStatus.textContent = t('statusReadFailed', err.message);
        showToast(t('statusReadFailed', err.message), 'error');
        return false;
    } finally {
        datasetTransferInProgress = false;
        hideEdProgress();
    }
}

fileInput.addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    await loadFile(file);
    fileInput.value = '';
});


/* ---------- 拖放支援 ---------- */

// 以計數器避免子元素 dragenter/dragleave 反覆觸發
let dragDepth = 0;

function dragHasFiles(e) {
    if (!e.dataTransfer) return false;
    const types = e.dataTransfer.types;
    if (!types) return false;
    for (let i = 0; i < types.length; i++) {
        if (types[i] === 'Files') return true;
    }
    return false;
}

// dragenter 時檢查第一個 item 的副檔名（若有提供）以切換樣式
function checkDragSupported(e) {
    if (!e.dataTransfer || !e.dataTransfer.items) return true;
    for (let i = 0; i < e.dataTransfer.items.length; i++) {
        const item = e.dataTransfer.items[i];
        if (item.kind !== 'file') continue;
        // 瀏覽器通常不提供檔名，只能看 MIME type。
        // 多數情況 .bcrf / .asc 的 MIME 為空，所以一律先視為可接收，由 drop 時再判斷。
        return true;
    }
    return true;
}

viewerEl.addEventListener('dragenter', (e) => {
    if (!dragHasFiles(e)) return;
    e.preventDefault();
    dragDepth++;
    const supported = checkDragSupported(e);
    viewerEl.classList.remove('drag-reject', 'drag-over');
    viewerEl.classList.add(supported ? 'drag-over' : 'drag-reject');
    dropIcon.innerHTML = supported ? '&#x2B07;' : '&#x2715;';
    dropText.textContent = supported ? t('dropSupported') : t('dropReject');
});

viewerEl.addEventListener('dragover', (e) => {
    if (!dragHasFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
});

viewerEl.addEventListener('dragleave', (e) => {
    if (!dragHasFiles(e)) return;
    dragDepth--;
    if (dragDepth <= 0) {
        dragDepth = 0;
        viewerEl.classList.remove('drag-over', 'drag-reject');
    }
});

viewerEl.addEventListener('drop', async (e) => {
    if (!dragHasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    viewerEl.classList.remove('drag-over', 'drag-reject');

    const files = e.dataTransfer && e.dataTransfer.files;
    if (!files || files.length === 0) return;

    if (files.length > 1) {
        showToast(t('toastMultiFile'), 'info');
    }

    const file = files[0];
    const ext = getExt(file.name);
    if (!SUPPORTED_EXTS.includes(ext)) {
        const msg = t('statusUnsupported', file.name, SUPPORTED_TEXT);
        statusEl.textContent = msg;
        showToast(msg, 'error');
        return;
    }
    await loadFile(file);
});

// 避免瀏覽器在其他位置接住檔案後直接開啟，導致離開應用
['dragover', 'drop'].forEach(evt => {
    window.addEventListener(evt, (e) => {
        if (dragHasFiles(e)) e.preventDefault();
    });
});

cmapSelect.addEventListener('change', () => {
    setUserPref('colormap', cmapSelect.value);
    renderColorbar(cmapSelect.value);
    // 切換色彩時保留目前的縮放與平移狀態
    if (currentDataset) render(currentDataset, cmapSelect.value, false);
    if (typeof Viewer3D !== 'undefined' && Viewer3D.isActive()) Viewer3D.refreshColors();
});

const saveFormatSelect = document.getElementById('saveFormat');
if (saveFormatSelect) {
    saveFormatSelect.addEventListener('change', () => {
        setUserPref('saveFormat', saveFormatSelect.value);
    });
}

/** 載入資料後，若使用者偏好 3D 則自動切換 */
function applyPreferredViewMode() {
    if (getUserPref('viewMode') !== '3d' || !currentDataset || view3dActive) return;
    setViewMode('3d');
}
const btnSave = document.getElementById('btnSave');
const btnCopy = document.getElementById('btnCopy');
const btnClear = document.getElementById('btnClear');
const btnSendMenu = document.getElementById('btnSendMenu');
const btnSendToEditor = document.getElementById('btnSendToEditor');
const btnSendToAnalysis = document.getElementById('btnSendToAnalysis');
const btnSendToOverlayA = document.getElementById('btnSendToOverlayA');
const btnSendToOverlayB = document.getElementById('btnSendToOverlayB');
const viewerSendWrap = document.getElementById('viewerSendWrap');

/** 綁定工具列「傳送」下拉選單 */
function bindSendDropdown(wrap, trigger, items) {
    if (!wrap || !trigger) return;
    const menu = wrap.querySelector('.send-menu');
    const setOpen = (open) => {
        wrap.classList.toggle('open', open);
        trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
        if (menu) {
            if (open) menu.removeAttribute('hidden');
            else menu.setAttribute('hidden', '');
        }
    };
    const close = () => setOpen(false);
    trigger.addEventListener('click', (e) => {
        e.stopPropagation();
        if (trigger.disabled) return;
        setOpen(!wrap.classList.contains('open'));
    });
    items.forEach(({ el: btn, action }) => {
        if (!btn) return;
        btn.addEventListener('click', () => {
            if (btn.disabled) return;
            close();
            action();
        });
    });
    document.addEventListener('click', (e) => {
        if (!wrap.classList.contains('open')) return;
        if (!wrap.contains(e.target)) close();
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && wrap.classList.contains('open')) close();
    });
}

function sendToEditor() {
    if (!currentDataset) { showToast(t('sendNoData'), 'info'); return; }
    if (typeof editorView === 'undefined' || !editorView.loadDataset) return;
    const clone = cloneDatasetForTransfer(currentDataset);
    const cmap = cmapSelect.value;
    if (typeof switchPage === 'function') switchPage('editor');
    requestAnimationFrame(() => {
        if (editorView.loadDataset(clone, { colormap: cmap })) {
            showToast(t('sentToEditor'), 'info');
        }
    });
}

function sendToAnalysis() {
    if (!currentDataset) { showToast(t('sendNoData'), 'info'); return; }
    if (typeof transferDatasetToAnalysis !== 'function') return;
    const clone = cloneDatasetForTransfer(currentDataset);
    transferDatasetToAnalysis({ ds: clone });
}

function sendToOverlay(side) {
    if (!currentDataset) { showToast(t('sendNoData'), 'info'); return; }
    if (typeof transferDatasetToOverlayAnalysis !== 'function') return;
    const clone = cloneDatasetForTransfer(currentDataset);
    transferDatasetToOverlayAnalysis(side, { ds: clone });
}

bindSendDropdown(viewerSendWrap, btnSendMenu, [
    { el: btnSendToEditor, action: sendToEditor },
    { el: btnSendToAnalysis, action: sendToAnalysis },
    { el: btnSendToOverlayA, action: () => sendToOverlay('a') },
    { el: btnSendToOverlayB, action: () => sendToOverlay('b') },
]);

const supportsSavePicker = (typeof window.showSaveFilePicker === 'function');

// 支援原生「另存新檔」視窗時，格式直接在視窗裡選，工具列不需重複的格式選單；
// 不支援的瀏覽器 (Firefox / Safari) 則保留它作為格式選擇的 fallback。
if (supportsSavePicker) {
    const saveFormatItem = document.getElementById('saveFormatItem');
    if (saveFormatItem) saveFormatItem.style.display = 'none';
}

/** 實際產生檔案並更新 UI（工具列按鈕與圖片右鍵選單共用） */
async function saveViewerDataset(dataset, extra) {
    extra = extra || {};
    if (!dataset) {
        showToast(t('toastNoData'), 'error');
        return;
    }
    const range = effectiveColorRange(extra.colorDataset || dataset);
    let began = false;
    try {
        const result = await commitDatasetSave(dataset, {
            preferred: saveFormatSelect ? saveFormatSelect.value : 'bcrf',
            onProgress: setProgress,
            nameSuffix: extra.nameSuffix || '',
            visual: {
                liveCanvas: document.getElementById('canvas'),
                cmap: cmapSelect.value,
                cmin: extra.cmin != null ? extra.cmin : range.cmin,
                crange: extra.crange != null ? extra.crange : range.crange,
                viewCrop: !!extra.viewCrop,
                bitmapCanvas: extra.bitmapCanvas || null,
                bitmapViewport: extra.bitmapViewport || null,
            },
            onBegin(fullName) {
                began = true;
                btnSave.disabled = true;
                setBusy(btnSave, true);
                btnSave.title = t('btnSaving');
                btnSave.setAttribute('aria-label', t('btnSaving'));
                setProgress(0);
                statusEl.textContent = t('statusSaving', fullName);
            },
        });
        if (!result || result.cancelled) return;
        if (result.rejected) {
            showToast(t('savePcdScatter'), 'info');
            return;
        }
        statusEl.textContent = t('statusSaved', result.fullName);
        showToast(t('toastSaved', result.fullName), 'info');
    } catch (err) {
        console.error(err);
        statusEl.textContent = t('statusSaveFailed', err.message);
        showToast(t('statusSaveFailed', err.message), 'error');
    } finally {
        hideProgress();
        if (began) {
            btnSave.disabled = false;
            setBusy(btnSave, false);
            btnSave.title = t('btnSave');
            btnSave.setAttribute('aria-label', t('btnSave'));
        }
    }
}

function saveViewerFromMenu(kind) {
    if (!currentDataset) {
        showToast(t('toastNoData'), 'error');
        return;
    }
    const range = effectiveColorRange(currentDataset);
    let target = currentDataset;
    const extra = { cmin: range.cmin, crange: range.crange, colorDataset: currentDataset };
    if (kind === 'view') {
        const canvas = document.getElementById('canvas');
        const cropped = cropDatasetToVisible(
            currentDataset,
            canvas,
            viewerEl,
            isPcdScatterDataset(currentDataset) ? scatterView : null,
        );
        if (!cropped) {
            showToast(t('imgSaveViewEmpty'), 'error');
            return;
        }
        target = cropped;
        extra.nameSuffix = '_view';
        extra.viewCrop = cropped !== currentDataset;
    }
    saveViewerDataset(target, extra);
}

btnSave.addEventListener('click', () => saveViewerFromMenu('full'));

bindCopyImageButton(
    btnCopy,
    () => (typeof view3dActive !== 'undefined' && view3dActive)
        ? document.getElementById('canvas3d')
        : document.getElementById('canvas'),
    document.getElementById('viewerCopyBadge')
);

if (btnClear) btnClear.addEventListener('click', clearViewerData);

const IMAGE_CTX_SKIP = 'button, a, input, select, textarea, label, .profile-panel, .measure-panel, .viewer-cursor-toolbar, .hist-panel, .point-size-adjust, .seg-level-profile, .seg-level-profile-wrap, .seg-level-cbar, .seg-level-pane-head, .seg-level-tune';

function isViewerImageContextTarget(event, root) {
    const node = event.target;
    if (!(node instanceof Element) || !root || !root.contains(node)) return false;
    if (node.closest(IMAGE_CTX_SKIP)) return false;
    if (node.closest('.seg-level-compare')) return false;
    return true;
}

let imageSaveMenuAction = null;

function closeImageSaveMenu() {
    const menu = document.getElementById('imageSaveMenu');
    if (!menu || menu.hidden) return;
    menu.hidden = true;
    imageSaveMenuAction = null;
}

function openImageSaveMenu(x, y, action) {
    const menu = document.getElementById('imageSaveMenu');
    if (!menu) return;
    imageSaveMenuAction = action;
    menu.hidden = false;
    const margin = 8;
    let left = x + 2;
    let top = y + 2;
    menu.style.left = left + 'px';
    menu.style.top = top + 'px';
    const rect = menu.getBoundingClientRect();
    if (left + rect.width > window.innerWidth - margin) left = window.innerWidth - rect.width - margin;
    if (top + rect.height > window.innerHeight - margin) top = window.innerHeight - rect.height - margin;
    menu.style.left = Math.max(margin, left) + 'px';
    menu.style.top = Math.max(margin, top) + 'px';
}

function bindImageSaveMenu() {
    const menu = document.getElementById('imageSaveMenu');
    if (!menu || menu.dataset.bound) return;
    menu.dataset.bound = '1';
    menu.addEventListener('contextmenu', (e) => e.preventDefault());
    menu.addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-save]');
        if (!btn || !menu.contains(btn)) return;
        const kind = btn.getAttribute('data-save');
        const action = imageSaveMenuAction;
        closeImageSaveMenu();
        if (action) action(kind);
    });
    document.addEventListener('pointerdown', (e) => {
        if (menu.hidden || menu.contains(e.target)) return;
        closeImageSaveMenu();
    }, true);
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') closeImageSaveMenu();
    });
    window.addEventListener('wheel', () => closeImageSaveMenu(), { capture: true, passive: true });
}

bindImageSaveMenu();

viewerEl.addEventListener('contextmenu', (e) => {
    if (!currentDataset || view3dActive) return;
    if (!isViewerImageContextTarget(e, viewerEl)) return;
    e.preventDefault();
    openImageSaveMenu(e.clientX, e.clientY, saveViewerFromMenu);
});

window.addEventListener('resize', () => {
    if (typeof Viewer3D !== 'undefined' && Viewer3D.isActive()) Viewer3D.onResize();
    if (!currentDataset) return;
    if (isPcdScatterDataset(currentDataset)) {
        const { w, h } = getScatterViewerSize();
        scatterView.screenW = w;
        scatterView.screenH = h;
        requestScatterRedraw();
    } else {
        fitImageToViewer();
    }
    if (typeof drawProfileOverlay === 'function') drawProfileOverlay();
    if (typeof profileState !== 'undefined' && profileState.data) renderProfileChart();
});

/* 視窗／版面變化時更新散布畫布（筆電高 DPI、側欄縮放等） */
if (typeof ResizeObserver !== 'undefined') {
    const scatterViewerObs = new ResizeObserver(() => {
        if (typeof Viewer3D !== 'undefined' && Viewer3D.isActive()) Viewer3D.onResize();
        if (!isPcdScatterDataset(currentDataset)) return;
        const { w, h } = getScatterViewerSize();
        if (w === scatterView.screenW && h === scatterView.screenH) return;
        scatterView.screenW = w;
        scatterView.screenH = h;
        requestScatterRedraw();
    });
    scatterViewerObs.observe(document.getElementById('viewer'));
}


/* ---------- 滑鼠滾輪縮放 / 拖曳平移 / 雙擊還原 ---------- */

viewerEl.addEventListener('wheel', (e) => {
    if (view3dActive) return;   // 3D 模式由 canvas3d 自行處理
    if (!currentDataset) return;
    e.preventDefault();

    const rect = viewerEl.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;

    let dy = e.deltaY;
    if (e.deltaMode === 1) dy *= 16;
    else if (e.deltaMode === 2) dy *= viewerEl.clientHeight;

    const zoomFactor = Math.pow(1.0015, -dy);

    if (isPcdScatterDataset(currentDataset)) {
        scatterZoomAt(mx, my, zoomFactor);
        requestScatterRedraw();
        return;
    }

    let newScale = view.scale * zoomFactor;
    if (newScale < view.minScale) newScale = view.minScale;
    if (newScale > view.maxScale) newScale = view.maxScale;

    const k = newScale / view.scale;
    view.tx = mx - (mx - view.tx) * k;
    view.ty = my - (my - view.ty) * k;
    view.scale = newScale;

    applyTransform();
}, { passive: false });

const canvasEl = document.getElementById('canvas');
let panning = false;
let panStart = null;

/** 剖面 / 距離 / 區域模式：左鍵量測，中鍵拖曳平移 */
function isOverlayMeasureMode() {
    return cursorMode === 'profile' || cursorMode === 'measure' || cursorMode === 'area';
}

/** 數值模式與量測模式：左鍵另有用途，中鍵拖曳平移 */
function canMiddlePan() {
    return cursorMode === 'inspect' || isOverlayMeasureMode();
}

function startCanvasPan(e) {
    panning = true;
    panStart = {
        x: e.clientX,
        y: e.clientY,
        tx: view.tx,
        ty: view.ty,
        centerX: scatterView.centerX,
        centerY: scatterView.centerY,
    };
    canvasEl.classList.add('grabbing');
    try { canvasEl.setPointerCapture && canvasEl.setPointerCapture(e.pointerId); } catch (_) {}
    e.preventDefault();
}

canvasEl.addEventListener('mousedown', (e) => {
    if (!currentDataset || view3dActive) return;
    if (consumeViewerMarkDelete(e)) return;
    const leftPan = e.button === 0 && cursorMode === 'pan';
    const middlePan = e.button === 1 && canMiddlePan();
    if (!leftPan && !middlePan) return;
    startCanvasPan(e);
});

canvasEl.addEventListener('auxclick', (e) => {
    if (e.button === 1 && canMiddlePan()) e.preventDefault();
});

window.addEventListener('mousemove', (e) => {
    if (!panning) return;
    const dx = e.clientX - panStart.x;
    const dy = e.clientY - panStart.y;
    if (isPcdScatterDataset(currentDataset)) {
        scatterView.centerX = panStart.centerX - dx * scatterView.worldPerPx;
        scatterView.centerY = panStart.centerY + dy * scatterView.worldPerPx;
        requestScatterRedraw();
        return;
    }
    view.tx = panStart.tx + dx;
    view.ty = panStart.ty + dy;
    applyTransform();
});

window.addEventListener('mouseup', () => {
    if (!panning) return;
    panning = false;
    canvasEl.classList.remove('grabbing');
});


/* ---------- 數值顯示模式 ---------- */

/** 將數值格式化為簡潔可讀字串 */
function formatValue(v) {
    if (!Number.isFinite(v)) return String(v); // NaN / Infinity
    const a = Math.abs(v);
    if (a !== 0 && (a < 0.001 || a >= 1e6)) return v.toExponential(4);
    return (Math.round(v * 10000) / 10000).toString();
}

/** 依滑鼠位置更新數值顯示器 */
function updateValueIndicator(clientX, clientY) {
    if (!currentDataset || cursorMode !== 'inspect') {
        valueIndicator.classList.remove('show');
        return;
    }
    const viewerRect = viewerEl.getBoundingClientRect();
    const mx = clientX - viewerRect.left;
    const my = clientY - viewerRect.top;

    // 檢查鼠標是否在 viewer 範圍內
    if (mx < 0 || my < 0 || mx > viewerRect.width || my > viewerRect.height) {
        valueIndicator.classList.remove('show');
        return;
    }

    if (currentDataset.type === 'pcd-scatter') {
        const idx = findNearestPcdPoint(currentDataset, mx, my);
        if (idx == null) {
            valueIndicator.classList.remove('show');
            return;
        }
        valueIndicator.innerHTML =
            `<div><span class="k">${t('valueWorldPos')}:</span>(${formatValue(currentDataset.x[idx])}, ${formatValue(currentDataset.y[idx])})</div>` +
            `<div><span class="k">${t('valueLabel')} (z):</span>${formatValue(currentDataset.z[idx])}</div>`;
    } else {
        const px = Math.floor((mx - view.tx) / view.scale);
        const py = Math.floor((my - view.ty) / view.scale);
        const { width, height } = currentDataset;
        if (px < 0 || py < 0 || px >= width || py >= height) {
            valueIndicator.classList.remove('show');
            return;
        }
        const v = currentDataset.data[py * width + px];
        valueIndicator.innerHTML =
            `<div><span class="k">${t('valuePos')}:</span>(${px}, ${py})</div>` +
            `<div><span class="k">${t('valueLabel')}:</span>${formatValue(v)}</div>`;
    }

    // 顯示位置：跟隨鼠標 (相對於 viewer)，但避免溢出邊界
    valueIndicator.classList.add('show');
    const pad = 14;
    const iw = valueIndicator.offsetWidth;
    const ih = valueIndicator.offsetHeight;
    let left = mx + pad;
    let top  = my + pad;
    if (left + iw > viewerRect.width - 4)  left = mx - iw - pad;
    if (top  + ih > viewerRect.height - 4) top  = my - ih - pad;
    if (left < 4) left = 4;
    if (top  < 4) top  = 4;
    valueIndicator.style.left = left + 'px';
    valueIndicator.style.top  = top + 'px';
}

// 在 viewer 內移動時更新數值 (包含 canvas、placeholder 空白處等)
viewerEl.addEventListener('mousemove', (e) => {
    if (view3dActive) return;
    if (cursorMode !== 'inspect') return;
    updateValueIndicator(e.clientX, e.clientY);
});

viewerEl.addEventListener('mouseleave', () => {
    valueIndicator.classList.remove('show');
});


/* ---------- 剖面 (profile) 模式 ---------- */

const overlayEl     = document.getElementById('overlay');
const profilePanel  = document.getElementById('profilePanel');
const profileCanvas = document.getElementById('profileCanvas');
const profileTip    = document.getElementById('profileTip');
const profileMeta   = document.getElementById('profileMeta');
const profileClearBtn = document.getElementById('profileClear');
const profileBandWrap = document.getElementById('profileBandWrap');
const profileBandInput = document.getElementById('profileBand');
const profileChartStyleWrap = document.getElementById('profileChartStyleWrap');
const profileMeasureBtn = document.getElementById('profileMeasureBtn');
const profileMeasureClearBtn = document.getElementById('profileMeasureClearBtn');

let profileChartStyle = getUserPref('profileChartStyle');
if (profileChartStyle !== 'line' && profileChartStyle !== 'dots') profileChartStyle = 'line';

function syncProfileChartStyleUI() {
    if (!profileChartStyleWrap) return;
    profileChartStyleWrap.querySelectorAll('button[data-profile-chart]').forEach(btn => {
        btn.classList.toggle('active', btn.getAttribute('data-profile-chart') === profileChartStyle);
    });
}
syncProfileChartStyleUI();

if (profileChartStyleWrap) {
    profileChartStyleWrap.addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-profile-chart]');
        if (!btn) return;
        const style = btn.getAttribute('data-profile-chart');
        if (style !== 'line' && style !== 'dots' || style === profileChartStyle) return;
        profileChartStyle = style;
        setUserPref('profileChartStyle', style);
        syncProfileChartStyleUI();
        renderProfileChart();
    });
}

/** 剖面狀態
 *  space : 'image' → line 以影像像素座標記錄；'world' → 以點雲世界座標記錄
 *  line  : { x0,y0,x1,y1 } 端點（隨縮放/平移保持貼合）
 *  data  : 取樣結果
 *          影像： { dist, vals, vmin, vmax, distPx, N, anyValid, scatter:false }
 *          點雲： { dist, vals, wx, wy, vmin, vmax, distPx, N, anyValid, scatter:true, halfW }
 *  halfW : 點雲緩衝帶半寬（世界單位）
 *  geom  : 圖表繪製幾何，供 hover 換算
 */
/** 長度單位循環：cm → mm → um → nm */
const LENGTH_UNIT_CYCLE = ['cm', 'mm', 'um', 'nm'];
const LENGTH_UNIT_TO_M = { m: 1, cm: 1e-2, mm: 1e-3, um: 1e-6, nm: 1e-9 };

function normalizeLengthUnit(u) {
    return String(u || '').trim().toLowerCase().replace(/µ/g, 'u').replace(/[\[\]]/g, '');
}

function lengthUnitToMeters(u) {
    const key = normalizeLengthUnit(u);
    return Object.prototype.hasOwnProperty.call(LENGTH_UNIT_TO_M, key) ? LENGTH_UNIT_TO_M[key] : null;
}

/** 長度數值換算；無法換算時回傳 null */
function convertLengthValue(value, fromUnit, toUnit) {
    if (!Number.isFinite(value)) return null;
    const a = lengthUnitToMeters(fromUnit);
    const b = lengthUnitToMeters(toUnit);
    if (a == null || !(b > 0)) return null;
    return value * (a / b);
}

function cycleLengthUnit(current) {
    const u = normalizeLengthUnit(current);
    const i = LENGTH_UNIT_CYCLE.indexOf(u);
    if (i < 0) return 'mm';
    return LENGTH_UNIT_CYCLE[(i + 1) % LENGTH_UNIT_CYCLE.length];
}

function setProfileDistDisplayUnit(unit) {
    const u = normalizeLengthUnit(unit);
    if (!LENGTH_UNIT_CYCLE.includes(u)) return;
    profileState.distDisplayUnit = u;
    setUserPref('profileDistUnit', u);
}

const profileState = {
    drawing: false,
    editMode: null,   // 'ep0' | 'ep1' | 'move'
    editStart: null,  // { pt, line } 編輯起始狀態
    space: 'image',
    line: null,
    data: null,
    geom: null,
    hoverIndex: null,
    halfW: 0,
    measureMode: false,
    measureSets: [],  // 已完成組：[{ pts: [i0, i1] }, ...]
    measurePts: [],   // 目前編輯中的一組（0～1 個索引；滿 2 點即提交）
    measureDrag: null, // { setIndex: number|'draft', ptIndex: 0|1, moved: boolean }
    hoverMeasure: null, // { key: number|'draft', part: 'body'|'delete' }
    lineHover: null, // 'body' | 'delete' | null（影像上的剖面線）
    distDisplayUnit: (() => {
        const u = normalizeLengthUnit(getUserPref('profileDistUnit'));
        return LENGTH_UNIT_CYCLE.includes(u) ? u : '';
    })(),
    yView: null, // { vmin, vmax } | null；null＝自動用資料值域
};

/** 解析剖面距離顯示單位（偏好優先，否則原生單位） */
/** 繪製別的檢視（例如點雲編輯）時，暫時改用該資料集的單位與剖線 */
let profilePaintFmt = null;

function resolveProfileDistDisplayUnit(nativeUnit) {
    const native = normalizeLengthUnit(nativeUnit);
    const prefSrc = (profilePaintFmt && profilePaintFmt.distDisplayUnit != null)
        ? profilePaintFmt.distDisplayUnit
        : (profileState.distDisplayUnit || getUserPref('profileDistUnit') || '');
    const pref = normalizeLengthUnit(prefSrc);
    if (pref && lengthUnitToMeters(pref) != null) return pref;
    return native;
}

const PROFILE_HIT_RADIUS = 10;
const PROFILE_CHART_PICK_RADIUS = 22;
const PROFILE_MEASURE_MAX_SETS = 5;
const PROFILE_MEASURE_SET_STYLES = [
    { colors: ['#ff6b6b', '#51cf66'], dist: '#ffd24a', step: '#ff7b72', fill: 'rgba(255,210,74,0.12)' },
    { colors: ['#74c0fc', '#b197fc'], dist: '#66d9e8', step: '#da77f2', fill: 'rgba(102,217,232,0.12)' },
    { colors: ['#ffa94d', '#69db7c'], dist: '#ffc078', step: '#ff8787', fill: 'rgba(255,169,77,0.12)' },
    { colors: ['#ff8787', '#63e6be'], dist: '#ffe066', step: '#f783ac', fill: 'rgba(255,224,102,0.12)' },
    { colors: ['#a9e34b', '#4dabf7'], dist: '#c0eb75', step: '#748ffc', fill: 'rgba(169,227,75,0.12)' },
];
const PROFILE_MEASURE_COLORS = PROFILE_MEASURE_SET_STYLES[0].colors;
const PROFILE_MEASURE_DIST_COLOR = PROFILE_MEASURE_SET_STYLES[0].dist;
const PROFILE_MEASURE_STEP_COLOR = PROFILE_MEASURE_SET_STYLES[0].step;
const PROFILE_MEASURE_FILL = PROFILE_MEASURE_SET_STYLES[0].fill;

function profileMeasureSetStyle(setIndex) {
    return PROFILE_MEASURE_SET_STYLES[((setIndex % PROFILE_MEASURE_SET_STYLES.length) + PROFILE_MEASURE_SET_STYLES.length) % PROFILE_MEASURE_SET_STYLES.length];
}

function profileMeasureHasAny() {
    return profileState.measureSets.length > 0 || profileState.measurePts.length > 0;
}

function syncProfileMeasureUI() {
    if (profileMeasureBtn) {
        profileMeasureBtn.classList.toggle('active', profileState.measureMode);
        const atMax = profileState.measureSets.length >= PROFILE_MEASURE_MAX_SETS;
        profileMeasureBtn.disabled = !profileState.measureMode && atMax;
    }
    if (profileMeasureClearBtn) {
        const has = profileMeasureHasAny();
        profileMeasureClearBtn.disabled = !has;
        profileMeasureClearBtn.classList.toggle('has-measures', has);
    }
    const plot = profileCanvas && profileCanvas.parentElement;
    if (plot) plot.classList.toggle('measure-mode', profileState.measureMode);
}

/** 僅清除草稿點（保留已完成組） */
function clearProfileMeasureDraft() {
    profileState.measurePts = [];
    profileState.hoverIndex = null;
    profileState.measureDrag = null;
    profileState.hoverMeasure = null;
}

function clearProfileMeasurePts() {
    profileState.measureSets = [];
    profileState.measurePts = [];
    profileState.measureMode = false;
    profileState.hoverIndex = null;
    profileState.measureDrag = null;
    profileState.hoverMeasure = null;
}

function setProfileMeasureMode(on) {
    if (on) {
        if (profileState.measureSets.length >= PROFILE_MEASURE_MAX_SETS) {
            showToast(t('profileMeasureMaxSets', PROFILE_MEASURE_MAX_SETS), 'info');
            return false;
        }
        profileState.measureMode = true;
        clearProfileMeasureDraft();
    } else {
        profileState.measureMode = false;
        clearProfileMeasureDraft();
    }
    return true;
}

function toggleProfileMeasureMode() {
    if (profileState.measureMode) {
        setProfileMeasureMode(false);
    } else {
        setProfileMeasureMode(true);
    }
    profileTip.classList.remove('show');
    syncProfileMeasureUI();
    renderProfileChart();
    drawProfileOverlay();
}

function clearProfileMeasuresOnly() {
    clearProfileMeasurePts();
    profileTip.classList.remove('show');
    syncProfileMeasureUI();
    renderProfileChart();
    drawProfileOverlay();
}

/** 目前測量點是否已佔用此資料索引（含已完成組與草稿） */
function profileMeasureIndexTaken(idx, state) {
    const stt = state || profileState;
    if (stt.measurePts.includes(idx)) return true;
    for (const set of stt.measureSets) {
        if (set.pts.includes(idx)) return true;
    }
    return false;
}

/** 主視圖／圖表用的全部測量端點（含草稿） */
function profileMeasureAllEndpoints() {
    const out = [];
    for (let s = 0; s < profileState.measureSets.length; s++) {
        const style = profileMeasureSetStyle(s);
        const pts = profileState.measureSets[s].pts;
        for (let k = 0; k < pts.length; k++) {
            out.push({ i: pts[k], color: style.colors[k % style.colors.length], setIndex: s });
        }
    }
    const draftStyle = profileMeasureSetStyle(profileState.measureSets.length);
    for (let k = 0; k < profileState.measurePts.length; k++) {
        out.push({
            i: profileState.measurePts[k],
            color: draftStyle.colors[k % draftStyle.colors.length],
            setIndex: profileState.measureSets.length,
        });
    }
    return out;
}

const PROFILE_MEASURE_HANDLE_R = 10;

/** 剖面圖上最近有效資料點（不限拾取半徑，供拖曳用） */
function profileChartNearestIndex(mx, my, state) {
    const stt = state || profileState;
    const d = stt.data, g = stt.geom;
    if (!d || !g || d.N === 0) return null;
    let bestIdx = -1, bestDist2 = Infinity;
    for (let i = 0; i < d.N; i++) {
        const p = profileChartPointPx(d, g, i);
        if (!p) continue;
        const dx = mx - p.px, dy = my - p.py;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestDist2) { bestDist2 = d2; bestIdx = i; }
    }
    return bestIdx >= 0 ? bestIdx : null;
}

/**
 * 命中測量圓點：{ setKey: number|'draft', ptIndex, px, py }
 * setKey 為 measureSets 索引，或草稿 'draft'
 */
function profileMeasureHitHandle(mx, my, state) {
    const stt = state || profileState;
    const d = stt.data, g = stt.geom;
    if (!d || !g) return null;
    const r2 = PROFILE_MEASURE_HANDLE_R * PROFILE_MEASURE_HANDLE_R;
    let best = null, bestD2 = Infinity;

    const consider = (setKey, pts) => {
        if (!pts) return;
        for (let k = 0; k < pts.length; k++) {
            const p = profileChartPointPx(d, g, pts[k]);
            if (!p) continue;
            const d2 = (mx - p.px) * (mx - p.px) + (my - p.py) * (my - p.py);
            if (d2 <= r2 && d2 < bestD2) {
                bestD2 = d2;
                best = { setKey, ptIndex: k, px: p.px, py: p.py };
            }
        }
    };

    for (let s = 0; s < stt.measureSets.length; s++) {
        consider(s, stt.measureSets[s].pts);
    }
    consider('draft', stt.measurePts);
    return best;
}

function profileMeasureGetPts(setKey, state) {
    const stt = state || profileState;
    if (setKey === 'draft') return stt.measurePts;
    const set = stt.measureSets[setKey];
    return set ? set.pts : null;
}

function profileMeasureSetEndpoint(setKey, ptIndex, idx, state) {
    const pts = profileMeasureGetPts(setKey, state);
    if (!pts || ptIndex < 0 || ptIndex >= pts.length) return false;
    if (pts[ptIndex] === idx) return false;
    pts[ptIndex] = idx;
    return true;
}

let profileMeasureSuppressClick = false;

if (profileMeta) {
    profileMeta.addEventListener('click', (e) => {
        const btn = e.target.closest('.profile-unit-toggle');
        if (!btn || !profileMeta.contains(btn)) return;
        e.preventDefault();
        const d = profileState.data;
        const native = profileMeasureNativeDistUnit(d);
        const cur = resolveProfileDistDisplayUnit(native) || native || 'mm';
        setProfileDistDisplayUnit(cycleLengthUnit(cur));
        renderProfileChart();
    });
}

if (profileMeasureBtn) {
    profileMeasureBtn.addEventListener('click', () => {
        toggleProfileMeasureMode();
    });
}
if (profileMeasureClearBtn) {
    profileMeasureClearBtn.addEventListener('click', () => {
        if (!profileMeasureHasAny()) return;
        clearProfileMeasuresOnly();
    });
}
syncProfileMeasureUI();

/** 在已排序(遞增)的 dist 陣列中找最接近 target 的索引 */
function nearestDistIndex(dist, target) {
    const n = dist.length;
    if (n === 0) return 0;
    if (target <= dist[0]) return 0;
    if (target >= dist[n - 1]) return n - 1;
    let lo = 0, hi = n - 1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (dist[mid] < target) lo = mid + 1; else hi = mid - 1;
    }
    const a = hi < 0 ? 0 : hi;
    const b = lo >= n ? n - 1 : lo;
    return (target - dist[a] <= dist[b] - target) ? a : b;
}

/** 影像像素座標 → viewer CSS 座標 */
function imgToViewerPx(px, py) {
    return { x: px * view.scale + view.tx, y: py * view.scale + view.ty };
}
/** viewer CSS 座標 → 影像像素座標 */
function viewerToImgPx(mx, my) {
    return { x: (mx - view.tx) / view.scale, y: (my - view.ty) / view.scale };
}
/** 限制座標於影像範圍內 */
function clampToImage(p) {
    if (!currentDataset) return p;
    const w = currentDataset.width, h = currentDataset.height;
    return {
        x: Math.max(0, Math.min(w - 1, p.x)),
        y: Math.max(0, Math.min(h - 1, p.y)),
    };
}

/** 偵測滑鼠是否落在剖面線的端點或線段上（螢幕座標） */
function profileHitTest(clientX, clientY) {
    const rect = viewerEl.getBoundingClientRect();
    return profileHitAt(clientX - rect.left, clientY - rect.top);
}

function profileHitAt(mx, my) {
    const L = profileState.line;
    if (!L) return null;
    const a = profilePtToScreen(L.x0, L.y0);
    const b = profilePtToScreen(L.x1, L.y1);
    const r = PROFILE_HIT_RADIUS;
    if (Math.hypot(mx - a.x, my - a.y) <= r) return 'ep0';
    if (Math.hypot(mx - b.x, my - b.y) <= r) return 'ep1';
    const dx = b.x - a.x, dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    if (len2 > 0) {
        let t = ((mx - a.x) * dx + (my - a.y) * dy) / len2;
        if (t < 0) t = 0; else if (t > 1) t = 1;
        if (Math.hypot(mx - (a.x + t * dx), my - (a.y + t * dy)) <= r) return 'move';
    }
    return null;
}

function profileLineDecor(width, height) {
    const L = profileState.line;
    if (!L || !profileState.data) return null;
    const a = profilePtToScreen(L.x0, L.y0);
    const b = profilePtToScreen(L.x1, L.y1);
    const anchor = markRightmostAnchor([
        { x: a.x, y: a.y, clearance: 12 },
        { x: b.x, y: b.y, clearance: 12 },
    ]);
    return markAttachDeleteButton(anchor.x, anchor.y, anchor.clearance, width, height);
}

function profileLinePointer(mx, my) {
    if (!profileState.line || !profileState.data || profileState.drawing || profileState.editMode) return null;
    const rect = viewerEl.getBoundingClientRect();
    const decor = profileLineDecor(rect.width, rect.height);
    if (!decor) return null;
    if (markPointInBox(mx, my, decor.button, 3)) return 'delete';
    if (markPointInBox(mx, my, decor.bridge, 0)) return 'body';
    if (profileHitAt(mx, my)) return 'body';
    return null;
}

/** 影像模式下將剖面線端點限制在影像範圍內 */
function clampProfileLine(L) {
    const p0 = clampToImage({ x: L.x0, y: L.y0 });
    const p1 = clampToImage({ x: L.x1, y: L.y1 });
    return { x0: p0.x, y0: p0.y, x1: p1.x, y1: p1.y };
}

/** 線端點座標 → viewer CSS 座標（依目前 space 換算） */
function profilePtToScreen(px, py) {
    if (profileState.space === 'world') {
        const s = scatterWorldToScreen(px, py);
        return { x: s.sx, y: s.sy };
    }
    return imgToViewerPx(px, py);
}

/* 是否在圖上標記 Max / Min 數值點 */
let showMinMax = !!getUserPref('showMinMax');

/**
 * 找出資料集中 Max / Min 數值的位置（影像像素或世界座標），結果快取在 dataset 上。
 * 計算機套用後 vmin/vmax 會改變，藉此自動失效重算。
 */
function getMinMaxPoints(dataset) {
    if (!dataset) return null;
    const cache = dataset._minMaxPts;
    if (cache && cache.vmin === dataset.vmin && cache.vmax === dataset.vmax) return cache;

    let minIdx = -1, maxIdx = -1, mn = Infinity, mx = -Infinity;

    if (dataset.type === 'pcd-scatter') {
        const z = dataset.z;
        if (!z) return null;
        for (let i = 0; i < z.length; i++) {
            const v = z[i];
            if (!Number.isFinite(v)) continue;
            if (v < mn) { mn = v; minIdx = i; }
            if (v > mx) { mx = v; maxIdx = i; }
        }
        if (minIdx < 0 || maxIdx < 0) return null;
        const res = {
            vmin: dataset.vmin, vmax: dataset.vmax,
            min: { space: 'world', wx: dataset.x[minIdx], wy: dataset.y[minIdx], value: mn },
            max: { space: 'world', wx: dataset.x[maxIdx], wy: dataset.y[maxIdx], value: mx },
        };
        dataset._minMaxPts = res;
        return res;
    }

    const data = dataset.data;
    if (!data) return null;
    for (let i = 0; i < data.length; i++) {
        const v = data[i];
        if (!Number.isFinite(v)) continue;
        if (v < mn) { mn = v; minIdx = i; }
        if (v > mx) { mx = v; maxIdx = i; }
    }
    if (minIdx < 0 || maxIdx < 0) return null;
    const w = dataset.width;
    const res = {
        vmin: dataset.vmin, vmax: dataset.vmax,
        // +0.5 對準像素中心
        min: { space: 'image', px: (minIdx % w) + 0.5, py: Math.floor(minIdx / w) + 0.5, value: mn },
        max: { space: 'image', px: (maxIdx % w) + 0.5, py: Math.floor(maxIdx / w) + 0.5, value: mx },
    };
    dataset._minMaxPts = res;
    return res;
}

/** 將資料點座標換算為 viewer CSS 座標 */
function minMaxPtToScreen(p) {
    if (p.space === 'world') {
        const s = scatterWorldToScreen(p.wx, p.wy);
        return { x: s.sx, y: s.sy };
    }
    return imgToViewerPx(p.px, p.py);
}

/** 畫單一標記（圓點 + 十字 + 數值標籤），標籤會避免超出畫面 */
function drawMinMaxMarker(ctx, p, label, value, color, cssW, cssH) {
    const x = p.x, y = p.y;

    ctx.save();
    // 十字線
    ctx.beginPath();
    ctx.moveTo(x - 11, y); ctx.lineTo(x + 11, y);
    ctx.moveTo(x, y - 11); ctx.lineTo(x, y + 11);
    ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(0,0,0,0.6)'; ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x - 11, y); ctx.lineTo(x + 11, y);
    ctx.moveTo(x, y - 11); ctx.lineTo(x, y + 11);
    ctx.lineWidth = 1.5; ctx.strokeStyle = color; ctx.stroke();
    // 圓點
    ctx.beginPath(); ctx.arc(x, y, 5, 0, Math.PI * 2);
    ctx.fillStyle = color; ctx.fill();
    ctx.lineWidth = 1.5; ctx.strokeStyle = '#fff'; ctx.stroke();

    // 數值標籤
    const text = `${label}: ${value.toFixed(4)}`;
    ctx.font = '12px Consolas, monospace';
    const pad = 5, boxH = 18;
    const boxW = ctx.measureText(text).width + pad * 2 + 3;
    let bx = x + 12, by = y - boxH - 8;
    if (by < 2) by = y + 12;
    if (bx + boxW > cssW - 2) bx = x - 12 - boxW;
    if (bx < 2) bx = 2;
    if (by + boxH > cssH - 2) by = cssH - 2 - boxH;

    ctx.fillStyle = 'rgba(0,0,0,0.72)';
    ctx.fillRect(bx, by, boxW, boxH);
    ctx.fillStyle = color;
    ctx.fillRect(bx, by, 3, boxH);
    ctx.fillStyle = '#fff';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillText(text, bx + pad + 3, by + boxH / 2 + 0.5);
    ctx.restore();
}

/** 在疊加層上繪製 Max / Min 數值點標記 */
function drawMinMaxMarkers(ctx, cssW, cssH) {
    const pts = getMinMaxPoints(currentDataset);
    if (!pts) return;
    drawMinMaxMarker(ctx, minMaxPtToScreen(pts.max), 'Max', pts.max.value, '#ff5a5a', cssW, cssH);
    drawMinMaxMarker(ctx, minMaxPtToScreen(pts.min), 'Min', pts.min.value, '#4fa3ff', cssW, cssH);
}

/** 在疊加層上重畫剖面線（端點、線段、緩衝帶、hover 標記） */
function drawProfileOverlay() {
    if (!overlayEl) return;
    const ctx = overlayEl.getContext('2d');
    const rect = viewerEl.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const bw = Math.max(1, Math.round(rect.width * dpr));
    const bh = Math.max(1, Math.round(rect.height * dpr));
    if (overlayEl.width !== bw) overlayEl.width = bw;
    if (overlayEl.height !== bh) overlayEl.height = bh;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);

    const hasMarkers = showMinMax && currentDataset;
    const hasProfile = profileState.line && currentDataset;
    const ms = typeof measureState !== 'undefined' ? measureState : null;
    const hasMeasureDist = ms && ms.distLine && currentDataset;
    const hasMeasureArea = ms && ms.areaRect && currentDataset
        && (ms.areaDrawing || ms.areaEditMode || ms.areaStats);

    if (!hasMarkers && !hasProfile && !hasMeasureDist && !hasMeasureArea) {
        overlayEl.classList.remove('show');
        return;
    }
    overlayEl.classList.add('show');

    // Max / Min 數值點標記（與剖面線同層繪製，永遠跟隨縮放/平移）
    if (hasMarkers) drawMinMaxMarkers(ctx, rect.width, rect.height);

    if (hasMeasureArea) drawMeasureAreaOverlay(ctx);
    if (hasMeasureDist) drawMeasureDistOverlay(ctx);

    if (!hasProfile) return;

    const L = profileState.line;
    const a = profilePtToScreen(L.x0, L.y0);
    const b = profilePtToScreen(L.x1, L.y1);

    // 點雲：先畫緩衝帶（半透明走廊）
    if (profileState.space === 'world' && profileState.halfW > 0) {
        const dx = L.x1 - L.x0, dy = L.y1 - L.y0;
        const len = Math.hypot(dx, dy);
        if (len > 0) {
            const nx = -dy / len, ny = dx / len; // 單位法向量（世界座標）
            const hw = profileState.halfW;
            const c0 = profilePtToScreen(L.x0 + nx * hw, L.y0 + ny * hw);
            const c1 = profilePtToScreen(L.x1 + nx * hw, L.y1 + ny * hw);
            const c2 = profilePtToScreen(L.x1 - nx * hw, L.y1 - ny * hw);
            const c3 = profilePtToScreen(L.x0 - nx * hw, L.y0 - ny * hw);
            ctx.beginPath();
            ctx.moveTo(c0.x, c0.y); ctx.lineTo(c1.x, c1.y);
            ctx.lineTo(c2.x, c2.y); ctx.lineTo(c3.x, c3.y); ctx.closePath();
            ctx.fillStyle = 'rgba(79,140,255,0.15)';
            ctx.fill();
            ctx.setLineDash([5, 4]);
            ctx.strokeStyle = 'rgba(79,140,255,0.7)'; ctx.lineWidth = 1;
            ctx.stroke();
            ctx.setLineDash([]);
        }
    }

    // 線段：先描黑底再描藍線，確保各種背景下都清晰
    ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
    ctx.strokeStyle = 'rgba(0,0,0,0.6)'; ctx.lineWidth = 4; ctx.stroke();
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
    ctx.strokeStyle = '#4f8cff'; ctx.lineWidth = 2; ctx.stroke();

    // 端點
    for (const p of [a, b]) {
        ctx.beginPath(); ctx.arc(p.x, p.y, 4, 0, Math.PI * 2);
        ctx.fillStyle = '#4f8cff'; ctx.fill();
        ctx.lineWidth = 1.5; ctx.strokeStyle = '#fff'; ctx.stroke();
    }

    // hover 標記（與圖表連動；測量模式改由 measurePts 顯示）
    const d = profileState.data;
    if (!profileState.measureMode && profileState.hoverIndex != null && d && d.N > 0) {
        const i = profileState.hoverIndex;
        let hx, hy;
        if (d.scatter) {
            hx = d.wx[i]; hy = d.wy[i];
        } else {
            const tt = d.N > 1 ? i / (d.N - 1) : 0;
            hx = L.x0 + (L.x1 - L.x0) * tt;
            hy = L.y0 + (L.y1 - L.y0) * tt;
        }
        const hp = profilePtToScreen(hx, hy);
        ctx.beginPath(); ctx.arc(hp.x, hp.y, 5, 0, Math.PI * 2);
        ctx.fillStyle = '#ffd24a'; ctx.fill();
        ctx.lineWidth = 1.5; ctx.strokeStyle = '#000'; ctx.stroke();
    }

    // 剖面圖測量點（連動主視圖標記；含多組與草稿）
    if (d) {
        const ends = profileMeasureAllEndpoints();
        for (const ep of ends) {
            const i = ep.i;
            let hx, hy;
            if (d.scatter) {
                hx = d.wx[i]; hy = d.wy[i];
            } else {
                const tt = d.N > 1 ? i / (d.N - 1) : 0;
                hx = L.x0 + (L.x1 - L.x0) * tt;
                hy = L.y0 + (L.y1 - L.y0) * tt;
            }
            const hp = profilePtToScreen(hx, hy);
            ctx.beginPath(); ctx.arc(hp.x, hp.y, 5, 0, Math.PI * 2);
            ctx.fillStyle = ep.color; ctx.fill();
            ctx.lineWidth = 1.5; ctx.strokeStyle = '#fff'; ctx.stroke();
        }
    }

    // 測量模式：預覽下一個選點
    if (profileState.measureMode && profileState.hoverIndex != null && d && d.N > 0
        && !profileMeasureIndexTaken(profileState.hoverIndex)) {
        const i = profileState.hoverIndex;
        let hx, hy;
        if (d.scatter) {
            hx = d.wx[i]; hy = d.wy[i];
        } else {
            const tt = d.N > 1 ? i / (d.N - 1) : 0;
            hx = L.x0 + (L.x1 - L.x0) * tt;
            hy = L.y0 + (L.y1 - L.y0) * tt;
        }
        const hp = profilePtToScreen(hx, hy);
        ctx.beginPath(); ctx.arc(hp.x, hp.y, 5, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255,210,74,0.55)'; ctx.fill();
        ctx.lineWidth = 1.5; ctx.strokeStyle = '#ffd24a'; ctx.stroke();
    }

    if (profileState.lineHover && profileState.data && !profileState.drawing && !profileState.editMode) {
        const decor = profileLineDecor(rect.width, rect.height);
        if (decor) drawMarkDeleteButton(ctx, decor.button, profileState.lineHover === 'delete');
    }
    if (ms && ms.distHover && ms.distLine && !ms.distDrawing && !ms.distEditMode) {
        const decor = measureDistDecor(ctx);
        if (decor) drawMarkDeleteButton(ctx, decor.button, ms.distHover === 'delete');
    }
}

/** 沿線段取樣影像數值（最近鄰），回傳剖面資料 */
function sampleProfile(line, dataset) {
    const ds = dataset || currentDataset;
    const { width, height, data } = ds;
    const dx = line.x1 - line.x0, dy = line.y1 - line.y0;
    const distPx = Math.hypot(dx, dy);
    const N = Math.max(2, Math.ceil(distPx));
    const dist = new Float32Array(N);
    const vals = new Float32Array(N);
    let vmin = Infinity, vmax = -Infinity, anyValid = false;

    for (let i = 0; i < N; i++) {
        const tt = N > 1 ? i / (N - 1) : 0;
        const fx = line.x0 + dx * tt;
        const fy = line.y0 + dy * tt;
        const px = Math.round(fx), py = Math.round(fy);
        let v = NaN;
        if (px >= 0 && py >= 0 && px < width && py < height) {
            v = data[py * width + px];
        }
        dist[i] = distPx * tt;
        vals[i] = v;
        if (Number.isFinite(v)) {
            anyValid = true;
            if (v < vmin) vmin = v;
            if (v > vmax) vmax = v;
        }
    }
    if (!anyValid) { vmin = 0; vmax = 1; }
    else if (vmin === vmax) { vmin -= 0.5; vmax += 0.5; }
    return { dist, vals, vmin, vmax, distPx, N, anyValid, scatter: false };
}

/** 點雲剖面：緩衝帶投影
 *  把落在「線段 ± halfW」走廊內的點，投影到線上，
 *  以沿線距離為 X、z 值為 Y。
 */
function sampleProfileScatter(line, halfW, dataset) {
    const ds = dataset || currentDataset;
    const { x, y, z } = ds;
    const n = z.length;
    const dx = line.x1 - line.x0, dy = line.y1 - line.y0;
    const len = Math.hypot(dx, dy);
    const ux = len > 0 ? dx / len : 0;
    const uy = len > 0 ? dy / len : 0;

    const items = [];
    let vmin = Infinity, vmax = -Infinity;
    for (let i = 0; i < n; i++) {
        const rx = x[i] - line.x0, ry = y[i] - line.y0;
        const tproj = rx * ux + ry * uy;          // 沿線投影距離
        if (tproj < 0 || tproj > len) continue;
        const perp = rx * (-uy) + ry * ux;        // 垂直距離（帶符號）
        if (perp < -halfW || perp > halfW) continue;
        const v = z[i];
        items.push({ d: tproj, v, wx: x[i], wy: y[i] });
        if (Number.isFinite(v)) { if (v < vmin) vmin = v; if (v > vmax) vmax = v; }
    }
    items.sort((p, q) => p.d - q.d);

    const N = items.length;
    const dist = new Float32Array(N);
    const vals = new Float32Array(N);
    const wx = new Float32Array(N);
    const wy = new Float32Array(N);
    for (let i = 0; i < N; i++) {
        dist[i] = items[i].d; vals[i] = items[i].v;
        wx[i] = items[i].wx; wy[i] = items[i].wy;
    }
    const anyValid = N > 0 && Number.isFinite(vmin);
    if (!anyValid) { vmin = 0; vmax = 1; }
    else if (vmin === vmax) { vmin -= 0.5; vmax += 0.5; }
    return { dist, vals, wx, wy, vmin, vmax, distPx: len, N, anyValid, scatter: true, halfW };
}

/** Y 軸可放大到資料值域的最小比例、縮小到資料值域的最大倍數 */
const PROFILE_Y_ZOOM_IN_MIN = 0.02;
const PROFILE_Y_ZOOM_OUT_MAX = 100;

/** 剖面圖 Y 軸顯示範圍（可滾輪縮放；允許超出資料 min/max） */
function profileChartYRange(d, state) {
    const stt = state || profileState;
    const fullMin = d.vmin;
    const fullMax = d.vmax;
    const fullSpan = Math.max((fullMax - fullMin) || 1, 1e-12);
    const yv = stt.yView;
    if (!yv || !Number.isFinite(yv.vmin) || !Number.isFinite(yv.vmax) || !(yv.vmax > yv.vmin)) {
        return { vmin: fullMin, vmax: fullMax, fullMin, fullMax, fullSpan, zoomed: false };
    }
    return {
        vmin: yv.vmin,
        vmax: yv.vmax,
        fullMin,
        fullMax,
        fullSpan,
        zoomed: true,
    };
}

/** 是否在剖面圖左側 Y 軸刻度區 */
function isProfileYAxisHit(mx, my, g) {
    if (!g) return false;
    return mx >= 0 && mx < g.padL
        && my >= g.padT && my <= g.padT + g.plotH;
}

/** 以游標 Y 位置為焦點縮放剖面 Y 軸範圍（可超出資料極值） */
function zoomProfileYAt(d, g, my, factor, state) {
    const stt = state || profileState;
    const yr = profileChartYRange(d, stt);
    const t = Math.min(1, Math.max(0, (my - g.padT) / Math.max(1, g.plotH)));
    const focusVal = yr.vmax - t * (yr.vmax - yr.vmin);
    let span = (yr.vmax - yr.vmin) * factor;
    const minSpan = Math.max(yr.fullSpan * PROFILE_Y_ZOOM_IN_MIN, 1e-12);
    const maxSpan = yr.fullSpan * PROFILE_Y_ZOOM_OUT_MAX;
    if (span < minSpan) span = minSpan;
    if (span > maxSpan) span = maxSpan;
    const vmax = focusVal + t * span;
    const vmin = vmax - span;
    stt.yView = { vmin, vmax };
}

function resetProfileYView() {
    profileState.yView = null;
}

/** 剖面圖座標：資料索引 → 繪圖區像素座標 */
function profileChartPointPx(d, g, i) {
    const v = d.vals[i];
    if (!Number.isFinite(v)) return null;
    const distPx = d.distPx || 1;
    const vmin = (g && Number.isFinite(g.vmin)) ? g.vmin : d.vmin;
    const vmax = (g && Number.isFinite(g.vmax)) ? g.vmax : d.vmax;
    const range = (vmax - vmin) || 1;
    return {
        px: g.padL + (d.dist[i] / distPx) * g.plotW,
        py: g.padT + (1 - (v - vmin) / range) * g.plotH,
    };
}

/** 在剖面圖上依滑鼠位置選取最近的資料點 */
function profileChartPickIndex(mx, my, state) {
    const stt = state || profileState;
    const d = stt.data, g = stt.geom;
    if (!d || !g || d.N === 0) return null;
    let bestIdx = -1, bestDist2 = Infinity;
    const r2 = PROFILE_CHART_PICK_RADIUS * PROFILE_CHART_PICK_RADIUS;
    for (let i = 0; i < d.N; i++) {
        const p = profileChartPointPx(d, g, i);
        if (!p) continue;
        const dx = mx - p.px, dy = my - p.py;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestDist2) { bestDist2 = d2; bestIdx = i; }
    }
    return bestDist2 <= r2 ? bestIdx : null;
}

/** 由兩個資料索引計算剖面測量結果 */
function profileMeasureResultFromPts(pts, d) {
    if (!d || !pts || pts.length < 2) return null;
    const i0 = pts[0], i1 = pts[1];
    if (!Number.isFinite(d.vals[i0]) || !Number.isFinite(d.vals[i1])) return null;
    return {
        i0, i1,
        dist: Math.abs(d.dist[i1] - d.dist[i0]),
        step: Math.abs(d.vals[i1] - d.vals[i0]),
    };
}

/** 剖面圖目前草稿測量結果（未滿兩點則 null） */
function profileMeasureResult() {
    return profileMeasureResultFromPts(profileState.measurePts, profileState.data);
}

/** 所有已完成測量組的結果 */
function profileMeasureCompletedResults(d, state) {
    const stt = state || profileState;
    const out = [];
    if (!d) return out;
    for (let s = 0; s < stt.measureSets.length; s++) {
        const mr = profileMeasureResultFromPts(stt.measureSets[s].pts, d);
        if (mr) out.push({ ...mr, setIndex: s, setNum: s + 1 });
    }
    return out;
}

function headerUnit(key, dataset) {
    const ds = dataset || (profilePaintFmt && profilePaintFmt.dataset) || currentDataset;
    if (!ds || !ds.header) return '';
    const h = ds.header;
    const hyphen = key.replace('unit', '-unit');
    const raw = h[key] ?? h[hyphen] ?? '';
    return String(raw).replace(/[\[\]]/g, '').trim();
}

/** 影像剖面：沿剖線每像素對應的實體距離（與 RoughnessAnalysis.extractProfile 一致） */
function profileImagePhysPerPx() {
    const ds = (profilePaintFmt && profilePaintFmt.dataset) || currentDataset;
    const line = (profilePaintFmt && profilePaintFmt.line) || profileState.line;
    if (!ds || isPcdScatterDataset(ds)) return null;
    if (!line) return null;
    const { width, height } = ds;
    const hdr = ds.header || {};
    let dx, dy;
    if (typeof RoughnessAnalysis !== 'undefined' && RoughnessAnalysis.pixelSpacing) {
        const sp = RoughnessAnalysis.pixelSpacing(ds);
        dx = sp.dx; dy = sp.dy;
    } else {
        let xl = parseFloat(hdr.xlength ?? hdr['x-length'] ?? 0);
        let yl = parseFloat(hdr.ylength ?? hdr['y-length'] ?? 0);
        if (!Number.isFinite(xl) || xl <= 0) xl = width;
        if (!Number.isFinite(yl) || yl <= 0) yl = height;
        dx = xl / Math.max(1, width - 1);
        dy = yl / Math.max(1, height - 1);
    }
    const ldx = line.x1 - line.x0, ldy = line.y1 - line.y0;
    const lenPx = Math.hypot(ldx, ldy);
    if (!(lenPx > 0) || !Number.isFinite(dx) || !Number.isFinite(dy)) return null;
    const perPx = Math.hypot((ldx / lenPx) * dx, (ldy / lenPx) * dy);
    const unit = headerUnit('xunit') || headerUnit('yunit') || '';
    if (!(perPx > 0) || !unit) return null;
    return { perPx, unit };
}

/** 剖面測量原生距離單位（檔案 header） */
function profileMeasureNativeDistUnit(d) {
    if (d && d.scatter) return normalizeLengthUnit(headerUnit('xunit'));
    const phys = profileImagePhysPerPx();
    return phys ? normalizeLengthUnit(phys.unit) : '';
}

/** 剖面測量：距離單位（影像取 header xunit；點雲取 xunit／全域單位） */
function profileMeasureDistUnit(d) {
    const native = profileMeasureNativeDistUnit(d);
    if (native && lengthUnitToMeters(native) != null) {
        return resolveProfileDistDisplayUnit(native) || native;
    }
    if (d && d.scatter) return native || t('measureUnitWorld');
    return native || t('measureUnitPx');
}

/** 剖面測量：階高單位（取 header zunit） */
function profileMeasureStepUnit() {
    return headerUnit('zunit') || headerUnit('z-unit') || '';
}

/**
 * 剖面測量距離顯示資訊
 * @returns {{valueText:string, unit:string, unitClickable:boolean, pxText:string|null}}
 */
function profileMeasureDistInfo(mr, d) {
    if (d && d.scatter) {
        const native = normalizeLengthUnit(headerUnit('xunit'));
        const canConvert = !!(native && lengthUnitToMeters(native) != null);
        const display = canConvert ? (resolveProfileDistDisplayUnit(native) || native) : native;
        let val = mr.dist;
        if (canConvert && display && display !== native) {
            const c = convertLengthValue(val, native, display);
            if (c != null) val = c;
        }
        return {
            valueText: formatValue(val),
            unit: display || t('measureUnitWorld'),
            unitClickable: canConvert,
            pxText: null,
        };
    }
    const distPx = mr.dist;
    const phys = profileImagePhysPerPx();
    if (!phys) {
        return {
            valueText: formatValue(distPx),
            unit: t('measureUnitPx'),
            unitClickable: false,
            pxText: null,
        };
    }
    const native = normalizeLengthUnit(phys.unit);
    const canConvert = !!(native && lengthUnitToMeters(native) != null);
    const display = canConvert ? (resolveProfileDistDisplayUnit(native) || native) : native;
    let val = distPx * phys.perPx;
    if (canConvert && display && display !== native) {
        const c = convertLengthValue(val, native, display);
        if (c != null) val = c;
    }
    return {
        valueText: formatValue(val),
        unit: display || native,
        unitClickable: canConvert,
        pxText: `${formatValue(distPx)} ${t('measureUnitPx')}`,
    };
}

/** 剖面測量距離文字（不含標籤）：實體單位，括號附 px */
function formatProfileMeasureDistValue(mr, d) {
    const info = profileMeasureDistInfo(mr, d);
    let s = `${info.valueText} ${info.unit}`;
    if (info.pxText) s += ` (${info.pxText})`;
    return s;
}

function formatProfileMeasureDist(mr, d) {
    return `${t('measureDist')} ${formatProfileMeasureDistValue(mr, d)}`;
}

/** 將剖面測量距離寫入 meta（可點單位切換） */
function appendProfileMeasureDistMeta(parent, mr, d) {
    parent.appendChild(document.createTextNode(`${t('measureDist')} `));
    const info = profileMeasureDistInfo(mr, d);
    parent.appendChild(document.createTextNode(`${info.valueText} `));
    if (info.unitClickable) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'profile-unit-toggle';
        btn.textContent = info.unit;
        btn.title = t('profileDistUnitCycleTitle');
        btn.setAttribute('aria-label', t('profileDistUnitCycleTitle'));
        parent.appendChild(btn);
    } else {
        parent.appendChild(document.createTextNode(info.unit));
    }
    if (info.pxText) {
        parent.appendChild(document.createTextNode(` (${info.pxText})`));
    }
}

function updateProfileMetaDisplay(d, metaEl, state) {
    const parent = metaEl || profileMeta;
    if (!parent) return;
    parent.replaceChildren();
    parent.appendChild(document.createTextNode(formatProfileMetaLine(d)));
    const results = profileMeasureCompletedResults(d, state);
    const showNum = results.length > 1;
    for (const mr of results) {
        parent.appendChild(document.createTextNode(' · '));
        if (showNum) {
            parent.appendChild(document.createTextNode(`#${mr.setNum} `));
        }
        appendProfileMeasureDistMeta(parent, mr, d);
        parent.appendChild(document.createTextNode(` · ${formatProfileMeasureStep(mr)}`));
    }
}

function formatProfileMeasureStep(mr) {
    const unit = profileMeasureStepUnit();
    const val = formatValue(mr.step);
    return unit ? `${t('profileMeasureStep')} ${val} ${unit}` : `${t('profileMeasureStep')} ${val}`;
}

function formatProfileMetaLine(d) {
    if (d.scatter) {
        return `${t('profileLength')}: ${formatValue(d.distPx)} · ` +
            `${t('profilePointsInBand')}: ${d.N} · ` +
            `${t('profileRange')}: ${formatValue(d.vmin)} ~ ${formatValue(d.vmax)}`;
    }
    return `${t('profileLength')}: ${d.distPx.toFixed(1)} px · ` +
        `${t('profileSamples')}: ${d.N} · ` +
        `${t('profileRange')}: ${formatValue(d.vmin)} ~ ${formatValue(d.vmax)}`;
}

/** 繪製剖面圖（座標軸、格線、折線/散點），並更新面板資訊 */
function renderProfileChart() {
    const d = profileState.data;
    if (!d) { profilePanel.classList.remove('show'); return; }
    profilePanel.classList.add('show');

    // 點雲模式顯示帶寬輸入框；圖表樣式切換與測量按鈕一律顯示
    profileBandWrap.style.display = d.scatter ? 'inline-flex' : 'none';
    if (profileChartStyleWrap) profileChartStyleWrap.style.display = 'inline-flex';
    if (profileMeasureBtn) profileMeasureBtn.style.display = 'inline-flex';
    if (profileMeasureClearBtn) profileMeasureClearBtn.style.display = 'inline-flex';
    syncProfileChartStyleUI();
    syncProfileMeasureUI();

    updateProfileMetaDisplay(d);
    paintProfileChart(profileCanvas, profileState, profileChartStyle, profileMeasureLayouts);
}

/** 繪製剖面圖內容。state / layouts 可換成另一個檢視（點雲編輯）自己的資料。 */
function paintProfileChart(canvas, state, chartStyle, layouts) {
    const d = state && state.data;
    if (!d || !canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const cw = canvas.clientWidth || canvas.parentElement.clientWidth || 600;
    const ch = canvas.clientHeight || 160;
    const bw = Math.max(1, Math.round(cw * dpr));
    const bh = Math.max(1, Math.round(ch * dpr));
    if (canvas.width !== bw) canvas.width = bw;
    if (canvas.height !== bh) canvas.height = bh;

    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cw, ch);

    const padL = 54, padR = 12, padT = 10, padB = 24;
    const plotW = Math.max(1, cw - padL - padR);
    const plotH = Math.max(1, ch - padT - padB);
    const x0 = padL, y0 = padT;
    const yr = profileChartYRange(d, state);
    const vmin = yr.vmin, vmax = yr.vmax;
    state.geom = { padL, padT, plotW, plotH, cw, ch, vmin, vmax };

    const ink = chartChrome();
    ctx.fillStyle = ink.fill;
    ctx.fillRect(x0, y0, plotW, plotH);

    ctx.font = '11px Consolas, monospace';
    ctx.lineWidth = 1;

    const yticks = 4;
    const range = (vmax - vmin) || 1;
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    for (let i = 0; i <= yticks; i++) {
        const tt = i / yticks;
        const py = y0 + plotH * tt;
        ctx.strokeStyle = ink.grid;
        ctx.beginPath(); ctx.moveTo(x0, py); ctx.lineTo(x0 + plotW, py); ctx.stroke();
        const val = vmax - range * tt;
        ctx.fillStyle = ink.label;
        ctx.fillText(formatValue(val), x0 - 6, py);
    }

    const xticks = 5;
    const distPx = d.distPx || 1;
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    for (let i = 0; i <= xticks; i++) {
        const tt = i / xticks;
        const px = x0 + plotW * tt;
        ctx.strokeStyle = ink.gridFaint;
        ctx.beginPath(); ctx.moveTo(px, y0); ctx.lineTo(px, y0 + plotH); ctx.stroke();
        ctx.fillStyle = ink.label;
        const lbl = d.scatter ? formatValue(d.distPx * tt) : (d.distPx * tt).toFixed(0);
        ctx.fillText(lbl, px, y0 + plotH + 5);
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(x0, y0, plotW, plotH);
    ctx.clip();

    if (chartStyle === 'dots') {
        ctx.fillStyle = '#4f8cff';
        const dotR = d.scatter ? 1.8 : 2.2;
        for (let i = 0; i < d.N; i++) {
            const v = d.vals[i];
            if (!Number.isFinite(v)) continue;
            const px = x0 + (d.dist[i] / distPx) * plotW;
            const py = y0 + (1 - (v - vmin) / range) * plotH;
            ctx.beginPath(); ctx.arc(px, py, dotR, 0, Math.PI * 2); ctx.fill();
        }
    } else {
        ctx.strokeStyle = '#4f8cff'; ctx.lineWidth = 1.6;
        ctx.beginPath();
        let started = false;
        for (let i = 0; i < d.N; i++) {
            const v = d.vals[i];
            if (!Number.isFinite(v)) { started = false; continue; }
            const px = x0 + (d.dist[i] / distPx) * plotW;
            const py = y0 + (1 - (v - vmin) / range) * plotH;
            if (!started) { ctx.moveTo(px, py); started = true; }
            else ctx.lineTo(px, py);
        }
        ctx.stroke();
    }
    ctx.restore();

    if (state.hoverIndex != null && !state.measureMode) drawProfileChartCrosshair(state, canvas);
    drawProfileChartMeasure(state, canvas, layouts);
}

/** 標記刪除鈕（與 BumpCop 相同：滑過標記才出現，點擊移除） */
const MARK_DELETE_SIZE = 12;
let profileMeasureLayouts = [];

function markClamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
}

function markPointInBox(px, py, box, pad) {
    if (!box) return false;
    const extra = pad || 0;
    const x = box.x != null ? box.x : box.left;
    const y = box.y != null ? box.y : box.top;
    const w = box.w != null ? box.w : box.width;
    const h = box.h != null ? box.h : box.height;
    return px >= x - extra && py >= y - extra && px <= x + w + extra && py <= y + h + extra;
}

function markRightmostAnchor(candidates) {
    let bestEdge = -Infinity;
    const tied = [];
    for (let i = 0; i < candidates.length; i++) {
        const item = candidates[i];
        const edge = item.x + item.clearance;
        if (edge > bestEdge + 0.5) {
            bestEdge = edge;
            tied.length = 0;
            tied.push(item);
        } else if (edge >= bestEdge - 0.5) tied.push(item);
    }
    if (!tied.length) return { x: 0, y: 0, clearance: 0 };
    let y = 0;
    for (let i = 0; i < tied.length; i++) y += tied[i].y;
    return { x: tied[0].x, y: y / tied.length, clearance: tied[0].clearance };
}

function markAttachDeleteButton(x, y, clearance, width, height) {
    const size = MARK_DELETE_SIZE;
    const margin = 2;
    let bx = x + clearance + 5;
    let by = y - size / 2;
    if (bx + size > width - margin) bx = x + clearance - size;
    bx = markClamp(bx, margin, Math.max(margin, width - margin - size));
    by = markClamp(by, margin, Math.max(margin, height - margin - size));
    const button = { x: bx, y: by, w: size, h: size };
    const x0 = Math.min(x, button.x) - 6;
    const y0 = Math.min(y, button.y) - 8;
    const x1 = Math.max(x, button.x + button.w) + 2;
    const y1 = Math.max(y, button.y + button.h) + 8;
    return { button, bridge: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } };
}

function drawMarkDeleteButton(ctx, button, hot) {
    if (!button) return;
    const cx = button.x + button.w / 2;
    const cy = button.y + button.h / 2;
    const arm = 2.6;
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, button.w / 2, 0, Math.PI * 2);
    ctx.fillStyle = hot ? '#d64545' : 'rgba(16, 16, 22, 0.92)';
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(255,255,255,0.92)';
    ctx.stroke();
    ctx.beginPath();
    ctx.lineWidth = 1.6;
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#fff';
    ctx.moveTo(cx - arm, cy - arm);
    ctx.lineTo(cx + arm, cy + arm);
    ctx.moveTo(cx + arm, cy - arm);
    ctx.lineTo(cx - arm, cy + arm);
    ctx.stroke();
    ctx.restore();
}

function markDistToSegment(px, py, x0, y0, x1, y1) {
    const dx = x1 - x0, dy = y1 - y0;
    const len2 = dx * dx + dy * dy;
    if (len2 <= 0) return Math.hypot(px - x0, py - y0);
    const tt = markClamp(((px - x0) * dx + (py - y0) * dy) / len2, 0, 1);
    return Math.hypot(px - (x0 + tt * dx), py - (y0 + tt * dy));
}

function markLayoutBodyDist(mx, my, item) {
    if (markPointInBox(mx, my, item.bridge, 0)) return 0;
    let best = Infinity;
    const near = (p) => { if (p) best = Math.min(best, Math.hypot(mx - p.px, my - p.py)); };
    near(item.p0);
    near(item.p1);
    if (item.p0 && item.corner) {
        best = Math.min(best, markDistToSegment(mx, my, item.p0.px, item.p0.py, item.corner.px, item.corner.py));
    }
    if (item.corner && item.p1) {
        best = Math.min(best, markDistToSegment(mx, my, item.corner.px, item.corner.py, item.p1.px, item.p1.py));
    }
    const labels = item.labels || [];
    for (let i = 0; i < labels.length; i++) {
        if (markPointInBox(mx, my, labels[i], 2)) return 0;
    }
    return best <= 10 ? best : null;
}

function markMeasurePointer(layouts, mx, my) {
    if (!layouts || !layouts.length) return null;
    for (let i = layouts.length - 1; i >= 0; i--) {
        if (markPointInBox(mx, my, layouts[i].button, 3)) return { key: layouts[i].key, part: 'delete' };
    }
    let best = null;
    let bestDist = Infinity;
    for (let i = layouts.length - 1; i >= 0; i--) {
        const dist = markLayoutBodyDist(mx, my, layouts[i]);
        if (dist != null && dist < bestDist) {
            bestDist = dist;
            best = { key: layouts[i].key, part: 'body' };
        }
    }
    return best;
}

function rememberMarkLayout(list, key, p0, p1, corner, labels, width, height) {
    const candidates = [];
    if (p0) candidates.push({ x: p0.px, y: p0.py, clearance: 12 });
    if (p1) candidates.push({ x: p1.px, y: p1.py, clearance: 12 });
    if (corner) candidates.push({ x: corner.px, y: corner.py, clearance: 8 });
    for (let i = 0; i < labels.length; i++) {
        const lb = labels[i];
        candidates.push({ x: lb.x + lb.w, y: lb.y + lb.h / 2, clearance: 0 });
    }
    if (!candidates.length) return;
    const anchor = markRightmostAnchor(candidates);
    const attached = markAttachDeleteButton(anchor.x, anchor.y, anchor.clearance, width, height);
    list.push({
        key,
        p0, p1, corner,
        labels,
        button: attached.button,
        bridge: attached.bridge,
    });
}

/** 在剖面圖上繪製測量標記（直角標註：水平距離 + 垂直階高） */
function profileMeasureLabelBox(ctx, text, anchorX, anchorY, align, baseline) {
    const font = '10px Consolas, monospace';
    const pad = 4;
    const boxH = 14;
    ctx.font = font;
    const tw = ctx.measureText(text).width;
    const boxW = tw + pad * 2;
    let bx = anchorX;
    if (align === 'center') bx -= boxW / 2;
    else if (align === 'right') bx -= boxW;
    let by = anchorY;
    if (baseline === 'middle') by -= boxH / 2;
    else if (baseline === 'bottom' || baseline === 'alphabetic') by -= boxH;
    return { text, anchorX, anchorY, align, baseline, bx, by, boxW, boxH, pad, tw };
}

function profileMeasureBoxesOverlap(a, b, gap) {
    const g = gap ?? 5;
    return !(a.bx + a.boxW + g <= b.bx || b.bx + b.boxW + g <= a.bx
        || a.by + a.boxH + g <= b.by || b.by + b.boxH + g <= a.by);
}

function profileMeasureBoxInPlot(box, geom, margin) {
    const m = margin ?? 2;
    const x0 = geom.padL + m;
    const y0 = geom.padT + m;
    const x1 = geom.padL + geom.plotW - m;
    const y1 = geom.padT + geom.plotH - m;
    return box.bx >= x0 && box.by >= y0 && box.bx + box.boxW <= x1 && box.by + box.boxH <= y1;
}

function profileMeasureLabelScore(dist, step, geom) {
    let score = 0;
    if (profileMeasureBoxInPlot(dist, geom)) score += 10; else score -= 50;
    if (profileMeasureBoxInPlot(step, geom)) score += 10; else score -= 50;
    if (!profileMeasureBoxesOverlap(dist, step)) score += 100;
    // 偏好標籤靠近各自量測線中點
    const distMidDy = Math.abs((dist.by + dist.boxH / 2) - dist.anchorY);
    const stepMidDx = Math.abs((step.bx + step.boxW / 2) - step.anchorX);
    score -= distMidDy * 0.15 + stepMidDx * 0.15;
    return score;
}

/** 選擇距離／階高標籤位置，避免重疊 */
function profileMeasurePickLabels(ctx, mr, d, g, p0, p1, corner, setNum) {
    const prefix = setNum != null ? `#${setNum} ` : '';
    const distText = prefix + formatProfileMeasureDist(mr, d);
    const stepText = prefix + formatProfileMeasureStep(mr);
    const distMidX = (p0.px + corner.px) / 2;
    const stepMidY = (corner.py + p1.py) / 2;
    const sgnX = p1.px >= p0.px ? 1 : -1;
    const sgnY = p1.py >= p0.py ? 1 : -1;
    const horizLen = Math.abs(corner.px - p0.px);
    const vertLen = Math.abs(p1.py - corner.py);

    const distCandidates = [];
    const stepCandidates = [];
    const distPerps = [-sgnY, sgnY];
    const stepPerps = [sgnX, -sgnX];
    const offsets = [10, 18, 26, 34];

    for (const perp of distPerps) {
        for (const off of offsets) {
            const ay = p0.py + perp * off;
            distCandidates.push(profileMeasureLabelBox(
                ctx, distText, distMidX, ay, 'center', perp < 0 ? 'bottom' : 'top',
            ));
        }
    }
    // 水平段很短時，改放在遠離轉角的一端
    if (horizLen < 72) {
        const farX = sgnX > 0 ? p0.px + 4 : p0.px - 4;
        for (const perp of distPerps) {
            for (const off of offsets) {
                distCandidates.push(profileMeasureLabelBox(
                    ctx, distText, farX, p0.py + perp * off,
                    sgnX > 0 ? 'left' : 'right', perp < 0 ? 'bottom' : 'top',
                ));
            }
        }
    }

    for (const perp of stepPerps) {
        for (const off of offsets) {
            const ax = corner.px + perp * off;
            stepCandidates.push(profileMeasureLabelBox(
                ctx, stepText, ax, stepMidY, perp > 0 ? 'left' : 'right', 'middle',
            ));
        }
    }
    // 垂直段很短時，改放在遠離轉角的一端
    if (vertLen < 36) {
        const farY = sgnY > 0 ? p1.py - 4 : p1.py + 4;
        for (const perp of stepPerps) {
            for (const off of offsets) {
                stepCandidates.push(profileMeasureLabelBox(
                    ctx, stepText, corner.px + perp * off, farY,
                    perp > 0 ? 'left' : 'right', sgnY > 0 ? 'bottom' : 'top',
                ));
            }
        }
    }

    let best = null;
    for (const dist of distCandidates) {
        for (const step of stepCandidates) {
            const score = profileMeasureLabelScore(dist, step, g);
            if (!best || score > best.score) best = { dist, step, score };
        }
    }

    // 仍重疊或分數過低：在轉角外側垂直堆疊兩行標籤
    if (!best || best.score < 100 || profileMeasureBoxesOverlap(best.dist, best.step)) {
        const outX = corner.px + sgnX * 14;
        let outY = corner.py - sgnY * 14;
        const dist = profileMeasureLabelBox(
            ctx, distText, outX, outY, sgnX > 0 ? 'left' : 'right', sgnY > 0 ? 'bottom' : 'top',
        );
        outY += sgnY > 0 ? -(dist.boxH + 5) : (dist.boxH + 5);
        const step = profileMeasureLabelBox(
            ctx, stepText, outX, outY, sgnX > 0 ? 'left' : 'right', sgnY > 0 ? 'bottom' : 'top',
        );
        if (!profileMeasureBoxInPlot(dist, g) || !profileMeasureBoxInPlot(step, g)) {
            // 改放到圖表內側空白處垂直堆疊
            const cx = Math.min(g.padL + g.plotW - 4, Math.max(g.padL + 4, corner.px));
            let cy = Math.min(g.padT + g.plotH - 4, Math.max(g.padT + 4, corner.py - sgnY * 20));
            const dBox = profileMeasureLabelBox(ctx, distText, cx, cy, 'center', 'bottom');
            cy += sgnY > 0 ? -(dBox.boxH + 5) : (dBox.boxH + 5);
            const sBox = profileMeasureLabelBox(ctx, stepText, cx, cy, 'center', sgnY > 0 ? 'bottom' : 'top');
            return { dist: dBox, step: sBox, stacked: true };
        }
        return { dist, step, stacked: true };
    }
    return { dist: best.dist, step: best.step, stacked: false };
}

function drawProfileMeasureDimLabel(ctx, box, color) {
    const { text, bx, by, boxW, boxH, pad, tw, align } = box;
    ctx.font = '10px Consolas, monospace';
    ctx.fillStyle = 'rgba(0,0,0,0.78)';
    ctx.fillRect(bx, by, boxW, boxH);
    ctx.fillStyle = color;
    ctx.fillRect(bx, by, 2, boxH);
    ctx.fillStyle = '#fff';
    ctx.textAlign = align;
    ctx.textBaseline = 'middle';
    ctx.fillText(text, bx + pad + (align === 'center' ? tw / 2 : align === 'right' ? tw : 0), by + boxH / 2 + 0.5);
}

function drawProfileMeasureLabelLeader(ctx, box, color, targetX, targetY) {
    const cx = box.bx + box.boxW / 2;
    const cy = box.by + box.boxH / 2;
    const dx = targetX - cx, dy = targetY - cy;
    if (Math.hypot(dx, dy) < 24) return;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(targetX, targetY);
    ctx.stroke();
    ctx.restore();
}

function drawProfileChartMeasure(state, canvas, layouts) {
    const stt = state || profileState;
    const cvs = canvas || profileCanvas;
    const list = layouts || profileMeasureLayouts;
    const d = stt.data, g = stt.geom;
    list.length = 0;
    if (!d || !g || !cvs) return;
    const ctx = cvs.getContext('2d');
    const showSetNum = stt.measureSets.length > 1;

    const drawPair = (pts, style, setNum, key) => {
        if (!pts || pts.length === 0) return;
        const coords = [];
        for (let k = 0; k < pts.length; k++) {
            const p = profileChartPointPx(d, g, pts[k]);
            if (!p) continue;
            coords.push({ ...p, color: style.colors[k % style.colors.length] });
        }
        const labels = [];
        let corner = null;
        if (coords.length === 2) {
            const p0 = coords[0], p1 = coords[1];
            const corner = { px: p1.px, py: p0.py };
            const mr = profileMeasureResultFromPts(pts, d);
            const distColor = style.dist;
            const stepColor = style.step;

            ctx.save();
            ctx.beginPath();
            ctx.moveTo(p0.px, p0.py);
            ctx.lineTo(corner.px, corner.py);
            ctx.lineTo(p1.px, p1.py);
            ctx.closePath();
            ctx.fillStyle = style.fill;
            ctx.fill();

            ctx.setLineDash([5, 4]);
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(p0.px, p0.py);
            ctx.lineTo(corner.px, corner.py);
            ctx.strokeStyle = 'rgba(0,0,0,0.55)';
            ctx.lineWidth = 3;
            ctx.stroke();
            ctx.strokeStyle = distColor;
            ctx.lineWidth = 2;
            ctx.stroke();

            ctx.setLineDash([]);
            ctx.beginPath();
            ctx.moveTo(corner.px, corner.py);
            ctx.lineTo(p1.px, p1.py);
            ctx.strokeStyle = 'rgba(0,0,0,0.55)';
            ctx.lineWidth = 3;
            ctx.stroke();
            ctx.strokeStyle = stepColor;
            ctx.lineWidth = 2;
            ctx.stroke();

            const tick = 6;
            const sgnX = p1.px >= p0.px ? 1 : -1;
            const sgnY = p1.py >= p0.py ? 1 : -1;
            ctx.strokeStyle = 'rgba(255,255,255,0.7)';
            ctx.lineWidth = 1.25;
            ctx.beginPath();
            ctx.moveTo(corner.px, corner.py);
            ctx.lineTo(corner.px - sgnX * tick, corner.py);
            ctx.moveTo(corner.px, corner.py);
            ctx.lineTo(corner.px, corner.py - sgnY * tick);
            ctx.stroke();

            const cap = 4;
            ctx.strokeStyle = distColor;
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(p0.px, p0.py - cap); ctx.lineTo(p0.px, p0.py + cap);
            ctx.moveTo(corner.px, corner.py - cap); ctx.lineTo(corner.px, corner.py + cap);
            ctx.stroke();
            ctx.strokeStyle = stepColor;
            ctx.beginPath();
            ctx.moveTo(corner.px - cap, corner.py); ctx.lineTo(corner.px + cap, corner.py);
            ctx.moveTo(p1.px - cap, p1.py); ctx.lineTo(p1.px + cap, p1.py);
            ctx.stroke();

            if (mr) {
                const distMidX = (p0.px + corner.px) / 2;
                const stepMidY = (corner.py + p1.py) / 2;
                const layout = profileMeasurePickLabels(
                    ctx, mr, d, g, p0, p1, corner, showSetNum ? setNum : null
                );
                if (!layout.stacked) {
                    drawProfileMeasureLabelLeader(ctx, layout.dist, distColor, distMidX, p0.py);
                    drawProfileMeasureLabelLeader(ctx, layout.step, stepColor, corner.px, stepMidY);
                }
                drawProfileMeasureDimLabel(ctx, layout.dist, distColor);
                drawProfileMeasureDimLabel(ctx, layout.step, stepColor);
                labels.push(
                    { x: layout.dist.bx, y: layout.dist.by, w: layout.dist.boxW, h: layout.dist.boxH },
                    { x: layout.step.bx, y: layout.step.by, w: layout.step.boxW, h: layout.step.boxH },
                );
            }
            ctx.setLineDash([]);
            ctx.restore();
        }

        if (coords.length) {
            const p0 = coords[0];
            const p1 = coords.length === 2 ? coords[1] : null;
            if (coords.length === 2) corner = { px: p1.px, py: p0.py };
            rememberMarkLayout(list, key, p0, p1, corner, labels, g.cw, g.ch);
        }

        for (const c of coords) {
            ctx.beginPath();
            ctx.arc(c.px, c.py, 5, 0, Math.PI * 2);
            ctx.fillStyle = c.color;
            ctx.fill();
            ctx.lineWidth = 1.5;
            ctx.strokeStyle = '#fff';
            ctx.stroke();
        }
    };

    for (let s = 0; s < stt.measureSets.length; s++) {
        drawPair(stt.measureSets[s].pts, profileMeasureSetStyle(s), s + 1, s);
    }
    if (stt.measurePts.length > 0) {
        drawPair(
            stt.measurePts,
            profileMeasureSetStyle(stt.measureSets.length),
            stt.measureSets.length + 1,
            'draft'
        );
    }

    const hover = stt.hoverMeasure;
    if (hover && !stt.measureDrag) {
        for (let i = 0; i < list.length; i++) {
            if (list[i].key !== hover.key) continue;
            drawMarkDeleteButton(ctx, list[i].button, hover.part === 'delete');
            break;
        }
    }

    if (stt.measureMode && stt.hoverIndex != null
        && !profileMeasureIndexTaken(stt.hoverIndex, stt)) {
        const p = profileChartPointPx(d, g, profileState.hoverIndex);
        if (p) {
            ctx.beginPath();
            ctx.arc(p.px, p.py, 4, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(255,210,74,0.55)';
            ctx.fill();
            ctx.lineWidth = 1.5;
            ctx.strokeStyle = '#ffd24a';
            ctx.stroke();
        }
    }
}

function deleteProfileMeasure(key) {
    if (key === 'draft') profileState.measurePts = [];
    else if (typeof key === 'number' && profileState.measureSets[key]) profileState.measureSets.splice(key, 1);
    else return;
    profileState.hoverMeasure = null;
    profileState.hoverIndex = null;
    profileTip.classList.remove('show');
    syncProfileMeasureUI();
    renderProfileChart();
    drawProfileOverlay();
}

/** 在剖面圖上畫 hover 垂直線與點 */
function drawProfileChartCrosshair(state, canvas) {
    const stt = state || profileState;
    const cvs = canvas || profileCanvas;
    const d = stt.data, g = stt.geom;
    if (!d || !g || !cvs || stt.hoverIndex == null) return;
    const ctx = cvs.getContext('2d');
    const i = stt.hoverIndex;
    const frac = (d.distPx > 0) ? (d.dist[i] / d.distPx) : 0;
    const px = g.padL + frac * g.plotW;
    ctx.save();
    ctx.strokeStyle = 'rgba(255,210,74,0.85)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(px, g.padT); ctx.lineTo(px, g.padT + g.plotH); ctx.stroke();
    const v = d.vals[i];
    if (Number.isFinite(v)) {
        const vmin = Number.isFinite(g.vmin) ? g.vmin : d.vmin;
        const vmax = Number.isFinite(g.vmax) ? g.vmax : d.vmax;
        const range = (vmax - vmin) || 1;
        const py = g.padT + (1 - (v - vmin) / range) * g.plotH;
        ctx.fillStyle = '#ffd24a';
        ctx.beginPath(); ctx.arc(px, py, 3.5, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
}

/** 清除剖面線與圖表 */
function clearProfile() {
    profileState.drawing = false;
    profileState.editMode = null;
    profileState.editStart = null;
    profileState.line = null;
    profileState.data = null;
    profileState.geom = null;
    profileState.hoverIndex = null;
    profileState.lineHover = null;
    profileState.hoverMeasure = null;
    profileMeasureLayouts = [];
    resetProfileYView();
    clearProfileMeasurePts();
    profileTip.classList.remove('show');
    profilePanel.classList.remove('show');
    if (profileBandWrap) profileBandWrap.style.display = 'none';
    if (profileChartStyleWrap) profileChartStyleWrap.style.display = 'none';
    if (profileMeasureBtn) profileMeasureBtn.style.display = 'none';
    if (profileMeasureClearBtn) profileMeasureClearBtn.style.display = 'none';
    drawProfileOverlay();
}

// 在圖表上 hover / 測量：顯示對應距離/數值，並連動影像上的標記
function showProfileChartTip(e, html) {
    profileTip.innerHTML = html;
    profileTip.classList.add('show');
    const plotRect = profileCanvas.parentElement.getBoundingClientRect();
    const tw = profileTip.offsetWidth, th = profileTip.offsetHeight;
    let left = (e.clientX - plotRect.left) + 12;
    let top  = (e.clientY - plotRect.top) + 12;
    if (left + tw > plotRect.width - 4)  left = (e.clientX - plotRect.left) - tw - 12;
    if (top  + th > plotRect.height - 4) top  = (e.clientY - plotRect.top) - th - 12;
    if (left < 2) left = 2;
    if (top  < 2) top  = 2;
    profileTip.style.left = left + 'px';
    profileTip.style.top  = top + 'px';
}

function updateProfileMeasureTip(e) {
    const d = profileState.data;
    if (!d) return;
    const n = profileState.measurePts.length;
    const setNum = profileState.measureSets.length + 1;
    if (n < 2) {
        const hint = n === 0
            ? t('profileMeasurePick1Set', setNum)
            : t('profileMeasurePick2Set', setNum);
        showProfileChartTip(e, `<div>${hint}</div>`);
        return;
    }
    const mr = profileMeasureResult();
    if (!mr) return;
    showProfileChartTip(e,
        `<div><span class="k">${t('measureDist')}:</span>${formatProfileMeasureDistValue(mr, d)}</div>` +
        `<div><span class="k">${t('profileMeasureStep')}:</span>${formatValue(mr.step)}${profileMeasureStepUnit() ? ' ' + profileMeasureStepUnit() : ''}</div>`);
}

profileCanvas.addEventListener('wheel', (e) => {
    const d = profileState.data, g = profileState.geom;
    if (!d || !g || d.N === 0) return;
    const rect = profileCanvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    if (!isProfileYAxisHit(mx, my, g)) return;
    e.preventDefault();
    e.stopPropagation();
    const factor = e.deltaY < 0 ? 1 / 1.18 : 1.18;
    zoomProfileYAt(d, g, my, factor);
    renderProfileChart();
}, { passive: false });

profileCanvas.addEventListener('dblclick', (e) => {
    const d = profileState.data, g = profileState.geom;
    if (!d || !g) return;
    const rect = profileCanvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    if (!isProfileYAxisHit(mx, my, g)) return;
    e.preventDefault();
    resetProfileYView();
    renderProfileChart();
});

profileCanvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const d = profileState.data, g = profileState.geom;
    if (!d || !g || d.N === 0) return;
    if (!profileMeasureHasAny()) return;
    const rect = profileCanvas.getBoundingClientRect();
    const mx = e.clientX - rect.left, my = e.clientY - rect.top;
    if (isProfileYAxisHit(mx, my, g)) return;
    const mark = markMeasurePointer(profileMeasureLayouts, mx, my);
    if (mark && mark.part === 'delete') {
        e.preventDefault();
        profileMeasureSuppressClick = true;
        deleteProfileMeasure(mark.key);
        return;
    }
    const hit = profileMeasureHitHandle(mx, my);
    if (!hit) return;
    e.preventDefault();
    profileState.measureDrag = {
        setKey: hit.setKey,
        ptIndex: hit.ptIndex,
        moved: false,
        pointerId: e.pointerId,
    };
    profileState.hoverIndex = null;
    profileState.hoverMeasure = null;
    try { profileCanvas.setPointerCapture(e.pointerId); } catch (_) {}
    profileCanvas.style.cursor = 'grabbing';
    profileTip.classList.remove('show');
});

profileCanvas.addEventListener('pointermove', (e) => {
    const drag = profileState.measureDrag;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const d = profileState.data, g = profileState.geom;
    if (!d || !g || d.N === 0) return;
    const rect = profileCanvas.getBoundingClientRect();
    const mx = e.clientX - rect.left, my = e.clientY - rect.top;
    const idx = profileChartNearestIndex(mx, my);
    if (idx == null) return;
    if (profileMeasureSetEndpoint(drag.setKey, drag.ptIndex, idx)) {
        drag.moved = true;
        renderProfileChart();
        drawProfileOverlay();
    }
    profileCanvas.style.cursor = 'grabbing';
});

function endProfileMeasureDrag(e) {
    const drag = profileState.measureDrag;
    if (!drag) return;
    if (e && drag.pointerId !== e.pointerId) return;
    if (drag.moved) profileMeasureSuppressClick = true;
    profileState.measureDrag = null;
    try {
        if (e) profileCanvas.releasePointerCapture(e.pointerId);
    } catch (_) {}
    syncProfileMeasureUI();
    renderProfileChart();
    drawProfileOverlay();
}

profileCanvas.addEventListener('pointerup', endProfileMeasureDrag);
profileCanvas.addEventListener('pointercancel', endProfileMeasureDrag);

profileCanvas.addEventListener('click', (e) => {
    if (profileMeasureSuppressClick) {
        profileMeasureSuppressClick = false;
        return;
    }
    if (!profileState.measureMode) return;
    const d = profileState.data, g = profileState.geom;
    if (!d || !g || d.N === 0) return;
    const rect = profileCanvas.getBoundingClientRect();
    const mx = e.clientX - rect.left, my = e.clientY - rect.top;
    if (isProfileYAxisHit(mx, my, g)) return;
    // 點在既有圓點上不新增（留给拖曳）
    if (profileMeasureHitHandle(mx, my)) return;
    const idx = profileChartPickIndex(mx, my);
    if (idx == null) return;
    if (profileState.measureSets.length >= PROFILE_MEASURE_MAX_SETS) {
        setProfileMeasureMode(false);
        syncProfileMeasureUI();
        showToast(t('profileMeasureMaxSets', PROFILE_MEASURE_MAX_SETS), 'info');
        return;
    }
    profileState.measurePts.push(idx);
    if (profileState.measurePts.length >= 2) {
        profileState.measureSets.push({ pts: profileState.measurePts.slice(0, 2) });
        profileState.measurePts = [];
        // 每次按測量鈕只新增一組：完成後自動結束測量模式
        profileState.measureMode = false;
    }
    profileState.hoverIndex = null;
    syncProfileMeasureUI();
    renderProfileChart();
    drawProfileOverlay();
    if (profileState.measureMode) updateProfileMeasureTip(e);
    else profileTip.classList.remove('show');
});

profileCanvas.addEventListener('mousemove', (e) => {
    if (profileState.measureDrag) return;
    const d = profileState.data, g = profileState.geom;
    if (!d || !g) return;
    if (d.N === 0) return;
    const rect = profileCanvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;

    if (isProfileYAxisHit(mx, my, g)) {
        profileCanvas.style.cursor = 'ns-resize';
        profileState.hoverIndex = null;
        profileState.hoverMeasure = null;
        profileTip.classList.remove('show');
        renderProfileChart();
        drawProfileOverlay();
        return;
    }

    const mark = markMeasurePointer(profileMeasureLayouts, mx, my);
    const prevMark = profileState.hoverMeasure;
    const sameMark = prevMark && mark && prevMark.key === mark.key && prevMark.part === mark.part;
    if (mark) {
        profileState.hoverMeasure = mark;
        profileCanvas.style.cursor = mark.part === 'delete'
            ? 'pointer'
            : (profileMeasureHitHandle(mx, my) ? 'grab' : 'default');
        profileState.hoverIndex = null;
        profileTip.classList.remove('show');
        if (!sameMark) {
            renderProfileChart();
            drawProfileOverlay();
        }
        return;
    }
    if (prevMark) profileState.hoverMeasure = null;

    if (profileMeasureHitHandle(mx, my)) {
        profileCanvas.style.cursor = 'grab';
        profileState.hoverIndex = null;
        profileTip.classList.remove('show');
        renderProfileChart();
        drawProfileOverlay();
        return;
    }

    profileCanvas.style.cursor = '';

    if (profileState.measureMode) {
        const idx = profileChartPickIndex(mx, my);
        profileState.hoverIndex = idx;
        renderProfileChart();
        drawProfileOverlay();
        if (idx != null) updateProfileMeasureTip(e);
        else profileTip.classList.remove('show');
        return;
    }

    let frac = (mx - g.padL) / g.plotW;
    if (frac < 0) frac = 0; else if (frac > 1) frac = 1;
    const idx = nearestDistIndex(d.dist, frac * d.distPx);
    profileState.hoverIndex = idx;
    renderProfileChart();
    drawProfileOverlay();

    const v = d.vals[idx];
    const distLabel = d.scatter ? t('profileAxisDistWorld') : t('profileAxisDist');
    showProfileChartTip(e,
        `<div><span class="k">${distLabel}:</span>${formatValue(d.dist[idx])}</div>` +
        `<div><span class="k">${t('valueLabel')}:</span>${formatValue(v)}</div>`);
});

profileCanvas.addEventListener('mouseleave', () => {
    if (profileState.measureDrag) return;
    profileState.hoverIndex = null;
    profileState.hoverMeasure = null;
    profileTip.classList.remove('show');
    profileCanvas.style.cursor = '';
    renderProfileChart();
    drawProfileOverlay();
});

profileClearBtn.addEventListener('click', clearProfile);

/** 把滑鼠位置換成目前 space 的線端點座標 */
function profileMouseToPt(clientX, clientY) {
    const rect = viewerEl.getBoundingClientRect();
    const mx = clientX - rect.left, my = clientY - rect.top;
    if (isPcdScatterDataset(currentDataset)) {
        const w = scatterScreenToWorld(mx, my);
        return { x: w.wx, y: w.wy };
    }
    return clampToImage(viewerToImgPx(mx, my));
}

/** 依目前線段重新取樣並繪製 */
function recomputeProfile() {
    const L = profileState.line;
    if (!L || !currentDataset) return;
    if (profileState.space === 'world') {
        profileState.data = sampleProfileScatter(L, profileState.halfW);
        if (profileState.data.N === 0) showToast(t('profileNoPoints'), 'info');
    } else {
        profileState.data = sampleProfile(L);
        if (!profileState.data.anyValid) showToast(t('profileNoValid'), 'info');
    }
    if (profileState.hoverIndex != null && profileState.hoverIndex >= profileState.data.N) {
        profileState.hoverIndex = null;
    }
    resetProfileYView();
    clearProfileMeasurePts();
    renderProfileChart();
    drawProfileOverlay();
}

/** 剖面線最短有效長度（影像：1 px；點雲：約 3 螢幕像素的世界長度） */
function profileMinLineLen() {
    return profileState.space === 'world' ? 3 * scatterView.worldPerPx : 1;
}

/** 點擊落在 viewer 內的 overlay UI（面板／工具列）時，不視為圖面繪線 */
function isViewerOverlayUi(el) {
    return !!(el && el.closest && (
        el.closest('.profile-panel') ||
        el.closest('.measure-panel') ||
        el.closest('.viewer-cursor-toolbar')
    ));
}

// 在影像/點雲上拉線，或拖曳既有剖面線
viewerEl.addEventListener('mousedown', (e) => {
    if (view3dActive) return;
    if (cursorMode !== 'profile') return;
    if (e.button !== 0) return;
    if (!currentDataset) return;
    if (isViewerOverlayUi(e.target)) return;
    if (consumeViewerMarkDelete(e)) return;
    {
        const rect = viewerEl.getBoundingClientRect();
        const mx = e.clientX - rect.left, my = e.clientY - rect.top;
        if (profileLinePointer(mx, my) === 'body' && !profileHitAt(mx, my)) {
            e.preventDefault();
            return;
        }
    }

    const scatter = isPcdScatterDataset(currentDataset);
    profileState.space = scatter ? 'world' : 'image';
    // 點雲：若尚未設定帶寬，預設為約 8 螢幕像素對應的世界寬度
    if (scatter && !(profileState.halfW > 0)) {
        profileState.halfW = 8 * scatterView.worldPerPx;
    }

    // 已有剖面線：優先進入編輯（拖端點或平移整線）
    if (profileState.line && profileState.data) {
        const hit = profileHitTest(e.clientX, e.clientY);
        if (hit) {
            profileState.editMode = hit;
            profileState.editStart = {
                pt: profileMouseToPt(e.clientX, e.clientY),
                line: { ...profileState.line },
            };
            viewerEl.style.cursor = hit === 'move' ? 'grabbing' : 'crosshair';
            e.preventDefault();
            return;
        }
    }

    const p = profileMouseToPt(e.clientX, e.clientY);
    profileState.drawing = true;
    profileState.editMode = null;
    profileState.editStart = null;
    profileState.line = { x0: p.x, y0: p.y, x1: p.x, y1: p.y };
    profileState.data = null;
    profileState.geom = null;
    profileState.hoverIndex = null;
    clearProfileMeasurePts();
    profileTip.classList.remove('show');
    drawProfileOverlay();
    e.preventDefault();
});

viewerEl.addEventListener('mousemove', (e) => {
    if (view3dActive || cursorMode !== 'profile') return;
    if (profileState.drawing || profileState.editMode) return;
    if (!profileState.line || !profileState.data) {
        viewerEl.style.cursor = '';
        return;
    }
    const hit = profileHitTest(e.clientX, e.clientY);
    if (hit === 'ep0' || hit === 'ep1') viewerEl.style.cursor = 'pointer';
    else if (hit === 'move') viewerEl.style.cursor = 'move';
    else viewerEl.style.cursor = '';
});

window.addEventListener('mousemove', (e) => {
    if (profileState.editMode && profileState.editStart) {
        const p = profileMouseToPt(e.clientX, e.clientY);
        const s = profileState.editStart;
        const dx = p.x - s.pt.x, dy = p.y - s.pt.y;
        if (profileState.editMode === 'ep0') {
            let L = { ...profileState.line, x0: s.line.x0 + dx, y0: s.line.y0 + dy };
            if (profileState.space === 'image') L = clampProfileLine(L);
            profileState.line = L;
        } else if (profileState.editMode === 'ep1') {
            let L = { ...profileState.line, x1: s.line.x1 + dx, y1: s.line.y1 + dy };
            if (profileState.space === 'image') L = clampProfileLine(L);
            profileState.line = L;
        } else if (profileState.editMode === 'move') {
            let L = {
                x0: s.line.x0 + dx, y0: s.line.y0 + dy,
                x1: s.line.x1 + dx, y1: s.line.y1 + dy,
            };
            if (profileState.space === 'image') L = clampProfileLine(L);
            profileState.line = L;
        }
        drawProfileOverlay();
        return;
    }
    if (!profileState.drawing) return;
    const p = profileMouseToPt(e.clientX, e.clientY);
    profileState.line.x1 = p.x;
    profileState.line.y1 = p.y;
    drawProfileOverlay();
});

window.addEventListener('mouseup', () => {
    if (profileState.editMode) {
        const L = profileState.line;
        const revert = profileState.editStart && profileState.editStart.line;
        if (!L || Math.hypot(L.x1 - L.x0, L.y1 - L.y0) < profileMinLineLen()) {
            if (revert) profileState.line = { ...profileState.editStart.line };
        } else {
            recomputeProfile();
        }
        profileState.editMode = null;
        profileState.editStart = null;
        viewerEl.style.cursor = '';
        drawProfileOverlay();
        return;
    }
    if (!profileState.drawing) return;
    profileState.drawing = false;
    const L = profileState.line;
    const lineLen = Math.hypot(L.x1 - L.x0, L.y1 - L.y0);
    if (lineLen < profileMinLineLen()) {
        // 太短視為取消
        profileState.line = null;
        profilePanel.classList.remove('show');
        if (profileBandWrap) profileBandWrap.style.display = 'none';
        if (profileChartStyleWrap) profileChartStyleWrap.style.display = 'none';
        drawProfileOverlay();
        return;
    }
    if (profileState.space === 'world') {
        profileBandInput.value = formatValue(profileState.halfW * 2);
    }
    recomputeProfile();
});

// 調整帶寬 → 重新取樣（僅點雲）
profileBandInput.addEventListener('input', () => {
    if (profileState.space !== 'world' || !profileState.line) return;
    const full = parseFloat(profileBandInput.value);
    if (!Number.isFinite(full) || full < 0) return;
    profileState.halfW = full / 2;
    recomputeProfile();
});


/* ---------- 測量工具（兩點距離 / 區域統計） ---------- */

const measurePanel     = document.getElementById('measurePanel');
const measureMeta      = document.getElementById('measureMeta');
const measureTitleEl   = document.getElementById('measureTitle');
const measureClearBtn  = document.getElementById('measureClear');

const MEASURE_HIT_RADIUS = 10;

const measureState = {
    space: 'image',
    distDrawing: false,
    distLine: null,
    distEditMode: null,
    distEditStart: null,
    areaDrawing: false,
    areaRect: null,
    areaStats: null,
    areaEditMode: null,
    areaEditStart: null,
    distHover: null, // 'body' | 'delete' | null
};

function overlaySpaceForDataset() {
    return isPcdScatterDataset(currentDataset) ? 'world' : 'image';
}

function overlayMouseToPt(clientX, clientY) {
    const rect = viewerEl.getBoundingClientRect();
    const mx = clientX - rect.left, my = clientY - rect.top;
    if (isPcdScatterDataset(currentDataset)) {
        const w = scatterScreenToWorld(mx, my);
        return { x: w.wx, y: w.wy };
    }
    return clampToImage(viewerToImgPx(mx, my));
}

function overlayPtToScreen(px, py, space) {
    if (space === 'world') {
        const s = scatterWorldToScreen(px, py);
        return { x: s.sx, y: s.sy };
    }
    return imgToViewerPx(px, py);
}

function measureMinLineLen() {
    return measureState.space === 'world' ? 3 * scatterView.worldPerPx : 1;
}

function measureMinRectSize() {
    return measureState.space === 'world' ? 3 * scatterView.worldPerPx : 1;
}

function normalizeMeasureRect(r) {
    return {
        x0: Math.min(r.x0, r.x1), y0: Math.min(r.y0, r.y1),
        x1: Math.max(r.x0, r.x1), y1: Math.max(r.y0, r.y1),
    };
}

function clampMeasureLine(L) {
    const p0 = clampToImage({ x: L.x0, y: L.y0 });
    const p1 = clampToImage({ x: L.x1, y: L.y1 });
    return { x0: p0.x, y0: p0.y, x1: p1.x, y1: p1.y };
}

function clampMeasureRect(r) {
    const p0 = clampToImage({ x: r.x0, y: r.y0 });
    const p1 = clampToImage({ x: r.x1, y: r.y1 });
    return { x0: p0.x, y0: p0.y, x1: p1.x, y1: p1.y };
}

function sampleOverlayValue(x, y, space) {
    if (space === 'world') {
        const s = scatterWorldToScreen(x, y);
        const idx = findNearestPcdPoint(currentDataset, s.sx, s.sy);
        return idx != null ? currentDataset.z[idx] : NaN;
    }
    const { width, height, data } = currentDataset;
    const px = Math.round(x), py = Math.round(y);
    if (px < 0 || py < 0 || px >= width || py >= height) return NaN;
    return data[py * width + px];
}

function computeMeasureDistance(line) {
    const dx = line.x1 - line.x0, dy = line.y1 - line.y0;
    return {
        dist: Math.hypot(dx, dy),
        dx, dy,
        v0: sampleOverlayValue(line.x0, line.y0, measureState.space),
        v1: sampleOverlayValue(line.x1, line.y1, measureState.space),
    };
}

/**
 * 影像量測實長間距：依 header xlength/ylength 換算；單位優先 xunit，其次 yunit。
 * @returns {{dx:number,dy:number,unit:string}|null}
 */
function measureWorldSpacing(dataset) {
    if (!dataset || isPcdScatterDataset(dataset)) return null;
    const header = dataset.header || {};
    const xl = Number(header.xlength ?? header['x-length']);
    const yl = Number(header.ylength ?? header['y-length']);
    if (!(xl > 0) || !(yl > 0)) return null;
    const xu = String(header.xunit ?? header['x-unit'] ?? '').replace(/[\[\]]/g, '').trim();
    const yu = String(header.yunit ?? header['y-unit'] ?? '').replace(/[\[\]]/g, '').trim();
    return {
        dx: xl / Math.max(1, dataset.width - 1),
        dy: yl / Math.max(1, dataset.height - 1),
        unit: xu || yu || '',
    };
}

/** XY 長度單位標籤：優先 xunit，其次 yunit；皆無則「無單位」 */
function measureXyUnitLabel(dataset) {
    if (!dataset) return t('measureNoUnit');
    const xu = headerUnit('xunit', dataset);
    const yu = headerUnit('yunit', dataset);
    return xu || yu || t('measureNoUnit');
}

/**
 * 影像量測實長文字（數值 + 單位）；無法依 xlength/ylength 換算時回傳 ''。
 * 無 xunit/yunit 時單位顯示為「無單位」。
 */
function formatMeasureWorldText(dxPx, dyPx, dataset) {
    const world = measureWorldSpacing(dataset);
    if (!world) return '';
    const length = Math.hypot(dxPx * world.dx, dyPx * world.dy);
    return formatValue(length) + ' ' + (world.unit || t('measureNoUnit'));
}

function computeAreaStats(rect) {
    const n = normalizeMeasureRect(rect);
    const space = measureState.space;

    if (space === 'world') {
        const { x, y, z } = currentDataset;
        const len = z.length;
        let count = 0, valid = 0, sum = 0, sumSq = 0, min = Infinity, max = -Infinity;
        for (let i = 0; i < len; i++) {
            if (x[i] < n.x0 || x[i] > n.x1 || y[i] < n.y0 || y[i] > n.y1) continue;
            count++;
            const v = z[i];
            if (!Number.isFinite(v)) continue;
            valid++;
            sum += v;
            sumSq += v * v;
            if (v < min) min = v;
            if (v > max) max = v;
        }
        const mean = valid > 0 ? sum / valid : NaN;
        const std = valid > 1 ? Math.sqrt(Math.max(0, (sumSq - sum * sum / valid) / (valid - 1))) : (valid === 1 ? 0 : NaN);
        if (valid === 0) { min = NaN; max = NaN; }
        return {
            count, valid, min, max, mean, std,
            w: n.x1 - n.x0, h: n.y1 - n.y0,
            scatter: true,
        };
    }

    const { width, height, data } = currentDataset;
    const ix0 = Math.max(0, Math.floor(n.x0));
    const ix1 = Math.min(width - 1, Math.ceil(n.x1));
    const iy0 = Math.max(0, Math.floor(n.y0));
    const iy1 = Math.min(height - 1, Math.ceil(n.y1));
    let count = 0, valid = 0, sum = 0, sumSq = 0, min = Infinity, max = -Infinity;
    for (let py = iy0; py <= iy1; py++) {
        for (let px = ix0; px <= ix1; px++) {
            count++;
            const v = data[py * width + px];
            if (!Number.isFinite(v)) continue;
            valid++;
            sum += v;
            sumSq += v * v;
            if (v < min) min = v;
            if (v > max) max = v;
        }
    }
    const mean = valid > 0 ? sum / valid : NaN;
    const std = valid > 1 ? Math.sqrt(Math.max(0, (sumSq - sum * sum / valid) / (valid - 1))) : (valid === 1 ? 0 : NaN);
    if (valid === 0) { min = NaN; max = NaN; }
    return {
        count, valid, min, max, mean, std,
        w: ix1 - ix0 + 1, h: iy1 - iy0 + 1,
        scatter: false,
    };
}

function updateMeasurePanel() {
    if (!measurePanel || !measureMeta) return;
    if (measureTitleEl) {
        measureTitleEl.textContent = cursorMode === 'area' ? t('cursorArea')
            : cursorMode === 'measure' ? t('cursorMeasure') : t('measureTitle');
    }

    let show = false;
    let meta = '';

    if (cursorMode === 'measure' && measureState.distLine) {
        const L = measureState.distLine;
        const d = computeMeasureDistance(L);
        if (measureState.space === 'world') {
            meta = `${t('measureDist')}: ${formatValue(d.dist)} ${measureXyUnitLabel(currentDataset)} · ` +
                `${t('measureDelta')}X: ${formatValue(d.dx)} · ${t('measureDelta')}Y: ${formatValue(d.dy)}`;
        } else {
            meta = `${t('measureDist')}: ${formatValue(d.dist)} ${t('measureUnitPx')} · ` +
                `${t('measureDelta')}X: ${formatValue(d.dx)} · ${t('measureDelta')}Y: ${formatValue(d.dy)}`;
            const worldText = formatMeasureWorldText(d.dx, d.dy, currentDataset);
            if (worldText) meta += ` · ${t('measureWorld')}: ${worldText}`;
        }
        if (Number.isFinite(d.v0) || Number.isFinite(d.v1)) {
            meta += ` · V₀: ${formatValue(d.v0)} · V₁: ${formatValue(d.v1)}`;
        }
        show = true;
    } else if (cursorMode === 'area' && measureState.areaStats) {
        const s = measureState.areaStats;
        const countLabel = s.scatter ? t('measureAreaPoints') : t('measureAreaPixels');
        meta = `${countLabel}: ${s.count} · ${t('measureAreaValid')}: ${s.valid} · ` +
            `${t('measureAreaSize')}: ${formatValue(s.w)}×${formatValue(s.h)} · ` +
            `Min: ${formatValue(s.min)} · Max: ${formatValue(s.max)} · ` +
            `${t('measureMean')}: ${formatValue(s.mean)} · ${t('measureStd')}: ${formatValue(s.std)}`;
        show = true;
    }

    measureMeta.textContent = meta;
    measurePanel.classList.toggle('show', show);
}

function clearMeasureDistance() {
    measureState.distDrawing = false;
    measureState.distLine = null;
    measureState.distEditMode = null;
    measureState.distEditStart = null;
    measureState.distHover = null;
    updateMeasurePanel();
    drawProfileOverlay();
}

function clearMeasureArea() {
    measureState.areaDrawing = false;
    measureState.areaRect = null;
    measureState.areaStats = null;
    measureState.areaEditMode = null;
    measureState.areaEditStart = null;
    updateMeasurePanel();
    drawProfileOverlay();
}

/** 清除圖上所有量測標記（剖面／距離／區域） */
function clearAllViewerMarks() {
    clearProfile();
    clearMeasureDistance();
    clearMeasureArea();
    viewerEl.style.cursor = '';
}

function measureDistHitAt(mx, my) {
    const L = measureState.distLine;
    if (!L) return null;
    const space = measureState.space;
    const a = overlayPtToScreen(L.x0, L.y0, space);
    const b = overlayPtToScreen(L.x1, L.y1, space);
    const r = MEASURE_HIT_RADIUS;
    if (Math.hypot(mx - a.x, my - a.y) <= r) return 'ep0';
    if (Math.hypot(mx - b.x, my - b.y) <= r) return 'ep1';
    const dx = b.x - a.x, dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    if (len2 > 0) {
        let t = ((mx - a.x) * dx + (my - a.y) * dy) / len2;
        if (t < 0) t = 0; else if (t > 1) t = 1;
        if (Math.hypot(mx - (a.x + t * dx), my - (a.y + t * dy)) <= r) return 'move';
    }
    return null;
}

function measureDistHitTest(clientX, clientY) {
    const rect = viewerEl.getBoundingClientRect();
    return measureDistHitAt(clientX - rect.left, clientY - rect.top);
}

function measureDistDecor(ctx) {
    const L = measureState.distLine;
    if (!L) return null;
    const rect = viewerEl.getBoundingClientRect();
    const space = measureState.space;
    const a = overlayPtToScreen(L.x0, L.y0, space);
    const b = overlayPtToScreen(L.x1, L.y1, space);
    const d = computeMeasureDistance(L);
    const labels = space === 'world'
        ? [`${formatValue(d.dist)} ${measureXyUnitLabel(currentDataset)}`]
        : [`${formatValue(d.dist)} ${t('measureUnitPx')}`];
    if (space !== 'world') {
        const worldText = formatMeasureWorldText(d.dx, d.dy, currentDataset);
        if (worldText) labels.push(worldText);
    }
    ctx.save();
    ctx.font = '12px Consolas, monospace';
    let boxW = 0;
    for (const label of labels) boxW = Math.max(boxW, ctx.measureText(label).width);
    ctx.restore();
    boxW += 10;
    const boxH = labels.length * 16 + 4;
    const midX = (a.x + b.x) * 0.5, midY = (a.y + b.y) * 0.5;
    const labelBox = { x: midX - boxW * 0.5, y: midY - boxH - 6, w: boxW, h: boxH };
    const anchor = markRightmostAnchor([
        { x: a.x, y: a.y, clearance: 12 },
        { x: b.x, y: b.y, clearance: 12 },
        { x: labelBox.x + labelBox.w, y: labelBox.y + labelBox.h / 2, clearance: 0 },
    ]);
    const attached = markAttachDeleteButton(anchor.x, anchor.y, anchor.clearance, rect.width, rect.height);
    return { a, b, labels, text: labels.join(' / '), labelBox, button: attached.button, bridge: attached.bridge };
}

function measureDistPointer(mx, my) {
    if (!measureState.distLine || measureState.distDrawing || measureState.distEditMode) return null;
    if (!currentDataset || !overlayEl) return null;
    const decor = measureDistDecor(overlayEl.getContext('2d'));
    if (!decor) return null;
    if (markPointInBox(mx, my, decor.button, 3)) return 'delete';
    if (markPointInBox(mx, my, decor.bridge, 0)) return 'body';
    if (markPointInBox(mx, my, decor.labelBox, 2)) return 'body';
    if (measureDistHitAt(mx, my)) return 'body';
    return null;
}

function measureAreaHitTest(clientX, clientY) {
    const R = measureState.areaRect;
    if (!R || !measureState.areaStats) return null;
    const rect = viewerEl.getBoundingClientRect();
    const mx = clientX - rect.left, my = clientY - rect.top;
    const space = measureState.space;
    const n = normalizeMeasureRect(R);
    const corners = [
        { id: 'tl', x: n.x0, y: n.y0 },
        { id: 'tr', x: n.x1, y: n.y0 },
        { id: 'bl', x: n.x0, y: n.y1 },
        { id: 'br', x: n.x1, y: n.y1 },
    ];
    for (const c of corners) {
        const s = overlayPtToScreen(c.x, c.y, space);
        if (Math.hypot(mx - s.x, my - s.y) <= MEASURE_HIT_RADIUS) return c.id;
    }
    const tl = overlayPtToScreen(n.x0, n.y0, space);
    const br = overlayPtToScreen(n.x1, n.y1, space);
    const minX = Math.min(tl.x, br.x), maxX = Math.max(tl.x, br.x);
    const minY = Math.min(tl.y, br.y), maxY = Math.max(tl.y, br.y);
    if (mx >= minX && mx <= maxX && my >= minY && my <= maxY) return 'move';
    return null;
}

function drawMeasureDistOverlay(ctx) {
    const decor = measureDistDecor(ctx);
    if (!decor) return;
    const a = decor.a, b = decor.b;

    ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
    ctx.strokeStyle = 'rgba(0,0,0,0.6)'; ctx.lineWidth = 4; ctx.stroke();
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
    ctx.strokeStyle = '#3ecf8e'; ctx.lineWidth = 2; ctx.stroke();

    for (const p of [a, b]) {
        ctx.beginPath(); ctx.arc(p.x, p.y, 4, 0, Math.PI * 2);
        ctx.fillStyle = '#3ecf8e'; ctx.fill();
        ctx.lineWidth = 1.5; ctx.strokeStyle = '#fff'; ctx.stroke();
    }

    const box = decor.labelBox;
    const labels = decor.labels || [decor.text];
    ctx.font = '12px Consolas, monospace';
    ctx.fillStyle = 'rgba(0,0,0,0.72)';
    ctx.fillRect(box.x, box.y, box.w, box.h);
    ctx.fillStyle = '#3ecf8e';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    labels.forEach((label, index) => {
        ctx.fillText(label, box.x + box.w / 2, box.y + 10 + index * 16);
    });
    ctx.textAlign = 'left';

    if (measureState.distHover && !measureState.distDrawing && !measureState.distEditMode) {
        drawMarkDeleteButton(ctx, decor.button, measureState.distHover === 'delete');
    }
}

function drawMeasureAreaOverlay(ctx) {
    const R = normalizeMeasureRect(measureState.areaRect);
    const space = measureState.space;
    const tl = overlayPtToScreen(R.x0, R.y0, space);
    const tr = overlayPtToScreen(R.x1, R.y0, space);
    const br = overlayPtToScreen(R.x1, R.y1, space);
    const bl = overlayPtToScreen(R.x0, R.y1, space);

    ctx.beginPath();
    ctx.moveTo(tl.x, tl.y); ctx.lineTo(tr.x, tr.y);
    ctx.lineTo(br.x, br.y); ctx.lineTo(bl.x, bl.y); ctx.closePath();
    ctx.fillStyle = 'rgba(255, 180, 74, 0.15)';
    ctx.fill();
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = 'rgba(255, 180, 74, 0.85)'; ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.setLineDash([]);

    for (const p of [tl, tr, br, bl]) {
        ctx.beginPath(); ctx.arc(p.x, p.y, 4, 0, Math.PI * 2);
        ctx.fillStyle = '#ffb84a'; ctx.fill();
        ctx.lineWidth = 1.5; ctx.strokeStyle = '#fff'; ctx.stroke();
    }
}

function finishMeasureDistance() {
    const L = measureState.distLine;
    if (!L || Math.hypot(L.x1 - L.x0, L.y1 - L.y0) < measureMinLineLen()) {
        clearMeasureDistance();
        return;
    }
    updateMeasurePanel();
    drawProfileOverlay();
}

function finishMeasureArea() {
    const R = measureState.areaRect;
    if (!R) { clearMeasureArea(); return; }
    const n = normalizeMeasureRect(R);
    if ((n.x1 - n.x0) < measureMinRectSize() || (n.y1 - n.y0) < measureMinRectSize()) {
        clearMeasureArea();
        return;
    }
    measureState.areaRect = n;
    measureState.areaStats = computeAreaStats(n);
    if (measureState.areaStats.valid === 0) showToast(t('measureAreaEmpty'), 'info');
    updateMeasurePanel();
    drawProfileOverlay();
}

if (measureClearBtn) {
    measureClearBtn.addEventListener('click', () => {
        if (cursorMode === 'area') clearMeasureArea();
        else clearMeasureDistance();
    });
}

viewerEl.addEventListener('mousedown', (e) => {
    if (view3dActive) return;
    if (cursorMode !== 'measure') return;
    if (e.button !== 0) return;
    if (!currentDataset) return;
    if (isViewerOverlayUi(e.target)) return;
    if (consumeViewerMarkDelete(e)) return;
    {
        const rect = viewerEl.getBoundingClientRect();
        const mx = e.clientX - rect.left, my = e.clientY - rect.top;
        if (measureDistPointer(mx, my) === 'body' && !measureDistHitAt(mx, my)) {
            e.preventDefault();
            return;
        }
    }

    measureState.space = overlaySpaceForDataset();

    if (measureState.distLine) {
        const hit = measureDistHitTest(e.clientX, e.clientY);
        if (hit) {
            measureState.distEditMode = hit;
            measureState.distEditStart = {
                pt: overlayMouseToPt(e.clientX, e.clientY),
                line: { ...measureState.distLine },
            };
            viewerEl.style.cursor = hit === 'move' ? 'grabbing' : 'crosshair';
            e.preventDefault();
            return;
        }
    }

    const p = overlayMouseToPt(e.clientX, e.clientY);
    measureState.distDrawing = true;
    measureState.distEditMode = null;
    measureState.distEditStart = null;
    measureState.distLine = { x0: p.x, y0: p.y, x1: p.x, y1: p.y };
    updateMeasurePanel();
    drawProfileOverlay();
    e.preventDefault();
});

viewerEl.addEventListener('mousedown', (e) => {
    if (view3dActive) return;
    if (cursorMode !== 'area') return;
    if (e.button !== 0) return;
    if (!currentDataset) return;
    if (isViewerOverlayUi(e.target)) return;

    measureState.space = overlaySpaceForDataset();

    if (measureState.areaRect && measureState.areaStats) {
        const hit = measureAreaHitTest(e.clientX, e.clientY);
        if (hit) {
            measureState.areaEditMode = hit;
            measureState.areaEditStart = {
                pt: overlayMouseToPt(e.clientX, e.clientY),
                rect: { ...measureState.areaRect },
            };
            viewerEl.style.cursor = hit === 'move' ? 'grabbing' : 'crosshair';
            e.preventDefault();
            return;
        }
    }

    const p = overlayMouseToPt(e.clientX, e.clientY);
    measureState.areaDrawing = true;
    measureState.areaEditMode = null;
    measureState.areaEditStart = null;
    measureState.areaRect = { x0: p.x, y0: p.y, x1: p.x, y1: p.y };
    measureState.areaStats = null;
    updateMeasurePanel();
    drawProfileOverlay();
    e.preventDefault();
});

viewerEl.addEventListener('mousemove', (e) => {
    if (view3dActive) return;
    if (profileState.drawing || profileState.editMode) return;
    if (measureState.distDrawing || measureState.distEditMode
        || measureState.areaDrawing || measureState.areaEditMode) return;

    if (cursorMode === 'measure' && measureState.distLine && !measureState.distDrawing) {
        const hit = measureDistHitTest(e.clientX, e.clientY);
        if (hit === 'ep0' || hit === 'ep1') viewerEl.style.cursor = 'pointer';
        else if (hit === 'move') viewerEl.style.cursor = 'move';
        else viewerEl.style.cursor = '';
        return;
    }
    if (cursorMode === 'area' && measureState.areaRect && measureState.areaStats && !measureState.areaDrawing) {
        const hit = measureAreaHitTest(e.clientX, e.clientY);
        if (hit && hit !== 'move') viewerEl.style.cursor = 'nwse-resize';
        else if (hit === 'move') viewerEl.style.cursor = 'move';
        else viewerEl.style.cursor = '';
    }
});

function consumeViewerMarkDelete(e) {
    if (!e || e.button !== 0 || view3dActive || !currentDataset) return false;
    const rect = viewerEl.getBoundingClientRect();
    const mx = e.clientX - rect.left, my = e.clientY - rect.top;
    const dist = measureDistPointer(mx, my);
    const line = profileLinePointer(mx, my);
    if (dist !== 'delete' && line !== 'delete') return false;
    if (dist === 'delete') {
        measureState.distHover = null;
        clearMeasureDistance();
    }
    if (line === 'delete') {
        profileState.lineHover = null;
        clearProfile();
    }
    e.preventDefault();
    e.stopPropagation();
    return true;
}

function refreshViewerMarkHover(e) {
    if (view3dActive || !currentDataset || !viewerEl) return;
    const busy = panning || profileState.drawing || profileState.editMode
        || measureState.distDrawing || measureState.distEditMode
        || measureState.areaDrawing || measureState.areaEditMode;
    if (busy) {
        if (measureState.distHover || profileState.lineHover) {
            measureState.distHover = null;
            profileState.lineHover = null;
            if (canvasEl.style.cursor === 'pointer') canvasEl.style.cursor = '';
            drawProfileOverlay();
        }
        return;
    }
    if (isViewerOverlayUi(e.target)) {
        if (measureState.distHover || profileState.lineHover) {
            measureState.distHover = null;
            profileState.lineHover = null;
            if (canvasEl.style.cursor === 'pointer') canvasEl.style.cursor = '';
            drawProfileOverlay();
        }
        return;
    }
    const rect = viewerEl.getBoundingClientRect();
    const mx = e.clientX - rect.left, my = e.clientY - rect.top;
    const inside = mx >= 0 && my >= 0 && mx <= rect.width && my <= rect.height;
    const dist = inside ? measureDistPointer(mx, my) : null;
    const line = inside ? profileLinePointer(mx, my) : null;
    const changed = measureState.distHover !== dist || profileState.lineHover !== line;
    measureState.distHover = dist;
    profileState.lineHover = line;
    if (changed) drawProfileOverlay();
    if (dist === 'delete' || line === 'delete') {
        viewerEl.style.cursor = 'pointer';
        canvasEl.style.cursor = 'pointer';
    } else if (canvasEl.style.cursor === 'pointer') {
        canvasEl.style.cursor = '';
    }
}

viewerEl.addEventListener('mousemove', refreshViewerMarkHover);
viewerEl.addEventListener('mouseleave', () => {
    if (!measureState.distHover && !profileState.lineHover) return;
    measureState.distHover = null;
    profileState.lineHover = null;
    if (canvasEl && canvasEl.style.cursor === 'pointer') canvasEl.style.cursor = '';
    drawProfileOverlay();
});

window.addEventListener('mousemove', (e) => {
    if (measureState.distEditMode && measureState.distEditStart) {
        const p = overlayMouseToPt(e.clientX, e.clientY);
        const s = measureState.distEditStart;
        const dx = p.x - s.pt.x, dy = p.y - s.pt.y;
        let L;
        if (measureState.distEditMode === 'ep0') {
            L = { ...measureState.distLine, x0: s.line.x0 + dx, y0: s.line.y0 + dy };
        } else if (measureState.distEditMode === 'ep1') {
            L = { ...measureState.distLine, x1: s.line.x1 + dx, y1: s.line.y1 + dy };
        } else {
            L = {
                x0: s.line.x0 + dx, y0: s.line.y0 + dy,
                x1: s.line.x1 + dx, y1: s.line.y1 + dy,
            };
        }
        if (measureState.space === 'image') L = clampMeasureLine(L);
        measureState.distLine = L;
        updateMeasurePanel();
        drawProfileOverlay();
        return;
    }
    if (measureState.areaEditMode && measureState.areaEditStart) {
        const p = overlayMouseToPt(e.clientX, e.clientY);
        const s = measureState.areaEditStart;
        const dx = p.x - s.pt.x, dy = p.y - s.pt.y;
        let R = { ...s.rect };
        if (measureState.areaEditMode === 'move') {
            R = { x0: s.rect.x0 + dx, y0: s.rect.y0 + dy, x1: s.rect.x1 + dx, y1: s.rect.y1 + dy };
        } else if (measureState.areaEditMode === 'tl') {
            R = { x0: p.x, y0: p.y, x1: s.rect.x1, y1: s.rect.y1 };
        } else if (measureState.areaEditMode === 'tr') {
            R = { x0: s.rect.x0, y0: p.y, x1: p.x, y1: s.rect.y1 };
        } else if (measureState.areaEditMode === 'bl') {
            R = { x0: p.x, y0: s.rect.y0, x1: s.rect.x1, y1: p.y };
        } else if (measureState.areaEditMode === 'br') {
            R = { x0: s.rect.x0, y0: s.rect.y0, x1: p.x, y1: p.y };
        }
        if (measureState.space === 'image') R = clampMeasureRect(R);
        measureState.areaRect = R;
        measureState.areaStats = computeAreaStats(R);
        updateMeasurePanel();
        drawProfileOverlay();
        return;
    }
    if (measureState.distDrawing) {
        const p = overlayMouseToPt(e.clientX, e.clientY);
        measureState.distLine.x1 = p.x;
        measureState.distLine.y1 = p.y;
        updateMeasurePanel();
        drawProfileOverlay();
        return;
    }
    if (measureState.areaDrawing) {
        const p = overlayMouseToPt(e.clientX, e.clientY);
        measureState.areaRect.x1 = p.x;
        measureState.areaRect.y1 = p.y;
        drawProfileOverlay();
        return;
    }
});

window.addEventListener('mouseup', () => {
    if (measureState.distEditMode) {
        const L = measureState.distLine;
        const revert = measureState.distEditStart && measureState.distEditStart.line;
        if (!L || Math.hypot(L.x1 - L.x0, L.y1 - L.y0) < measureMinLineLen()) {
            if (revert) measureState.distLine = { ...revert };
        }
        measureState.distEditMode = null;
        measureState.distEditStart = null;
        viewerEl.style.cursor = '';
        updateMeasurePanel();
        drawProfileOverlay();
        return;
    }
    if (measureState.areaEditMode) {
        const revert = measureState.areaEditStart && measureState.areaEditStart.rect;
        const R = measureState.areaRect;
        const n = R ? normalizeMeasureRect(R) : null;
        if (!n || (n.x1 - n.x0) < measureMinRectSize() || (n.y1 - n.y0) < measureMinRectSize()) {
            if (revert) {
                measureState.areaRect = { ...revert };
                measureState.areaStats = computeAreaStats(revert);
            } else {
                measureState.areaRect = null;
                measureState.areaStats = null;
            }
        } else {
            measureState.areaRect = n;
            measureState.areaStats = computeAreaStats(n);
        }
        measureState.areaEditMode = null;
        measureState.areaEditStart = null;
        viewerEl.style.cursor = '';
        updateMeasurePanel();
        drawProfileOverlay();
        return;
    }
    if (measureState.distDrawing) {
        measureState.distDrawing = false;
        finishMeasureDistance();
        return;
    }
    if (measureState.areaDrawing) {
        measureState.areaDrawing = false;
        finishMeasureArea();
    }
});


const modeIndicator = document.getElementById('modeIndicator');
const modeIndicatorLabel = document.getElementById('modeIndicatorLabel');
const viewerCursorToolbar = document.getElementById('viewerCursorToolbar');
const CURSOR_MODE_BTNS = '#cursorToggle button[data-cursor], #viewerCursorToolbar button[data-cursor]';

/** 同步頂部與浮空工具列的滑鼠模式按鈕 active 狀態 */
function syncCursorModeButtons(mode) {
    document.querySelectorAll(CURSOR_MODE_BTNS).forEach(b => {
        b.classList.toggle('active', b.getAttribute('data-cursor') === mode);
    });
}

/** 更新左上角「目前滑鼠模式」標章與右側浮空工具列（僅在 2D 且已載入資料時顯示） */
function updateModeIndicator() {
    const in3d = (typeof view3dActive !== 'undefined') && view3dActive;
    const showTools = !!currentDataset && !in3d;

    if (modeIndicator && modeIndicatorLabel) {
        const key = cursorMode === 'inspect' ? 'modeBadgeInspect'
                  : cursorMode === 'profile' ? 'modeBadgeProfile'
                  : cursorMode === 'measure' ? 'modeBadgeMeasure'
                  : cursorMode === 'area' ? 'modeBadgeArea'
                  : 'modeBadgePan';
        modeIndicatorLabel.textContent = t(key);
        modeIndicator.classList.toggle('show', showTools);
    }
    if (viewerCursorToolbar) {
        viewerCursorToolbar.classList.toggle('show', showTools);
    }
}

/** 切換鼠標模式 */
function applyCursorMode(mode, opts) {
    opts = opts || {};
    if (mode !== 'pan' && mode !== 'inspect' && mode !== 'profile'
        && mode !== 'measure' && mode !== 'area') mode = 'pan';

    cursorMode = mode;
    setUserPref('cursorMode', mode);

    syncCursorModeButtons(mode);

    // Canvas 鼠標樣式
    canvasEl.classList.toggle('inspect-mode', mode === 'inspect');
    canvasEl.classList.toggle('profile-mode', mode === 'profile');
    canvasEl.classList.toggle('measure-mode', mode === 'measure');
    canvasEl.classList.toggle('area-mode', mode === 'area');
    viewerEl.classList.toggle('profile-mode', mode === 'profile');
    viewerEl.classList.toggle('measure-mode', mode === 'measure');
    viewerEl.classList.toggle('area-mode', mode === 'area');

    // 切離 inspect 模式時隱藏數值顯示器
    if (mode !== 'inspect') {
        valueIndicator.classList.remove('show');
    }

    // 切換模式時結束任何尚未結束的平移
    if (panning) {
        panning = false;
        canvasEl.classList.remove('grabbing');
    }

    // 進入剖面模式時顯示提示；離開時取消任何進行中的拉線或編輯
    if (mode === 'profile' && !opts.silent) {
        const hint = isPcdScatterDataset(currentDataset) ? 'profileHintScatter' : 'profileHint';
        showToast(t(hint), 'info');
    } else if (profileState.drawing || profileState.editMode) {
        profileState.drawing = false;
        profileState.editMode = null;
        profileState.editStart = null;
        viewerEl.style.cursor = '';
    }

    if (mode === 'measure' && !opts.silent) {
        const hint = isPcdScatterDataset(currentDataset) ? 'measureHintScatter' : 'measureHint';
        showToast(t(hint), 'info');
    } else if (measureState.distDrawing || measureState.distEditMode) {
        measureState.distDrawing = false;
        measureState.distEditMode = null;
        measureState.distEditStart = null;
        viewerEl.style.cursor = '';
    }

    if (mode === 'area' && !opts.silent) {
        const hint = isPcdScatterDataset(currentDataset) ? 'areaHintScatter' : 'areaHint';
        showToast(t(hint), 'info');
    } else if (measureState.areaDrawing || measureState.areaEditMode) {
        measureState.areaDrawing = false;
        measureState.areaEditMode = null;
        measureState.areaEditStart = null;
        viewerEl.style.cursor = '';
    }

    if (typeof updateMeasurePanel === 'function') updateMeasurePanel();
    updateModeIndicator();
}

// 鼠標模式切換按鈕事件（頂部工具列 + 圖像區浮空工具列）
// 剖面／測量／區域統計已啟用時再按一次，回到拖曳模式
document.querySelectorAll(CURSOR_MODE_BTNS).forEach(btn => {
    btn.addEventListener('click', () => {
        const mode = btn.getAttribute('data-cursor');
        const toggleOff = (mode === 'profile' || mode === 'measure' || mode === 'area')
            && cursorMode === mode;
        applyCursorMode(toggleOff ? 'pan' : mode);
    });
});

document.querySelectorAll('.viewer-clear-marks-btn').forEach(btn => {
    btn.addEventListener('click', () => {
        clearAllViewerMarks();
    });
});

// Max/Min 數值點標記切換
const btnMinMax = document.getElementById('btnMinMax');
if (btnMinMax) {
    btnMinMax.addEventListener('click', () => {
        showMinMax = !showMinMax;
        setUserPref('showMinMax', showMinMax);
        btnMinMax.classList.toggle('tool-active', showMinMax);
        btnMinMax.setAttribute('aria-pressed', showMinMax ? 'true' : 'false');
        if (showMinMax && !currentDataset) {
            showToast(t('toastNoData'), 'info');
        }
        drawProfileOverlay();
    });
}

// 雙擊還原 fit
viewerEl.addEventListener('dblclick', (e) => {
    if (view3dActive) return;
    if (!currentDataset) return;
    e.preventDefault();
    fitImageToViewer();
});

// 初始繪製 colorbar
renderColorbar(cmapSelect.value);
setupColorbarHandles();

// 語言切換
document.querySelectorAll('#langToggle button').forEach(btn => {
    btn.addEventListener('click', () => {
        applyLanguage(btn.getAttribute('data-lang'));
    });
});

// 「更多」下拉選單：關閉（開關由 setupOverflowToolbar 統一處理）
function closeMoreMenu() {
    const wrap = document.getElementById('viewerMoreWrap');
    const btn  = document.getElementById('btnMore');
    if (!wrap) return;
    wrap.classList.remove('open');
    if (btn) btn.setAttribute('aria-expanded', 'false');
}
document.addEventListener('click', () => {
    closeMoreMenu();
    if (typeof closeEdMoreMenu === 'function') closeEdMoreMenu();
});
document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
        closeMoreMenu();
        if (typeof closeEdMoreMenu === 'function') closeEdMoreMenu();
        closeAllColormapPickers();
    }
});


