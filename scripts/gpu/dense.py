"""Build a colored point cloud from a small folder of overlapping room views."""

from pathlib import Path
from tempfile import TemporaryDirectory

import modal


def matcher_weights():
    import torch

    return torch.hub.load_state_dict_from_url(
        "https://huggingface.co/kornia/loftr/resolve/main/loftr_outdoor.ckpt",
        file_name="loftr-21f5bec5968178e8bc8b7633441836fe5de4f47d861dd2cd7dc38e271b0479ec.ckpt",
        check_hash=True,
        weights_only=True,
        map_location="cpu",
    )


def cache_matcher():
    matcher_weights()


def match_wide_views(images, database):
    """Recover correspondences for small, same-size wide-angle photo sets."""
    from itertools import combinations

    import numpy as np
    import pycolmap as colmap
    import torch
    from kornia.feature import LoFTR
    from PIL import Image

    paths = sorted(images.iterdir())
    with Image.open(paths[0]) as first:
        size = first.size
    # Bound pairwise inference cost and preserve the aspect ratio on an 8px grid.
    shape = tuple(max(8, round(96 * side / max(size)) * 8) for side in size)
    views = []
    for path in paths:
        with Image.open(path) as photo:
            if photo.size != size:
                return False
            gray = np.array(photo.convert("L").resize(shape))
            views.append(torch.tensor(gray, dtype=torch.float32)[None, None] / 255)

    torch.set_num_threads(4)
    matcher = LoFTR(pretrained=None)
    matcher.load_state_dict(matcher_weights()["state_dict"])
    matcher.eval()

    colmap.Database.open(database).close()
    colmap.import_images(
        database,
        images,
        camera_mode=colmap.CameraMode.SINGLE,
        options=colmap.ImageReaderOptions(
            camera_model="SIMPLE_PINHOLE", default_focal_length_factor=0.5
        ),
    )
    pairs = database.with_suffix(".txt")
    # LoFTR refines locations per pair. Share feature IDs across views by
    # coarse grid cell, then average their refined coordinates for COLMAP.
    features = [{} for _ in paths]
    with (
        colmap.Database.open(database) as db,
        pairs.open("w") as stream,
        torch.inference_mode(),
    ):
        ids = {im.name: im.image_id for im in db.read_all_images()}
        # Each view participates in several pairs. Reuse its features for
        # this batch of at most six photos, then release them with the job.
        encoded = [matcher.extract_features(view) for view in views]
        for i, j in combinations(range(len(paths)), 2):
            result = matcher({"features0": encoded[i], "features1": encoded[j]})
            keep = result["confidence"] > 0.25
            if keep.sum() < 15:
                continue
            columns = []
            for side, index in enumerate((i, j)):
                table = features[index]
                column = []
                for xy in result[f"keypoints{side}"][keep].numpy():
                    cell = tuple(np.rint(xy / 8))
                    key, samples = table.setdefault(cell, (len(table), []))
                    samples.append(xy)
                    column.append(key)
                columns.append(column)
            a, b = paths[i].name, paths[j].name
            db.write_matches(ids[a], ids[b], np.array(columns, dtype=np.uint32).T)
            print(a, b, file=stream)
        if sum(bool(table) for table in features) < 3:
            return False
        for path, table in zip(paths, features):
            if table:
                xy = np.array(
                    [np.mean(samples, axis=0) for _, samples in table.values()]
                )
                db.write_keypoints(
                    ids[path.name],
                    (xy * (np.array(size) / shape) + 0.5).astype(np.float32),
                )
    colmap.verify_matches(database, pairs)
    return True


