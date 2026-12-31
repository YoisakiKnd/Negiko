// Textured quad shader for Kitty inline graphics placements.
// Compatible with WebGL2, Metal, Vulkan, and DX12 (no storage buffers or compute shaders).
@group(0) @binding(0) var img_tex: texture_2d<f32>;
@group(0) @binding(1) var img_samp: sampler;

struct Vertex {
    @builtin(position) position: vec4f,
    @location(0) uv: vec2f,
};

@vertex fn vs(
    @builtin(vertex_index) index: u32,
    @location(0) dst_rect: vec4f,
    @location(1) uv_rect: vec4f,
) -> Vertex {
    let corner = vec2f(f32(index & 1u), f32(index >> 1u));
    var out: Vertex;
    out.position = vec4f(dst_rect.xy + corner * dst_rect.zw, 0.0, 1.0);
    out.uv = uv_rect.xy + corner * uv_rect.zw;
    return out;
}

@fragment fn fs(in: Vertex) -> @location(0) vec4f {
    return textureSample(img_tex, img_samp, in.uv);
}
