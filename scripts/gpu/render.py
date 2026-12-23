"""Generate overlapping room photos for Roomform's real COLMAP integration test."""

from pathlib import Path

import modal

app = modal.App("roomform-sample")
image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install(
        "libxfixes3",
        "libxext6",
        "libxrandr2",
        "libxcursor1",
        "libxxf86vm1",
        "libegl1",
        "libgl1",
        "libxrender1",
        "libxi6",
        "libxkbcommon0",
        "libsm6",
        "libgomp1",
    )
    .pip_install("bpy==4.5.3", "numpy<2")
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
def render():
    from math import cos, pi, sin
    from random import Random

    import bpy
    from mathutils import Matrix, Vector

    bpy.ops.wm.read_factory_settings(use_empty=True)
    prefs = bpy.context.preferences.addons["cycles"].preferences
    prefs.compute_device_type = "CUDA"
    prefs.get_devices()
    for device in prefs.devices:
        print(device.name, device.type)
        device.use = device.type == "CUDA"
    if not any(d.use for d in prefs.devices):
        raise RuntimeError("Blender could not find a CUDA device")
    rng = Random(42)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "GPU"
    scene.cycles.samples = 32
    scene.cycles.use_denoising = True
    scene.render.resolution_x, scene.render.resolution_y = 1280, 960
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "JPEG"
    scene.render.image_settings.quality = 95
    scene.world = bpy.data.worlds.new("Sky")
    scene.world.color = (0.65, 0.77, 1)
    scene.view_settings.look = "AgX - Medium High Contrast"

    def finish(rgb, scale=35):
        mat = bpy.data.materials.new("Finish")
        mat.use_nodes = True
        nodes, link = mat.node_tree.nodes, mat.node_tree.links.new
        noise = nodes.new("ShaderNodeTexNoise")
        noise.inputs["Scale"].default_value = scale
        ramp = nodes.new("ShaderNodeValToRGB")
        for stop, pos, value in zip(
            ramp.color_ramp.elements, (0.28, 0.72), (0.38, 1.25)
        ):
            stop.position = pos
            stop.color = (*(v * value for v in rgb), 1)
        link(noise.outputs["Fac"], ramp.inputs[0])
        link(ramp.outputs[0], nodes.get("Principled BSDF").inputs["Base Color"])
        return mat

    plaster = finish((0.9, 0.81, 0.64), 55)
    oak = finish((0.48, 0.235, 0.094), 12)
    walnut = finish((0.19, 0.067, 0.022), 9)
    pine = finish((0.048, 0.17, 0.118))
    rust = finish((0.76, 0.15, 0.052))
    ink = finish((0.018, 0.028, 0.04))
    flax = finish((0.86, 0.71, 0.48))
    gold = finish((0.98, 0.52, 0.08))
    palette = [rust, pine, ink, gold, flax, plaster, walnut]

    bpy.ops.mesh.primitive_cube_add(size=1)
    cube = bpy.context.object
    bpy.ops.mesh.primitive_uv_sphere_add(segments=32, ring_count=16, radius=0.5)
    sphere = bpy.context.object
    for face in sphere.data.polygons:
        face.use_smooth = True
    bpy.ops.mesh.primitive_cylinder_add(vertices=48, radius=0.5, depth=1)
    drum = bpy.context.object
    for template in (cube, sphere, drum):
        template.hide_render = True

    def part(loc, size, mat, bevel=0, shape=cube):
        obj = bpy.data.objects.new("Room", shape.data.copy())
        scene.collection.objects.link(obj)
        obj.location = loc
        obj.data.transform(Matrix.Diagonal((*size, 1)))
        obj.data.materials.append(mat)
        if bevel:
            edge = obj.modifiers.new("Edges", "BEVEL")
            edge.width, edge.segments = bevel, 5
        return obj

    part((0, 3, 1.65), (8, 0.1, 3.3), plaster)
    part((3.5, 0, 1.65), (0.1, 6, 3.3), plaster)
    part((0, 0, 3.3), (8, 8, 0.1), plaster)
    part((0, 2.92, 0.07), (7, 0.06, 0.14), flax, 0.01)
    for i in range(40):
        part((i * 0.2 - 4, 0, -0.03), (0.198, 8, 0.06), oak, 0.003)

    # Sofa, loose cushions and a patterned flatweave.
    for x in (-1.65, 0.85):
        for y in (1.96, 2.59):
            part((x, y, 0.12), (0.09, 0.09, 0.24), walnut, 0.012)
    part((-0.4, 2.32, 0.31), (2.94, 1, 0.29), pine, 0.08)
    for x in (-1.77, 0.97):
        part((x, 2.32, 0.56), (0.24, 1, 0.56), pine, 0.085)
    for x in (-1.22, -0.4, 0.42):
        part((x, 2.21, 0.53), (0.815, 0.79, 0.22), pine, 0.085)
        part((x, 2.72, 0.82), (0.815, 0.3, 0.77), pine, 0.1).rotation_euler.x = -0.12
    for x, mat, angle in [
        (-1.35, rust, -0.23),
        (-0.97, flax, 0.14),
        (0.57, gold, 0.26),
    ]:
        part((x, 2.42, 0.87), (0.52, 0.24, 0.52), mat, 0.115).rotation_euler = (
            -0.23,
            angle,
            0.1,
        )
    part((-0.32, 0.76, 0.015), (3.84, 2.25, 0.03), flax, 0.012)
    for i in range(17):
        for j in range(9):
            if rng.random() < 0.62:
                d = rng.choice([0.05, 0.1, 0.134])
                part(
                    (i * 0.21 - 2, j * 0.21 - 0.08, 0.031),
                    (d, d, 0.002),
                    rng.choice([rust, walnut, pine]),
                ).rotation_euler.z = pi / 4
    for y in (-0.29, -0.24, 1.76, 1.81):
        part((-0.32, y, 0.032), (3.8, 0.018, 0.002), walnut)

    # Low table, books and ceramic bowl.
    for x in (-0.98, 0.18):
        for y in (0.62, 1.14):
            part((x, y, 0.24), (0.08, 0.08, 0.42), walnut, 0.012)
    part((-0.4, 0.88, 0.46), (1.55, 0.81, 0.095), walnut, 0.04)
    for i, mat in enumerate([flax, rust, ink]):
        part(
            (-0.75, 0.83, 0.53 + i * 0.046), (0.41, 0.28, 0.045), mat, 0.006
        ).rotation_euler.z = i * 0.12
    part((-0.04, 0.94, 0.55), (0.36, 0.36, 0.1), plaster, shape=sphere)
    for i in range(5):
        part(
            (-0.04 + 0.09 * cos(i * 1.26), 0.94 + 0.09 * sin(i * 1.26), 0.634),
            (0.115,) * 3,
            gold,
            shape=sphere,
        )

    # Framed geometric prints.
    for x, background, accent in [(-1.03, flax, rust), (0.23, pine, gold)]:
        part((x, 2.88, 2.06), (1.06, 0.055, 1.29), walnut, 0.012)
        part((x, 2.845, 2.06), (0.99, 0.02, 1.22), background)
        part(
            (x - 0.1, 2.82, 2.27), (0.55, 0.55, 0.012), accent, shape=drum
        ).rotation_euler.x = pi / 2
        for i in range(9):
            part(
                (x, 2.8, 1.61 + i * 0.05), (0.79, 0.012, 0.023), ink if x < 0 else flax
            ).rotation_euler.y = 0.16 * sin(i * 0.46)

    for x in (1.62, 3.08):
        part((x, 2.63, 1.2), (0.075, 0.56, 2.4), walnut, 0.008)
    for row in range(6):
        z = 0.16 + row * 0.44
        part((2.35, 2.63, z), (1.48, 0.56, 0.055), oak, 0.009)
        x = 1.68
        while x < 2.92 and row < 5:
            w, h = rng.uniform(0.045, 0.115), rng.uniform(0.215, 0.37)
            part(
                (x + w / 2, 2.58, z + 0.03 + h / 2),
                (w, 0.35, h),
                rng.choice(palette),
                0.005,
            )
            part((x + w / 2, 2.402, z + 0.09), (w * 0.7, 0.008, 0.018), flax)
            x += w + 0.007

    def plant(x, y, z, s):
        part((x, y, z + 0.2 * s), (0.44 * s, 0.44 * s, 0.4 * s), rust, 0.025, drum)
        for i in range(40):
            a, h = rng.random() * 2 * pi, rng.uniform(0.45, 1.34) * s
            leaf = part(
                (x + 0.19 * s * cos(a), y + 0.19 * s * sin(a), z + 0.37 * s + h * 0.45),
                (0.16 * s, 0.07 * s, h),
                pine,
                shape=sphere,
            )
            leaf.rotation_euler = (0, rng.uniform(0.15, 0.85), a)

    plant(-2.42, 2.13, 0, 1.24)
    plant(2.54, 2.6, 2.39, 0.51)
    plant(2.32, 0.46, 0, 0.86)

    bpy.ops.object.light_add(type="AREA", location=(-3.6, -0.45, 2.6))
    light = bpy.context.object
    light.data.energy, light.data.size = 470, 2.5
    light.rotation_euler = (
        (Vector((0, 2, 0.6)) - light.location).to_track_quat("-Z", "Y").to_euler()
    )
    bpy.ops.object.camera_add()
    camera = scene.camera = bpy.context.object
    camera.data.lens = 29
    photos = {}
    for i, (x, y, z) in enumerate(
        [
            (-0.65, -2.55, 1.48),
            (0.28, -2.48, 1.62),
            (-1.45, -2.18, 1.32),
            (-0.22, -1.86, 1.18),
            (0.92, -2.34, 1.39),
            (1.62, -2, 1.72),
        ]
    ):
        camera.location = (x, y, z)
        camera.rotation_euler = (
            (Vector((0, 1.87, 1.14)) - camera.location)
            .to_track_quat("-Z", "Y")
            .to_euler()
        )
        path = Path(f"/tmp/view-{i + 1}.jpeg")
        scene.render.filepath = str(path)
        bpy.ops.render.render(write_still=True)
        photos[path.name] = path.read_bytes()
    return photos


@app.local_entrypoint()
def main(folder: str = ".data/sample-room"):
    directory = Path(folder)
    if directory.exists() and any(directory.iterdir()):
        raise FileExistsError(f"Choose an empty --folder to preserve {directory}")
    photos = render.remote()
    directory.mkdir(parents=True, exist_ok=True)
    for name, data in photos.items():
        with (directory / name).open("xb") as stream:
            stream.write(data)
    print(f"Saved {len(photos)} views in {directory}")
