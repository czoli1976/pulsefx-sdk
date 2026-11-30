#version 300 es
precision highp float;
uniform sampler2D cameraTex;
uniform sampler2D maskTex;
uniform sampler2D bgTex;
uniform vec4 colour;
uniform int mode;
in vec2 uv;
out vec4 outColor;
void main() {
  vec3 cam = texture(cameraTex, uv).rgb;
  float m = texture(maskTex, uv).r;
  vec3 bg = mode == 0 ? colour.rgb : texture(bgTex, uv).rgb;
  outColor = vec4(mix(bg, cam, m), 1.0);
}
