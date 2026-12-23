import { cameraInput } from "../lib/camera-input";
import { observeSceneSize, sceneRender } from "../lib/scene-render";
import { useEffect, useRef, useState } from "react";
import { Minus, Plus, RotateCcw } from "lucide-react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { surfaceProjector } from "../lib/surface-projector";
import { roomTexture } from "../lib/room-texture";
import type { Asset } from "../lib/types";
import type { ReconstructedScene } from "../lib/reconstruction";
import { reconstructionGeometry } from "../lib/reconstruction-geometry";

type View = {
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  render: () => void;
  fit: () => void;
  photo: (index: number) => void;
  fill: (enabled: boolean) => void;
};

export default function ReconstructedRoomScene({
  data,
  photos,
}: {
  data?: ReconstructedScene;
  photos: Asset[];
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<View | null>(null);
  const [filled, setFilled] = useState(false);
  const [fillError, setFillError] = useState(false);
  const sourceKeys = JSON.stringify(
    data?.cameras.map((c) => photos.find((p) => p.id === c.assetId)?.key) ?? [],
  );
  const [error, setError] = useState("");
  useEffect(() => {
    if (!data) return;
    const element = host.current!;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true });
    } catch {
      setError(
        "3D needs WebGL. Enable hardware acceleration or try another browser. Your reconstruction has been saved.",
      );
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setClearColor("#eeede9");
    element.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 1000);
    const controls = new OrbitControls(camera, renderer.domElement);
    const { render, renderPartial, cancel } = sceneRender(() => renderer.render(scene, camera));
    controls.addEventListener("change", render);
    const { geometry, upright, transform } = reconstructionGeometry(data);
    const material = new THREE.PointsMaterial({
      vertexColors: true,
      size: data.kind === "dense" ? 3.5 * renderer.getPixelRatio() : 2.5,
      sizeAttenuation: false,
    });
    scene.add(new THREE.Points(geometry, material));
    const cameraPoints: THREE.Vector3[] = [];
    const recovered = data.cameras.map((pose) => ({
      position: transform(new THREE.Vector3(...pose.position)),
      rotation: upright.clone().multiply(new THREE.Quaternion(...pose.rotation)),
      pose,
    }));
    for (const { position, rotation, pose } of recovered) {
      const z = 0.45;
      const corners = [
        [0, 0],
        [pose.width, 0],
        [pose.width, pose.height],
        [0, pose.height],
      ].map(([x, y]) =>
        new THREE.Vector3(((x - pose.cx) / pose.fx) * z, ((y - pose.cy) / pose.fy) * z, z)
          .applyQuaternion(rotation)
          .add(position),
      );
      for (let i = 0; i < 4; i++)
        cameraPoints.push(position, corners[i], corners[i], corners[(i + 1) % 4]);
    }
    const cameraGeometry = new THREE.BufferGeometry().setFromPoints(cameraPoints);
    const cameraMaterial = new THREE.LineBasicMaterial({ color: "#c23a2b" });
    if (data.kind !== "dense") scene.add(new THREE.LineSegments(cameraGeometry, cameraMaterial));
    geometry.computeBoundingSphere();
    const sphere = geometry.boundingSphere ?? new THREE.Sphere(new THREE.Vector3(), 5);
    function fit(aspect = camera.aspect) {
      camera.aspect = aspect;
      const halfFov = THREE.MathUtils.degToRad(45 / 2);
      const fov = Math.min(halfFov, Math.atan(Math.tan(halfFov) * camera.aspect));
      camera.fov = 45;
      const distance = (Math.max(sphere.radius, 1) / Math.sin(fov)) * 1.15;
      controls.target.copy(sphere.center);
      camera.position
        .copy(sphere.center)
        .add(new THREE.Vector3(0.8, 0.6, 1).normalize().multiplyScalar(distance));
      controls.minDistance = 0.1;
      controls.maxDistance = distance * 4;
      camera.updateProjectionMatrix();
      controls.update();
      render();
    }
    const keys: (string | null)[] = JSON.parse(sourceKeys);
    let selected = 0,
      enabled = false;
    const surfaces = new Map<number, ReturnType<typeof createSurface>>();
    let projector: ReturnType<typeof surfaceProjector> | undefined;
    function disposeSurface(index: number) {
      const entry = surfaces.get(index);
      if (!entry) return;
      surfaces.delete(index);
      const { mesh } = entry;
      scene.remove(mesh);
      mesh.geometry.dispose();
      mesh.material.map?.dispose();
      mesh.material.dispose();
    }
    function createSurface(index: number) {
      // The texture and the projection can finish in either order.
      function ready() {
        if (surfaces.get(index) !== entry || !texture.image || entry.supportCount === undefined)
          return;
        scene.add(mesh);
        if (!mesh.visible) return;
        if ([...surfaces.values()].every((item) => item.mesh.parent)) render();
        else renderPartial();
      }
      const texture = roomTexture(
        keys[index]!,
        (photo) => {
          if (mesh.visible) renderer.initTexture(photo);
          ready();
        },
        () => {
          disposeSurface(index);
          if (index === selected) setFillError(true);
        },
        index === selected ? "high" : "low",
      );
      const mesh = new THREE.Mesh(
        new THREE.BufferGeometry(),
        new THREE.MeshBasicMaterial({ map: texture, side: THREE.DoubleSide }),
      );
      const entry: { mesh: typeof mesh; ready: () => void; supportCount?: number } = {
        mesh,
        ready,
      };
      return entry;
    }
    function prepareSurfaces(indices: number[]) {
      projector ??= surfaceProjector(
        geometry.getAttribute("position").array as Float32Array,
        recovered.map(({ position, rotation, pose }) => ({
          ...pose,
          position: position.toArray(),
          rotation: rotation.toArray(),
        })),
        (index, { vertices, uv, indices, supportCount }) => {
          const surface = surfaces.get(index);
          if (!surface) return;
          const target = surface.mesh.geometry;
          target.setAttribute("position", new THREE.BufferAttribute(vertices, 3));
          target.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
          target.setIndex(new THREE.BufferAttribute(indices, 1));
          target.setDrawRange(0, index === selected ? Infinity : supportCount);
          surface.supportCount = supportCount;
          surface.ready();
        },
      );
      projector.request(indices);
    }
    function fill(active: boolean) {
      enabled = active;
      setFillError(false);
      // New textures request their own frame on load. Drawing the same
      // point cloud again first can block that frame on slower GPUs.
      if (surfaces.size) render();
      if (!active || !keys[selected]) {
        projector?.request([]);
        for (const { mesh } of surfaces.values()) mesh.visible = false;
        if (active) setFillError(true);
        return;
      }
      // Limit texture memory to the selected camera and the two most separated
      // supporting views. Render the primary surface first to break depth ties.
      const views = [selected];
      const candidates = recovered.map((_, i) => i).filter((i) => i !== selected && keys[i]);
      while (views.length < 3 && candidates.length) {
        const separation = (i: number) =>
          Math.min(
            ...views.map((j) => recovered[i].position.distanceToSquared(recovered[j].position)),
          );
        candidates.sort((a, b) => separation(b) - separation(a));
        views.push(candidates.shift()!);
      }
      for (const index of surfaces.keys()) {
        if (!views.includes(index)) disposeSurface(index);
      }
      for (const [order, index] of views.entries()) {
        let surface = surfaces.get(index);
        if (!surface) {
          surface = createSurface(index);
          surfaces.set(index, surface);
        }
        surface.mesh.visible = true;
        surface.mesh.renderOrder = order + 1;
        if (surface.supportCount !== undefined)
          surface.mesh.geometry.setDrawRange(
            0,
            index === selected ? Infinity : surface.supportCount,
          );
      }
      prepareSurfaces(views.filter((index) => surfaces.get(index)?.supportCount === undefined));
    }
    function photo(index: number) {
      const recoveredCamera = recovered[index];
      if (!recoveredCamera) return;
      if (selected !== index) {
        selected = index;
        if (enabled) fill(true);
      }
      const { position, rotation, pose } = recoveredCamera;
      camera.position.copy(position);
      camera.up.copy(new THREE.Vector3(0, -1, 0).applyQuaternion(rotation));
      controls.target
        .copy(position)
        .add(
          new THREE.Vector3(0, 0, 1)
            .applyQuaternion(rotation)
            .multiplyScalar(Math.max(sphere.radius, 1)),
        );
      camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(pose.height / (2 * pose.fy)));
      camera.updateProjectionMatrix();
      controls.update();
      render();
    }
    const resize = (width: number, height: number) => {
      renderer.setSize(width, height);
      camera.up.set(0, 1, 0);
      fit(width / height);
      if (data.kind === "dense") photo(selected);
    };
    const lost = (event: Event) => {
      event.preventDefault();
      setError("The 3D view was interrupted. Reload to restore your saved preview.");
    };
    renderer.domElement.addEventListener("webglcontextlost", lost);
    view.current = { camera, controls, render, fit, photo, fill };
    const observer = observeSceneSize(element, resize, render);
    return () => {
      view.current = null;
      observer.disconnect();
      controls.removeEventListener("change", render);
      controls.dispose();
      projector?.dispose();
      for (const index of surfaces.keys()) disposeSurface(index);
      cancel();
      geometry.dispose();
      material.dispose();
      cameraGeometry.dispose();
      cameraMaterial.dispose();
      renderer.domElement.removeEventListener("webglcontextlost", lost);
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    };
  }, [data, sourceKeys]);
  useEffect(() => {
    if (data?.kind === "dense") view.current?.fill(filled);
  }, [filled, data, sourceKeys]);
  if (!data) return null;
  const { zoom, keyboard } = cameraInput(() => view.current);

  return (
    <>
      <div className="room-viewport reconstructed-viewport">
        <div
          className="room-render"
          ref={host}
          role="region"
          tabIndex={0}
          aria-label="Reconstructed 3D room. Drag to orbit, scroll to zoom. Use arrow keys to rotate and plus or minus to zoom."
          onKeyDown={keyboard}
        />
        {error ? (
          <p className="room-render-error" role="alert">
            {error}
          </p>
        ) : (
          <>
            <div className="room-camera-controls" role="group" aria-label="Reconstruction camera">
              <button className="icon-button" aria-label="Zoom in" onClick={() => zoom(0.85)}>
                <Plus size={16} />
              </button>
              <button className="icon-button" aria-label="Zoom out" onClick={() => zoom(1.15)}>
                <Minus size={16} />
              </button>
              <button
                className="icon-button"
                aria-label="Fit reconstruction"
                onClick={() => {
                  view.current?.camera.up.set(0, 1, 0);
                  view.current?.fit();
                }}
              >
                <RotateCcw size={16} />
              </button>
            </div>
            <span className="room-orbit-hint">
              Drag to orbit, scroll or pinch to zoom.
              {data.kind !== "dense" && " Red outlines show cameras."}
            </span>
          </>
        )}
      </div>
      <div className="recovered-angles" role="group" aria-label="Recovered photo angles">
        {data.kind === "dense" && (
          <button className="button" aria-pressed={filled} onClick={() => setFilled((v) => !v)}>
            {filled ? "Show original points" : "Fill gaps"}
          </button>
        )}
        <span className="room-help">View from:</span>
        {data.cameras.map((pose, i) => (
          <button
            className="button ghost"
            key={pose.assetId}
            title={photos.find((p) => p.id === pose.assetId)?.name}
            onClick={() => view.current?.photo(i)}
          >
            Photo {i + 1}
          </button>
        ))}
        {filled && data.kind === "dense" && (
          <span className="room-help" role="status">
            {fillError
              ? "The selected source photo is unavailable."
              : "Estimated surfaces use up to three photos. The PLY keeps the original points."}
          </span>
        )}
      </div>
    </>
  );
}
