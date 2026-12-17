# Share card, step 3: stages and path traces the scene (Blender Cycles) from the game's own models.
#   Blender --background --factory-startup --python scripts/share-card/scene.py -- <geo.json> <fire.vdb|-> <out.png> [scale %] [samples]
# Scene axes: the road runs along Y, the camera sits at -Y and looks up the road, the cars drive toward it. Units: metres.
import warnings; warnings.filterwarnings("ignore", category=DeprecationWarning)
import bpy, sys, os, json, math, random
import numpy as np
from mathutils import Matrix, Vector, Euler, noise
a = sys.argv[sys.argv.index("--") + 1:]
GEO, VDB, OUT = a[0], a[1], os.path.abspath(a[2])
PCT = int(a[3]) if len(a) > 3 else 50; SPP = int(a[4]) if len(a) > 4 else 64
REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
TEX = os.path.join(REPO, "public", "assets", "textures")
random.seed(5); rng = np.random.default_rng(5)
bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene; col = sc.collection
rad = math.radians

# ---------------------------------------------------------------- materials
def mat(name, base=(.8, .8, .8), metal=0., rough=.5, **kw):
    m = bpy.data.materials.new(name); m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*base, 1); b.inputs["Metallic"].default_value = metal; b.inputs["Roughness"].default_value = rough
    for k, v in kw.items(): b.inputs[k.replace("_", " ")].default_value = v
    return m
def emit(name, c, s):
    m = bpy.data.materials.new(name); m.use_nodes = True; t = m.node_tree; t.nodes.clear()
    e = t.nodes.new("ShaderNodeEmission"); e.inputs[0].default_value = (*c, 1); e.inputs[1].default_value = s
    t.links.new(e.outputs[0], t.nodes.new("ShaderNodeOutputMaterial").inputs[0]); return m
def paint(name, c, grime=0.):
    """Metallic flake paint under a clear coat; `grime` adds soot and bare scratches (the wrecked car)."""
    m = mat(name, c, .55, .32, Coat_Weight=1., Coat_Roughness=.03, Coat_IOR=1.6); t = m.node_tree; n = t.nodes; b = n["Principled BSDF"]
    tc = n.new("ShaderNodeTexCoord"); v = n.new("ShaderNodeTexVoronoi"); v.inputs["Scale"].default_value = 900
    t.links.new(tc.outputs["Object"], v.inputs["Vector"])
    bp = n.new("ShaderNodeBump"); bp.inputs["Strength"].default_value = .05; bp.inputs["Distance"].default_value = .001
    t.links.new(v.outputs["Color"], bp.inputs["Height"]); t.links.new(bp.outputs[0], b.inputs["Normal"])
    if grime:
        ns = n.new("ShaderNodeTexNoise"); ns.inputs["Scale"].default_value = 1.1; ns.inputs["Detail"].default_value = 10; ns.inputs["Roughness"].default_value = .6
        t.links.new(tc.outputs["Object"], ns.inputs["Vector"])
        r = n.new("ShaderNodeValToRGB"); r.color_ramp.elements[0].position = .24; r.color_ramp.elements[1].position = .42 + .3 * grime
        r.color_ramp.elements[0].color = (.012, .01, .009, 1); r.color_ramp.elements[1].color = (*c, 1)
        t.links.new(ns.outputs[0], r.inputs[0]); t.links.new(r.outputs[0], b.inputs["Base Color"])
        r2 = n.new("ShaderNodeMapRange"); r2.inputs[1].default_value = .45; r2.inputs[2].default_value = .62; r2.inputs[3].default_value = .1; r2.inputs[4].default_value = 1
        t.links.new(ns.outputs[0], r2.inputs[0]); t.links.new(r2.outputs[0], b.inputs["Coat Weight"])
    return m
def vcol(name, metal=.55, rough=.36):
    m = mat(name, metal=metal, rough=rough); t = m.node_tree
    at = t.nodes.new("ShaderNodeVertexColor"); at.layer_name = "Col"
    t.links.new(at.outputs[0], t.nodes["Principled BSDF"].inputs["Base Color"]); return m
