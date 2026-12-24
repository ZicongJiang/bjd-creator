import {
  AlwaysStencilFunc, AmbientLight, BackSide, BufferAttribute, BufferGeometry, Color, DecrementWrapStencilOp, DirectionalLight, DoubleSide, FrontSide, Group, IncrementWrapStencilOp, LineBasicMaterial, LineSegments, Mesh,
  MeshBasicMaterial, MeshStandardMaterial, NotEqualStencilFunc, OrthographicCamera, Plane, PlaneGeometry, Raycaster, ReplaceStencilOp, Scene, SphereGeometry, Vector2, Vector3, WebGLRenderer,
} from 'three';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { TriMesh } from '../core/stl';
import { inTriangle, type Anchor, type HeadMesh } from '../head/rig';
import type { Frame, PartMesh } from '../head/build-structure';
import type { PartMeshes } from '../production/run';
import type { Project } from '../core/project';

export type CameraName = Project['view']['camera'];

const DIRECTIONS: Record<CameraName, [number, number, number]> = {
  front: [0, 0, 1], side: [1, 0, 0], back: [0, 0, -1], 'three-quarter': [1, 0.5, 1.4],
};
const COLORS: Record<keyof PartMeshes, string> = {
  face: '#e6ddd4', cap: '#a9bfc9', eyeL: '#5f8f78', eyeR: '#5f8f78', neck: '#c3b59f',
};

type Vec = [number, number, number];

/** A dot on the head that the user can drag. */
export interface Handle {
  id: string;
  label: string;
  color: string;
  at: Vec;
  /** Nearby skin vertex. Its normal tells whether the dot faces the camera. */
  vertex: number;
}

