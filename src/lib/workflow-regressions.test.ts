import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as React from 'react'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

// Маленький синхронный рендерер для сценариев страниц без DOM и новой зависимости.
// Проверяем обработчики настоящих компонентов и их результат, не копируя формулы.
const runtime = vi.hoisted(() => ({
  slots: [] as any[], cursor: 0, effects: [] as (() => unknown)[],
  client: null as any,
  success: vi.fn(), error: vi.fn(), info: vi.fn(),
}))
vi.mock('react', async importOriginal => {
  const actual = await importOriginal<typeof import('react')>()
  const same = (a: unknown[] | undefined, b: unknown[] | undefined) =>
    !!a && !!b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]))
  const memo = (factory: () => unknown, deps: unknown[]) => {
    const i = runtime.cursor++
    if (!runtime.slots[i] || !same(runtime.slots[i].deps, deps)) runtime.slots[i] = { deps, value: factory() }
    return runtime.slots[i].value
  }
  return {
    ...actual,
    useContext: (context: any) => context._currentValue,
    useState: (initial: any) => {
      const i = runtime.cursor++
      if (!(i in runtime.slots)) runtime.slots[i] = typeof initial === 'function' ? initial() : initial
      return [runtime.slots[i], (value: any) => {
        runtime.slots[i] = typeof value === 'function' ? value(runtime.slots[i]) : value
      }]
    },
    useRef: (initial: any) => memo(() => ({ current: initial }), []),
    useMemo: memo,
    useCallback: (fn: any, deps: unknown[]) => memo(() => fn, deps),
    useEffect: (effect: () => unknown, deps: unknown[]) => {
      const i = runtime.cursor++
      if (!runtime.slots[i] || !same(runtime.slots[i].deps, deps)) {
        runtime.slots[i]?.cleanup?.()
        runtime.slots[i] = { deps }
        runtime.effects.push(() => { runtime.slots[i].cleanup = effect() })
      }
    },
  }
})
vi.mock('@/lib/supabase', () => ({ createClient: () => runtime.client }))
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(window.location.search) }))
vi.mock('@/lib/locked-entries', () => ({ useLockedEntries: () => ({ locked: new Map() }), lockedMessage: () => '' }))
vi.mock('@/lib/form-keys', () => ({ useEscapeKey: () => {}, submitOnCtrlEnter: () => {} }))
vi.mock('@/lib/draft', () => ({ useDraft: () => {}, loadDraft: () => null, clearDraft: () => {} }))
vi.mock('@/lib/use-mounted', () => ({ useMounted: () => true }))
vi.mock('react-hot-toast', () => ({ default: Object.assign(runtime.info, { success: runtime.success, error: runtime.error }) }))

import TableView from '@/app/dashboard/journal/TableView'
import BackupPage from '@/app/dashboard/backup/page'
import FinancePage from '@/app/dashboard/finance/page'
import ReportsPage from '@/app/dashboard/reports/page'
import ReimbursementsPage from '@/app/dashboard/reimbursements/page'
import LoadError from '@/components/LoadError'
import { BACKUP_TABLES } from '../../scripts/backup-format.mjs'
import AccrualsBlock from '@/app/dashboard/matters/AccrualsBlock'
import { useFormGuard } from '@/lib/unsaved-changes'

