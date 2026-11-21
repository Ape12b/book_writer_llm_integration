import bpy, math, os, re
from mathutils import Vector
OUT=os.path.join(os.path.dirname(__file__),'frog_2d');os.makedirs(OUT,exist_ok=True)
bpy.ops.wm.read_factory_settings(app_template='2D_Animation')
if bpy.context.object and bpy.context.object.mode!='OBJECT':bpy.ops.object.mode_set(mode='OBJECT')
bpy.ops.object.select_all(action='SELECT');bpy.ops.object.delete(use_global=False)

def color(h):
 rgb=[int(h[i:i+2],16)/255 for i in (0,2,4)]
 return tuple(v/12.92 if v<=.04045 else ((v+.055)/1.055)**2.4 for v in rgb)+(1,)
gp=bpy.data.grease_pencils.new('Frog — hand drawn shapes')
ob=bpy.data.objects.new('FROG • editable Grease Pencil',gp);bpy.context.collection.objects.link(ob);ob.use_grease_pencil_lights=False
if hasattr(gp,'stroke_depth_order'):gp.stroke_depth_order='2D'
materials={}
def material(fill,stroke):
 key=(fill,stroke)
 if key in materials:return materials[key]
 m=bpy.data.materials.new(('Fill '+fill if fill else 'Ink')+(' / '+stroke if stroke else ''))
 bpy.data.materials.create_gpencil_data(m);style=m.grease_pencil
 style.show_fill=bool(fill);style.show_stroke=bool(stroke)
 if fill:style.fill_color=color(fill)
 if stroke:style.color=color(stroke)
 ob.data.materials.append(m);materials[key]=len(ob.data.materials)-1;return materials[key]
layer=None;draw=None;idx=0
def newlayer(name):
 global layer,draw
 layer=gp.layers.new(name,set_active=True);draw=layer.frames.new(1).drawing
def parse(path):
 t=re.findall(r'[MLCQZmlcqz]|-?\d+(?:\.\d+)?',path);i=0;pts=[];cur=(0,0);start=(0,0);cyc=False
 def num():
  nonlocal i
  v=float(t[i]);i+=1;return v
 while i<len(t):
  op=t[i];i+=1
  if op=='M':cur=(num(),num());start=cur;pts.append(cur)
  elif op=='L':cur=(num(),num());pts.append(cur)
  elif op=='C':
   a=(num(),num());b=(num(),num());end=(num(),num());p=cur
   for j in range(1,17):
    u=j/16;v=1-u;pts.append((v**3*p[0]+3*v*v*u*a[0]+3*v*u*u*b[0]+u**3*end[0],v**3*p[1]+3*v*v*u*a[1]+3*v*u*u*b[1]+u**3*end[1]))
   cur=end
  elif op=='Q':
   a=(num(),num());end=(num(),num());p=cur
   for j in range(1,13):
    u=j/12;v=1-u;pts.append((v*v*p[0]+2*v*u*a[0]+u*u*end[0],v*v*p[1]+2*v*u*a[1]+u*u*end[1]))
   cur=end
  elif op=='Z':cyc=True
  else:raise ValueError(op)
 return pts,cyc
def shape(name,path,fill=None,stroke='615b3d',width=1.5):
 global idx
 pts,cyc=parse(path);draw.add_strokes([len(pts)]);s=draw.strokes[-1];s.cyclic=cyc or bool(fill);s.material_index=material(fill,stroke);s.fill_opacity=1;s.fill_id=idx+1 if fill else 0;s.hide_stroke=not bool(stroke)
 for j,(p,xy) in enumerate(zip(s.points,pts)):
  p.position=(xy[0]/100,-idx*.0002,(700-xy[1])/100);p.radius=width/100*(.93+.07*math.sin(j*.7));p.opacity=1
 idx+=1
