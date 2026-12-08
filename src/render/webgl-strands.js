// WebGL2 3D instanced segment renderer for History Helix strands.
//
// Features:
//   - True 3D orbit projection (perspective & orthographic) with near-plane clipping
//   - Depth-sorted 60-bucket painter's ordering (minor → notable → titans per bucket)
//   - Per-strand historical magnitude scaling (width, opacity, luminous core, and
//     soft analytical outer bloom halo for titans & cataclysms in the fragment shader!)
//   - Instant 0-reupload GPU thread-type filtering (`uTypeMask`) & color mode (`uColorMix`)

const SOFTWARE_RENDERER_RE = /swiftshader|llvmpipe|softpipe|software|subzero|basic render/i;

const VERT_SRC = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec3 aP0;
layout(location = 2) in vec3 aP1;
layout(location = 3) in vec3 aTypeColor;
layout(location = 4) in vec3 aPastelColor;
layout(location = 5) in float aType;
layout(location = 6) in vec3 aStyle; // x=widthScale, y=alphaScale, z=prominence
layout(location = 7) in float aSubCat; // 10-bit sub-category bitmask for all 7 thread types

uniform vec3 uTarget;
uniform vec3 uRotRow0;
uniform vec3 uRotRow1;
uniform vec3 uRotRow2;
uniform float uZoom;
uniform float uDpr;
uniform vec2 uRes;
uniform int uPerspective;
uniform float uFocalDist;
uniform float uSceneRadius;

uniform float uBaseHalfWidth;
uniform float uBaseAlpha;
uniform int uTypeMask;
uniform int uSubCatMasks[7];
uniform float uColorMix;
uniform float uPeopleAlphaBoost;

out vec3 vColor;
out float vDist;
out float vHalfWidth;
out float vGlowWidth;
out float vAlpha;
out float vProm;

vec3 toCam(vec3 w) {
  vec3 d = w - uTarget;
  return vec3(dot(uRotRow0, d), dot(uRotRow1, d), dot(uRotRow2, d));
}

