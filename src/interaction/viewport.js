// Viewport & 3D Orbit Camera manager — orbit, pan, zoom, presets, perspective/ortho, LOD
//
// Maintains a 3D orbit camera centered on target (_tx, _ty, _tz) with angles
// (_yaw, _pitch), scale _zoom (CSS px per scene unit at target plane vz = 0),
// and projection mode (perspective default, toggleable to orthographic).
//
// Controls (default "orbit" dragMode):
//   - Left-drag / 1-finger drag: orbit 3D (yaw + pitch)
//   - Right-drag / Shift+Left-drag / Middle-drag: screen-aligned pan
//   - Wheel / 2-finger pinch: zoom (plus 2-finger pan)
//   - Drag mode toggle ("orbit" ↔ "pan") swaps left-drag between orbit and pan.

import { getBounds3D } from "../geometry/helix.js";
import {
  DEFAULT_YAW,
  DEFAULT_PITCH,
  CAMERA_PRESETS,
  buildRotationMatrix,
  computeFocalDistance,
  projectPoint3D,
  screenToWorldOnTargetPlane,
  screenPanToWorldDelta,
  clampPitch,
  normalizeYaw,
} from "../geometry/camera3d.js";
import { LOD_SITELINK_THRESHOLDS, prefersReducedMotion } from "../config.js";

// ── Zoom bounds ─────────────────────────────────────────────

export const MIN_ZOOM_RATIO = 0.12;
export const MAX_ZOOM_RATIO = 400;

// ── State ───────────────────────────────────────────────────

let _screenW = 800;
let _screenH = 600;
let _tx = 0;
let _ty = 0;
let _tz = 0;
let _initializedCenter = false;

let _yaw = DEFAULT_YAW;
let _pitch = DEFAULT_PITCH;
const _rot = buildRotationMatrix(_yaw, _pitch);

let _zoom = 1;
let _baseScale = 1;
let _sceneRadius = 2000;
let _perspective = true;
let _dragMode = "orbit"; // "orbit" | "pan"

let _lodThreshold = 0;
let _settleTimer = null;
let _onUpdate = null;
let _onLODChange = null;
let _onCameraModeChange = null;
let _onCanvasClick = null;
let _onCanvasPointerDown = null;

// Animation state for smooth camera preset transitions
let _animRafId = 0;

function _cancelAnimation() {
  if (_animRafId) {
    cancelAnimationFrame(_animRafId);
    _animRafId = 0;
  }
}

function _updateRotMatrix() {
  buildRotationMatrix(_yaw, _pitch, _rot);
}

/**
 * Compute projected 2D extent of the 3D funnel bounds under current (_yaw, _pitch)
 * so fitToBounds() frames the sculpture cleanly from any viewing angle.
 */
function _computeFitScale(bounds3D, yaw = _yaw, pitch = _pitch) {
  const rot = buildRotationMatrix(yaw, pitch);
  const xs = [bounds3D.xMin - bounds3D.cx, bounds3D.xMax - bounds3D.cx];
  const ys = [bounds3D.yMin - bounds3D.cy, bounds3D.yMax - bounds3D.cy];
  const zs = [bounds3D.zMin - bounds3D.cz, bounds3D.zMax - bounds3D.cz];

  let minVx = Infinity, maxVx = -Infinity;
  let minVy = Infinity, maxVy = -Infinity;
  for (const dx of xs) {
    for (const dy of ys) {
      for (const dz of zs) {
        const vx = rot[0] * dx + rot[1] * dy + rot[2] * dz;
        const vy = rot[3] * dx + rot[4] * dy + rot[5] * dz;
        if (vx < minVx) minVx = vx;
        if (vx > maxVx) maxVx = vx;
        if (vy < minVy) minVy = vy;
        if (vy > maxVy) maxVy = vy;
      }
    }
  }
  const bw = Math.max(1, maxVx - minVx);
  const bh = Math.max(1, maxVy - minVy);
  return Math.min((_screenW * 0.86) / bw, (_screenH * 0.86) / bh);
}

// ── Camera snapshot ─────────────────────────────────────────

