'use client'
import Modal from '@/components/Modal'
import { useFormGuard } from '@/lib/unsaved-changes'
import { useEffect, useRef, useState } from 'react'
import {useCabinetSettings} from '@/components/CabinetSettings'
import { createClient } from '@/lib/supabase'
import { ReportRow, ReportFilters, Client, Matter, Profile, ACTIVITY_LABELS, ActivityType } from '@/types'
import {
  format, startOfMonth, endOfMonth, subMonths,
  startOfQuarter, endOfQuarter, subQuarters,
  startOfYear, endOfYear, subYears,
} from 'date-fns'
import { FileDown, FileSpreadsheet, Filter, ChevronDown, ChevronRight, FileText, X, Check, Trash2, FileBarChart2 } from 'lucide-react'
import toast from 'react-hot-toast'
import { useEscapeKey, submitOnCtrlEnter } from '@/lib/form-keys'
import PageHeader from '@/components/PageHeader'
import EmptyState from '@/components/EmptyState'
import { useLockedEntries, lockedMessage } from '@/lib/locked-entries'
import { useMounted } from '@/lib/use-mounted'
import { totalRecordedHours } from '@/lib/time-duration'

type GroupBy = 'none' | 'client' | 'matter'

const d = (x: Date) => format(x, 'yyyy-MM-dd')

/**
 * Готовые периоды для фильтра отчёта.
 *
 * Диапазон считается в момент нажатия, а не при загрузке страницы: вкладку
 * оставляют открытой на весь день, и «Этот месяц», посчитанный утром
 * 31 декабря, к вечеру 1 января был бы уже неверным.
 */
const PERIOD_PRESETS: { label: string; range: () => { from: string; to: string } }[] = [
  { label: 'Этот месяц',   range: () => { const n = new Date()
      return { from: d(startOfMonth(n)), to: d(endOfMonth(n)) } } },
  { label: 'Прошлый месяц', range: () => { const p = subMonths(new Date(), 1)
      return { from: d(startOfMonth(p)), to: d(endOfMonth(p)) } } },
  { label: 'Этот квартал', range: () => { const n = new Date()
      return { from: d(startOfQuarter(n)), to: d(endOfQuarter(n)) } } },
  { label: 'Прошлый квартал', range: () => { const p = subQuarters(new Date(), 1)
      return { from: d(startOfQuarter(p)), to: d(endOfQuarter(p)) } } },
  { label: 'Этот год',     range: () => { const n = new Date()
      return { from: d(startOfYear(n)), to: d(endOfYear(n)) } } },
  { label: 'Прошлый год',  range: () => { const p = subYears(new Date(), 1)
      return { from: d(startOfYear(p)), to: d(endOfYear(p)) } } },
]

function formatMoney(n: number) {
  return new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n)
}

function groupRows(rows: ReportRow[], groupBy: GroupBy): { key: string; label: string; sublabel?: string; rows: ReportRow[] }[] {
  if (groupBy === 'none') return [{ key: 'all', label: '', rows }]
  const groups: Record<string, { key: string; label: string; sublabel?: string; rows: ReportRow[] }> = {}
  for (const r of rows) {
    // Ключ — идентификатор, подпись — название: два дела с одинаковым названием
    // (или тёзки-доверители) иначе схлопнулись бы в одну строку отчёта
    const key = groupBy === 'client' ? r.client_id : r.matter_id
    if (!groups[key]) {
      groups[key] = {
        key,
        label: groupBy === 'client' ? r.client_name : r.matter_title,
        sublabel: groupBy === 'matter' ? r.client_name : undefined,
        rows: [],
      }
    }
    groups[key].rows.push(r)
  }
  return Object.values(groups)
}

