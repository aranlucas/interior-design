import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type Dispatch,
  type SetStateAction,
} from "react";
import { cameraInput } from "../lib/camera-input";
import { observeSceneSize, sceneRender } from "../lib/scene-render";
import type { RoomGuide } from "../lib/room-guide";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { polygonContains, type AiRoomLayout } from "../lib/ai-room-layout";
import { createAiRoomGroup, scenePhotoCamera, toSceneLayout } from "../lib/ai-room-layout-geometry";
export type Selection = { collection: "fixtures" | "products"; index: number };
type View = {
  scene: THREE.Scene;
  renderer: THREE.WebGLRenderer;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  render: () => void;
  fit: (top?: boolean) => void;
  eyeLevel: () => void;
  fromPhoto: (index: number) => void;
  capture: () => Pick<RoomGuide, "image" | "camera">;
};
const CAPTURE_EDGE = 2048;

function sceneBounds(draft: AiRoomLayout) {
  const { footprint, cameras, ceilingHeight } = toSceneLayout(draft);
  const xs = footprint.map((p) => p.x);
  const zs = footprint.map((p) => p.z);
  return {
    footprint,
    cameras,
    ceilingHeight,
    minX: Math.min(...xs),
    maxX: Math.max(...xs),
    minZ: Math.min(...zs),
    maxZ: Math.max(...zs),
  };
}

function moveElement(current: AiRoomLayout, selection: Selection, x: number, z: number) {
  const next = structuredClone(current);
  const item = next[selection.collection]?.[selection.index];
  if (item) {
    item.x = x;
    item.z = z;
  }
  return next;
}

