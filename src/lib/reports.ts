import { ReportRow, ACTIVITY_LABELS } from '@/types'
import { format } from 'date-fns'
import { ru } from 'date-fns/locale'
import { escapeHtml } from '@/lib/html'
import {CabinetSettings,DEFAULT_SETTINGS,cabinetLine,templateText} from '@/lib/cabinet-settings'
import { agreementLine, agreementRef, specialistLines } from '@/lib/act-doc'
import toast from 'react-hot-toast'
import { totalRecordedHours, recordedMinutes } from '@/lib/time-duration'

function formatDate(d: string) {
  return format(new Date(d), 'dd.MM.yyyy', { locale: ru })
}
function formatMinutes(min: number) {
  const h = Math.floor(min / 60); const m = min % 60
  return m > 0 ? `${h}ч ${m}м` : `${h}ч`
}
function formatMoney(n: number) {
  return new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n)
}

// В отчётах для доверителя показываем роль вместо полного ФИО.
// Группировка по специалистам всё равно ведётся по реальному имени (r.performed_by),
// чтобы разные исполнители не схлопывались в одну строку — здесь только замена подписи.
function displayPerformer(fullName: string): string {
  return 'Адвокат'
}
function formatHours(h: number) {
  return h.toFixed(2).replace('.', ',')
}

// ── Excel ────────────────────────────────────────────────────
export async function exportToExcel(rows: ReportRow[], title: string) {
  const XLSX = await import('xlsx')
  const headers = [
    '№','Дата','Доверитель','Дело','№ соглашения','№ дела в суде',
    'Вид работы','Описание','Время','Часов','Ставка, руб./ч.','Сумма, руб.',
    'Оплачиваемо','Исполнитель','Примечания'
  ]
  const data = rows.map((r, i) => [
    i + 1, formatDate(r.work_date), r.client_name, r.matter_title,
    r.agreement_no ?? '', r.case_no ?? '',
    ACTIVITY_LABELS[r.activity_type], r.description,
    formatMinutes(r.duration_min), recordedMinutes(r) / 60,
    Number(r.hourly_rate), Number(r.amount),
    r.is_billable ? 'Да' : 'Нет', r.performed_by, r.notes ?? '',
  ])
  const totalHours = totalRecordedHours(rows)
  const totalAmount = rows.filter(r => r.is_billable).reduce((s, r) => s + Number(r.amount), 0)
  data.push(['','','','','','','','ИТОГО:','',totalHours,'',totalAmount,'','',''])
  const ws = XLSX.utils.aoa_to_sheet([headers, ...data])
  for (let row = 1; row <= data.length; row++) {
    const cell = ws[XLSX.utils.encode_cell({r: row, c: 9})]
    if (cell) cell.z = '0.00'
  }
  ws['!cols'] = [
    {wch:4},{wch:12},{wch:28},{wch:30},{wch:14},{wch:16},
    {wch:22},{wch:45},{wch:8},{wch:7},{wch:12},{wch:14},
    {wch:13},{wch:22},{wch:25}
  ]
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, 'Отчёт')
  XLSX.writeFile(wb, `${title.replace(/[\\/:*?"<>|]/g, '-')}.xlsx`)
}

