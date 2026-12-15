import { Player, type Track } from './player'

// Each record owns one scroll segment, split into phases (fractions of it):
// hold → disc slides out → plays → disc slides back → sleeve leaves.
const OUT_START = 0.1
const OUT_END = 0.4
const IN_START = 0.6
const IN_END = 0.85
const EXIT = 1 - IN_END

const SPIN_SPEED = 200 // deg/s, roughly 33⅓ rpm
const ROLL = 150 // deg the disc turns while sliding out

// Back to top rewinds all sleeves as one strip, slightly zoomed out, instead
// of replaying every record's scroll animation in reverse.
const REWIND_ZOOM = 0.92
const REWIND_ZOOM_DURATION = 350
const REWIND_LANDING = 500
const REWIND_KEYS = new Set([' ', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'])

const clamp = (value: number) => Math.min(1, Math.max(0, value))
const ease = (t: number) =>
  t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3)
// Zero velocity and acceleration at both ends, so it blends into other motion.
const smootherstep = (t: number) => t * t * t * (t * (t * 6 - 15) + 10)

// Asymmetric ease-in-out: a cubic ease-in up to TURN, then a quartic ease-out
// at the same speed, so the landing is longer and softer than the take-off.
const TURN = 0.4
const TURN_PROGRESS = (4 * TURN) / (3 + TURN)
const rewindEase = (t: number) =>
  t < TURN
    ? TURN_PROGRESS * Math.pow(t / TURN, 3)
    : TURN_PROGRESS +
      (1 - TURN_PROGRESS) * (1 - Math.pow(1 - (t - TURN) / (1 - TURN), 4))
const phase = (p: number, start: number, end: number) =>
  ease(clamp((p - start) / (end - start)))

const root = document.querySelector<HTMLElement>('[data-vinyls]')
const data = document.getElementById('vinyls-data')

if (root && data) {
  const tracks: Track[] = JSON.parse(data.textContent ?? '[]')
  const player = new Player(tracks)
  const stage = root.querySelector<HTMLElement>('[data-stage]')!
  const list = root.querySelector<HTMLElement>('[data-records]')!
  const header = document.querySelector<HTMLElement>('body > header')
  const title = root.querySelector<HTMLElement>('[data-title]')
  const hint = root.querySelector<HTMLElement>('[data-hint]')
  const backToTop = root.querySelector<HTMLButtonElement>('[data-top]')
  const toggle = document.querySelector<HTMLButtonElement>('[data-sound]')
  const tocItems = [
    ...document.querySelectorAll<HTMLButtonElement>('[data-toc-item]'),
  ]
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')

  const records = [...root.querySelectorAll<HTMLElement>('[data-record]')].map(
    (element) => ({
      element,
      spin: element.querySelector<HTMLElement>('[data-spin]')!,
      out: 0,
      angle: 0,
      velocity: 0,
    }),
  )

  let frame = 0
  let lastTime = 0
  let levels: number[] = []
  // While jumping to another record, the records in between stay silent.
  let seekTarget: number | null = null
  let rewind: {
    start: number
    from: number
    to: number
    toTop: boolean
    duration: number
    outs: number[]
    top: number
    strip: number
  } | null = null

  const segment = () =>
    (root.offsetHeight - stage.offsetHeight) / (records.length - EXIT)

  const position = () => {
    const size = segment()
    const scrolled = -root.getBoundingClientRect().top
    return size > 0 ? Math.max(0, scrolled / size) : 0
  }

  const seek = (top: number) => {
    seekTarget = top
    scrollTo({ top, behavior: reducedMotion.matches ? 'instant' : 'smooth' })
    schedule()
  }

  const stopSeeking = () => {
    if (seekTarget === null) return
    seekTarget = null
    schedule()
  }

  const holdScroll = (event: Event) => event.preventDefault()
  const holdScrollKeys = (event: KeyboardEvent) => {
    if (REWIND_KEYS.has(event.key)) event.preventDefault()
  }

  const lockScroll = (locked: boolean) => {
    if (locked) {
      addEventListener('wheel', holdScroll, { passive: false })
      addEventListener('touchmove', holdScroll, { passive: false })
      addEventListener('keydown', holdScrollKeys)
    } else {
      removeEventListener('wheel', holdScroll)
      removeEventListener('touchmove', holdScroll)
      removeEventListener('keydown', holdScrollKeys)
    }
  }

  // Rewinds to the top of the page (`to` omitted), or to a record, landing
  // with its disc out and playing.
  const startRewind = (to?: number) => {
    if (rewind) return
    const sectionTop = root.getBoundingClientRect().top + scrollY
    const target =
      to === undefined ? 0 : sectionTop + (to + 0.5) * segment()
    if (reducedMotion.matches) return seek(target)

    // Where the strip stands now: the current sleeve, plus how far it has
    // already slid towards the next one.
    const t = position()
    const index = Math.min(records.length - 1, Math.floor(t))
    const from = Math.max(to ?? 0, index + phase(t - index, IN_END, 1))
    const toTop = to === undefined

    // On-screen distance between neighbouring sleeves while zoomed out,
    // mirroring the deck's `50svh + sleeve / 2 + 4rem` offset in CSS.
    const sleeve = records[0].element.querySelector<HTMLElement>('.deck')!
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize)
    const gap =
      (stage.offsetHeight / 2 + sleeve.offsetWidth / 2 + 4 * rem) * REWIND_ZOOM

    rewind = {
      start: performance.now(),
      from,
      to: to ?? 0,
      toTop,
      duration: Math.min(1700, 700 + (from - (to ?? 0)) * 110),
      outs: records.map(({ out }) => out),
      top: toTop ? sectionTop : 0,
      strip: (from - (to ?? 0)) * gap,
    }
    lockScroll(true)
    if (to !== undefined) player.preload(to)
    // The stage looks the same pinned anywhere in the section, so jumping now
    // is invisible once the title is hidden. Going to the top, the page waits
    // at the start of the section and the header slides in with transforms,
    // which move by fractions of a pixel, unlike the scroll position.
    if (toTop && title) title.style.opacity = '0'
    scrollTo({ top: toTop ? sectionTop : target, behavior: 'instant' })
    schedule()
  }

  const render = (time: number) => {
    frame = 0
    const dt = lastTime ? Math.min(0.05, (time - lastTime) / 1000) : 0
    lastTime = time

    const t = position()
    let current = Math.min(records.length - 1, Math.floor(t))
    let animating = false
    let rewound = false
    let shift = 0
    let zoom = 1
    let reveal = 1
    let layout = (index: number) => {
      const p = t - index
      return {
        y: p < 0 ? 1 - phase(p, -EXIT, 0) : -phase(p, IN_END, 1),
        out: phase(p, OUT_START, OUT_END) * (1 - phase(p, IN_START, IN_END)),
      }
    }

    if (rewind) {
      // Zoom out while the discs slide home, then travel back (starting halfway
      // through the zoom) along one curve that first moves the strip and then,
      // for its last stretch, the header, title and stage so the header slides in.
      // The zoom eases back in over the end of the travel. Going to a record
      // there's no header to bring in; its disc slides out as it lands instead.
      const { from, to, toTop, duration, outs, top, strip } = rewind
      const elapsed = time - rewind.start
      const end = REWIND_ZOOM_DURATION / 2 + duration
      const settle = easeOut(clamp(elapsed / REWIND_ZOOM_DURATION))
      const landing = smootherstep(
        clamp((elapsed - (end - REWIND_LANDING)) / REWIND_LANDING),
      )
      const travelled =
        rewindEase(clamp((elapsed - REWIND_ZOOM_DURATION / 2) / duration)) *
        (strip + top)
      const v =
        strip > 0 ? to + (from - to) * (1 - Math.min(1, travelled / strip)) : to

      zoom = 1 - (1 - REWIND_ZOOM) * (settle - landing)
      current = Math.round(v)
      layout = (index) => ({
        y: Math.max(-1, Math.min(1, index - v)),
        out: Math.min(
          1,
          outs[index] * (1 - settle) + (!toTop && index === to ? landing : 0),
        ),
      })
      shift = Math.max(0, travelled - strip)
      // The title sits at the top of the section, where the page waits during
      // the travel, so it stays hidden until it lands with the header.
      if (toTop) reveal = landing
      rewound = elapsed >= end
    }

    list.style.transform = zoom === 1 ? '' : `scale(${zoom.toFixed(4)})`
    for (const element of [header, title, stage]) {
      if (element) {
        element.style.transform =
          shift && !rewound ? `translateY(${shift.toFixed(2)}px)` : ''
      }
    }
    if (title) title.style.opacity = reveal < 1 ? reveal.toFixed(3) : ''

    levels = records.map((record, index) => {
      const { y, out } = layout(index)
      record.out = out

      const target = out > 0.98 && !reducedMotion.matches ? SPIN_SPEED : 0
      record.velocity += (target - record.velocity) * Math.min(1, dt * 3)
      if (record.velocity < 0.5) record.velocity = 0
      record.angle = (record.angle + record.velocity * dt) % 360
      if (record.velocity > 0) animating = true

      const { style } = record.element
      style.setProperty('--y', y.toFixed(4))
      style.setProperty('--out', out.toFixed(4))
      style.setProperty('--fade', (1 - Math.abs(y)).toFixed(4))
      record.element.toggleAttribute('data-offscreen', Math.abs(y) >= 1)
      record.element.toggleAttribute('data-current', index === current)

      const roll = reducedMotion.matches ? 0 : out * ROLL
      record.spin.style.transform = `rotate(${(roll + record.angle).toFixed(2)}deg)`

      return out
    })

    tocItems.forEach((item, index) => {
      item.toggleAttribute('data-ahead', index > current)
      if (index === current) item.setAttribute('aria-current', 'true')
      else item.removeAttribute('aria-current')
    })

    hint?.toggleAttribute('data-hidden', rewind !== null || t > OUT_START / 2)
    backToTop?.toggleAttribute(
      'data-visible',
      !rewind && t > records.length - EXIT - 0.1,
    )

    if (seekTarget !== null && Math.abs(scrollY - seekTarget) < 2) {
      seekTarget = null
    }
    if (seekTarget === null && !rewind) {
      player.preload(current)
      player.preload(current + 1)
      player.setLevels(levels)
    } else {
      player.setLevels(levels.map(() => 0))
    }

    if (rewound) {
      // The header, title and stage were shifted by exactly this distance, so
      // swapping the transforms for the real scroll position looks identical.
      const toTop = rewind?.toTop
      rewind = null
      lockScroll(false)
      if (toTop) scrollTo({ top: 0, behavior: 'instant' })
      schedule()
    } else if (rewind || animating) schedule()
    else lastTime = 0
  }

  const schedule = () => {
    frame ||= requestAnimationFrame(render)
  }

  toggle?.addEventListener('click', () => {
    if (player.enabled) player.disable()
    else {
      player.enable()
      player.setLevels(levels)
    }
    toggle.setAttribute('aria-pressed', String(player.enabled))
  })

  tocItems.forEach((item, index) => {
    item.addEventListener('click', () => startRewind(index))
  })

  backToTop?.addEventListener('click', () => startRewind())

  addEventListener('scrollend', stopSeeking)
  for (const type of ['wheel', 'touchstart', 'keydown'] as const) {
    addEventListener(type, stopSeeking, { passive: true })
  }

  addEventListener('scroll', schedule, { passive: true })
  addEventListener('resize', schedule)
  reducedMotion.addEventListener('change', schedule)
  schedule()
  root.setAttribute('data-ready', '')
}
