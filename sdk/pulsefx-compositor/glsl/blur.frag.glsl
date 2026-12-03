#version 300 es
precision highp float;
uniform sampler2D source;
uniform vec2 step;
uniform float sigma;
uniform float radius;
in vec2 uv;
out vec4 outColor;
void main() {
  vec3 sum = vec3(0.0);
  float total = 0.0;
  float denom = max(2.0 * sigma * sigma, 1e-6);
  for (int i = -12; i <= 12; i++) {
    float r = float(i);
    float w = abs(r) <= radius ? exp(-(r * r) / denom) : 0.0;
    sum += w * texture(source, uv + r * step).rgb;
    total += w;
  }
  outColor = vec4(sum / max(total, 1e-6), 1.0);
}
