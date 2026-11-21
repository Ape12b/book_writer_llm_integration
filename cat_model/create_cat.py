import bpy, math, os
from mathutils import Vector

OUT = os.path.dirname(os.path.abspath(__file__))
bpy.ops.object.select_all(action='SELECT')
bpy.ops.object.delete(use_global=False)

def mat(name, color, roughness=.6):
    m=bpy.data.materials.new(name); m.diffuse_color=(*color,1)
    m.use_nodes=True
    p=m.node_tree.nodes.get('Principled BSDF'); p.inputs['Base Color'].default_value=(*color,1); p.inputs['Roughness'].default_value=roughness
    return m
black=mat('Charcoal fur',(.025,.032,.038))
inner=mat('Inner ears',(.12,.075,.09))
orange=mat('Orange collar',(.95,.27,.035))
eye=mat('Golden eyes',(.92,.73,.16),.3)
nose=mat('Nose',(.12,.10,.12))
gold=mat('Brass tag',(.95,.65,.13),.28)

arm=bpy.data.armatures.new('Cat skeleton'); rig=bpy.data.objects.new('CAT_RIG',arm); bpy.context.collection.objects.link(rig)
bpy.context.view_layer.objects.active=rig; rig.select_set(True)
bpy.ops.object.mode_set(mode='EDIT')
def bone(name,a,b,parent=None):
    e=arm.edit_bones.new(name); e.head=a; e.tail=b
    if parent: e.parent=arm.edit_bones[parent]
bone('root',(0,0,.1),(0,0,.65))
bone('pelvis',(0,.65,1.45),(0,.25,1.55),'root')
bone('spine',(0,.25,1.55),(0,-.55,1.6),'pelvis')
bone('chest',(0,-.55,1.6),(0,-.95,1.85),'spine')
bone('neck',(0,-.95,1.85),(0,-1.15,2.15),'chest')
bone('head',(0,-1.15,2.15),(0,-1.5,2.35),'neck')
for side,x in [('L',.34),('R',-.34)]:
    bone('ear.'+side,(x,-1.20,2.52),(x*1.25,-1.19,3.02),'head')
    for label,y,parent in [('front',-.75,'chest'),('hind',.76,'pelvis')]:
        hip=(x,y,1.5); knee=(x,y+(.22 if label=='hind' else .06),.78); ankle=(x,y-.08,.23)
        bone(label+'_upper.'+side,hip,knee,parent)
        bone(label+'_lower.'+side,knee,ankle,label+'_upper.'+side)
        bone(label+'_paw.'+side,ankle,(x,y-.42,.16),label+'_lower.'+side)
tail=[(0,1.12,1.65),(0,1.55,1.91),(0,1.85,2.3),(0,1.98,2.77),(0,1.9,3.14)]
for i in range(4): bone('tail.%02d'%i,tail[i],tail[i+1],'pelvis' if i==0 else 'tail.%02d'%(i-1))
bpy.ops.object.mode_set(mode='OBJECT'); rig.show_in_front=True; arm.display_type='OCTAHEDRAL'
rig['Instructions']='Pose Mode: rotate named bones. root moves the cat; spine/chest/neck/head, ears, three bones per leg, and four tail bones are FK controls. Alt-R clears rotations.'

parts=[]
def bind(obj,bn):
    g=obj.vertex_groups.new(name=bn); g.add(list(range(len(obj.data.vertices))),1,'REPLACE')
    mod=obj.modifiers.new('Cat armature','ARMATURE'); mod.object=rig
    obj.parent=rig; parts.append(obj)
    for p in obj.data.polygons:p.use_smooth=True
    return obj
def ell(name,loc,scale,material,bn):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=32,ring_count=20,location=loc)
    ob=bpy.context.object; ob.name=name; ob.scale=scale
    bpy.ops.object.transform_apply(location=False,rotation=False,scale=True)
    ob.data.materials.append(material); return bind(ob,bn)
