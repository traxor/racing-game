# Share card, step 4: bloom, lens streak, vignette and tone mapping of the linear render.
#   Blender --background --factory-startup --python scripts/share-card/grade.py -- <in.exr> <out.png> [exposure]
import warnings; warnings.filterwarnings("ignore", category=DeprecationWarning)
import bpy, sys, os
import numpy as np
a = sys.argv[sys.argv.index("--") + 1:]; src, dst = os.path.abspath(a[0]), os.path.abspath(a[1]); EXPO = float(a[2]) if len(a) > 2 else 0.
im = bpy.data.images.load(src); w, h = im.size; px = np.empty(w * h * 4, np.float32); im.pixels.foreach_get(px); px = px.reshape(h, w, 4); c = px[..., :3].astype(np.float64)
c = np.nan_to_num(c, posinf=200); k = w / 2400
def blur(x, sx, sy):
    H, W = x.shape[:2]; P = int(min(3 * max(sx, sy), 700)); y = np.pad(x, ((P, P), (P, P), (0, 0)), mode="edge"); fy = np.fft.fftfreq(y.shape[0])[:, None]; fx = np.fft.rfftfreq(y.shape[1])[None]
    g = np.exp(-2 * np.pi ** 2 * ((fx * sx) ** 2 + (fy * sy) ** 2))[..., None]; return np.fft.irfft2(np.fft.rfft2(y, axes=(0, 1)) * g, s=y.shape[:2], axes=(0, 1))[P:P + H, P:P + W]
lum = c.max(-1, keepdims=True); hot = c * np.clip((lum - 1.1) / np.maximum(lum, 1e-6), 0, 1); hot = hot * np.minimum(1, 26 / np.maximum(hot.max(-1, keepdims=True), 1e-6))
c = c + .075 * blur(hot, 5 * k, 5 * k) + .05 * blur(hot, 22 * k, 22 * k) + .045 * blur(hot, 90 * k, 90 * k) + np.array([.35, .7, 1.]) * .03 * blur(hot, 190 * k, 1.6 * k)
yy, xx = np.mgrid[0:h, 0:w]; d = np.hypot((xx / w - .5) * 1.05, (yy / h - .5) * .9); c *= (1 - .62 * np.clip(d - .28, 0, 1) ** 1.3)[..., None]
c *= 2 ** EXPO
px[..., :3] = np.maximum(c, 0); px[..., 3] = 1
o = bpy.data.images.new("graded", w, h, float_buffer=True); o.colorspace_settings.name = im.colorspace_settings.name; o.pixels.foreach_set(px.ravel()); o.update()
sc = bpy.context.scene; v = sc.view_settings; sc.display_settings.display_device = "sRGB"; v.view_transform = "AgX"; v.look = "AgX - Punchy"
s = sc.render.image_settings; s.media_type = "IMAGE"; s.file_format = "PNG"; s.color_mode = "RGB"; s.color_depth = "8"
o.save_render(dst, scene=sc); print("GRADED", dst)
