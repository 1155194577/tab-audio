from io import BytesIO


IMAGE_LIMIT = 4 * 1024 * 1024
GLB_LIMIT = 32 * 1024 * 1024
FORMATS = {"image/jpeg": "JPEG", "image/png": "PNG", "image/webp": "WEBP"}
PIXEL_LIMIT = 4096 * 4096


def open_image(data, media_type):
    from PIL import Image

    try:
        image = Image.open(BytesIO(data), formats=[FORMATS[media_type]])
        if image.width * image.height > PIXEL_LIMIT or getattr(image, "is_animated", False):
            image.close()
            raise ValueError("Choose a still image of up to 16 megapixels.")
        return image
    except (OSError, Image.DecompressionBombError, SyntaxError) as error:
        raise ValueError("Choose a valid PNG, JPEG, or WebP image.") from error


def validate_image(data, media_type):
    try:
        with open_image(data, media_type) as image:
            image.verify()
        with open_image(data, media_type) as image:
            image.load()
    except (OSError, SyntaxError) as error:
        raise ValueError("Choose a valid PNG, JPEG, or WebP image.") from error


def textured_glb(data, media_type):
    import numpy as np
    from PIL import Image, ImageOps
    import rembg
    import torch
    import trimesh
    from tsr.bake_texture import make_atlas, rasterize_position_atlas
    from tsr.system import TSR
    from tsr.utils import remove_background, resize_foreground

    with open_image(data, media_type) as source:
        image = ImageOps.exif_transpose(source).convert("RGBA")
    image.thumbnail((1024, 1024))
    if image.getchannel("A").getextrema() == (255, 255):
        image = remove_background(image, rembg.new_session("u2netp"))
    if not image.getchannel("A").getbbox():
        raise ValueError("No foreground object was found. Try a photo with a clear subject.")
    image = resize_foreground(image, 0.85)
    background = Image.new("RGB", image.size, (128, 128, 128))
    background.paste(image, mask=image.getchannel("A"))

    model = TSR.from_pretrained("/opt/triposr-weights", "config.yaml", "model.ckpt").eval().to("cuda")
    model.renderer.set_chunk_size(8192)
    with torch.inference_mode():
        codes = model([background], device="cuda")
        mesh, = model.extract_mesh(codes, False, resolution=192)
        if mesh.is_empty:
            raise ValueError("No 3D surface was found. Try a different photo.")
        size, padding = 1024, 4
        atlas = make_atlas(mesh, size, padding)
        mapping, faces, uv = (atlas[key] for key in ("vmapping", "indices", "uvs"))
        raster = rasterize_position_atlas(mesh, mapping, faces, uv, size, padding)
        visible = raster[..., 3] > 0
        if not visible.any():
            raise ValueError("Could not bake the model texture. Try a different photo.")
        texture = np.zeros((size, size, 3), dtype=np.uint8)
        positions = torch.from_numpy(raster[visible, :3]).to("cuda")
        colors = model.renderer.query_triplane(model.decoder, positions, codes[0])["color"]
        texture[visible] = (colors.clamp(0, 1).cpu().numpy() * 255).astype(np.uint8)

    material = trimesh.visual.material.PBRMaterial(
        baseColorTexture=Image.fromarray(texture).transpose(Image.Transpose.FLIP_TOP_BOTTOM),
        metallicFactor=0.0, roughnessFactor=0.85,
    )
    textured = trimesh.Trimesh(
        vertices=mesh.vertices[mapping], faces=faces, vertex_normals=mesh.vertex_normals[mapping],
        visual=trimesh.visual.TextureVisuals(uv=uv, material=material), process=False,
    )
    textured.apply_transform(trimesh.transformations.rotation_matrix(-np.pi / 2, [1, 0, 0]))
    return textured.export(file_type="glb")