export function getCamera() {
  return {
    tx: _tx,
    ty: _ty,
    tz: _tz,
    yaw: _yaw,
    pitch: _pitch,
    rot: _rot,
    zoom: _zoom,
    baseScale: _baseScale,
    screenW: _screenW,
    screenH: _screenH,
    perspective: _perspective,
    focalDist: computeFocalDistance(_screenW, _screenH, _zoom, _sceneRadius),
    sceneRadius: _sceneRadius,
  };
}

// ── Initialization ──────────────────────────────────────────

export function resize(screenW, screenH) {
  _screenW = screenW;
  _screenH = screenH;

  const b3 = getBounds3D();
  _sceneRadius = Math.max(100, b3.radius);
  _baseScale = _computeFitScale(b3, DEFAULT_YAW, DEFAULT_PITCH);

  if (!_initializedCenter) {
    _tx = b3.cx;
    _ty = b3.cy;
    _tz = b3.cz;
    _zoom = _baseScale;
    _initializedCenter = true;
  }

  recomputeLOD();
}

export function fitToBounds() {
  _cancelAnimation();
  const b3 = getBounds3D();
  _sceneRadius = Math.max(100, b3.radius);
  _baseScale = _computeFitScale(b3, _yaw, _pitch);
  _tx = b3.cx;
  _ty = b3.cy;
  _tz = b3.cz;
  _zoom = _baseScale;
  recomputeLOD();
}

// ── Projections ─────────────────────────────────────────────

export function toScreen3D(wx, wy, wz = 0) {
  return projectPoint3D(wx, wy, wz, getCamera());
}

export function toScreen(sx, sy) {
  const p = projectPoint3D(sx, sy, 0, getCamera());
  return { x: p.x, y: p.y };
}

export function toScene(px, py) {
  return screenToWorldOnTargetPlane(px, py, getCamera());
}

export function getZoom() {
  return _zoom;
}

export function getZoomRatio() {
  return _zoom / Math.max(1e-6, _baseScale);
}

export function getViewCenter() {
  return { x: _tx, y: _ty, z: _tz };
}

export function getOrientation() {
  return {
    yaw: _yaw,
    pitch: _pitch,
    yawDeg: Math.round((_yaw * 180) / Math.PI),
    pitchDeg: Math.round((_pitch * 180) / Math.PI),
    perspective: _perspective,
    dragMode: _dragMode,
    zoomRatio: getZoomRatio(),
  };
}

// ── Orbit ───────────────────────────────────────────────────

/**
 * Orbit the 3D camera around the current target point.
 * Positive dYaw rotates content right; positive dPitch rotates front downward (camera rises).
 *
 * @param {number} dYawRad
 * @param {number} dPitchRad
 */
export function orbit(dYawRad, dPitchRad) {
  _cancelAnimation();
  _yaw = normalizeYaw(_yaw + dYawRad);
  _pitch = clampPitch(_pitch + dPitchRad);
  _updateRotMatrix();
  _fireUpdate();
}

/**
 * Set camera yaw & pitch directly (radians).
 */
export function setOrientation(yawRad, pitchRad) {
  _cancelAnimation();
  _yaw = normalizeYaw(yawRad);
  _pitch = clampPitch(pitchRad);
  _updateRotMatrix();
  _fireUpdate();
}

// ── Pan ─────────────────────────────────────────────────────

/**
 * Move the CONTENT by (dx, dy) screen pixels in the camera's view plane.
 * Convention: dx > 0 → content moves RIGHT; dy > 0 → content moves DOWN.
 */
export function pan(dx, dy) {
  _cancelAnimation();
  const delta = screenPanToWorldDelta(dx, dy, getCamera());
  _tx += delta.dx;
  _ty += delta.dy;
  _tz += delta.dz;
  _fireUpdate();
}

// ── Zoom ────────────────────────────────────────────────────

