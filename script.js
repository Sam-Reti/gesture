const videoEl = document.getElementById("video");
const statusEl = document.getElementById("status");
const modePanel = document.getElementById("modePanel");

const videoCanvas = document.getElementById("videoCanvas");
const inkCanvas = document.getElementById("inkCanvas");
const overlayCanvas = document.getElementById("overlayCanvas");

const vctx = videoCanvas.getContext("2d", { alpha: false });
const ictx = inkCanvas.getContext("2d");
const octx = overlayCanvas.getContext("2d");

const toggleBtn = document.getElementById("toggleBtn");
const modeLabel = document.getElementById("modeLabel");
const clearBtn = document.getElementById("clearBtn");

const SMOOTHING = 0.25;
const handFilters = new Map(); // key -> { x, y, d }

let zTop = 100;

function bringToFront(w) {
  zTop++;
  w.root.style.zIndex = String(zTop);
}

const btns = [
  {
    el: document.getElementById("btnTL"),
    pill: document.getElementById("sTL"),
    count: 0,
  },
  {
    el: document.getElementById("btnTR"),
    pill: document.getElementById("sTR"),
    count: 0,
  },
  {
    el: document.getElementById("btnBL"),
    pill: document.getElementById("sBL"),
    count: 0,
  },
  {
    el: document.getElementById("btnBR"),
    pill: document.getElementById("sBR"),
    count: 0,
  },
  {
    el: document.getElementById("btnC"),
    pill: document.getElementById("sC"),
    count: 0,
  },
].filter((b) => b.el && b.pill);

btns.forEach((b) => b.el.addEventListener("click", () => bump(b)));
if (toggleBtn) toggleBtn.addEventListener("click", toggleMode);
if (clearBtn) clearBtn.addEventListener("click", clearInk);

function bump(b) {
  b.count++;
  b.pill.textContent = String(b.count);
}

// ----- Modes -----
const Mode = Object.freeze({ GRAB: "GRAB", DRAW: "DRAW" });
let mode = Mode.GRAB;

function setMode(next) {
  mode = next;
  if (modePanel) modePanel.textContent = `Mode: ${mode}`;
  if (modeLabel) modeLabel.textContent = mode;

  // cancel interactions when mode changes
  windows.forEach((w) => {
    w.dragging = false;
    w.scrolling = false;
  });

  globalResize = null;
  isDrawing = false;
  lastPt = null;
}
function toggleMode() {
  setMode(mode === Mode.GRAB ? Mode.DRAW : Mode.GRAB);
}

// ----- Canvas sizing -----
function resizeCanvases() {
  [videoCanvas, inkCanvas, overlayCanvas].forEach((c) => {
    c.width = window.innerWidth;
    c.height = window.innerHeight;
  });

  ictx.lineJoin = "round";
  ictx.lineCap = "round";
  ictx.lineWidth = 6;
  ictx.globalAlpha = 0.95;
}
window.addEventListener("resize", resizeCanvases);
resizeCanvases();

// ----- Tracking tuning -----
const MIRROR = true;
const PINCH_THRESHOLD = 0.06;

const CLICK_COOLDOWN_MS = 450;
const HOVER_PADDING_PX = 16;

const SNAP_RADIUS_PX = 28;
const SNAP_RING_PX = 18;

const TWO_FINGER_DIST_NORM = 0.04;
const SCROLL_SPEED = 1.25;

const MIN_W = 240;
const MIN_H = 160;

// HARD GATES to prevent phantom resize
const MIN_TWO_HAND_SCORE = 0.9; // stronger than 0.8
const MIN_HAND_SEPARATION_PX = 90; // stronger than 60
const REQUIRE_DIFFERENT_LABELS = true; // require Left+Right

let lastClickTs = 0;
let pinchArmed = true;

let isDrawing = false;
let lastPt = null;

// ----- Windows -----
const windows = [
  makeWindow(document.getElementById("winGesture")),
  makeWindow(document.getElementById("winScroll")),
].filter(Boolean);

function forceFreePosition(el) {
  if (!el) return;
  el.style.setProperty("position", "fixed", "important");
  el.style.setProperty("inset", "auto", "important");
  el.style.setProperty("right", "auto", "important");
  el.style.setProperty("bottom", "auto", "important");
  el.style.setProperty("transform", "none", "important");
  el.style.setProperty("boxSizing", "border-box", "important");
}

