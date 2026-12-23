"""CPU geometry check. Run with the worker dependencies and CPU PyCOLMAP."""

import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
import pycolmap as colmap
from dense import wide_view_cloud
from PIL import Image


class StereoTest(unittest.TestCase):
    def plane(self, offsets, baseline):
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
            0, 256, (64, 96 + offsets[-1], 3), dtype=np.uint8
        )
        # Only adjacent cameras see each seed. Project a small patch at
        # depth 3.5 so these tracks bound, but do not supply, the answer.
        keypoints = [[] for _ in offsets]
        seeds = []
        for i in range(1, len(offsets)):
            for x in range(8, 21, 3):
                for y in (20, 30, 40):
                    track = colmap.Track()
                    for camera in (i - 1, i):
                        track.add_element(camera + 1, len(keypoints[camera]))
                        keypoints[camera].append(
                            [x + (i - camera) * 80 * baseline / 3.5, y]
                        )
                    xyz = [i * baseline + (x - 48) * 3.5 / 80, (y - 32) * 3.5 / 80, 3.5]
                    seeds.append((np.array(xyz), track))
        with TemporaryDirectory() as folder:
            for i, offset in enumerate(offsets):
                name = f"{i}.png"
                Image.fromarray(texture[:, offset : offset + 96]).save(
                    Path(folder) / name
                )
                image = colmap.Image(
                    name=name,
                    camera_id=1,
                    image_id=i + 1,
                    keypoints=np.array(keypoints[i], dtype=float),
                )
                model.add_image_with_trivial_frame(
                    image, colmap.Rigid3d(colmap.Rotation3d(), [-baseline * i, 0, 0])
                )
            for xyz, track in seeds:
                model.add_point3D(xyz, track)
            return wide_view_cloud(model, Path(folder))

    def test_textured_plane_at_known_depth(self):
        # An 80 px focal length, 0.4 unit baseline and 8 px disparity
        # place this plane at depth 4. The seed points only bound the search.
        cloud = self.plane((0, 8), 0.4)
        self.assertGreater(cloud.num_points3D(), 3000)
        errors = [abs(point.xyz[2] - 4) for point in cloud.points3D.values()]
        self.assertLess(np.percentile(errors, 95), 0.1)

    def test_separated_end_views_keep_both_overlaps_with_the_middle_camera(self):
        # The two outer views share no pixels. Each has a 36px strip in
        # common with the middle view, on opposite sides of its center x=3.
        # 80px focal length * 3 units between views / 60px disparity = 4.
        cloud = self.plane((0, 60, 120), 3.0)
        points = np.array([point.xyz for point in cloud.points3D.values()])
        self.assertGreater(len(points), 1000)
        for side in (points[:, 0] < 3, points[:, 0] > 3):
            self.assertGreater(side.sum(), 500)
            self.assertLess(np.percentile(np.abs(points[side, 2] - 4), 95), 0.1)


if __name__ == "__main__":
    unittest.main()