export function useAiRoomView({
  draft,
  editing,
  inferred,
  fixtures,
  selection,
  fov,
  setSelection,
  setDraft,
  setError,
  setFov,
}: {
  draft: AiRoomLayout;
  editing: boolean;
  inferred: boolean;
  fixtures: boolean;
  selection?: Selection;
  fov: number;
  setSelection: Dispatch<SetStateAction<Selection | undefined>>;
  setDraft: Dispatch<SetStateAction<AiRoomLayout>>;
  setError: (error: string) => void;
  setFov: (fov: number) => void;
}) {
  const host = useRef<HTMLDivElement>(null),
    view = useRef<View | null>(null),
    model = useRef<ReturnType<typeof createAiRoomGroup> | null>(null),
    highlight = useRef<THREE.BoxHelper | null>(null);
  const bounds = useMemo(() => sceneBounds(draft), [draft]);
  const latest = useRef(bounds);
  const editingRef = useRef(editing);
  useLayoutEffect(() => {
    latest.current = bounds;
    editingRef.current = editing;
  }, [bounds, editing]);
  useEffect(() => {
    const element = host.current!;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true });
    } catch {
      setError(
        "3D needs WebGL. Enable hardware acceleration or try another browser. The estimated layout has been saved.",
      );
      return;
    }
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.1;
    renderer.setClearColor("#eeede9");
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.shadowMap.enabled = true;
    // The light and shadow casters stay fixed during orbit, zoom and camera changes.
    renderer.shadowMap.autoUpdate = false;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    element.appendChild(renderer.domElement);
    const scene = new THREE.Scene(),
      camera = new THREE.PerspectiveCamera(40, 1, 0.01, 500);
    scene.add(new THREE.HemisphereLight("#ffffff", "#c4b9a3", 1.8));
    const sun = new THREE.DirectionalLight("#fff5e4", 2.4);
    sun.position.set(-4, 12, 8);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    sun.shadow.camera.left = -20;
    sun.shadow.camera.right = 20;
    sun.shadow.camera.top = 20;
    sun.shadow.camera.bottom = -20;
    sun.shadow.camera.far = 50;
    sun.shadow.bias = -0.0002;
    sun.shadow.normalBias = 0.02;
    scene.add(sun);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.maxPolarAngle = Math.PI / 2 - 0.02;
    controls.minPolarAngle = 0.01;
    controls.enablePan = true;
    controls.minDistance = 0.2;
    const draw = () => {
      const current = model.current;
      if (current) {
        // Interior views get a ceiling; exterior and cutaway views stay open.
        const { footprint } = latest.current;
        current.ceiling.visible =
          camera.position.y < latest.current.ceilingHeight &&
          polygonContains(footprint, camera.position.x, camera.position.z);
      }
      renderer.render(scene, camera);
    };
    const { render, cancel } = sceneRender(draw);
    function fit(top = false) {
      const { minX, maxX, minZ, maxZ, ceilingHeight } = latest.current;
      const radius = Math.hypot(maxX - minX, maxZ - minZ, ceilingHeight) / 2;
      const half = THREE.MathUtils.degToRad(camera.fov / 2),
        limited = Math.min(half, Math.atan(Math.tan(half) * camera.aspect));
      const distance = (radius / Math.sin(limited)) * 1.08;
      controls.target.set((minX + maxX) / 2, ceilingHeight * 0.3, (minZ + maxZ) / 2);
      camera.position
        .copy(controls.target)
        .add(
          new THREE.Vector3(top ? 0 : 1, top ? 1 : 0.9, top ? 0.001 : 1.2)
            .normalize()
            .multiplyScalar(distance),
        );
      camera.up.set(0, 1, 0);
      controls.maxDistance = distance * 3;
      controls.update();
      render();
    }
    function eyeLevel() {
      const { footprint, minX, maxX, minZ, maxZ } = latest.current;
      const center = new THREE.Vector3((minX + maxX) / 2, 0, (minZ + maxZ) / 2);
      const direction = new THREE.Vector3().subVectors(controls.target, camera.position).setY(0);
      if (direction.lengthSq() < 1e-6) direction.set(0, 0, -1);
      direction.normalize();
      // Stand near the wall behind the current view direction, looking across the room.
      const reach = Math.max(maxX - minX, maxZ - minZ) * 0.35;
      let position = center.clone().addScaledVector(direction, -reach);
      if (!polygonContains(footprint, position.x, position.z)) position = center.clone();
      position.y = 1.5;
      camera.position.copy(position);
      controls.target.copy(position).addScaledVector(direction, 2).setY(1.35);
      controls.update();
      render();
    }
    function fromPhoto(index: number) {
      const cam = latest.current.cameras?.[index];
      if (!cam) return;
      const pose = scenePhotoCamera(cam, camera.aspect);
      camera.fov = pose.fov;
      camera.updateProjectionMatrix();
      setFov(Math.round(pose.fov));
      camera.position.set(...pose.position);
      controls.target.set(...pose.target);
      controls.update();
      render();
    }
    controls.addEventListener("change", render);
    let fitted = false;
    const resize = (width: number, height: number) => {
      renderer.setSize(width, height);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      // Fit once; later resizes keep the client's chosen camera.
      if (!fitted) {
        fitted = true;
        fit();
      } else render();
    };
    const lost = (event: Event) => {
      event.preventDefault();
      setError("The 3D view was interrupted. Reload to restore the saved AI layout.");
    };
    renderer.domElement.addEventListener("webglcontextlost", lost);

    // Edit mode: click selects a fixture or product; dragging moves it across the floor.
    const raycaster = new THREE.Raycaster(),
      floor = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0),
      pointer = new THREE.Vector2(),
      floorPoint = new THREE.Vector3();
    let drag:
      | { object: THREE.Object3D; offset: THREE.Vector3; selection: Selection; moved: boolean }
      | undefined;
    const hitFloor = (event: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.set(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1,
      );
      raycaster.setFromCamera(pointer, camera);
      return raycaster.ray.intersectPlane(floor, floorPoint);
    };
    const down = (event: PointerEvent) => {
      if (!editingRef.current || !model.current) return;
      const point = hitFloor(event);
      const hit = raycaster
        .intersectObject(model.current.group, true)
        .map((h) => {
          let object: THREE.Object3D | null = h.object;
          while (object && !object.userData.collection) object = object.parent;
          return object;
        })
        .find((object) => !!object);
      if (!hit) {
        setSelection(undefined);
        return;
      }
      const selection = { collection: hit.userData.collection, index: hit.userData.index };
      setSelection(selection);
      if (!point) return;
      controls.enabled = false;
      renderer.domElement.setPointerCapture(event.pointerId);
      drag = {
        object: hit,
        offset: new THREE.Vector3().subVectors(hit.position, point),
        selection,
        moved: false,
      };
    };
    const move = (event: PointerEvent) => {
      if (!drag) return;
      const point = hitFloor(event);
      if (!point) return;
      const { minX, maxX, minZ, maxZ } = latest.current;
      drag.object.position.x = THREE.MathUtils.clamp(point.x + drag.offset.x, minX, maxX);
      drag.object.position.z = THREE.MathUtils.clamp(point.z + drag.offset.z, minZ, maxZ);
      drag.moved = true;
      highlight.current?.update();
      renderer.shadowMap.needsUpdate = true;
      render();
    };
    const up = () => {
      controls.enabled = true;
      if (!drag) return;
      const { object, selection, moved } = drag;
      drag = undefined;
      if (!moved) return;
      const across = latest.current.minX + latest.current.maxX;
      const round = (value: number) => Math.round(value * 1000) / 1000;
      const x = Math.max(0, round(across - object.position.x));
      const z = Math.max(0, round(object.position.z));
      setDraft((current) => moveElement(current, selection, x, z));
    };
    // Capture phase runs before OrbitControls' own listener, so a drag never also orbits.
    renderer.domElement.addEventListener("pointerdown", down, { capture: true });
    renderer.domElement.addEventListener("pointermove", move);
    renderer.domElement.addEventListener("pointerup", up);
    renderer.domElement.addEventListener("pointercancel", up);

    function capture() {
      const size = renderer.getSize(new THREE.Vector2());
      const pixelRatio = renderer.getPixelRatio();
      // Match the chosen framing at the largest edge the server accepts.
      const width = Math.round(CAPTURE_EDGE * Math.min(1, camera.aspect));
      const height = Math.round(width / camera.aspect);
      const helper = highlight.current;
      try {
        if (helper) helper.visible = false;
        renderer.setPixelRatio(1);
        renderer.setSize(width, height, false);
        // Capture needs pixels synchronously, before the next animation frame.
        draw();
        return {
          image: renderer.domElement.toDataURL("image/jpeg", 0.92),
          camera: {
            position: camera.position.toArray() as [number, number, number],
            target: controls.target.toArray() as [number, number, number],
            fov: camera.fov,
            aspect: camera.aspect,
          },
        };
      } finally {
        if (helper) helper.visible = true;
        renderer.setPixelRatio(pixelRatio);
        renderer.setSize(size.x, size.y, false);
        render();
      }
    }
    view.current = { scene, renderer, camera, controls, render, fit, eyeLevel, fromPhoto, capture };
    const observer = observeSceneSize(element, resize, render);
    return () => {
      view.current = null;
      observer.disconnect();
      controls.removeEventListener("change", render);
      controls.dispose();
      cancel();
      model.current?.dispose();
      model.current = null;
      sun.shadow.dispose();
      renderer.domElement.removeEventListener("webglcontextlost", lost);
      renderer.domElement.removeEventListener("pointerdown", down, { capture: true });
      renderer.domElement.removeEventListener("pointermove", move);
      renderer.domElement.removeEventListener("pointerup", up);
      renderer.domElement.removeEventListener("pointercancel", up);
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    };
  }, [setSelection, setDraft, setError, setFov]);
  useEffect(() => {
    const current = view.current;
    if (!current) return;
    const previous = model.current;
    if (!previous?.updatePlacements(draft, inferred, fixtures)) {
      if (previous) {
        current.scene.remove(previous.group);
        previous.dispose();
      }
      model.current = createAiRoomGroup(draft, inferred, fixtures);
      current.scene.add(model.current.group);
    }
    current.renderer.shadowMap.needsUpdate = true;
  }, [draft, inferred, fixtures]);

  // Selection must not replace the meshes, including the object held during a drag.
  useEffect(() => {
    const current = view.current;
    const built = model.current;
    if (!current || !built) return;
    const target =
      editing && selection
        ? built.group.children.find(
            (o) =>
              o.userData.collection === selection.collection &&
              o.userData.index === selection.index,
          )
        : undefined;
    const helper = target ? new THREE.BoxHelper(target, "#c23a2b") : null;
    if (helper) current.scene.add(helper);
    highlight.current = helper;
    current.render();
    return () => {
      if (helper) {
        current.scene.remove(helper);
        helper.dispose();
      }
      highlight.current = null;
    };
  }, [draft, inferred, fixtures, editing, selection]);
  useEffect(() => {
    const current = view.current;
    if (!current) return;
    current.camera.fov = fov;
    current.camera.updateProjectionMatrix();
    current.render();
  }, [fov]);
  const { zoom, keyboard } = cameraInput(() => view.current);

  return { host, view, zoom, keyboard };
}
