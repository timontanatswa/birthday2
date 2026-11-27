// Programmer's flowers — WebGL2 3D Lotus & Golden Vine Arch
// Self-contained procedural geometry, custom GLSL shaders, and multi-pass bloom.

(() => {
  const canvas = document.getElementById('scene');
  if (!canvas) return;

  const gl = canvas.getContext('webgl2', {
    alpha: false,
    antialias: true,
    powerPreference: 'high-performance',
  });
  if (!gl) return;

  // ---------- Utilities & Math ----------
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const lerp = (a, b, t) => a + (b - a) * t;
  const smoothstep = (e0, e1, x) => {
    const t = clamp((x - e0) / (e1 - e0), 0, 1);
    return t * t * (3 - 2 * t);
  };
  const easeOutCubic = (t) => 1 - Math.pow(1 - clamp(t, 0, 1), 3);
  const easeInOutCubic = (t) => {
    const x = clamp(t, 0, 1);
    return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
  };

  function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function mat4Perspective(fovY, aspect, near, far) {
    const f = 1 / Math.tan(fovY * 0.5);
    const nf = 1 / (near - far);
    return new Float32Array([
      f / aspect, 0, 0, 0,
      0, f, 0, 0,
      0, 0, (far + near) * nf, -1,
      0, 0, 2 * far * near * nf, 0,
    ]);
  }

  function mat4LookAt(eye, target, up) {
    let zx = eye[0] - target[0];
    let zy = eye[1] - target[1];
    let zz = eye[2] - target[2];
    let len = Math.hypot(zx, zy, zz) || 1;
    zx /= len; zy /= len; zz /= len;

    let xx = up[1] * zz - up[2] * zy;
    let xy = up[2] * zx - up[0] * zz;
    let xz = up[0] * zy - up[1] * zx;
    len = Math.hypot(xx, xy, xz) || 1;
    xx /= len; xy /= len; xz /= len;

    const yx = zy * xz - zz * xy;
    const yy = zz * xx - zx * xz;
    const yz = zx * xy - zy * xx;

    return new Float32Array([
      xx, yx, zx, 0,
      xy, yy, zy, 0,
      xz, yz, zz, 0,
      -(xx * eye[0] + xy * eye[1] + xz * eye[2]),
      -(yx * eye[0] + yy * eye[1] + yz * eye[2]),
      -(zx * eye[0] + zy * eye[1] + zz * eye[2]),
      1,
    ]);
  }

  function compileShader(type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      console.error(gl.getShaderInfoLog(s), src);
      gl.deleteShader(s);
      return null;
    }
    return s;
  }

  function createProgram(vsSrc, fsSrc) {
    const vs = compileShader(gl.VERTEX_SHADER, vsSrc);
    const fs = compileShader(gl.FRAGMENT_SHADER, fsSrc);
    const p = gl.createProgram();
    gl.attachShader(p, vs);
    gl.attachShader(p, fs);
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      console.error(gl.getProgramInfoLog(p));
      return null;
    }
    return p;
  }

  // ---------- Shaders ----------

  // 1. Background nebula + subtle floor aura (fullscreen quad)
  const quadVS = `#version 300 es
  layout(location = 0) in vec2 aPos;
  out vec2 vUv;
  void main() {
    vUv = aPos * 0.5 + 0.5;
    gl_Position = vec4(aPos, 0.0, 1.0);
  }`;

  const bgFS = `#version 300 es
  precision highp float;
  in vec2 vUv;
  uniform float uLotusGlow;
  uniform float uVineGlow;
  uniform float uFade;
  uniform float uAspect;
  out vec4 fragColor;

  void main() {
    vec2 p = vUv - vec2(0.5, 0.24);
    p.x *= uAspect;
    float dCenter = length(p);

    // Base cosmic dark gradient
    vec3 col = mix(vec3(0.012, 0.008, 0.028), vec3(0.004, 0.003, 0.010), smoothstep(0.0, 1.15, dCenter));

    // Warm golden haze while vines draw
    vec2 archP = vUv - vec2(0.5, 0.45);
    archP.x *= uAspect * 0.82;
    float archGlow = exp(-pow(length(archP) - 0.55, 2.0) * 6.5) * 0.09 * uVineGlow;
    col += vec3(0.95, 0.52, 0.16) * archGlow;

    // Rose-violet nebula behind the blooming lotus
    float nebulaOuter = exp(-dCenter * dCenter * 2.1) * 0.26 * uLotusGlow;
    float nebulaInner = exp(-dCenter * dCenter * 8.0) * 0.28 * uLotusGlow;
    col += vec3(0.42, 0.14, 0.46) * nebulaOuter;
    col += vec3(0.92, 0.44, 0.52) * nebulaInner;

    // Subtle dark vignette at edges
    float vig = smoothstep(1.38, 0.48, length((vUv - vec2(0.5, 0.45)) * vec2(1.1, 1.0)));
    col *= mix(0.28, 1.0, vig) * uFade;

    fragColor = vec4(col, 1.0);
  }`;

  // 2. 3D Vine Ribbon Shader
  const vineVS = `#version 300 es
  layout(location = 0) in vec3 aPos;
  layout(location = 1) in vec3 aTangent;
  layout(location = 2) in float aSide;
  layout(location = 3) in float aAcross;
  layout(location = 4) in float aAlong;
  layout(location = 5) in float aWidth;
  layout(location = 6) in float aGrowStart;
  layout(location = 7) in float aGrowEnd;
  layout(location = 8) in float aKind;

  uniform mat4 uView;
  uniform mat4 uProj;

  out float vAcross;
  out float vAlong;
  out float vGrowStart;
  out float vGrowEnd;
  out float vKind;
  out float vDepth;

  void main() {
    vec4 vPos = uView * vec4(aPos, 1.0);
    vec3 vTan = (uView * vec4(aTangent, 0.0)).xyz;
    vec2 screenTan = vTan.xy;
    float len = length(screenTan);
    vec2 perp = len > 1e-5 ? vec2(-screenTan.y, screenTan.x) / len : vec2(1.0, 0.0);

    // Camera-facing ribbon expansion in view space
    vPos.xy += perp * aSide * aWidth;

    vAcross = aAcross;
    vAlong = aAlong;
    vGrowStart = aGrowStart;
    vGrowEnd = aGrowEnd;
    vKind = aKind;
    vDepth = clamp((-vPos.z - 2.4) / 1.4, 0.0, 1.0);

    gl_Position = uProj * vPos;
  }`;

  const vineFS = `#version 300 es
  precision highp float;
  in float vAcross;
  in float vAlong;
  in float vGrowStart;
  in float vGrowEnd;
  in float vKind;
  in float vDepth;

  uniform float uProgress;
  uniform float uBrightness;
  uniform float uTime;
  out vec4 fragColor;

  void main() {
    float segSpan = max(0.001, vGrowEnd - vGrowStart);
    float localProg = clamp((uProgress - vGrowStart) / segSpan, 0.0, 1.0);
    if (localProg <= 0.001 || vAlong > localProg + 0.015) discard;

    // Smooth tip fade as the strand grows
    float startMask = smoothstep(0.0, 0.04, localProg);
    float tipMask = smoothstep(localProg + 0.01, localProg - 0.025, vAlong) * startMask;
    float headFlare = exp(-pow((vAlong - localProg) * 28.0, 2.0)) * smoothstep(0.0, 0.06, localProg) * (1.0 - smoothstep(0.95, 1.0, localProg));

    float d2 = vAcross * vAcross;
    float core = exp(-d2 * 13.0);
    float mid = exp(-d2 * 4.2);
    float halo = exp(-d2 * 1.45);

    // Gentle shimmer along strands
    float shimmer = 0.88 + 0.12 * sin(vAlong * 24.0 - uTime * 2.2 + vGrowStart * 17.0);

    vec3 warmAmber = vec3(1.0, 0.48, 0.12);
    vec3 gold = vec3(1.0, 0.78, 0.36);
    vec3 cream = vec3(1.0, 0.96, 0.84);

    vec3 col = warmAmber * halo * 0.55 + gold * mid * 0.85 + cream * core * 1.15;
    col += vec3(1.0, 0.97, 0.88) * headFlare * halo * 1.4;

    // Leaf buds slightly warmer/softer
    if (vKind > 0.5) {
      col *= 0.92;
    }

    float depthDim = mix(1.0, 0.62, vDepth);
    float alpha = (halo * 0.65 + core * 0.65) * tipMask * uBrightness * shimmer * depthDim;

    fragColor = vec4(col * alpha, alpha);
  }`;

  // 3. 3D Curved Lotus Petal Shader
  const petalVS = `#version 300 es
  layout(location = 0) in vec2 aUv; // u in [-1, 1], v in [0, 1]

  uniform mat4 uView;
  uniform mat4 uProj;
  uniform float uYaw;
  uniform float uTilt;
  uniform float uLength;
  uniform float uWidth;
  uniform float uCup;
  uniform float uRecurve;
  uniform float uScale;
  uniform float uTime;
  uniform float uPhase;
  uniform vec3 uBasePos;

  out vec2 vUv;
  out vec3 vNormalView;
  out vec3 vPosView;

  float halfWidth(float v) {
    // Classic lotus silhouette: snug base, lush belly around v=0.45, tapered pointed tip
    float s = pow(clamp(v, 0.0, 1.0), 0.68);
    return sin(s * 3.14159265) * (0.94 + 0.08 * sin(v * 3.14159265));
  }

  vec3 evalPetal(vec2 uv) {
    float u = uv.x;
    float v = uv.y;
    float hw = halfWidth(v) * (uWidth * 0.5);
    float lx = u * hw;
    float ly = v * uLength;

    // Transverse cupping + longitudinal spoon curvature + optional tip recurve
    float midBulge = uCup * (1.0 - u * u) * sin(v * 3.14159265);
    float longCurve = -uCup * 0.62 * v * v + uRecurve * pow(v, 3.6);
    float lz = midBulge + longCurve;

    // Gentle organic flutter
    float wave = 0.008 * sin(uTime * 1.6 + uPhase + v * 3.2) * v;
    lz += wave;

    // Scale from base
    lx *= uScale;
    ly *= uScale;
    lz *= uScale;

    // Tilt outward from +Y toward +Z
    float ct = cos(uTilt);
    float st = sin(uTilt);
    float ty = ly * ct - lz * st;
    float tz = ly * st + lz * ct;
    float tx = lx;

    // Yaw around Y axis
    float cy = cos(uYaw);
    float sy = sin(uYaw);
    vec3 p;
    p.x = tx * cy + tz * sy;
    p.y = ty;
    p.z = -tx * sy + tz * cy;
    return uBasePos + p;
  }

  void main() {
    vUv = aUv;
    vec3 p = evalPetal(aUv);
    float eps = 0.015;
    vec2 safeUv = vec2(aUv.x, clamp(aUv.y, 0.03, 0.97));
    vec3 pu = evalPetal(vec2(clamp(safeUv.x + eps, -1.0, 1.0), safeUv.y)) - evalPetal(vec2(clamp(safeUv.x - eps, -1.0, 1.0), safeUv.y));
    vec3 pv = evalPetal(vec2(safeUv.x, clamp(safeUv.y + eps, 0.0, 1.0))) - evalPetal(vec2(safeUv.x, clamp(safeUv.y - eps, 0.0, 1.0)));
    vec3 cr = cross(pu, pv);
    vec3 nWorld = dot(cr, cr) > 1e-10 ? normalize(cr) : vec3(0.0, 0.0, 1.0);

    vec4 vp = uView * vec4(p, 1.0);
    vPosView = vp.xyz;
    vNormalView = normalize((uView * vec4(nWorld, 0.0)).xyz);
    gl_Position = uProj * vp;
  }`;

  const petalFS = `#version 300 es
  precision highp float;
  in vec2 vUv;
  in vec3 vNormalView;
  in vec3 vPosView;

  uniform float uOpacity;
  uniform float uRingIdx; // 0 = outer, 4 = inner
  uniform float uGlowBoost;
  out vec4 fragColor;

  void main() {
    float u = vUv.x;
    float v = vUv.y;
    float au = abs(u);

    vec3 V = normalize(-vPosView);
    vec3 N = normalize(vNormalView);
    // Double-sided Fresnel for silky translucent petals
    float ndotv = abs(dot(N, V));
    float fresnel = pow(1.0 - clamp(ndotv, 0.0, 1.0), 2.1);

    // Rich iridescent lotus palette: warm golden-peach base -> rose pink -> orchid -> icy lavender-white tip
    vec3 cBase = vec3(1.00, 0.89, 0.68);
    vec3 cPeach = vec3(1.00, 0.66, 0.64);
    vec3 cRose = vec3(0.98, 0.48, 0.72);
    vec3 cOrchid = vec3(0.76, 0.50, 0.94);
    vec3 cTip = vec3(0.80, 0.88, 1.00);

    // Inner rings stay warmer/peachier; outer rings shift more toward lavender-pink-blue at tips
    float outerShift = 1.0 - uRingIdx * 0.17;
    vec3 body = mix(cBase, cPeach, smoothstep(0.0, 0.25, v));
    body = mix(body, cRose, smoothstep(0.18, 0.55, v));
    body = mix(body, cOrchid, smoothstep(0.48, 0.84, v) * (0.55 + 0.45 * outerShift));
    body = mix(body, cTip, smoothstep(0.76, 1.0, v) * (0.45 + 0.55 * outerShift));

    // Delicate longitudinal petal veins fanning along v
    float veinCoord = u * (15.5 + 3.0 * sin(v * 2.2));
    float veins = pow(max(0.0, cos(veinCoord * 3.14159265 * 0.5)), 16.0);
    float veinMask = smoothstep(0.05, 0.28, v) * smoothstep(0.98, 0.72, v) * (1.0 - smoothstep(0.72, 1.0, au));
    float midrib = exp(-u * u * 55.0) * smoothstep(0.02, 0.2, v) * smoothstep(1.0, 0.55, v);

    // Luminous rim border along edges & pointed tip
    float sideEdge = smoothstep(0.74, 0.995, au);
    float tipEdge = smoothstep(0.84, 1.0, v);
    float border = max(sideEdge, tipEdge);

    // Bright pinpoint star/orb highlight at the tip
    float tipGlow = exp(-pow((1.0 - v) * 20.0, 2.0) - pow(u * 4.5, 2.0));

    // Warm internal scattering near the base heart
    float heartScatter = exp(-v * 4.6) * (0.5 + 0.5 * uRingIdx * 0.25);

    vec3 rimCol = mix(vec3(1.0, 0.76, 0.92), vec3(0.95, 0.97, 1.0), v);
    vec3 emissive = vec3(0.0);
    emissive += body * (0.28 + 0.45 * heartScatter) * uGlowBoost;
    emissive += mix(cRose, vec3(1.0, 0.88, 0.96), 0.55) * veins * veinMask * 0.42;
    emissive += vec3(1.0, 0.90, 0.82) * midrib * 0.30;
    emissive += rimCol * (border * 0.62 + fresnel * 0.34);
    emissive += vec3(1.0, 0.88, 0.65) * tipGlow * 1.15;

    // Premultiplied translucent alpha: back petals show softly through front petals
    float alpha = clamp((0.30 + 0.22 * (1.0 - v * 0.5) + border * 0.36 + fresnel * 0.16) * uOpacity, 0.0, 1.0);
    vec3 outRgb = (body * 0.42 * alpha + emissive * uOpacity);

    fragColor = vec4(outRgb, alpha);
  }`;

  // 4. 3D Particles, Sparkles & Stamens Shader
  const pointVS = `#version 300 es
  layout(location = 0) in vec3 aPos;
  layout(location = 1) in vec3 aColor;
  layout(location = 2) in float aSize;
  layout(location = 3) in float aPhase;
  layout(location = 4) in float aAppear;
  layout(location = 5) in float aKind; // 0 = bokeh/mote, 1 = 4-pt star sparkle, 2 = lotus mote

  uniform mat4 uView;
  uniform mat4 uProj;
  uniform float uTime;
  uniform float uViewportH;
  uniform float uVineProg;
  uniform float uLotusProg;
  uniform float uFade;

  out vec3 vColor;
  out float vAlpha;
  out float vKind;
  out float vTwinkle;

  void main() {
    // Gentle drift
    vec3 p = aPos;
    float t = uTime;
    if (aKind < 1.5) {
      p.y += mod(t * 0.045 + aPhase, 0.26) - 0.13;
      p.x += sin(t * 0.9 + aPhase * 6.2831) * 0.025;
      p.z += cos(t * 0.7 + aPhase * 6.2831) * 0.025;
    } else {
      p.y += mod(t * 0.065 + aPhase, 0.34) - 0.10;
      p.x += sin(t * 1.1 + aPhase * 9.0) * 0.035;
    }

    vec4 vp = uView * vec4(p, 1.0);
    gl_Position = uProj * vp;

    float distScale = 2.8 / max(0.5, -vp.z);
    float twinkle = 0.45 + 0.55 * sin(t * (2.6 + fract(aPhase * 7.3) * 2.4) + aPhase * 25.0);

    float vis = 0.0;
    if (aKind < 1.5) {
      vis = smoothstep(aAppear - 0.05, aAppear + 0.08, uVineProg);
    } else {
      vis = smoothstep(aAppear, aAppear + 0.25, uLotusProg);
    }

    gl_PointSize = clamp(aSize * distScale * (uViewportH / 400.0) * (0.8 + 0.35 * twinkle), 1.5, 42.0);
    vColor = aColor;
    vAlpha = vis * twinkle * uFade;
    vKind = aKind;
    vTwinkle = twinkle;
  }`;

  const pointFS = `#version 300 es
  precision highp float;
  in vec3 vColor;
  in float vAlpha;
  in float vKind;
  in float vTwinkle;
  out vec4 fragColor;

  void main() {
    vec2 uv = gl_PointCoord * 2.0 - 1.0;
    float r = length(uv);
    if (r > 1.0) discard;

    float intensity = 0.0;
    if (vKind > 0.5 && vKind < 1.5) {
      // Crisp 4-point star sparkle + soft core
      float core = exp(-r * r * 14.0);
      float rays = exp(-abs(uv.x) * 16.0) * exp(-abs(uv.y) * 2.8)
                 + exp(-abs(uv.y) * 16.0) * exp(-abs(uv.x) * 2.8);
      intensity = core + rays * 0.75 * vTwinkle;
    } else {
      // Soft bokeh / warm dust orb
      float soft = exp(-r * r * 4.8);
      float ring = smoothstep(0.45, 0.72, r) * smoothstep(1.0, 0.72, r) * 0.22;
      intensity = soft + ring;
    }

    float a = intensity * vAlpha;
    fragColor = vec4(vColor * a, a);
  }`;

  // 5. Post-process Bloom Shaders (Bright extract, Gaussian blur, Final composite)
  const brightFS = `#version 300 es
  precision highp float;
  in vec2 vUv;
  uniform sampler2D uScene;
  out vec4 fragColor;
  void main() {
    vec3 c = texture(uScene, vUv).rgb;
    float luma = dot(c, vec3(0.299, 0.587, 0.114));
    float w = smoothstep(0.18, 0.78, luma);
    fragColor = vec4(c * w, 1.0);
  }`;

  const blurFS = `#version 300 es
  precision highp float;
  in vec2 vUv;
  uniform sampler2D uTex;
  uniform vec2 uDir;
  out vec4 fragColor;
  void main() {
    vec4 sum = texture(uTex, vUv) * 0.227027;
    sum += texture(uTex, vUv + uDir * 1.384615) * 0.316216;
    sum += texture(uTex, vUv - uDir * 1.384615) * 0.316216;
    sum += texture(uTex, vUv + uDir * 3.230769) * 0.070270;
    sum += texture(uTex, vUv - uDir * 3.230769) * 0.070270;
    fragColor = sum;
  }`;

  const compositeFS = `#version 300 es
  precision highp float;
  in vec2 vUv;
  uniform sampler2D uScene;
  uniform sampler2D uBloomTight;
  uniform sampler2D uBloomWide;
  out vec4 fragColor;
  void main() {
    vec3 base = texture(uScene, vUv).rgb;
    vec3 b1 = texture(uBloomTight, vUv).rgb;
    vec3 b2 = texture(uBloomWide, vUv).rgb;
    vec3 col = base + b1 * 0.85 + b2 * 0.68;
    // Gentle Filmic rolloff to prevent harsh clipping on bright center overlaps
    col = col / (1.0 + col * 0.22);
    col = pow(max(col, 0.0), vec3(0.96));
    fragColor = vec4(col, 1.0);
  }`;

  // ---------- Programs ----------
  const bgProg = createProgram(quadVS, bgFS);
  const vineProg = createProgram(vineVS, vineFS);
  const petalProg = createProgram(petalVS, petalFS);
  const pointProg = createProgram(pointVS, pointFS);
  const brightProg = createProgram(quadVS, brightFS);
  const blurProg = createProgram(quadVS, blurFS);
  const compProg = createProgram(quadVS, compositeFS);

  // ---------- Fullscreen Quad VAO ----------
  const quadVAO = gl.createVertexArray();
  gl.bindVertexArray(quadVAO);
  const quadVBO = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quadVBO);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  // ---------- Lotus Petal Grid Mesh (14 x 20) ----------
  const petalU = 14;
  const petalV = 20;
  const petalVerts = [];
  const petalIndices = [];
  for (let iv = 0; iv <= petalV; iv++) {
    const v = iv / petalV;
    for (let iu = 0; iu <= petalU; iu++) {
      const u = (iu / petalU) * 2 - 1;
      petalVerts.push(u, v);
    }
  }
  const rowStride = petalU + 1;
  for (let iv = 0; iv < petalV; iv++) {
    for (let iu = 0; iu < petalU; iu++) {
      const a = iv * rowStride + iu;
      const b = a + 1;
      const c = a + rowStride;
      const d = c + 1;
      petalIndices.push(a, b, c, b, d, c);
    }
  }
  const petalVAO = gl.createVertexArray();
  gl.bindVertexArray(petalVAO);
  const petalVBO = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, petalVBO);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(petalVerts), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const petalIBO = gl.createBuffer();
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, petalIBO);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(petalIndices), gl.STATIC_DRAW);
  const petalIndexCount = petalIndices.length;

  // ---------- Procedural Vine Arch + Stem + Stamens Geometry ----------
  const vineData = []; // 9 floats per vertex: pos(3), tan(3), side(1), across(1), along(1), width(1), growStart(1), growEnd(1), kind(1) -> wait 12 floats!
  const vineIndices = [];
  let vineVertexCount = 0;

  function addRibbonCurve(pts, widths, growStart, growEnd, kind) {
    if (pts.length < 2) return;
    const baseIdx = vineVertexCount;
    const n = pts.length;
    for (let i = 0; i < n; i++) {
      const p = pts[i];
      const pPrev = pts[Math.max(0, i - 1)];
      const pNext = pts[Math.min(n - 1, i + 1)];
      let tx = pNext[0] - pPrev[0];
      let ty = pNext[1] - pPrev[1];
      let tz = pNext[2] - pPrev[2];
      const tLen = Math.hypot(tx, ty, tz) || 1;
      tx /= tLen; ty /= tLen; tz /= tLen;

      const along = i / (n - 1);
      const w = widths[i];

      // Left edge (-1) and right edge (+1)
      vineData.push(p[0], p[1], p[2], tx, ty, tz, -1, -1, along, w, growStart, growEnd, kind);
      vineData.push(p[0], p[1], p[2], tx, ty, tz, 1, 1, along, w, growStart, growEnd, kind);
      vineVertexCount += 2;
    }
    for (let i = 0; i < n - 1; i++) {
      const i0 = baseIdx + i * 2;
      vineIndices.push(i0, i0 + 1, i0 + 2, i0 + 1, i0 + 3, i0 + 2);
    }
  }

  // Master right-side arch spline (mirrored for left side)
  function evalArchPoint(s, side) {
    // Sweeps from (side * 1.66, -1.12) up and inward to (-side * 0.14, 0.72)
    const p0 = [1.66, -1.12];
    const p1 = [1.46, -0.05];
    const p2 = [0.76, 0.78];
    const p3 = [-0.14, 0.70];
    const u = 1 - s;
    const x = u * u * u * p0[0] + 3 * u * u * s * p1[0] + 3 * u * s * s * p2[0] + s * s * s * p3[0];
    const y = u * u * u * p0[1] + 3 * u * u * s * p1[1] + 3 * u * s * s * p2[1] + s * s * s * p3[1];

    // Tangent in XY
    const dx = 3 * u * u * (p1[0] - p0[0]) + 6 * u * s * (p2[0] - p1[0]) + 3 * s * s * (p3[0] - p2[0]);
    const dy = 3 * u * u * (p1[1] - p0[1]) + 6 * u * s * (p2[1] - p1[1]) + 3 * s * s * (p3[1] - p2[1]);
    const tLen = Math.hypot(dx, dy) || 1;
    // Normal pointing inward/downward
    const nx = -dy / tLen;
    const ny = dx / tLen;

    return {
      x: x * side,
      y,
      nx: nx * side,
      ny,
    };
  }

  const rand = mulberry32(4219);
  const vineSpawnPoints = []; // for particle anchoring

  // Build braided strands on both sides
  for (const side of [-1, 1]) {
    const strandCount = 6;
    for (let k = 0; k < strandCount; k++) {
      const steps = 76;
      const pts = [];
      const widths = [];
      const freq = 10.5 + (k % 3) * 3.1 + rand() * 1.5;
      const phase = k * 1.15 + (side < 0 ? 0.6 : 0);
      const ampBase = 0.055 + (k % 3) * 0.025;
      const zCenter = -0.18 + (k / (strandCount - 1)) * 0.36;
      const zAmp = 0.14 + (k % 2) * 0.08;
      const maxS = k === 5 ? 0.78 : 1.0; // one shorter inner sweeping strand
      const growStart = (k % 3) * 0.035;
      const growEnd = 0.80 + (k % 3) * 0.06;

      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const s = t * maxS;
        const base = evalArchPoint(s, side);
        const envelope = Math.sin(Math.pow(s, 0.7) * Math.PI) * 0.7 + 0.3;
        const offset = Math.sin(s * freq + phase) * ampBase * envelope + (k - 2.5) * 0.016 * (1 - s * 0.6);
        const z = zCenter + Math.cos(s * freq * 0.82 + phase) * zAmp * envelope;
        const px = base.x + base.nx * offset;
        const py = base.y + base.ny * offset;
        pts.push([px, py, z]);
        const w = lerp(0.021, 0.010, s) * (k < 3 ? 1.05 : 0.85);
        widths.push(w);

        if (i % 4 === 0) {
          vineSpawnPoints.push({
            x: px,
            y: py,
            z,
            appear: lerp(growStart, growEnd, t),
          });
        }
      }
      addRibbonCurve(pts, widths, growStart, growEnd, 0);

      // Add delicate curly tendrils and pointed leaves sprouting along strands
      const flourishCount = k < 4 ? 13 : 8;
      for (let f = 1; f <= flourishCount; f++) {
        const s = (f / (flourishCount + 1)) * maxS * 0.94 + 0.04;
        const base = evalArchPoint(s, side);
        const envelope = Math.sin(Math.pow(s, 0.7) * Math.PI) * 0.7 + 0.3;
        const offset = Math.sin(s * freq + phase) * ampBase * envelope + (k - 2.5) * 0.016 * (1 - s * 0.6);
        const z0 = zCenter + Math.cos(s * freq * 0.82 + phase) * zAmp * envelope;
        const ox = base.x + base.nx * offset;
        const oy = base.y + base.ny * offset;

        const baseGrowthTime = lerp(growStart, growEnd, s / maxS);
        const dirSign = (f + k) % 2 === 0 ? 1 : -1;
        const tangentAngle = Math.atan2(base.ny, base.nx) - Math.PI * 0.5 * side;

        const isLeaf = rand() < 0.42;
        const fPts = [];
        const fWidths = [];

        if (isLeaf) {
          // Tapered curved leaf / glowing bud
          const len = 0.08 + rand() * 0.08;
          const baseAngle = tangentAngle + dirSign * (0.45 + rand() * 0.45);
          const curveRate = dirSign * (0.6 + rand() * 0.6);
          const lSteps = 12;
          let lx = ox, ly = oy, lz = z0;
          for (let j = 0; j <= lSteps; j++) {
            const u = j / lSteps;
            const ang = baseAngle + curveRate * u;
            if (j > 0) {
              lx += Math.cos(ang) * (len / lSteps);
              ly += Math.sin(ang) * (len / lSteps);
              lz += (rand() - 0.5) * 0.008;
            }
            fPts.push([lx, ly, lz]);
            fWidths.push(Math.sin(u * Math.PI) ** 0.7 * 0.017 + 0.003);
          }
          addRibbonCurve(fPts, fWidths, baseGrowthTime, Math.min(1.0, baseGrowthTime + 0.10), 1);
        } else {
          // Graceful curling spiral tendril
          const len = 0.14 + rand() * 0.14;
          const baseAngle = tangentAngle + dirSign * (0.35 + rand() * 0.55);
          const totalCurl = dirSign * (2.6 + rand() * 2.2);
          const cSteps = 18;
          let cx = ox, cy = oy, cz = z0;
          for (let j = 0; j <= cSteps; j++) {
            const u = j / cSteps;
            const ang = baseAngle + totalCurl * u * u;
            if (j > 0) {
              const stepLen = (len / cSteps) * (1 - 0.45 * u);
              cx += Math.cos(ang) * stepLen;
              cy += Math.sin(ang) * stepLen;
              cz += Math.sin(u * Math.PI) * 0.012 * dirSign;
            }
            fPts.push([cx, cy, cz]);
            fWidths.push(lerp(0.011, 0.003, u));
          }
          addRibbonCurve(fPts, fWidths, baseGrowthTime, Math.min(1.0, baseGrowthTime + 0.13), 0);
        }
      }
    }
  }

  const vineVAO = gl.createVertexArray();
  gl.bindVertexArray(vineVAO);
  const vineVBO = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, vineVBO);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(vineData), gl.STATIC_DRAW);

  const stride = 13 * 4;
  // pos(3), tan(3), side(1), across(1), along(1), width(1), growStart(1), growEnd(1), kind(1)
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
  gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, stride, 3 * 4);
  gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 1, gl.FLOAT, false, stride, 6 * 4);
  gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 1, gl.FLOAT, false, stride, 7 * 4);
  gl.enableVertexAttribArray(4); gl.vertexAttribPointer(4, 1, gl.FLOAT, false, stride, 8 * 4);
  gl.enableVertexAttribArray(5); gl.vertexAttribPointer(5, 1, gl.FLOAT, false, stride, 9 * 4);
  gl.enableVertexAttribArray(6); gl.vertexAttribPointer(6, 1, gl.FLOAT, false, stride, 10 * 4);
  gl.enableVertexAttribArray(7); gl.vertexAttribPointer(7, 1, gl.FLOAT, false, stride, 11 * 4);
  gl.enableVertexAttribArray(8); gl.vertexAttribPointer(8, 1, gl.FLOAT, false, stride, 12 * 4);

  const vineIBO = gl.createBuffer();
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, vineIBO);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(vineIndices), gl.STATIC_DRAW);
  const vineIndexCount = vineIndices.length;

  // ---------- Stem & Stamens Geometry (uses vine shader!) ----------
  const stemData = [];
  const stemIndices = [];
  let stemVerts = 0;

  function addStemCurve(pts, widths, growStart, growEnd) {
    const baseIdx = stemVerts;
    const n = pts.length;
    for (let i = 0; i < n; i++) {
      const p = pts[i];
      const pPrev = pts[Math.max(0, i - 1)];
      const pNext = pts[Math.min(n - 1, i + 1)];
      let tx = pNext[0] - pPrev[0];
      let ty = pNext[1] - pPrev[1];
      let tz = pNext[2] - pPrev[2];
      const tLen = Math.hypot(tx, ty, tz) || 1;
      tx /= tLen; ty /= tLen; tz /= tLen;
      const along = i / (n - 1);
      const w = widths[i];
      stemData.push(p[0], p[1], p[2], tx, ty, tz, -1, -1, along, w, growStart, growEnd, 0);
      stemData.push(p[0], p[1], p[2], tx, ty, tz, 1, 1, along, w, growStart, growEnd, 0);
      stemVerts += 2;
    }
    for (let i = 0; i < n - 1; i++) {
      const i0 = baseIdx + i * 2;
      stemIndices.push(i0, i0 + 1, i0 + 2, i0 + 1, i0 + 3, i0 + 2);
    }
  }

  // Main lotus stem rising from bottom center to receptacle
  const lotusBase = [0, -0.90, 0];
  addStemCurve(
    [
      [0, -1.24, 0],
      [-0.008, -1.11, 0.01],
      [0.005, -1.00, 0.0],
      lotusBase,
    ],
    [0.028, 0.023, 0.021, 0.026],
    0.0,
    0.35
  );

  // Delicate curved golden stamens inside the heart
  const stamenCount = 24;
  for (let i = 0; i < stamenCount; i++) {
    const ang = (i / stamenCount) * Math.PI * 2 + (i % 2) * 0.14;
    const r = 0.10 + (i % 3) * 0.045;
    const h = 0.28 + (i % 2) * 0.09;
    const pts = [];
    const widths = [];
    for (let j = 0; j <= 8; j++) {
      const u = j / 8;
      const rad = r * Math.sin(u * Math.PI * 0.52);
      pts.push([
        lotusBase[0] + Math.cos(ang) * rad,
        lotusBase[1] + 0.04 + h * u,
        lotusBase[2] + Math.sin(ang) * rad,
      ]);
      widths.push(lerp(0.009, 0.005, u));
    }
    addStemCurve(pts, widths, 0.35, 0.72);
  }

  const stemVAO = gl.createVertexArray();
  gl.bindVertexArray(stemVAO);
  const stemVBO = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, stemVBO);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(stemData), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
  gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, stride, 3 * 4);
  gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 1, gl.FLOAT, false, stride, 6 * 4);
  gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 1, gl.FLOAT, false, stride, 7 * 4);
  gl.enableVertexAttribArray(4); gl.vertexAttribPointer(4, 1, gl.FLOAT, false, stride, 8 * 4);
  gl.enableVertexAttribArray(5); gl.vertexAttribPointer(5, 1, gl.FLOAT, false, stride, 9 * 4);
  gl.enableVertexAttribArray(6); gl.vertexAttribPointer(6, 1, gl.FLOAT, false, stride, 10 * 4);
  gl.enableVertexAttribArray(7); gl.vertexAttribPointer(7, 1, gl.FLOAT, false, stride, 11 * 4);
  gl.enableVertexAttribArray(8); gl.vertexAttribPointer(8, 1, gl.FLOAT, false, stride, 12 * 4);
  const stemIBO = gl.createBuffer();
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, stemIBO);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(stemIndices), gl.STATIC_DRAW);
  const stemIndexCount = stemIndices.length;

  // ---------- Particles & Sparkles Buffer ----------
  const pData = [];
  let particleCount = 0;

  // 1) Vine dust motes & star sparkles anchored near arch
  for (let i = 0; i < vineSpawnPoints.length; i++) {
    const sp = vineSpawnPoints[i];
    const motesHere = 2;
    for (let m = 0; m < motesHere; m++) {
      const jitterR = 0.04 + rand() * 0.22;
      const ang = rand() * Math.PI * 2;
      const px = sp.x + Math.cos(ang) * jitterR;
      const py = sp.y + Math.sin(ang) * jitterR * 0.8;
      const pz = sp.z + (rand() - 0.5) * 0.28;
      const isStar = rand() < 0.26 ? 1.0 : 0.0;
      const size = isStar ? 10 + rand() * 14 : 4 + rand() * 11;
      const col = rand() < 0.35
        ? [1.0, 0.94, 0.78]
        : rand() < 0.75
          ? [1.0, 0.74, 0.34]
          : [1.0, 0.56, 0.24];
      pData.push(px, py, pz, col[0], col[1], col[2], size, rand(), sp.appear, isStar);
      particleCount++;
    }
  }

  // 2) Ambient cosmic gold/pink bokeh around the arch & stage
  for (let i = 0; i < 95; i++) {
    const px = (rand() * 2 - 1) * 1.75;
    const py = -1.0 + rand() * 1.95;
    const pz = -0.7 + rand() * 1.0;
    const isStar = rand() < 0.3 ? 1.0 : 0.0;
    const size = isStar ? 8 + rand() * 12 : 4 + rand() * 15;
    const col = rand() < 0.5 ? [1.0, 0.80, 0.45] : [1.0, 0.72, 0.88];
    pData.push(px, py, pz, col[0], col[1], col[2], size, rand(), rand() * 0.55, isStar);
    particleCount++;
  }

  // 3) Lotus bloom magic sparkles & rising heart motes
  for (let i = 0; i < 160; i++) {
    const ang = rand() * Math.PI * 2;
    const rad = 0.10 + Math.pow(rand(), 0.75) * 1.18;
    const px = Math.cos(ang) * rad;
    const pz = Math.sin(ang) * rad;
    const py = lotusBase[1] + 0.10 + rand() * 1.20;
    const isStar = rand() < 0.38 ? 1.0 : 2.0;
    const size = isStar ? 9 + rand() * 13 : 5 + rand() * 12;
    const col = rand() < 0.38
      ? [1.0, 0.88, 0.62]
      : rand() < 0.75
        ? [1.0, 0.68, 0.86]
        : [0.80, 0.88, 1.0];
    pData.push(px, py, pz, col[0], col[1], col[2], size, rand(), 0.15 + rand() * 0.55, isStar);
    particleCount++;
  }

  // 4) Central Lotus Heart warm glowing core orbs (big soft bokeh at heart)
  const heartOrbs = [
    [0, lotusBase[1] + 0.32, 0.0, 1.0, 0.92, 0.72, 56, 0.1, 0.0, 2.0],
    [0, lotusBase[1] + 0.38, 0.02, 1.0, 0.68, 0.82, 52, 0.4, 0.05, 2.0],
  ];
  for (const h of heartOrbs) {
    pData.push(...h);
    particleCount++;
  }

  const pointVAO = gl.createVertexArray();
  gl.bindVertexArray(pointVAO);
  const pointVBO = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, pointVBO);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(pData), gl.STATIC_DRAW);
  const pStride = 10 * 4;
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, pStride, 0);
  gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, pStride, 3 * 4);
  gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 1, gl.FLOAT, false, pStride, 6 * 4);
  gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 1, gl.FLOAT, false, pStride, 7 * 4);
  gl.enableVertexAttribArray(4); gl.vertexAttribPointer(4, 1, gl.FLOAT, false, pStride, 8 * 4);
  gl.enableVertexAttribArray(5); gl.vertexAttribPointer(5, 1, gl.FLOAT, false, pStride, 9 * 4);

  // ---------- Lotus Petal Ring Specification ----------
  const rings = [
    { count: 9, length: 1.24, width: 0.45, openTilt: 1.38, budTilt: 0.14, cup: 0.095, recurve: 0.095, delay: 0.00, yawOffset: 0.0 },
    { count: 8, length: 1.20, width: 0.43, openTilt: 1.05, budTilt: 0.11, cup: 0.115, recurve: 0.055, delay: 0.05, yawOffset: 0.36 },
    { count: 8, length: 1.15, width: 0.41, openTilt: 0.74, budTilt: 0.08, cup: 0.125, recurve: 0.020, delay: 0.10, yawOffset: 0.12 },
    { count: 7, length: 1.06, width: 0.36, openTilt: 0.44, budTilt: 0.05, cup: 0.115, recurve: -0.02, delay: 0.15, yawOffset: 0.44 },
    { count: 6, length: 0.92, width: 0.31, openTilt: 0.20, budTilt: 0.03, cup: 0.095, recurve: -0.04, delay: 0.20, yawOffset: 0.22 },
  ];

  const petals = [];
  rings.forEach((ring, rIdx) => {
    for (let i = 0; i < ring.count; i++) {
      const yaw = (i / ring.count) * Math.PI * 2 + ring.yawOffset;
      petals.push({
        ringIdx: rIdx,
        yaw,
        length: ring.length,
        width: ring.width,
        openTilt: ring.openTilt,
        budTilt: ring.budTilt,
        cup: ring.cup,
        recurve: ring.recurve,
        delay: ring.delay,
        phase: rIdx * 1.7 + i * 0.9,
      });
    }
  });

  // ---------- Framebuffers for Bloom ----------
  function createFBO(w, h) {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { fbo, tex, w, h };
  }

  let fboScene = null;
  let fboHalfA = null;
  let fboHalfB = null;
  let fboQuarterA = null;
  let fboQuarterB = null;
  let width = 0;
  let height = 0;

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(2, Math.round(rect.width * dpr));
    const h = Math.max(2, Math.round(rect.height * dpr));
    if (w === width && h === height) return;
    width = w;
    height = h;
    canvas.width = w;
    canvas.height = h;

    [fboScene, fboHalfA, fboHalfB, fboQuarterA, fboQuarterB].forEach((f) => {
      if (f) {
        gl.deleteTexture(f.tex);
        gl.deleteFramebuffer(f.fbo);
      }
    });

    fboScene = createFBO(w, h);
    const hw = Math.max(2, w >> 1);
    const hh = Math.max(2, h >> 1);
    fboHalfA = createFBO(hw, hh);
    fboHalfB = createFBO(hw, hh);
    const qw = Math.max(2, w >> 2);
    const qh = Math.max(2, h >> 2);
    fboQuarterA = createFBO(qw, qh);
    fboQuarterB = createFBO(qw, qh);
  }

  const ro = new ResizeObserver(resize);
  ro.observe(canvas);
  resize();

  // ---------- Interactive 3D Orbit State ----------
  let targetYaw = 0;
  let targetPitch = 0;
  let curYaw = 0;
  let curPitch = 0;
  let dragging = false;
  let lastX = 0;
  let lastY = 0;

  canvas.addEventListener('pointerdown', (e) => {
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    canvas.setPointerCapture(e.pointerId);
  });

  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    targetYaw = clamp(targetYaw - dx * 0.008, -1.1, 1.1);
    targetPitch = clamp(targetPitch + dy * 0.006, -0.25, 0.55);
  });

  const endDrag = () => {
    dragging = false;
  };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);

  // ---------- Animation Timeline (14s Loop matching the reel) ----------
  const LOOP = 14.0;
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const params = new URLSearchParams(window.location.search);
  const fixedT = params.has('t') ? parseFloat(params.get('t')) : null;
  const startPerf = performance.now();

  function render(now) {
    requestAnimationFrame(render);
    if (!fboScene) return;

    const elapsed = Number.isFinite(fixedT) ? fixedT : (now - startPerf) * 0.001;
    const loopT = Number.isFinite(fixedT) ? (fixedT % LOOP) : (reducedMotion ? 8.5 : (elapsed % LOOP));

    // Timeline milestones:
    // 0.0 - 3.6s : Golden vine arch draws bottom -> top
    // 3.1 - 4.2s : Stem & glowing lotus bud emerge
    // 4.0 - 7.6s : Lotus blooms open gracefully
    // 7.6 - 12.2s: Radiant hold with shimmering dust & breathing
    // 12.2 - 13.5s: Smooth fade out
    // 13.5 - 14.0s: Brief darkness before restart
    const vineProgress = smoothstep(0.0, 3.6, loopT);
    const vineFadeIn = smoothstep(0.0, 0.35, loopT);
    const vineSettle = lerp(1.0, 0.58, smoothstep(3.8, 6.4, loopT));
    const masterFade = 1.0 - smoothstep(12.2, 13.5, loopT);

    const budAppear = smoothstep(3.0, 4.15, loopT);
    const bloomOpen = smoothstep(3.9, 7.6, loopT);

    // Smooth camera orbit + gentle automatic 3D breathing
    if (!dragging) {
      targetYaw *= 0.96;
      targetPitch *= 0.96;
    }
    curYaw = lerp(curYaw, targetYaw, 0.1);
    curPitch = lerp(curPitch, targetPitch, 0.1);

    const autoYaw = reducedMotion ? 0 : Math.sin(elapsed * 0.55) * 0.065;
    const autoPitch = reducedMotion ? 0.24 : 0.24 + Math.cos(elapsed * 0.42) * 0.025;
    const camYaw = curYaw + autoYaw;
    const camPitch = clamp(autoPitch + curPitch, 0.02, 0.85);
    const camDist = 3.05;
    const target = [0, -0.02, 0];
    const eye = [
      target[0] + Math.sin(camYaw) * Math.cos(camPitch) * camDist,
      target[1] + Math.sin(camPitch) * camDist,
      target[2] + Math.cos(camYaw) * Math.cos(camPitch) * camDist,
    ];

    const aspect = width / height;
    const baseTan = Math.tan((38 * Math.PI) / 360);
    const fovY = aspect < 1.5
      ? 2 * Math.atan(baseTan * (1.5 / Math.max(0.48, aspect)))
      : (38 * Math.PI) / 180;

    const view = mat4LookAt(eye, target, [0, 1, 0]);
    const proj = mat4Perspective(fovY, aspect, 0.1, 20.0);

    // 1. Render full 3D scene into fboScene
    gl.bindFramebuffer(gl.FRAMEBUFFER, fboScene.fbo);
    gl.viewport(0, 0, width, height);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);

    // Background pass
    gl.disable(gl.BLEND);
    gl.useProgram(bgProg);
    gl.bindVertexArray(quadVAO);
    gl.uniform1f(gl.getUniformLocation(bgProg, 'uLotusGlow'), budAppear * (0.45 + 0.55 * bloomOpen));
    gl.uniform1f(gl.getUniformLocation(bgProg, 'uVineGlow'), vineProgress * vineSettle);
    gl.uniform1f(gl.getUniformLocation(bgProg, 'uFade'), masterFade);
    gl.uniform1f(gl.getUniformLocation(bgProg, 'uAspect'), aspect);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // Additive blending for glowing golden vines
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.useProgram(vineProg);
    gl.bindVertexArray(vineVAO);
    gl.uniformMatrix4fv(gl.getUniformLocation(vineProg, 'uView'), false, view);
    gl.uniformMatrix4fv(gl.getUniformLocation(vineProg, 'uProj'), false, proj);
    gl.uniform1f(gl.getUniformLocation(vineProg, 'uProgress'), vineProgress);
    gl.uniform1f(gl.getUniformLocation(vineProg, 'uBrightness'), vineFadeIn * vineSettle * masterFade * 0.92);
    gl.uniform1f(gl.getUniformLocation(vineProg, 'uTime'), elapsed);
    gl.drawElements(gl.TRIANGLES, vineIndexCount, gl.UNSIGNED_INT, 0);

    // Stem & stamens (appear with the bud)
    if (budAppear > 0.001) {
      gl.bindVertexArray(stemVAO);
      gl.uniform1f(gl.getUniformLocation(vineProg, 'uProgress'), 0.25 + 0.75 * bloomOpen);
      gl.uniform1f(gl.getUniformLocation(vineProg, 'uBrightness'), budAppear * masterFade * 0.85);
      gl.drawElements(gl.TRIANGLES, stemIndexCount, gl.UNSIGNED_SHORT, 0);
    }

    // 3D Lotus Petals (sorted back-to-front in view space!)
    if (budAppear > 0.001) {
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(petalProg);
      gl.bindVertexArray(petalVAO);
      gl.uniformMatrix4fv(gl.getUniformLocation(petalProg, 'uView'), false, view);
      gl.uniformMatrix4fv(gl.getUniformLocation(petalProg, 'uProj'), false, proj);
      gl.uniform1f(gl.getUniformLocation(petalProg, 'uTime'), elapsed);
      gl.uniform3fv(gl.getUniformLocation(petalProg, 'uBasePos'), lotusBase);
      gl.uniform1f(gl.getUniformLocation(petalProg, 'uGlowBoost'), (0.65 + 0.35 * bloomOpen) * masterFade);

      const budScale = lerp(0.10, 0.56, easeOutCubic(budAppear));
      const sorted = petals.map((p) => {
        const ringT = clamp((bloomOpen - p.delay) / (1.0 - p.delay), 0, 1);
        const openEased = easeInOutCubic(ringT);
        const tilt = lerp(p.budTilt, p.openTilt, openEased);
        const scale = lerp(budScale, 1.0, easeOutCubic(ringT));
        // Centroid estimate in world space for view-depth sorting
        const rMid = p.length * 0.52 * scale * Math.sin(tilt);
        const wx = lotusBase[0] + Math.sin(p.yaw) * rMid;
        const wy = lotusBase[1] + p.length * 0.52 * scale * Math.cos(tilt);
        const wz = lotusBase[2] + Math.cos(p.yaw) * rMid;
        const vz = view[2] * wx + view[6] * wy + view[10] * wz + view[14];
        return { p, tilt, scale, vz };
      });
      sorted.sort((a, b) => a.vz - b.vz);

      const uYaw = gl.getUniformLocation(petalProg, 'uYaw');
      const uTilt = gl.getUniformLocation(petalProg, 'uTilt');
      const uLength = gl.getUniformLocation(petalProg, 'uLength');
      const uWidth = gl.getUniformLocation(petalProg, 'uWidth');
      const uCup = gl.getUniformLocation(petalProg, 'uCup');
      const uRecurve = gl.getUniformLocation(petalProg, 'uRecurve');
      const uScale = gl.getUniformLocation(petalProg, 'uScale');
      const uPhase = gl.getUniformLocation(petalProg, 'uPhase');
      const uOpacity = gl.getUniformLocation(petalProg, 'uOpacity');
      const uRingIdx = gl.getUniformLocation(petalProg, 'uRingIdx');

      const petalOpacity = budAppear * masterFade;
      for (let i = 0; i < sorted.length; i++) {
        const item = sorted[i];
        const p = item.p;
        gl.uniform1f(uYaw, p.yaw);
        gl.uniform1f(uTilt, item.tilt);
        gl.uniform1f(uLength, p.length);
        gl.uniform1f(uWidth, p.width);
        gl.uniform1f(uCup, p.cup);
        gl.uniform1f(uRecurve, p.recurve);
        gl.uniform1f(uScale, item.scale);
        gl.uniform1f(uPhase, p.phase);
        gl.uniform1f(uOpacity, petalOpacity);
        gl.uniform1f(uRingIdx, p.ringIdx);
        gl.drawElements(gl.TRIANGLES, petalIndexCount, gl.UNSIGNED_SHORT, 0);
      }
    }

    // 3D Sparkles, Golden Dust & Bokeh
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.useProgram(pointProg);
    gl.bindVertexArray(pointVAO);
    gl.uniformMatrix4fv(gl.getUniformLocation(pointProg, 'uView'), false, view);
    gl.uniformMatrix4fv(gl.getUniformLocation(pointProg, 'uProj'), false, proj);
    gl.uniform1f(gl.getUniformLocation(pointProg, 'uTime'), elapsed);
    gl.uniform1f(gl.getUniformLocation(pointProg, 'uViewportH'), height);
    gl.uniform1f(gl.getUniformLocation(pointProg, 'uVineProg'), vineProgress);
    gl.uniform1f(gl.getUniformLocation(pointProg, 'uLotusProg'), budAppear * 0.4 + bloomOpen * 0.6);
    gl.uniform1f(gl.getUniformLocation(pointProg, 'uFade'), masterFade * vineFadeIn);
    gl.drawArrays(gl.POINTS, 0, particleCount);

    // 2. Bloom Pass — Extract highlights into fboHalfA
    gl.disable(gl.BLEND);
    gl.bindVertexArray(quadVAO);

    gl.bindFramebuffer(gl.FRAMEBUFFER, fboHalfA.fbo);
    gl.viewport(0, 0, fboHalfA.w, fboHalfA.h);
    gl.useProgram(brightProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, fboScene.tex);
    gl.uniform1i(gl.getUniformLocation(brightProg, 'uScene'), 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // Tight blur: fboHalfA -> fboHalfB -> fboHalfA
    gl.useProgram(blurProg);
    const uBlurTex = gl.getUniformLocation(blurProg, 'uTex');
    const uBlurDir = gl.getUniformLocation(blurProg, 'uDir');
    gl.uniform1i(uBlurTex, 0);

    gl.bindFramebuffer(gl.FRAMEBUFFER, fboHalfB.fbo);
    gl.bindTexture(gl.TEXTURE_2D, fboHalfA.tex);
    gl.uniform2f(uBlurDir, 1.35 / fboHalfA.w, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    gl.bindFramebuffer(gl.FRAMEBUFFER, fboHalfA.fbo);
    gl.bindTexture(gl.TEXTURE_2D, fboHalfB.tex);
    gl.uniform2f(uBlurDir, 0, 1.35 / fboHalfA.h);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // Wide halo blur at quarter-res: fboHalfA -> fboQuarterB -> fboQuarterA
    gl.viewport(0, 0, fboQuarterA.w, fboQuarterA.h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fboQuarterB.fbo);
    gl.bindTexture(gl.TEXTURE_2D, fboHalfA.tex);
    gl.uniform2f(uBlurDir, 2.2 / fboQuarterA.w, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    gl.bindFramebuffer(gl.FRAMEBUFFER, fboQuarterA.fbo);
    gl.bindTexture(gl.TEXTURE_2D, fboQuarterB.tex);
    gl.uniform2f(uBlurDir, 0, 2.2 / fboQuarterA.h);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // Second wide pass for extra dreamy halo
    gl.bindFramebuffer(gl.FRAMEBUFFER, fboQuarterB.fbo);
    gl.bindTexture(gl.TEXTURE_2D, fboQuarterA.tex);
    gl.uniform2f(uBlurDir, 3.2 / fboQuarterA.w, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    gl.bindFramebuffer(gl.FRAMEBUFFER, fboQuarterA.fbo);
    gl.bindTexture(gl.TEXTURE_2D, fboQuarterB.tex);
    gl.uniform2f(uBlurDir, 0, 3.2 / fboQuarterA.h);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // 3. Final Composite to Screen
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, width, height);
    gl.useProgram(compProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, fboScene.tex);
    gl.uniform1i(gl.getUniformLocation(compProg, 'uScene'), 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, fboHalfA.tex);
    gl.uniform1i(gl.getUniformLocation(compProg, 'uBloomTight'), 1);

    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, fboQuarterA.tex);
    gl.uniform1i(gl.getUniformLocation(compProg, 'uBloomWide'), 2);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  requestAnimationFrame(render);

  // ---------- Background Music Autoplay & Toggle ----------
  const bgm = document.getElementById('bgm');
  const audioBtn = document.getElementById('audioToggle');
  if (bgm && audioBtn) {
    let blocked = false;
    const syncBtn = () => {
      const playing = !bgm.paused && !bgm.muted;
      audioBtn.textContent = playing ? '🔊' : (blocked ? 'Tap for sound 🔇' : '🔇');
      audioBtn.setAttribute('aria-pressed', String(playing));
    };

    const unlock = (e) => {
      if (e.target === audioBtn) return;
      if (bgm.paused || bgm.muted) tryPlay();
    };
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);

    const tryPlay = () => {
      bgm.muted = false;
      const p = bgm.play();
      if (p && typeof p.then === 'function') {
        p.then(() => {
          blocked = false;
          window.removeEventListener('pointerdown', unlock);
          window.removeEventListener('keydown', unlock);
          syncBtn();
        }).catch(() => {
          blocked = true;
          syncBtn();
        });
      }
    };

    tryPlay();

    audioBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
    audioBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (bgm.paused) {
        tryPlay();
      } else {
        bgm.muted = !bgm.muted;
        syncBtn();
      }
    });
  }
})();
