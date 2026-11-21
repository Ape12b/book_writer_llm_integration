import bpy, math, random, os
from mathutils import Vector
random.seed(9)
out=os.path.join(os.path.dirname(__file__),'frog_scene');os.makedirs(out,exist_ok=True)
bpy.ops.object.select_all(action='SELECT');bpy.ops.object.delete(use_global=False)
def mat(n,c):
 m=bpy.data.materials.new(n);m.diffuse_color=(*c,1);m.use_nodes=True;m.node_tree.nodes.get('Principled BSDF').inputs['Base Color'].default_value=(*c,1);m.node_tree.nodes.get('Principled BSDF').inputs['Roughness'].default_value=.85;return m
green=mat('Leaf green',(.22,.48,.10));cream=mat('Warm cream belly',(.83,.83,.44));dark=mat('Ink',(.018,.035,.017));iris=mat('Golden eyes',(.65,.69,.25));rock=mat('Blue grey stone',(.18,.28,.27));moss=mat('Sunlit moss',(.40,.60,.08));ground=mat('Forest floor',(.085,.17,.055));bark=mat('Tree bark',(.047,.082,.044));leaf=mat('Foliage',(.12,.29,.055))
def ball(n,p,s,m,ico=False):
 if ico:bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=2,radius=1,location=p)
 else:bpy.ops.mesh.primitive_uv_sphere_add(segments=40,ring_count=24,location=p)
 o=bpy.context.object;o.name=n;o.scale=s;o.data.materials.append(m)
 if not ico:
  for f in o.data.polygons:f.use_smooth=True
 return o
def line(n,pts,r,m):
 c=bpy.data.curves.new(n,'CURVE');c.dimensions='3D';c.bevel_depth=r;c.bevel_resolution=3;s=c.splines.new('BEZIER');s.bezier_points.add(len(pts)-1)
 for b,p in zip(s.bezier_points,pts):b.co=p;b.handle_left_type='AUTO';b.handle_right_type='AUTO'
 o=bpy.data.objects.new(n,c);bpy.context.collection.objects.link(o);o.data.materials.append(m);return o
bpy.ops.object.empty_add(location=(0,0,2.05));frog=bpy.context.object;frog.name='FROG breathing control'
def part(n,p,s,m):
 o=ball(n,p,s,m);o.parent=frog;o.matrix_parent_inverse=frog.matrix_world.inverted();return o
ball('Hero faceted boulder',(0,0,.95),(1.6,1.1,1.2),rock,True)
ball('Moss cap',(0,0,1.91),(1.32,.93,.22),moss,True)
part('Frog body',(0,-.06,2.66),(.53,.35,.66),green)
part('Cream belly',(0,-.365,2.62),(.37,.055,.49),cream)
part('Broad frog head',(0,-.13,3.20),(.56,.36,.30),green)
part('Chin',(0,-.40,3.08),(.40,.07,.12),cream)
for side in [-1,1]:
 part('Folded haunch',(side*.55,.05,2.32),(.28,.30,.40),green)
 o=line('Forearm',[(side*.40,-.13,2.95),(side*.49,-.31,2.58),(side*.34,-.43,2.12)],.075,green);o.parent=frog;o.matrix_parent_inverse=frog.matrix_world.inverted()
 part('Hand',(side*.34,-.44,2.12),(.16,.12,.055),green)
 part('Eye mount',(side*.33,-.20,3.39),(.19,.18,.19),green)
 e=part('Eye',(side*.33,-.35,3.42),(.13,.055,.12),iris)
 p=part('Pupil',(side*.33,-.401,3.43),(.073,.022,.075),dark)
 for ob in [e,p]:
  for f,v in [(1,1),(42,1),(45,.07),(48,1),(120,1)]:ob.scale.z*=v if f==1 else 1;ob.scale.z= (.12 if ob==e else .075)*v;ob.keyframe_insert(data_path='scale',frame=f)
 part('Nostril',(side*.15,-.482,3.23),(.026,.016,.018),dark)
mouth=line('Quiet smile',[(-.40,-.435,3.17),(0,-.493,3.13),(.40,-.435,3.17)],.012,dark);mouth.parent=frog;mouth.matrix_parent_inverse=frog.matrix_world.inverted()
for f,v in [(1,1),(30,1.035),(60,1),(90,1.035),(120,1)]:frog.scale=(1,v,v);frog.keyframe_insert(data_path='scale',frame=f)
ball('Ground',(0,0,-.15),(200,200,.2),ground)
for i in range(170):
 x=random.uniform(-7,7);y=random.uniform(-3,10)
 if abs(x)<1.9 and abs(y)<1.4:continue
 z=random.uniform(.14,.55);o=ball('Fern leaf',(x,y,z),(.06,.15,z),leaf if i%3 else moss);o.rotation_euler[1]=random.uniform(-.7,.7)
for i in range(34):
 x=random.uniform(-12,12);y=random.uniform(3,20);h=random.uniform(6,11)
 line('Forest trunk',[(x,y,0),(x+.3,y,h*.5),(x-.3,y,h)],random.uniform(.13,.4),bark)
 ball('Canopy',(x,y,h), (3,2,2),leaf,True)
for i in range(65):
 x=random.uniform(-1.3,1.3);y=random.uniform(-.8,.8);z=1.94+random.uniform(0,.15)
 ball('Moss tuft',(x,y,z),(.12,.08,.045),moss,True)
def aim(o,p):o.rotation_euler=(Vector(p)-o.location).to_track_quat('-Z','Y').to_euler()
bpy.ops.object.camera_add(location=(5,-11,5));cam=bpy.context.object;aim(cam,(0,0,2.0));cam.data.type='ORTHO';cam.data.ortho_scale=7.2;bpy.context.scene.camera=cam
bpy.ops.object.light_add(type='AREA',location=(-3,-4,7));bpy.context.object.data.energy=1400;bpy.context.object.data.size=4;aim(bpy.context.object,(0,0,1))
bpy.ops.object.light_add(type='SUN',location=(-4,-3,7));bpy.context.object.rotation_euler=(.4,-.5,-.5);bpy.context.object.data.energy=2;bpy.context.object.data.color=(1,.88,.59)
s=bpy.context.scene;s.world.color=(.16,.22,.12);s.render.engine='CYCLES';s.cycles.samples=24;s.render.resolution_x=1000;s.render.resolution_y=800;s.render.resolution_percentage=100;s.frame_end=120;s.render.fps=24;s.frame_set(1)
s.view_settings.view_transform='AgX'
txt=bpy.data.texts.new('README');txt.write('Original recreation inspired by PolyPaint frog tutorial https://www.youtube.com/watch?v=yaOEsAOnq7s . This version uses modeled geometry, not Grease Pencil. Play frames 1–120 for breathing and blinking. Select FROG breathing control to move the character. All objects and materials are editable.\n')
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(out,'forest_frog.blend'));s.render.filepath=os.path.join(out,'preview.png');bpy.ops.render.render(write_still=True)
