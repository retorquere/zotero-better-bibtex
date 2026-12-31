import EDTF, { defaults } from 'edtf'
import { toEnglishOrdinal } from './text'
defaults.offset = false
import edtfy from 'edtfy'

// declare const dump: (msg: string) => void
// function dump(...msg) { console.log(...msg) }

import monthsMap from '../gen/dateparser-months.json' with { type: 'json' }
const Month = new class {
  #no = {
    january: 1,
    february: 2,
    march: 3,
    april: 4,
    may: 5,
    june: 6,
    july: 7,
    august: 8,
    september: 9,
    october: 10,
    november: 11,
    december: 12,
    spring: 13,
    summer: 14,
    autumn: 15,
    winter: 16,
  }
  #any: RegExp
  public english: string

  constructor() {
    // new RegExp(`(?<=^|\\P{L})${word}(?=\\P{L}|$)`, 'gu');
    // https://github.com/retorquere/zotero-better-bibtex/issues/1513
    this.english = `(?<=^|\\P{L})(${this.anyof(Object.values(monthsMap))})(?=\\P{L}|$)`
    this.#any = new RegExp(`(?:(?<=^|\\P{L})de\\s+)?(?<=^|\\P{L})(${this.anyof(Object.keys(monthsMap))})[.]?(?=\\P{L}|$)(?:\\s+de(?=\\P{L}|$))?`, 'ugi')
  }

  private anyof(names: string[]) {
    names = names.map(name => name.normalize('NFC'))
    names = [...(new Set(names))].sort((a, b) => b.length - a.length)
    return `(${names.join('|')})`
  }

  no(name: string): number {
    return this.#no[name.toLowerCase()] as number
  }

  toEnglish(date: string): string {
    return date
      .normalize('NFC')
      .replace(this.#any, (m, month: string) => (monthsMap[month.toLowerCase()] as string) || month)
      .toLowerCase()
  }
}

import { getLocaleDateOrder } from '../submodules/zotero-utilities/date'

type SeasonID = 1 | 2 | 3 | 4

export interface DateFlags {
  uncertain?: boolean
  approximate?: boolean
  edtf?: string
  verbatim?: string
  orig?: RichDate
}

export interface OrigDate extends Omit<DateFlags, 'orig'> {
  type: null
  orig: RichDate
}

export interface SimpleDate extends DateFlags {
  type: 'date'
  year: number
  month?: number
  day?: number
  hour?: number
  minute?: number
  seconds?: number
  offset?: number
}

export interface OpenDate extends DateFlags {
  type: 'open'
}

export interface VerbatimDate extends DateFlags {
  type: 'verbatim'
  verbatim: string
}

export interface SeasonDate extends DateFlags {
  type: 'season'
  season: SeasonID
  year: number
}

export interface CenturyDate extends DateFlags {
  type: 'century'
  century: number
}

export interface IntervalDate extends DateFlags {
  type: 'interval'
  from: RichDate
  to: RichDate
}

export interface ListDate extends DateFlags {
  type: 'list'
  dates: RichDate[]
}

export type RichDate =
  | SimpleDate
  | OpenDate
  | VerbatimDate
  | SeasonDate
  | CenturyDate
  | IntervalDate
  | ListDate
  | OrigDate

export type OptionalRichDate = RichDate | undefined

const Season = new class {
  private ranges = [
    [13, 14, 15, 16],
    [21, 22, 23, 24], // Astronomical / Location-Independent Seasons
    [25, 26, 27, 28], // Spring, Summer, Autumn, Winter (Northern Hemisphere)
    [29, 30, 31, 32], // Spring, Summer, Autumn, Winter (Southern Hemisphere)
    [33, 34, 35, 36], // Quarter 1 through Quarter 4 (3 months each)
    [37, 38, 39], // Quadrimester 1 through Quadrimester 3 (4 months each)
    [40, 41], // Semestral 1 (First 6 months / H1), Semestral 2 (Second 6 months / H2)
  ]

  public fromMonth(month: number | null | undefined): SeasonID | undefined {
    if (typeof month !== 'number') return undefined

    for (const range of this.ranges) {
      if (range.includes(month)) return (month - range[0]) + 1 as SeasonID
    }

    return undefined
  }

  public seasonize(date: RichDate): RichDate {
    const season = 'month' in date ? this.fromMonth(date.month) : undefined
    return (date.type === 'date' && typeof season === 'number')
      ? { type: 'season', season, year: date.year, orig: date.orig, uncertain: date.uncertain, approximate: date.approximate }
      : date
  }
}

