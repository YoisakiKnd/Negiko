// The bitmap is MSB-first. Keep 8 pixels per texel so the entire BMP
// fits within the minimum WebGL2 texture size without paging or evictions.
@group(0) @binding(0) var atlas: texture_2d<f32>;
struct Vertex {
    @builtin(position) position: vec4f,
    @location(0) color: vec4f,
    @location(1) pixel: vec2f,
    @location(2) @interpolate(flat) glyph: vec2u,
};
@vertex fn vs(@builtin(vertex_index) index: u32, @location(0) rect: vec4f,
    @location(1) color: vec4f, @location(2) glyph: vec2u) -> Vertex {
    let corner = vec2f(f32(index & 1u), f32(index >> 1u));
    var out: Vertex;
    out.position = vec4f(rect.xy + corner * rect.zw, 0.0, 1.0);
    out.color = color;
    out.pixel = corner * vec2f(select(8.,16.,(glyph.y & 1u)!=0u),16.);
    out.glyph = glyph;
    return out;
}
fn ink(code: u32, p: vec2i) -> bool {
    if p.x < 0 || p.x >= 16 { return false; }
    let base = vec2i(i32(code % 512u) * 2, i32(code / 512u) * 16);
    let packed = u32(round(textureLoad(atlas, base + vec2i(p.x / 8, p.y), 0).r * 255.));
    return (packed & (128u >> u32(p.x % 8))) != 0u;
}
@fragment fn fs(in: Vertex) -> @location(0) vec4f {
    if in.glyph.x != 0u {
        var p = vec2i(floor(in.pixel));
        if (in.glyph.y & 4u) != 0u { p.x -= (8 - p.y)/4; }
        let bold = (in.glyph.y & 2u) != 0u;
        if !ink(in.glyph.x,p) && !(bold && ink(in.glyph.x,p-vec2i(1,0))) { discard; }
    }
    return in.color;
}