def wide_view_cloud(model, images):
    """Plane-sweep stereo for shared pinhole cameras with limited triple overlap."""
    from concurrent.futures import ThreadPoolExecutor
    from itertools import combinations
    from typing import NamedTuple

    import cv2
    import numpy as np
    import pycolmap as colmap
    from PIL import Image

    class View(NamedTuple):
        gray: np.ndarray
        rgb: np.ndarray
        projection: np.ndarray
        center: np.ndarray
        near: float
        far: float

    camera = next(iter(model.cameras.values()))
    scale = min(1, 750 / max(camera.width, camera.height))
    width, height = round(camera.width * scale), round(camera.height * scale)
    intrinsics = camera.calibration_matrix()
    intrinsics[0] *= width / camera.width
    intrinsics[1] *= height / camera.height
    intrinsics[:2, 2] -= 0.5  # COLMAP pixel centers start at (0.5, 0.5).
    views = []
    for image in model.images.values():
        if not image.has_pose:
            continue
        pose = image.cam_from_world()
        depths = [
            (pose * model.points3D[p.point3D_id].xyz)[2]
            for p in image.points2D
            if p.has_point3D()
        ]
        if len(depths) < 15:
            continue
        near, far = np.percentile(depths, [2, 98])
        if near <= 0:
            continue
        with Image.open(images / image.name) as photo:
            rgb = cv2.resize(
                np.array(photo.convert("RGB")),
                (width, height),
                interpolation=cv2.INTER_AREA,
            )
        gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY).astype(np.float32)
        views.append(
            View(
                gray,
                rgb,
                intrinsics @ pose.rotation.matrix(),
                image.projection_center(),
                near * 0.7,
                far * 1.3,
            )
        )

    y, x = np.indices((height, width), dtype=np.float32)
    pixels = np.stack((x, y, np.ones_like(x)), axis=-1)

    def mean(values):
        return cv2.boxFilter(values, -1, (9, 9))

    def sweep_area(rays, shift, planes):
        # A ray's homogeneous coordinates are linear in inverse depth.
        # Reject pixels outside the same edge at both ends of the sweep.
        low, high = rays + shift * planes[0], rays + shift * planes[-1]
        possible = (low[:, :, 2] > 0) | (high[:, :, 2] > 0)
        for axis, extent in enumerate((width, height)):
            possible &= (low[:, :, axis] >= 0) | (high[:, :, axis] >= 0)
            possible &= (low[:, :, axis] <= extent * np.maximum(low[:, :, 2], 1e-6)) | (
                high[:, :, axis] <= extent * np.maximum(high[:, :, 2], 1e-6)
            )
        x, y, w, h = cv2.boundingRect(possible.astype(np.uint8))
        if not w:
            return None
        # Keep a four-pixel halo for the full 9x9 correlation window.
        return np.s_[max(0, y - 4) : y + h + 4, max(0, x - 4) : x + w + 4]

    def estimate_depth(source, target):
        # Project each front-facing plane into the other view and compare
        # textured 9x9 patches by zero-mean normalized cross-correlation.
        rays = pixels @ (target.projection @ np.linalg.inv(source.projection)).T.astype(
            np.float32
        )
        shift = (target.projection @ (source.center - target.center)).astype(np.float32)
        planes = np.linspace(1 / source.far, 1 / source.near, 144, dtype=np.float32)
        area = sweep_area(rays, shift, planes)
        depth = np.zeros_like(source.gray)
        if area is None:
            return depth
        gray = source.gray[area]
        rx, ry, rz = np.ascontiguousarray(rays[area].transpose(2, 0, 1))
        average = mean(gray)
        variance = mean(gray**2) - average**2
        texture = variance > 64
        if not texture.any():
            return depth
        best = np.full_like(average, 0.9)
        for inverse in planes:
            z = rz + shift[2] * inverse
            divisor = np.maximum(z, 1e-6)
            u = (rx + shift[0] * inverse) / divisor
            v = (ry + shift[1] * inverse) / divisor
            warped = cv2.remap(target.gray, u, v, cv2.INTER_LINEAR)
            local = mean(warped)
            covariance = mean(gray * warped) - average * local
            score = covariance / np.sqrt(
                np.maximum(variance * (mean(warped**2) - local**2), 1)
            )
            better = (
                (score > best)
                & texture
                & (z > 0)
                & (u > 5)
                & (u < width - 6)
                & (v > 5)
                & (v < height - 6)
            )
            np.copyto(best, score, where=better)
            np.copyto(depth[area], 1 / inverse, where=better)
        return depth

    cloud = colmap.Reconstruction()

    def add_consistent_points(source, target, forward, reverse):
        mask = forward > 0
        xyz = (pixels[mask] * forward[mask, None]) @ np.linalg.inv(
            source.projection
        ).T + source.center
        projected = (xyz - target.center) @ target.projection.T
        z = projected[:, 2]
        u, v = np.rint(projected[:, :2] / z[:, None]).astype(int).T
        # Require independent depth estimates to agree within 1.5%.
        valid = np.abs(reverse[v, u] - z) < 0.015 * z
        # Bound memory on highly textured scenes with many overlapping pairs.
        indices = np.flatnonzero(valid)
        if len(indices) > 20000:
            indices = indices[np.linspace(0, len(indices) - 1, 20000, dtype=int)]
        for point, color in zip(xyz[indices], source.rgb[mask][indices]):
            cloud.add_point3D(point, colmap.Track(), color)

    def sweep(pair):
        source, target = pair
        forward = estimate_depth(source, target)
        # A point must pass the consistency check in both directions.
        if not forward.any():
            return None
        reverse = estimate_depth(target, source)
        if not reverse.any():
            return None
        return source, target, forward, reverse

    # OpenCV and NumPy release the GIL during the expensive plane sweeps.
    # Consume pairs in order, keeping all COLMAP writes on this thread.
    with ThreadPoolExecutor(max_workers=3) as pool:
        for result in pool.map(sweep, combinations(views, 2)):
            if result is None:
                continue
            source, target, forward, reverse = result
            add_consistent_points(source, target, forward, reverse)
            add_consistent_points(target, source, reverse, forward)
    return cloud


