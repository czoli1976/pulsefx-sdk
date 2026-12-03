#version 300 es
precision highp float;
uniform sampler2D older;
uniform sampler2D newer;
uniform float weight;
in vec2 uv;
out vec4 outColor;
void main() {
  vec3 a = texture(older, uv).rgb;
  vec3 b = texture(newer, uv).rgb;
  outColor = vec4(mix(a, b, weight), 1.0);
}