M = {
    "glass": mat("glass", (.006, .008, .011), 0, .03, Coat_Weight=1., Coat_Roughness=.01),
    "trim": mat("trim", (.018, .018, .021), .1, .42), "rubber": mat("rubber", (.016, .016, .018), 0, .72),
    "rim": mat("rim", (.6, .61, .64), .95, .24), "rimDark": mat("rimDark", (.06, .065, .075), .9, .3),
    "lens": mat("lens", (.1, .004, .004), 0, .1, Coat_Weight=1.), "tail": emit("tail", (1, .05, .03), 9),
    "head": emit("head", (.82, .92, 1), 110), "headWarm": emit("headWarm", (1, .86, .62), 34), "headDead": mat("headDead", (.3, .3, .3), 0, .15),
    "caliper": mat("caliper", (.72, .05, .02), .25, .35), "weapons": vcol("weapons"),
}

# ---------------------------------------------------------------- the game's geometry
data = json.load(open(GEO)); groups = {}
for o in data: groups.setdefault(o["group"], []).append(o)
SWAP = np.array([0, 2, 1])
def mesh_of(o, name):
    p = np.array(o["pos"], np.float32).reshape(-1, 3)[:, SWAP]; nn = np.array(o["nor"], np.float32).reshape(-1, 3)[:, SWAP]
    f = np.array(o["idx"], np.int32).reshape(-1, 3)
    fn = np.cross(p[f[:, 1]] - p[f[:, 0]], p[f[:, 2]] - p[f[:, 0]]); ln = np.linalg.norm(fn, axis=1)
    f = f[ln > 1e-10]; fn = fn[ln > 1e-10]
    flip = (fn * nn[f].sum(1)).sum(1) < 0; f[flip] = f[flip][:, ::-1]
    me = bpy.data.meshes.new(name); me.from_pydata(p.tolist(), [], f.tolist()); me.update()
    if "col" in o:
        c = me.color_attributes.new("Col", "FLOAT_COLOR", "POINT"); c.data.foreach_set("color", np.array(o["col"], np.float32))
    me.polygons.foreach_set("use_smooth", [True] * len(me.polygons)); me.normals_split_custom_set_from_vertices(nn.tolist())
    return me
def empty(name, parent=None, loc=(0, 0, 0)):
    e = bpy.data.objects.new(name, None); col.objects.link(e); e.parent = parent; e.location = loc; return e
def add(name, me, m, parent=None, loc=(0, 0, 0)):
    ob = bpy.data.objects.new(name, me); col.objects.link(ob); ob.parent = parent; ob.location = loc
    me.materials.clear(); me.materials.append(m); return ob
def place(group, loc, rot, over, steer=0., spin=0., lean=(0, 0, 0)):
    """A car or model: `rot` = (pitch, roll, yaw) in degrees, yaw 180 = facing the camera. `spin`: wheel turn during the shutter."""
    root = empty(group); root.location = loc; root.rotation_mode = "ZXY"; root.rotation_euler = (rad(rot[0]), rad(rot[1]), rad(rot[2]))
    body = empty(group + "_body", root, (0, 0, lean[2])); body.rotation_euler = (rad(lean[0]), rad(lean[1]), 0)  # suspension: the body leans, the wheels stay on the road
    for o in groups[group]:
        m = over.get(o["mat"], M.get(o["mat"])); me = mesh_of(o, o["name"])
        if "pivot" not in o: add(o["name"], me, m, body); continue
        x, y, z = o["pivot"]; front = z > 0
        piv = empty(o["name"] + "_p", root, (x, z, y)); piv.rotation_euler.z = rad(steer) if front else 0
        w = add(o["name"], me, m, piv)
        if "_spin_" in o["name"] and spin:
            for fr, k in ((0, -1), (2, 1)):
                w.rotation_euler.x = -k * rad(spin); w.keyframe_insert("rotation_euler", frame=fr)
            linear(w)
    return root
def linear(ob):
    act = ob.animation_data.action
    for layer in act.layers:
        for strip in layer.strips:
            for bag in strip.channelbags:
                for fc in bag.fcurves:
                    for k in fc.keyframe_points: k.interpolation = "LINEAR"