function flagged(v: boolean | { value: number }): boolean | number {
  return typeof v === 'boolean' ? v : v?.value
}

function normalize_edtf(date: any): OptionalRichDate {
  if (!date) return

  const type = date.type.replace('_', '')
  switch (type) {
    case 'Date':
    case 'Year': {
      let [year, month, day, hour, minute, seconds] = date.values
      if (typeof month === 'number') month += 1
      return {
        type: 'date',
        year,
        month,
        day,
        hour,
        minute,
        seconds,
        offset: date.offset,
        approximate: !!(flagged(date.approximate) || flagged(date.unspecified)),
        uncertain: !!flagged(date.uncertain),
      }
    }

    case 'Interval': {
      const [min, max] = date.values
      if (!min || !max) return
      return { type: 'interval', from: normalize_edtf(min)!, to: normalize_edtf(max)! }
    }

    case 'Season': {
      const [year, month] = date.values
      if (typeof Season.fromMonth(month) !== 'number') {
        // eslint-disable-next-line no-restricted-syntax
        Zotero.debug(`better-bibtex: normalize EDTF: ${JSON.stringify(date)} has unexpected season ${month}`)
        return
      }
      return Season.seasonize({
        type: 'date',
        year,
        month,
      })
    }

    case 'List': {
      return {
        type: 'list',
        dates: date.values.map(normalize_edtf).filter(Boolean),
      }
    }

    case 'Century': {
      return {
        type: 'century',
        century: date.values[0],
      }
    }
  }

  // eslint-disable-next-line no-restricted-syntax
  Zotero.debug(`better-bibtex: normalize EDTF: failed to normalize ${type} ${JSON.stringify(date)}`)
}

function upgrade_edtf(date: string): string {
  return date
    .replace(/unknown/g, '')
    .replace(/u/g, 'X')
    .replace(/(\?~)|(~\?)/g, '%')
    .replace(/open/g, '')
    .replace(/\.\./g, '')
    .replace(/y/g, 'Y')
    .replace(/^(\d{2})--$/, '$1XX')
}

function is_valid_month(month: number | undefined, allowseason: boolean): boolean {
  if (typeof month !== 'number') return false
  if (month >= 1 && month <= 12) return true
  if (allowseason && Season.fromMonth(month)) return true

  return false
}

function has_valid_month(date: RichDate) {
  return date.type === 'date' && is_valid_month(date.month, true)
}

function is_valid_date(date: RichDate) {
  if (date.type !== 'date') return true
  if (typeof date.year !== 'number') return false
  date = { ...date }
  if (typeof date.month === 'number' && Season.fromMonth(date.month)) {
    if (typeof date.day !== 'undefined') return false
    date.month = 1
  }
  const d = new Date(`${date.year}-${date.month || 1}-${date.day || 1}`)
  return (d instanceof Date) && !isNaN(d as unknown as number)
}

// swap day/month for our American friends
function swap_day_month(date: SimpleDate, fix_only = false): SimpleDate {
  if (!date.day) return date

  if (!is_valid_month(date.month, false) && is_valid_month(date.day, false)) return { ...date, month: date.day, day: date.month }
  if (!fix_only && getLocaleDateOrder() === 'mdy' && is_valid_month(date.day, false)) return { ...date, month: date.day, day: date.month }
  return date
}

