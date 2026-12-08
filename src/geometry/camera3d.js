// 3D Orbit Camera & Projection math for History Helix.
// Pure math — no DOM, no WebGL, no Canvas.
//
// Coordinate convention (matches helix.js):
//   World space: +X right, -Y up (+Y down), +Z toward camera.
//   Camera orbits around 3D target (tx, ty, tz) with angles:
//     - yaw   (rad): rotation around world Y axis (drag right → yaw increases)
//     - pitch (rad): rotation around screen X axis (drag down → pitch increases)
//   Supports both Perspective (default) and Orthographic projection, with exact
//   screen-aligned panning and depth cueing.

export const DEFAULT_YAW = (-24 * Math.PI) / 180;
export const DEFAULT_PITCH = (16 * Math.PI) / 180;
export const MIN_PITCH = (-85 * Math.PI) / 180;
export const MAX_PITCH = (85 * Math.PI) / 180;

// Named camera presets (angles in radians)
export const CAMERA_PRESETS = {
  classic: { label: "Classic", yaw: DEFAULT_YAW, pitch: DEFAULT_PITCH },
  tunnel:  { label: "Tunnel",  yaw: (-90 * Math.PI) / 180, pitch: (32 * Math.PI) / 180 },
  side:    { label: "Side",    yaw: 0, pitch: 0 },
  top:     { label: "Top",     yaw: 0, pitch: (80 * Math.PI) / 180 },
  reverse: { label: "Origin",  yaw: (90 * Math.PI) / 180, pitch: (-32 * Math.PI) / 180 },
};

/**
 * Compute the 3x3 world→camera rotation matrix (row-major, 9 floats)
 * for the given (yaw, pitch).
 *
 * First applies yaw around Y:
 *   x1 =  x*cy + z*sy
 *   y1 =  y
 *   z1 = -x*sy + z*cy
 * Then applies pitch around X:
 *   vx =  x1
 *   vy =  y1*cp + z1*sp
 *   vz = -y1*sp + z1*cp
 *
 * @param {number} yaw
 * @param {number} pitch
 * @param {Float32Array} [out]
 * @returns {Float32Array}
 */
export function buildRotationMatrix(yaw, pitch, out = new Float32Array(9)) {
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);

  // Row 0 (camera right axis in world coords)
  out[0] = cy;
  out[1] = 0;
  out[2] = sy;

  // Row 1 (camera down axis in world coords)
  out[3] = -sy * sp;
  out[4] = cp;
  out[5] = cy * sp;

  // Row 2 (camera toward-viewer +Z axis in world coords)
  out[6] = -sy * cp;
  out[7] = -sp;
  out[8] = cy * cp;

  return out;
}

/**
 * Compute camera focal distance in scene units for perspective projection.
 * At the target plane (vz = 0), projected scale equals `zoom` pixels/scene-unit.
 *
 * When `sceneRadius` is provided, smoothly transitions to a telephoto floor
 * (`sceneRadius * 1.35`) at deep zoom so foreground helix turns never clip
 * behind the near plane as you zoom all the way into individual decades/years.
 *
 * @param {number} screenW
 * @param {number} screenH
 * @param {number} zoom
 * @param {number} [sceneRadius=0]
 * @returns {number} focal distance in scene units
 */
export function computeFocalDistance(screenW, screenH, zoom, sceneRadius = 0) {
  const focalPx = Math.max(screenW, screenH, 600) * 1.45;
  const raw = focalPx / Math.max(1e-5, zoom);
  const minFocal = sceneRadius > 0 ? sceneRadius * 1.35 : 0;
  return Math.max(raw, minFocal);
}

