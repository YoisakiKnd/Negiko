use crate::{Color, term};

type Rgb = [u8; 3];
pub const FG: Rgb = [0xDC, 0xE3, 0xED];
pub const BG: Rgb = [0x17, 0x1B, 0x22];
pub const CURSOR_COLOR: Rgb = [0xB7, 0xD8, 0xFF];
pub const SELECTION_BG: Rgb = [0x30, 0x4B, 0x67];
#[cfg(feature = "gpu")]
pub const SELECTION_FG: Rgb = [0xF7, 0xF9, 0xFC];
pub const ANSI: [Rgb; 16] = [
    [0x10, 0x13, 0x18],
    [0xF4, 0x77, 0x83],
    [0x79, 0xCE, 0x9A],
    [0xE5, 0xBD, 0x74],
    [0x82, 0xAE, 0xFA],
    [0xCB, 0x9D, 0xEA],
    [0x66, 0xC9, 0xCD],
    [0xDC, 0xE3, 0xED],
    [0x81, 0x8D, 0x9E],
    [0xFF, 0xA4, 0xA8],
    [0x9A, 0xE5, 0xB5],
    [0xF5, 0xD6, 0x9B],
    [0xA3, 0xC6, 0xFF],
    [0xDF, 0xBA, 0xFF],
    [0x93, 0xE4, 0xE6],
    [0xF7, 0xF9, 0xFC],
];

/// Runtime sRGBA colors. Cells keep their original ANSI indices across swaps.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct TerminalPalette {
    pub bg: [u8; 4],
    pub fg: [u8; 4],
    pub cursor: [u8; 4],
    pub selection: [u8; 4],
    pub ansi: [[u8; 4]; 16],
}

fn opaque([r, g, b]: Rgb) -> [u8; 4] {
    [r, g, b, 255]
}
impl Default for TerminalPalette {
    fn default() -> Self {
        Self::congminal_dark()
    }
}
impl TerminalPalette {
    pub fn congminal_dark() -> Self {
        Self {
            bg: opaque(BG),
            fg: opaque(FG),
            cursor: opaque(CURSOR_COLOR),
            selection: opaque(SELECTION_BG),
            ansi: ANSI.map(opaque),
        }
    }
    fn preset(colors: [u32; 20]) -> Self {
        let colors = colors.map(|c| {
            let [_, r, g, b] = c.to_be_bytes();
            [r, g, b, 255]
        });
        Self {
            bg: colors[0],
            fg: colors[1],
            cursor: colors[2],
            selection: colors[3],
            ansi: std::array::from_fn(|i| colors[i + 4]),
        }
    }
    pub fn negiko_obsidian() -> Self {
        Self::preset([
            0x10131a, 0xd9e3f0, 0xa7efc2, 0x304b49, 0x161b24, 0xf7768e, 0x74deb2, 0xebc173,
            0x82aeff, 0xc099ff, 0x69d5e6, 0xc7d2e1, 0x64748b, 0xff99ad, 0xa1f6cd, 0xffdf98,
            0xa6caff, 0xd6baff, 0xa0edf5, 0xf2f6fc,
        ])
    }
    pub fn catppuccin_mocha() -> Self {
        Self::preset([
            0x1e1e2e, 0xcdd6f4, 0xf5e0dc, 0x45475a, 0x45475a, 0xf38ba8, 0xa6e3a1, 0xf9e2af,
            0x89b4fa, 0xf5c2e7, 0x94e2d5, 0xbac2de, 0x585b70, 0xf38ba8, 0xa6e3a1, 0xf9e2af,
            0x89b4fa, 0xf5c2e7, 0x94e2d5, 0xa6adc8,
        ])
    }
    pub fn catppuccin_latte() -> Self {
        Self::preset([
            0xeff1f5, 0x4c4f69, 0xdc8a78, 0xccd0da, 0x5c5f77, 0xd20f39, 0x40a02b, 0xdf8e1d,
            0x1e66f5, 0xea76cb, 0x179299, 0xacb0be, 0x6c6f85, 0xd20f39, 0x40a02b, 0xdf8e1d,
            0x1e66f5, 0xea76cb, 0x179299, 0xbcc0cc,
        ])
    }
    pub fn tokyo_night() -> Self {
        Self::preset([
            0x1a1b26, 0xc0caf5, 0xc0caf5, 0x33467c, 0x15161e, 0xf7768e, 0x9ece6a, 0xe0af68,
            0x7aa2f7, 0xbb9af7, 0x7dcfff, 0xa9b1d6, 0x414868, 0xf7768e, 0x9ece6a, 0xe0af68,
            0x7aa2f7, 0xbb9af7, 0x7dcfff, 0xc0caf5,
        ])
    }
    pub fn rose_pine() -> Self {
        Self::preset([
            0x191724, 0xe0def4, 0x524f67, 0x403d52, 0x26233a, 0xeb6f92, 0x31748f, 0xf6c177,
            0x9ccfd8, 0xc4a7e7, 0xebbcba, 0xe0def4, 0x6e6a86, 0xeb6f92, 0x31748f, 0xf6c177,
            0x9ccfd8, 0xc4a7e7, 0xebbcba, 0xe0def4,
        ])
    }
    pub fn nord() -> Self {
        Self::preset([
            0x2e3440, 0xd8dee9, 0xd8dee9, 0x434c5e, 0x3b4252, 0xbf616a, 0xa3be8c, 0xebcb8b,
            0x81a1c1, 0xb48ead, 0x88c0d0, 0xe5e9f0, 0x4c566a, 0xbf616a, 0xa3be8c, 0xebcb8b,
            0x81a1c1, 0xb48ead, 0x8fbcbb, 0xeceff4,
        ])
    }
    pub fn gruvbox_dark() -> Self {
        Self::preset([
            0x282828, 0xebdbb2, 0xebdbb2, 0x504945, 0x282828, 0xcc241d, 0x98971a, 0xd79921,
            0x458588, 0xb16286, 0x689d6a, 0xa89984, 0x928374, 0xfb4934, 0xb8bb26, 0xfabd2f,
            0x83a598, 0xd3869b, 0x8ec07c, 0xebdbb2,
        ])
    }
    pub fn github_dark() -> Self {
        Self::preset([
            0x0d1117, 0xe6edf3, 0x58a6ff, 0x264f78, 0x484f58, 0xff7b72, 0x3fb950, 0xd29922,
            0x58a6ff, 0xbc8cff, 0x39c5cf, 0xb1bac4, 0x6e7681, 0xffa198, 0x56d364, 0xe3b341,
            0x79c0ff, 0xd2a8ff, 0x56d4dd, 0xf0f6fc,
        ])
    }
    pub fn solarized_light() -> Self {
        Self::preset([
            0xfdf6e3, 0x657b83, 0x586e75, 0xeee8d5, 0x073642, 0xdc322f, 0x859900, 0xb58900,
            0x268bd2, 0xd33682, 0x2aa198, 0xeee8d5, 0x002b36, 0xcb4b16, 0x586e75, 0x657b83,
            0x839496, 0x6c71c4, 0x93a1a1, 0xfdf6e3,
        ])
    }