export function zoom(factor, centerX, centerY) {
  _cancelAnimation();
  const oldZoom = _zoom;
  _zoom *= factor;
  _zoom = Math.max(_baseScale * MIN_ZOOM_RATIO, Math.min(_zoom, _baseScale * MAX_ZOOM_RATIO));

  const actualFactor = _zoom / oldZoom;
  if (actualFactor !== 1) {
    // Keep the point under (centerX, centerY) on the target plane stationary
    const vxOff = centerX - _screenW * 0.5;
    const vyOff = centerY - _screenH * 0.5;
    const dVx = vxOff * (1 / oldZoom - 1 / _zoom);
    const dVy = vyOff * (1 / oldZoom - 1 / _zoom);
    _tx += _rot[0] * dVx + _rot[3] * dVy;
    _ty += _rot[1] * dVx + _rot[4] * dVy;
    _tz += _rot[2] * dVx + _rot[5] * dVy;
  }

  _fireUpdate();
  recomputeLOD();

  clearTimeout(_settleTimer);
  _settleTimer = setTimeout(() => {
    recomputeLOD();
    if (_onLODChange) _onLODChange(_lodThreshold);
  }, 180);
}

// ── Jump & Presets ──────────────────────────────────────────

export function jumpTo(wx, wy, wz = 0, desiredZoom = null) {
  _cancelAnimation();
  _tx = wx;
  _ty = wy;
  _tz = wz;
  if (desiredZoom != null && desiredZoom > _zoom) {
    _zoom = Math.min(desiredZoom, _baseScale * MAX_ZOOM_RATIO);
    recomputeLOD();
  }
  _fireUpdate();
}

export function animateTo({ yaw, pitch, tx, ty, tz, zoom: targetZoom, durationMs = 420 }) {
  _cancelAnimation();
  const endYaw = yaw != null ? normalizeYaw(yaw) : _yaw;
  const endPitch = pitch != null ? clampPitch(pitch) : _pitch;
  const endTx = tx != null ? tx : _tx;
  const endTy = ty != null ? ty : _ty;
  const endTz = tz != null ? tz : _tz;
  const endZoom = targetZoom != null ? targetZoom : _zoom;

  if (prefersReducedMotion() || durationMs <= 0 || typeof requestAnimationFrame === "undefined") {
    _yaw = endYaw;
    _pitch = endPitch;
    _tx = endTx;
    _ty = endTy;
    _tz = endTz;
    _zoom = endZoom;
    _updateRotMatrix();
    recomputeLOD();
    _fireUpdate();
    return;
  }

  const startYaw = _yaw;
  // Shortest angular arc for yaw
  let dYaw = endYaw - startYaw;
  if (dYaw > Math.PI) dYaw -= 2 * Math.PI;
  if (dYaw < -Math.PI) dYaw += 2 * Math.PI;

  const startPitch = _pitch;
  const startTx = _tx, startTy = _ty, startTz = _tz;
  const startZoom = _zoom;
  const t0 = performance.now();

  function step(now) {
    const raw = Math.min(1, (now - t0) / durationMs);
    const ease = 1 - Math.pow(1 - raw, 3); // cubic ease-out

    _yaw = normalizeYaw(startYaw + dYaw * ease);
    _pitch = clampPitch(startPitch + (endPitch - startPitch) * ease);
    _tx = startTx + (endTx - startTx) * ease;
    _ty = startTy + (endTy - startTy) * ease;
    _tz = startTz + (endTz - startTz) * ease;
    _zoom = startZoom + (endZoom - startZoom) * ease;
    _updateRotMatrix();
    _fireUpdate();

    if (raw < 1) {
      _animRafId = requestAnimationFrame(step);
    } else {
      _animRafId = 0;
      recomputeLOD();
    }
  }

  _animRafId = requestAnimationFrame(step);
}

export function setPreset(presetKey, { animate = true } = {}) {
  const preset = CAMERA_PRESETS[presetKey];
  if (!preset) return;
  const b3 = getBounds3D();
  const fitZoom = _computeFitScale(b3, preset.yaw, preset.pitch);
  animateTo({
    yaw: preset.yaw,
    pitch: preset.pitch,
    tx: b3.cx,
    ty: b3.cy,
    tz: b3.cz,
    zoom: fitZoom,
    durationMs: animate ? 420 : 0,
  });
}

export function resetView({ animate = true } = {}) {
  setPreset("classic", { animate });
}

// ── Modes ───────────────────────────────────────────────────

export function isPerspective() {
  return _perspective;
}

