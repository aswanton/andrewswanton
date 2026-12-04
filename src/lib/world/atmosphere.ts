// Sky, sun and moon, the day/night cycle, weather (clouds, fog, rain, snow, thunderstorms)
// and the image-based lighting that ties the scene to the sky.
import * as THREE from "three";
import { Sky } from "three/addons/objects/Sky.js";
import { clamp, lerp, smoothstep } from "./noise";

export type WeatherName = "clear" | "fair" | "cloudy" | "overcast" | "fog" | "rain" | "storm";

interface WeatherState {
  cover: number;
  density: number;
  overcast: number;
  /** Fraction of the view distance that stays clear. */
  visibility: number;
  precip: number;
  wind: number;
  turbidity: number;
  mie: number;
  lightning: number;
}

const WEATHER: Record<WeatherName, WeatherState> = {
  clear: { cover: 0.06, density: 0.3, overcast: 0, visibility: 1, precip: 0, wind: 0.18, turbidity: 2.2, mie: 0.004, lightning: 0 },
  fair: { cover: 0.36, density: 0.42, overcast: 0.04, visibility: 0.95, precip: 0, wind: 0.32, turbidity: 2.8, mie: 0.005, lightning: 0 },
  cloudy: { cover: 0.62, density: 0.62, overcast: 0.28, visibility: 0.82, precip: 0, wind: 0.45, turbidity: 3.5, mie: 0.006, lightning: 0 },
  overcast: { cover: 0.92, density: 0.85, overcast: 0.72, visibility: 0.62, precip: 0, wind: 0.4, turbidity: 5, mie: 0.008, lightning: 0 },
  fog: { cover: 0.75, density: 0.7, overcast: 0.62, visibility: 0.085, precip: 0, wind: 0.06, turbidity: 9, mie: 0.02, lightning: 0 },
  rain: { cover: 0.97, density: 0.95, overcast: 0.86, visibility: 0.38, precip: 0.6, wind: 0.55, turbidity: 7, mie: 0.012, lightning: 0 },
  storm: { cover: 1, density: 1, overcast: 0.95, visibility: 0.24, precip: 1, wind: 0.95, turbidity: 9, mie: 0.016, lightning: 1 },
};

const NEXT: Record<WeatherName, WeatherName[]> = {
  clear: ["fair", "fair", "clear", "fog"],
  fair: ["clear", "cloudy", "fair"],
  cloudy: ["fair", "overcast", "rain"],
  overcast: ["cloudy", "rain", "fog"],
  fog: ["fair", "overcast"],
  rain: ["overcast", "storm", "cloudy"],
  storm: ["rain"],
};

const ORDER: WeatherName[] = ["clear", "fair", "cloudy", "overcast", "fog", "rain", "storm"];

export interface Atmosphere {
  update(dt: number, viewer: THREE.Vector3, local: { temperature: number; dry: number }): void;
  /** Hours, 0–24. */
  readonly hours: number;
  setHours(hours: number): void;
  readonly weather: WeatherName;
  /** Human-readable weather, taking the local temperature into account (rain or snow). */
  readonly weatherLabel: string;
  setWeather(name: WeatherName): void;
  cycleWeather(): void;
  /** 0–1. */
  readonly wind: number;
  readonly windDir: THREE.Vector2;
  readonly wetness: number;
  readonly snowCover: number;
  readonly daylight: number;
  readonly sunDirection: THREE.Vector3;
  readonly flash: number;
  readonly snowing: boolean;
  readonly precipitation: number;
  /** The sun or moon, whichever lights the scene. */
  readonly light: THREE.DirectionalLight;
  readonly overcast: number;
  readonly visibility: number;
  /** Average sky radiance just above the horizon (linear, unexposed). */
  readonly skyColor: THREE.Color;
  /** Rain and snow stop at the surface. */
  setUnderwater(under: boolean): void;
  dispose(): void;
}