const re = {
  //  1486/1487
  Yy: /^(?<date1>\d{4,})\/(?<date2>\d{2})$/,

  // '30-Mar-2020', '30 Mar 2020',
  dMy: new RegExp(`^(?<day>\\d+)(\\s+|-)(?<month>${Month.english})(\\s+|-)(?<year>\\d+)$`, 'ui'),

  // February 28, 1969
  Mdy: new RegExp(`^(?<month>${Month.english})\\s+(?<day>\\d+)[\\s]\\s*(?<year>\\d+)$`, 'ui'),

  ydm: /^(?<year>\d{3,})([\s\p{P}])(?<month>\d{1,2})(?:\2(?<day>\d{1,2}))?$/u,
  dmy: /^(?<day>\d{1,2})([\s\p{P}])(?<month>\d{1,2})(?:\2(?<year>\d{3,}))$/u,
  my: /^(?<month>\d{1,2})(\s+|\p{P}+)(?<year>\d{3,})$/u,
  ym: /^(?<year>\d{3,})(\s+|\p{P}+)(?<month>\d{1,2})$/u,

  // https://forums.zotero.org/discussion/73729/name-and-year-import-issues-with-new-nasa-ads
  nasa: {
    dash: /^(?<date>-?\d+)-00-00$/,
    slash: /^(?<date>-?\d+)\/00\/00$/,
    ym: /^(?<date>-?\d+-\d+)-00$/,
  },

  My: new RegExp(`^(?<month>${Month.english})(?:\\p{P}+|\\s+)(?<year>\\d+)$`, 'ui'),
  yM: new RegExp(`^(?<year>\\d+)(?:\\p{P}+|\\s+)(?<month>${Month.english})$`, 'ui'),

  // '[origdate] date' and '[origdate]'
  orig_date: /^\[(?<orig>.+?)\]\s*(?<date>.*)$/,
  // 'date [origdate]'
  date_orig: /^(?<date>.+?)\s*\[(?<orig>.+)\]$/,

  // 747 'jan 20-22 1977'
  M_d_d_y: new RegExp(`^(?<month>${Month.english})\\s+(?<day1>\\d+)(?:--|-|\u2013)(?<day2>\\d+)[, ]\\s*(?<year>\\d+)$`, 'ui'),

  // #747: January 30–February 3, 1989
  M_d_M_d_y: new RegExp(`^(?<month1>${Month.english})\\s+(?<day1>\\d+)(?:--|-|\u2013)(?<month2>${Month.english})\\s+(?<day2>\\d+)[, ]\\s*(?<year>\\d+)$`, 'ui'),

  // #746: 22-26 June 2015, 29 June-1 July 2011
  d_M_d_M_y: new RegExp(`^(?<day1>\\d+)\\s*(?<month1>${Month.english})?(?:--|-|\u2013)\\s*(?<day2>\\d+)\\s+(?<month2>${Month.english})\\s+(?<year>\\d+)$`, 'ui'),

  // July-October 1985, September/October 2010
  M_M_y: new RegExp(`^(?<month1>${Month.english})(?:--|-|\u2013|/)(?<month2>${Month.english})(?:--|-|\u2013|\\s+)(?<year>\\d+)$`, 'ui'),

  // PubMed: 2004 Sep 11-17
  y_M_d_d: new RegExp(`^(?<year>\\d{3,})\\s+(?<month>${Month.english})\\s+(?<day1>\\d{1,2})(?:--|-|\u2013)(?<day2>\\d{1,2})$`, 'ui'),

  // PubMed: 2004 Aug 28-Sep 3, 2010 Sep-Oct, 2024 Jan-Feb 01, Ovid: 2010 January/February
  y_M_d_M_d: new RegExp(`^(?<year>\\d{3,})\\s+(?<month1>${Month.english})(?:\\s+(?<day1>\\d{1,2}))?(?:--|-|\u2013|/)(?<month2>${Month.english})(?:\\s+(?<day2>\\d{1,2}))?$`, 'ui'),

  // https://github.com/retorquere/zotero-better-bibtex/issues/1112
  pubmed: /^(?<day>\d{1,2})\s+(?<month>\d{1,2})\s*,\s*(?<year>\d{4,})$/,

  y: /^(?<year>-?\d{3,})$/,

  // https://github.com/retorquere/zotero-better-bibtex/issues/868
  y_M_d: new RegExp(`^(?<year>\\d{3,})\\s+(?<month>${Month.english})(?:\\s+(?<day>\\d+))$`, 'ui'),

  withtime: /(?:(?:\s*|T)(?<hour>\d{2}):(?<minute>\d{2})(?::(?<seconds>\d{2}(?:[.]\d+)?)\s*(?:Z|((?<offsetH>[+-]\d{2})|[+-][A-Z]+):?(?<offsetM>\d{2})?)?)?)?(?<doubt>[~?]*)$/,

  edtf: /^(?<year>\d{3,})[^\d]+(?<month>\d+)[^\d]+(?<day>\d+)[^\d]+(?<time>\d{2}:\d{2}(?::\d{2}(?:[.]\d+)?|$))(?<tz>.*?)/,
}

