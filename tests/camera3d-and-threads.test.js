import { describe, it, expect } from "vitest";
import {
  CAMERA_PRESETS,
  DEFAULT_YAW,
  DEFAULT_PITCH,
  MIN_PITCH,
  MAX_PITCH,
  buildRotationMatrix,
  computeFocalDistance,
  projectPoint3D,
  screenToWorldOnTargetPlane,
  screenPanToWorldDelta,
  clampPitch,
  normalizeYaw,
} from "../src/geometry/camera3d.js";
import {
  project3D,
  pointOnSurface3D,
  getBounds3D,
  tMin,
  tMax,
} from "../src/geometry/helix.js";
import { threadStrands, peopleStrands } from "../src/geometry/coil.js";
import { buildStrandGeometry, pickStrandAtScreen3D } from "../src/geometry/strand-geometry.js";
import {
  THREAD_TYPES,
  THREAD_TYPE_BY_ID,
  ALL_THREAD_TYPES_MASK,
  PEOPLE_CATEGORIES,
  PEOPLE_CATEGORY_BY_ID,
  ALL_PEOPLE_CAT_MASK,
  THREAD_SUBCATEGORIES,
  THREAD_SUBCATEGORY_BY_TYPE_AND_ID,
  ALL_SUBCAT_MASKS,
  formatPeopleCategories,
  formatSubCategories,
} from "../src/config.js";