export function createAtmosphere(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  options: { viewDistance: number; shadowSize: number; startHours: number; startWeather?: WeatherName },
): Atmosphere {
  // ---------- Sky ----------
  const sky = new Sky();
  const skyMaterial = sky.material as THREE.ShaderMaterial;
  skyMaterial.uniforms.uOvercast = { value: 0 };
  skyMaterial.uniforms.uFogColor = { value: new THREE.Color(0.5, 0.6, 0.7) };
  skyMaterial.uniforms.uHorizonBlend = { value: 0 };
  skyMaterial.uniforms.uBlendOn = { value: 1 };
  skyMaterial.uniforms.uStars = { value: 0 };
  skyMaterial.uniforms.uMoonDir = { value: new THREE.Vector3(0, -1, 0) };
  skyMaterial.uniforms.uFlash = { value: 0 };
  skyMaterial.fragmentShader = skyMaterial.fragmentShader
    .replace(
      "uniform float time;",
      `uniform float time;
      uniform float uOvercast;
      uniform vec3 uFogColor;
      uniform float uHorizonBlend;
      uniform float uBlendOn;
      uniform float uStars;
      uniform vec3 uMoonDir;
      uniform float uFlash;`,
    )
    .replace(
      "vec3 texColor = ( Lin + L0 ) * 0.04 + sundiscColor + vec3( 0.0, 0.0003, 0.00075 );",
      `vec3 texColor = ( Lin + L0 ) * 0.04 + sundiscColor + vec3( 0.0, 0.0003, 0.00075 );
      // Night: stars and the moon (opposite the sun, which is close enough to full).
      if ( uStars > 0.001 && direction.y > 0.0 ) {
        vec3 starCell = floor( direction * 360.0 );
        float starHash = fract( sin( dot( starCell, vec3( 12.9898, 78.233, 37.719 ) ) ) * 43758.5453 );
        vec3 starOffset = fract( direction * 360.0 ) - 0.5;
        float star = step( 0.9965, starHash ) * smoothstep( 0.32, 0.0, length( starOffset ) ) * smoothstep( 0.0, 0.2, direction.y );
        float twinkle = 0.65 + 0.35 * sin( time * 2.7 + starHash * 400.0 );
        texColor += vec3( 0.85, 0.9, 1.0 ) * star * twinkle * uStars * 0.12 * ( 0.4 + 2.0 * fract( starHash * 97.0 ) );
        float moon = dot( direction, uMoonDir );
        texColor += vec3( 0.9, 0.92, 1.0 ) * ( smoothstep( 0.99985, 0.99992, moon ) * 0.6 + pow( max( moon, 0.0 ), 600.0 ) * 0.02 ) * uStars;
      }`,
    )
    .replace(
      "gl_FragColor = vec4( texColor, 1.0 );",
      `// Overcast: the sky goes a flat, darker grey.
      float skyLum = dot( texColor, vec3( 0.2126, 0.7152, 0.0722 ) );
      texColor = mix( texColor, vec3( skyLum ) * vec3( 0.96, 0.99, 1.03 ) * ( 1.0 - 0.4 * uOvercast ), uOvercast );
      texColor += uFlash * vec3( 0.55, 0.6, 0.75 );
      // Below the horizon the real surroundings are ground, not more sky: dark and earthy.
      // (This is what water and shiny leaves reflect at a glancing angle.)
      float below = smoothstep( 0.0, -0.12, direction.y );
      texColor = mix( texColor, vec3( skyLum ) * vec3( 0.32, 0.3, 0.26 ), below );
      // Blend into the fog at the horizon so the land's far edge disappears into the sky.
      float horizon = 1.0 - smoothstep( -0.03, 0.12 + 0.5 * uHorizonBlend, direction.y );
      texColor = mix( texColor, uFogColor, clamp( max( horizon, uHorizonBlend * 0.92 ), 0.0, 1.0 ) * uBlendOn );
      gl_FragColor = vec4( texColor, 1.0 );`,
    );
  sky.scale.setScalar(9000);
  sky.frustumCulled = false;
  sky.renderOrder = -1;
  scene.add(sky);

  // ---------- Lights ----------
  const sun = new THREE.DirectionalLight(0xffffff, 3);
  sun.castShadow = true;
  sun.shadow.mapSize.set(options.shadowSize, options.shadowSize);
  const shadowExtent = 95;
  Object.assign(sun.shadow.camera, { left: -shadowExtent, right: shadowExtent, top: shadowExtent, bottom: -shadowExtent, near: 1, far: 1200 });
  sun.shadow.bias = -0.0004;
  const shadowBasis = new THREE.Matrix4();
  const shadowInverse = new THREE.Matrix4();
  const shadowSnap = new THREE.Vector3();
  const shadowLook = new THREE.Vector3();
  const ORIGIN = new THREE.Vector3();
  const AXIS_Y = new THREE.Vector3(0, 1, 0);
  const AXIS_Z = new THREE.Vector3(0, 0, 1);
  sun.shadow.normalBias = 0.6;
  scene.add(sun, sun.target);
  const hemi = new THREE.HemisphereLight(0xbfd4ff, 0x40382c, 0);
  scene.add(hemi);

  // ---------- Environment (IBL) and fog colour from the sky ----------
  const envScene = new THREE.Scene();
  const envSky = new Sky();
  envSky.material = skyMaterial; // share uniforms; uBlendOn switched off while capturing
  envSky.scale.setScalar(100);
  envScene.add(envSky);
  const cubeTarget = new THREE.WebGLCubeRenderTarget(32, { type: THREE.HalfFloatType, generateMipmaps: false });
  const cubeCamera = new THREE.CubeCamera(0.1, 1000, cubeTarget);
  envScene.add(cubeCamera);
  const pmrem = new THREE.PMREMGenerator(renderer);
  let envTarget: THREE.WebGLRenderTarget | null = null;
  const FOG_FACES = [0, 1, 4, 5];
  const facePixels = FOG_FACES.map(() => new Uint16Array(32 * 4));
  let reading = false;
  let fogSeeded = false;
  const fogColor = new THREE.Color(0.6, 0.7, 0.8);
  const fogTarget = new THREE.Color(0.6, 0.7, 0.8);
  scene.fog = new THREE.Fog(fogColor, 200, options.viewDistance);

  function captureSky() {
    // The sun itself is direct light; keep its disc out of the sky lighting or it counts twice.
    skyMaterial.uniforms.uBlendOn.value = 0;
    skyMaterial.uniforms.showSunDisc.value = 0;
    cubeCamera.update(renderer, envScene);
    skyMaterial.uniforms.uBlendOn.value = 1;
    skyMaterial.uniforms.showSunDisc.value = 1;
    envTarget = pmrem.fromCubemap(cubeTarget.texture, (envTarget ?? null) as never);
    scene.environment = envTarget.texture;
    // The fog takes the average colour of the sky just above the horizon, all the way round.
    // Read back asynchronously: a synchronous read makes the CPU wait for the whole GPU frame,
    // which showed up as a regular hitch.
    if (reading) return;
    reading = true;
    Promise.all(FOG_FACES.map((face, k) => renderer.readRenderTargetPixelsAsync(cubeTarget, 0, 15, 32, 1, facePixels[k], face)))
      .then(() => {
        let r = 0;
        let g = 0;
        let b = 0;
        let n = 0;
        for (const pixels of facePixels) {
          for (let i = 0; i < 32; i += 2) {
            r += THREE.DataUtils.fromHalfFloat(pixels[i * 4]);
            g += THREE.DataUtils.fromHalfFloat(pixels[i * 4 + 1]);
            b += THREE.DataUtils.fromHalfFloat(pixels[i * 4 + 2]);
            n++;
          }
        }
        if (n && Number.isFinite(r + g + b)) {
          fogTarget.setRGB(r / n, g / n, b / n);
          if (!fogSeeded) fogColor.copy(fogTarget);
          fogSeeded = true;
        }
      })
      .catch(() => {})
      .finally(() => {
        reading = false;
      });
  }

  // ---------- Precipitation ----------
  const rain = createPrecipitation("rain", 12000);
  const snow = createPrecipitation("snow", 9000);
  // Drawn with the water, after the opaque scene (see postfx.ts).
  rain.mesh.layers.set(1);
  snow.mesh.layers.set(1);
  scene.add(rain.mesh, snow.mesh);

  // ---------- State ----------
  let hours = options.startHours;
  let weather: WeatherName = options.startWeather ?? (["clear", "fair", "fair", "cloudy"] as WeatherName[])[Math.floor(Math.random() * 4)];
  const current: WeatherState = { ...WEATHER[weather] };
  let weatherTimer = 90 + Math.random() * 120;
  let elapsed = 0;
  let captureTimer = 0;
  let wetness = 0;
  let snowCover = 0;
  let flash = 0;
  let nextBolt = 6;
  let boltQueue: number[] = [];
  let snowing = false;
  let local = { temperature: 0.5, dry: 0 };
  const windDir = new THREE.Vector2(1, 0.35).normalize();
  let windAngle = Math.atan2(windDir.y, windDir.x);
  const sunDirection = new THREE.Vector3();
  const moonDirection = new THREE.Vector3();
  const sunColor = new THREE.Color();
  let daylight = 1;
  let first = true;

  function chooseNext() {
    let options = NEXT[weather];
    // Deserts rarely rain.
    if (local.dry > 0.5) options = options.map((name) => (name === "rain" || name === "storm" ? "cloudy" : name === "fog" ? "fair" : name));
    weather = options[Math.floor(Math.random() * options.length)];
    weatherTimer = 80 + Math.random() * 160;
  }

  function update(dt: number, viewer: THREE.Vector3, localClimate: { temperature: number; dry: number }) {
    local = localClimate;
    elapsed += dt;
    hours = (hours + dt / 60) % 24; // one game hour per real minute

    weatherTimer -= dt;
    if (weatherTimer <= 0) chooseNext();
    const target = WEATHER[weather];
    const blend = first ? 1 : 1 - Math.exp(-dt / 30);
    for (const key of Object.keys(current) as (keyof WeatherState)[]) current[key] = lerp(current[key], target[key], blend);
    first = false;

    // Wind slowly veers.
    windAngle += Math.sin(elapsed * 0.01) * dt * 0.01;
    windDir.set(Math.cos(windAngle), Math.sin(windAngle));

    // Sun path: rises in the east (+x), crosses the southern sky, sets in the west.
    const dayAngle = ((hours - 6) / 24) * Math.PI * 2;
    sunDirection.set(Math.cos(dayAngle), Math.sin(dayAngle) * 0.92, -Math.sin(dayAngle) * 0.38).normalize();
    moonDirection.copy(sunDirection).negate();
    moonDirection.z -= 0.15;
    moonDirection.normalize();
    const sunUp = smoothstep(-0.04, 0.12, sunDirection.y);
    const moonUp = smoothstep(-0.02, 0.1, moonDirection.y);
    daylight = smoothstep(-0.12, 0.18, sunDirection.y);
    const night = 1 - daylight;

    // Snow instead of rain when it's cold here.
    snowing = local.temperature < 0.22;
    const precip = current.precip;
    rain.setIntensity(snowing ? 0 : precip);
    snow.setIntensity(snowing ? precip * 0.85 : 0);
    if (precip > 0.2 && !snowing) wetness = Math.min(1, wetness + dt / 25);
    else wetness = Math.max(0, wetness - dt / 140);
    if (precip > 0.2 && snowing) snowCover = Math.min(1, snowCover + dt / 70);
    else snowCover = Math.max(0, snowCover - dt / (local.temperature < 0.22 ? 600 : 90));

    // Lightning.
    flash = Math.max(0, flash - dt * 7);
    if (current.lightning > 0.5) {
      nextBolt -= dt;
      if (nextBolt <= 0) {
        nextBolt = 4 + Math.random() * 12;
        boltQueue = [0, 0.09 + Math.random() * 0.1, 0.3 + Math.random() * 0.2].slice(0, 1 + Math.floor(Math.random() * 3));
      }
    }
    boltQueue = boltQueue.filter((t) => {
      if (t <= 0) {
        flash = 0.6 + Math.random() * 0.6;
        return false;
      }
      return true;
    }).map((t) => t - dt);

    // Sky.
    const u = skyMaterial.uniforms;
    u.sunPosition.value.copy(sunDirection);
    u.turbidity.value = current.turbidity;
    u.rayleigh.value = lerp(1.2, 0.6, current.overcast);
    u.mieCoefficient.value = current.mie;
    u.mieDirectionalG.value = 0.8;
    u.cloudCoverage.value = current.cover;
    u.cloudDensity.value = current.density;
    u.cloudSpeed.value = 0.00001 + current.wind * 0.00005;
    u.time.value = elapsed;
    u.uOvercast.value = current.overcast * 0.9;
    u.uStars.value = night * (1 - current.cover * 0.9);
    u.uMoonDir.value.copy(moonDirection);
    u.uFlash.value = flash * 0.4;
    u.uHorizonBlend.value = clamp(1 - current.visibility, 0, 1);
    sky.position.copy(camera.position);

    // Sunlight: warm and weak near the horizon, scattered by cloud.
    const elevation = Math.max(0, sunDirection.y);
    const warm = smoothstep(0.0, 0.35, elevation);
    sunColor.setRGB(1, lerp(0.52, 0.95, warm), lerp(0.25, 0.88, warm));
    const cloudShade = 1 - current.overcast * 0.88;
    // The Sky shader's radiance is around 5 (linear) by day, so the sun has to be bright to
    // match: a clear sky gives sunlit ground about a few times the light of the sky alone.
    const sunStrength = 21 * sunUp * cloudShade;
    const moonStrength = 0.9 * moonUp * (1 - sunUp) * (1 - current.overcast * 0.8);
    const useSun = sunStrength >= moonStrength;
    const lightDir = useSun ? sunDirection : moonDirection;
    if (useSun) sun.color.copy(sunColor);
    else sun.color.setRGB(0.62, 0.72, 1);
    sun.intensity = Math.max(sunStrength, moonStrength);
    sun.castShadow = sun.intensity > 0.05;
    // Shadow camera follows the viewer, snapped to whole shadow texels in the light's own frame
    // (the shadow map is square to the sun, not to the world), so shadows stay put as you move
    // instead of sliding and shimmering by fractions of a texel.
    const texel = (shadowExtent * 2) / options.shadowSize;
    shadowBasis.lookAt(ORIGIN, shadowLook.copy(lightDir).negate(), Math.abs(lightDir.y) > 0.999 ? AXIS_Z : AXIS_Y);
    shadowInverse.copy(shadowBasis).invert();
    shadowSnap.copy(viewer).applyMatrix4(shadowInverse);
    shadowSnap.x = Math.round(shadowSnap.x / texel) * texel;
    shadowSnap.y = Math.round(shadowSnap.y / texel) * texel;
    shadowSnap.applyMatrix4(shadowBasis);
    sun.target.position.copy(shadowSnap);
    sun.position.copy(shadowSnap).addScaledVector(lightDir, 500);
    sun.shadow.radius = lerp(1, 6, current.overcast);

    hemi.intensity = night * 0.25 + flash * 12;
    hemi.color.setRGB(lerp(0.75, 0.55, night), lerp(0.82, 0.62, night), 1);
    scene.environmentIntensity = 0.5;

    // Exposure: a camera (or an eye) opens up at night and under heavy cloud.
    renderer.toneMappingExposure = 0.27 * lerp(1, 7, Math.pow(night, 1.5)) * (1 + current.overcast * 0.55);

    // Fog: distance shrinks with the weather; colour eases to the captured horizon colour.
    const fog = scene.fog as THREE.Fog;
    const far = options.viewDistance * current.visibility;
    fog.far = far;
    fog.near = far * lerp(0.05, 0.3, current.visibility);
    captureTimer -= dt;
    if (captureTimer <= 0) {
      captureSky();
      captureTimer = 1.2;
    }
    fogColor.lerp(fogTarget, 1 - Math.exp(-dt * 2));
    fog.color.copy(fogColor).addScalar(flash * 0.15);
    u.uFogColor.value.copy(fog.color);

    rain.update(elapsed, camera.position, windDir, current.wind, daylight + flash);
    snow.update(elapsed, camera.position, windDir, current.wind, daylight + flash);
  }

  const labels: Record<WeatherName, [string, string]> = {
    clear: ["Clear", "Clear"],
    fair: ["Fair", "Fair"],
    cloudy: ["Cloudy", "Cloudy"],
    overcast: ["Overcast", "Overcast"],
    fog: ["Fog", "Freezing fog"],
    rain: ["Rain", "Snow"],
    storm: ["Thunderstorm", "Blizzard"],
  };

  return {
    update,
    get hours() {
      return hours;
    },
    setHours(value) {
      hours = ((value % 24) + 24) % 24;
      captureTimer = 0;
    },
    get weather() {
      return weather;
    },
    get weatherLabel() {
      return labels[weather][snowing ? 1 : 0];
    },
    setWeather(name) {
      weather = name;
      weatherTimer = 120 + Math.random() * 120;
    },
    cycleWeather() {
      weather = ORDER[(ORDER.indexOf(weather) + 1) % ORDER.length];
      weatherTimer = 150 + Math.random() * 120;
    },
    get wind() {
      return current.wind;
    },
    windDir,
    get wetness() {
      return wetness;
    },
    get snowCover() {
      return snowCover;
    },
    get daylight() {
      return daylight;
    },
    sunDirection,
    get flash() {
      return flash;
    },
    get snowing() {
      return snowing;
    },
    get precipitation() {
      return current.precip;
    },
    light: sun,
    skyColor: fogTarget,
    setUnderwater(under: boolean) {
      // Layer 3 is never drawn.
      rain.mesh.layers.set(under ? 3 : 1);
      snow.mesh.layers.set(under ? 3 : 1);
    },
    get overcast() {
      return current.overcast;
    },
    get visibility() {
      return current.visibility;
    },
    dispose() {
      pmrem.dispose();
      cubeTarget.dispose();
      envTarget?.dispose();
      rain.dispose();
      snow.dispose();
    },
  };
}