/** Shows parts in millimetres. Display state never feeds back into geometry. */
export class Viewer {
  private readonly renderer = new WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, stencil: true });
  private readonly scene = new Scene();
  private readonly camera = new OrthographicCamera(-60, 60, 60, -60, -1000, 2000);
  private readonly controls: OrbitControls;
  /** Production space (Z up, face -Y) turned into Three.js space (Y up, face +Z). */
  private readonly production = new Group();
  private readonly parts = new Map<string, Mesh>();
  private readonly overlaps = new Group();
  private readonly marker: Mesh;
  private readonly clip = new Plane(new Vector3(-1, 0, 0), 0);
  private readonly resize: ResizeObserver;
  private explode = 0;
  private model: Mesh | null = null;
  /** Face shell with everything drawn on it, and the cap. Each moves as one when exploded. */
  private readonly face = new Group();
  private head: { face: Skin; cap: Skin | null } | null = null;
  /** Finished hollow parts. While shown, they stand in for the smooth skins. */
  private cut: Mesh[] = [];
  private section = false;
  private sheet: Mesh<PlaneGeometry, MeshBasicMaterial> | null = null;
  private headHeight = 80;
  private headExplode = 0;
  private readonly strips: LineSegments2[] = [];
  private readonly dots = new Map<string, { element: HTMLElement; handle: Handle }>();
  /** Called while a dot is dragged over the skin, with a point on the shown mesh, and once at the end with null. */
  onDrag: ((id: string, to: Anchor | null) => void) | null = null;

  constructor(private readonly host: HTMLElement) {
    host.append(this.renderer.domElement);
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.scene.background = new Color('#f3f1ed');
    this.scene.add(new AmbientLight('#ffffff', 1.3), this.production);
    for (const [x, y, z, intensity] of [[60, 90, 120, 2], [-90, 30, 40, 0.8], [20, 40, -120, 1.2]] as const) {
      const light = new DirectionalLight('#ffffff', intensity);
      light.position.set(x, y, z);
      this.scene.add(light);
    }
    this.production.rotation.x = -Math.PI / 2;
    this.marker = new Mesh(new SphereGeometry(1.2), new MeshStandardMaterial({ color: '#c62828', depthTest: false }));
    this.marker.renderOrder = 2;
    this.marker.visible = false;
    this.production.add(this.overlaps, this.marker, this.face);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.addEventListener('change', this.render);
    this.resize = new ResizeObserver(this.fit);
    this.resize.observe(host);
    this.setCamera('three-quarter');
  }

  dispose(): void {
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.resize.disconnect();
    this.controls.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
    for (const { element } of this.dots.values()) element.remove();
  }

  setCamera(name: CameraName): void {
    const [x, y, z] = DIRECTIONS[name];
    this.camera.position.set(x, y, z).normalize().multiplyScalar(300);
    this.controls.target.set(0, 0, 0);
    this.controls.update();
    this.fit();
  }

  setModel(mesh: Mesh): void {
    this.model = mesh;
    mesh.material = new MeshStandardMaterial({ color: COLORS.face, flatShading: true, roughness: 0.7 });
    const scaled = new Group();
    scaled.scale.setScalar(1000);
    scaled.add(mesh);
    this.scene.add(scaled);
    this.camera.zoom = 3;
    this.fit();
  }

  setParts(meshes: PartMeshes, overlaps: TriMesh[]): void {
    for (const [name, data] of Object.entries(meshes) as [keyof PartMeshes, TriMesh][]) {
      let mesh = this.parts.get(name);
      if (!mesh) {
        mesh = new Mesh(new BufferGeometry(), new MeshStandardMaterial({
          color: COLORS[name], flatShading: true, roughness: 0.75, side: DoubleSide,
        }));
        this.parts.set(name, mesh);
        this.production.add(mesh);
      }
      mesh.geometry.dispose();
      mesh.geometry = toGeometry(data);
    }
    for (const old of this.overlaps.children as Mesh[]) {
      old.geometry.dispose();
      (old.material as MeshStandardMaterial).dispose();
    }
    this.overlaps.clear();
    for (const data of overlaps) {
      const hit = new Mesh(toGeometry(data), new MeshStandardMaterial({
        color: '#d32f2f', emissive: '#7a0000', depthTest: false, transparent: true, opacity: 0.85,
      }));
      hit.renderOrder = 1;
      this.overlaps.add(hit);
    }
    this.marker.visible = false;
    this.setExplode(this.explode);
  }

  /** Show a head standing on z = 0. A second call swaps the meshes and keeps the camera. */
  initHead(face: HeadMesh, cap: HeadMesh | null, faceLines: Uint32Array, capLines: Uint32Array | null): void {
    this.head?.face.dispose();
    this.head?.cap?.dispose();
    this.head = { face: new Skin(face, faceLines), cap: cap && capLines ? new Skin(cap, capLines) : null };
    this.face.add(this.head.face.group);
    if (this.head.cap) this.production.add(this.head.cap.group);
  }

  /** Fit the view to a head of this height. */
  setHeadHeight(heightMm: number): void {
    this.headHeight = heightMm;
    this.camera.zoom = 110 / heightMm / this.spread(this.headExplode);
    this.fit();
  }

  /** How much more room the head needs with its parts this far apart. */
  private spread(distance: number): number {
    return 1 + (0.7 * distance) / this.headHeight;
  }

  updateHead(face: Float64Array, cap: Float64Array | null, colors: Float32Array | null, showCage: boolean, topMm: number): void {
    if (!this.head) return;
    this.production.position.y = -topMm / 2;
    this.head.face.update(face, colors, showCage);
    if (cap) this.head.cap?.update(cap, null, showCage);
    this.render();
  }

  /** Show the hollow parts, or null for the smooth head. The skins stay for picking. */
  setCut(parts: { face: PartMesh; cap: PartMesh } | null): void {
    for (const old of this.cut.splice(0)) {
      old.removeFromParent();
      old.geometry.dispose();
      (old.material as MeshStandardMaterial).dispose();
    }
    if (!this.head) return;
    this.head.face.mesh.visible = !parts;
    if (this.head.cap) this.head.cap.mesh.visible = !parts;
    if (parts && this.head.cap) {
      for (const [group, { view }, color, order] of [[this.face, parts.face, SECTION.face, 1], [this.head.cap.group, parts.cap, SECTION.cap, 2]] as const) {
        const geometry = new BufferGeometry();
        geometry.setAttribute('position', new BufferAttribute(view.positions, 3));
        geometry.setAttribute('normal', new BufferAttribute(view.normals, 3));
        geometry.setAttribute('color', new BufferAttribute(view.positions.map((_, i) => SKIN[i % 3]!), 3));
        geometry.setIndex(new BufferAttribute(view.indices, 1));
        const meshes = [new Mesh(geometry, skinMaterial()), ...this.sectionFill(geometry, color, order)];
        this.cut.push(...meshes);
        group.add(...meshes);
      }
    }
    this.setHeadSection(this.section);
  }

  /**
   * Fill the walls where the section plane cuts them. Counting back faces up and front
   * faces down leaves a mark in the stencil exactly where the plane runs inside material.
   */
  private sectionFill(geometry: BufferGeometry, color: string, order: number): Mesh[] {
    const count = [[BackSide, IncrementWrapStencilOp], [FrontSide, DecrementWrapStencilOp]] as const;
    const marks = count.map(([side, op]) => {
      const mark = new Mesh(geometry, new MeshBasicMaterial({
        side, depthWrite: false, depthTest: false, colorWrite: false, clippingPlanes: [this.clip],
        stencilWrite: true, stencilFunc: AlwaysStencilFunc, stencilFail: op, stencilZFail: op, stencilZPass: op,
      }));
      mark.renderOrder = order;
      return mark;
    });
    const fill = new Mesh(new PlaneGeometry(600, 600).rotateY(Math.PI / 2), new MeshBasicMaterial({
      color, side: DoubleSide, stencilWrite: true, stencilRef: 0, stencilFunc: NotEqualStencilFunc,
      stencilFail: ReplaceStencilOp, stencilZFail: ReplaceStencilOp, stencilZPass: ReplaceStencilOp,
    }));
    fill.renderOrder = order + 0.5;
    fill.onAfterRender = (renderer) => renderer.clearStencil();
    return [...marks, fill];
  }

  /** Cut the hollow parts open along the middle plane and show the doll's right half. */
  setHeadSection(on: boolean): void {
    this.section = on;
    this.clip.constant = 0;
    this.renderer.localClippingEnabled = on;
    this.cut.forEach((mesh, i) => {
      // Four meshes per part: the part itself, two that count, and the fill.
      if (i % 4 === 0) (mesh.material as MeshStandardMaterial).clippingPlanes = on ? [this.clip] : [];
      else mesh.visible = on;
    });
    this.render();
  }

  /** Show where the head gets cut, or hide it with null. */
  setPlane(plane: Frame | null): void {
    if (plane && !this.sheet) {
      this.sheet = new Mesh(new PlaneGeometry(1, 1), new MeshBasicMaterial({ color: '#1f5c55', transparent: true, opacity: 0.22, side: DoubleSide, depthWrite: false }));
      this.sheet.renderOrder = 4;
      this.production.add(this.sheet);
    }
    if (this.sheet) {
      this.sheet.visible = plane !== null;
      if (plane) {
        this.sheet.scale.setScalar(this.headHeight * 1.1);
        this.sheet.position.set(...plane.center);
        this.sheet.quaternion.setFromUnitVectors(new Vector3(0, 0, 1), new Vector3(...plane.axis));
      }
    }
    this.render();
  }

  /** Move face and cap apart along `open`, and step back so that both stay in view. */
  explodeHead(distance: number, open: readonly [number, number, number]): void {
    this.camera.zoom *= this.spread(this.headExplode) / this.spread(distance);
    this.headExplode = distance;
    this.face.position.set(...open).multiplyScalar(-distance / 2);
    this.head?.cap?.group.position.set(...open).multiplyScalar(distance / 2);
    this.camera.updateProjectionMatrix();
    this.render();
  }

  /** Draw control lines on the skin (null leaves a gap) and their handles. Call it after updateHead. */
  setLines(lines: { color: string; points: (Vec | null)[] }[], handles: Handle[]): void {
    lines.forEach(({ color, points }, i) => {
      const segments = points.flatMap((p, k) => {
        const next = points[k + 1];
        return p && next ? [...p, ...next] : [];
      });
      // Keep the material, because a new one compiles its shader again.
      const strip = (this.strips[i] ??= new LineSegments2(new LineSegmentsGeometry(), new LineMaterial({ linewidth: 3 })));
      strip.material.color.set(color);
      strip.geometry.dispose();
      strip.geometry = new LineSegmentsGeometry();
      if (segments.length > 0) strip.geometry.setPositions(segments);
      strip.visible = segments.length > 0;
      this.face.add(strip);
    });
    for (const unused of this.strips.slice(lines.length)) unused.visible = false;
    const wanted = new Set(handles.map((h) => h.id));
    for (const [id, dot] of this.dots) if (!wanted.has(id)) { dot.element.remove(); this.dots.delete(id); }
    for (const handle of handles) {
      const dot = this.dots.get(handle.id);
      if (dot) dot.handle = handle;
      else this.dots.set(handle.id, { element: this.createDot(handle), handle });
    }
    this.placeDots();
    this.render();
  }

  private createDot({ id, label, color }: Handle): HTMLElement {
    const element = document.createElement('div');
    element.className = 'handle';
    element.title = label;
    element.dataset.handle = id;
    element.style.color = color;
    element.addEventListener('pointerdown', (e) => { e.preventDefault(); element.setPointerCapture(e.pointerId); });
    element.addEventListener('pointermove', (e) => {
      const to = element.hasPointerCapture(e.pointerId) && this.pick(e.clientX, e.clientY);
      if (to) this.onDrag?.(id, to);
    });
    element.addEventListener('lostpointercapture', () => this.onDrag?.(id, null));
    this.host.append(element);
    return element;
  }

  private pick(clientX: number, clientY: number): Anchor | null {
    if (!this.head) return null;
    const box = this.renderer.domElement.getBoundingClientRect();
    const ray = new Raycaster();
    ray.setFromCamera(new Vector2(((clientX - box.left) / box.width) * 2 - 1, 1 - ((clientY - box.top) / box.height) * 2), this.camera);
    const hit = ray.intersectObject(this.head.face.mesh)[0];
    return hit?.barycoord ? inTriangle(hit.faceIndex!, hit.barycoord.y, hit.barycoord.z) : null;
  }

  private placeDots(): void {
    const normals = this.head?.face.mesh.geometry.getAttribute('normal');
    if (!normals || this.dots.size === 0) return;
    this.face.updateWorldMatrix(true, false);
    const view = this.camera.getWorldDirection(new Vector3());
    const { clientWidth: w, clientHeight: h } = this.host;
    for (const { element, handle } of this.dots.values()) {
      const normal = new Vector3().fromBufferAttribute(normals, handle.vertex).transformDirection(this.face.matrixWorld);
      const at = this.face.localToWorld(new Vector3(...handle.at)).project(this.camera);
      element.hidden = normal.dot(view) > -0.1;
      element.style.transform = `translate(${((at.x + 1) / 2) * w}px, ${((1 - at.y) / 2) * h}px)`;
    }
  }

  /** Move parts along their real assembly directions. */
  setExplode(distance: number): void {
    this.explode = distance;
    this.parts.get('cap')?.position.set(0, distance, 0);
    this.parts.get('eyeL')?.position.set(0, distance / 2, 0);
    this.parts.get('eyeR')?.position.set(0, distance / 2, 0);
    this.parts.get('neck')?.position.set(0, 0, -distance / 2);
    this.overlaps.visible = distance === 0;
    this.render();
  }

  setSection(x: number | null): void {
    this.clip.constant = x ?? 0;
    this.renderer.clippingPlanes = x === null ? [] : [this.clip];
    this.render();
  }

  setVisible(name: keyof PartMeshes, visible: boolean): void {
    const mesh = this.parts.get(name);
    if (mesh) mesh.visible = visible;
    this.render();
  }

  mark(at: readonly [number, number, number]): void {
    this.marker.position.set(...at);
    this.marker.visible = true;
    this.render();
  }

  /** Draw once before the next frame, however many changes ask for it. */
  render = (): void => {
    this.frame ??= requestAnimationFrame(() => {
      this.frame = null;
      this.renderer.render(this.scene, this.camera);
      this.placeDots();
    });
  };
  private frame: number | null = null;

  private readonly fit = (): void => {
    const { clientWidth: w, clientHeight: h } = this.host;
    if (w === 0 || h === 0) return;
    const half = this.model ? 60 : 75;
    const aspect = w / h;
    Object.assign(this.camera, {
      left: -half * Math.max(aspect, 1), right: half * Math.max(aspect, 1),
      top: half / Math.min(aspect, 1), bottom: -half / Math.min(aspect, 1),
    });
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.render();
  };
}