export function setPerspective(enabled) {
  const next = Boolean(enabled);
  if (next === _perspective) return;
  _perspective = next;
  if (_onCameraModeChange) _onCameraModeChange(getOrientation());
  _fireUpdate();
}

export function togglePerspective() {
  setPerspective(!_perspective);
  return _perspective;
}

export function getDragMode() {
  return _dragMode;
}

export function setDragMode(mode) {
  if (mode !== "orbit" && mode !== "pan") return;
  if (mode === _dragMode) return;
  _dragMode = mode;
  if (_onCameraModeChange) _onCameraModeChange(getOrientation());
}

export function toggleDragMode() {
  setDragMode(_dragMode === "orbit" ? "pan" : "orbit");
  return _dragMode;
}

export function onCameraModeChange(cb) {
  _onCameraModeChange = cb;
}

// ── LOD ─────────────────────────────────────────────────────

function recomputeLOD() {
  const ratio = _zoom / Math.max(1e-6, _baseScale);
  // Logarithmic mapping: 1× → 0.0, 2× → 0.22, 5× → 0.51, 12× → 0.78, 24×+ → 1.0
  const logFrac = ratio <= 1 ? 0 : Math.log2(ratio) / Math.log2(24);
  const clampedFrac = Math.max(0, Math.min(1, logFrac));

  let threshold = 0;
  for (const level of LOD_SITELINK_THRESHOLDS) {
    if (clampedFrac >= level.zoom) {
      threshold = level.min;
    }
  }

  if (threshold !== _lodThreshold) {
    _lodThreshold = threshold;
    if (_onLODChange) _onLODChange(threshold);
  }
}

export function getLODThreshold() {
  return _lodThreshold;
}

// ── Callbacks ───────────────────────────────────────────────

export function onUpdate(onUpdateCb, onLODChangeCb) {
  _onUpdate = onUpdateCb;
  if (onLODChangeCb) _onLODChange = onLODChangeCb;
}

export function onCanvasClick(cb) {
  _onCanvasClick = cb;
}

export function onCanvasPointerDown(cb) {
  _onCanvasPointerDown = cb;
}

function _fireUpdate() {
  if (_onUpdate) _onUpdate();
}

// ── Keyboard navigation ─────────────────────────────────────

export function handleKeyboard(e) {
  const STEP = 50;
  const ORBIT_STEP = (8 * Math.PI) / 180;

  if (e.shiftKey) {
    switch (e.key) {
      case "ArrowLeft":
        orbit(-ORBIT_STEP, 0);
        return true;
      case "ArrowRight":
        orbit(ORBIT_STEP, 0);
        return true;
      case "ArrowUp":
        orbit(0, -ORBIT_STEP);
        return true;
      case "ArrowDown":
        orbit(0, ORBIT_STEP);
        return true;
    }
  }

  switch (e.key) {
    case "ArrowLeft":
      pan(-STEP, 0);
      return true;
    case "ArrowRight":
      pan(STEP, 0);
      return true;
    case "ArrowUp":
      pan(0, -STEP);
      return true;
    case "ArrowDown":
      pan(0, STEP);
      return true;
    case "q":
    case "Q":
      orbit(-ORBIT_STEP, 0);
      return true;
    case "e":
    case "E":
      orbit(ORBIT_STEP, 0);
      return true;
    case "w":
    case "W":
      orbit(0, -ORBIT_STEP);
      return true;
    case "s":
    case "S":
      orbit(0, ORBIT_STEP);
      return true;
    case "r":
    case "R":
    case "0":
      resetView();
      return true;
    case "1":
      setPreset("classic");
      return true;
    case "2":
      setPreset("tunnel");
      return true;
    case "3":
      setPreset("side");
      return true;
    case "4":
      setPreset("top");
      return true;
    case "5":
      setPreset("reverse");
      return true;
    case "p":
    case "P":
      togglePerspective();
      return true;
    case "+":
    case "=":
      zoom(1.22, _screenW / 2, _screenH / 2);
      return true;
    case "-":
    case "_":
      zoom(1 / 1.22, _screenW / 2, _screenH / 2);
      return true;
    default:
      return false;
  }
}

// ── Mouse / touch pointer wiring ────────────────────────────

