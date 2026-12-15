// Generates the shared textures for /vinyls:
// - vinyl-base.webp: the smooth parts of a record (rim, lead-in, run-out, label area)
// - vinyl-grooves.webp: the grooved surface, lit from the top right
// - sleeve-wear.webp: edge and corner wear laid over every cover
//
// The page masks the grooves per record so the bands between tracks fall where
// they do on the real side. Run with `pnpm textures:vinyls`.

import { mkdir } from 'node:fs/promises'
import sharp from 'sharp'

const OUTPUT = new URL('../src/assets/vinyls/', import.meta.url)
const SIZE = 1024

// Direction the light comes from, in screen space (y points down): top right.
const LIGHT = -40 * (Math.PI / 180)
const LIGHT_X = Math.cos(LIGHT)
const LIGHT_Y = Math.sin(LIGHT)

// Radii as a fraction of the record's radius, after a 12" LP.
const LABEL = 0.32
const PLATEAU = 0.351 // edge of the raised label area
const LOCKED = 0.368 // locked groove
const MUSIC = 0.958 // first groove
const BEAD = 0.985 // inner edge of the raised rim

const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value))
const smoothstep = (edge0, edge1, value) => {
  const t = clamp((value - edge0) / (edge1 - edge0))
  return t * t * (3 - 2 * t)
}
const gaussian = (value, center, width) => Math.exp(-(((value - center) / width) ** 2))

const random = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

// Classic 2D gradient noise, roughly in [-1, 1].
const createNoise = (seed) => {
  const next = random(seed)
  const order = [...Array(256).keys()]
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(next() * (i + 1))
    ;[order[i], order[j]] = [order[j], order[i]]
  }
  const perm = new Uint8Array(512).map((_, i) => order[i & 255])
  const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10)
  const grad = (hash, x, y) => {
    const h = hash & 7
    const u = h < 4 ? x : y
    const v = h < 4 ? y : x
    return (h & 1 ? -u : u) + (h & 2 ? -2 * v : 2 * v)
  }

  return (x, y) => {
    const xi = Math.floor(x)
    const yi = Math.floor(y)
    const X = xi & 255
    const Y = yi & 255
    const xf = x - xi
    const yf = y - yi
    const u = fade(xf)
    const v = fade(yf)
    const a = perm[X] + Y
    const b = perm[X + 1] + Y
    const top = grad(perm[a], xf, yf) + u * (grad(perm[b], xf - 1, yf) - grad(perm[a], xf, yf))
    const bottom =
      grad(perm[a + 1], xf, yf - 1) +
      u * (grad(perm[b + 1], xf - 1, yf - 1) - grad(perm[a + 1], xf, yf - 1))
    return (top + v * (bottom - top)) / 2
  }
}

const fbm = (noise, x, y, octaves = 4) => {
  let sum = 0
  let amplitude = 1
  let total = 0
  for (let i = 0; i < octaves; i++) {
    sum += noise(x, y) * amplitude
    total += amplitude
    amplitude /= 2
    x *= 2
    y *= 2
  }
  return sum / total
}

const save = async (name, pixels, quality) => {
  await sharp(Buffer.from(pixels.buffer), {
    raw: { width: SIZE, height: SIZE, channels: 4 },
  })
    .webp({ quality, alphaQuality: 90, effort: 6 })
    .toFile(new URL(name, OUTPUT).pathname)
  console.log(`wrote src/assets/vinyls/${name}`)
}