// ── PDF — формат юридического отчёта ─────────────────────────
export function exportToPDF(
  rows: ReportRow[],
  title: string,
  subtitle?: string,
  meta?: {
    settings?: CabinetSettings
    agreementNo?: string
    /** Дата соглашения, ГГГГ-ММ-ДД (миграция 020) */
    agreementDate?: string | null
    /** Номер задания к соглашению (миграция 020) */
    taskNo?: string | null
    clientName?: string
    matterTitle?: string
    dateFrom?: string
    dateTo?: string
  }
) {
  const settings=meta?.settings||DEFAULT_SETTINGS
  const fields={client:meta?.clientName,matter:meta?.matterTitle,period:meta?.dateFrom&&meta?.dateTo?formatDate(meta.dateFrom)+' — '+formatDate(meta.dateTo):''}
  const intro=templateText(settings.reportIntro,fields),closing=templateText(settings.reportClosing,fields)
  const billableRows = rows.filter(r => r.is_billable)
  const totalHours   = totalRecordedHours(billableRows)
  const totalAmount  = billableRows.reduce((s, r) => s + Number(r.amount), 0)

  // Group by executor for "Детализация по специалистам"
  // Строка = исполнитель + ставка (см. specialistLines): при записях по разным ставкам
  // «ставка × часы» в каждой строке дают её сумму, а не сумму чужих записей
  const specialists = specialistLines(billableRows)

  // Детализация по услугам
  const servicesRows = billableRows.map((r, i) => `
    <tr>
      <td>${formatDate(r.work_date)}</td>
      <td>${escapeHtml(displayPerformer(r.performed_by))}</td>
      <td>${escapeHtml(r.description || ACTIVITY_LABELS[r.activity_type])}</td>
      <td class="num">${formatHours(recordedMinutes(r) / 60)}</td>
    </tr>`).join('')

  // Детализация по специалистам
  const executorRows = specialists.lines.map(l => `
    <tr>
      <td>${escapeHtml(displayPerformer(l.label))}</td>
      <td class="num">${formatMoney(l.rateKop / 100)}</td>
      <td class="num">${formatHours(l.hours100 / 100)}</td>
      <td class="num">${formatMoney(l.amountKop / 100)}</td>
    </tr>`).join('')

  const periodStr = meta?.dateFrom && meta?.dateTo
    ? `с ${formatDate(meta.dateFrom)} по ${formatDate(meta.dateTo)}`
    : escapeHtml(subtitle ?? '')

  // «05/03-26 от 19.06.2026, задание № 3» — как в образце отчёта адвоката
  const agreementStr = escapeHtml(agreementLine(meta?.agreementNo, meta?.agreementDate, meta?.taskNo) || '—')

  // Номер берём как есть после «№»: он может содержать номер соглашения
  // со слэшем («05/03-26-3108»), а прежнее «оставить только цифры» его калечило
  const reportNo = title.replace(/^.*?№\s*/, '').trim() || '1'
  // Дата берётся по МЕСТНОМУ времени: toISOString() отдаёт UTC, и в часовых поясах
  // восточнее Гринвича до утра документ получал вчерашнюю дату
  const reportDate = meta?.dateTo ? formatDate(meta.dateTo) : format(new Date(), 'dd.MM.yyyy', { locale: ru })

  const html = `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="UTF-8">
<title>${escapeHtml(title)}</title>
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  /* Гарнитура и кегль общие с актом и актом сверки — см. src/lib/print.ts */
  body {
    font-family: 'Times New Roman', Times, serif;
    font-size: 11pt;
    line-height: 1.35;
    color: #000;
    padding: 20mm 20mm 25mm 20mm;
  }
  .header {
    text-align: center;
    margin-bottom: 16px;
  }
  .header h1 {
    font-size: 11pt;
    font-weight: bold;
    margin-bottom: 2px;
  }
  .header h2 {
    font-size: 10pt;
    font-weight: normal;
  }
  .meta {
    margin-bottom: 20px;
    font-size: 10pt;
    line-height: 1.8;
  }
  .meta b { font-weight: bold; }
  h3 {
    font-size: 12pt;
    font-weight: bold;
    border-bottom: 2px solid #000;
    padding-bottom: 4px;
    margin: 20px 0 10px 0;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    margin-bottom: 6px;
    font-size: 9.5pt;
  }
  /* Без заливок: документ для доверителя печатается чёрно-белым */
  th {
    border: 1px solid #000;
    padding: 5px 6px;
    font-weight: bold;
    text-align: center;
  }
  td {
    border: 1px solid #000;
    padding: 4px 6px;
    vertical-align: top;
  }
  .num { text-align: right; }
  .total-row td {
    font-weight: bold;
    text-align: right;
    border-top: 2px solid #000;
    text-decoration: underline;
  }
  .footer {
    position: static;
    margin-top:12mm;
    font-size: 8pt;
    color: #000;
    border-top: 1px solid #000;
    padding-top: 4px;
    display: flex;
    justify-content: space-between;
  }
  td,.footer,.meta,.header { overflow-wrap:anywhere; }
  .template {white-space:pre-line;margin:12px 0;font-size:10pt}
  @page {size:A4;margin:18mm 18mm 22mm;@bottom-right{content:"Стр. " counter(page) " из " counter(pages);font-family:'Times New Roman';font-size:8pt}}
  @media print {
    body { padding: 0; }
    .footer { position: static; margin-top:12mm; }

    /* Многостраничный отчёт: без этого на втором листе таблица идёт без шапки,
       и читающий не понимает, где часы, где ставка, где сумма */
    thead { display: table-header-group; }
    tfoot { display: table-footer-group; }
    tr { break-inside: avoid; page-break-inside: avoid; }
    /* Заголовок раздела не должен оставаться внизу листа без своей таблицы */
    h3 { break-after: avoid; page-break-after: avoid; }
  }
</style>
</head>
<body>

<div class="header">
  <h1>Отчёт №${escapeHtml(reportNo)} от ${reportDate} г.</h1>
  <h2>об оказанных услугах</h2>
</div>

<div class="meta">
  <b>Соглашение:</b> ${agreementStr}<br>
  <b>Валюта:</b> Российский рубль<br>
  <b>Период:</b> ${periodStr}
</div>

${intro?'<p class="template">'+escapeHtml(intro)+'</p>':''}
<h3>Детализация по оказанным услугам</h3>
<table>
  <thead>
    <tr>
      <th style="width:90px">Дата</th>
      <th style="width:140px">Квалификация</th>
      <th>Содержание услуг</th>
      <th style="width:55px">Часы</th>
    </tr>
  </thead>
  <tbody>
    ${servicesRows}
    <tr class="total-row">
      <td colspan="3" style="text-align:right">ИТОГО:</td>
      <td class="num">${formatHours(totalHours)}</td>
    </tr>
  </tbody>
</table>

<h3>Детализация по специалистам</h3>
<table>
  <thead>
    <tr>
      <th>Квалификация</th>
      <th style="width:110px">Ставка, руб./ч.</th>
      <th style="width:55px">Часы</th>
      <th style="width:90px">Сумма</th>
    </tr>
  </thead>
  <tbody>
    ${executorRows}
    <tr class="total-row">
      <td colspan="3" style="text-align:right"></td>
      <td class="num">${formatMoney(totalAmount)}</td>
    </tr>
  </tbody>
</table>

${closing?'<p class="template">'+escapeHtml(closing)+'</p>':''}
<div class="footer">
  <span>${escapeHtml(cabinetLine(settings))}${settings.bankDetails?'<br>'+escapeHtml(settings.bankDetails).replace(/\n/g,'<br>'):''}<br>Отчёт №${escapeHtml(reportNo)} от ${reportDate} по соглашению ${escapeHtml(agreementRef(meta?.agreementNo, meta?.agreementDate) || "—")}</span>

</div>

</body>
</html>`

  const w = window.open('', '_blank', 'width=900,height=700')
  if (!w) {
    toast.error('Браузер заблокировал всплывающее окно. Разрешите всплывающие окна для этого сайта и попробуйте снова.')
    return
  }
  w.document.open()
  w.document.write(html)
  w.document.close()
  w.focus()

  // Печатаем с задержкой, достаточной для отрисовки — не полагаемся на onload,
  // так как для окон, заполненных через document.write(), событие load
  // срабатывает ненадёжно в части браузеров (даёт пустой белый экран)
  setTimeout(() => {
    w.print()
  }, 400)
}

