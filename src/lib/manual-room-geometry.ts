import * as THREE from "three";
import { roomSurfaces } from "./room-model";
import { assetUrl, type Asset, type RoomModel } from "./types";

export function createManualRoom(
  render: () => void,
  setTextureError: (failed: boolean) => void,
  anisotropy: number,
) {
  const group = new THREE.Group();
  // A unit plane has the same UVs at every size. Stretch it without replacing a wall photo.
  const plane = new THREE.PlaneGeometry();
  const walls = roomSurfaces.map((surface) => {
    const color = surface === "back" || surface === "front" ? "#dedcd5" : "#e8e6df";
    const mesh = new THREE.Mesh(plane, new THREE.MeshBasicMaterial({ color }));
    group.add(mesh);
    return { surface, mesh, color, key: undefined as string | undefined };
  });
  const floor = new THREE.Mesh(
    plane,
    new THREE.MeshBasicMaterial({ color: "#cec6b7", side: THREE.DoubleSide }),
  );
  floor.rotation.x = -Math.PI / 2;
  const grid = new THREE.LineSegments(
    new THREE.BufferGeometry(),
    new THREE.LineBasicMaterial({ color: "#b1a896" }),
  );
  group.add(floor, grid);

  function resize(width: number, depth: number, height: number) {
    const positions = {
      back: [width, 0, -depth / 2, 0],
      right: [depth, width / 2, 0, -Math.PI / 2],
      front: [width, 0, depth / 2, Math.PI],
      left: [depth, -width / 2, 0, Math.PI / 2],
    };
    for (const { surface, mesh } of walls) {
      const [span, x, z, rotation] = positions[surface];
      mesh.scale.set(span, height, 1);
      mesh.position.set(x, height / 2, z);
      mesh.rotation.y = rotation;
    }
    floor.scale.set(width, depth, 1);
    const points: THREE.Vector3[] = [];
    for (let x = -width / 2; x <= width / 2; x += 0.5)
      points.push(new THREE.Vector3(x, 0.005, -depth / 2), new THREE.Vector3(x, 0.005, depth / 2));
    for (let z = -depth / 2; z <= depth / 2; z += 0.5)
      points.push(new THREE.Vector3(-width / 2, 0.005, z), new THREE.Vector3(width / 2, 0.005, z));
    grid.geometry.dispose();
    grid.geometry = new THREE.BufferGeometry().setFromPoints(points);
  }

  // Each distinct photo gets one texture, even if assigned to several walls.
  const loader = new THREE.TextureLoader();
  const textures = new Map<string, THREE.Texture>();
  const failed = new Set<string>();
  function applyPhotos() {
    for (const { mesh, key, color } of walls) {
      const photo = key ? textures.get(key) : undefined;
      const map = photo?.image ? photo : null;
      if (mesh.material.map === map) continue;
      mesh.material.map = map;
      mesh.material.color.set(map ? "#ffffff" : color);
      mesh.material.needsUpdate = true;
    }
    setTextureError(failed.size > 0);
    render();
  }

  function setPhotos(photos: Asset[], assignments: RoomModel["walls"], enabled: boolean) {
    let changed = false;
    for (const wall of walls) {
      const key = enabled ? photos.find((p) => p.id === assignments[wall.surface])?.key : undefined;
      if (wall.key !== key) changed = true;
      wall.key = key;
    }
    if (!changed) return;
    for (const [key, texture] of textures) {
      if (walls.some((wall) => wall.key === key)) continue;
      textures.delete(key);
      failed.delete(key);
      texture.dispose();
    }
    for (const { key } of walls) {
      if (!key || textures.has(key)) continue;
      const texture = loader.load(
        assetUrl(key),
        () => {
          if (textures.get(key) === texture) applyPhotos();
        },
        undefined,
        () => {
          if (textures.get(key) !== texture) return;
          failed.add(key);
          setTextureError(true);
        },
      );
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = anisotropy;
      textures.set(key, texture);
    }
    applyPhotos();
  }

  function dispose() {
    textures.forEach((texture) => texture.dispose());
    textures.clear();
    walls.forEach(({ mesh }) => mesh.material.dispose());
    plane.dispose();
    floor.material.dispose();
    grid.geometry.dispose();
    grid.material.dispose();
  }

  return { group, resize, setPhotos, dispose };
}