def limb(name,a,b,r,bn):
    a,b=Vector(a),Vector(b); ob=ell(name,(a+b)/2,(r,r,(b-a).length/2+r*.65),black,bn)
    ob.rotation_euler=(b-a).to_track_quat('Z','Y').to_euler(); return ob
body=ell('Body',(0,.1,1.57),(.49,1.12,.48),black,'spine')
# Smoothly distribute torso deformation over pelvis, spine and chest.
body.vertex_groups.clear()
groups={n:body.vertex_groups.new(name=n) for n in ['pelvis','spine','chest']}
for v in body.data.vertices:
    y=v.co.y+.1
    weights=[max(0,min(1,(y+.05)/.8)),max(0,1-abs(y)/.8),max(0,min(1,(-y+.05)/.8))]
    s=sum(weights)
    for n,w in zip(groups,weights):
        if w:groups[n].add([v.index],w/s,'REPLACE')
ell('Chest',(0,-.72,1.68),(.43,.48,.55),black,'chest')
ell('Neck',(0,-.99,1.97),(.30,.32,.43),black,'neck')
ell('Head',(0,-1.24,2.35),(.43,.38,.39),black,'head')
ell('Muzzle',(0,-1.57,2.22),(.26,.19,.17),black,'head')
ell('Nose',(0,-1.744,2.27),(.075,.04,.047),nose,'head')
for side,x in [('L',.34),('R',-.34)]:
    # Tapered triangular ear mesh.
    verts=[(x-.16,-1.36,2.53),(x+.16,-1.36,2.53),(x*1.2,-1.22,3.02),(x-.13,-1.05,2.53),(x+.13,-1.05,2.53)]
    mesh=bpy.data.meshes.new('Ear mesh'); mesh.from_pydata(verts,[],[(0,1,2),(1,4,2),(4,3,2),(3,0,2),(0,3,4,1)]); mesh.update()
    ob=bpy.data.objects.new('Ear.'+side,mesh); bpy.context.collection.objects.link(ob); ob.data.materials.append(black); bind(ob,'ear.'+side)
    bevel=ob.modifiers.new('Soft ear edges','BEVEL'); bevel.width=.045; bevel.segments=3
    ell('Eye.'+side,(x*.72,-1.55,2.43),(.105,.045,.105),eye,'head')
    ell('Pupil.'+side,(x*.72,-1.592,2.43),(.025,.012,.075),black,'head')
    for label,y in [('front',-.75),('hind',.76)]:
        hip=(x,y,1.5); knee=(x,y+(.22 if label=='hind' else .06),.78); ankle=(x,y-.08,.23)
        limb(label+' thigh.'+side,hip,knee,.20 if label=='hind' else .125,label+'_upper.'+side)
        limb(label+' shin.'+side,knee,ankle,.105,label+'_lower.'+side)
        ell(label+' paw.'+side,(x,y-.22,.16),(.16,.27,.145),black,label+'_paw.'+side)
# Continuous tapered tail with blended joint weights.
verts=[]; faces=[]; rings=33; sides=12
for j in range(rings):
    t=j/(rings-1)*4; k=min(3,int(t)); f=t-k; center=Vector(tail[k]).lerp(Vector(tail[k+1]),f)
    tangent=(Vector(tail[k+1])-Vector(tail[k])).normalized(); u=Vector((1,0,0)); v=tangent.cross(u).normalized()
    r=.105*(1-j/(rings-1)*.72)
    for q in range(sides):verts.append(center+r*(math.cos(q*2*math.pi/sides)*u+math.sin(q*2*math.pi/sides)*v))
for j in range(rings-1):
    for q in range(sides):faces.append((j*sides+q,j*sides+(q+1)%sides,(j+1)*sides+(q+1)%sides,(j+1)*sides+q))
