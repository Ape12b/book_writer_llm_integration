import bpy, os, math
from mathutils import Quaternion
OUT=os.path.dirname(os.path.abspath(__file__))
bpy.ops.wm.read_factory_settings(app_template='2D_Animation')
if bpy.context.object and bpy.context.object.mode!='OBJECT':bpy.ops.object.mode_set(mode='OBJECT')
bpy.ops.object.select_all(action='SELECT');bpy.ops.object.delete(use_global=False)
def configure(s,w,h):
 s.render.engine='BLENDER_EEVEE';s.render.resolution_x=w;s.render.resolution_y=h;s.render.resolution_percentage=100;s.view_settings.view_transform='Standard';s.render.image_settings.file_format='PNG';s.world.color=(1,1,1)
def imageplane(scene,path,name,width=28.8,fade=0):
 im=bpy.data.images.load(path,check_existing=True);im.pack();height=width*im.size[1]/im.size[0]
 me=bpy.data.meshes.new(name);me.from_pydata([(0,1,0),(width,1,0),(width,1,height),(0,1,height)],[],[(0,1,2,3)]);me.update()
 uv=me.uv_layers.new()
 for l,co in zip(uv.data,[(0,0),(1,0),(1,1),(0,1)]):l.uv=co
 ob=bpy.data.objects.new(name,me);scene.collection.objects.link(ob);ob.hide_select=True
 m=bpy.data.materials.new(name);m.use_nodes=True;n=m.node_tree.nodes;n.clear();t=n.new('ShaderNodeTexImage');t.image=im;e=n.new('ShaderNodeEmission');o=n.new('ShaderNodeOutputMaterial');m.node_tree.links.new(e.outputs[0],o.inputs[0])
 if fade:
  mix=n.new('ShaderNodeMixRGB');mix.blend_type='MIX';mix.inputs[0].default_value=fade;mix.inputs[2].default_value=(1,1,1,1);m.node_tree.links.new(t.outputs['Color'],mix.inputs[1]);m.node_tree.links.new(mix.outputs[0],e.inputs[0])
 else:m.node_tree.links.new(t.outputs['Color'],e.inputs[0])
 ob.data.materials.append(m);return height
def camera(s,name,x,z,scale):
 d=bpy.data.cameras.new(name);o=bpy.data.objects.new(name,d);s.collection.objects.link(o);o.location=(x,-20,z);o.rotation_euler=(math.pi/2,0,0);d.type='ORTHO';d.ortho_scale=scale;s.camera=o
guide=bpy.context.scene;guide.name='01 • Numbered sketch guide';configure(guide,1800,1000)
guidepath=os.path.join(OUT,'sketch_guide.png')
if not os.path.exists(guidepath):raise RuntimeError('Missing annotated guide image')
height=imageplane(guide,guidepath,'ANNOTATED GUIDE • locked reference');configure(guide,1800,round(1800*height/28.8));camera(guide,'Guide camera',14.4,height/2,28.8)
trace=bpy.data.scenes.new('02 • Sketch frog here');trace.world=guide.world;configure(trace,1000,1000)
imageplane(trace,os.path.join(OUT,'original_reference.png'),'CLEAN PHOTO • faded reference • locked',fade=.48)
camera(trace,'Frog close-up camera',14.9,11.15,6.1)
g=bpy.data.grease_pencils.new('Your sketch layers');ob=bpy.data.objects.new('DRAW HERE • frog parts',g);trace.collection.objects.link(ob);ob.use_grease_pencil_lights=False
names=['07b • Far hind leg','07a • Near hind leg','04 • Torso and belly','06 • Far arm and fingers','05 • Near arm and fingers','01 • Head silhouette','03 • Mouth and throat','02b • Far eye and eyelid','02a • Near eye and eyelid']
for name in names:g.layers.new(name,set_active=True).frames.new(1)
g.layers.active=g.layers['01 • Head silhouette']
m=bpy.data.materials.new('Sketch ink • dark plum');bpy.data.materials.create_gpencil_data(m);m.grease_pencil.color=(.055,.018,.035,1);m.grease_pencil.show_stroke=True;ob.data.materials.append(m)
env=bpy.data.grease_pencils.new('Environment later');eo=bpy.data.objects.new('ENVIRONMENT • optional later',env);trace.collection.objects.link(eo);eo.hide_viewport=True
for name in ['08 • Mossy rock','09 • Grass and plants','10 • Butterflies']:env.layers.new(name,set_active=True).frames.new(1)
read=bpy.data.texts.new('START HERE');read.write('SKETCH ASSIGNMENT\nSwitch scenes using the top-right scene selector:\n01 Numbered sketch guide = marked image to consult.\n02 Sketch frog here = enlarged clean reference, faded and locked, with blank named Grease Pencil layers.\nStart with layer 01 Head silhouette; trace only its outline. Then torso, arms, folded legs, eyes, mouth. Keep each part on its corresponding layer. Extend hidden edges slightly behind joints rather than stopping exactly at overlaps. Draw line art first; shading can wait. Use Draw Mode to sketch. The reference image is a mesh plane behind your strokes and cannot be selected accidentally. All image assets are packed into this file.\nEyes and hind legs have near/far sublayers. Environment layers are optional and hidden for now. No photo elements have been extracted into vector artwork yet; this is your tracing setup.\n')
trace.view_layers[0].objects.active=ob
ob.select_set(True,view_layer=trace.view_layers[0])
# Make both views easy to open; start on the guide so the selected parts are visible.
bpy.context.window.scene=guide
for screen in bpy.data.screens:
 for area in screen.areas:
  if area.type=='VIEW_3D':
   sp=area.spaces.active;sp.region_3d.view_perspective='CAMERA';sp.region_3d.view_camera_zoom=0;sp.shading.type='MATERIAL';sp.overlay.show_overlays=False
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(OUT,'frog_sketch_reference.blend'))
guide.render.filepath=os.path.join(OUT,'guide_preview.png');bpy.ops.render.render(write_still=True)
print('CHECK: 2 scenes, 9 frog sketch layers, 3 optional environment layers, packed references')
