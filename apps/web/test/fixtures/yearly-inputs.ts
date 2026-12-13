import type { BirthInput } from '@xuanxue/bazi'

const dates = [
  { year: 1999, month: 12, day: 31 },
  { year: 2000, month: 1, day: 1 },
  { year: 2000, month: 2, day: 29 },
  { year: 1984, month: 2, day: 4 },
  { year: 1992, month: 8, day: 18 },
  { year: 2023, month: 2, day: 15, calendar: 'lunar', isLeapMonth: true },
  { year: 2020, month: 4, day: 1, calendar: 'lunar', isLeapMonth: true },
] as const
const times = [null, { hour: 0, minute: 0 }, { hour: 23, minute: 59 }, { hour: 10, minute: 30 }]
export const inputs: BirthInput[] = dates.flatMap((date) =>
  times.flatMap((time) =>
    (['male', 'female'] as const).map(
      (gender): BirthInput => ({
        calendar: 'solar',
        ...date,
        time,
        gender,
        location: { city: 'beijing' },
        trueSolarTime: gender === 'female',
      }),
    ),
  ),
)
