"""Offline regeneration: pack.py unifont.hex.gz SymbolsNerdFontMono-Regular.ttf glyphnames.json"""
import gzip
import json
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

atlas = bytearray(1024 * 2048)


def pack(code, rows):
    assert len(rows) in (16, 32)
    stride = len(rows) // 16
    for row in range(16):
        start = (code // 512 * 16 + row) * 1024 + code % 512 * 2
        atlas[start:start + stride] = rows[row * stride:(row + 1) * stride]


with gzip.open(sys.argv[1], 'rt') as source:
    for line in source:
        key, bits = line.strip().split(':')
        code = int(key, 16)
        if code <= 0xFFFF and len(bits) in (32, 64):
            pack(code, bytes.fromhex(bits))

# Add only Octicons in the Nerd Fonts private use range, never overwrite
# standard Unicode characters. Leave two pixels of leading on either side.
font = ImageFont.truetype(sys.argv[2], 64)
for name, glyph in json.loads(Path(sys.argv[3]).read_text()).items():
    if not name.startswith('oct-'):
        continue
    code = int(glyph['code'], 16)
    if not 0xE000 <= code <= 0xF8FF:
        continue
    image = Image.new('L', (128, 128))
    ImageDraw.Draw(image).text((16, 16), chr(code), font=font, fill=255)
    icon = image.crop(image.getbbox()).resize((8, 12), Image.Resampling.LANCZOS)
    pack(code, bytes(2) + icon.point(lambda x: 255 if x >= 95 else 0, mode='1').tobytes() + bytes(2))

Path(__file__).with_name('negiko-bmp.bin').write_bytes(atlas)
