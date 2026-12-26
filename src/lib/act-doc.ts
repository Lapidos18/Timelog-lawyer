/**
 * Акт об оказании услуг в форме, которую адвокат сам отправляет доверителям
 * (образец «Акт_30.09.2026 Задание № 3», 10.10.2026).
 *
 * Это договорной документ, а не таблица записей: стороны с реквизитами,
 * ссылка на соглашение и задание, итоговая сумма цифрами и прописью, одна
 * таблица «по специалистам» (часы × ставка), абзац о возмещении расходов,
 * подписи с реквизитами. Построчная детализация по датам в нём не нужна —
 * она в отчёте.
 *
 * Здесь только текст и состав документа, без вёрстки: из одних и тех же
 * блоков собираются и печатная версия (act-print.ts), и файл Word, и они не
 * могут разойтись. Всё, что можно посчитать, считается здесь и проверяется
 * тестами; деньги — в копейках целыми числами, как в остальных актах.
 */
import { fmtMoneyAct } from './money-words'

// ── Даты и номера ───────────────────────────────────────────────────────

const MONTHS_GEN = [
  'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
]

/** 2026-09-30 → 30.09.2026 (без перевода часовых поясов: дата берётся как написана) */
export function shortDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso)
  return m ? `${m[3]}.${m[2]}.${m[1]}` : iso
}

/** 2026-09-30 → «30 сентября 2026 года» */
export function longDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso)
  if (!m) return iso
  return `${Number(m[3])} ${MONTHS_GEN[Number(m[2]) - 1]} ${m[1]} года`
}

/**
 * Соглашение как оно пишется в документах: «05/03-26 от 19.06.2026».
 * В номере дело бывает уже с датой («05/03-26 от 19.06.2026» — так внесено у части
 * дел), тогда второй раз её не добавляем.
 * Соглашение бывает и без номера (АБ «Смирнова и партнеры»: «от 14.05.2026») —
 * тогда остаётся одна дата, и «№» перед ней не ставится (см. agreementTail).
 */
export function agreementRef(no?: string | null, dateIso?: string | null): string {
  const n = (no ?? '').trim()
  if (!n) return dateIso ? `от ${shortDate(dateIso)}` : ''
  if (/\sот\s+\d{1,2}\.\d{1,2}\.\d{2,4}/i.test(n)) return n
  return dateIso ? `${n} от ${shortDate(dateIso)}` : n
}

/** Строка «Соглашение:» в отчёте: «05/03-26 от 19.06.2026, задание № 3» */
export function agreementLine(no?: string | null, dateIso?: string | null, taskNo?: string | null): string {
  const ref = agreementRef(no, dateIso)
  const task = (taskNo ?? '').trim()
  if (!ref) return task ? `задание № ${task}` : ''
  return task ? `${ref}, задание № ${task}` : ref
}

// ── Имена ───────────────────────────────────────────────────────────────

const LEGAL_FORMS: [RegExp, string][] = [
  [/^ООО\s+/, 'Общество с ограниченной ответственностью '],
  [/^ПАО\s+/, 'Публичное акционерное общество '],
  [/^ЗАО\s+/, 'Закрытое акционерное общество '],
  [/^АО\s+/, 'Акционерное общество '],
  [/^АБ\s+/, 'Адвокатское бюро '],
  [/^ИП\s+/, 'Индивидуальный предприниматель '],
]

/** Прямые кавычки "…" → «…» */
export function guillemets(s: string): string {
  return s.replace(/"([^"]*)"/g, '«$1»')
}

/**
 * Полное наименование из того, как доверитель записан в программе:
 * ООО УК "Орион сервис" → Общество с ограниченной ответственностью
 * Управляющая компания «Орион сервис». Регистр самого названия не трогаем
 * (в образце «РОМАШКА» заглавными — это пишется в карточке доверителя вручную).
 */
export function expandLegalForm(name: string): string {
  let s = name.trim()
  for (const [re, full] of LEGAL_FORMS) {
    if (re.test(s)) { s = s.replace(re, full); break }
  }
  s = s.replace(/^(.*?(?:ответственностью|общество|бюро|предприниматель))\s+УК\s+/i, '$1 Управляющая компания ')
  return guillemets(s)
}