BLUE, PEARL = (.006, .075, .62), (.62, .62, .60)
hero = place("hero", (.52, 0, 0), (0, 0, 180 + 27), {"paint": paint("pBlue", BLUE)}, steer=-21, spin=26, lean=(-1.2, -2.2, -.015))
WRECK = Vector((-2.7, 7.0, 2.95))
wreck = place("wreck", WRECK, (0, 0, 0), {"paint": paint("pWreck", PEARL, .3), "head": M["headDead"], "tail": M["lens"]}, spin=14)
wreck.rotation_mode = "QUATERNION"  # tumbling: nose down and toward the lens, roof turned to the hero
WY, WP, WR = (float(v) for v in os.environ.get("WROT", "98,-27,-27").split(","))
wreck.rotation_quaternion = Euler((0, 0, rad(WY))).to_quaternion() @ Euler((rad(WP), 0, 0)).to_quaternion() @ Euler((0, rad(WR), 0)).to_quaternion()
def part(pid, loc, rot):
    root = empty("part_" + pid); root.location = loc; root.rotation_euler = [rad(v) for v in rot]
    obs = [add(o["name"], mesh_of(o, o["name"]), {"paint": bpy.data.materials["pWreck"], "head": M["headDead"], "tail": M["lens"]}.get(o["mat"], M.get(o["mat"], M["trim"])), root) for o in groups["wreckPart_" + pid]]
    pts = [Vector(v) for ob in obs for v in ob.bound_box]; c = sum(pts, Vector()) / len(pts)
    for ob in obs: ob.location = -c
part("hood", (-5.9, 8.2, 4.7), (-50, 24, 14)); part("doorL", (-5.5, 6.6, 1.9), (20, 70, 60))
part("bootLid", (-4.1, 9.0, 6.3), (60, 20, 130))

# the missile on its way out of the picture, close to the lens
MIS = Vector((-1.95, -1.55, .86)); MDIR = Vector((-.52, -1, -.02)).normalized()
def missile(kind, loc, d, s=1.):
    r = empty("mis_" + kind); r.location = loc; r.scale = (s, s, s); r.rotation_mode = "QUATERNION"; r.rotation_quaternion = d.to_track_quat("Y", "Z")
    add("m_" + kind, mesh_of(groups["proj_" + kind][0], kind), M["weapons"], r); return r
missile("missile", MIS, MDIR, .62)

# ---------------------------------------------------------------- the street (it moves, the cars stand: real motion blur)
world = empty("street")
def tex(t, name, sock=None, scale=1., cs="sRGB"):
    i = t.nodes.new("ShaderNodeTexImage"); i.image = bpy.data.images.load(name); i.image.colorspace_settings.name = cs; return i
def road_material():
    m = mat("road", (.03, .03, .034), 0, .4); t = m.node_tree; n = t.nodes; b = n["Principled BSDF"]; L = t.links
    tc = n.new("ShaderNodeTexCoord"); mp = n.new("ShaderNodeMapping"); mp.inputs["Scale"].default_value = (.32, .32, .32); L.new(tc.outputs["Object"], mp.inputs[0])
    d = os.path.join(TEX, "asphalt_02"); fs = os.listdir(d)
    pick = lambda *k: next((os.path.join(d, f) for f in sorted(fs) if any(x in f.lower() for x in k)), None)
    alb = tex(t, pick("diff", "albedo", "col")); L.new(mp.outputs[0], alb.inputs[0])
    dark = n.new("ShaderNodeMix"); dark.data_type = "RGBA"; dark.blend_type = "MULTIPLY"; dark.inputs[0].default_value = 1; dark.inputs[7].default_value = (.33, .35, .4, 1)
    L.new(alb.outputs[0], dark.inputs[6]); L.new(dark.outputs[2], b.inputs["Base Color"])
    # wet: standing water in the low spots (a mirror), damp asphalt between them
    ns = n.new("ShaderNodeTexNoise"); ns.inputs["Scale"].default_value = .42; ns.inputs["Detail"].default_value = 5; ns.inputs["Roughness"].default_value = .55; ns.inputs["Distortion"].default_value = .5
    L.new(tc.outputs["Object"], ns.inputs["Vector"])
    r = n.new("ShaderNodeMapRange"); r.interpolation_type = "SMOOTHSTEP"; r.inputs[1].default_value = .44; r.inputs[2].default_value = .56; r.inputs[3].default_value = .035; r.inputs[4].default_value = .30
    L.new(ns.outputs[0], r.inputs[0]); L.new(r.outputs[0], b.inputs["Roughness"])
    b.inputs["Specular IOR Level"].default_value = .7
    nf = pick("nor"); k = n.new("ShaderNodeMapRange"); k.inputs[1].default_value = .44; k.inputs[2].default_value = .6; k.inputs[3].default_value = .03; k.inputs[4].default_value = .9; L.new(ns.outputs[0], k.inputs[0])
    if nf:
        ni = tex(t, nf, cs="Non-Color"); L.new(mp.outputs[0], ni.inputs[0]); nm = n.new("ShaderNodeNormalMap"); L.new(ni.outputs[0], nm.inputs["Color"]); L.new(k.outputs[0], nm.inputs["Strength"]); L.new(nm.outputs[0], b.inputs["Normal"])
    return m