newlayer('01 • far legs and silhouette')
shape('Far bent leg','M 235 443 C 202 422 186 388 191 365 C 195 352 207 358 216 380 L 247 427 Z','a4b74f')
shape('Sunlit edge','M 196 362 C 196 389 216 416 234 433 L 221 436 C 202 418 183 382 191 366 Z','fff38d',None)
shape('Rear torso','M 337 166 C 368 187 395 220 414 264 C 440 315 453 383 450 449 L 421 493 L 363 487 L 303 367 Z','537e43')
shape('Cool back','M 351 177 C 393 218 436 300 447 376 L 440 410 C 423 333 400 260 366 222 Z','648f66',None)
shape('Folded far thigh','M 416 465 C 422 435 428 407 451 382 C 472 361 500 371 495 397 C 490 431 455 478 445 495 L 403 500 Z','598542')
shape('Thigh shadow','M 490 381 C 505 401 473 449 448 479 L 439 495 L 421 491 C 450 461 479 420 490 381 Z','446a40',None)
shape('Thigh crease','M 469 384 C 446 399 436 427 430 452',None,'4e5437',1.8)
newlayer('02 • body and cream belly')
shape('Body','M 268 221 C 241 240 223 270 220 312 C 217 353 216 403 239 442 C 252 469 288 481 328 478 C 369 476 400 458 407 420 C 419 365 400 288 365 238 L 343 199 Z','5a873e')
shape('Belly','M 255 239 C 241 263 233 282 232 313 C 229 349 235 375 239 407 C 241 431 255 455 274 462 C 295 474 334 470 356 456 C 381 443 385 413 390 388 C 391 369 376 351 372 331 C 365 306 370 280 359 256 L 339 233 Z','c4bd8a')
shape('Belly warm midtone','M 249 282 C 256 270 275 260 299 255 C 281 282 268 302 262 331 C 255 367 253 406 278 447 C 286 459 302 465 315 469 C 283 472 260 457 248 437 C 231 410 231 366 233 333 Z','ebce8b',None)
shape('Belly sunshine','M 257 239 L 316 241 C 299 260 272 275 256 301 C 244 323 242 346 245 364 C 230 347 230 318 235 294 C 239 271 245 251 257 239 Z','fff4b5',None)
shape('Body rim','M 249 239 C 225 263 211 295 216 335 L 220 398 C 215 371 206 333 210 302 C 214 275 231 250 249 239 Z','ffe77b',None)
newlayer('03 • head eyes and expression')
shape('Head','M 227 171 C 220 151 225 130 239 125 C 251 119 264 126 272 136 C 292 129 317 125 332 127 C 330 103 344 91 363 96 C 387 102 391 128 384 149 C 389 166 389 193 375 209 C 361 228 340 242 311 244 C 279 246 246 233 229 215 C 215 201 211 189 217 181 Z','60883f')
shape('Face shadow','M 363 142 C 385 150 395 176 378 200 C 368 206 355 198 352 185 Z','658a53',None)
shape('Throat','M 219 184 C 248 174 271 185 294 188 C 321 191 344 191 359 184 C 367 196 373 210 367 221 C 351 231 330 237 318 248 C 297 252 270 244 247 231 C 230 221 215 203 219 184 Z','c4bd8b')
shape('Throat warmth','M 222 184 C 236 180 249 185 260 188 C 254 206 262 225 286 237 C 261 233 237 221 227 210 C 221 204 218 191 222 184 Z','f1d492',None)
shape('Throat light','M 219 184 C 215 204 232 223 252 234 C 265 240 282 247 297 248 L 282 256 C 251 247 227 231 218 215 C 211 203 211 189 219 184 Z','fff7bd',None)
shape('Snout lit rim','M 218 181 C 222 165 238 148 253 143 C 274 133 310 125 331 128 L 331 133 C 291 132 257 148 238 164 L 222 187 Z','fff08a',None)
shape('Near eye surround','M 333 127 C 328 110 338 95 352 94 C 372 92 387 107 386 125 C 386 136 382 145 376 146 C 360 146 344 139 333 127 Z','b9bd80','77764b',1.4)
shape('Eye gold rim','M 336 120 C 336 105 345 98 355 99 C 370 100 381 110 381 123 C 365 117 351 115 336 120 Z','efe0a0',None)
shape('Near dark eyelid','M 338 120 C 350 108 367 112 377 125 C 368 130 349 125 338 122 Z','493f35','6b6040',.8)
shape('Near eye reflection','M 341 111 C 346 103 355 102 363 104',None,'fff6b0',2)
shape('Far eye','M 228 149 C 228 135 236 128 246 131 C 255 132 261 137 262 145 C 253 143 238 146 228 154 Z','d4ce8a','82784b',1)
shape('Far eyelid','M 231 147 C 239 137 250 138 255 144 L 232 152 Z','66513b',None)
shape('Far eye light','M 231 137 Q 242 129 251 135',None,'fff6b0',1.5)
shape('Cheek','M 372 164 C 383 167 389 180 386 190 C 382 198 372 197 366 189 C 360 182 361 167 372 164 Z','ac8051',None)
shape('Smile','M 220 186 C 238 176 254 179 276 184 C 304 191 339 193 361 186',None,'544c34',1.7)
shape('Smile corner','M 357 184 Q 365 183 369 191',None,'514730',1.8)
shape('Nostril','M 245 159 Q 248 154 251 155',None,'7f7138',1.5)
shape('Throat folds','M 347 222 Q 358 217 367 219 M 345 228 Q 359 223 367 225',None,'979b68',.8)
newlayer('04 • arms fingers and highlights')
shape('Far arm','M 246 251 C 228 281 222 316 226 352 L 235 411 L 240 445 C 230 453 219 461 217 470 L 231 475 L 247 464 L 256 466 L 262 453 C 255 428 250 407 250 384 L 254 317 Z','9baf45')
shape('Far arm light','M 243 251 C 227 280 226 319 231 351 L 244 436 L 237 450 C 223 400 214 343 219 302 C 223 279 232 260 243 251 Z','fff083',None)
shape('Near arm','M 365 254 C 360 281 370 307 381 326 C 389 341 397 348 397 360 C 393 376 386 394 382 409 L 370 444 L 354 459 C 345 456 332 459 326 466 L 331 475 L 350 472 L 361 477 L 378 474 C 386 475 395 471 395 464 C 393 455 398 445 404 434 C 414 412 423 393 423 373 C 430 355 420 340 415 325 C 409 309 408 292 405 281','5c8842','5c593b',1.6)
shape('Arm cool shadow','M 417 337 C 430 359 424 374 418 392 C 412 418 398 443 394 457 L 388 468 L 375 469 C 389 437 398 413 404 390 C 410 368 411 352 417 337 Z','4b743f',None)
shape('Forearm crease','M 382 411 Q 378 429 370 443',None,'6a6941',.8)
shape('Fingers','M 350 467 Q 358 462 365 467 M 368 471 Q 376 464 383 469',None,'506039',1.2)
shape('Toes far','M 214 468 C 202 463 199 476 205 481 C 211 484 218 478 218 473 Z','bc9c5a')
shape('Toes far 2','M 226 469 C 223 460 233 455 239 460 C 245 464 241 474 237 476 Z','ceb16c')
shape('Toes center','M 258 467 C 251 456 258 450 266 455 L 272 469 Z','aa7849')
shape('Toes center 2','M 275 469 C 269 455 278 451 285 457 L 291 470 Z','936b48')
shape('Toe near','M 399 491 C 398 481 405 478 411 483 L 417 495 Z','9f7850')
shape('Toe glint','M 205 471 Q 210 467 214 470 M 229 462 Q 233 459 237 462',None,'fff4a1',1.3)
shape('Back rim','M 388 198 Q 396 209 400 218',None,'ffe17b',1.5)
shape('Haunch rim','M 455 375 Q 477 367 489 380',None,'dfdf88',1.5)