/** Rain streaks or snowflakes in a box that travels with the viewer (drops stay put in the world). */
function createPrecipitation(kind: "rain" | "snow", count: number) {
  const isRain = kind === "rain";
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute([-0.5, 0, 0, 0.5, 0, 0, -0.5, 1, 0, 0.5, 1, 0], 3));
  geometry.setIndex([0, 1, 2, 2, 1, 3]);
  const seeds = new Float32Array(count * 4);
  for (let i = 0; i < seeds.length; i++) seeds[i] = Math.random();
  geometry.setAttribute("seed", new THREE.InstancedBufferAttribute(seeds, 4));
  geometry.instanceCount = 0;
  const box = isRain ? 44 : 36;
  const height = isRain ? 26 : 22;
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: { value: 0 },
      uCam: { value: new THREE.Vector3() },
      uWind: { value: new THREE.Vector2() },
      uLight: { value: 1 },
    },
    vertexShader: /* glsl */ `
      attribute vec4 seed;
      uniform float uTime;
      uniform vec3 uCam;
      uniform vec2 uWind;
      uniform float uLight;
      varying vec2 vUv;
      varying float vAlpha;
      const float BOX = ${box.toFixed(1)};
      const float HEIGHT = ${height.toFixed(1)};
      void main() {
        float speed = ${isRain ? "9.0 + seed.w * 3.0" : "1.0 + seed.w * 0.6"};
        vec3 vel = vec3(uWind.x * ${isRain ? "4.0" : "2.2"}, -speed, uWind.y * ${isRain ? "4.0" : "2.2"});
        vec3 p = seed.xyz * vec3(BOX, HEIGHT, BOX) + vel * uTime;
        ${isRain ? "" : "p.x += sin(uTime * 0.9 + seed.w * 40.0) * 0.6; p.z += cos(uTime * 0.7 + seed.x * 40.0) * 0.6;"}
        vec3 origin = uCam - vec3(BOX * 0.5, HEIGHT * 0.45, BOX * 0.5);
        vec3 world = origin + mod(p - origin, vec3(BOX, HEIGHT, BOX));
        vec3 toCam = normalize(uCam - world);
        ${isRain
          ? `vec3 along = normalize(vel);
             vec3 across = normalize(cross(along, toCam)) * 0.012;
             vec3 pos = world + across * position.x * 2.0 + along * position.y * 0.55;`
          : `vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), toCam));
             vec3 up = cross(toCam, right);
             float size = 0.035 + seed.w * 0.035;
             vec3 pos = world + (right * position.x + up * (position.y - 0.5)) * size;`}
        vUv = position.xy + vec2(0.5, 0.0);
        float dist = length(world - uCam);
        vAlpha = smoothstep(BOX * 0.5, BOX * 0.25, dist) * smoothstep(0.5, 2.0, dist);
        gl_Position = projectionMatrix * viewMatrix * vec4(pos, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform float uLight;
      varying vec2 vUv;
      varying float vAlpha;
      void main() {
        ${isRain
          ? "float a = (1.0 - abs(vUv.x * 2.0 - 1.0)) * vAlpha * 0.32; vec3 c = vec3(0.72, 0.76, 0.82);"
          : "float a = smoothstep(0.5, 0.2, length(vUv - vec2(0.5))) * vAlpha * 0.9; vec3 c = vec3(0.95, 0.96, 1.0);"}
        gl_FragColor = vec4(c * (0.12 + 0.88 * clamp(uLight, 0.0, 1.5)), a);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 5;
  let intensity = 0;
  return {
    mesh,
    setIntensity(value: number) {
      intensity = value;
      geometry.instanceCount = Math.floor(count * clamp(value, 0, 1));
      mesh.visible = geometry.instanceCount > 0;
    },
    update(time: number, cam: THREE.Vector3, wind: THREE.Vector2, strength: number, light: number) {
      material.uniforms.uTime.value = time;
      material.uniforms.uCam.value.copy(cam);
      material.uniforms.uWind.value.copy(wind).multiplyScalar(strength);
      material.uniforms.uLight.value = light;
      void intensity;
    },
    dispose() {
      geometry.dispose();
      material.dispose();
    },
  };
}