const entry = {
  id: 'entry-1', matter_id: 'matter-1', user_id: 'user-1', work_date: '2026-10-05',
  duration_min: 15, hourly_rate: 8824, amount: 2206, activity_type: 'consultation',
  description: 'Тестовая консультация', is_billable: true, notes: null,
  matters: { id: 'matter-1', title: 'Тестовое дело', clients: { name: 'ООО «Пример»' } },
  profiles: { full_name: 'Тестовый исполнитель' },
}
const fixture: Record<string, any[]> = {
  clients: [{ id: 'client-1', name: 'ООО «Пример»' }],
  matters: [{ id: 'matter-1', client_id: 'client-1', title: 'Тестовое дело', hourly_rate: 8824 }],
  profiles: [{ id: 'user-1', full_name: 'Тестовый исполнитель', hourly_rate: 8824 }],
  time_entries: [entry], report_view: [entry], tax_settings: [],
}
type Reply = { data: any; error: null | { message: string } }
let replies: (table: string) => Reply | Promise<Reply>
const updates: any[] = []
const inserts: any[] = []
function makeClient() {
  return {
    rpc: async (name: string) => {
      if(name !== 'backup_snapshot') return {data:null,error:{message:'Неизвестная функция'}}
      const all=await Promise.all(BACKUP_TABLES.map(async (table:string)=>[table,await replies(table)] as const))
      const failed=all.find(([,r])=>r.error)
      return failed ? {data:null,error:failed[1].error} : {data:Object.fromEntries(all.map(([t,r])=>[t,r.data])),error:null}
    },
    auth: { getUser: async () => ({ data: { user: { id: 'user-1' } } }) },
    from: (table: string) => {
      let single = false
      const query: any = new Proxy({}, {
        get: (_, name) => {
          if (name === 'then') return (resolve: any, reject: any) => Promise.resolve(replies(table))
            .then(r => ({ ...r, data: single ? r.data?.[0] ?? null : r.data })).then(resolve, reject)
          if (name === 'single' || name === 'maybeSingle') return () => { single = true; return query }
          if (name === 'update') return (payload: unknown) => { updates.push({ table, payload }); return query }
          if (name === 'insert') return (payload: unknown) => { inserts.push({ table, payload }); return query }
          return () => query
        },
      })
      return query
    },
  }
}
function render(component: () => any) {
  runtime.cursor = 0
  let tree = component()
  // Page wrappers now provide the Suspense boundary required by query-string navigation.
  while (tree?.type === React.Suspense || typeof tree?.type === 'function') {
    tree = tree.type === React.Suspense ? tree.props.children : tree.type(tree.props)
  }
  return tree
}
async function effects() {
  for (const effect of runtime.effects.splice(0)) effect()
  for (let i = 0; i < 15; i++) await Promise.resolve()
}
function nodes(tree: any): any[] {
  if (!tree || typeof tree !== 'object') return []
  if (Array.isArray(tree)) return tree.flatMap(nodes)
  if (!React.isValidElement(tree)) return []
  const element = tree as React.ReactElement<any>
  if (element.props.open === false) return []
  return [element, ...nodes(element.props.children)]
}
function text(tree: any): string {
  if (tree === null || tree === undefined || typeof tree === 'boolean') return ''
  if (Array.isArray(tree)) return tree.map(text).join('')
  if (React.isValidElement(tree)) return (tree as React.ReactElement<any>).props.open === false
    ? '' : text((tree as React.ReactElement<any>).props.children)
  return typeof tree === 'object' ? '' : String(tree)
}
const button = (tree: any, name: string) => nodes(tree).find(n => n.type === 'button' && text(n).trim() === name)

describe('уменьшение стоимости в карточке дела', () => {
  async function reductionForm(reason: string) {
    const component = () => AccrualsBlock({ matterId: 'matter-1', onChanged: vi.fn() })
    let tree = render(component)
    await effects()
    tree = render(component)
    nodes(tree).find(n => n.type === 'select')!.props.onChange({ target: { value: 'reduction' } })
    tree = render(component)
    for (const [type, value] of [['date', '2026-10-31'], ['number', '294.25'], ['text', reason]]) {
      nodes(tree).find(n => n.type === 'input' && n.props.type === type)!.props.onChange({ target: { value } })
      tree = render(component)
    }
    await button(tree, 'Уменьшить стоимость').props.onClick()
  }

  it('сохраняет отрицательное начисление с причиной, не создаёт платёж', async () => {
    await reductionForm('Уменьшение стоимости услуг за прошлый месяц')
    expect(inserts).toEqual([{ table: 'matter_accruals', payload: {
      matter_id: 'matter-1', accrual_date: '2026-10-31', amount: -294.25,
      description: 'Уменьшение стоимости услуг за прошлый месяц', created_by: 'user-1',
    } }])
  })

  it('отклоняет уменьшение без причины', async () => {
    await reductionForm('  ')
    expect(inserts).toEqual([])
    expect(runtime.error).toHaveBeenCalledWith('Укажите причину уменьшения стоимости')
  })
})
const taxToggle = (tree: any) => nodes(tree).find(n => n.type === 'label' && text(n).includes('+НДФЛ 15%'))
  ?.props.children.find((n: any) => n?.type === 'input')