def quad(name, x0, x1, y0, y1, z, m, parent=world):
    me = bpy.data.meshes.new(name); me.from_pydata([(x0, y0, z), (x1, y0, z), (x1, y1, z), (x0, y1, z)], [], [(0, 1, 2, 3)]); return add(name, me, m, parent)
def box(name, x0, x1, y0, y1, z0, z1, m, parent=world):
    v = [(x, y, z) for z in (z0, z1) for x, y in ((x0, y0), (x1, y0), (x1, y1), (x0, y1))]
    me = bpy.data.meshes.new(name); me.from_pydata(v, [], [(3, 2, 1, 0), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]); me.update(); return add(name, me, m, parent)
quad("road", -60, 60, -30, 320, 0, road_material())
line = mat("line", (.62, .62, .58), 0, .28)
for s in (-6.6, 6.6): quad("edge", s - .08, s + .08, -30, 320, .004, line)
for i in range(-8, 60): quad("dash", -.1 - .9, .1 - .9, i * 5.2, i * 5.2 + 2.4, .004, line)
conc = mat("concrete", (.17, .17, .18), 0, .6)
for s in (-1, 1):
    x = s * 7.6; box("parapet", min(x, x + s * .35), max(x, x + s * .35), -30, 320, 0, .85, conc)
    strip = emit("strip" + str(s), (1, .30, .05) if s < 0 else (.08, .62, 1), 5.); box("lampstrip", x - s * .02 - .012, x - s * .02 + .012, -30, 320, .56, .62, strip)

def facade(name, warm, k):
    """Windows as a grid in object space: a share of them lit, each with its own brightness."""
    m = mat(name, (.02, .024, .034), .2, .25); t = m.node_tree; n = t.nodes; L = t.links; b = n["Principled BSDF"]
    g = n.new("ShaderNodeNewGeometry"); tc = n.new("ShaderNodeTexCoord"); sx = n.new("ShaderNodeSeparateXYZ"); L.new(tc.outputs["Object"], sx.inputs[0])
    def mth(op, p, q=None):
        x = n.new("ShaderNodeMath"); x.operation = op
        for i, v in enumerate((p, q)):
            if v is None: continue
            if isinstance(v, (int, float)): x.inputs[i].default_value = v
            else: L.new(v, x.inputs[i])
        return x.outputs[0]
    u = mth("ADD", sx.outputs[0], sx.outputs[1]); uu = mth("DIVIDE", u, 1.25); vv = mth("DIVIDE", sx.outputs[2], 2.7)
    cu = n.new("ShaderNodeCombineXYZ"); L.new(mth("FLOOR", uu), cu.inputs[0]); L.new(mth("FLOOR", vv), cu.inputs[1]); oi = n.new("ShaderNodeObjectInfo"); L.new(mth("MULTIPLY", oi.outputs["Random"], 91), cu.inputs[2])
    wn = n.new("ShaderNodeTexWhiteNoise"); L.new(cu.outputs[0], wn.inputs["Vector"])
    fu, fv = mth("FRACT", uu), mth("FRACT", vv)
    win = mth("MULTIPLY", mth("MULTIPLY", mth("GREATER_THAN", fu, .16), mth("LESS_THAN", fu, .84)), mth("MULTIPLY", mth("GREATER_THAN", fv, .25), mth("LESS_THAN", fv, .8)))
    lit = mth("MULTIPLY", mth("GREATER_THAN", wn.outputs["Value"], .72), mth("POWER", wn.outputs["Value"], 9))
    s = mth("MULTIPLY", mth("MULTIPLY", win, lit), k)
    b.inputs["Emission Color"].default_value = (*warm, 1); L.new(s, b.inputs["Emission Strength"]); return m
