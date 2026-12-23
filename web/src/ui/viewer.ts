import {
  AmbientLight, BufferAttribute, BufferGeometry, Color, DirectionalLight, DoubleSide, Group, LineBasicMaterial, LineSegments, Mesh,
  MeshStandardMaterial, OrthographicCamera, Plane, Scene, SphereGeometry, Vector3, WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { TriMesh } from '../core/stl';
import type { PartMeshes } from '../production/run';
import type { Project } from '../core/project';

export type CameraName = Project['view']['camera'];

const DIRECTIONS: Record<CameraName, [number, number, number]> = {
  front: [0, 0, 1], side: [1, 0, 0], back: [0, 0, -1], 'three-quarter': [1, 0.5, 1.4],
};
const COLORS: Record<keyof PartMeshes, string> = {
  face: '#e6ddd4', cap: '#a9bfc9', eyeL: '#5f8f78', eyeR: '#5f8f78', neck: '#c3b59f',
};

/** Shows parts in millimetres. Display state never feeds back into geometry. */
export class Viewer {
  private readonly renderer = new WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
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
  private head: { skin: Mesh; lines: LineSegments } | null = null;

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
    this.production.add(this.overlaps, this.marker);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.addEventListener('change', this.render);
    this.resize = new ResizeObserver(this.fit);
    this.resize.observe(host);
    this.setCamera('three-quarter');
  }

  dispose(): void {
    this.resize.disconnect();
    this.controls.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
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

  /** Show a head model standing on z = 0. A second call swaps the mesh and keeps the camera. */
  initHead(triangles: Uint32Array, lines: Uint32Array): void {
    if (this.head) {
      for (const old of [this.head.skin, this.head.lines]) {
        old.removeFromParent();
        old.geometry.dispose();
        (old.material as MeshStandardMaterial | LineBasicMaterial).dispose();
      }
    }
    const skin = new Mesh(new BufferGeometry(), new MeshStandardMaterial({
      color: '#ffffff', vertexColors: true, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2,
    }));
    skin.geometry.setIndex(new BufferAttribute(triangles, 1));
    const net = new LineSegments(new BufferGeometry(), new LineBasicMaterial({ color: '#1d3b38', transparent: true, opacity: 0.6 }));
    net.geometry.setIndex(new BufferAttribute(lines, 1));
    this.head = { skin, lines: net };
    this.production.add(skin, net);
  }

  setHeadHeight(heightMm: number): void {
    this.production.position.y = -heightMm / 2;
    this.camera.zoom = 125 / heightMm;
    this.fit();
  }

  updateHead(skin: Float64Array, cage: Float64Array, colors: Float32Array, showCage: boolean): void {
    if (!this.head) return;
    const { geometry } = this.head.skin;
    geometry.setAttribute('position', new BufferAttribute(new Float32Array(skin), 3));
    geometry.setAttribute('color', new BufferAttribute(colors, 3));
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
    this.head.lines.geometry.setAttribute('position', new BufferAttribute(new Float32Array(cage), 3));
    this.head.lines.geometry.computeBoundingSphere();
    this.head.lines.visible = showCage;
    this.render();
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

  render = (): void => {
    this.renderer.render(this.scene, this.camera);
  };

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