beforeEach(() => {
  for (const slot of runtime.slots) slot?.cleanup?.()
  runtime.slots = []; runtime.cursor = 0; runtime.effects = []
  vi.clearAllMocks(); updates.length = 0; inserts.length = 0
  replies = table => ({ data: fixture[table] ?? [], error: null })
  runtime.client = makeClient()
  vi.stubGlobal('window', { scrollTo: vi.fn(), confirm: vi.fn(() => true), location: { search: '' } })
  vi.stubGlobal('localStorage', { setItem: vi.fn() })
})

describe('сохранность незавершённого ввода', () => {
  it('отмена предупреждения сохраняет форму; возврат исходных значений убирает предупреждение', async () => {
    let value='Исходный текст'
    const GuardComponent=()=>useFormGuard(true,{value})
    render(GuardComponent);await effects()
    value='Изменённый текст'
    let close=render(GuardComponent)
    const discard=vi.fn()
    vi.mocked(window.confirm).mockReturnValue(false)
    close(discard)
    expect(discard).not.toHaveBeenCalled()
    expect(window.confirm).toHaveBeenCalledTimes(1)
    value='Исходный текст'
    close=render(GuardComponent)
    close(discard)
    expect(discard).toHaveBeenCalledTimes(1)
    expect(window.confirm).toHaveBeenCalledTimes(1)
  })

  it('после сохранения и закрытия не предупреждает о прежних изменениях', async()=>{
    let active=true,value='Начало'
    const GuardComponent=()=>useFormGuard(active,{value})
    render(GuardComponent);await effects()
    value='Сохранённый текст';render(GuardComponent)
    active=false
    const close=render(GuardComponent),discard=vi.fn()
    vi.mocked(window.confirm).mockReturnValue(false)
    close(discard)
    expect(discard).toHaveBeenCalledOnce()
    expect(window.confirm).not.toHaveBeenCalled()
  })
})

describe('журнал: итоговая ставка не получает надбавку повторно', () => {
  it('позволяет повторить сохранение после потери сессии', async () => {
    let tree = render(TableView); await effects(); tree = render(TableView)
    nodes(tree).find(n => n.type === 'tr' && n.props.onDoubleClick).props.onDoubleClick()
    tree = render(TableView)
    const original = runtime.client.auth.getUser
    runtime.client.auth.getUser = async () => ({data:{user:null},error:{message:'expired'}})
    await nodes(tree).find(n => n.type === 'form').props.onSubmit({preventDefault(){}})
    tree = render(TableView)
    expect(updates).toHaveLength(0)
    expect(nodes(tree).find(n => n.type === 'button' && n.props.type === 'submit').props.disabled).toBe(false)
    runtime.client.auth.getUser = original
    await nodes(tree).find(n => n.type === 'form').props.onSubmit({preventDefault(){}})
    expect(updates).toHaveLength(1)
  })
  it('после включения НДФЛ и отмены существующая запись сохраняет прежнюю ставку', async () => {
    let tree = render(TableView); await effects(); tree = render(TableView)
    button(tree, 'Новая запись').props.onClick(); tree = render(TableView)
    taxToggle(tree).props.onChange({ target: { checked: true } }); tree = render(TableView)
    button(tree, 'Отмена').props.onClick(); tree = render(TableView)
    nodes(tree).find(n => n.type === 'tr' && n.props.onDoubleClick).props.onDoubleClick()
    tree = render(TableView)
    expect(taxToggle(tree).props.checked).toBe(false)
    expect(nodes(tree).some(n => n.props.id === 'entry-change-reason')).toBe(false)
    await nodes(tree).find(n => n.type === 'form').props.onSubmit({ preventDefault() {} })
    expect(updates[0].payload.hourly_rate).toBe(8824)
    expect(updates[0].payload).not.toHaveProperty('change_reason')
  })
  it('новая форма после отмены тоже открывается без надбавки', async () => {
    let tree = render(TableView); await effects(); tree = render(TableView)
    button(tree, 'Новая запись').props.onClick(); tree = render(TableView)
    taxToggle(tree).props.onChange({ target: { checked: true } }); tree = render(TableView)
    button(tree, 'Отмена').props.onClick(); tree = render(TableView)
    button(tree, 'Новая запись').props.onClick(); tree = render(TableView)
    expect(taxToggle(tree).props.checked).toBe(false)
  })
})