    pub fn resolve(&self, color: Color, default: [u8; 4]) -> [u8; 4] {
        match color {
            Color::Default => default,
            Color::Rgb(r, g, b) => [r, g, b, 255],
            Color::Idx(i) => match i {
                0..=15 => self.ansi[i as usize],
                16..=231 => {
                    let n = i - 16;
                    opaque(
                        [n / 36, n / 6 % 6, n % 6].map(|v| [0, 95, 135, 175, 215, 255][v as usize]),
                    )
                }
                _ => opaque([8 + (i - 232) * 10; 3]),
            },
        }
    }
    pub(crate) fn vt(&self) -> term::Palette {
        let pack = |[r, g, b, _]: [u8; 4]| u32::from_be_bytes([0, r, g, b]);
        term::Palette {
            foreground: pack(self.fg),
            background: pack(self.bg),
            cursor: pack(self.cursor),
            palette: std::array::from_fn(|i| pack(self.resolve(Color::Idx(i as u8), self.fg))),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ScreenState;
    #[test]
    fn runtime_palettes_recolor_existing_cells() {
        let mut screen = ScreenState::new(3, 10).unwrap();
        screen.process(b"\x1b[31mA");
        let mut presets = [
            TerminalPalette::congminal_dark(),
            TerminalPalette::negiko_obsidian(),
            TerminalPalette::catppuccin_mocha(),
            TerminalPalette::catppuccin_latte(),
            TerminalPalette::tokyo_night(),
            TerminalPalette::rose_pine(),
            TerminalPalette::nord(),
            TerminalPalette::gruvbox_dark(),
            TerminalPalette::github_dark(),
            TerminalPalette::solarized_light(),
        ];
        assert_eq!(screen.palette(), &presets[0]);
        presets[0].ansi[1] = [1, 2, 3, 4];
        for p in presets {
            screen.clear_dirty();
            screen.set_palette(p);
            assert_ne!(p.bg, p.fg);
            assert_eq!(screen.dirty_rows().len(), 3);
            let fg = screen.cell(0, 0).unwrap().fgcolor();
            assert_eq!(screen.palette().resolve(fg, p.fg), p.ansi[1]);
            assert_eq!(p.resolve(Color::Idx(196), p.fg), [255, 0, 0, 255]);
        }
        screen.clear();
        assert_eq!(screen.palette(), &TerminalPalette::solarized_light());
    }
}