function toGeometry(data: TriMesh): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(data.positions), 3));
  geometry.setIndex(new BufferAttribute(data.indices, 1));
  geometry.computeVertexNormals();
  return geometry;
}

export const SKIN = [0.66, 0.6, 0.54] as const;
/** Cut material of each part in a section. */
const SECTION = { face: '#c58f6c', cap: '#6f9bb0' };
const skinMaterial = (): MeshStandardMaterial => new MeshStandardMaterial({
  color: '#ffffff', vertexColors: true, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2,
});

/** One part of the head as drawn: smooth skin with a sharp edge around the mating surface. */
class Skin {
  readonly group = new Group();
  readonly mesh: Mesh<BufferGeometry, MeshStandardMaterial>;
  private readonly lines: LineSegments<BufferGeometry, LineBasicMaterial>;
  /** Extra copies of the vertices on the sharp edge, so that each side has its own normal. */
  private readonly copies: Uint32Array;
  private readonly triangles: Uint32Array;

  constructor({ count, quads, triangles, mate }: HeadMesh, lines: Uint32Array) {
    const outside = new Uint8Array(count);
    for (let i = 0; i < quads.length; i++) if (!mate[i >> 2]) outside[quads[i]!] = 1;
    const copyOf = new Map<number, number>();
    this.triangles = triangles.slice();
    for (let i = 0; i < triangles.length; i++) {
      const v = triangles[i]!;
      if (!mate[Math.floor(i / 6)] || !outside[v]) continue;
      let copy = copyOf.get(v);
      if (copy === undefined) copyOf.set(v, copy = count + copyOf.size);
      this.triangles[i] = copy;
    }
    this.copies = Uint32Array.from(copyOf.keys());
    this.mesh = new Mesh(new BufferGeometry(), skinMaterial());
    this.mesh.geometry.setIndex(new BufferAttribute(this.triangles, 1));
    this.lines = new LineSegments(new BufferGeometry(), new LineBasicMaterial({ color: '#1d3b38', transparent: true, opacity: 0.6 }));
    this.lines.geometry.setIndex(new BufferAttribute(lines, 1));
    this.group.add(this.mesh, this.lines);
  }

