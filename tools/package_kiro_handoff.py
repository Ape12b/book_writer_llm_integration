"""Build portable GUI/spec handoff; does not publish or modify Git history."""
import hashlib
import json
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
ROOMS = [
    dict(id='library', name='Library', purpose='Store and read imported books and your own writing.', route='/library', polygon=[[.008,.68],[.008,.49],[.028,.40],[.061,.37],[.061,.23],[.112,.23],[.112,.35],[.149,.22],[.193,.37],[.291,.48],[.28,.68]]),
    dict(id='writing', name='Writing Hall', purpose='Develop your manuscript, lore and brainstorming notes.', route='/writing', polygon=[[.30,.67],[.30,.53],[.35,.47],[.39,.40],[.39,.36],[.42,.36],[.445,.345],[.52,.29],[.55,.43],[.625,.415],[.685,.53],[.67,.67]]),
    dict(id='tower', name='Astronomy Tower', purpose='Explore story entities and relationships as constellations.', route='/tower', polygon=[[.724,.45],[.736,.34],[.772,.34],[.78,.245],[.795,.225],[.795,.19],[.81,.14],[.815,.066],[.829,.14],[.846,.153],[.879,.157],[.895,.19],[.888,.27],[.872,.28],[.877,.34],[.897,.307],[.906,.36],[.915,.43]]),
    dict(id='grove', name='Grove', purpose='Configure local and online assistants, knowledge sources and RAG.', route='/grove/connections', polygon=[[.756,.87],[.766,.75],[.789,.71],[.801,.642],[.822,.61],[.85,.626],[.875,.69],[.879,.774],[.907,.78],[.915,.863]])
]
SELECTED_MOCKUPS = ['academy-home-v1.png', 'writing-screen-v1.png', 'academy-stylized-v2.png']

def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def prepare():
    images = sorted((ROOT/'design/layers').rglob('*.png'))
    images += [ROOT/'design/mockups'/name for name in SELECTED_MOCKUPS]
    assets = []
    for path in images:
        assert path.is_file(), f'Missing asset: {path}'
        with Image.open(path) as image:
            assets.append(dict(path=path.relative_to(ROOT).as_posix(), width=image.width,
                               height=image.height, mode=image.mode, sha256=digest(path)))
    manifest = dict(version=1, sceneCanvas=dict(width=1672,height=941),
                    coordinateConvention='polygons are normalized to art bounds, origin top-left; visual QA required',
                    rooms=ROOMS, assets=assets,
                    animationModules=['design/layers/owl/owl.js','design/layers/cat/cat.js','design/layers/water/water.js','design/layers/sky/sky.js'])
    for room in ROOMS:
        assert all(0 <= value <= 1 for point in room['polygon'] for value in point)
    (ROOT/'design/asset-manifest.json').write_text(json.dumps(manifest,indent=2)+'\n',encoding='utf-8')
    (ROOT/'design/navigation/room-data.js').write_text('globalThis.NOCTURNE_ROOMS = '+json.dumps(ROOMS,indent=2)+';\n',encoding='utf-8')

def package():
    files=set()
    for folder in ['.kiro','docs','tools','design/layers','design/navigation','prototype']:
        files.update(path for path in (ROOT/folder).rglob('*') if path.is_file() and '__pycache__' not in path.parts)
    files.update(ROOT/name for name in ['KIRO_START_HERE.md','README.md','LICENSE','THIRD_PARTY_NOTICES.md','.gitignore','design/asset-manifest.json'])
    files.update(ROOT/'design/mockups'/name for name in SELECTED_MOCKUPS)
    for path in files:
        assert path.is_file(), f'Missing handoff file: {path}'
    inventory=[dict(path=p.relative_to(ROOT).as_posix(),sha256=digest(p),bytes=p.stat().st_size) for p in sorted(files)]
    destination=ROOT/'design/nocturne-kiro-handoff-v1.zip'
    with ZipFile(destination,'w',ZIP_DEFLATED) as archive:
        for path in sorted(files): archive.write(path,path.relative_to(ROOT).as_posix())
        archive.writestr('HANDOFF_MANIFEST.json',json.dumps(inventory,indent=2)+'\n')
    with ZipFile(destination) as archive:
        names=archive.namelist()
        assert '.kiro/specs/nocturne/requirements.md' in names
        assert 'design/navigation/room-data.js' in names
        assert not any('.preview-tools' in name or 'cat-ref-' in name or 'style-reference' in name for name in names)
        for item in inventory:
            assert hashlib.sha256(archive.read(item['path'])).hexdigest()==item['sha256']
    print(f'PASS: {len(inventory)} files packaged, checksums verified, .kiro included, raw references excluded')
    print(destination)

if __name__=='__main__':
    prepare()
    package()
