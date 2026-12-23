import { cameraInput } from "../lib/camera-input";
import { observeSceneSize, sceneRender } from "../lib/scene-render";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Minus, Plus, RotateCcw } from "lucide-react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { Asset, RoomModel } from "../lib/types";
import { createManualRoom } from "../lib/manual-room-geometry";

type Scene = {
  room: ReturnType<typeof createManualRoom>;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  render: () => void;
  fit: (top?: boolean) => void;
};

export function RoomScene({
  model,
  photos,
  textures,
}: {
  model: RoomModel;
  photos: Asset[];
  textures: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const setup = useRef<Scene | null>(null);
  const currentModel = useRef(model);
  useLayoutEffect(() => {
    currentModel.current = model;
  }, [model]);
  const [error, setError] = useState("");
  const [textureError, setTextureError] = useState(false);

  useEffect(() => {
    const element = host.current!;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true });
    } catch {
      setError(
        "3D needs WebGL. Enable hardware acceleration or try another browser. You can still set and save your room below.",
      );
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setClearColor("#eeede9");
    element.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(40, 1, 0.01, 500);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enablePan = false;
    controls.maxPolarAngle = Math.PI / 2 - 0.03;
    controls.minPolarAngle = 0.01;
    const { render, cancel } = sceneRender(() => renderer.render(scene, camera));
    function fit(top = false) {
      const { width, depth, height } = currentModel.current;
      const radius = Math.hypot(width, depth, height) / 2;
      const halfFov = THREE.MathUtils.degToRad(camera.fov / 2);
      const limitingFov = Math.min(halfFov, Math.atan(Math.tan(halfFov) * camera.aspect));
      const distance = (radius / Math.sin(limitingFov)) * 1.1;
      controls.target.set(0, height * 0.35, 0);
      camera.position
        .copy(controls.target)
        .add(
          new THREE.Vector3(top ? 0 : -1, top ? 1 : 0.85, top ? 0.001 : 1.2)
            .normalize()
            .multiplyScalar(distance),
        );
      controls.minDistance = radius * 0.6;
      controls.maxDistance = distance * 3;
      camera.far = Math.max(500, distance * 5);
      camera.updateProjectionMatrix();
      controls.update();
      render();
    }
    let previousAspect = 0;
    const resize = (width: number, height: number) => {
      renderer.setSize(width, height);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      if (Math.abs(previousAspect - camera.aspect) > 0.01) fit();
      previousAspect = camera.aspect;
      render();
    };
    controls.addEventListener("change", render);
    const lost = (event: Event) => {
      event.preventDefault();
      setError(
        "The 3D view was interrupted. Reload the page to restore it; save your layout first.",
      );
    };
    renderer.domElement.addEventListener("webglcontextlost", lost);
    const room = createManualRoom(
      render,
      setTextureError,
      Math.min(4, renderer.capabilities.getMaxAnisotropy()),
    );
    scene.add(room.group);
    setup.current = { room, camera, controls, render, fit };
    const observer = observeSceneSize(element, resize, render);
    return () => {
      setup.current = null;
      observer.disconnect();
      controls.removeEventListener("change", render);
      controls.dispose();
      cancel();
      renderer.domElement.removeEventListener("webglcontextlost", lost);
      room.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    };
  }, []);

  const { width, depth, height, walls } = model;
  useEffect(() => {
    const view = setup.current;
    if (!view) return;
    view.room.resize(width, depth, height);
    view.fit();
  }, [width, depth, height]);

  useEffect(() => {
    setup.current?.room.setPhotos(photos, walls, textures);
  }, [photos, walls, textures]);

  const { zoom, keyboard } = cameraInput(() => setup.current);

  return (
    <div className="room-viewport">
      <div
        ref={host}
        className="room-render"
        tabIndex={0}
        role="region"
        aria-label="Interactive 3D room. Drag to rotate, scroll or pinch to zoom. Keyboard: arrow keys to rotate, plus and minus to zoom."
        onKeyDown={keyboard}
      />
      {error ? (
        <p className="room-render-error" role="alert">
          {error}
        </p>
      ) : (
        <>
          <span className="room-scale">
            {model.width} × {model.depth} × {model.height} m
          </span>
          <div className="room-camera-controls" role="group" aria-label="3D camera">
            <button
              className="icon-button"
              type="button"
              onClick={() => zoom(0.85)}
              aria-label="Zoom in"
            >
              <Plus size={16} />
            </button>
            <button
              className="icon-button"
              type="button"
              onClick={() => zoom(1.15)}
              aria-label="Zoom out"
            >
              <Minus size={16} />
            </button>
            <button
              className="icon-button"
              type="button"
              onClick={() => setup.current?.fit()}
              aria-label="Reset 3D view"
            >
              <RotateCcw size={15} />
            </button>
            <button className="button ghost" type="button" onClick={() => setup.current?.fit(true)}>
              Top view
            </button>
          </div>
          <span className="room-orbit-hint">Drag to orbit · Scroll or pinch to zoom</span>
        </>
      )}
      {textureError && (
        <p className="room-texture-error" role="status">
          A wall photo couldn’t load. Try reselecting it or reloading.
        </p>
      )}
    </div>
  );
}
