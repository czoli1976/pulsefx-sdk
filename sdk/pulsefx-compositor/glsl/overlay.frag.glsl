#version 300 es

precision highp float;
precision highp int;

struct VsOut {
    vec4 position;
    vec2 uv;
};
struct Over {
    uint blend;
    uint pad0_;
    uint pad1_;
    uint pad2_;
};
uniform highp sampler2D _group_0_binding_1_fs;

uniform highp sampler2D _group_0_binding_2_fs;

uniform Over_block_0Fragment { Over _group_0_binding_3_fs; };

smooth in vec2 _vs2fs_location0;
layout(location = 0) out vec4 _fs2p_location0;

float softlight(float a, float b) {
    if ((b <= 0.5)) {
        return (a - (((1.0 - (2.0 * b)) * a) * (1.0 - a)));
    }
    float d = ((a <= 0.25) ? (((((16.0 * a) - 12.0) * a) + 4.0) * a) : sqrt(a));
    return (a + (((2.0 * b) - 1.0) * (d - a)));
}

void main() {
    VsOut in_ = VsOut(gl_FragCoord, _vs2fs_location0);
    vec3 rgb = vec3(0.0);
    vec4 _e5 = textureLod(_group_0_binding_1_fs, vec2(in_.uv), 0.0);
    vec3 base = _e5.xyz;
    vec4 o = textureLod(_group_0_binding_2_fs, vec2(in_.uv), 0.0);
    float a_1 = o.w;
    rgb = mix(base, o.xyz, a_1);
    uint _e18 = _group_0_binding_3_fs.blend;
    if ((_e18 == 1u)) {
        rgb = (base * mix(vec3(1.0), o.xyz, a_1));
    }
    uint _e28 = _group_0_binding_3_fs.blend;
    if ((_e28 == 2u)) {
        float _e33 = softlight(base.x, o.x);
        float _e36 = softlight(base.y, o.y);
        float _e39 = softlight(base.z, o.z);
        vec3 s = vec3(_e33, _e36, _e39);
        rgb = mix(base, s, a_1);
    }
    vec3 _e42 = rgb;
    _fs2p_location0 = vec4(_e42, 1.0);
    return;
}