void main() {
  int tIdx = int(aType + 0.5);
  if (tIdx < 0 || tIdx > 6 || (uTypeMask & (1 << tIdx)) == 0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  if ((int(aSubCat + 0.5) & uSubCatMasks[tIdx]) == 0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  vec3 v0 = toCam(aP0);
  vec3 v1 = toCam(aP1);

  float persp0 = 1.0;
  float persp1 = 1.0;

  if (uPerspective != 0) {
    float zNear = uFocalDist * 0.08;
    float zc0 = uFocalDist - v0.z;
    float zc1 = uFocalDist - v1.z;
    if (zc0 <= zNear && zc1 <= zNear) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }
    if (zc0 < zNear) {
      float frac = (zNear - zc0) / max(1e-5, zc1 - zc0);
      v0 = mix(v0, v1, frac);
      zc0 = zNear;
    } else if (zc1 < zNear) {
      float frac = (zNear - zc1) / max(1e-5, zc0 - zc1);
      v1 = mix(v1, v0, frac);
      zc1 = zNear;
    }
    persp0 = uFocalDist / zc0;
    persp1 = uFocalDist / zc1;
  }

  float scalePx = uZoom * uDpr;
  vec2 halfRes = uRes * 0.5;
  vec2 p0 = v0.xy * (scalePx * persp0) + halfRes;
  vec2 p1 = v1.xy * (scalePx * persp1) + halfRes;

  float prom = aStyle.z;
  float perspMid = clamp(0.5 * (persp0 + persp1), 0.55, 2.25);
  float halfW = max(0.24, uBaseHalfWidth * aStyle.x * mix(1.0, perspMid, 0.55));
  float glowW = smoothstep(0.48, 1.0, prom) * (halfW * 1.45 + 2.6 * uDpr);
  float margin = halfW + glowW + 2.5;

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
  float pad = halfW + glowW + 0.75;

  vec2 base = mix(p0 - dir * 0.35, p1 + dir * 0.35, aCorner.x);
  vec2 pos = base + n * (aCorner.y * pad);

  vec2 ndc = (pos / uRes) * 2.0 - 1.0;
  gl_Position = vec4(ndc.x, -ndc.y, 0.0, 1.0);

  // Subtle 3D depth cueing + extra brilliance for high-prominence giants
  float vzMid = 0.5 * (v0.z + v1.z);
  float depthNorm = clamp(vzMid / max(1.0, uSceneRadius), -1.0, 1.0);
  float depth01 = depthNorm * 0.5 + 0.5;
  float shade = mix(0.52, 1.08, depth01);
  float depthAlpha = mix(0.55, 1.0, depth01);

  vec3 baseColor = mix(aTypeColor, aPastelColor, uColorMix);
  // Gently lift luminance of monumental figures/events so they blaze cleanly over the mist
  vec3 lifted = mix(baseColor, vec3(1.0), 0.16 * smoothstep(0.65, 1.0, prom));
  vColor = min(vec3(1.0), lifted * shade);

  float peopleMult = (tIdx == 0) ? uPeopleAlphaBoost : 1.0;
  vDist = aCorner.y * pad;
  vHalfWidth = halfW;
  vGlowWidth = max(0.001, glowW);
  vProm = prom;
  vAlpha = clamp(uBaseAlpha * aStyle.y * peopleMult * depthAlpha, 0.04, 1.0);
}
`;

const FRAG_SRC = `#version 300 es
precision highp float;

in vec3 vColor;
in float vDist;
in float vHalfWidth;
in float vGlowWidth;
in float vAlpha;
in float vProm;

out vec4 outColor;

void main() {
  float absD = abs(vDist);
  float core = clamp(vHalfWidth + 0.5 - absD, 0.0, 1.0);

  // Soft outer radiant bloom for major/titan historical figures & cataclysmic events
  float halo = 0.0;
  if (vProm > 0.48 && absD > vHalfWidth) {
    float glowAmt = smoothstep(0.48, 1.0, vProm);
    float dOuter = absD - vHalfWidth;
    float sigma = max(0.8, vGlowWidth * 0.48);
    halo = glowAmt * 0.34 * exp(-(dOuter * dOuter) / (2.0 * sigma * sigma));
  }

  float a = clamp(max(core * vAlpha, halo * vAlpha), 0.0, 1.0);
  if (a <= 0.002) discard;

  // Slightly warmer bright core highlight on titans
  vec3 col = mix(vColor, min(vec3(1.0), vColor * 1.16), core * smoothstep(0.72, 1.0, vProm) * 0.4);
  outColor = vec4(col * a, a);
}
`;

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
  let seg3DBuf = null;
  let typeColorBuf = null;
  let pastelColorBuf = null;
  let typeIdxBuf = null;
  let styleBuf = null;
  let peopleCatBuf = null;
  let contextLost = false;
  let segmentCount = 0;
  let buckets = [];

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

  const locs = {
    target: gl.getUniformLocation(program, "uTarget"),
    rotRow0: gl.getUniformLocation(program, "uRotRow0"),
    rotRow1: gl.getUniformLocation(program, "uRotRow1"),
    rotRow2: gl.getUniformLocation(program, "uRotRow2"),
    zoom: gl.getUniformLocation(program, "uZoom"),
    dpr: gl.getUniformLocation(program, "uDpr"),
    res: gl.getUniformLocation(program, "uRes"),
    perspective: gl.getUniformLocation(program, "uPerspective"),
    focalDist: gl.getUniformLocation(program, "uFocalDist"),
    sceneRadius: gl.getUniformLocation(program, "uSceneRadius"),
    baseHalfWidth: gl.getUniformLocation(program, "uBaseHalfWidth"),
    baseAlpha: gl.getUniformLocation(program, "uBaseAlpha"),
    typeMask: gl.getUniformLocation(program, "uTypeMask"),
    subCatMasks: gl.getUniformLocation(program, "uSubCatMasks"),
    colorMix: gl.getUniformLocation(program, "uColorMix"),
    peopleAlphaBoost: gl.getUniformLocation(program, "uPeopleAlphaBoost"),
  };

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

  seg3DBuf = gl.createBuffer();
  gl.enableVertexAttribArray(1);
  gl.enableVertexAttribArray(2);
  gl.vertexAttribDivisor(1, 1);
  gl.vertexAttribDivisor(2, 1);

  typeColorBuf = gl.createBuffer();
  gl.enableVertexAttribArray(3);
  gl.vertexAttribDivisor(3, 1);

  pastelColorBuf = gl.createBuffer();
  gl.enableVertexAttribArray(4);
  gl.vertexAttribDivisor(4, 1);

  typeIdxBuf = gl.createBuffer();
  gl.enableVertexAttribArray(5);
  gl.vertexAttribDivisor(5, 1);

  styleBuf = gl.createBuffer();
  gl.enableVertexAttribArray(6);
  gl.vertexAttribDivisor(6, 1);

  peopleCatBuf = gl.createBuffer();
  gl.enableVertexAttribArray(7);
  gl.vertexAttribDivisor(7, 1);

  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

  const maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) || 4096;

  function _bindBucketOffsets(startSeg) {
    gl.bindBuffer(gl.ARRAY_BUFFER, seg3DBuf);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, startSeg * 24);
    gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 24, startSeg * 24 + 12);

    gl.bindBuffer(gl.ARRAY_BUFFER, typeColorBuf);
    gl.vertexAttribPointer(3, 3, gl.UNSIGNED_BYTE, true, 3, startSeg * 3);

    gl.bindBuffer(gl.ARRAY_BUFFER, pastelColorBuf);
    gl.vertexAttribPointer(4, 3, gl.UNSIGNED_BYTE, true, 3, startSeg * 3);

    gl.bindBuffer(gl.ARRAY_BUFFER, typeIdxBuf);
    gl.vertexAttribPointer(5, 1, gl.UNSIGNED_BYTE, false, 1, startSeg);

    gl.bindBuffer(gl.ARRAY_BUFFER, styleBuf);
    gl.vertexAttribPointer(6, 3, gl.FLOAT, false, 12, startSeg * 12);

    gl.bindBuffer(gl.ARRAY_BUFFER, peopleCatBuf);
    gl.vertexAttribPointer(7, 1, gl.UNSIGNED_SHORT, false, 2, startSeg * 2);
  }

  function upload(g) {
    if (contextLost || !g) return;
    segmentCount = g.segmentCount;
    buckets = g.buckets || [];
    gl.bindVertexArray(vao);

    gl.bindBuffer(gl.ARRAY_BUFFER, seg3DBuf);
    gl.bufferData(gl.ARRAY_BUFFER, g.seg3D, gl.STATIC_DRAW);

    gl.bindBuffer(gl.ARRAY_BUFFER, typeColorBuf);
    gl.bufferData(gl.ARRAY_BUFFER, g.segTypeColor, gl.STATIC_DRAW);

    gl.bindBuffer(gl.ARRAY_BUFFER, pastelColorBuf);
    gl.bufferData(gl.ARRAY_BUFFER, g.segPastelColor, gl.STATIC_DRAW);

    gl.bindBuffer(gl.ARRAY_BUFFER, typeIdxBuf);
    gl.bufferData(gl.ARRAY_BUFFER, g.segTypeIdx, gl.STATIC_DRAW);

    gl.bindBuffer(gl.ARRAY_BUFFER, styleBuf);
    gl.bufferData(gl.ARRAY_BUFFER, g.segStyle, gl.STATIC_DRAW);

    gl.bindBuffer(gl.ARRAY_BUFFER, peopleCatBuf);
    gl.bufferData(gl.ARRAY_BUFFER, g.segPeopleCat || new Uint16Array(segmentCount).fill(0x3ff), gl.STATIC_DRAW);

    _bindBucketOffsets(0);
  }

  upload(geom);

  const bucketOrder = [];
  const subCatMasksBuf = new Int32Array([0x3ff, 0x3f, 0x3f, 0x3f, 0x3f, 0x3f, 0x3f]);

  function render(widthPx, heightPx, cam, dpr, opts = {}) {
    if (contextLost || segmentCount === 0 || !cam) return null;

    const w = Math.min(maxTextureSize, Math.max(1, widthPx | 0));
    const h = Math.min(maxTextureSize, Math.max(1, heightPx | 0));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }

    const typeMask = opts.visibleTypeMask ?? 0x7f;
    if (opts.visibleSubCatMasks && opts.visibleSubCatMasks.length >= 7) {
      for (let i = 0; i < 7; i++) subCatMasksBuf[i] = opts.visibleSubCatMasks[i] | 0;
    } else {
      subCatMasksBuf[0] = (opts.visiblePeopleCatMask ?? 0x3ff) | 0;
      for (let i = 1; i < 7; i++) subCatMasksBuf[i] = 0x3f;
    }
    const peopleCatMask = subCatMasksBuf[0];
    const colorMode = opts.colorMode || "type";
    const baseHalfWidth = Math.max(0.28, (opts.strokePx ?? 0.9) * 0.5);
    const baseAlpha = opts.alpha ?? 0.92;

    const hasNonPeople = (typeMask & ~1) !== 0;
    const peopleOnly = typeMask === 1;
    const isPeopleSubset = peopleCatMask !== 0x3ff;
    const peopleAlphaBoost = colorMode === "type" && hasNonPeople && !peopleOnly && !isPeopleSubset ? 0.78 : 1.12;

    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    if (typeMask === 0) return canvas;

    gl.useProgram(program);
    gl.bindVertexArray(vao);

    const r = cam.rot;
    gl.uniform3f(locs.target, cam.tx, cam.ty, cam.tz);
    gl.uniform3f(locs.rotRow0, r[0], r[1], r[2]);
    gl.uniform3f(locs.rotRow1, r[3], r[4], r[5]);
    gl.uniform3f(locs.rotRow2, r[6], r[7], r[8]);
    gl.uniform1f(locs.zoom, cam.zoom);
    gl.uniform1f(locs.dpr, dpr);
    gl.uniform2f(locs.res, w, h);
    gl.uniform1i(locs.perspective, cam.perspective ? 1 : 0);
    gl.uniform1f(locs.focalDist, cam.focalDist);
    gl.uniform1f(locs.sceneRadius, cam.sceneRadius || 2000);

    gl.uniform1f(locs.baseHalfWidth, baseHalfWidth);
    gl.uniform1f(locs.baseAlpha, baseAlpha);
    gl.uniform1i(locs.typeMask, typeMask);
    gl.uniform1iv(locs.subCatMasks, subCatMasksBuf);
    gl.uniform1f(locs.colorMix, colorMode === "pastel" ? 1.0 : 0.0);
    gl.uniform1f(locs.peopleAlphaBoost, peopleAlphaBoost);

    if (buckets.length > 0) {
      bucketOrder.length = buckets.length;
      for (let i = 0; i < buckets.length; i++) {
        const b = buckets[i];
        const dx = b.cx - cam.tx;
        const dy = b.cy - cam.ty;
        const dz = b.cz - cam.tz;
        const vz = r[6] * dx + r[7] * dy + r[8] * dz;
        bucketOrder[i] = { bucket: b, vz };
      }
      bucketOrder.sort((a, b) => a.vz - b.vz);

      for (let i = 0; i < bucketOrder.length; i++) {
        const b = bucketOrder[i].bucket;
        if (b.count === 0) continue;
        _bindBucketOffsets(b.start);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, b.count);
      }
    } else {
      _bindBucketOffsets(0);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, segmentCount);
    }

    return canvas;
  }

  function isAvailable() {
    return !contextLost;
  }

  function dispose() {
    if (!gl) return;
    gl.deleteBuffer(cornerBuf);
    gl.deleteBuffer(seg3DBuf);
    gl.deleteBuffer(typeColorBuf);
    gl.deleteBuffer(pastelColorBuf);
    gl.deleteBuffer(typeIdxBuf);
    gl.deleteBuffer(styleBuf);
    gl.deleteBuffer(peopleCatBuf);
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