// The music cut into the grooves, as brightness against the radius. Grooves are
// far finer than a pixel, so what shows is how loud each passage was: noise
// smoothed at a few scales, from a fraction of a pixel to a few dozen.
const SAMPLES = 1 << 16
const groove = (() => {
  const next = random(7)
  const white = Float64Array.from({ length: SAMPLES }, () => next() * 2 - 1)
  const blur = (source, radius) => {
    let data = source
    for (let pass = 0; pass < 3; pass++) {
      const sums = new Float64Array(SAMPLES + 1)
      for (let i = 0; i < SAMPLES; i++) sums[i + 1] = sums[i] + data[i]
      data = data.map((_, i) => {
        const from = Math.max(0, i - radius)
        const to = Math.min(SAMPLES, i + radius + 1)
        return (sums[to] - sums[from]) / (to - from)
      })
    }
    const mean = data.reduce((sum, value) => sum + value, 0) / SAMPLES
    const deviation = Math.sqrt(data.reduce((sum, value) => sum + (value - mean) ** 2, 0) / SAMPLES)
    return data.map((value) => (value - mean) / deviation)
  }
  const perPixel = SAMPLES / (SIZE / 2)
  const layers = [
    [0.5, 0.22],
    [1.5, 0.16],
    [5, 0.06],
    [24, 0.035],
  ].map(([pixels, weight]) => [blur(white, Math.round(pixels * perPixel)), weight])
  const values = Float64Array.from({ length: SAMPLES }, (_, i) =>
    clamp(0.5 + layers.reduce((sum, [layer, weight]) => sum + layer[i] * weight, 0)),
  )
  const sums = new Float64Array(SAMPLES + 1)
  for (let i = 0; i < SAMPLES; i++) sums[i + 1] = sums[i] + values[i]

  // Average over the pixel's radial footprint so the rings stay anti-aliased.
  return (from, to) => {
    const a = clamp(Math.floor(from * SAMPLES), 0, SAMPLES - 1)
    const b = clamp(Math.ceil(to * SAMPLES), a + 1, SAMPLES)
    return (sums[b] - sums[a]) / (b - a)
  }
})()

const forEachPixel = (callback) => {
  const pixels = new Uint8ClampedArray(SIZE * SIZE * 4)
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const [r, g, b, a] = callback(x + 0.5, y + 0.5)
      const i = (y * SIZE + x) * 4
      pixels[i] = r
      pixels[i + 1] = g
      pixels[i + 2] = b
      pixels[i + 3] = a
    }
  }
  return pixels
}

const polar = (x, y) => {
  const radius = SIZE / 2
  const dx = (x - radius) / radius
  const dy = (y - radius) / radius
  const u = Math.hypot(dx, dy)
  return {
    u,
    // Cosine between the radial direction and the light.
    facing: u ? (dx * LIGHT_X + dy * LIGHT_Y) / u : 0,
    alpha: clamp((1 - u) * radius + 0.5) * 255,
    pixel: 1 / radius,
  }
}

// A ridge or step catches the light on the side its slope faces.
const bevel = (u, center, width, facing, slope = 1) => {
  const t = (u - center) / width
  if (Math.abs(t) > 1) return 0
  const tilt = Math.sin(t * Math.PI) * slope
  return Math.max(0, tilt * facing) * (1 - t * t)
}

const vinylBase = () =>
  forEachPixel((x, y) => {
    const { u, facing, alpha } = polar(x, y)
    if (alpha === 0) return [0, 0, 0, 0]

    // Smooth vinyl is glossy: it mirrors a soft light where it faces it.
    let value = 9 + 7 * smoothstep(-0.2, 1, facing) * smoothstep(0.2, 0.9, u)

    // Raised rim: lit on its outer slope towards the light, on its inner
    // slope away from it, with a fine shadow where it meets the lead-in.
    value += 70 * bevel(u, 1 - (1 - BEAD) / 2, (1 - BEAD) / 2, facing)
    // The rim's edge is glossy enough to catch some light all the way around.
    value += 12 * gaussian(u, 0.995, 0.004)
    value -= 4 * gaussian(u, BEAD, 0.0025)
    // Two turns of the wide lead-in groove.
    value += (5 + 10 * Math.max(0, facing)) * (gaussian(u, 0.976, 0.0011) + gaussian(u, 0.967, 0.0011))

    // Locked groove and the step down from the label area.
    value += (6 + 14 * Math.max(0, facing)) * gaussian(u, LOCKED, 0.0012)
    value += 42 * bevel(u, PLATEAU, 0.006, -facing, -1)
    value -= 5 * gaussian(u, PLATEAU + 0.005, 0.002)

    value = clamp(value, 0, 255)
    return [value * 1.02, value, value * 0.97, alpha]
  })

