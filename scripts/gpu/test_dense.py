"""CPU geometry check. Run with the worker dependencies and CPU PyCOLMAP."""

import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
import pycolmap as colmap
from dense import wide_view_cloud
from PIL import Image


class StereoTest(unittest.TestCase):
    def test_textured_plane_at_known_depth(self):
        # An 80 px focal length, 0.4 unit baseline and 8 px disparity
        # place this plane at depth 4. The seed points only bound the search.
        model = colmap.Reconstruction()
        model.add_camera_with_trivial_rig(
            colmap.Camera(
                camera_id=1,
                model="SIMPLE_PINHOLE",
                width=96,
                height=64,
                params=[80, 48, 32],
            )
        )
        texture = np.random.default_rng(12).integers(
            0, 256, (64, 104, 3), dtype=np.uint8
        )
        with TemporaryDirectory() as folder:
            for i in range(2):
                name = f"{i}.png"
                Image.fromarray(texture[:, i * 8 : i * 8 + 96]).save(
                    Path(folder) / name
                )
                image = colmap.Image(
                    name=name,
                    camera_id=1,
                    image_id=i + 1,
                    keypoints=np.array(
                        [
                            [20 + x * 10 - i * 8, 20 + y * 10]
                            for x in range(5)
                            for y in range(3)
                        ],
                        dtype=float,
                    ),
                )
                model.add_image_with_trivial_frame(
                    image, colmap.Rigid3d(colmap.Rotation3d(), [-0.4 * i, 0, 0])
                )
            for index in range(15):
                track = colmap.Track()
                for image_id in (1, 2):
                    track.add_element(image_id, index)
                model.add_point3D(np.array([0.0, 0.0, 3.5]), track)
            cloud = wide_view_cloud(model, Path(folder))
        self.assertGreater(cloud.num_points3D(), 3000)
        errors = [abs(point.xyz[2] - 4) for point in cloud.points3D.values()]
        self.assertLess(np.percentile(errors, 95), 0.1)


if __name__ == "__main__":
    unittest.main()
