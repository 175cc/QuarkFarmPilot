#!/usr/bin/env python3
"""Generate the supplied blue emblem as five Android density icons.

Requires Pillow only when regenerating PNGs. Normal build uses the retained
PNGs and the small forward-only icon_resources.py resource table generator.
The attached original stays local; its hash and generated hashes are tracked.
"""
from pathlib import Path
import hashlib
from PIL import Image, ImageDraw

BASE = Path(__file__).resolve().parent
SOURCE = BASE / 'branding' / 'user-icon-original.jpg'
SIZES = {'mdpi': 48, 'hdpi': 72, 'xhdpi': 96, 'xxhdpi': 144, 'xxxhdpi': 192}

def main():
    image = Image.open(SOURCE).convert('RGB')
    # Bound only the blue outer emblem, not the white star/equal sign inside.
    pixels = image.load()
    points = [(x,y) for y in range(image.height) for x in range(image.width)
              if pixels[x,y][2] > 100 and pixels[x,y][2] > pixels[x,y][0] * 1.7
              and pixels[x,y][2] > pixels[x,y][1] * 1.3]
    if not points:
        raise ValueError('blue emblem not found')
    left, top = min(p[0] for p in points), min(p[1] for p in points)
    right, bottom = max(p[0] for p in points)+1, max(p[1] for p in points)+1
    side = max(right-left, bottom-top)
    cx, cy = (left+right)/2, (top+bottom)/2
    box = (round(cx-side/2), round(cy-side/2), round(cx+side/2), round(cy+side/2))
    emblem = image.crop(box).convert('RGBA')
    # Alpha mask removes only the outside of the circular emblem. The white
    # foreground artwork is preserved. Small inset avoids a white JPEG fringe.
    alpha = Image.new('L', (side*4, side*4), 0)
    ImageDraw.Draw(alpha).ellipse((5,5,side*4-6,side*4-6), fill=255)
    emblem.putalpha(alpha.resize(emblem.size, Image.Resampling.LANCZOS))
    master = Image.new('RGBA', (1024,1024))
    fitted = emblem.resize((960,960), Image.Resampling.LANCZOS)
    master.alpha_composite(fitted,(32,32))
    out = BASE / 'branding' / 'icon-master.png'
    master.save(out, optimize=True)
    outputs = [SOURCE, out]
    for density,size in SIZES.items():
        path=BASE/'res'/('drawable-'+density)/'ic_launcher.png'
        path.parent.mkdir(parents=True,exist_ok=True)
        master.resize((size,size),Image.Resampling.LANCZOS).save(path,optimize=True)
        outputs.append(path)
    lines=[hashlib.sha256(p.read_bytes()).hexdigest()+'  '+p.relative_to(BASE).as_posix() for p in outputs]
    (BASE/'branding'/'SHA256SUMS.txt').write_text('\n'.join(lines)+'\n',encoding='utf-8')
    print('ICON_SOURCE',image.size,'crop',box)
    print('\n'.join(lines))

if __name__ == '__main__':
    main()