const vinylGrooves = () =>
  forEachPixel((x, y) => {
    const { u, facing, alpha, pixel } = polar(x, y)
    if (alpha === 0) return [0, 0, 0, 0]

    const music = groove(u - pixel / 2, u + pixel / 2)
    // Grooves scatter light, so they read a touch lighter than smooth vinyl.
    const ambient = 13 + 6 * (music - 0.5)

    // Concentric grooves reflect a light as a beam through the center along
    // its direction, brighter on the near side. The music modulates the beam.
    const along = Math.abs(facing)
    const angle = Math.acos(Math.min(1, along))
    const near = facing > 0 ? 1 : 0.72
    const beam = near * (gaussian(angle, 0, 0.11) + 0.32 * gaussian(angle, 0, 0.42))
    const lit = beam * (0.3 + 0.7 * music) * (0.8 + 0.2 * u)

    return [
      clamp(ambient + 128 * lit * 1.03, 0, 255),
      clamp(ambient + 128 * lit, 0, 255),
      clamp(ambient + 128 * lit * 0.95, 0, 255),
      alpha,
    ]
  })

const sleeveWear = () => {
  const mottle = createNoise(11)
  const tooth = createNoise(12)
  const fibre = createNoise(13)
  const edges = createNoise(15)
  const next = random(16)

  // Faint scuffs from sliding the record in and out, mostly horizontal.
  const scuffs = Array.from({ length: 9 }, () => {
    const y = 0.08 + next() * 0.84
    const x = next() * 0.7
    return {
      x0: x,
      x1: x + 0.08 + next() * 0.3,
      y,
      tilt: (next() - 0.5) * 0.04,
      bend: (next() - 0.5) * 0.02,
      strength: 0.1 + next() * 0.18,
    }
  })

  const PAPER = [238, 232, 220]
  const GRIME = [62, 50, 38]

  return forEachPixel((px, py) => {
    const x = px / SIZE
    const y = py / SIZE
    const blotch = fbm(mottle, x * 4, y * 4) * 0.5 + 0.5
    // Board texture: the high points lose their ink first.
    const high = clamp(
      0.5 + fbm(tooth, x * 110, y * 110, 3) * 0.9 + fibre(x * 700, y * 90) * 0.35,
    )

    // Edges and corners rub against the shelf and the other records.
    const edge = Math.min(x, 1 - x, y, 1 - y)
    const along = edge === x || edge === 1 - x ? y : x
    const reach = 0.005 + 0.011 * clamp(0.5 + edges(along * 9, edge === x || edge === 1 - x ? 3 : 7))
    const corner = Math.min(
      Math.hypot(x, y),
      Math.hypot(1 - x, y),
      Math.hypot(x, 1 - y),
      Math.hypot(1 - x, 1 - y),
    )
    const rubbed = Math.max(
      (1 - smoothstep(0, reach, edge)) * 0.95,
      1 - smoothstep(0, 0.035 + 0.025 * blotch, corner),
    )

    let scuff = 0
    for (const s of scuffs) {
      if (x < s.x0 || x > s.x1) continue
      const t = (x - s.x0) / (s.x1 - s.x0)
      const line = s.y + s.tilt * t + s.bend * Math.sin(t * Math.PI)
      const fade = Math.sin(t * Math.PI)
      scuff = Math.max(scuff, s.strength * fade * gaussian(y, line, 0.0012))
    }

    // The ink flakes off in specks before it goes altogether.
    const flake = (amount) => clamp((amount * 1.3 - (1 - high)) / 0.3)
    const light = clamp(Math.max(0.03 + 0.03 * blotch, flake(rubbed) * 0.8, scuff))
    // Rubbing also leaves grime, which is what shows on light covers.
    const dark = clamp(0.02 * blotch + 0.07 * (1 - smoothstep(0, 0.05, edge)) * blotch)

    const alpha = 1 - (1 - light) * (1 - dark)
    const mix = (channel) =>
      (GRIME[channel] * dark * (1 - light) + PAPER[channel] * light) / alpha
    return [mix(0), mix(1), mix(2), alpha * 255]
  })
}

await mkdir(OUTPUT, { recursive: true })
await save('vinyl-base.webp', vinylBase(), 90)
await save('vinyl-grooves.webp', vinylGrooves(), 88)
await save('sleeve-wear.webp', sleeveWear(), 85)