faces.extend([tuple(reversed(range(sides))),tuple((rings-1)*sides+q for q in range(sides))])
me=bpy.data.meshes.new('Tail surface'); me.from_pydata(verts,[],faces); me.update(); ob=bpy.data.objects.new('Tail',me); bpy.context.collection.objects.link(ob); ob.data.materials.append(black); bind(ob,'tail.00'); ob.vertex_groups.clear()
gs=[ob.vertex_groups.new(name='tail.%02d'%i) for i in range(4)]
for j in range(rings):
    t=j/(rings-1)*4-.5; weights=[max(0,1-abs(t-i)) for i in range(4)]; total=sum(weights)
    for i,w in enumerate(weights):
        if w:gs[i].add(list(range(j*sides,(j+1)*sides)),w/total,'REPLACE')
sub=ob.modifiers.new('Smooth tail','SUBSURF'); sub.levels=2
bpy.ops.mesh.primitive_torus_add(major_radius=.302,minor_radius=.035,major_segments=48,minor_segments=12,location=(0,-1.0,2.03))
ob=bpy.context.object; ob.name='Orange collar'; ob.data.materials.append(orange); bind(ob,'neck')
ell('Collar tag',(0,-1.325,1.94),(.075,.025,.09),gold,'neck')
# A short, editable tail-swish action demonstrates the deformation rig.
for frame,angle in [(1,-.18),(20,.18),(40,-.18)]:
    for i in range(4):
        p=rig.pose.bones['tail.%02d'%i]; p.rotation_mode='XYZ'; p.rotation_euler[1]=angle; p.keyframe_insert(data_path='rotation_euler',frame=frame,group=p.name)
if rig.animation_data:rig.animation_data.action.name='Gentle tail swish'
scene=bpy.context.scene; scene.frame_end=40; scene.frame_set(10)
floor=mat('Sage backdrop',(.43,.52,.35))
bpy.ops.mesh.primitive_plane_add(size=200,location=(0,0,-.005)); bpy.context.object.name='Studio floor'; bpy.context.object.data.materials.append(floor)
def aim(ob,point):ob.rotation_euler=(Vector(point)-ob.location).to_track_quat('-Z','Y').to_euler()
bpy.ops.object.camera_add(location=(5,-7,4)); camera=bpy.context.object; aim(camera,(0,0,1.5)); camera.data.type='ORTHO'; camera.data.ortho_scale=5.4; scene.camera=camera
for name,loc,power,size in [('Key',(3,-4,7),1000,5),('Rim',(-3,3,5),1300,4),('Fill',(-4,-3,3),700,4)]:
    bpy.ops.object.light_add(type='AREA',location=loc); ob=bpy.context.object; ob.name=name; ob.data.energy=power; ob.data.shape='DISK'; ob.data.size=size; aim(ob,(0,0,1.5))
scene.render.engine='CYCLES'; scene.cycles.samples=32
scene.world.color=(.25,.25,.25); scene.render.resolution_x=1000; scene.render.resolution_y=1000; scene.render.resolution_percentage=100
bpy.ops.object.select_all(action='DESELECT'); rig.select_set(True); bpy.context.view_layer.objects.active=rig
for screen in bpy.data.screens:
    for area in screen.areas:
        if area.type=='VIEW_3D':
            area.spaces.active.region_3d.view_distance=6
            area.spaces.active.region_3d.view_location=(0,0,1.5)
readme=bpy.data.texts.new('READ ME'); readme.write('BLACK CAT — stylized reference interpretation\nSelect CAT_RIG and enter Pose Mode. Rotate the named bones (R); Alt-R resets rotations. The root controls the entire cat. Legs use forward kinematics: upper, lower, paw. Tail swish animation is on frames 1–40; clear the action to pose freely. Mesh pieces and materials remain editable. This is a newly modeled 3D interpretation of the supplied flat reference, not an extracted stock asset.\n')
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(OUT,'black_cat_rig.blend'))
scene.render.filepath=os.path.join(OUT,'black_cat_preview.png'); bpy.ops.render.render(write_still=True)