F = [facade("fWarm", (1, .55, .22), .8), facade("fCool", (.32, .66, 1), .6), facade("fMix", (1, .74, .45), .6)]
SIGN = [emit("sCyan", (.04, .65, 1), 3), emit("sOrange", (1, .25, .03), 3), emit("sPink", (1, .06, .35), 2.2), emit("sAmber", (1, .55, .08), 2.5)]
for s in (-1, 1):
    y = 6
    while y < 250:
        d, w, h = random.uniform(13, 24), random.uniform(14, 24), random.uniform(22, 64) * (1 + y / 260)
        x = s * (12 + random.uniform(0, 4)); box("tower", min(x, x + s * w), max(x, x + s * w), y, y + d, -2, h, random.choice(F))
        if random.random() < .8:
            z, hh = random.uniform(5, 15), random.uniform(1, 5); q = y + random.uniform(1, d * .5)
            box("sign", x - s * .9 - .15, x - s * .9 + .15, q, q + random.uniform(.9, 2.6), z, z + hh, random.choice(SIGN))
        y += d + random.uniform(2, 7)
for i in range(9):
    x = random.uniform(-46, 46); box("far", x - 9, x + 9, 262 + i * 6, 275 + i * 6, -2, random.uniform(70, 130), random.choice(F))
# street lamps, the bokeh of the background
pole = mat("pole", (.05, .05, .06), .8, .4); bulbW = emit("bulbW", (1, .62, .3), 60)
for i in range(14):
    for s in (-1, 1):
        if i == 0 and s > 0: continue  # it would stand behind the logo
        y = 13 + i * 17; x = s * 8.4
        box("pole", x - .07, x + .07, y - .07, y + .07, 0, 7.6, pole); box("arm", min(x, x - s * 2.2), max(x, x - s * 2.2), y - .05, y + .05, 7.5, 7.62, pole)
        box("bulb", x - s * 2.2 - .35, x - s * 2.2 + .35, y - .14, y + .14, 7.38, 7.5, bulbW)
for fr, k in ((0, -1), (2, 1)):
    world.location.y = k * .5; world.keyframe_insert("location", frame=fr)
linear(world)

# ---------------------------------------------------------------- fire, smoke, sparks
def light(name, kind, loc, e, c, size=.5, target=None, parent=None, **kw):
    l = bpy.data.lights.new(name, kind); l.energy = e; l.color = c
    if kind == "AREA": l.size = size; l.shape = "RECTANGLE"; l.size_y = kw.get("size_y", size)
    else: l.shadow_soft_size = size
    if kind == "SPOT": l.spot_size = rad(kw.get("cone", 40)); l.spot_blend = .6
    ob = bpy.data.objects.new(name, l); col.objects.link(ob); ob.location = loc; ob.parent = parent
    if target is not None: ob.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
    return ob