export default function ReportsPage() {
  const {settings,ready:settingsReady,error:settingsError}=useCabinetSettings()
  const supabase = createClient()
  const [rows, setRows] = useState<ReportRow[]>([])
  const [clients, setClients] = useState<Client[]>([])
  const [matters, setMatters] = useState<(Matter & { clients: Client })[]>([])
  const [users, setUsers] = useState<Profile[]>([])
  const [loading, setLoading] = useState(false)
  const [searched, setSearched] = useState(false)
  const [groupBy, setGroupBy] = useState<GroupBy>('none')
  const [reportNo, setReportNo] = useState('')
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set())

  // Edit modal state
  const [editRow, setEditRow] = useState<ReportRow | null>(null)
  const [editForm, setEditForm] = useState({
    matter_id: '', work_date: '', hours: '', minutes: '',
    hourly_rate: '', activity_type: 'consultation' as ActivityType,
    description: '', is_billable: true, notes: '',
  })
  const [editSaving, setEditSaving] = useState(false)
  // Записи из подписанных и оплаченных актов — править нельзя
  const { locked } = useLockedEntries()

  // Границы периода зависят от «сегодня», а страница собирается заранее:
  // в полях и в подсветке готового периода их показываем только после
  // загрузки в браузере (см. src/lib/use-mounted.ts)
  const mounted = useMounted()
  const now = new Date()
  const reportRequest = useRef(0)
  const [filters, setFiltersState] = useState<ReportFilters>({
    date_from: format(startOfMonth(now), 'yyyy-MM-dd'),
    date_to: format(endOfMonth(now), 'yyyy-MM-dd'),
  })

  // Строки и реквизиты выгрузки должны относиться к одной выборке.
  function setFilters(update: React.SetStateAction<ReportFilters>) {
    reportRequest.current++
    setRows([])
    setSearched(false)
    setLoading(false)
    setFiltersState(update)
  }

  useEffect(() => {
    const params=new URLSearchParams(window.location.search)
    if(params.get('from')&&params.get('to'))setFilters(f=>({...f,client_id:params.get('client')||'',date_from:params.get('from')!,date_to:params.get('to')!}))
    Promise.all([
      supabase.from('clients').select('*').order('name'),
      supabase.from('matters').select('*, clients(*)').order('title'),
      supabase.from('profiles').select('*').order('full_name'),
    ]).then(([c, m, u]) => {
      setClients(c.data ?? [])
      setMatters((m.data ?? []) as (Matter & { clients: Client })[])
      setUsers(u.data ?? [])
    })
  }, [])

  const clientMatters = matters.filter(m =>
    !filters.client_id || m.client_id === filters.client_id
  )

  /**
   * Номер отчёта по умолчанию: «<номер соглашения>-ДДММ».
   *
   * Раньше номер собирался только из даты конца периода, поэтому все отчёты
   * за один и тот же период получали ОДИН номер — для всех доверителей сразу.
   * Номер соглашения делает его уникальным и сразу читаемым: видно, к какому
   * соглашению относится отчёт. Если соглашение не выбрано, остаётся дата.
   */
  const suggestedReportNo = (() => {
    const to = filters.date_to ?? format(new Date(), 'yyyy-MM-dd')
    const ddmm = to.slice(8, 10) + to.slice(5, 7)
    const agreement = matters.find(m => m.id === filters.matter_id)?.agreement_no
    return agreement ? `${agreement}-${ddmm}` : to.replace(/-/g, '').slice(2)
  })()

  // Пустое поле = взять подставленный номер
  const effectiveReportNo = reportNo.trim() || suggestedReportNo

  async function runReport() {
    const request = ++reportRequest.current
    setLoading(true)
    setRows([])
    setSearched(false)
    try {
      let q = supabase.from('report_view').select('*').order('work_date')

      if (filters.date_from) q = q.gte('work_date', filters.date_from)
      if (filters.date_to)   q = q.lte('work_date', filters.date_to)
      // Фильтруем по идентификаторам (миграция 011), а не по названиям: тёзки-доверители
      // и одноимённые дела иначе смешиваются, а переименование ломает выборку
      if (filters.client_id) q = q.eq('client_id', filters.client_id)
      if (filters.matter_id) q = q.eq('matter_id', filters.matter_id)
      if (filters.user_id)   q = q.eq('user_id', filters.user_id)
      if (filters.activity_type) q = q.eq('activity_type', filters.activity_type)
      if (filters.is_billable !== undefined) q = q.eq('is_billable', filters.is_billable)

      const { data, error } = await q
      if (request !== reportRequest.current) return
      if (error) { toast.error('Не удалось получить данные. Проверьте связь и попробуйте снова') }
      else { setRows(data ?? []); setSearched(true) }
    } catch {
      if (request === reportRequest.current) {
        toast.error('Не удалось получить данные. Проверьте связь и попробуйте снова')
      }
    } finally {
      if (request === reportRequest.current) setLoading(false)
    }
  }

  function openEdit(row: ReportRow) {
    const actNo = locked.get(row.id)
    if (actNo) { toast.error(lockedMessage(actNo)); return }
    const h = Math.floor(row.duration_min / 60)
    const m = row.duration_min % 60
    setEditForm({
      matter_id: row.matter_id,
      work_date: row.work_date,
      hours: String(h),
      minutes: String(m),
      hourly_rate: String(row.hourly_rate),
      activity_type: row.activity_type,
      description: row.description,
      is_billable: row.is_billable,
      notes: row.notes ?? '',
    })
    setEditRow(row)
  }

  async function saveEdit() {
    if (!editRow) return
    if (!editForm.matter_id) { toast.error('Выберите дело'); return }
    const dmin = parseInt(editForm.hours || '0') * 60 + parseInt(editForm.minutes || '0')
    if (!Number.isInteger(dmin) || dmin <= 0) { toast.error('Укажите время'); return }
    if (dmin > 1440) { toast.error('Длительность одной записи не может превышать 24 часа'); return }
    if (!Number.isFinite(parseFloat(editForm.hourly_rate)) || parseFloat(editForm.hourly_rate) < 0) { toast.error('Укажите корректную ставку'); return }
    setEditSaving(true)
    try {
      const { data: { user }, error: authError } = await supabase.auth.getUser()
      if (authError || !user) { toast.error('Не удалось проверить вход. Попробуйте снова.'); return }
      const { error } = await supabase.from('time_entries').update({
        matter_id: editForm.matter_id,
        work_date: editForm.work_date,
        duration_min: dmin,
        hourly_rate: parseFloat(editForm.hourly_rate),
        activity_type: editForm.activity_type,
        description: editForm.description,
        is_billable: editForm.is_billable,
        notes: editForm.notes || null,
      }).eq('id', editRow.id).select('id').single()
      if (error) { toast.error('Ошибка: ' + error.message) }
      else { toast.success('Запись обновлена'); setEditRow(null); runReport() }
    } catch {
      toast.error('Не удалось сохранить запись. Проверьте соединение и попробуйте снова.')
    } finally {
      setEditSaving(false)
    }
  }

  async function deleteEdit() {
    if (!editRow) return
    if (!confirm('Удалить запись?')) return
    const deleteReason=window.prompt('Причина удаления записи:')
    if(!deleteReason?.trim())return
    const { error } = await supabase.rpc('delete_time_entry',{p_id:editRow.id,p_reason:deleteReason.trim()})
    if (error) { toast.error('Ошибка удаления') }
    else { toast.success('Удалено'); setEditRow(null); runReport() }
  }

  function toggleGroup(key: string) {
    setCollapsedGroups(prev => {
      const next = new Set(prev)
      next.has(key) ? next.delete(key) : next.add(key)
      return next
    })
  }

  async function handleExcelExport() {
    if (rows.length === 0) { toast.error('Нет данных для выгрузки — сначала сформируйте отчёт'); return }
    try {
      const { exportToExcel } = await import('@/lib/reports')
      await exportToExcel(rows, `Отчёт №${effectiveReportNo}`)
      toast.success('Excel сохранён')
    } catch (e) {
      console.error('Excel export error:', e)
      toast.error('Ошибка Excel: ' + (e instanceof Error ? e.message : String(e)))
    }
  }

  async function handlePDFExport() {
    if(!settingsReady){toast.error(settingsError||'Дождитесь загрузки настроек кабинета');return}
    if (rows.length === 0) { toast.error('Нет данных для выгрузки — сначала сформируйте отчёт'); return }
    try {
      const { exportToPDF } = await import('@/lib/reports')
      const client = clients.find(c => c.id === filters.client_id)
      const matter = matters.find(m => m.id === filters.matter_id)

      const title = `Отчёт №${effectiveReportNo}`

      exportToPDF(rows, title, undefined, {
        settings,
        agreementNo: matter?.agreement_no ?? undefined,
        agreementDate: matter?.agreement_date,
        taskNo: matter?.task_no,
        clientName: client?.name,
        matterTitle: matter?.title,
        dateFrom: filters.date_from,
        dateTo: filters.date_to,
      })
    } catch (e) {
      console.error('PDF export error:', e)
      toast.error('Ошибка PDF: ' + (e instanceof Error ? e.message : String(e)))
    }
  }

  async function handleWordExport() {
    if(!settingsReady){toast.error(settingsError||'Дождитесь загрузки настроек кабинета');return}
    if (rows.length === 0) { toast.error('Нет данных для выгрузки — сначала сформируйте отчёт'); return }
    try {
      const { exportToWord } = await import('@/lib/reports')
      const client = clients.find(c => c.id === filters.client_id)
      const matter = matters.find(m => m.id === filters.matter_id)
      const title = `Отчёт №${effectiveReportNo}`

      await exportToWord(rows, title, {
        settings,
        agreementNo: matter?.agreement_no ?? undefined,
        agreementDate: matter?.agreement_date,
        taskNo: matter?.task_no,
        clientName: client?.name,
        matterTitle: matter?.title,
        dateFrom: filters.date_from,
        dateTo: filters.date_to,
      })
      toast.success('Документ Word сохранён')
    } catch (e) {
      console.error('Word export error:', e)
      toast.error('Ошибка Word: ' + (e instanceof Error ? e.message : String(e)))
    }
  }

  const totalHours = totalRecordedHours(rows)
  const totalBillable = rows.filter(r => r.is_billable).reduce((s, r) => s + Number(r.amount), 0)
  const groups = groupRows(rows, groupBy)

  const fmtDate = (d: string) => format(new Date(d), 'dd.MM.yy')


  // Esc закрывает открытую форму или модалку — см. src/lib/form-keys.ts
  const guardEdit=useFormGuard(!!editRow, editForm)
  const closeEdit=()=>guardEdit(()=>setEditRow(null))
  useEscapeKey(!!editRow, closeEdit)

  return (
    <div className="p-4 md:p-7">
      <PageHeader title="Отчёты" icon={FileBarChart2}>
        {searched && rows.length > 0 && (
          <>
            <button onClick={handleExcelExport} className="btn-secondary">
              <FileSpreadsheet className="w-4 h-4" /> Excel
            </button>
            <button onClick={handleWordExport} className="btn-secondary">
              <FileText className="w-4 h-4" /> Word
            </button>
            <button onClick={handlePDFExport} className="btn-secondary">
              <FileDown className="w-4 h-4" /> PDF
            </button>
          </>
        )}
      </PageHeader>

      {/* Filters */}
      <div className="card mb-5">
        <div className="flex items-center gap-2 mb-4 text-navy-400 text-sm">
          <Filter className="w-4 h-4" /> Фильтры
        </div>

        {/* Готовые периоды: почти все отчёты запрашиваются за месяц, квартал
            или год, а даты приходилось вбивать вручную каждый раз */}
        <div className="flex flex-wrap gap-2 mb-4">
          {PERIOD_PRESETS.map(p => {
            const { from, to } = p.range()
            const active = mounted && filters.date_from === from && filters.date_to === to
            return (
              <button key={p.label} type="button"
                onClick={() => setFilters(f => ({ ...f, date_from: from, date_to: to }))}
                className={`tap px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                  active
                    ? 'bg-gold-500/10 border-gold-600/50 text-gold-400'
                    : 'bg-navy-800 border-navy-700 text-navy-300 hover:text-navy-100'
                }`}>
                {p.label}
              </button>
            )
          })}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-3 md:gap-4 mb-4">
          <div>
            <label className="label">Дата с</label>
            <input type="date" className="input" value={mounted ? (filters.date_from ?? '') : ''}
              onChange={e => setFilters(f => ({ ...f, date_from: e.target.value }))} />
          </div>
          <div>
            <label className="label">Дата по</label>
            <input type="date" className="input" value={mounted ? (filters.date_to ?? '') : ''}
              onChange={e => setFilters(f => ({ ...f, date_to: e.target.value }))} />
          </div>
          <div>
            <label className="label">Доверитель</label>
            <select className="select" value={filters.client_id ?? ''}
              onChange={e => setFilters(f => ({ ...f, client_id: e.target.value || undefined, matter_id: undefined }))}>
              <option value="">Все доверители</option>
              {clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          <div>
            <label className="label">Дело</label>
            <select className="select" value={filters.matter_id ?? ''}
              onChange={e => setFilters(f => ({ ...f, matter_id: e.target.value || undefined }))}>
              <option value="">Все дела</option>
              {clientMatters.map(m => <option key={m.id} value={m.id}>{m.title}</option>)}
            </select>
          </div>
          <div>
            <label className="label">Исполнитель</label>
            <select className="select" value={filters.user_id ?? ''}
              onChange={e => setFilters(f => ({ ...f, user_id: e.target.value || undefined }))}>
              <option value="">Все</option>
              {users.map(u => <option key={u.id} value={u.id}>{u.full_name}</option>)}
            </select>
          </div>
          <div>
            <label className="label">Вид работы</label>
            <select className="select" value={filters.activity_type ?? ''}
              onChange={e => setFilters(f => ({ ...f, activity_type: (e.target.value || undefined) as ActivityType }))}>
              <option value="">Все виды</option>
              {(Object.entries(ACTIVITY_LABELS) as [ActivityType, string][]).map(([v, l]) =>
                <option key={v} value={v}>{l}</option>)}
            </select>
          </div>
          <div>
            <label className="label">Оплачиваемость</label>
            <select className="select"
              value={filters.is_billable === undefined ? '' : String(filters.is_billable)}
              onChange={e => setFilters(f => ({ ...f, is_billable: e.target.value === '' ? undefined : e.target.value === 'true' }))}>
              <option value="">Все</option>
              <option value="true">Оплачиваемые</option>
              <option value="false">Неоплачиваемые</option>
            </select>
          </div>
          <div>
            <label className="label">Группировка</label>
            <select className="select" value={groupBy}
              onChange={e => setGroupBy(e.target.value as GroupBy)}>
              <option value="none">Без группировки</option>
              <option value="client">По доверителю</option>
              <option value="matter">По делу</option>
            </select>
          </div>
          <div className="md:col-span-2">
            <label className="label">Номер отчёта</label>
            <input className="input" value={reportNo} placeholder={suggestedReportNo}
              onChange={e => setReportNo(e.target.value)} />
            <p className="text-xs text-navy-400 mt-1">
              Оставьте пустым — подставится «{suggestedReportNo}»
              {filters.matter_id ? ' (номер соглашения и день с месяцем)' : ''}
            </p>
          </div>
        </div>
        <div className="flex gap-3">
          <button onClick={runReport} disabled={loading} className="btn-primary">
            {loading ? 'Загрузка...' : 'Сформировать'}
          </button>
          {filters.matter_id && searched && rows.length > 0 && (
            <button onClick={handlePDFExport} className="btn-secondary text-xs">
              <FileDown className="w-3.5 h-3.5" /> Отчёт PDF
            </button>
          )}
        </div>
      </div>

      {/* Summary */}
      {searched && (
        <div className="grid grid-cols-2 md:grid-cols-3 gap-3 md:gap-4 mb-4 md:mb-5">
          <div className="stat-card">
            <p className="text-xs text-navy-400">Записей</p>
            <p className="text-2xl font-semibold text-navy-100">{rows.length}</p>
          </div>
          <div className="stat-card">
            <p className="text-xs text-navy-400">Итого часов</p>
            <p className="text-2xl font-semibold text-navy-100">{totalHours.toFixed(2)}</p>
          </div>
          <div className="stat-card">
            <p className="text-xs text-navy-400">К оплате</p>
            <p className="text-2xl font-semibold text-navy-100">{formatMoney(totalBillable)} ₽</p>
          </div>
        </div>
      )}

      {/* Results */}
      {searched && rows.length === 0 && (
        <div className="card">
          <EmptyState icon={Filter} title="По этим условиям ничего не найдено"
            description="Попробуйте другой период — кнопки быстрого выбора над фильтрами — или снимите часть условий." />
        </div>
      )}

      {searched && rows.length > 0 && (
        <>
        <p className="text-xs text-navy-400 mb-2">
          💡 <span className="hidden md:inline">Двойной клик по строке — редактировать запись</span>
          <span className="md:hidden">Нажмите на запись — редактировать</span>
        </p>
        <div className="space-y-4">
          {groups.map(group => {
            const collapsed = collapsedGroups.has(group.key)
            const groupHours = totalRecordedHours(group.rows)
            const groupAmount = group.rows.filter(r => r.is_billable).reduce((s, r) => s + Number(r.amount), 0)

            return (
              <div key={group.key} className="card p-0 overflow-hidden">
                {/* Group header */}
                {groupBy !== 'none' && (
                  <button
                    onClick={() => toggleGroup(group.key)}
                    className="w-full flex items-center justify-between px-5 py-3
                               bg-navy-800/50 hover:bg-navy-800 transition-colors border-b border-navy-700/50">
                    <div className="flex items-center gap-3">
                      {collapsed
                        ? <ChevronRight className="w-4 h-4 text-navy-300" />
                        : <ChevronDown className="w-4 h-4 text-navy-300" />}
                      <div className="text-left">
                        <p className="text-sm font-semibold text-navy-200">{group.label}</p>
                        {group.sublabel && <p className="text-xs text-navy-300">{group.sublabel}</p>}
                      </div>
                    </div>
                    <div className="flex items-center gap-6 text-xs text-navy-400">
                      <span>{group.rows.length} записей</span>
                      <span>{groupHours.toFixed(2)} ч</span>
                      <span className="text-navy-100 font-semibold">{formatMoney(groupAmount)} ₽</span>
                    </div>
                  </button>
                )}

                {/* Group rows — table (desktop) */}
                {!collapsed && (
                  <div className="hidden md:block overflow-x-auto lg:overflow-x-visible">
                    <table className="w-full text-xs min-w-[800px] table-sticky">
                      <thead>
                        <tr className="border-b border-navy-800">
                          {['№','Дата','Доверитель','Дело','Вид работы','Описание','Часов','Ставка','Сумма','Исполнитель'].map(h => (
                            <th key={h} className="text-left px-3 py-2.5 text-navy-300 font-medium whitespace-nowrap">{h}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {group.rows.map((r, i) => (
                          <tr key={r.id} onDoubleClick={() => openEdit(r)} className="border-b border-navy-800/40 table-row-hover cursor-pointer" title="Двойной клик — редактировать">
                            <td className="px-3 py-2 text-navy-400">{i+1}</td>
                            <td className="px-3 py-2 num text-navy-400 whitespace-nowrap">{fmtDate(r.work_date)}</td>
                            <td className="px-3 py-2 text-navy-300 max-w-[120px] truncate">{r.client_name}</td>
                            <td className="px-3 py-2 text-navy-300 max-w-[130px] truncate">{r.matter_title}</td>
                            <td className="px-3 py-2">
                              <span className="badge-gold">{ACTIVITY_LABELS[r.activity_type]}</span>
                            </td>
                            <td className="px-3 py-2 text-navy-300 max-w-[180px] truncate">{r.description}</td>
                            <td className="px-3 py-2 text-right num text-navy-300">{Number(r.hours).toFixed(2)}</td>
                            <td className="px-3 py-2 text-right num text-navy-400">{formatMoney(r.hourly_rate)}</td>
                            <td className="px-3 py-2 text-right num whitespace-nowrap">
                              {r.is_billable
                                ? <span className="text-navy-100">{formatMoney(r.amount)} ₽</span>
                                : <span className="text-navy-400">—</span>}
                            </td>
                            <td className="px-3 py-2 text-navy-300 truncate max-w-[100px]">{r.performed_by}</td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot>
                        <tr className="border-t-2 border-navy-700 bg-navy-800/30">
                          <td colSpan={6} className="px-3 pt-2 pb-2 text-right text-navy-400 font-medium">
                            {groupBy !== 'none' ? 'Итого по группе:' : 'Итого:'}
                          </td>
                          <td className="px-3 pt-2 pb-2 text-right num font-semibold text-navy-200">
                            {groupHours.toFixed(2)}
                          </td>
                          <td />
                          <td className="px-3 pt-2 pb-2 text-right num font-semibold text-navy-100">
                            {formatMoney(groupAmount)} ₽
                          </td>
                          <td />
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                )}

                {/* Group rows — card list (mobile) */}
                {!collapsed && (
                  <div className="md:hidden">
                    {group.rows.map(r => (
                      <div key={r.id}
                        onClick={() => openEdit(r)}
                        className="p-3 border-b border-navy-800/40 active:bg-navy-800/60 transition-colors">
                        <div className="flex items-start justify-between gap-2 mb-1.5">
                          <div className="min-w-0">
                            <p className="text-navy-200 text-sm font-medium truncate">{r.client_name}</p>
                            <p className="text-navy-300 text-xs truncate">{r.matter_title}</p>
                          </div>
                          <span className="text-navy-400 num text-xs whitespace-nowrap flex-shrink-0">
                            {fmtDate(r.work_date)}
                          </span>
                        </div>
                        <div className="flex items-center gap-2 mb-1.5">
                          <span className="badge-gold text-xs">{ACTIVITY_LABELS[r.activity_type]}</span>
                          <span className="text-navy-400 num text-xs">{Number(r.hours).toFixed(2)} ч</span>
                        </div>
                        <p className="text-navy-300 text-xs mb-2 line-clamp-2">{r.description}</p>
                        <div className="flex items-center justify-between pt-2 border-t border-navy-800/60">
                          <span className="text-navy-300 text-xs truncate">{r.performed_by}</span>
                          <span className="num text-sm">
                            {r.is_billable
                              ? <span className="text-navy-100 font-semibold">{formatMoney(r.amount)} ₽</span>
                              : <span className="text-navy-400">—</span>}
                          </span>
                        </div>
                      </div>
                    ))}
                    <div className="px-3 py-2.5 flex items-center justify-between bg-navy-800/30 text-xs">
                      <span className="text-navy-400 font-medium">
                        {groupBy !== 'none' ? 'Итого по группе:' : 'Итого:'} {groupHours.toFixed(2)} ч
                      </span>
                      <span className="text-navy-100 num font-semibold">{formatMoney(groupAmount)} ₽</span>
                    </div>
                  </div>
                )}
              </div>
            )
          })}

          {/* Grand total for grouped view */}
          {groupBy !== 'none' && (
            <div className="card flex justify-end gap-8 py-3">
              <span className="text-sm text-navy-400">Всего часов:
                <strong className="text-navy-200 ml-2">{totalHours.toFixed(2)}</strong>
              </span>
              <span className="text-sm text-navy-400">Итого к оплате:
                <strong className="text-navy-100 ml-2">{formatMoney(totalBillable)} ₽</strong>
              </span>
            </div>
          )}
        </div>
        </>
      )}

      {/* Edit modal */}
      {editRow && (
<Modal open onClose={closeEdit} title="Редактировать запись">
            <div className="p-6 grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="md:col-span-2">
                <label className="label">Дело *</label>
                <select className="select" value={editForm.matter_id}
                  onChange={e => setEditForm(f => ({ ...f, matter_id: e.target.value }))}>
                  <option value="">— выберите —</option>
                  {matters.map(m => (
                    <option key={m.id} value={m.id}>{m.clients?.name} / {m.title}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="label">Дата *</label>
                <input type="date" className="input" value={editForm.work_date}
                  onChange={e => setEditForm(f => ({ ...f, work_date: e.target.value }))} />
              </div>
              <div>
                <label className="label">Вид работы</label>
                <select className="select" value={editForm.activity_type}
                  onChange={e => setEditForm(f => ({ ...f, activity_type: e.target.value as ActivityType }))}>
                  {(Object.entries(ACTIVITY_LABELS) as [ActivityType, string][]).map(([v, l]) =>
                    <option key={v} value={v}>{l}</option>)}
                </select>
              </div>
              <div>
                <label className="label">Часов *</label>
                <input type="number" min="0" inputMode="numeric" className="input" value={editForm.hours}
                  onChange={e => setEditForm(f => ({ ...f, hours: e.target.value }))} />
              </div>
              <div>
                <label className="label">Минут</label>
                <select className="select" value={editForm.minutes}
                  onChange={e => setEditForm(f => ({ ...f, minutes: e.target.value }))}>
                  {[0,15,30,45].map(m => <option key={m} value={m}>{m}</option>)}
                </select>
              </div>
              <div className="md:col-span-2">
                <label className="label">Ставка, руб./ч. *</label>
                <input step="0.01" type="number" inputMode="decimal" className="input" value={editForm.hourly_rate}
                  onChange={e => setEditForm(f => ({ ...f, hourly_rate: e.target.value }))} />
              </div>
              <div className="md:col-span-2">
                <label className="label">Описание *</label>
                <textarea className="input resize-none" rows={3} value={editForm.description}
                  onChange={e => setEditForm(f => ({ ...f, description: e.target.value }))} />
              </div>
              <div className="md:col-span-2">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" className="w-4 h-4 accent-gold-500" checked={editForm.is_billable}
                    onChange={e => setEditForm(f => ({ ...f, is_billable: e.target.checked }))} />
                  <span className="text-sm text-navy-300">Оплачиваемо</span>
                </label>
              </div>
            </div>
            <div className="px-6 pb-[calc(1.5rem_+_env(safe-area-inset-bottom))] flex gap-3">
              <button onClick={saveEdit} disabled={editSaving} className="btn-primary">
                <Check className="w-4 h-4" /> {editSaving ? 'Сохраняю...' : 'Сохранить'}
              </button>
              <button onClick={closeEdit} className="btn-secondary">Отмена</button>
              <button onClick={deleteEdit} className="btn-secondary text-red-400 hover:bg-red-900/20 ml-auto">
                <Trash2 className="w-4 h-4" /> Удалить
              </button>
            </div>
        </Modal>
      )}
    </div>
  )
}
