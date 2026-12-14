import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import * as cheerio from 'cheerio'

const PLAYER_ID = 30296
const BASE_URL = 'https://www.tenisdemesaparatodos.com'
const PROFILE_URL = `${BASE_URL}/jugadores_ficha.asp?codigo=${PLAYER_ID}`
const MATCHES_URL = `${BASE_URL}/matches.asp?player-id=${PLAYER_ID}`
const OUTPUT_PATH = new URL('../src/data/table-tennis.json', import.meta.url)
const MAX_PAGES = 50

const fetchPage = async (url, attempts = 3) => {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (compatible; lucaspiputto.com stats bot; +https://github.com/paiput/website)',
        },
      })
      if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`)
      // The site is served as ISO-8859-1
      return new TextDecoder('latin1').decode(await response.arrayBuffer())
    } catch (error) {
      if (attempt >= attempts) throw error
      await new Promise((resolve) => setTimeout(resolve, 2000 * attempt))
    }
  }
}

const clean = (text) => text.replace(/\s+/g, ' ').trim()

const toInt = (text) => {
  const match = text?.match(/[-+]?\d+/)
  return match ? Number.parseInt(match[0], 10) : null
}

// dd/mm/yyyy -> yyyy-mm-dd
const toIsoDate = (text) => {
  const match = text?.match(/(\d{2})\/(\d{2})\/(\d{4})/)
  return match ? `${match[3]}-${match[2]}-${match[1]}` : null
}

// Ordinals such as "17º" come through as "17?" because of the site's encoding
const fixOrdinals = (text) => text.replace(/(\d+)\?(?=\s)/g, '$1°')

const codeFromHref = (href) => toInt(href?.match(/codigo=(\d+)/)?.[1])

// "Piputto, Lucas (APV)" -> { name: 'Lucas Piputto', club: 'APV' }
const parsePlayerName = (text) => {
  const match = clean(text).match(/^(.*?),\s*(.*?)\s*(?:\((.*)\))?$/)
  if (!match) return { name: clean(text), club: null }
  const [, lastName, firstName, club] = match
  return { name: `${firstName} ${lastName}`.trim(), club: club ?? null }
}

const parseProfile = (html) => {
  const $ = cheerio.load(html)
  const text = clean($('body').text())

  const valueAfterLabel = (label) => {
    const cell = $('td')
      .filter((_, el) => clean($(el).text()) === label)
      .first()
    return cell.length ? clean(cell.next('td').text()) : null
  }

  const match = (regex) => text.match(regex)?.[1] ?? null

  const profile = {
    id: PLAYER_ID,
    name: clean($('title').text()).split(' - ').at(-1),
    rating: toInt(valueAfterLabel('Rating:')),
    division:
      $('img[src*="icono_puesto_"]')
        .attr('src')
        ?.match(/icono_puesto_(\w+)\.gif/)?.[1] ?? null,
    rankingPosition: toInt(valueAfterLabel('Posición en el ranking:')),
    lastRankingVariation: toInt(valueAfterLabel('Variación último ranking:')),
    club: valueAfterLabel('Club:'),
    joinedAt: toIsoDate(match(/Ingreso al circuito:\s*(\d{2}\/\d{2}\/\d{4})/)),
    podiums: {
      first: toInt(match(/1er puesto:\s*(\d+)/)),
      second: toInt(match(/2do puesto:\s*(\d+)/)),
      third: toInt(match(/3er puesto:\s*(\d+)/)),
      total: toInt(match(/Podios totales:\s*(\d+)/)),
    },
  }

  if (profile.rating === null || profile.rankingPosition === null) {
    throw new Error('Could not parse the player profile')
  }

  return profile
}

const parsePlayerRow = ($, row) => {
  const cells = $(row).children('td')
  const link = cells.eq(0).find('a')
  const score = (index) => {
    const value = clean(cells.eq(index).text())
    return /^\d+$/.test(value) ? Number(value) : null
  }

  return {
    id: codeFromHref(link.attr('href')),
    ...parsePlayerName(link.text() || cells.eq(0).text()),
    sets: [1, 2, 3, 4, 5].map(score),
    total: score(6),
    rating: toInt(clean(cells.eq(7).text())),
    ratingDelta: toInt(clean(cells.eq(8).text())) ?? 0,
  }
}

const parseMatches = (html) => {
  const $ = cheerio.load(`<table>${html}</table>`)
  const rows = $('body > table > tbody > tr, body > table > tr')

  const tournaments = []
  let tournament = null
  let stage = { division: null, round: null }
  let winner = null

  rows.each((_, row) => {
    const $row = $(row)
    const header = $row.find('.tournament-name')

    if (header.length) {
      const link = header.find('a')
      tournament = {
        id: codeFromHref(link.attr('href')),
        name: fixOrdinals(clean(link.text())),
        date: toIsoDate(header.text()),
        ratingDelta: toInt(clean($row.find('div[align="right"]').text())) ?? 0,
        matches: [],
      }
      tournaments.push(tournament)
      return
    }

    const cells = $row.children('td')
    const background = $row.attr('bgcolor')?.toLowerCase()

    if (cells.length === 1 && cells.attr('colspan') === '10') {
      const label = clean(cells.text())
      if (label) {
        const [division, round] = label.split('|').map(clean)
        stage = { division: division || null, round: round || null }
      }
      return
    }

    if (background === '#ffeaca') {
      winner = parsePlayerRow($, row)
      return
    }

    if (background === '#f4f4f4' && winner && tournament) {
      const loser = parsePlayerRow($, row)
      const won = winner.id === PLAYER_ID
      const me = won ? winner : loser
      const opponent = won ? loser : winner

      tournament.matches.push({
        division: stage.division,
        round: stage.round,
        won,
        score: [me.total, opponent.total],
        // Unplayed sets show up as "-" or as 0–0
        sets: me.sets
          .map((points, index) => [points, opponent.sets[index]])
          .filter(([a, b]) => a !== null && b !== null && a + b > 0),
        rating: me.rating,
        ratingDelta: me.ratingDelta,
        opponent: {
          id: opponent.id,
          name: opponent.name,
          club: opponent.club,
          rating: opponent.rating,
        },
      })
      winner = null
    }
  })

  return tournaments
}

const scrapeMatches = async () => {
  const expected = toInt(await fetchPage(`${MATCHES_URL}&count=1`)) ?? 0
  const pages = []

  for (let offset = 0; offset < MAX_PAGES; offset++) {
    const html = await fetchPage(`${MATCHES_URL}&offset=${offset}`)
    if (!html.trim()) break
    pages.push(html)
    const found = (html.match(/bgcolor="#FFEACA">/gi) ?? []).length
    if (found === 0) break
  }

  const tournaments = parseMatches(pages.join('\n'))
  const total = tournaments.reduce((sum, t) => sum + t.matches.length, 0)

  if (total !== expected) {
    throw new Error(`Expected ${expected} matches but parsed ${total}`)
  }

  return tournaments
}

const readPrevious = async () => {
  try {
    return JSON.parse(await readFile(OUTPUT_PATH, 'utf8'))
  } catch {
    return null
  }
}

const profile = parseProfile(await fetchPage(PROFILE_URL))
const tournaments = await scrapeMatches()
const previous = await readPrevious()

const data = { source: PROFILE_URL, profile, tournaments }
const unchanged =
  previous !== null &&
  isDeepStrictEqual({ ...previous, updatedAt: undefined }, {
    ...data,
    updatedAt: undefined,
  })

const output = {
  updatedAt: unchanged ? previous.updatedAt : new Date().toISOString(),
  ...data,
}

await mkdir(new URL('.', OUTPUT_PATH), { recursive: true })
await writeFile(OUTPUT_PATH, `${JSON.stringify(output, null, 2)}\n`)

const matchCount = tournaments.reduce((sum, t) => sum + t.matches.length, 0)
console.log(
  unchanged
    ? 'No changes since the last update.'
    : `Saved ${tournaments.length} tournaments and ${matchCount} matches.`,
)