BOOM = Vector((-3.3, 12.2, 0))
if VDB != "-":
    bpy.ops.object.volume_import(filepath=os.path.abspath(VDB), align="WORLD", location=(0, 0, 0)); fire = bpy.context.object
    k = 1.42; b0, b1 = Vector(fire.bound_box[0]), Vector(fire.bound_box[6]); mid = (b0 + b1) / 2; mid.z = b0.z
    fire.scale = (k, k, k); fire.rotation_euler.z = rad(35); fire.location = BOOM - Matrix.Rotation(rad(35), 3, "Z") @ (mid * k)
    vm = bpy.data.materials.new("fire"); vm.use_nodes = True; t = vm.node_tree; t.nodes.clear(); L = t.links
    p = t.nodes.new("ShaderNodeVolumePrincipled"); L.new(p.outputs[0], t.nodes.new("ShaderNodeOutputMaterial").inputs["Volume"])
    p.inputs["Color"].default_value = (.045, .04, .04, 1); p.inputs["Density Attribute"].default_value = ""; p.inputs["Anisotropy"].default_value = .2
    p.inputs["Temperature Attribute"].default_value = ""; p.inputs["Blackbody Intensity"].default_value = 0
    de = t.nodes.new("ShaderNodeAttribute"); de.attribute_name = "density_noise"; dm = t.nodes.new("ShaderNodeMath"); dm.operation = "MULTIPLY"; dm.inputs[1].default_value = 5.5; L.new(de.outputs["Fac"], dm.inputs[0]); L.new(dm.outputs[0], p.inputs["Density"])
    fl = t.nodes.new("ShaderNodeAttribute"); fl.attribute_name = "flame_noise"
    ramp = t.nodes.new("ShaderNodeValToRGB"); e = ramp.color_ramp.elements; e[0].position = .0; e[0].color = (.5, .03, .0, 1); e[1].position = 1; e[1].color = (1, .60, .15, 1)
    q = e.new(.35); q.color = (1, .15, .002, 1); q = e.new(.68); q.color = (1, .36, .02, 1)
    L.new(fl.outputs["Fac"], ramp.inputs[0]); L.new(ramp.outputs[0], p.inputs["Emission Color"])
    pw = t.nodes.new("ShaderNodeMath"); pw.operation = "POWER"; pw.inputs[1].default_value = 3.2; L.new(fl.outputs["Fac"], pw.inputs[0])
    em = t.nodes.new("ShaderNodeMath"); em.operation = "MULTIPLY"; em.inputs[1].default_value = 62; L.new(pw.outputs[0], em.inputs[0]); L.new(em.outputs[0], p.inputs["Emission Strength"])
    fire.data.materials.append(vm); bpy.context.view_layer.update()
    print("FIRE", [tuple(round(v, 2) for v in fire.matrix_world @ Vector(q)) for q in (fire.bound_box[0], fire.bound_box[6])])
light("glow", "AREA", (-5.5, 1.5, 1.5), 170, (1, .38, .09), 4.5, (.4, .3, .6), size_y=2.2)  # the blast in the flank of the hero
light("wreckFill", "AREA", (-6.5, 2.5, 5.5), 420, (.5, .72, 1), 3, WRECK)
light("boom", "POINT", BOOM + Vector((0.4, -1.4, 2.6)), 4200, (1, .36, .09), 1.6)

def trail(pts, r0, r1, dens, name, glow=0.):
    """Missile smoke: a chain of noisy puffs along a path (volume in a lumpy tube)."""
    cu = bpy.data.curves.new(name, "CURVE"); cu.dimensions = "3D"; cu.bevel_depth = 1; cu.bevel_resolution = 6; cu.use_fill_caps = True; sp = cu.splines.new("NURBS"); sp.points.add(len(pts) - 1); sp.use_endpoint_u = True; sp.order_u = 4; sp.resolution_u = 24
    for i, q in enumerate(pts): sp.points[i].co = (*q, 1); sp.points[i].radius = r0 + (r1 - r0) * (i / (len(pts) - 1)) ** .8
    ob = bpy.data.objects.new(name, cu); col.objects.link(ob)
    m = bpy.data.materials.new(name); m.use_nodes = True; t = m.node_tree; t.nodes.clear(); L = t.links
    p = t.nodes.new("ShaderNodeVolumePrincipled"); p.inputs["Color"].default_value = (.82, .84, .88, 1); p.inputs["Anisotropy"].default_value = .3; L.new(p.outputs[0], t.nodes.new("ShaderNodeOutputMaterial").inputs["Volume"])
    tc = t.nodes.new("ShaderNodeNewGeometry"); ns = t.nodes.new("ShaderNodeTexNoise"); ns.inputs["Scale"].default_value = 4.2; ns.inputs["Detail"].default_value = 7; ns.inputs["Roughness"].default_value = .62; ns.inputs["Distortion"].default_value = .7; L.new(tc.outputs["Position"], ns.inputs["Vector"])
    r = t.nodes.new("ShaderNodeMapRange"); r.inputs[1].default_value = .47; r.inputs[2].default_value = .68; r.inputs[3].default_value = 0; r.inputs[4].default_value = dens; L.new(ns.outputs[0], r.inputs[0]); L.new(r.outputs[0], p.inputs["Density"])
    cu.materials.append(m); return ob