/**
 * Project a 3D world point (wx, wy, wz) to screen coordinates + depth info.
 *
 * Returns:
 *   { x, y, vx, vy, vz, scale, depthNorm, visible }
 * where:
 *   - (x, y)     screen CSS pixels
 *   - (vx,vy,vz) camera-space scene coordinates (+vz = closer to camera)
 *   - scale      perspective foreshortening multiplier (1.0 at target plane, 1.0 in ortho)
 *   - depthNorm  signed depth cue ~[-1, +1] relative to sceneRadius (+1 = nearest)
 *   - visible    false if behind the perspective near clip plane
 *
 * @param {number} wx
 * @param {number} wy
 * @param {number} wz
 * @param {object} cam - { tx, ty, tz, rot, zoom, screenW, screenH, perspective, focalDist, sceneRadius }
 * @returns {{x:number, y:number, vx:number, vy:number, vz:number, scale:number, depthNorm:number, visible:boolean}}
 */
export function projectPoint3D(wx, wy, wz, cam) {
  const dx = wx - cam.tx;
  const dy = wy - cam.ty;
  const dz = wz - cam.tz;
  const r = cam.rot;

  const vx = r[0] * dx + r[1] * dy + r[2] * dz;
  const vy = r[3] * dx + r[4] * dy + r[5] * dz;
  const vz = r[6] * dx + r[7] * dy + r[8] * dz;

  let perspScale = 1;
  let visible = true;

  if (cam.perspective) {
    const zCam = cam.focalDist - vz;
    const zNear = cam.focalDist * 0.08;
    if (zCam <= zNear) {
      visible = false;
      perspScale = cam.focalDist / zNear;
    } else {
      perspScale = cam.focalDist / zCam;
    }
  }

  const s = cam.zoom * perspScale;
  const radius = cam.sceneRadius || 1000;
  const depthNorm = Math.max(-1, Math.min(1, vz / radius));

  return {
    x: vx * s + cam.screenW * 0.5,
    y: vy * s + cam.screenH * 0.5,
    vx,
    vy,
    vz,
    scale: perspScale,
    depthNorm,
    visible,
  };
}

/**
 * Unproject a screen-space point (px, py) onto the camera's target plane (vz = 0),
 * returning world 3D coordinates (wx, wy, wz).
 *
 * @param {number} px
 * @param {number} py
 * @param {object} cam
 * @returns {{x:number, y:number, z:number}}
 */
export function screenToWorldOnTargetPlane(px, py, cam) {
  const vx = (px - cam.screenW * 0.5) / cam.zoom;
  const vy = (py - cam.screenH * 0.5) / cam.zoom;
  const r = cam.rot;

  // R is orthogonal → R^-1 = R^T
  return {
    x: cam.tx + r[0] * vx + r[3] * vy,
    y: cam.ty + r[1] * vx + r[4] * vy,
    z: cam.tz + r[2] * vx + r[5] * vy,
  };
}

/**
 * Compute a world-space translation delta for a screen-pixel pan (dx, dy),
 * obeying History Helix's pan convention: content follows pointer
 * (dx > 0 moves content right → target shifts left along camera-right axis).
 *
 * @param {number} dx - screen pixels right
 * @param {number} dy - screen pixels down
 * @param {object} cam
 * @returns {{dx:number, dy:number, dz:number}}
 */
export function screenPanToWorldDelta(dx, dy, cam) {
  const dvx = -dx / cam.zoom;
  const dvy = -dy / cam.zoom;
  const r = cam.rot;

  return {
    dx: r[0] * dvx + r[3] * dvy,
    dy: r[1] * dvx + r[4] * dvy,
    dz: r[2] * dvx + r[5] * dvy,
  };
}

/**
 * Clamp pitch to safe orbit bounds so the view never flips upside down.
 * @param {number} pitch
 * @returns {number}
 */
export function clampPitch(pitch) {
  if (pitch < MIN_PITCH) return MIN_PITCH;
  if (pitch > MAX_PITCH) return MAX_PITCH;
  return pitch;
}

/**
 * Wrap yaw cleanly to [-π, π].
 * @param {number} yaw
 * @returns {number}
 */
export function normalizeYaw(yaw) {
  let y = ((yaw + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
  return y;
}