app = modal.App("roomform-dense")
image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("libsm6", "libxext6", "libgl1", "libxrender1", "libgomp1")
    .pip_install(
        "torch==2.8.0+cpu", extra_index_url="https://download.pytorch.org/whl/cpu"
    )
    .pip_install(
        "pycolmap-cuda12==4.2.1",
        "kornia==0.9.2",
        "pillow==11.3.0",
        "opencv-python-headless==5.1.0.95",
    )
    .run_function(cache_matcher)
)


@app.function(
    image=image,
    gpu=["L4", "A10G", "L40S"],
    cpu=4,
    memory=8192,
    timeout=480,
    retries=0,
    max_containers=1,
)
def reconstruct(photos: list[tuple[str, bytes]]) -> dict:
    import pycolmap as colmap

    if (
        not 3 <= len(photos) <= 12
        or sum(len(data) for _, data in photos) > 32 * 1024 * 1024
    ):
        raise ValueError("Invalid photo batch")
    with TemporaryDirectory() as tmp:
        root = Path(tmp)
        images, sparse, dense = root / "images", root / "sparse", root / "dense"
        images.mkdir()
        sparse.mkdir()
        for i, (suffix, data) in enumerate(photos):
            if suffix not in {".jpeg", ".jpg", ".png", ".webp"}:
                raise ValueError("Invalid image type")
            (images / f"{i}{suffix}").write_bytes(data)
        database = root / "features.db"
        colmap.extract_features(
            database,
            images,
            device=colmap.Device.cuda,
            extraction_options=colmap.FeatureExtractionOptions(
                use_gpu=True, max_image_size=1600
            ),
        )
        colmap.match_exhaustive(
            database,
            device=colmap.Device.cuda,
            matching_options=colmap.FeatureMatchingOptions(
                use_gpu=True, guided_matching=True
            ),
        )
        options = colmap.IncrementalPipelineOptions(min_model_size=3, num_threads=4)
        options.mapper.init_min_tri_angle = 4
        options.mapper.init_min_num_inliers = 30
        models = colmap.incremental_mapping(database, images, sparse, options)
        wide = not models and len(photos) <= 6
        if wide:
            retry = root / "wide.db"
            if match_wide_views(images, retry):
                models = colmap.incremental_mapping(retry, images, sparse, options)
                models = {
                    key: model
                    for key, model in models.items()
                    if sum(
                        point.track.length() >= 3 for point in model.points3D.values()
                    )
                    >= 15
                }
        if not models:
            raise ValueError(
                "Could not align the photos. Try closer overlapping angles."
            )
        best = max(models, key=lambda i: models[i].num_reg_images())
        aligned = models[best].num_reg_images()
        print(f"Aligned {aligned} of {len(photos)} views")
        if aligned < 3:
            raise ValueError("Dense reconstruction needs at least three aligned views.")
        output = root / "room.ply"
        if wide:
            cloud = wide_view_cloud(models[best], images)
        else:
            colmap.undistort_images(dense, sparse / str(best), images, num_threads=4)
            colmap.patch_match_stereo(
                dense, options=colmap.PatchMatchOptions(max_image_size=1280)
            )
            cloud = colmap.stereo_fusion(
                root,
                dense,
                options=colmap.StereoFusionOptions(min_num_pixels=3, num_threads=4),
            )
        if not cloud.num_points3D():
            raise ValueError("No consistent depth estimates across the photos.")
        print(f"Fused {cloud.num_points3D()} points")
        cloud.export_PLY(output)
        cameras = []
        for image in models[best].images.values():
            if not image.has_pose:
                continue
            pose = image.cam_from_world().inverse()
            camera = models[best].cameras[image.camera_id]
            cameras.append(
                {
                    "index": int(Path(image.name).stem),
                    "position": pose.translation.tolist(),
                    "rotation": pose.rotation.quat.tolist(),
                    "width": camera.width,
                    "height": camera.height,
                    "fx": camera.focal_length_x,
                    "fy": camera.focal_length_y,
                    "cx": camera.principal_point_x,
                    "cy": camera.principal_point_y,
                }
            )
        return {
            "ply": output.read_bytes(),
            "cameras": cameras,
            "components": len(models),
        }


@app.local_entrypoint()
def main(folder: str = ".data/sample-room", output: str = ".data/room.ply"):
    files = sorted(
        p
        for p in Path(folder).iterdir()
        if p.is_file() and p.suffix.lower() in {".jpeg", ".jpg", ".png", ".webp"}
    )
    if (
        not 3 <= len(files) <= 12
        or sum(p.stat().st_size for p in files) > 32 * 1024 * 1024
    ):
        raise ValueError("Select 3–12 overlapping images totaling at most 32 MiB.")
    path = Path(output)
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        raise FileExistsError(f"Choose another --output to preserve {path}")
    data = reconstruct.remote([(p.suffix.lower(), p.read_bytes()) for p in files])
    with path.open("xb") as stream:
        stream.write(data["ply"])
    print(f"Saved {path}")