# Soft neutral paper backdrop, separate from drawing.
me=bpy.data.meshes.new('Paper');me.from_pydata([(-5,1,-5),(12,1,-5),(12,1,12),(-5,1,12)],[],[(0,1,2,3)]);me.update();paper=bpy.data.objects.new('Backdrop • hide for transparency',me);bpy.context.collection.objects.link(paper)
m=bpy.data.materials.new('Warm sage paper');m.use_nodes=True;n=m.node_tree.nodes;n.clear();o=n.new('ShaderNodeOutputMaterial');e=n.new('ShaderNodeEmission');e.inputs[0].default_value=color('e4e5cd');m.node_tree.links.new(e.outputs[0],o.inputs[0]);paper.data.materials.append(m)
# Pack the supplied artwork as a hidden comparison image; it is not the render.
refpath=r'C:\Users\apri4\AppData\Local\Temp\codex-clipboard-dd2248e0-70dc-40ba-9a3c-84a2e21cbc0d.png'
if os.path.exists(refpath):
 im=bpy.data.images.load(refpath);im.pack();ref=bpy.data.objects.new('REFERENCE • supplied forest image (hidden)',None);bpy.context.collection.objects.link(ref);ref.empty_display_type='IMAGE';ref.data=im;ref.hide_render=True;ref.hide_viewport=True
bpy.ops.object.camera_add(location=(3.4,-15,4.02));cam=bpy.context.object;cam.rotation_euler=(math.pi/2,0,0);cam.data.type='ORTHO';cam.data.ortho_scale=5.6;cam.name='Camera • front 2D';bpy.context.scene.camera=cam
s=bpy.context.scene;s.render.engine='BLENDER_EEVEE';s.render.resolution_x=1000;s.render.resolution_y=1000;s.render.resolution_percentage=100;s.world.color=(.3,.3,.3);s.view_settings.view_transform='Standard';s.render.image_settings.file_format='PNG';s.render.film_transparent=True
bpy.ops.object.select_all(action='DESELECT');ob.select_set(True);bpy.context.view_layer.objects.active=ob
gp.layers.active=gp.layers[-1]
for screen in bpy.data.screens:
 for a in screen.areas:
  if a.type=='VIEW_3D':
   a.spaces.active.region_3d.view_perspective='CAMERA';a.spaces.active.overlay.show_overlays=False;a.spaces.active.shading.type='MATERIAL'
read=bpy.data.texts.new('READ ME • Frog 2D');read.write('FROG — Grease Pencil study from the supplied reference\nReal editable strokes and fills, organized into four layers. Select FROG and use Edit Mode to reshape strokes, or Draw Mode to add marks. Toggle overlays in the viewport to show editing controls. Hide Backdrop to render on transparency. The supplied source image is packed as a hidden reference object and is not used as the render. This file contains just the frog; no forest or animation yet.\n')
s.render.filepath=os.path.join(OUT,'frog_2d_preview.png');bpy.ops.wm.save_as_mainfile(filepath=os.path.join(OUT,'frog_2d.blend'));bpy.ops.render.render(write_still=True)
print('VALIDATION',len(gp.layers),'layers',sum(len(l.frames[0].drawing.strokes) for l in gp.layers),'editable strokes')

