import * as T from "three";
import { building, type Box } from "./models";
import { BUILDING_SIZES, isRoad, TileType } from "./constants";
import { CommuteState, planCommute, type Commute } from "./commute";
import type { GameEngine } from "./engine";
import { Traffic } from "./traffic";

export const river = (x: number, z: number, n: number) =>
  Math.abs(x - n / 2 - 11 - 1.4 * Math.sin((z - n / 2) * 0.29)) < 1.65;
const hash = (x: number, z: number) =>
  T.MathUtils.euclideanModulo(Math.sin(x * 53.13 + z * 7.617) * 17341, 1);
const cube = new T.BoxGeometry(),
  crown = new T.DodecahedronGeometry(0.5),
  pine = new T.ConeGeometry(0.59, 1, 7);
const dummy = new T.Object3D(),
  tint = new T.Color();
class Batch {
  rows: Parameters<Box>[] = [];
  add: Box = (...args) => {
    this.rows.push(args);
  };
  constructor(
    public geometry: T.BufferGeometry = cube,
    public material = new T.MeshStandardMaterial({ flatShading: true }),
  ) {}
  bake(group: T.Group) {
    if (!this.rows.length) return;
    const mesh = new T.InstancedMesh(this.geometry, this.material, this.rows.length);
    this.rows.forEach(([x, y, z, w, h, d, c, a = 0, b = 0], i) => {
      dummy.position.set(x, y, z);
      dummy.scale.set(w, h, d);
      dummy.rotation.set(0, a, b, "YXZ");
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      mesh.setColorAt(i, tint.set(c));
    });
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
    this.rows = [];
  }
}
function clear(group: T.Group) {
  for (const m of group.children) if (m instanceof T.InstancedMesh) m.dispose();
  group.clear();
}
export class World {
  scene = new T.Scene();
  camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 600);
  render: T.WebGLRenderer;
  light = new T.DirectionalLight(0xffedd0, 2.25);
  sky = new T.HemisphereLight(0xfffaff, 0xc2dcdd, 1.85);
  center = new T.Vector3();
  angle = -0.53;
  tilt = 0.73;
  zoom = 17;
  private fit = 17;
  n = 128;
  traffic = new Traffic();
  layer = "通常";
  /** 直近の地図で計算した通勤と混雑。車の速さと、通勤・交通レイヤーに使う。 */
  commute: Commute | null = null;
  private staticGroup = new T.Group();
  private dynamicGroup = new T.Group();
  private glass = new Batch();
  private blocks = new Batch();
  private leaves = new Batch(crown);
  private firs = new Batch(pine);
  private glow = new Batch();
  private base = new T.Mesh(
    new T.BoxGeometry(1, 0.4, 1),
    new T.MeshStandardMaterial({ color: 0x98ce75 }),
  );
  private water = new T.Mesh(
    new T.BoxGeometry(1, 0.2, 1),
    new T.MeshStandardMaterial({ color: 0x43c4d9 }),
  );
  grid = new T.GridHelper(1, 1);
  preview = new T.Mesh(
    cube,
    new T.MeshBasicMaterial({ transparent: true, opacity: 0.48, depthTest: false }),
  );
  route = new T.InstancedMesh(
    cube,
    new T.MeshBasicMaterial({ transparent: true, opacity: 0.72, depthTest: false }),
    512,
  );
  private picker = new T.Raycaster();
  private plane = new T.Plane(new T.Vector3(0, 1, 0), 0);
  constructor(canvas: HTMLCanvasElement) {
    this.render = new T.WebGLRenderer({ canvas, antialias: true });
    this.render.shadowMap.enabled = true;
    this.render.shadowMap.type = T.PCFShadowMap;
    this.render.shadowMap.autoUpdate = false;
    this.light.castShadow = true;
    this.light.shadow.mapSize.set(2048, 2048);
    Object.assign(this.light.shadow.camera, {
      left: -20,
      right: 20,
      top: 20,
      bottom: -20,
      near: 0.5,
      far: 100,
    });
    this.light.shadow.normalBias = 0.015;
    this.light.shadow.bias = -0.00025;
    this.base.receiveShadow = this.water.receiveShadow = true;
    this.scene.background = new T.Color(0x99daed);
    this.preview.visible = false;
    this.preview.renderOrder = 10;
    this.route.count = 0;
    this.route.frustumCulled = false;
    this.route.renderOrder = 10;
    this.scene.add(this.route);
    this.scene.add(
      this.light,
      this.light.target,
      this.sky,
      this.base,
      this.water,
      this.staticGroup,
      this.dynamicGroup,
      this.preview,
    );
    this.resize();
  }
  resize() {
    const nextFit = Math.max(17, (24 * innerHeight) / innerWidth);
    this.zoom = Math.max(4, Math.min(this.n * 1.4, (this.zoom * nextFit) / this.fit));
    this.fit = nextFit;
    this.render.setPixelRatio(Math.min(devicePixelRatio, 1.65));
    this.render.setSize(innerWidth, innerHeight);
    this.view();
  }
  showRoute(cells: { x: number; z: number; ok: boolean }[]) {
    const m = this.route;
    m.count = Math.min(512, cells.length);
    for (let i = 0; i < m.count; i++) {
      const { x, z, ok } = cells[i];
      dummy.position.set(x, 0.09, z);
      dummy.scale.set(0.94, 0.05, 0.94);
      dummy.rotation.set(0, 0, 0);
      dummy.updateMatrix();
      m.setMatrixAt(i, dummy.matrix);
      m.setColorAt(i, tint.set(ok ? 0x00ffa4 : 0xff473e));
    }
    m.instanceMatrix.needsUpdate = true;
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
  }
  reset(engine: GameEngine) {
    this.n = engine.state.gridSize;
    const n = this.n;
    engine.canDevelop = (x, z) => !river(x, z, n);
    this.center.set(n / 2 + 1, 0, n / 2 + 0.65);
    this.angle = -0.53;
    this.zoom = this.fit;
    this.tilt = 0.73;
    this.base.scale.set(n, 1, n);
    this.base.position.set((n - 1) / 2, -0.21, (n - 1) / 2);
    this.water.scale.set(n * 4, 1, n * 4);
    this.water.position.set(n / 2, -0.48, n / 2);
    this.scene.remove(this.grid);
    this.grid.dispose();
    this.grid = new T.GridHelper(n, n, 0xffffff, 0xffffff);
    this.grid.position.set((n - 1) / 2, 0.055, (n - 1) / 2);
    this.grid.material.transparent = true;
    this.grid.material.opacity = 0.28;
    this.grid.visible = false;
    this.scene.add(this.grid);
    this.view();
    this.rebuild(engine);
  }
  view() {
    const c = this.camera,
      h = this.zoom / 2,
      w = (h * innerWidth) / innerHeight;
    Object.assign(c, { left: -w, right: w, top: h, bottom: -h });
    this.center.clampScalar(0, this.n - 1);
    c.position.setFromSphericalCoords(240, Math.PI / 2 - this.tilt, this.angle).add(this.center);
    c.lookAt(this.center);
    c.updateProjectionMatrix();
    c.updateMatrixWorld();
    this.light.target.position.copy(this.center);
    this.light.position.copy(this.center).add(new T.Vector3(-14, 24, 9));
    this.render.shadowMap.needsUpdate = true;
  }
  point(x: number, y: number) {
    this.picker.setFromCamera(
      new T.Vector2((2 * x) / innerWidth - 1, 1 - (2 * y) / innerHeight),
      this.camera,
    );
    const hit = new T.Vector3();
    this.picker.ray.intersectPlane(this.plane, hit);
    return hit;
  }
  private tree = (x: number, z: number, s: number) => {
    const k = hash(x, z);
    this.blocks.add(x, 0.22 * s, z, 0.085 * s, 0.44 * s, 0.085 * s, "#866044");
    if (k < 0.34) {
      this.firs.add(x, 0.55 * s, z, 0.56 * s, 0.92 * s, 0.56 * s, "#238663");
      this.firs.add(x, 0.86 * s, z, 0.43 * s, 0.67 * s, 0.43 * s, "#41a965");
    } else
      this.leaves.add(
        x,
        0.56 * s,
        z,
        0.71 * s,
        0.86 * s,
        0.71 * s,
        k < 0.53 ? "#5aae48" : k < 0.8 ? "#87c643" : "#339e58",
        k * 5,
      );
  };
  private road(x: number, z: number, map: number[][], bridge: boolean) {
    const b = this.blocks.add;
    b(x, 0.011, z, 1, 0.038, 1, bridge ? "#e8d9bc" : "#d4d2bd");
    // 細街路は幅を狭め、中央線を引かない。幹線との境目は狭い方の幅に合わせる。
    const trunk = map[z][x] === TileType.ROAD;
    const width = trunk ? 0.68 : 0.54;
    const color = trunk ? "#586372" : "#737d86";
    b(x, 0.033, z, width, 0.008, width, color);
    for (const [u, v] of [
      [1, 0],
      [0, 1],
      [-1, 0],
      [0, -1],
    ]) {
      const next = map[z + v]?.[x + u] ?? TileType.EMPTY;
      if (!isRoad(next)) continue;
      const avenue = trunk && next === TileType.ROAD;
      const arm = avenue ? 0.68 : 0.54;
      const at = 0.25 + width / 4;
      const length = 0.501 - width / 2;
      b(x + at * u, 0.033, z + at * v, u ? length : arm, 0.008, v ? length : arm, color);
      if (!avenue) continue;
      b(x + 0.36 * u, 0.04, z + 0.36 * v, u ? 0.22 : 0.024, 0.004, v ? 0.22 : 0.024, "#fff5db");
    }
    if (bridge) {
      const horizontal = isRoad(map[z][x + 1]) || isRoad(map[z][x - 1]);
      for (const a of [-0.46, 0.46])
        b(
          x + (horizontal ? 0 : a),
          0.095,
          z + (horizontal ? a : 0),
          horizontal ? 1 : 0.04,
          0.145,
          horizontal ? 0.04 : 1,
          "#ef9265",
        );
    }
  }
  rebuild(engine: GameEngine) {
    const s = engine.state,
      n = this.n;
    const commute = planCommute({ map: s.map, allowed: engine.canDevelop });
    this.commute = commute;
    this.traffic.rebuild(engine, commute.levels);
    clear(this.staticGroup);
    const b = this.blocks.add;
    const box: Box = (...args) => {
      if (["#42798f", "#75b5c7", "#33627b", "#9dd7dc"].includes(args[6])) this.glass.add(...args);
      else b(...args);
    };
    const used = new Set<number>();
    for (let z = 0; z < n; z++)
      for (let x = 0; x < n; x++) {
        const tile = s.map[z][x],
          k = hash(x, z),
          wet = river(x, z, n),
          id = z * n + x;
        if (wet) {
          b(x, 0.001, z, 1, 0.021, 1, k > 0.25 ? "#40bfd3" : "#4ac5d7");
          if (k < 0.34) b(x, 0.015, z + k, 0.23 + k, 0.008, 0.045, "#a8edf1");
        }
        if (!tile && !wet) {
          const grove = Math.sin(x * 0.57) + Math.cos(z * 0.71) + Math.sin((x + z) * 0.45);
          if (k < 0.045 + Math.max(0, grove) * 0.23)
            this.tree(x + 0.25 * k, z - 0.2 * k, 0.55 + hash(z, x) * 0.97);
          else if (k > 0.89) b(x, -0.009, z, 0.98, 0.004, 0.98, k > 0.96 ? "#a3d67c" : "#94c973");
        } else if (isRoad(tile)) this.road(x, z, s.map, wet);
        else if (tile && !used.has(id)) {
          const { width: w, height: h } = BUILDING_SIZES[tile] ?? { width: 1, height: 1 };
          for (let i = 0; i < w; i++) for (let j = 0; j < h; j++) used.add(id + j * n + i);
          building(tile, x + (w - 1) / 2, z + (h - 1) / 2, box, this.tree);
        }
        if (s.fireMap[z][x]) this.firs.add(x, 1.25, z, 0.78, 2, 0.78, "#ff4718");
        if (this.layer === "通勤") {
          const state = commute.states[id];
          if (state !== CommuteState.NONE)
            this.glow.add(
              x,
              0.07,
              z,
              0.97,
              0.05,
              0.97,
              state === CommuteState.NEAR
                ? "#00e6a1"
                : state === CommuteState.FAR
                  ? "#ffba21"
                  : "#f74639",
            );
        } else if (this.layer !== "通常" && tile) {
          const value =
            this.layer === "交通"
              ? (commute.levels[id] - 1) / 2
              : this.layer === "電力"
                ? +!s.powerGrid[z][x]
                : this.layer === "水道"
                  ? +!s.waterGrid[z][x]
                  : s.pollutionMap[z][x] / 100;
          if (this.layer !== "交通" || isRoad(tile))
            this.glow.add(
              x,
              0.07,
              z,
              0.97,
              0.05,
              0.97,
              value > 0.68 ? "#f74639" : value > 0.33 ? "#ffba21" : "#00e6a1",
            );
        }
      }
    Object.assign(this.glow.material, { transparent: true, opacity: 0.67, depthTest: false });
    for (const batch of [this.blocks, this.leaves, this.firs, this.glass, this.glow])
      batch.bake(this.staticGroup);
    this.render.shadowMap.needsUpdate = true;
  }
  private vehicles = new T.InstancedMesh(cube, new T.MeshStandardMaterial(), 1200);
  draw(dt: number, day: number) {
    const sun = T.MathUtils.smoothstep(Math.cos((day - 0.5) * Math.PI * 2), -0.44, 0.29);
    this.light.intensity = 0.24 + sun * 2;
    this.sky.intensity = 0.49 + sun * 1.34;
    this.sky.color.set(0x6695ef).lerp(tint.set(0xfffaff), sun);
    this.glass.material.emissive.set(0xffc25c).multiplyScalar(1 - sun);
    this.traffic.update(dt);
    const m = this.vehicles;
    if (!m.parent) {
      this.dynamicGroup.add(m);
      m.frustumCulled = false;
    }
    let i = 0;
    for (const { x, z, angle, kind, color } of this.traffic.agents) {
      const person = kind === "person",
        bus = kind === "bus";
      const part = (y: number, w: number, h: number, d: number, c: string) => {
        dummy.position.set(x, y, z);
        dummy.scale.set(w, h, d);
        dummy.rotation.set(0, angle, 0);
        dummy.updateMatrix();
        m.setMatrixAt(i, dummy.matrix);
        m.setColorAt(i++, tint.set(c));
      };
      if (person) {
        part(0.103, 0.048, 0.13, 0.045, color);
        part(0.19, 0.059, 0.056, 0.058, "#ffdab4");
      } else {
        part(0.106, 0.17, 0.11, bus ? 0.63 : 0.31, color);
        part(0.18, 0.145, bus ? 0.125 : 0.067, bus ? 0.58 : 0.174, "#32495b");
        part(bus ? 0.25 : 0.216, 0.15, 0.02, bus ? 0.58 : 0.18, bus ? "#fff4d1" : color);
      }
    }
    m.count = i;
    m.instanceMatrix.needsUpdate = true;
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
    this.render.render(this.scene, this.camera);
  }
}