// ── Word (DOCX) — формат юридического отчёта ─────────────────
export async function exportToWord(
  rows: ReportRow[],
  title: string,
  meta?: {
    settings?: CabinetSettings
    agreementNo?: string
    agreementDate?: string | null
    taskNo?: string | null
    clientName?: string
    matterTitle?: string
    dateFrom?: string
    dateTo?: string
  }
) {
  const {
    Document, Packer, Paragraph, Table, TableRow, TableCell, TextRun,
    WidthType, AlignmentType, BorderStyle, HeadingLevel, Footer, PageNumber,
  } = await import('docx')

  const settings=meta?.settings||DEFAULT_SETTINGS
  const fields={client:meta?.clientName,matter:meta?.matterTitle,period:meta?.dateFrom&&meta?.dateTo?formatDate(meta.dateFrom)+' — '+formatDate(meta.dateTo):''}
  const intro=templateText(settings.reportIntro,fields),closing=templateText(settings.reportClosing,fields)
  const billableRows = rows.filter(r => r.is_billable)
  const totalHours  = totalRecordedHours(billableRows)
  const totalAmount = billableRows.reduce((s, r) => s + Number(r.amount), 0)

  // Строка = исполнитель + ставка (см. specialistLines): при записях по разным ставкам
  // «ставка × часы» в каждой строке дают её сумму, а не сумму чужих записей
  const specialists = specialistLines(billableRows)

  const periodStr = meta?.dateFrom && meta?.dateTo
    ? `с ${formatDate(meta.dateFrom)} по ${formatDate(meta.dateTo)}`
    : ''
  const agreementStr = agreementLine(meta?.agreementNo, meta?.agreementDate, meta?.taskNo) || '—'
  // Дата берётся по МЕСТНОМУ времени: toISOString() отдаёт UTC, и в часовых поясах
  // восточнее Гринвича до утра документ получал вчерашнюю дату
  const reportDate = meta?.dateTo ? formatDate(meta.dateTo) : format(new Date(), 'dd.MM.yyyy', { locale: ru })
  // Номер берём как есть после «№»: он может содержать номер соглашения
  // со слэшем («05/03-26-3108»), а прежнее «оставить только цифры» его калечило
  const reportNo = title.replace(/^.*?№\s*/, '').trim() || '1'

  const cellBorder = {
    top: { style: BorderStyle.SINGLE, size: 2, color: '000000' },
    bottom: { style: BorderStyle.SINGLE, size: 2, color: '000000' },
    left: { style: BorderStyle.SINGLE, size: 2, color: '000000' },
    right: { style: BorderStyle.SINGLE, size: 2, color: '000000' },
  }

  function headerCell(text: string, width: number) {
    return new TableCell({
      width: { size: width, type: WidthType.DXA },
      borders: cellBorder,
      // Без заливки: документ для доверителя должен быть чёрно-белым
      children: [new Paragraph({
        alignment: AlignmentType.CENTER,
        children: [new TextRun({ text, bold: true, size: 18 })],
      })],
    })
  }
  function cell(text: string, width: number, align: (typeof AlignmentType)[keyof typeof AlignmentType] = AlignmentType.LEFT) {
    return new TableCell({
      width: { size: width, type: WidthType.DXA },
      borders: cellBorder,
      children: [new Paragraph({ alignment: align, children: [new TextRun({ text, size: 18 })] })],
    })
  }

  // Table 1: Детализация по оказанным услугам
  const servicesHeader = new TableRow({ tableHeader:true,
    children: [
      headerCell('Дата', 1200),
      headerCell('Квалификация', 2200),
      headerCell('Содержание услуг', 4800),
      headerCell('Часы', 900),
    ],
  })
  const servicesRows = billableRows.map(r => new TableRow({
    children: [
      cell(formatDate(r.work_date), 1200),
      cell(displayPerformer(r.performed_by), 2200),
      cell(r.description || ACTIVITY_LABELS[r.activity_type], 4800),
      cell(formatHours(recordedMinutes(r) / 60), 900, AlignmentType.RIGHT),
    ],
  }))
  const servicesTotalRow = new TableRow({
    children: [
      new TableCell({
        width: { size: 8200, type: WidthType.DXA }, columnSpan: 3, borders: cellBorder,
        children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ text: 'ИТОГО:', bold: true, size: 18 })] })],
      }),
      new TableCell({
        width: { size: 900, type: WidthType.DXA }, borders: cellBorder,
        children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ text: formatHours(totalHours), bold: true, size: 18 })] })],
      }),
    ],
  })

  // Table 2: Детализация по специалистам
  const execHeader = new TableRow({ tableHeader:true,
    children: [
      headerCell('Квалификация', 3200),
      headerCell('Ставка, руб./ч.', 1800),
      headerCell('Часы', 1100),
      headerCell('Сумма', 1500),
    ],
  })
  const execRows = specialists.lines.map(l => new TableRow({
    children: [
      cell(displayPerformer(l.label), 3500),
      cell(formatMoney(l.rateKop / 100), 1500, AlignmentType.RIGHT),
      cell(formatHours(l.hours100 / 100), 1100, AlignmentType.RIGHT),
      cell(formatMoney(l.amountKop / 100), 1500, AlignmentType.RIGHT),
    ],
  }))
  const execTotalRow = new TableRow({
    children: [
      new TableCell({
        width: { size: 6100, type: WidthType.DXA }, columnSpan: 3, borders: cellBorder,
        children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [] })],
      }),
      new TableCell({
        width: { size: 1500, type: WidthType.DXA }, borders: cellBorder,
        children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ text: formatMoney(totalAmount), bold: true, size: 18 })] })],
      }),
    ],
  })

  const doc = new Document({
    // Times New Roman — та же гарнитура, что в печатных акте и акте сверки.
    // По умолчанию docx ставит Calibri, и Word-версия отчёта выглядела чужой
    // рядом с остальными документами кабинета.
    styles: { default: { document: { run: { font: 'Times New Roman', size: 22 } } } },
    sections: [{
      properties: { page: { margin: { top: 1100, bottom: 1100, left: 1100, right: 1100 } } },
      // Колонтитул с номером листа. В PDF-печати такого нет: она идёт через
      // окно браузера, а Chrome не поддерживает счётчики страниц в CSS.
      footers: {
        default: new Footer({
          children: [new Paragraph({
            alignment: AlignmentType.RIGHT,
            children: [
              new TextRun({ text: `Отчёт №${reportNo} от ${reportDate} · стр. `, size: 16 }),
              new TextRun({ children: [PageNumber.CURRENT], size: 16 }),
              new TextRun({ text: ' из ', size: 16 }),
              new TextRun({ children: [PageNumber.TOTAL_PAGES], size: 16 }),
            ],
          })],
        }),
      },
      children: [
        new Paragraph({
          alignment: AlignmentType.CENTER,
          children: [new TextRun({ text: `Отчёт №${reportNo} от ${reportDate} г.`, bold: true, size: 24 })],
        }),
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { after: 300 },
          children: [new TextRun({ text: 'об оказанных услугах', size: 22 })],
        }),
        // Шапка — ровно три строки: Соглашение, Валюта, Период
        new Paragraph({ children: [new TextRun({ text: 'Соглашение: ', bold: true, size: 20 }), new TextRun({ text: agreementStr, size: 20 })] }),
        new Paragraph({ children: [new TextRun({ text: 'Валюта: ', bold: true, size: 20 }), new TextRun({ text: 'Российский рубль', size: 20 })] }),
        new Paragraph({
          spacing: { after: 300 },
          children: [new TextRun({ text: 'Период: ', bold: true, size: 20 }), new TextRun({ text: periodStr, size: 20 })],
        }),

        ...intro.split(/\r?\n/).filter(Boolean).map(text=>new Paragraph({children:[new TextRun({text,size:20})]})),
        new Paragraph({
          heading: HeadingLevel.HEADING_2,
          spacing: { before: 200, after: 150 },
          children: [new TextRun({ text: 'Детализация по оказанным услугам', bold: true, size: 26 })],
        }),
        new Table({
          width: { size: 9100, type: WidthType.DXA },
          rows: [servicesHeader, ...servicesRows, servicesTotalRow],
        }),

        new Paragraph({
          heading: HeadingLevel.HEADING_2,
          spacing: { before: 400, after: 150 },
          children: [new TextRun({ text: 'Детализация по специалистам', bold: true, size: 26 })],
        }),
        new Table({
          width: { size: 7600, type: WidthType.DXA },
          rows: [execHeader, ...execRows, execTotalRow],
        }),

        ...closing.split(/\r?\n/).filter(Boolean).map(text=>new Paragraph({children:[new TextRun({text,size:20})]})),
        new Paragraph({
          spacing: { before: 400 },
          children: [new TextRun({
            text: `Отчёт №${reportNo} от ${reportDate} по соглашению ${agreementRef(meta?.agreementNo, meta?.agreementDate) || '—'}`,
            size: 18,
          })],
        }),
        new Paragraph({
          spacing: { before: 120 },
          children: [new TextRun({ text: cabinetLine(settings), size: 16 })],
        }),
        ...settings.bankDetails.split(/\r?\n/).filter(Boolean).map(text=>new Paragraph({children:[new TextRun({text,size:16})]})),
      ],
    }],
  })

  const blob = await Packer.toBlob(doc)

  // Нативное скачивание через Blob URL — не зависит от file-saver,
  // что устраняет возможную несовместимость с динамическим импортом в Next.js
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  // В номере может быть «/» из номера соглашения — в имени файла он недопустим
  a.download = `${title.replace(/[\\/:*?"<>|]/g, '-')}.docx`
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
