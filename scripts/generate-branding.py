"""Rebuild raster branding from branding/logo.svg; no AI service or network required."""
from pathlib import Path
import shutil
import xml.etree.ElementTree as ET
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / 'branding/logo.svg'
ASSETS = ROOT / 'web/assets'
ASSETS.mkdir(parents=True, exist_ok=True)

def svg_path_points(data):
    # The placeholder source intentionally uses only M, C/c, Z, so the rebuild
    # pipeline stays lightweight. Fail on unsupported edits rather than silently
    # generating a stale icon; designers can switch this to an SVG renderer later.
    import re
    tokens=re.findall(r'[A-Za-z]|[-+]?(?:\d*\.\d+|\d+)',data)
    i=0; command=None; x=y=0; points=[]; start=(0,0)
    while i<len(tokens):
        if tokens[i].isalpha():
            command=tokens[i];i+=1
            if command.lower()=='z': points.append(start);continue
        if command not in ('M','m','C','c'): raise ValueError(f'Unsupported SVG path command {command}')
        count=2 if command.lower()=='m' else 6
        values=list(map(float,tokens[i:i+count]));i+=count
        if command.lower()=='m':
            x,y=(values[0]+x,values[1]+y) if command=='m' else values
            start=(x,y);points.append(start)
        else:
            x1,y1,x2,y2,x3,y3=values
            if command=='c':x1+=x;y1+=y;x2+=x;y2+=y;x3+=x;y3+=y
            for n in range(1,25):
                t=n/24;u=1-t
                points.append((u*u*u*x+3*u*u*t*x1+3*u*t*t*x2+t*t*t*x3,u*u*u*y+3*u*u*t*y1+3*u*t*t*y2+t*t*t*y3))
            x,y=x3,y3
    return points

tree=ET.parse(SOURCE)
source_path=tree.find('.//{http://www.w3.org/2000/svg}path')
points=svg_path_points(source_path.attrib['d'])
def icon(size,background=True):
    factor=3;side=size*factor
    image=Image.new('RGBA',(side,side),'#150c19' if background else (0,0,0,0))
    mask=Image.new('L',(side,side));draw=ImageDraw.Draw(mask)
    draw.polygon([(x/512*side,y/512*side) for x,y in points],fill=255)
    # Two source stop colors, same identity as the vector; soft diagonal gradient.
    stops=[el.attrib['stop-color'] for el in tree.findall('.//{http://www.w3.org/2000/svg}stop')]
    start=tuple(int(stops[0][j:j+2],16) for j in (1,3,5));end=tuple(int(stops[-1][j:j+2],16) for j in (1,3,5))
    gradient=Image.new('RGBA',(side,side)); gd=ImageDraw.Draw(gradient)
    for row in range(side):
        amount=1-row/max(1,side-1)
        gd.line((0,row,side,row),fill=tuple(round(a+(b-a)*amount) for a,b in zip(start,end))+(255,))
    image.paste(gradient,(0,0),mask)
    return image.resize((size,size),Image.Resampling.LANCZOS)

shutil.copyfile(SOURCE,ASSETS/'logo.svg')
for size in (192,512):icon(size).save(ASSETS/f'icon-{size}.png')
icon(256).save(ASSETS/'icon.ico',sizes=[(16,16),(24,24),(32,32),(48,48),(64,64),(128,128),(256,256)])
for density,size in {'mdpi':48,'hdpi':72,'xhdpi':96,'xxhdpi':144,'xxxhdpi':192}.items():
    folder=ROOT/'android/app/src/main/res'/f'mipmap-{density}';folder.mkdir(parents=True,exist_ok=True)
    icon(size).save(folder/'ic_launcher.png')
icon(1024).save(ROOT/'branding/store-icon.png')
icon(512,False).save(ROOT/'branding/logo-transparent.png')
print('Hayya branding rebuilt from branding/logo.svg (web, Windows ICO, Android mipmaps, store).')
