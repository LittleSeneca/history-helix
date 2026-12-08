// WebGL2 instanced segment renderer for History Helix strands.
//
// Draws all strand segments in a single drawArraysInstanced() call on hardware GPUs:
//   - requests hardware-accelerated WebGL2 (`failIfMajorPerformanceCaveat: true`)
//     and rejects software emulators (SwiftShader/llvmpipe) that stall on ReadPixels
//   - uses direct normalized Uint8 RGB attributes (avoids dynamic uniform indexing)
//   - GPU vertex-shader frustum culling for off-screen segments when zoomed in
//   - exact sub-pixel analytical anti-aliasing + premultiplied alpha matching Canvas 2D

import { PALETTE, PALETTE_SIZE } from "./palette.js";

const SOFTWARE_RENDERER_RE = /swiftshader|llvmpipe|softpipe|software|subzero|basic render/i;

const VERT_SRC = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aSeg;
layout(location = 2) in vec3 aColor;

uniform float uScale;
uniform vec2 uOffset;
uniform vec2 uRes;
uniform float uHalfWidth;

out vec3 vColor;
out float vDist;

void main() {
  vec2 p0 = aSeg.xy * uScale + uOffset;
  vec2 p1 = aSeg.zw * uScale + uOffset;

  // Fast frustum reject for completely off-screen segments
  float margin = uHalfWidth + 2.0;
  if (
    max(p0.x, p1.x) < -margin ||
    min(p0.x, p1.x) > uRes.x + margin ||
    max(p0.y, p1.y) < -margin ||
    min(p0.y, p1.y) > uRes.y + margin
  ) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  vec2 d = p1 - p0;
  float len = length(d);
  if (len < 1e-4) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  vec2 dir = d / len;
  vec2 n = vec2(-dir.y, dir.x);
  float pad = uHalfWidth + 0.75;

  // Small 0.25px lengthwise overlap eliminates hairline seams at polyline joints
  vec2 base = mix(p0 - dir * 0.25, p1 + dir * 0.25, aCorner.x);
  vec2 pos = base + n * (aCorner.y * pad);

  vec2 ndc = (pos / uRes) * 2.0 - 1.0;
  gl_Position = vec4(ndc.x, -ndc.y, 0.0, 1.0);

  vColor = aColor;
  vDist = aCorner.y * pad;
}
`;

const FRAG_SRC = `#version 300 es
precision highp float;

uniform float uHalfWidth;
uniform float uAlpha;

in vec3 vColor;
in float vDist;

out vec4 outColor;