describe('ручная копия: успех только после выгрузки всех таблиц', () => {
  function downloadEnvironment() {
    const click = vi.fn(), blobs: Blob[] = []
    vi.stubGlobal('document', { body: { appendChild() {}, removeChild() {} }, createElement: () => ({ click }) })
    vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => { blobs.push(blob as Blob); return 'blob:test' })
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    return { click, blobs }
  }
  it('ошибка одной таблицы не скачивает частичный JSON и не обновляет дату', async () => {
    const { click } = downloadEnvironment()
    replies = table => table === 'expenses' ? { data: null, error: { message: 'Нет связи' } } : { data: [], error: null }
    await button(render(BackupPage), 'Скачать резервную копию').props.onClick()
    const tree = render(BackupPage)
    expect(click).not.toHaveBeenCalled()
    expect(localStorage.setItem).not.toHaveBeenCalled()
    expect(runtime.success).not.toHaveBeenCalled()
    expect(nodes(tree).some(n => n.props.role === 'alert')).toBe(true)
    expect(text(tree)).not.toContain('✓ Бэкап скачан')
    expect(button(tree, 'Скачать резервную копию').props.disabled).toBe(false)
  })
  it('исключение сети снимает ожидание и разрешает повтор', async () => {
    downloadEnvironment()
    replies = () => Promise.reject(new Error('Сеть недоступна'))
    await button(render(BackupPage), 'Скачать резервную копию').props.onClick()
    expect(button(render(BackupPage), 'Скачать резервную копию').props.disabled).toBe(false)
    expect(runtime.success).not.toHaveBeenCalled()
  })
  it('успешная копия содержит все 20 таблиц, даже если localStorage недоступен', async () => {
    const { click, blobs } = downloadEnvironment()
    vi.mocked(localStorage.setItem).mockImplementation(() => { throw new Error('Storage blocked') })
    await button(render(BackupPage), 'Скачать резервную копию').props.onClick()
    expect(click).toHaveBeenCalledOnce()
    expect(JSON.parse(await blobs[0].text()).meta.tables).toHaveLength(BACKUP_TABLES.length)
    expect(text(render(BackupPage))).toContain('✓ Бэкап скачан')
    expect(runtime.success).toHaveBeenCalledOnce()
  })
})

