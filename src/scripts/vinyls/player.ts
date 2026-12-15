export interface Track {
  id: string
  title: string
  artist: string
  track: string
  audio: string
  audioStart: number
  cover: string
}

interface Channel {
  element: HTMLAudioElement
  gain?: GainNode
  started: boolean
  level: number
  pauseTimer?: number
}

const FADE = 0.08
const SILENCE = 0.001

// Volume is driven by scroll, so every track is routed through a GainNode:
// iOS Safari ignores `audio.volume`, but honours Web Audio gain.
export class Player {
  enabled = false

  private context?: AudioContext
  private channels = new Map<string, Channel>()
  private current?: string

  constructor(private tracks: Track[]) {
    document.addEventListener('visibilitychange', () => {
      if (!this.context || !this.enabled) return
      if (document.hidden) void this.context.suspend()
      else void this.context.resume()
    })
  }

  // Must run inside a user gesture: browsers only unlock audio on
  // click/tap/keypress, never on scroll.
  enable() {
    this.context ??= new AudioContext()
    void this.context.resume()
    this.enabled = true

    for (const track of this.tracks) {
      const channel = this.channel(track)
      if (channel.element.paused) {
        void channel.element
          .play()
          .then(() => {
            if (channel.level <= SILENCE) channel.element.pause()
          })
          .catch(() => {})
      }
    }
  }

  disable() {
    this.enabled = false
    this.current = undefined
    for (const channel of this.channels.values()) {
      channel.level = 0
      this.fadeOut(channel)
    }
  }

  preload(index: number) {
    const track = this.tracks[index]
    if (track) this.channel(track).element.preload = 'auto'
  }

  setLevels(levels: number[]) {
    if (!this.enabled || !this.context) return

    let loudest: Track | undefined
    let loudestLevel = SILENCE

    this.tracks.forEach((track, index) => {
      const level = levels[index] ?? 0
      const existing = this.channels.get(track.id)

      if (level <= SILENCE) {
        if (existing) {
          existing.level = 0
          this.fadeOut(existing)
        }
        return
      }

      const channel = this.channel(track)
      channel.level = level
      window.clearTimeout(channel.pauseTimer)
      channel.pauseTimer = undefined

      if (!channel.started) {
        channel.element.currentTime = track.audioStart
        channel.started = true
      }
      if (channel.element.paused) void channel.element.play().catch(() => {})

      // Squared so the fade feels even to the ear rather than front-loaded.
      channel.gain?.gain.setTargetAtTime(
        level * level,
        this.context!.currentTime,
        FADE,
      )

      if (level > loudestLevel) {
        loudest = track
        loudestLevel = level
      }
    })

    if (loudest && loudest.id !== this.current) {
      this.current = loudest.id
      this.announce(loudest)
    }
  }

  private fadeOut(channel: Channel) {
    if (channel.element.paused || channel.pauseTimer) return
    if (this.context && channel.gain) {
      channel.gain.gain.setTargetAtTime(0, this.context.currentTime, FADE)
    }
    channel.pauseTimer = window.setTimeout(() => {
      channel.element.pause()
      channel.pauseTimer = undefined
    }, FADE * 5000)
  }

  private channel(track: Track) {
    let channel = this.channels.get(track.id)
    if (!channel) {
      const element = new Audio()
      element.preload = 'none'
      element.loop = true
      element.src = track.audio
      channel = { element, started: false, level: 0 }
      this.channels.set(track.id, channel)
    }

    if (this.context && !channel.gain) {
      channel.gain = this.context.createGain()
      channel.gain.gain.value = 0
      this.context
        .createMediaElementSource(channel.element)
        .connect(channel.gain)
        .connect(this.context.destination)
    }

    return channel
  }

  private announce(track: Track) {
    if (!('mediaSession' in navigator)) return
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.track,
      artist: track.artist,
      album: track.title,
      artwork: [{ src: track.cover }],
    })
  }
}
