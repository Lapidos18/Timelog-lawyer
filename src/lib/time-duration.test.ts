import { it, expect } from 'vitest'
import { totalRecordedHours } from './time-duration'
import { specialistLines } from './act-doc'

it('суммирует точные минуты до округления по отчёту и специалисту', () => {
  const rows = Array.from({length: 6}, () => ({
    duration_min: 1, hours: 0.02, hourly_rate: 600, amount: 10, performed_by: 'Тест',
  }))
  expect(totalRecordedHours(rows)).toBe(0.1)
  expect(specialistLines(rows)).toEqual({
    lines: [{label:'Адвокат',rateKop:60000,hours100:10,amountKop:6000}],
    totalHours100: 10,
    totalKop: 6000,
  })
})