/** Кратко для подписи: ООО "Ромашка" → ООО «Ромашка» */
export function shortOrgName(name: string): string {
  return guillemets(name.trim())
}

/** Петрова Мария Сергеевна → М.С. Петрова */
export function shortFio(full: string): string {
  const parts = full.trim().split(/\s+/).filter(Boolean)
  if (parts.length < 2) return full.trim()
  const initials = parts.slice(1).map(p => `${p.charAt(0).toUpperCase()}.`).join('')
  return `${initials} ${parts[0]}`
}

// ── Часы и деньги ───────────────────────────────────────────────────────

const money = (kop: number) =>
  new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(kop / 100)

/** Часы: 2,75 */
const hoursText = (hundredths: number) => (hundredths / 100).toFixed(2).replace('.', ',')

export interface ActRowIn {
  duration_min?: number | null
  source_kind?: string
  description?: string
  hours: number
  hourly_rate: number
  amount: number
  performed_by: string
}

export interface SpecialistLine {
  /** Как показано доверителю: «Адвокат» (п. 5 CLAUDE.md) */
  label: string
  /** Ставка в копейках */
  rateKop: number
  /** Часы в сотых долях */
  hours100: number
  /** Сумма в копейках */
  amountKop: number
}

/**
 * Часы и суммы по специалистам. Строка = исполнитель + ставка: если у одного
 * исполнителя в периоде записи по разным ставкам (например, «время в пути»
 * за полставки или запись, внесённая по ставке другого дела), строк будет
 * несколько. Иначе в одной строке стояли бы ставка первой записи и сумма всех
 * — и «9 412 × 2,75» не давало бы итог в соседней колонке, что доверитель
 * замечает первым делом.
 */
export function specialistLines(rows: ActRowIn[]): { lines: SpecialistLine[]; totalHours100: number; totalKop: number } {
  const lines: SpecialistLine[] = []
  const index: Record<string, number> = {}
  const minutes: number[] = []
  let totalMinutes = 0
  let totalKop = 0
  for (const r of rows) {
    const rateKop = Math.round(Number(r.hourly_rate) * 100)
    const key = `${r.performed_by}|${rateKop}`
    if (index[key] === undefined) {
      index[key] = lines.length
      lines.push({ label: 'Адвокат', rateKop, hours100: 0, amountKop: 0 })
      minutes.push(0)
    }
    const duration = r.duration_min == null ? Math.round(Number(r.hours) * 100) * 0.6 : Number(r.duration_min)
    const a = Math.round(Number(r.amount) * 100)
    minutes[index[key]] += duration
    lines[index[key]].amountKop += a
    totalMinutes += duration
    totalKop += a
  }
  lines.forEach((line, i) => { line.hours100 = Math.round(minutes[i] / 60 * 100) })
  return { lines, totalHours100: Math.round(totalMinutes / 60 * 100), totalKop }
}

// ── Состав документа ────────────────────────────────────────────────────

export type ActBlock =
  | { kind: 'title'; text: string }
  | { kind: 'placeDate'; place: string; date: string }
  | { kind: 'para'; text: string; bold?: boolean; number?: number; emphasis?: string[] }
  | { kind: 'spacer' }
  | { kind: 'table'; head: string[]; rows: string[][]; total: string[] }
  | { kind: 'signs'; left: string[]; right: string[] }

export interface ActDoc {
  /** Имя файла и заголовок окна печати: «Акт_30.09.2026 Задание № 3» */
  fileName: string
  blocks: ActBlock[]
  /** Итог по работе, ₽ (то же, что в тексте и в таблице) */
  total: number
  layout?: 'hourly' | 'subscription' | 'fixed'
}

export interface ActCabinet {
  registryRegion?:string
  bankDetails?:string
  fullName: string
  regNo: string
  certNo: string
  inn: string
  signerShort: string
  city: string
}

export interface ActClientIn {
  act_party_text?: string | null
  act_requisites?: string | null
  name: string
  type: 'individual' | 'legal_entity'
  inn?: string | null
  full_name?: string | null
  ogrn?: string | null
  representative?: string | null
  signer_position?: string | null
  signer_short?: string | null
}