  update(positions: Float64Array, colors: Float32Array | null, showLines: boolean): void {
    const n = positions.length;
    const all = new Float32Array(n + this.copies.length * 3);
    const tint = new Float32Array(all.length);
    all.set(positions);
    if (colors) tint.set(colors); else for (let i = 0; i < n; i++) tint[i] = SKIN[i % 3]!;
    this.copies.forEach((v, i) => {
      for (let k = 0; k < 3; k++) {
        all[n + i * 3 + k] = all[v * 3 + k]!;
        tint[n + i * 3 + k] = tint[v * 3 + k]!;
      }
    });
    const { geometry } = this.mesh;
    geometry.setAttribute('position', new BufferAttribute(all, 3));
    geometry.setAttribute('color', new BufferAttribute(tint, 3));
    geometry.setAttribute('normal', new BufferAttribute(smoothNormals(all, this.triangles), 3));
    geometry.computeBoundingSphere();
    this.lines.geometry.setAttribute('position', geometry.getAttribute('position'));
    this.lines.geometry.boundingSphere = geometry.boundingSphere;
    this.lines.visible = showLines;
  }

  dispose(): void {
    this.group.removeFromParent();
    for (const part of [this.mesh, this.lines]) { part.geometry.dispose(); part.material.dispose(); }
  }
}

/** Area-weighted vertex normals. Does what computeVertexNormals does, several times faster. */
function smoothNormals(p: ArrayLike<number>, triangles: ArrayLike<number>): Float32Array {
  const out = new Float32Array(p.length);
  for (let i = 0; i < triangles.length; i += 3) {
    const a = triangles[i]! * 3;
    const b = triangles[i + 1]! * 3;
    const c = triangles[i + 2]! * 3;
    const ux = p[b]! - p[a]!, uy = p[b + 1]! - p[a + 1]!, uz = p[b + 2]! - p[a + 2]!;
    const vx = p[c]! - p[a]!, vy = p[c + 1]! - p[a + 1]!, vz = p[c + 2]! - p[a + 2]!;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    out[a]! += nx; out[a + 1]! += ny; out[a + 2]! += nz;
    out[b]! += nx; out[b + 1]! += ny; out[b + 2]! += nz;
    out[c]! += nx; out[c + 1]! += ny; out[c + 2]! += nz;
  }
  for (let i = 0; i < out.length; i += 3) {
    const l = Math.hypot(out[i]!, out[i + 1]!, out[i + 2]!) || 1;
    out[i]! /= l; out[i + 1]! /= l; out[i + 2]! /= l;
  }
  return out;
}
