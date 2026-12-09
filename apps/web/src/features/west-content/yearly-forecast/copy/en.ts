import type { YearlyForecastCopy } from './types.ts'

export const COPY: YearlyForecastCopy = {
  seo: {
    title: '2027 Astrology Predictions & Personal Year Forecast (Free)',
    description:
      'Free 2027 forecast: your personal year number and the theme of each month from your date of birth, plus the 2027 transits and Mercury retrogrades in your chart when you add a birth time and place.',
  },
  crumb: '2027 Astrology Predictions',
  h1: '2027 Astrology Predictions and Personal Year Forecast',
  intro:
    'Enter your date of birth to see your 2027 personal year and the rhythm of all twelve months. Add your birth time and place to see which areas of your chart the major 2027 transits and Mercury retrogrades fall in.',
  form: {
    label: '2027 forecast',
    date: 'Date of birth',
    time: 'Time of birth (optional, 24-hour)',
    place: 'Place of birth (optional)',
    placePlaceholder: 'Start typing a town or city',
    placeClear: 'Clear place',
    placeTypeMore: 'Type at least two letters, then choose your town or the nearest larger one.',
    placeNone: 'No matching places. Try the nearest larger town.',
    placeLoading: 'Looking up places…',
    placeFailed: 'Places could not be loaded. Check your connection and try again.',
    optionalHint:
      'Your date of birth is enough for your personal year and months. Add both your birth time and place to see your 2027 transits as well.',
    errors: {
      date: 'Enter a valid date of birth.',
      dateRange: 'Enter a date between 1900 and today.',
      time: 'Enter a 24-hour time (hour 0–23, minute 0–59), or leave both boxes blank.',
    },
    browserNote: 'Calculated in your browser. No sign-up needed.',
    submit: 'See my 2027 forecast',
  },
  result: {
    yearTitle: 'Your {year} personal year',
    yearRing: 'Personal year {value}',
    yearRingMaster: 'Personal year {master}, read as {value}',
    yearMasterNote:
      '{label} shows both numbers: {master} is a master number that some numerologists read on its own, while this forecast reads it through its single-digit root, Personal Year {value}.',
    yearTheme: 'Theme: {theme}',
    monthsTitle: 'Your 2027 month by month',
    monthsLead:
      'Each month carries its own personal month number. Read it as the tone of that month within your year.',
    monthCell: '{month}: personal month {value}, {keyword}',
    monthCellMaster: '{month}: personal month {master} (read as {value}), {keyword}',
    monthsMasterNote:
      'Months marked 11/2 or 22/4 show a master number with the single-digit root used for its keyword.',
    skyTitle: 'Planets in your chart in 2027',
    skyLead:
      'Where Jupiter, Saturn, Uranus, Neptune and Pluto move in 2027, and which houses of your birth chart they pass through. Each house is traditionally linked with an area of life, such as home, work or relationships.',
    skyCols: ['Planet', 'Sign', 'Dates', 'Houses in your chart'],
    allYear: 'All year',
    fromDate: 'From {date}',
    untilDate: 'Until {date}',
    dateRange: '{from} to {to}',
    backByRetrograde: '(returns while retrograde)',
    retroTitle: 'Mercury retrograde in your chart',
    retroLead:
      'The three Mercury retrograde periods of 2027, the signs Mercury appears to move back through, and the houses of your chart where each one starts and ends.',
    retroCols: ['Dates', 'Signs', 'Houses (start → end)'],
    skyNote: 'Dates are shown in your device’s time zone. Houses use the Placidus system.',
    skyNoteHighLatitude:
      'Dates are shown in your device’s time zone. For birthplaces above 66° latitude, whole-sign houses are used instead of Placidus.',
    skyNeedsBirth:
      'Add both your birth time and place above and calculate again to see which areas (houses) of your chart Jupiter, Saturn and the outer planets cross in 2027, and where Mercury retrograde falls.',
    engineFailed: 'The calculation could not be loaded. Check your connection and try again.',
    loading: 'Calculating…',
    unlockLead:
      'Want to go deeper? The full numerology reading explores your core numbers, including your Life Path, and how they connect with your personal year.',
    unlockLeadAnnual:
      'Your 2027 report goes through your year by key themes and month by month, with the Mercury retrograde windows, and adds your transit houses when you include your birth time and place.',
  },
  article: {
    title: 'How the 2027 forecast is worked out',
    sections: [
      {
        heading: 'Your 2027 personal year number',
        body: 'In numerology, your personal year comes from your birth month, your birth day and the calendar year. Each part is reduced to a single digit and the three are added and reduced again. The result marks where 2027 sits in a nine-year cycle. It runs from 1 to 9: 1 is traditionally linked with beginnings, 5 with change and 9 with completion. A total of 11, 22 or 33 is a master number, shown with its single-digit root (such as 22/4) and read through that root.\n\nThe year of birth is not used, so everyone who shares your birthday (month and day) has the same personal year. Your personal year runs from January 1 to December 31 on this site.',
      },
      {
        heading: 'Personal months: the rhythm inside the year',
        body: 'Each month adds its own number to your personal year number, so the twelve months of 2027 step through the cycle one at a time. In traditional numerology, a personal month 1 inside a quieter year is often linked with starting something small, while a personal month 9 is associated with wrapping up and clearing space.\n\nThe twelve numbers are prompts for planning and reflection, not predictions of specific events.',
      },
      {
        heading: 'The 2027 sky in brief',
        body: 'Saturn and Neptune both spend all of 2027 in Aries, Uranus is in Gemini and Pluto in Aquarius. Jupiter starts the year in Leo and moves into Virgo in late July. Mercury turns retrograde three times: from February into early March, from June into early July, and through most of October.\n\nWhich areas of life these transits highlight in astrology depends on where they fall in your birth chart. With your birth time and place, the houses they cross show which areas of life each one is traditionally linked with.',
      },
      {
        heading: 'Why the birth time and place help',
        body: 'Your personal year and months only need your date of birth, but astrological houses depend on the exact time and place of birth, because the horizon turns through all twelve houses each day. Without them, this page shows your numerology numbers only, and that part is complete even if you are unsure of your birth time.',
      },
    ],
  },
  faq: [
    {
      q: 'What is my personal year number for 2027?',
      a: 'Reduce your birth month, your birth day and 2027 (2 + 0 + 2 + 7 = 11, then 1 + 1 = 2) to single digits, add the three, and reduce again. Enter your date of birth above to get your number straight away.',
    },
    {
      q: 'Do I need my birth time?',
      a: 'No. Your personal year and personal months only need your date of birth. The birth time and place are optional, and both are needed to work out your 2027 transit houses.',
    },
    {
      q: 'When is Mercury retrograde in 2027?',
      a: 'Three times: around February 9 to March 3, June 10 to July 4, and October 7 to 28 (dates can shift by a day with your time zone). The Mercury retrograde calendar under Related tools gives the exact times.',
    },
    {
      q: 'Is this a prediction of what will happen?',
      a: 'No. Numerology and astrology describe traditional themes for reflection and planning. They do not predict specific events, and they are not medical, legal or financial advice.',
    },
  ],
  linksTitle: 'Related tools',
  sample: {
    show: 'View a full sample report',
    hide: 'Hide sample report',
    title: 'Sample 2027 report',
    notice:
      'This sample was generated from fictional birth details (May 15, 1990, 10:30, Lisbon), then checked against the chart data and corrected. It is not your report; yours is generated from your own birth details.',
    loading: 'Loading the sample…',
    failed: 'The sample could not be loaded. Try again later.',
  },
  attribution: {
    before: 'Place names and coordinates from ',
    middle: ', licensed under ',
    after: '.',
  },
}
