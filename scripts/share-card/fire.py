# Share card, step 2: simulates the fireball (Blender fluid) and leaves an OpenVDB per frame in <cache>/data.
#   Blender --background --factory-startup --python scripts/share-card/fire.py -- <cache dir> [resolution] [last frame]
import warnings; warnings.filterwarnings("ignore", category=DeprecationWarning)
import bpy, sys, os, math, random, time
a = sys.argv[sys.argv.index("--") + 1:]
cache = os.path.abspath(a[0]); res = int(a[1]) if len(a) > 1 else 96; last = int(a[2]) if len(a) > 2 else 20
bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene
sc.render.fps = 24; sc.frame_start = 1; sc.frame_end = last
random.seed(11)

bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, 4.9)); dom = bpy.context.object
dom.scale = (12, 10, 10)
bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
m = dom.modifiers.new("Fluid", "FLUID"); m.fluid_type = "DOMAIN"; d = m.domain_settings
d.domain_type = "GAS"; d.resolution_max = res; d.use_adaptive_domain = False
d.cache_type = "ALL"; d.cache_directory = cache; d.cache_frame_start = 1; d.cache_frame_end = last
d.cache_data_format = "OPENVDB"
d.use_noise = True; d.noise_scale = 2; d.noise_strength = 1.6; d.noise_pos_scale = 2.2
d.alpha = 0.6; d.beta = 1.6; d.vorticity = 0.35
d.burning_rate = 0.62; d.flame_smoke = 1.3; d.flame_vorticity = 0.9; d.flame_ignition = 1.4; d.flame_max_temp = 3.2
d.use_collision_border_bottom = True
d.cfl_condition = 3; d.use_adaptive_timesteps = True; d.timesteps_max = 6

# a burst: blobs of burning fuel thrown out from one point, emitting for a few frames only
for i in range(13):
    ang = i / 13 * math.tau + random.uniform(-.25, .25)
    up = random.uniform(0.15, 1.0); out = random.uniform(0.5, 1.0)
    dirv = (math.cos(ang) * out, math.sin(ang) * out * .8, up)
    bpy.ops.mesh.primitive_ico_sphere_add(radius=random.uniform(.35, .7), subdivisions=2, location=(0, 0, .8)); o = bpy.context.object
    sp = random.uniform(2.2, 3.8)
    o.location = (dirv[0] * .3, dirv[1] * .3, .8); o.keyframe_insert("location", frame=1)
    o.location = (dirv[0] * sp, dirv[1] * sp, .8 + dirv[2] * sp * .9); o.keyframe_insert("location", frame=9)
    f = o.modifiers.new("Fluid", "FLUID"); f.fluid_type = "FLOW"; s = f.flow_settings
    s.flow_type = "BOTH"; s.flow_behavior = "INFLOW"; s.fuel_amount = random.uniform(1.1, 1.9); s.density = .6; s.temperature = 2.2
    s.use_initial_velocity = True; s.velocity_factor = 1.1; s.velocity_normal = .9; s.subframes = 3
    s.use_inflow = True; s.keyframe_insert("use_inflow", frame=1)
    s.use_inflow = False; s.keyframe_insert("use_inflow", frame=random.randint(6, 9))
bpy.context.view_layer.objects.active = dom
for o in bpy.context.selected_objects: o.select_set(False)
dom.select_set(True)
t = time.time()
bpy.ops.fluid.bake_all()
print("BAKED in %.0fs" % (time.time() - t), {k: len(os.listdir(os.path.join(cache, k))) for k in os.listdir(cache)})