tail0 = MIS - MDIR * .55
path = [tail0 - MDIR * .1, tail0 - MDIR * .8 + Vector((0, 0, .02)), tail0 - MDIR * 1.7 + Vector((.12, 0, .10)), Vector((-.15, 1.15, 1.36)), Vector((.45, .72, 1.50))]
trail(path, .045, .15, 16., "trail")
# the motor's flame: a bright core in a soft cone
def cone(name, loc, d, r, l, m):
    bpy.ops.mesh.primitive_cone_add(vertices=24, radius1=r, radius2=r * .1, depth=l); ob = bpy.context.object; ob.name = name; ob.location = loc + d * l / 2; ob.rotation_mode = "QUATERNION"; ob.rotation_quaternion = d.to_track_quat("Z", "Y"); ob.data.materials.append(m); return ob
cone("motorCore", tail0 + MDIR * .06, -MDIR, .05, .42, emit("motor", (1, .72, .36), 120)); cone("motorTail", tail0 + MDIR * .03, -MDIR, .075, .8, emit("motor2", (1, .32, .06), 14))
light("motorL", "POINT", tail0 - MDIR * .35, 95, (1, .5, .18), .12)

# sparks and burning bits: thin streaks flying out of the blast, some close to the lens
def sparks(origin, n, v0, v1, size, m, up=.35, seed=1, t0=.04, t1=.5, bias=(0, -.5, 0)):
    R = random.Random(seed); vs, fs = [], []
    for _ in range(n):
        d = Vector((R.gauss(0, 1), R.gauss(0, 1), abs(R.gauss(up, .8)))) + Vector(bias); d.normalize(); sp = R.uniform(v0, v1); tt = R.uniform(t0, t1)
        P = lambda q: Vector(origin) + d * sp * q + Vector((0, 0, -4.9 * q * q))
        p, q = P(tt), P(tt + R.uniform(.008, .024)); 
        if min(p.z, q.z) < .02: continue
        ax = (q - p); sd = ax.cross(Vector((.2, 1, .1))).normalized() * size * R.uniform(.4, 1.2); s2 = ax.cross(sd).normalized() * sd.length; b = len(vs)
        vs += [p, p + (q - p) * .5 + sd, p + (q - p) * .5 - sd, p + (q - p) * .5 + s2, p + (q - p) * .5 - s2, q]; fs += [(b, b + i, b + j) for i, j in ((1, 3), (3, 2), (2, 4), (4, 1))] + [(b + 5, b + j, b + i) for i, j in ((1, 3), (3, 2), (2, 4), (4, 1))]
    me = bpy.data.meshes.new("sparks"); me.from_pydata(vs, [], fs); add("sparks", me, m)
sparks(BOOM + Vector((.4, -2.0, 1.6)), 260, 7, 30, .006, emit("spark", (1, .36, .07), 60), seed=3)
sparks((1.05, 1.7, .06), 90, 5, 15, .004, emit("spark2", (1, .5, .16), 60), seed=4, t1=.16, bias=(.5, 1.6, .1))
chunk = mat("chunk", (.02, .018, .017), .3, .7); R = random.Random(8)
for i in range(70):
    d = Vector((R.gauss(0, 1), R.gauss(-.4, 1), abs(R.gauss(.5, .7)))).normalized(); r = R.uniform(1.8, 6.5); p = BOOM + Vector((.2, -1.5, 1.8)) + d * r
    if p.z < .1: continue
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=1, radius=R.uniform(.025, .10), location=p, rotation=[R.uniform(0, 6) for _ in range(3)]); ob = bpy.context.object; ob.scale = [R.uniform(.3, 1.6) for _ in range(3)]; ob.data.materials.append(chunk)

# tyre smoke off the sliding rear wheels of the hero
for nm, pts in (("tyreL", [(1.25, 1.9, .15), (1.9, 2.8, .3), (2.5, 4.0, .5), (2.9, 5.6, .75)]), ("tyreR", [(-.35, 1.75, .14), (-.2, 2.8, .28), (.2, 4.0, .45), (.6, 5.6, .7)])):
    trail([Vector(p) for p in pts], .16, .8, 2.1, nm)

