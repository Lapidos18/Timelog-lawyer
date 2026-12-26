/** Report rows have exact minutes; older saved document rows may only have hours. */
export function recordedMinutes(row: { duration_min?: number | null; hours: number | string }) {
  return row.duration_min == null ? Number(row.hours) * 60 : Number(row.duration_min)
}

export function totalRecordedHours(rows: { duration_min?: number | null; hours: number | string }[]) {
  return rows.reduce((total, row) => total + recordedMinutes(row), 0) / 60
}