describe("camera3d — 3D rotation & projection math", () => {
  it("buildRotationMatrix produces an orthonormal 3x3 matrix at arbitrary angles", () => {
    for (const [yaw, pitch] of [[0, 0], [DEFAULT_YAW, DEFAULT_PITCH], [1.3, -0.7], [-2.5, 1.1]]) {
      const r = buildRotationMatrix(yaw, pitch);
      // Rows must be unit length and pairwise orthogonal
      for (let i = 0; i < 3; i++) {
        const len = Math.hypot(r[i * 3], r[i * 3 + 1], r[i * 3 + 2]);
        expect(len).toBeCloseTo(1, 5);
      }
      const dot01 = r[0] * r[3] + r[1] * r[4] + r[2] * r[5];
      const dot02 = r[0] * r[6] + r[1] * r[7] + r[2] * r[8];
      const dot12 = r[3] * r[6] + r[4] * r[7] + r[5] * r[8];
      expect(dot01).toBeCloseTo(0, 5);
      expect(dot02).toBeCloseTo(0, 5);
      expect(dot12).toBeCloseTo(0, 5);
    }
  });

  it("screenToWorldOnTargetPlane is the exact inverse of projectPoint3D on the target plane", () => {
    const rot = buildRotationMatrix(0.6, 0.35);
    const cam = {
      tx: 120,
      ty: -450,
      tz: 30,
      rot,
      zoom: 0.25,
      screenW: 1280,
      screenH: 720,
      perspective: true,
      focalDist: computeFocalDistance(1280, 720, 0.25),
      sceneRadius: 4000,
    };

    const worldPt = screenToWorldOnTargetPlane(412, 289, cam);
    const back = projectPoint3D(worldPt.x, worldPt.y, worldPt.z, cam);
    expect(back.vz).toBeCloseTo(0, 4);
    expect(back.x).toBeCloseTo(412, 3);
    expect(back.y).toBeCloseTo(289, 3);
  });

  it("screenPanToWorldDelta moves content right when dx > 0 at any 3D yaw/pitch", () => {
    const rot = buildRotationMatrix(-1.1, 0.5);
    const cam = {
      tx: 0,
      ty: 0,
      tz: 0,
      rot,
      zoom: 0.5,
      screenW: 1000,
      screenH: 800,
      perspective: false,
      focalDist: 2000,
      sceneRadius: 2000,
    };

    const before = projectPoint3D(0, 0, 0, cam);
    const delta = screenPanToWorldDelta(100, 40, cam);
    const pannedCam = { ...cam, tx: cam.tx + delta.dx, ty: cam.ty + delta.dy, tz: cam.tz + delta.dz };
    const after = projectPoint3D(0, 0, 0, pannedCam);

    expect(after.x - before.x).toBeCloseTo(100, 3);
    expect(after.y - before.y).toBeCloseTo(40, 3);
  });

  it("perspective projection scales closer (+vz) points larger and clips behind near plane", () => {
    const rot = buildRotationMatrix(0, 0);
    const cam = {
      tx: 0,
      ty: 0,
      tz: 0,
      rot,
      zoom: 1,
      screenW: 1000,
      screenH: 800,
      perspective: true,
      focalDist: 1000,
      sceneRadius: 500,
    };
    const near = projectPoint3D(100, 0, 300, cam);
    const far = projectPoint3D(100, 0, -300, cam);
    expect(near.visible).toBe(true);
    expect(far.visible).toBe(true);
    expect(near.scale).toBeGreaterThan(1);
    expect(far.scale).toBeLessThan(1);
    expect(near.x - 500).toBeGreaterThan(far.x - 500);

    const behind = projectPoint3D(0, 0, 990, cam);
    expect(behind.visible).toBe(false);
  });

  it("computeFocalDistance enforces a telephoto floor at deep zoom so foreground turns stay visible", () => {
    const sceneRadius = 5000;
    const fAt1x = computeFocalDistance(1280, 720, 0.1, sceneRadius);
    const fAt300x = computeFocalDistance(1280, 720, 30, sceneRadius);

    // At 1×, standard perspective focal distance dominates (~18560)
    expect(fAt1x).toBeGreaterThan(15000);
    // At 300× deep zoom, focal distance stays above 1.35 * sceneRadius so front turns never clip
    expect(fAt300x).toBeGreaterThanOrEqual(sceneRadius * 1.35);

    const rot = buildRotationMatrix(0, 0);
    const deepCam = {
      tx: 0,
      ty: 0,
      tz: 0,
      rot,
      zoom: 30,
      screenW: 1280,
      screenH: 720,
      perspective: true,
      focalDist: fAt300x,
      sceneRadius,
    };
    const frontTurn = projectPoint3D(0, 0, 2000, deepCam);
    expect(frontTurn.visible).toBe(true);
    expect(frontTurn.scale).toBeGreaterThan(1);
    expect(frontTurn.scale).toBeLessThan(3);
  });

  it("Tunnel preset looks directly down the funnel mouth (u=1 projects closer than u=0)", () => {
    const b3 = getBounds3D();
    const rot = buildRotationMatrix(CAMERA_PRESETS.tunnel.yaw, CAMERA_PRESETS.tunnel.pitch);
    const cam = {
      tx: b3.cx,
      ty: b3.cy,
      tz: b3.cz,
      rot,
      zoom: 0.1,
      screenW: 1280,
      screenH: 720,
      perspective: true,
      focalDist: computeFocalDistance(1280, 720, 0.1),
      sceneRadius: b3.radius,
    };
    const p0 = project3D(0);
    const p1 = project3D(1);
    const s0 = projectPoint3D(p0.x, p0.y, p0.z, cam);
    const s1 = projectPoint3D(p1.x, p1.y, p1.z, cam);
    expect(s1.vz).toBeGreaterThan(s0.vz);
  });

  it("clampPitch and normalizeYaw enforce safe bounds", () => {
    expect(clampPitch(10)).toBe(MAX_PITCH);
    expect(clampPitch(-10)).toBe(MIN_PITCH);
    expect(normalizeYaw(3 * Math.PI)).toBeCloseTo(-Math.PI, 6);
    expect(normalizeYaw(0)).toBeCloseTo(0, 6);
  });
});

describe("helix 3D coordinates", () => {
  it("pointOnSurface3D antipodal points are exactly 2*rad apart in 3D at any u", () => {
    for (const uVal of [0.1, 0.37, 0.5, 0.83]) {
      const rad = 120;
      const p0 = pointOnSurface3D(uVal, rad, 0);
      const pPi = pointOnSurface3D(uVal, rad, Math.PI);
      const dist = Math.hypot(p0.x - pPi.x, p0.y - pPi.y, p0.z - pPi.z);
      expect(dist).toBeCloseTo(2 * rad, 8);
    }
  });

  it("getBounds3D returns finite 3D extents with positive radius", () => {
    const b = getBounds3D();
    expect(b.xMax).toBeGreaterThan(b.xMin);
    expect(b.yMax).toBeGreaterThan(b.yMin);
    expect(b.zMax).toBeGreaterThan(b.zMin);
    expect(b.radius).toBeGreaterThan(0);
  });
});