export interface ActMatterIn {
  monthly_fee?: number | string | null
  fee_from?: string | null
  act_document_options?: {style?:'auto'|'hourly'|'subscription'|'fixed';agreement_kind?:'agreement'|'contract';service_clause?:string;fee_clause?:string;cabinet_requisites?:string} | null
  title: string
  agreement_no?: string | null
  agreement_date?: string | null
  task_no?: string | null
  task_date?: string | null
  started_at?: string | null
  act_subject?: string | null
  expenses_clause?: string | null
}

export interface ActDocInput {
  cabinet: ActCabinet
  client: ActClientIn
  matter: ActMatterIn
  periodFrom: string
  periodTo: string
  rows: ActRowIn[]
  /** Возмещаемые расходы, ₽; 0 или пусто — абзаца о расходах нет */
  expensesAmount?: number | null
  /** Примечание к акту (поле «Примечание» при создании) */
  note?: string | null
}

const clean = (s?: string | null) => typeof s==='string'?s.trim():''

export function actFileName(i: Pick<ActDocInput, 'periodTo' | 'matter'>): string {
  const task = clean(i.matter.task_no)
  const tail = task ? `Задание № ${task}` : i.matter.title
  return `Акт_${shortDate(i.periodTo)} ${tail}`.replace(/[\\/:*?"<>|]/g, '-').replace(/\s+/g, ' ').trim()
}

export function buildActDoc(input: ActDocInput): ActDoc {
  const { cabinet: cab, client: c, matter: m } = input
  const options=m.act_document_options??{}
  const { lines, totalHours100, totalKop } = specialistLines(input.rows.filter(r=>!r.source_kind))
  const charges=input.rows.filter(r=>!!r.source_kind)
  const combinedKop=totalKop+charges.reduce((sum,r)=>sum+Math.round(Number(r.amount)*100),0)
  const total = combinedKop / 100
  const inferred=lines.length?'hourly':charges.some(r=>r.source_kind==='subscription')?'subscription':'fixed'
  // A table must not disappear when an hourly source is present.
  const layout=lines.length?'hourly':options.style&&options.style!=='auto'?options.style:inferred
  const contract=options.agreement_kind==='contract'

  // Соглашение и задание
  const agr = agreementRef(m.agreement_no, m.agreement_date)
  // С номером — «№ 05/03-26 от …», без номера — просто «от 14.05.2026»
  const agrTail = agr ? (clean(m.agreement_no) ? ` № ${agr}` : ` ${agr}`) : ''
  const taskNo = clean(m.task_no)
  const taskDate = clean(m.task_date) || clean(m.started_at)
  const taskRef = taskNo ? `№ ${taskNo}${taskDate ? ` от ${shortDate(taskDate)}` : ''}` : ''
  // «в соответствии с Заданием № 3 от … к Соглашению …» либо просто «с Соглашением …»
  const basisInstr = taskNo
    ? `Заданием ${taskRef} к Соглашению об оказании юридической помощи${agrTail}`
    : `Соглашением об оказании юридической помощи${agrTail}`
  const taskInstr = taskNo ? `Заданием ${taskRef}` : `Соглашением${agrTail}`

  // Предмет: что именно сделано
  const subject = clean(m.act_subject).replace(/\.+$/, '')
  const subjectText = subject ? ` в виде ${subject}` : ` по делу «${m.title}»`

  // Стороны
  const isOrg = c.type === 'legal_entity'
  const orgName = clean(c.full_name) || expandLegalForm(c.name)
  const clientInn = clean(c.inn)
  const ogrn = clean(c.ogrn)
  const reqs = [ogrn && `ОГРН ${ogrn}`, clientInn && `ИНН ${clientInn}`].filter(Boolean).join(', ')
  const rep = clean(c.representative)
  const lawyerPara = `${cab.fullName}, регистрационный номер в реестре адвокатов ${clean(cab.registryRegion)||'Новосибирской области'} № ${cab.regNo}, удостоверение адвоката № ${cab.certNo}, именуемый далее «Адвокат» с одной стороны и`
  const clientPara = clean(c.act_party_text) || (isOrg
    ? `${orgName}${reqs ? ` (${reqs})` : ''}${rep ? ` в лице ${rep}` : ''}, именуемое далее «Доверитель», с другой стороны,`
    : `${clean(c.full_name) || c.name}${clientInn ? ` (ИНН ${clientInn})` : ''}, именуемый(ая) далее «Доверитель», с другой стороны,`)

  const blocks: ActBlock[] = []
  blocks.push({ kind: 'title', text: 'АКТ ОБ ОКАЗАНИИ УСЛУГ' })
  blocks.push({ kind: 'title', text: `к соглашению об оказании юридической помощи${agrTail}` })
  blocks.push({ kind: 'spacer' })
  blocks.push({ kind: 'placeDate', place: cab.city, date: longDate(input.periodTo) })
  blocks.push({ kind: 'spacer' })
  blocks.push({ kind: 'para', text: lawyerPara, bold: true })
  blocks.push({ kind: 'para', text: clientPara, bold: true })
  blocks.push({ kind: 'para', text: 'совместно именуемые «Стороны»,' })
  blocks.push({ kind: 'spacer' })
  blocks.push({ kind: 'para', text: 'Составили настоящий акт о нижеследующем:', bold: true })
  blocks.push({
    kind: 'para',
    text: `Адвокат в соответствии с ${basisInstr} оказал Доверителю надлежащим образом в полном соответствии с условиями Соглашения юридическую помощь${subjectText}.`,
  })
  blocks.push({
    kind: 'para',
    text: `За оказанные в период с ${shortDate(input.periodFrom)} по ${shortDate(input.periodTo)} услуги Доверитель уплачивает Адвокату${taskNo ? ` в соответствии с Заданием ${taskRef}` : ''} сумму в размере ${fmtMoneyAct(total)}, ${charges.length?'на основании начислений за период':'исходя из данных учета трудозатрат Адвоката'}:`,
    bold: true,
  })
  if(lines.length)blocks.push({
    kind: 'table',
    head: ['Квалификация специалиста', 'Затраты времени, чел-ч', 'Стоимость 1 чел-ч', 'Общая стоимость по проекту'],
    rows: lines.map(l => [l.label, hoursText(l.hours100), money(l.rateKop), money(l.amountKop)]),
    total: ['ИТОГО', 'Х', 'Х', money(totalKop)],
  })

  if(charges.length&&(layout==='hourly'||(layout==='subscription'&&charges.some(r=>r.source_kind!=='subscription'))))blocks.push({kind:'table',head:['Начисление / корректировка','Количество','Ставка','Сумма'],
    rows:charges.map(r=>[r.description||'Начисление','—','—',money(Math.round(Number(r.amount)*100))]),
    total:['ИТОГО УСЛУГ','Х','Х',money(combinedKop)]})
  const expenses = Number(input.expensesAmount ?? 0)
  if (expenses > 0) {
    const clause = clean(m.expenses_clause)
    const against = clause
      ? `${clause} ${taskNo ? `Задания ${taskRef}` : `Соглашения${agrTail}`}`
      : taskInstr
    blocks.push({
      kind: 'para',
      text: `В соответствии с ${against} Доверитель возмещает Адвокату расходы в размере ${fmtMoneyAct(expenses)}`,
      bold: true,
    })
  }
  for(const line of clean(input.note).split(/\r?\n/).filter(Boolean))blocks.push({kind:'para',text:line})
  blocks.push({ kind: 'para', text: 'Доверитель не имеет претензий к качеству оказанных Адвокатом услуг.' })
  blocks.push({ kind: 'para', text: 'Настоящий акт составлен в 2 (двух) экземплярах, имеющих равную юридическую силу, по одному для каждой из сторон.' })
  blocks.push({ kind: 'para', text: 'Подписи сторон:' })

  // Подписи с реквизитами
  const line = (who: string) => `_______________________${who ? `/${who}/` : ''}`
  const firmRest = cab.fullName.replace(/^Адвокатский кабинет\s+/, '')
  let left = [
    'Адвокат:', 'Адвокатский кабинет', firmRest,
    `Рег. номер: ${cab.regNo}`, `Удостоверение адвоката №: ${cab.certNo}`, `ИНН: ${cab.inn}`,
    '', '', '', line(cab.signerShort), 'м.п.',
  ]
  let right = isOrg
    ? [
        'Доверитель:', shortOrgName(c.name),
        ...(ogrn ? [`ОГРН: ${ogrn}`] : []), ...(clientInn ? [`ИНН: ${clientInn}`] : []),
        '', '', clean(c.signer_position), '', '', line(clean(c.signer_short)), 'м.п.',
      ]
    : [
        'Доверитель:', clean(c.full_name) || c.name,
        ...(clientInn ? [`ИНН: ${clientInn}`] : []),
        '', '', '', '', line(clean(c.signer_short) || shortFio(c.name)),
      ]
  const cabinetRequisites=clean(options.cabinet_requisites).split(/\r?\n/).filter(Boolean)
  const bank=clean(cab.bankDetails).split(/\r?\n/).filter(Boolean)
  if(bank.length)left.splice(6,0,...bank)
  if(cabinetRequisites.length)left=['Адвокат:',...cabinetRequisites,'','','',line(cab.signerShort),'м.п.']
  if(clean(c.act_requisites))right=['Доверитель:',...clean(c.act_requisites).split(/\r?\n/),
    '',clean(c.signer_position),'','',line(clean(c.signer_short)||(!isOrg?shortFio(c.name):'')),'м.п.']
  if(layout==='subscription') {
    left=['Адвокат',...(cabinetRequisites.length?cabinetRequisites:[cab.fullName,`ИНН ${cab.inn}`,...bank]),'','','',line(cab.signerShort),'(подпись) М.П.']
    if(clean(c.act_requisites))right=['Доверитель',...clean(c.act_requisites).split(/\r?\n/),'','','',line(clean(c.signer_short)),'(подпись) М.П.']
  }
  blocks.push({ kind: 'signs', left, right })

  // Reference acts use numbered clauses and selective emphasis, rather than whole bold paragraphs.
  const service=blocks.find(b=>b.kind==='para'&&b.text.startsWith('Адвокат в соответствии'))
  const payment=blocks.find(b=>b.kind==='para'&&b.text.startsWith('За оказанные'))
  const acceptance=blocks.find(b=>b.kind==='para'&&b.text.startsWith('Доверитель не имеет'))
  if(service?.kind==='para'&&clean(options.service_clause))service.text=
    `Адвокат в соответствии с ${basisInstr} оказал Доверителю надлежащим образом в полном соответствии с условиями Соглашения юридическую помощь, согласно ${clean(options.service_clause)} Соглашения.`
  if(payment?.kind==='para'&&layout!=='hourly') {
    const feeBasis=clean(options.fee_clause)?` в соответствии с ${clean(options.fee_clause)} Соглашения`:''
    payment.text=`За оказанную в период с ${shortDate(input.periodFrom)} по ${shortDate(input.periodTo)} юридическую помощь Доверитель уплачивает Адвокату вознаграждение${feeBasis} в размере ${fmtMoneyAct(total)}, НДС не облагается.`
    if(acceptance) {blocks.splice(blocks.indexOf(acceptance),1);blocks.splice(blocks.indexOf(payment),0,acceptance)}
  }
  let clause=0
  for(const b of blocks) {
    if(b.kind!=='para'&&b.kind!=='title')continue
    if(contract)b.text=b.text.replace(/соглашению/g,'договору').replace(/Соглашению/g,'Договору').replace(/Соглашением/g,'Договором').replace(/Соглашения/g,'Договора')
    if(b.kind==='para') {
      if(b===service||clause>0)b.number=++clause
      if(b===service&&clause===0)b.number=++clause
      if(b.text.startsWith('Составили')){b.bold=true;continue}
      b.bold=false
      if(layout!=='subscription')b.emphasis=[cab.fullName,orgName,clean(c.full_name)||c.name,'«Адвокат»','«Доверитель»',...(b===payment?[fmtMoneyAct(total)]:[])].filter(Boolean)
      else b.emphasis=[cab.fullName,orgName]
    }
  }
  return { fileName: actFileName(input), blocks, total, layout }
}