class DateParser {
  edtfy(date: string): string {
    if (!date) return ''
    try {
      return edtfy(date) as string
    }
    catch {
      return ''
    }
  }

  edtf(date: string): any {
    if (!date) return ''
    try {
      return EDTF(date)
    }
    catch {
      return ''
    }
  }

  parse(date: string, orig = ''): RichDate {
    const $date = this.#parse(date)
    const $orig = this.#parse(orig)
    if ($orig.type !== 'open') $date.orig = $orig
    return $date
  }

  #parse(value: string, options = { range: true, reparse: true }): RichDate {
    let $date: RichDate | undefined
    let $year: string
    let m: RegExpMatchArray | null

    const { reparse, range } = options

    value = (value || '').trim()

    if (range) {
      if (value.endsWith('/')) return { type: 'interval', from: this.#parse(value.slice(0, -1), { range: false, reparse }), to: { type: 'open' } }
      if (value.startsWith('/')) return { type: 'interval', from: { type: 'open' }, to: this.#parse(value.substring(1), { range: false, reparse }) }
    }

    if (value === 'today') {
      const now = new Date
      return { type: 'date', year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() }
    }

    if (!value) return { type: 'open' }

    // if (value.match(/[T ]/) && !(date = this.parseEDTF(value)).verbatim) return date

    const time_doubt: Partial<SimpleDate> = {}
    const date_only: string = value
      .replace(re.withtime, (...match) => {
        const { hour, minute, seconds, offsetH, offsetM, doubt } = match.pop()
        if (typeof hour === 'string') time_doubt.hour = parseInt(hour)
        if (typeof minute === 'string') time_doubt.minute = parseInt(minute)
        if (typeof seconds === 'string') time_doubt.seconds = parseFloat(seconds)
        if (typeof offsetH === 'string') time_doubt.offset = 60 * parseInt(offsetH)
        if (typeof offsetM === 'string') time_doubt.offset! += (offsetH[0] === '-' ? -1 : 1) * parseInt(offsetM)
        if (doubt && doubt.indexOf('~') >= 0) time_doubt.approximate = true
        if (doubt && doubt.indexOf('?') >= 0) time_doubt.uncertain = true
        return ''
      })
      .replace(/\s+/g, ' ')

    const english = reparse ? Month.toEnglish(date_only) : date_only

    if (m = english.match(re.Yy)) {
      const { date1, date2 } = m.groups!
      const year1 = parseInt(date1)
      const year2 = parseInt(date1.substring(0, 2) + date2)
      const month = parseInt(date2)

      if (month >= 1 && month <= 12) {
        return { type: 'date', year: year1, month }
      }

      return {
        type: 'interval',
        from: { type: 'date', year: year1 },
        to: { type: 'date', year: year2 },
      }
    }

    if (m = english.match(re.Mdy) || english.match(re.dMy)) {
      const { day: sday, month, year: syear } = m.groups!
      let day = parseInt(sday)
      let year = parseInt(syear)
      if (day > 31 && year < 31) [day, year] = [year, day]

      return Season.seasonize({
        type: 'date',
        year,
        month: Month.no(month),
        day,
        ...time_doubt,
      })
    }

    if (reparse && (m = value.match(re.nasa.dash) || value.match(re.nasa.slash) || value.match(re.nasa.ym))) {
      return this.#parse(m.groups!.date, { range: false, reparse: false })
    }

    if (m = english.match(re.My) || english.match(re.yM)) {
      return Season.seasonize({
        type: 'date',
        year: parseInt(m.groups!.year),
        month: Month.no(m.groups!.month),
        ...time_doubt,
      })
    }

    if (reparse && (m = value.match(re.orig_date) || value.match(re.date_orig))) {
      const { orig, date } = m.groups!
      const $orig: RichDate = this.#parse(orig, { range: false, reparse: false })

      return date
        ? { ...this.#parse(date, { range: false, reparse: false }), orig: $orig }
        : { type: null, orig: $orig }
    }

    if (reparse && (m = english.match(re.M_d_d_y))) {
      const { month, day1, day2, year } = m.groups!

      const from = this.#parse(`${month} ${day1} ${year}`, { range: false, reparse: false })
      const to = this.#parse(`${month} ${day2} ${year}`, { range: false, reparse: false })

      if (from.type === 'date' && to.type === 'date') return { type: 'interval', from, to }
    }

    // #747: January 30–February 3, 1989
    if (m = english.match(re.M_d_M_d_y)) {
      const { month1, day1, month2, day2, year } = m.groups!

      return {
        type: 'interval',
        from: Season.seasonize({ type: 'date', year: parseInt(year), month: Month.no(month1), day: parseInt(day1) }),
        to: Season.seasonize({ type: 'date', year: parseInt(year), month: Month.no(month2), day: parseInt(day2) }),
      }
    }

    // #746: 22-26 June 2015, 29 June-1 July 2011
    if (m = english.match(re.d_M_d_M_y)) {
      const { day1, month1, day2, month2, year } = m.groups!

      return {
        type: 'interval',
        from: Season.seasonize({ type: 'date', year: parseInt(year), month: Month.no(month1 || month2), day: parseInt(day1) }),
        to: Season.seasonize({ type: 'date', year: parseInt(year), month: Month.no(month2), day: parseInt(day2) }),
      }
    }

    // July-October 1985
    if (m = english.match(re.M_M_y)) {
      const { month1, month2, year } = m.groups!

      return {
        type: 'interval',
        from: Season.seasonize({ type: 'date', year: parseInt(year), month: Month.no(month1) }),
        to: Season.seasonize({ type: 'date', year: parseInt(year), month: Month.no(month2) }),
      }
    }

    // PubMed: 2004 Sep 11-17
    if (m = english.match(re.y_M_d_d)) {
      const { year, month, day1, day2 } = m.groups!

      return {
        type: 'interval',
        from: Season.seasonize({ type: 'date', year: parseInt(year), month: Month.no(month), day: parseInt(day1) }),
        to: Season.seasonize({ type: 'date', year: parseInt(year), month: Month.no(month), day: parseInt(day2) }),
      }
    }

    // PubMed: 2004 Aug 28-Sep 3, 2010 Sep-Oct. In 2024 Jan-Feb 01 the lone day is a placeholder
    if (m = english.match(re.y_M_d_M_d)) {
      const { year, month1, day1, month2, day2 } = m.groups!
      const days = day1 && day2

      return {
        type: 'interval',
        from: Season.seasonize({ type: 'date', year: parseInt(year), month: Month.no(month1), day: days ? parseInt(day1) : undefined }),
        to: Season.seasonize({ type: 'date', year: parseInt(year), month: Month.no(month2), day: days ? parseInt(day2) : undefined }),
      }
    }

    // these assume a sensible y/m/d format by default. There's no sane way to guess between y/d/m and y/m/d, and y/d/m is
    // just wrong. https://en.wikipedia.org/wiki/Date_format_by_country
    if (m = value.match(re.ydm) || date_only.match(re.dmy) || date_only.match(re.my) || date_only.match(re.ym)) {
      const { year, month, day } = m.groups!

      // #3322
      if (!day && year.length === 4 && month.length === 2 && month > '24' && year < ($year = `${year.substring(0, 2)}${month}`)) {
        return {
          type: 'interval',
          from: { type: 'date', year: parseInt(year) },
          to: { type: 'date', year: parseInt($year) },
        }
      }

      const parsed: SimpleDate = swap_day_month({
        type: 'date',
        year: parseInt(year),
        month: parseInt(month),
        day: day ? parseInt(day) : undefined,
        ...time_doubt,
      }, true)

      // if (!month && !day) return { type: 'date', year, ...time_doubt }
      if (!day && has_valid_month(parsed)) return Season.seasonize(parsed)
      if (is_valid_date(parsed)) return Season.seasonize(parsed)
    }

    // https://github.com/retorquere/zotero-better-bibtex/issues/1112
    if (m = date_only.match(re.pubmed)) {
      const { day, month, year } = m.groups!

      const parsed = swap_day_month({
        type: 'date',
        year: parseInt(year),
        month: parseInt(month),
        day: parseInt(day),
        ...time_doubt,
      })

      if (is_valid_date(parsed)) return Season.seasonize(parsed)
    }

    if (m = date_only.match(re.y)) {
      const { year } = m.groups!
      return Season.seasonize({ type: 'date', year: parseInt(year), ...time_doubt })
    }

    if ($date = this.parseEDTF(value, english)) return $date

    // https://github.com/retorquere/zotero-better-bibtex/issues/868
    if (m = english.match(re.y_M_d)) {
      const { year, month, day } = m.groups!
      const edtf = normalize_edtf(this.edtf(this.edtfy(`${day || ''} ${month} ${year}`.trim())))
      if (edtf) return edtf
    }

    if (range) {
      for (const sep of ['--', '-', '/', '_', '\u2013']) {
        const split = value.split(sep)
        if (split.length === 2) {
          const valid = (d: RichDate) => {
            switch (d.type) {
              case 'date':
              case 'season':
              case 'century':
                return 1
              case 'open':
                return 0
              default:
                return -10
            }
          }
          let dates = 0

          const from = this.#parse(split[0], { reparse: true, range: false })
          dates += valid(from)

          const to = this.#parse(split[1], { reparse: true, range: false })
          dates += valid(to)

          if (dates > 0) return { type: 'interval', from, to }
        }
      }
    }

    return { type: 'verbatim', verbatim: value }
  }

  parseEDTF(value: string, english: string): OptionalRichDate {
    // 2378 + 2275
    let date = value

    const m = date.match(re.edtf)
    if (m) {
      let { year, month, day, time, tz } = m.groups!
      year = year.padStart(4, '0')
      month = month.padStart(2, '0')
      day = day.padStart(2, '0')
      tz = (tz || '').replace(/\s/g, '')
      date = `${year}-${month}-${day}T${time}${tz}`
    }

    // https://github.com/inukshuk/edtf.js/issues/5
    const edtf = normalize_edtf(this.edtf(upgrade_edtf(date.replace(/_|--/, '/'))))
    if (edtf) return edtf

    return normalize_edtf(this.edtf(this.edtfy(english)))
  }
}

const parser = (new DateParser)

export function parse(date: string, orig = ''): RichDate {
  return parser.parse(date, orig)
}

function testEDTF(value: string): boolean {
  try {
    return EDTF(value, { level: 1 }) as boolean
  }
  catch {
    return false
  }
}

export function isEDTF(value: string, minuteLevelPrecision = false): boolean {
  value = upgrade_edtf(value)

  return testEDTF(value) || (minuteLevelPrecision && testEDTF(`${value}:00`))
}

export function dateToISO(date: RichDate): string {
  switch (date.type) {
    case 'verbatim':
      return date.verbatim

    case 'interval':
      return `${dateToISO(date.from)}/${dateToISO(date.to)}`.replace(/^[/]$/, '')

    case 'date': {
      if (typeof date.year !== 'number') return ''

      let iso = `${date.year}`.padStart(4, '0')

      if (typeof date.month === 'number') {
        const month = `${date.month}`.padStart(2, '0')
        iso += `-${month}`
        if (date.day) {
          const day = `${date.day}`.padStart(2, '0')
          iso += `-${day}`
        }
      }
      return iso
    }

    default:
      throw new Error(`failed to convert ${date.type} to ISO`)
  }
}

export function strToISO(str: string): string {
  return dateToISO(parse(str))
}

export function century(n: number | string): string {
  const ordinal = toEnglishOrdinal(n)
  return ordinal ? `${ordinal} century` : `${n}`
}

function selectstart(date: RichDate): RichDate {
  switch (date.type) {
    case 'list':
      return selectstart(date.dates.find(d => d.type !== 'open') || date.dates[0])
    case 'interval':
      return selectstart([date.from, date.to].find(d => d.type !== 'open') || [date.from, date.to].find(d => d) || { type: 'open' })
    default:
      return date
  }
}
export function start(date: OptionalRichDate): OptionalRichDate {
  if (!date) return

  const orig: OptionalRichDate = 'orig' in date && date.orig ? date.orig : undefined
  if (!date.type) {
    return orig ? { type: null, orig: selectstart(orig) } : undefined
  }

  return orig ? { ...selectstart(date), orig: selectstart(orig) } : selectstart(date)
}

export function simplify(date: OptionalRichDate): OptionalRichDate {
  if (!date) return
  if (!date.type) return simplify(date.orig)
  if (date.type === 'interval') return simplify({ type: 'list', dates: [date.from, date.to] })
  if (date.type === 'list') return date.dates.map(simplify).find(d => d && d.type && d.type !== 'open' && d.type !== 'verbatim')
  return date.type === 'open' ? undefined : date
}
