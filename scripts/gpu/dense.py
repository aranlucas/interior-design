"""Build a colored point cloud from a small folder of overlapping room views."""

from pathlib import Path
from tempfile import TemporaryDirectory

import modal

app = modal.App("roomform-dense")
image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("libsm6", "libxext6", "libgl1", "libxrender1", "libgomp1")
    .pip_install("pycolmap-cuda12==4.2.1")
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
def reconstruct(photos: list[tuple[str, bytes]]) -> bytes:
    import pycolmap as colmap

    with TemporaryDirectory() as tmp:
        root = Path(tmp)
        images, sparse, dense = root / "images", root / "sparse", root / "dense"
        images.mkdir()
        sparse.mkdir()
        for i, (suffix, data) in enumerate(photos):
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
        if not models:
            raise ValueError(
                "Could not align the photos. Try closer overlapping angles."
            )
        best = max(models, key=lambda i: models[i].num_reg_images())
        aligned = models[best].num_reg_images()
        print(f"Aligned {aligned} of {len(photos)} views")
        if aligned < 3:
            raise ValueError("Dense reconstruction needs at least three aligned views.")
        colmap.undistort_images(dense, sparse / str(best), images, num_threads=4)
        colmap.patch_match_stereo(
            dense, options=colmap.PatchMatchOptions(max_image_size=1280)
        )
        output = root / "room.ply"
        cloud = colmap.stereo_fusion(
            root,
            dense,
            options=colmap.StereoFusionOptions(min_num_pixels=3, num_threads=4),
        )
        if not cloud.num_points3D():
            raise ValueError("No consistent depth estimates across the photos.")
        print(f"Fused {cloud.num_points3D()} points")
        cloud.export_PLY(output)
        return output.read_bytes()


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
        stream.write(data)
    print(f"Saved {path}")