void main() {
  float cov = clamp(uHalfWidth + 0.5 - abs(vDist), 0.0, 1.0);
  if (cov <= 0.001) discard;
  float a = cov * uAlpha;
  outColor = vec4(vColor * a, a);
}
`;

function buildPaletteBytes() {
  const out = new Uint8Array(PALETTE_SIZE * 3);
  for (let i = 0; i < PALETTE_SIZE; i++) {
    const hex = PALETTE[i];
    out[i * 3] = parseInt(hex.slice(1, 3), 16);
    out[i * 3 + 1] = parseInt(hex.slice(3, 5), 16);
    out[i * 3 + 2] = parseInt(hex.slice(5, 7), 16);
  }
  return out;
}

const PALETTE_BYTES = buildPaletteBytes();

function expandSegmentColors(segColorIdx) {
  const n = segColorIdx.length;
  const out = new Uint8Array(n * 3);
  for (let i = 0; i < n; i++) {
    const pOff = (segColorIdx[i] % PALETTE_SIZE) * 3;
    const oOff = i * 3;
    out[oOff] = PALETTE_BYTES[pOff];
    out[oOff + 1] = PALETTE_BYTES[pOff + 1];
    out[oOff + 2] = PALETTE_BYTES[pOff + 2];
  }
  return out;
}

function compileShader(gl, type, src) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`WebGL2 shader compile failed: ${info}`);
  }
  return shader;
}

/**
 * Create a hardware-accelerated WebGL2 instanced strand renderer.
 * Returns null if hardware WebGL2 is unavailable (e.g. SwiftShader software emulation),
 * allowing strands.js to use its spatial-chunked Canvas 2D renderer without GPU ReadPixels stalls.
 *
 * @param {import("../geometry/strand-geometry.js").StrandGeometry} geom
 */
export function createWebGLStrandRenderer(geom) {
  if (typeof document === "undefined") return null;

  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;

  /** @type {WebGL2RenderingContext|null} */
  let gl = null;
  try {
    gl = canvas.getContext("webgl2", {
      alpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: true,
      preserveDrawingBuffer: false,
      powerPreference: "high-performance",
      failIfMajorPerformanceCaveat: true,
    });
  } catch {
    return null;
  }
  if (!gl) return null;

  // Guard against software WebGL drivers that ignore failIfMajorPerformanceCaveat
  const dbg = gl.getExtension("WEBGL_debug_renderer_info");
  if (dbg) {
    const rendererStr = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || "");
    if (SOFTWARE_RENDERER_RE.test(rendererStr)) {
      gl.getExtension("WEBGL_lose_context")?.loseContext();
      return null;
    }
  }

  let program = null;
  let vao = null;
  let cornerBuf = null;
  let segBuf = null;
  let colorBuf = null;
  let contextLost = false;
  let segmentCount = 0;

  canvas.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();
    contextLost = true;
  });

  try {
    const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
    program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`WebGL2 program link failed: ${gl.getProgramInfoLog(program)}`);
    }
  } catch (err) {
    console.warn("[history-helix] WebGL2 init failed, falling back to 2D:", err.message);
    return null;
  }

  gl.useProgram(program);

  const uScaleLoc = gl.getUniformLocation(program, "uScale");
  const uOffsetLoc = gl.getUniformLocation(program, "uOffset");
  const uResLoc = gl.getUniformLocation(program, "uRes");
  const uHalfWidthLoc = gl.getUniformLocation(program, "uHalfWidth");
  const uAlphaLoc = gl.getUniformLocation(program, "uAlpha");

  vao = gl.createVertexArray();
  gl.bindVertexArray(vao);

  cornerBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, cornerBuf);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([0, -1, 0, 1, 1, -1, 1, 1]),
    gl.STATIC_DRAW,
  );
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  segBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, segBuf);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 0, 0);
  gl.vertexAttribDivisor(1, 1);

  colorBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, colorBuf);
  gl.enableVertexAttribArray(2);
  gl.vertexAttribPointer(2, 3, gl.UNSIGNED_BYTE, true, 0, 0);
  gl.vertexAttribDivisor(2, 1);

  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

  const maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) || 4096;

  function upload(g) {
    if (contextLost || !g) return;
    segmentCount = g.segmentCount;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, segBuf);
    gl.bufferData(gl.ARRAY_BUFFER, g.segData, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, colorBuf);
    gl.bufferData(gl.ARRAY_BUFFER, expandSegmentColors(g.segColorIdx), gl.STATIC_DRAW);
  }

  upload(geom);

  function render(widthPx, heightPx, scalePx, offsetX, offsetY, strokePx, alpha) {
    if (contextLost || segmentCount === 0) return null;

    const w = Math.min(maxTextureSize, Math.max(1, widthPx | 0));
    const h = Math.min(maxTextureSize, Math.max(1, heightPx | 0));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }

    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.useProgram(program);
    gl.bindVertexArray(vao);
    gl.uniform1f(uScaleLoc, scalePx);
    gl.uniform2f(uOffsetLoc, offsetX, offsetY);
    gl.uniform2f(uResLoc, w, h);
    gl.uniform1f(uHalfWidthLoc, Math.max(0.25, strokePx * 0.5));
    gl.uniform1f(uAlphaLoc, alpha);

    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, segmentCount);
    return canvas;
  }

  function isAvailable() {
    return !contextLost;
  }

  function dispose() {
    if (!gl) return;
    gl.deleteBuffer(cornerBuf);
    gl.deleteBuffer(segBuf);
    gl.deleteBuffer(colorBuf);
    gl.deleteVertexArray(vao);
    gl.deleteProgram(program);
    contextLost = true;
  }

  return {
    canvas,
    maxTextureSize,
    upload,
    render,
    isAvailable,
    dispose,
  };
}
