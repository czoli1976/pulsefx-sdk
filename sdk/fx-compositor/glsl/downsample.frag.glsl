#version 300 es

precision highp float;
precision highp int;

struct VsOut {
    vec4 position;
    vec2 uv;
};
struct Down {
    vec2 window;
    vec2 pad;
};
uniform highp sampler2D _group_0_binding_1_fs;

uniform Down_block_0Fragment { Down _group_0_binding_2_fs; };

smooth in vec2 _vs2fs_location0;
layout(location = 0) out vec4 _fs2p_location0;

void main() {
    VsOut in_ = VsOut(gl_FragCoord, _vs2fs_location0);
    vec3 sum = vec3(0.0);
    float total = 0.0;
    int y = 0;
    int x = 0;
    vec2 srcSize = vec2(uvec2(textureSize(_group_0_binding_1_fs, 0).xy));
    vec2 centre = (in_.uv * srcSize);
    vec2 _e8 = _group_0_binding_2_fs.window;
    vec2 start = (centre - (_e8 * 0.5));
    bool loop_init = true;
    while(true) {
        if (!loop_init) {
            int _e69 = y;
            y = (_e69 + 1);
        }
        loop_init = false;
        int _e19 = y;
        if ((_e19 < 16)) {
        } else {
            break;
        }
        {
            int _e22 = y;
            float _e29 = _group_0_binding_2_fs.window.y;
            if (((float(_e22) + 0.5) >= _e29)) {
                continue;
            }
            x = 0;
            bool loop_init_1 = true;
            while(true) {
                if (!loop_init_1) {
                    int _e66 = x;
                    x = (_e66 + 1);
                }
                loop_init_1 = false;
                int _e33 = x;
                if ((_e33 < 16)) {
                } else {
                    break;
                }
                {
                    int _e36 = x;
                    float _e43 = _group_0_binding_2_fs.window.x;
                    if (((float(_e36) + 0.5) >= _e43)) {
                        continue;
                    }
                    int _e45 = x;
                    int _e47 = y;
                    vec2 p = (((start + vec2(float(_e45), float(_e47))) + vec2(0.5)) / srcSize);
                    vec4 _e58 = textureLod(_group_0_binding_1_fs, vec2(p), 0.0);
                    vec3 _e60 = sum;
                    sum = (_e60 + _e58.xyz);
                    float _e63 = total;
                    total = (_e63 + 1.0);
                }
            }
        }
    }
    vec3 _e71 = sum;
    float _e72 = total;
    _fs2p_location0 = vec4((_e71 / vec3(max(_e72, 1e-6))), 1.0);
    return;
}