const ORBIT_RAD_PER_PX = 0.0065;
const DRAG_DEADZONE_PX = 4;
const CLICK_MAX_DRAG_PX = 6;

let _activeGesture = null; // null | "orbit" | "pan"
let _lastX = 0;
let _lastY = 0;
let _downX = 0;
let _downY = 0;
let _downButton = -1;
let _didMoveGesture = false;
let _hadPinchInStroke = false;
let _suppressNextContextMenu = false;

const _touchPointers = new Map();
let _pinchDist = 0;
let _pinchCx = 0;
let _pinchCy = 0;
let _isPinching = false;
const _pinchFresh = new Set();

export function wireCanvas(canvas) {
  canvas.style.touchAction = "none";

  // Allow right-click dragging to pan without opening the browser context menu
  canvas.addEventListener("contextmenu", (e) => {
    if (_suppressNextContextMenu || e.button === 2) {
      e.preventDefault();
      _suppressNextContextMenu = false;
    }
  });

  canvas.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "touch") {
      _touchPointers.set(e.pointerId, { clientX: e.clientX, clientY: e.clientY });

      if (_touchPointers.size === 1) {
        _activeGesture = _dragMode;
        _lastX = e.clientX;
        _lastY = e.clientY;
        _downX = e.clientX;
        _downY = e.clientY;
        _downButton = 0;
        _didMoveGesture = false;
        _hadPinchInStroke = false;
        _isPinching = false;
      } else if (_touchPointers.size === 2) {
        const pts = [..._touchPointers.values()];
        _pinchDist = Math.hypot(pts[0].clientX - pts[1].clientX, pts[0].clientY - pts[1].clientY);
        _pinchCx = (pts[0].clientX + pts[1].clientX) / 2;
        _pinchCy = (pts[0].clientY + pts[1].clientY) / 2;
        _isPinching = true;
        _hadPinchInStroke = true;
        _didMoveGesture = true;
        _activeGesture = null;
        _pinchFresh.clear();
      }
    } else {
      const isSecondary = e.button === 2 || e.button === 1 || e.shiftKey;
      if (e.button === 2) _suppressNextContextMenu = true;
      if (_dragMode === "orbit") {
        _activeGesture = isSecondary ? "pan" : "orbit";
      } else {
        _activeGesture = isSecondary ? "orbit" : "pan";
      }
      _lastX = e.clientX;
      _lastY = e.clientY;
      _downX = e.clientX;
      _downY = e.clientY;
      _downButton = e.button;
      _didMoveGesture = false;
      _hadPinchInStroke = false;
      if (e.button === 0 && !e.shiftKey && _onCanvasPointerDown) {
        _onCanvasPointerDown(e.clientX, e.clientY, e);
      }
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch {
        // Synthetic PointerEvents in tests may not have an active pointerId
      }
    }
  });

  canvas.addEventListener("pointermove", (e) => {
    if (e.pointerType === "touch") {
      if (!_touchPointers.has(e.pointerId)) return;
      _touchPointers.set(e.pointerId, { clientX: e.clientX, clientY: e.clientY });

      if (_isPinching && _touchPointers.size >= 2) {
        _pinchFresh.add(e.pointerId);
        if (_pinchFresh.size < 2) return;

        const pts = [..._touchPointers.values()].slice(0, 2);
        const newDist = Math.hypot(pts[0].clientX - pts[1].clientX, pts[0].clientY - pts[1].clientY);
        const newCx = (pts[0].clientX + pts[1].clientX) / 2;
        const newCy = (pts[0].clientY + pts[1].clientY) / 2;

        if (_pinchDist > 0 && newDist > 0) {
          // Combined 2-finger screen-aligned pan + pinch zoom
          const delta = screenPanToWorldDelta(newCx - _pinchCx, newCy - _pinchCy, getCamera());
          _tx += delta.dx;
          _ty += delta.dy;
          _tz += delta.dz;

          const factor = newDist / _pinchDist;
          zoom(factor, newCx, newCy);
        }

        _pinchDist = newDist;
        _pinchCx = newCx;
        _pinchCy = newCy;
        _pinchFresh.clear();
      } else if (_activeGesture && _touchPointers.size === 1) {
        const travel = Math.hypot(e.clientX - _downX, e.clientY - _downY);
        if (!_didMoveGesture) {
          if (travel < DRAG_DEADZONE_PX) return;
          _didMoveGesture = true;
          const dx = e.clientX - _downX;
          const dy = e.clientY - _downY;
          _lastX = e.clientX;
          _lastY = e.clientY;
          if (_activeGesture === "orbit") {
            orbit(dx * ORBIT_RAD_PER_PX, dy * ORBIT_RAD_PER_PX);
          } else {
            pan(dx, dy);
          }
          return;
        }
        const dx = e.clientX - _lastX;
        const dy = e.clientY - _lastY;
        _lastX = e.clientX;
        _lastY = e.clientY;
        if (_activeGesture === "orbit") {
          orbit(dx * ORBIT_RAD_PER_PX, dy * ORBIT_RAD_PER_PX);
        } else {
          pan(dx, dy);
        }
      }
    } else if (_activeGesture) {
      const travel = Math.hypot(e.clientX - _downX, e.clientY - _downY);
      if (!_didMoveGesture) {
        if (travel < DRAG_DEADZONE_PX) return;
        _didMoveGesture = true;
        const dx = e.clientX - _downX;
        const dy = e.clientY - _downY;
        _lastX = e.clientX;
        _lastY = e.clientY;
        if (_activeGesture === "orbit") {
          orbit(dx * ORBIT_RAD_PER_PX, dy * ORBIT_RAD_PER_PX);
        } else {
          pan(dx, dy);
        }
        return;
      }
      const dx = e.clientX - _lastX;
      const dy = e.clientY - _lastY;
      _lastX = e.clientX;
      _lastY = e.clientY;
      if (_activeGesture === "orbit") {
        orbit(dx * ORBIT_RAD_PER_PX, dy * ORBIT_RAD_PER_PX);
      } else {
        pan(dx, dy);
      }
    }
  });

  function _handlePointerEnd(e) {
    const isUp = e.type === "pointerup";
    if (e.pointerType === "touch") {
      _touchPointers.delete(e.pointerId);
      if (_touchPointers.size === 0) {
        const wasCleanTap =
          isUp &&
          !_hadPinchInStroke &&
          !_didMoveGesture &&
          Math.hypot(e.clientX - _downX, e.clientY - _downY) < CLICK_MAX_DRAG_PX;
        _activeGesture = null;
        _isPinching = false;
        _pinchDist = 0;
        _pinchFresh.clear();
        if (wasCleanTap && _onCanvasClick) {
          _onCanvasClick(e.clientX, e.clientY, e);
        }
      } else if (_touchPointers.size === 1 && _isPinching) {
        const [pt] = [..._touchPointers.values()];
        _lastX = pt.clientX;
        _lastY = pt.clientY;
        _activeGesture = _dragMode;
        _isPinching = false;
        _pinchDist = 0;
        _pinchFresh.clear();
      }
    } else {
      const wasCleanClick =
        isUp &&
        _activeGesture !== null &&
        _downButton === 0 &&
        !e.shiftKey &&
        !_didMoveGesture &&
        Math.hypot(e.clientX - _downX, e.clientY - _downY) < CLICK_MAX_DRAG_PX;
      _activeGesture = null;
      _downButton = -1;
      if (wasCleanClick && _onCanvasClick) {
        _onCanvasClick(e.clientX, e.clientY, e);
      }
    }
  }

  canvas.addEventListener("pointerup", _handlePointerEnd);
  canvas.addEventListener("pointercancel", _handlePointerEnd);

  canvas.addEventListener("pointerleave", () => {
    _activeGesture = null;
    _touchPointers.clear();
    _isPinching = false;
    _pinchDist = 0;
    _pinchFresh.clear();
  });

  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    const rawDelta = Math.abs(e.deltaY || 100);
    const clampedDelta = Math.min(220, Math.max(12, rawDelta));
    const mag = Math.exp(clampedDelta * 0.0018);
    const factor = e.deltaY > 0 ? mag : 1 / mag;
    zoom(factor, e.clientX, e.clientY);
  }, { passive: false });
}