describe("universal thread types & 3D filtered picking", () => {
  const sampleThreads = [
    { id: "c1", name: "Roman Empire", qid: "Q2277", type: "countries", start: -27, end: 395, ongoing: false, sitelinks: 180 },
    { id: "w1", name: "World War II", qid: "Q362", type: "wars", start: 1939, end: 1945, ongoing: false, sitelinks: 290 },
    { id: "w2", name: "Six-Day War", qid: "Q49077", type: "wars", start: 1967, end: 1967, ongoing: false, sitelinks: 109 },
    { id: "d1", name: "Tang dynasty", qid: "Q9683", type: "dynasties", start: 618, end: 907, ongoing: false, sitelinks: 128 },
    { id: "m1", name: "Renaissance", qid: "Q4692", type: "movements", start: 1400, end: 1650, ongoing: false, sitelinks: 190 },
    { id: "i1", name: "United Nations", qid: "Q1065", type: "institutions", start: 1945, end: 2026, ongoing: true, sitelinks: 337 },
    { id: "k1", name: "Black Death", qid: "Q42005", type: "crises", start: 1346, end: 1352, ongoing: false, sitelinks: 130 },
    { id: "bad", name: "Unknown Cat", qid: "Q1", type: "aliens", start: 1900, end: 1950, ongoing: false, sitelinks: 5 },
  ];

  it("maps all 6 non-people thread types and drops unknown types", () => {
    const { strands, filtered } = threadStrands(sampleThreads, tMin, tMax);
    expect(strands.length).toBe(7);
    expect(filtered).toBe(1);

    const seen = new Set(strands.map((s) => s.type));
    for (const id of ["countries", "wars", "dynasties", "movements", "institutions", "crises"]) {
      expect(seen.has(id)).toBe(true);
    }

    // Single-year Six-Day War gets a non-zero visual arc while keeping exact metadata
    const sixDay = strands.find((s) => s.entity.name === "Six-Day War");
    expect(sixDay.u1).toBeGreaterThan(sixDay.u0);
    expect(sixDay.entity.start).toBe(1967);
    expect(sixDay.entity.end).toBe(1967);
  });

  it("buildStrandGeometry builds 3D buffers + buckets and pickStrandAtScreen3D obeys visibleTypeMask", () => {
    const pRes = peopleStrands([{ id: "p1", name: "Einstein", qid: "Q937", birth: 1879, death: 1955 }], tMin, tMax);
    const tRes = threadStrands(sampleThreads, tMin, tMax);
    const all = pRes.strands.concat(tRes.strands);
    const geom = buildStrandGeometry(all);

    expect(geom.strandCount).toBe(8);
    expect(geom.coords3D.length).toBeGreaterThan(0);
    expect(geom.buckets.length).toBeGreaterThan(0);
    expect(geom.seg3D.length).toBe(geom.segmentCount * 6);

    // Pick World War II (wars) in 3D screen space
    const ww2Idx = all.findIndex((s) => s.entity?.name === "World War II");
    expect(ww2Idx).toBeGreaterThan(0);
    const pMid = Math.floor((geom.offsets[ww2Idx] + geom.offsets[ww2Idx + 1]) / 2);
    const wx = geom.coords3D[pMid * 3];
    const wy = geom.coords3D[pMid * 3 + 1];
    const wz = geom.coords3D[pMid * 3 + 2];

    const rot = buildRotationMatrix(DEFAULT_YAW, DEFAULT_PITCH);
    const cam = {
      tx: wx,
      ty: wy,
      tz: wz,
      rot,
      zoom: 0.5,
      screenW: 1200,
      screenH: 800,
      perspective: true,
      focalDist: computeFocalDistance(1200, 800, 0.5),
      sceneRadius: 4000,
    };
    const sp = projectPoint3D(wx, wy, wz, cam);

    const warsMask = 1 << THREAD_TYPE_BY_ID.wars.index;
    const countriesOnlyMask = 1 << THREAD_TYPE_BY_ID.countries.index;

    expect(pickStrandAtScreen3D(geom, cam, sp.x, sp.y, 8, ALL_THREAD_TYPES_MASK)).toBe(ww2Idx);
    expect(pickStrandAtScreen3D(geom, cam, sp.x, sp.y, 8, warsMask)).toBe(ww2Idx);
    expect(pickStrandAtScreen3D(geom, cam, sp.x, sp.y, 8, countriesOnlyMask)).not.toBe(ww2Idx);
    expect(pickStrandAtScreen3D(geom, cam, sp.x, sp.y, 8, 0)).toBe(-1);
  });

  it("ALL_THREAD_TYPES_MASK covers all 7 universal thread types", () => {
    expect(THREAD_TYPES.length).toBe(7);
    expect(ALL_THREAD_TYPES_MASK).toBe(0b1111111);
  });

  it("buildStrandGeometry emits valid 3D bounding spheres and fast pickStrandAtScreen3D scales cleanly", () => {
    const people = Array.from({ length: 12000 }, (_, i) => {
      const birth = 1850 + (i % 100);
      return {
        id: `p-${i}`,
        qid: `Q${100000 + i}`,
        name: `Person ${i}`,
        birth,
        death: birth + 55 + (i % 35),
        sitelinks: 12 + (i % 40),
      };
    });
    const { strands } = peopleStrands(people, tMin, tMax, 1150);
    const geom = buildStrandGeometry(strands);

    expect(geom.strandSpheres).toBeInstanceOf(Float32Array);
    expect(geom.strandSpheres.length).toBe(strands.length * 4);
    for (let i = 0; i < 200; i++) {
      expect(geom.strandSpheres[i * 4 + 3]).toBeGreaterThan(0);
    }

    const idx = 42;
    const pMid = Math.floor((geom.offsets[idx] + geom.offsets[idx + 1]) / 2);
    const wx = geom.coords3D[pMid * 3];
    const wy = geom.coords3D[pMid * 3 + 1];
    const wz = geom.coords3D[pMid * 3 + 2];

    const cam = {
      rot: buildRotationMatrix(DEFAULT_YAW, DEFAULT_PITCH),
      tx: wx,
      ty: wy,
      tz: wz,
      zoom: 0.6,
      screenW: 1200,
      screenH: 800,
      perspective: true,
      focalDist: computeFocalDistance(1200, 800, 0.6),
      sceneRadius: 4000,
    };
    const sp = projectPoint3D(wx, wy, wz, cam);

    const t0 = performance.now();
    const picked = pickStrandAtScreen3D(geom, cam, sp.x, sp.y, 12, ALL_THREAD_TYPES_MASK);
    const dt = performance.now() - t0;

    expect(picked).toBeGreaterThanOrEqual(0);
    expect(dt).toBeLessThan(60);
  });

  it("people category bitmask filters pickStrandAtScreen3D and formats multi-category badges", () => {
    expect(PEOPLE_CATEGORIES.length).toBe(10);
    expect(ALL_PEOPLE_CAT_MASK).toBe(0b1111111111);

    const artSciMask = PEOPLE_CATEGORY_BY_ID.artists.bit | PEOPLE_CATEGORY_BY_ID.scientists.bit;
    expect(formatPeopleCategories(artSciMask)).toBe("Scientists · Artists");
    expect(formatPeopleCategories(artSciMask | PEOPLE_CATEGORY_BY_ID.other.bit)).toBe("Scientists · Artists");
    expect(formatPeopleCategories(PEOPLE_CATEGORY_BY_ID.other.bit)).toBe("Other");

    const { strands } = peopleStrands([
      {
        id: "plato",
        qid: "Q859",
        name: "Plato",
        birth: -429,
        death: -349,
        sitelinks: 300,
        cats: PEOPLE_CATEGORY_BY_ID.philosophers.bit,
      },
      {
        id: "leonardo",
        qid: "Q762",
        name: "Leonardo da Vinci",
        birth: 1452,
        death: 1519,
        sitelinks: 305,
        cats: artSciMask,
      },
    ], tMin, tMax, 1150);

    const geom = buildStrandGeometry(strands);
    expect(geom.strandPeopleCat[0]).toBe(PEOPLE_CATEGORY_BY_ID.philosophers.bit);
    expect(geom.strandPeopleCat[1]).toBe(artSciMask);

    const pMid = Math.floor((geom.offsets[0] + geom.offsets[1]) / 2);
    const wx = geom.coords3D[pMid * 3];
    const wy = geom.coords3D[pMid * 3 + 1];
    const wz = geom.coords3D[pMid * 3 + 2];
    const cam = {
      rot: buildRotationMatrix(DEFAULT_YAW, DEFAULT_PITCH),
      tx: wx,
      ty: wy,
      tz: wz,
      zoom: 0.6,
      screenW: 1200,
      screenH: 800,
      perspective: true,
      focalDist: computeFocalDistance(1200, 800, 0.6),
      sceneRadius: 4000,
    };
    const sp = projectPoint3D(wx, wy, wz, cam);

    expect(pickStrandAtScreen3D(geom, cam, sp.x, sp.y, 12, ALL_THREAD_TYPES_MASK, PEOPLE_CATEGORY_BY_ID.philosophers.bit)).toBe(0);
    expect(pickStrandAtScreen3D(geom, cam, sp.x, sp.y, 12, ALL_THREAD_TYPES_MASK, PEOPLE_CATEGORY_BY_ID.athletes.bit)).toBe(-1);
  });

  it("all 6 non-people thread types have sub-categories and filter pickStrandAtScreen3D via 7-type masks", () => {
    for (const t of THREAD_TYPES) {
      const subs = THREAD_SUBCATEGORIES[t.id];
      expect(Array.isArray(subs)).toBe(true);
      expect(subs.length).toBeGreaterThanOrEqual(6);
    }

    const empireBit = THREAD_SUBCATEGORY_BY_TYPE_AND_ID.countries.empires.bit;
    const ancientBit = THREAD_SUBCATEGORY_BY_TYPE_AND_ID.countries.ancient.bit;
    const sovereignBit = THREAD_SUBCATEGORY_BY_TYPE_AND_ID.countries.sovereign.bit;
    expect(formatSubCategories("countries", empireBit | ancientBit)).toBe("Empires · Ancient & Medieval");

    const revBit = THREAD_SUBCATEGORY_BY_TYPE_AND_ID.wars.revolutions.bit;
    const civilBit = THREAD_SUBCATEGORY_BY_TYPE_AND_ID.wars.civil.bit;
    expect(formatSubCategories("wars", revBit)).toBe("Revolutions");

    const { strands } = threadStrands([
      { id: "c1", qid: "Q2277", name: "Roman Empire", type: "countries", start: -27, end: 395, sitelinks: 210, subcats: empireBit | ancientBit },
      { id: "w1", qid: "Q6534", name: "French Revolution", type: "wars", start: 1789, end: 1799, sitelinks: 200, subcats: revBit },
    ], tMin, tMax, 1150);

    const geom = buildStrandGeometry(strands);
    expect(geom.strandSubCat[0]).toBe(empireBit | ancientBit);
    expect(geom.strandSubCat[1]).toBe(revBit);

    // Project midpoint of French Revolution
    const pMid = Math.floor((geom.offsets[1] + geom.offsets[2]) / 2);
    const wx = geom.coords3D[pMid * 3];
    const wy = geom.coords3D[pMid * 3 + 1];
    const wz = geom.coords3D[pMid * 3 + 2];
    const cam = {
      rot: buildRotationMatrix(DEFAULT_YAW, DEFAULT_PITCH),
      tx: wx,
      ty: wy,
      tz: wz,
      zoom: 0.6,
      screenW: 1200,
      screenH: 800,
      perspective: true,
      focalDist: computeFocalDistance(1200, 800, 0.6),
      sceneRadius: 4000,
    };
    const sp = projectPoint3D(wx, wy, wz, cam);

    const warsRevMasks = [...ALL_SUBCAT_MASKS];
    warsRevMasks[THREAD_TYPE_BY_ID.wars.index] = revBit;
    const warsCivilMasks = [...ALL_SUBCAT_MASKS];
    warsCivilMasks[THREAD_TYPE_BY_ID.wars.index] = civilBit;

    expect(pickStrandAtScreen3D(geom, cam, sp.x, sp.y, 12, ALL_THREAD_TYPES_MASK, warsRevMasks)).toBe(1);
    expect(pickStrandAtScreen3D(geom, cam, sp.x, sp.y, 12, ALL_THREAD_TYPES_MASK, warsCivilMasks)).toBe(-1);

    const countrySovMasks = [...ALL_SUBCAT_MASKS];
    countrySovMasks[THREAD_TYPE_BY_ID.countries.index] = sovereignBit;
    const cMid = Math.floor((geom.offsets[0] + geom.offsets[1]) / 2);
    const cCam = { ...cam, tx: geom.coords3D[cMid * 3], ty: geom.coords3D[cMid * 3 + 1], tz: geom.coords3D[cMid * 3 + 2] };
    const csp = projectPoint3D(cCam.tx, cCam.ty, cCam.tz, cCam);
    expect(pickStrandAtScreen3D(geom, cCam, csp.x, csp.y, 12, ALL_THREAD_TYPES_MASK, countrySovMasks)).toBe(-1);
  });
});