# ---------------------------------------------------------------- light on the hero, sky, haze
def soft(ob): ob.visible_glossy = False; return ob  # lights the paint without a white rectangle in its reflection
soft(light("rim", "AREA", (4.8, 3.2, 4.0), 640, (.32, .64, 1), 2.6, (.5, 0, .6), size_y=1.2))
soft(light("key", "AREA", (-4.6, -3.2, 3.6), 210, (1, .60, .34), 2.6, (.4, -.4, .6), size_y=1.6))
soft(light("fill", "AREA", (3.5, -7.5, 3.0), 210, (.5, .72, 1), 9, (.6, 0, .4), size_y=4))
light("strip", "AREA", (1.3, .9, 4.4), 80, (.72, .86, 1), .34, (.5, -.1, .6), size_y=6.5)  # the one highlight that runs along the body
bpy.context.view_layer.update()
for ob in [o for o in bpy.data.objects if o.name.startswith("hero_headMesh")]:
    inv = ob.matrix_world; vs = [v.co for v in ob.data.vertices]; _ = 0
    for s in (-1, 1):
        half = [v for v in vs if v.x * s > 0]; c = sum(half, Vector()) / len(half); w = inv @ (c + Vector((0, .12, 0))); t = inv @ (c + Vector((s * .3, 12, -1.1)))
        light("beam", "SPOT", w, 620, (.86, .94, 1), .05, t, cone=46)
w = bpy.data.worlds.new("w"); sc.world = w; w.use_nodes = True; t = w.node_tree; n = t.nodes; L = t.links; bg = n["Background"]
tc = n.new("ShaderNodeTexCoord"); sp = n.new("ShaderNodeSeparateXYZ"); L.new(tc.outputs["Generated"], sp.inputs[0]); rp = n.new("ShaderNodeValToRGB"); e = rp.color_ramp.elements
e[0].position = 0; e[0].color = (.075, .045, .055, 1); e[1].position = .75; e[1].color = (.003, .006, .016, 1); q = e.new(.16); q.color = (.026, .034, .07, 1); q = e.new(.38); q.color = (.008, .015, .038, 1)
L.new(sp.outputs[2], rp.inputs[0]); L.new(rp.outputs[0], bg.inputs[0]); bg.inputs[1].default_value = 1.3
haze = box("haze", -70, 70, -12, 300, -.5, 45, None, None); hm = bpy.data.materials.new("haze"); hm.use_nodes = True; t = hm.node_tree; t.nodes.clear(); vs = t.nodes.new("ShaderNodeVolumeScatter"); vs.inputs["Density"].default_value = .0036; vs.inputs["Anisotropy"].default_value = .55; vs.inputs["Color"].default_value = (.75, .85, 1, 1)
t.links.new(vs.outputs[0], t.nodes.new("ShaderNodeOutputMaterial").inputs["Volume"]); haze.data.materials.clear(); haze.data.materials.append(hm)

# ---------------------------------------------------------------- camera and render
cam = bpy.data.cameras.new("cam"); co = bpy.data.objects.new("cam", cam); col.objects.link(co); sc.camera = co
co.location = (-.42, -6.9, .62); co.rotation_euler = (rad(90.5), 0, rad(0)); cam.lens = 33; cam.shift_y = .118
cam.dof.use_dof = True; cam.dof.focus_distance = 5.4; cam.dof.aperture_fstop = 2.0; cam.clip_end = 900
sc.frame_start = 0; sc.frame_end = 2; sc.frame_set(1)
r = sc.render; r.engine = "CYCLES"; r.resolution_x, r.resolution_y = 2400, 1260; r.resolution_percentage = PCT; r.use_motion_blur = True; r.motion_blur_shutter = .9
p = bpy.context.preferences.addons["cycles"].preferences; p.compute_device_type = "METAL"; p.get_devices()
for d in p.devices: d.use = d.type == "METAL"
cy = sc.cycles; cy.device = "GPU"; cy.samples = SPP; cy.use_denoising = True; cy.denoiser = "OPENIMAGEDENOISE"; cy.use_adaptive_sampling = True; cy.adaptive_threshold = .01
cy.max_bounces = 8; cy.volume_bounces = 1; cy.sample_clamp_indirect = 6; cy.sample_clamp_direct = 0; cy.caustics_reflective = False; cy.caustics_refractive = False
r.image_settings.media_type = "IMAGE"; r.image_settings.file_format = "OPEN_EXR"; r.image_settings.color_depth = "16"; r.image_settings.color_mode = "RGB"
exr = os.path.splitext(OUT)[0] + ".exr"; r.filepath = exr
bpy.ops.render.render(write_still=True)
print("RENDERED", exr)