function makeWindow(root) {
  if (!root) return null;
  const header = root.querySelector(".windowHeader");
  const body = root.querySelector(".windowBody");

  forceFreePosition(root);

  const r = root.getBoundingClientRect();
  root.style.width = `${Math.round(r.width)}px`;
  root.style.height = `${Math.round(r.height)}px`;

  if (!root.style.left) root.style.left = "80px";
  if (!root.style.top) root.style.top = "140px";

  root.style.zIndex = String(++zTop);

  return {
    root,
    header,
    body,
    dragging: false,
    dragDX: 0,
    dragDY: 0,
    dragW: Math.round(r.width),
    dragH: Math.round(r.height),

    scrolling: false,
    lastScrollY: 0,
  };
}

function findWindowUnderPoint(pt) {
  const sorted = [...windows].sort((a, b) => {
    const za = parseInt(getComputedStyle(a.root).zIndex || "0", 10);
    const zb = parseInt(getComputedStyle(b.root).zIndex || "0", 10);
    return zb - za;
  });

  for (const w of sorted) {
    const r = w.root.getBoundingClientRect();
    if (pointInRect(pt.x, pt.y, r, 0)) return w;
  }
  return null;
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function toScreenPx(xNorm, yNorm) {
  let x = xNorm;
  if (MIRROR) x = 1 - x;
  return { x: x * window.innerWidth, y: yNorm * window.innerHeight };
}

function pointInRect(px, py, rect, pad = 0) {
  return (
    px >= rect.left - pad &&
    px <= rect.right + pad &&
    py >= rect.top - pad &&
    py <= rect.bottom + pad
  );
}

function rectCenter(rect) {
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

// ----- Button snapping (toolbar clicks) -----
function getButtonCandidates() {
  const out = [];

  if (toggleBtn)
    out.push({ type: "toggle", rect: toggleBtn.getBoundingClientRect() });
  if (clearBtn)
    out.push({ type: "clear", rect: clearBtn.getBoundingClientRect() });

  for (const b of btns) {
    out.push({ type: "practice", b, rect: b.el.getBoundingClientRect() });
  }

  return out;
}

function findHoveredButtonWithSnap(pt) {
  const candidates = getButtonCandidates();

  for (const c of candidates) {
    if (pointInRect(pt.x, pt.y, c.rect, HOVER_PADDING_PX)) {
      return { ...c, snapped: false, snapPt: null };
    }
  }

  let best = null;
  let bestD = Infinity;
  for (const c of candidates) {
    const ctr = rectCenter(c.rect);
    const d = Math.hypot(pt.x - ctr.x, pt.y - ctr.y);
    if (d < bestD) {
      bestD = d;
      best = { ...c, ctr };
    }
  }

  if (best && bestD <= SNAP_RADIUS_PX) {
    return { ...best, snapped: true, snapPt: best.ctr };
  }
  return null;
}

// ----- Two-finger scroll -----
function isTwoFingerScrollGesture(landmarks) {
  if (!Array.isArray(landmarks) || landmarks.length < 13) return false;
  const indexTip = landmarks[8];
  const middleTip = landmarks[12];
  if (!indexTip || !middleTip) return false;
  const d = Math.hypot(indexTip.x - middleTip.x, indexTip.y - middleTip.y);
  return d < TWO_FINGER_DIST_NORM;
}

function twoFingerCursor(landmarks) {
  const indexTip = landmarks[8];
  const middleTip = landmarks[12];
  const midX = (indexTip.x + middleTip.x) / 2;
  const midY = (indexTip.y + middleTip.y) / 2;
  return toScreenPx(midX, midY);
}

// ----- Smoothing -----
function smoothHand(key, cursor, pinchDist) {
  const prev = handFilters.get(key);
  if (!prev) {
    handFilters.set(key, { x: cursor.x, y: cursor.y, d: pinchDist });
    return { cursor, pinchDist };
  }
  prev.x = prev.x + (cursor.x - prev.x) * SMOOTHING;
  prev.y = prev.y + (cursor.y - prev.y) * SMOOTHING;
  prev.d = prev.d + (pinchDist - prev.d) * SMOOTHING;
  return { cursor: { x: prev.x, y: prev.y }, pinchDist: prev.d };
}

function getHandState(landmarks) {
  if (!Array.isArray(landmarks) || landmarks.length < 9) return null;

  const thumb = landmarks[4];
  const index = landmarks[8];
  if (!thumb || !index) return null;

  const pinchDist = dist(thumb, index);
  const pinch = pinchDist < PINCH_THRESHOLD;

  const midX = (thumb.x + index.x) / 2;
  const midY = (thumb.y + index.y) / 2;

  const cursor = toScreenPx(midX, midY);
  return { pinch, pinchDist, cursor };
}

function clampWindowSize(w, h) {
  const maxW = Math.max(MIN_W, window.innerWidth - 40);
  const maxH = Math.max(MIN_H, window.innerHeight - 120);
  return {
    w: clamp(w, MIN_W, maxW),
    h: clamp(h, MIN_H, maxH),
  };
}

function setWindowRect(win, left, top, w, h) {
  const { w: ww, h: hh } = clampWindowSize(w, h);

  const maxLeft = window.innerWidth - ww - 10;
  const maxTop = window.innerHeight - hh - 10;

  const ll = clamp(left, 10, Math.max(10, maxLeft));
  const tt = clamp(top, 60, Math.max(60, maxTop));

  forceFreePosition(win.root);
  win.root.style.setProperty("left", `${ll}px`, "important");
  win.root.style.setProperty("top", `${tt}px`, "important");
  win.root.style.setProperty("width", `${Math.round(ww)}px`, "important");
  win.root.style.setProperty("height", `${Math.round(hh)}px`, "important");
}

// Global resize session
let globalResize = null; // { win, startDist, startW, startH, center }

// ----- MediaPipe Hands -----
const hands = new Hands({
  locateFile: (file) =>
    `https://cdn.jsdelivr.net/npm/@mediapipe/hands@0.4.1675469240/${file}`,
});

hands.setOptions({
  maxNumHands: 2,
  modelComplexity: 0,
  minDetectionConfidence: 0.7,
  minTrackingConfidence: 0.7,
});

hands.onResults((results) => {
  // draw camera
  if (results.image) {
    vctx.save();
    if (MIRROR) {
      vctx.translate(window.innerWidth, 0);
      vctx.scale(-1, 1);
    }
    vctx.drawImage(results.image, 0, 0, window.innerWidth, window.innerHeight);
    vctx.restore();
  }

  octx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);

  const raw = results.multiHandLandmarks || [];
  const handed = results.multiHandedness || [];

  const states = raw
    .map((lm, i) => {
      const s = getHandState(lm);
      if (!s) return null;

      const label = handed[i]?.label || `hand${i}`;
      const score = handed[i]?.score ?? 0;

      const sm = smoothHand(label, s.cursor, s.pinchDist);
      const pinch = sm.pinchDist < PINCH_THRESHOLD;

      return {
        ...s,
        cursor: sm.cursor,
        pinchDist: sm.pinchDist,
        pinch,
        _key: label,
        _score: score,
        _lm: lm,
      };
    })
    .filter(Boolean);

  if (states.length === 0) {
    pinchArmed = true;
    handFilters.clear();
    globalResize = null;
    windows.forEach((w) => {
      w.dragging = false;
      w.scrolling = false;
    });
    isDrawing = false;
    lastPt = null;
    if (statusEl) statusEl.textContent = `mode:${mode} | hands:0`;
    return;
  }

  if (states.every((s) => !s.pinch)) pinchArmed = true;

  const primary = states[0];
  const hoveredBtn = findHoveredButtonWithSnap(primary.cursor);
  const uiCursor = hoveredBtn?.snapped ? hoveredBtn.snapPt : primary.cursor;
  const interactingWithButton = !!hoveredBtn;

  // toolbar click (PINCH)
  const now = Date.now();
  const canClick =
    pinchArmed &&
    primary.pinch &&
    hoveredBtn &&
    now - lastClickTs > CLICK_COOLDOWN_MS;

  if (canClick) {
    lastClickTs = now;
    pinchArmed = false;

    // ✅ FIX: use hoveredBtn (not hovered)
    if (hoveredBtn.type === "toggle") toggleMode();
    else if (hoveredBtn.type === "clear") clearInk();
    else if (hoveredBtn.type === "practice" && hoveredBtn.b) bump(hoveredBtn.b);
  }

  // cursors
  states.forEach((s, i) => {
    octx.beginPath();
    const cx = i === 0 && hoveredBtn?.snapped ? uiCursor.x : s.cursor.x;
    const cy = i === 0 && hoveredBtn?.snapped ? uiCursor.y : s.cursor.y;
    octx.arc(cx, cy, s.pinch ? 7 : 11, 0, Math.PI * 2);
    octx.strokeStyle =
      i === 0
        ? hoveredBtn
          ? "rgba(0,255,180,0.95)"
          : "white"
        : "rgba(160,200,255,0.85)";
    octx.lineWidth = 3;
    octx.stroke();
  });

  if (hoveredBtn?.snapped) {
    octx.beginPath();
    octx.arc(uiCursor.x, uiCursor.y, SNAP_RING_PX, 0, Math.PI * 2);
    octx.strokeStyle = "rgba(0,255,180,0.35)";
    octx.lineWidth = 3;
    octx.stroke();
  }

  // ------------------------------------------------------------
  // 1) TWO-HAND RESIZE — ONLY if REAL two hands
  // ------------------------------------------------------------
  let resizeThisFrame = false;

  const hasTwo = states.length >= 2;
  const second = hasTwo ? states[1] : null;

  const label0 = handed[0]?.label || null;
  const label1 = handed[1]?.label || null;
  const labelsDifferent =
    !REQUIRE_DIFFERENT_LABELS || (label0 && label1 && label0 !== label1);

  const twoHandsConfident =
    hasTwo &&
    labelsDifferent &&
    primary._score >= MIN_TWO_HAND_SCORE &&
    second._score >= MIN_TWO_HAND_SCORE;

  if (twoHandsConfident && primary.pinch && second.pinch) {
    const handSep = Math.hypot(
      primary.cursor.x - second.cursor.x,
      primary.cursor.y - second.cursor.y,
    );

    if (handSep >= MIN_HAND_SEPARATION_PX) {
      const w1 = findWindowUnderPoint(primary.cursor);
      const w2 = findWindowUnderPoint(second.cursor);

      if (w1 && w2 && w1 === w2 && !interactingWithButton) {
        bringToFront(w1);
        resizeThisFrame = true;

        const wr = w1.root.getBoundingClientRect();

        if (!globalResize || globalResize.win !== w1) {
          globalResize = {
            win: w1,
            startDist: handSep,
            startW: wr.width,
            startH: wr.height,
            center: { x: wr.left + wr.width / 2, y: wr.top + wr.height / 2 },
          };
        }

        const scale = handSep / Math.max(10, globalResize.startDist);
        const newW = globalResize.startW * scale;
        const newH = globalResize.startH * scale;

        setWindowRect(
          globalResize.win,
          globalResize.center.x - newW / 2,
          globalResize.center.y - newH / 2,
          newW,
          newH,
        );

        octx.beginPath();
        octx.moveTo(primary.cursor.x, primary.cursor.y);
        octx.lineTo(second.cursor.x, second.cursor.y);
        octx.strokeStyle = "rgba(0,255,180,0.75)";
        octx.lineWidth = 4;
        octx.stroke();
      }
    }
  }

  if (!resizeThisFrame) globalResize = null;

  // ------------------------------------------------------------
  // 2) TWO-FINGER SCROLL — scroll window body
  // ------------------------------------------------------------
  let didScroll = false;

  if (!resizeThisFrame && primary._lm) {
    const tfActive = isTwoFingerScrollGesture(primary._lm);
    if (tfActive) {
      const tfPt = twoFingerCursor(primary._lm);
      const w = findWindowUnderPoint(tfPt);

      if (w && w.body && !interactingWithButton) {
        bringToFront(w);
        const bodyRect = w.body.getBoundingClientRect();

        if (pointInRect(tfPt.x, tfPt.y, bodyRect, 0)) {
          if (!w.scrolling) {
            w.scrolling = true;
            w.lastScrollY = tfPt.y;
          } else {
            const dy = tfPt.y - w.lastScrollY;
            w.lastScrollY = tfPt.y;
            w.body.scrollTop += dy * SCROLL_SPEED;
          }

          didScroll = true;

          octx.beginPath();
          octx.arc(tfPt.x, tfPt.y, 10, 0, Math.PI * 2);
          octx.strokeStyle = "rgba(255,255,255,0.55)";
          octx.lineWidth = 3;
          octx.stroke();
        }
      }
    }
  }

  if (!didScroll) windows.forEach((w) => (w.scrolling = false));

  // ------------------------------------------------------------
  // 3) PINCH-DRAG — pinch anywhere on window to drag
  // ------------------------------------------------------------
  const blockDrag = resizeThisFrame || didScroll || interactingWithButton;

  if (mode === Mode.GRAB && !blockDrag) {
    const w = findWindowUnderPoint(uiCursor);

    if (primary.pinch && w && !w.dragging) {
      bringToFront(w);
      w.dragging = true;

      const r = w.root.getBoundingClientRect();
      w.dragDX = uiCursor.x - r.left;
      w.dragDY = uiCursor.y - r.top;
      w.dragW = r.width;
      w.dragH = r.height;

      // lock size at drag start
      forceFreePosition(w.root);
      w.root.style.setProperty(
        "width",
        `${Math.round(w.dragW)}px`,
        "important",
      );
      w.root.style.setProperty(
        "height",
        `${Math.round(w.dragH)}px`,
        "important",
      );
    }

    // update active drags
    windows.forEach((win) => {
      if (!win.dragging) return;

      if (!primary.pinch) {
        win.dragging = false;
        return;
      }

      const left = clamp(
        uiCursor.x - win.dragDX,
        10,
        window.innerWidth - win.dragW - 10,
      );
      const top = clamp(
        uiCursor.y - win.dragDY,
        60,
        window.innerHeight - win.dragH - 10,
      );

      forceFreePosition(win.root);
      win.root.style.setProperty("left", `${Math.round(left)}px`, "important");
      win.root.style.setProperty("top", `${Math.round(top)}px`, "important");
      win.root.style.setProperty(
        "width",
        `${Math.round(win.dragW)}px`,
        "important",
      );
      win.root.style.setProperty(
        "height",
        `${Math.round(win.dragH)}px`,
        "important",
      );
    });
  } else {
    windows.forEach((w) => (w.dragging = false));
  }

  // ------------------------------------------------------------
  // 4) DRAW mode — pinch to draw (not over toolbar, not resizing/scrolling)
  // ------------------------------------------------------------
  const blockDraw = resizeThisFrame || didScroll || interactingWithButton;

  if (mode === Mode.DRAW && !blockDraw) {
    windows.forEach((w) => (w.dragging = false));

    if (primary.pinch) {
      if (!isDrawing) {
        isDrawing = true;
        lastPt = { x: primary.cursor.x, y: primary.cursor.y };
      } else {
        const move = Math.hypot(
          primary.cursor.x - lastPt.x,
          primary.cursor.y - lastPt.y,
        );
        if (move > 1.5) {
          ictx.beginPath();
          ictx.moveTo(lastPt.x, lastPt.y);
          ictx.lineTo(primary.cursor.x, primary.cursor.y);
          ictx.strokeStyle = "rgba(255,255,255,0.95)";
          ictx.stroke();
          lastPt = { x: primary.cursor.x, y: primary.cursor.y };
        }
      }
    } else {
      isDrawing = false;
      lastPt = null;
    }
  } else {
    isDrawing = false;
    lastPt = null;
  }

  if (statusEl) {
    statusEl.textContent =
      `mode:${mode} | hands:${states.length}` +
      ` | pinch0:${primary.pinch ? "YES" : "no"} d0:${primary.pinchDist.toFixed(3)}` +
      ` | resize:${resizeThisFrame ? "ON" : "off"} | scroll:${didScroll ? "ON" : "off"}` +
      ` | drag:${windows.some((w) => w.dragging) ? "ON" : "off"}` +
      ` | btn:${hoveredBtn ? hoveredBtn.type : "none"}` +
      ` | labels:${label0 || "-"}+${label1 || "-"}`;
  }
});

function clearInk() {
  ictx.clearRect(0, 0, inkCanvas.width, inkCanvas.height);
}

// ----- start camera loop -----
async function start() {
  if (statusEl) statusEl.textContent = "Requesting camera…";

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "user", width: 1280, height: 720 },
      audio: false,
    });

    videoEl.srcObject = stream;
    await videoEl.play();

    if (statusEl) statusEl.textContent = "Camera started — show your hand";
    if (modePanel) modePanel.textContent = `Mode: ${mode}`;
    if (modeLabel) modeLabel.textContent = mode;

    let stopped = false;
    let busy = false;

    const loop = async () => {
      if (stopped) return;

      if (!busy && videoEl.readyState >= 2) {
        busy = true;
        try {
          await hands.send({ image: videoEl });
        } catch (err) {
          console.error(err);
          stopped = true;
          if (statusEl)
            statusEl.textContent = "MediaPipe Hands crashed. Check console.";
          return;
        } finally {
          busy = false;
        }
      }

      requestAnimationFrame(loop);
    };

    loop();
  } catch (e) {
    console.error(e);
    if (statusEl) {
      statusEl.textContent =
        "Camera failed. Must run on http://localhost and allow camera permissions.";
    }
  }
}

start();
