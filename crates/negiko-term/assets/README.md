# Negiko BMP atlas

The glyphs in negiko-bmp.bin are from GNU Unifont 16.0.04, copyright
1998–2025 Roman Czyborra, Paul Hardy and the Unifont contributors.
Redistributed under the SIL Open Font License 1.1 (OFL-1.1.txt).

Source: https://unifoundry.com/pub/unifont/unifont-16.0.04/font-builds/unifont-16.0.04.hex.gz
SHA-256: f9c8c7802453f47be02677176aeac2342ee96d354fad7a26cedcce48e68e1d9f

The file is a 1024 × 2048 R8 texture of packed bitmap rows. For each BMP
codepoint c in the .hex file with 16 or 32 bytes, copy each of its 16 rows
to byte offset ((c / 512) * 16 + row) * 1024 + (c % 512) * 2 using integer
division. Each row is one or two bytes, MSB left, zero-padded on the right.
Unset bytes are zero. No font installation, filesystem or font server is needed.

Private-use Octicons come from the Nerd Fonts v3.4.0 Symbols Only mono font
(see NOTICE.txt). Regenerate with Python 3.13 and Pillow 13.0.0 using
`python pack.py unifont.hex.gz SymbolsNerdFontMono-Regular.ttf glyphnames.json`.
The two additional inputs are at https://github.com/ryanoasis/nerd-fonts/tree/v3.4.0 :

- patched-fonts/NerdFontsSymbolsOnly/SymbolsNerdFontMono-Regular.ttf
  SHA-256 f0f624d9b474bea1662cf7e862d44aebe1ae1f6c7f9cb7a0ca5d0e5ac9561c60
- glyphnames.json
  SHA-256 e2d10d23f5bff0bd6f0676e9b01d9789fcdc656de7b498a2955c27716ea4439c