describe('финансы: неполная загрузка не превращается в нулевые суммы', () => {
  it.each(['payments', 'expenses', 'reimbursable_expenses', 'tax_settings'])('отказ %s показывает ошибку', async table => {
    replies = t => t === table ? { data: null, error: { message: 'Ошибка запроса' } } : { data: fixture[t] ?? [], error: null }
    render(FinancePage); await effects()
    const tree = render(FinancePage)
    expect(nodes(tree).some(n => n.type === LoadError)).toBe(true)
    expect(text(tree)).not.toContain('Сводка для декларации')
  })
  it('отсутствие настроек года без ошибки остаётся обычным состоянием', async () => {
    render(FinancePage); await effects()
    const tree = render(FinancePage)
    expect(nodes(tree).some(n => n.type === LoadError)).toBe(false)
    expect(text(tree)).toContain('ещё не заведены')
  })
  it('повторная загрузка после сбоя восстанавливает экран', async () => {
    replies = () => ({ data: null, error: { message: 'Нет связи' } })
    render(FinancePage); await effects()
    const error = nodes(render(FinancePage)).find(n => n.type === LoadError)
    replies = t => ({ data: fixture[t] ?? [], error: null })
    await error.props.onRetry()
    expect(nodes(render(FinancePage)).some(n => n.type === LoadError)).toBe(false)
  })
  it('возмещаемые расходы при ошибке тоже показывают повтор загрузки', async () => {
    replies = () => ({ data: null, error: { message: 'Нет связи' } })
    render(ReimbursementsPage); await effects()
    expect(nodes(render(ReimbursementsPage)).some(n => n.type === LoadError)).toBe(true)
  })
})

describe('отчёты: фильтры и строки всегда одной выборки', () => {
  it('смена периода удаляет прежние строки и кнопки выгрузки', async () => {
    let tree = render(ReportsPage); await effects(); tree = render(ReportsPage)
    await button(tree, 'Сформировать').props.onClick(); tree = render(ReportsPage)
    expect(button(tree, 'PDF')).toBeDefined()
    button(tree, 'Прошлый месяц').props.onClick(); tree = render(ReportsPage)
    expect(button(tree, 'PDF')).toBeUndefined()
    expect(button(tree, 'Word')).toBeUndefined()
    expect(text(tree)).not.toContain(entry.description)
  })
  it('запоздавший ответ старого периода не возвращает его строки', async () => {
    let finish!: (r: Reply) => void
    const pending = new Promise<Reply>(resolve => { finish = resolve })
    replies = t => t === 'report_view' ? pending : { data: fixture[t] ?? [], error: null }
    let tree = render(ReportsPage); await effects(); tree = render(ReportsPage)
    const running = button(tree, 'Сформировать').props.onClick()
    button(render(ReportsPage), 'Прошлый месяц').props.onClick()
    finish({ data: [entry], error: null }); await running
    tree = render(ReportsPage)
    expect(button(tree, 'PDF')).toBeUndefined()
    expect(text(tree)).not.toContain(entry.description)
  })
  it('неудачное повторное формирование не оставляет старую выгрузку', async () => {
    let tree = render(ReportsPage); await effects(); tree = render(ReportsPage)
    await button(tree, 'Сформировать').props.onClick()
    replies = () => ({ data: null, error: { message: 'Нет связи' } })
    await button(render(ReportsPage), 'Сформировать').props.onClick()
    expect(button(render(ReportsPage), 'PDF')).toBeUndefined()
    expect(runtime.error).toHaveBeenCalled()
  })
})

it('денежные поля во всех формах разрешают ввод копеек', () => {
  const dir = path.resolve(__dirname, '../app')
  let checked = 0
  const bad: string[] = []
  function walk(folder: string) {
    for (const file of fs.readdirSync(folder)) {
      const full = path.join(folder, file)
      if (fs.statSync(full).isDirectory()) { walk(full); continue }
      if (!full.endsWith('.tsx')) continue
      const source = ts.createSourceFile(full, fs.readFileSync(full, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
      const visit = (node: ts.Node) => {
        if (ts.isJsxSelfClosingElement(node) && node.tagName.getText(source) === 'input') {
          const attrs = Object.fromEntries(node.attributes.properties.filter(ts.isJsxAttribute).map(a => [a.name.getText(source),
            a.initializer && ts.isStringLiteral(a.initializer) ? a.initializer.text : undefined]))
          if (attrs.type === 'number' && attrs.inputMode === 'decimal') {
            checked++
            if (attrs.step !== '0.01' && attrs.step !== 'any') bad.push(path.relative(dir, full))
          }
        }
        ts.forEachChild(node, visit)
      }
      visit(source)
    }
  }
  walk(dir)
  expect(checked).toBeGreaterThan(10)
  expect(bad).toEqual([])
})
