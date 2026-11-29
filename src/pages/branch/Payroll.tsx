import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  addWeeks,
  endOfWeek,
  format,
  parseISO,
  startOfWeek,
} from 'date-fns'
import { ar } from 'date-fns/locale'
import { toast } from 'sonner'
import {
  MdCheckCircle,
  MdChevronLeft,
  MdChevronRight,
  MdPrint,
} from 'react-icons/md'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../auth/auth-context'
import { centerX, pad } from '../../lib/spacing'
import { money } from '../../lib/format'
import { SECTION_LABEL, SECTION_ORDER, type Section } from '../../lib/sections'
import { BRAND } from '../../lib/brand'
import {
  bandHeader,
  esc,
  footerHtml,
  num,
  openPrintWindow,
} from '../../lib/printTheme'

type Employee = {
  id: string
  full_name: string
  daily_rate: number
  is_active: boolean
}

type WorkLine = {
  section: Section
  label: string
  rate: number
  count: number
  amount: number
}

type Slip = {
  employee: Employee
  dailyRate: number
  days: number
  daysAmount: number
  workLines: WorkLine[]
  workAmount: number
  total: number
  extraDays: number
  extraAmount: number
  gross: number
  advanceOutstanding: number
  advanceDeduction: number
  net: number
}

type AttendanceRow = {
  employee_id: string
  work_date: string
  check_in: string | null
}
type WorkRow = { employee_id: string; section: Section; rate: number }
type WeekExtras = {
  employee_id: string
  extra_days: number
  extra_amount: number
  advance_outstanding: number
}
type RunRow = {
  employee_id: string
  days_worked: number
  days_amount: number
  work_amount: number
  total_amount: number
  extra_days: number
  extra_days_amount: number
  advance_deduction: number
  net_amount: number
  details: { daily_rate?: number; work?: WorkLine[] } | null
}

// Tailwind للـ layout والألوان بس، والـ padding/margin/gap كلها inline
const cardClass = 'rounded-2xl border border-ink-700 bg-ink-900'

const primaryBtnClass =
  'flex items-center justify-center rounded-lg bg-brand-600 text-sm font-bold text-white transition ' +
  'hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-60'

const ghostBtnClass =
  'flex items-center justify-center rounded-lg border border-ink-700 text-sm font-semibold text-ink-100 ' +
  'transition hover:bg-ink-800 disabled:cursor-not-allowed disabled:opacity-60'

const round2 = (n: number) => Math.round(n * 100) / 100
const cairoDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' })
const cairoHour = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Cairo',
  hour: '2-digit',
  hourCycle: 'h23',
})

function cairoToday() {
  return parseISO(cairoDate.format(new Date()))
}

// Both boundaries are Saturdays, when Cairo's offset is stable across midnight.
function cairoWeekBoundary(date: Date) {
  const midnightUtc = Date.parse(format(date, 'yyyy-MM-dd') + 'T00:00:00Z')
  const offsetHours = Number(cairoHour.format(midnightUtc))
  return new Date(midnightUtc - offsetHours * 60 * 60 * 1000).toISOString()
}

// ---------- الداتا ----------

async function fetchEmployees(): Promise<Employee[]> {
  const { data, error } = await supabase
    .from('employees')
    .select('id, full_name, daily_rate, is_active')
    .order('created_at', { ascending: true })
  if (error) throw error

  return (data ?? []).map((r) => ({
    id: r.id as string,
    full_name: r.full_name as string,
    daily_rate: Number(r.daily_rate),
    is_active: r.is_active as boolean,
  }))
}

async function fetchWeek(branchId: string, from: Date, to: Date) {
  const fromStr = format(from, 'yyyy-MM-dd')
  const toStr = format(to, 'yyyy-MM-dd')

  const [att, work, runs, branch, extras] = await Promise.all([
    supabase
      .from('attendance')
      .select('employee_id, work_date, check_in')
      .gte('work_date', fromStr)
      .lte('work_date', toStr),
    supabase
      .from('invoice_work')
      .select('employee_id, section, rate')
      .gte('created_at', cairoWeekBoundary(from))
      .lt('created_at', cairoWeekBoundary(addWeeks(from, 1))),
    supabase
      .from('payroll_runs')
      .select(
        'employee_id, days_worked, days_amount, work_amount, total_amount, extra_days, extra_days_amount, advance_deduction, net_amount, details'
      )
      .eq('week_start', fromStr),
    supabase.from('branches').select('name').eq('id', branchId).maybeSingle(),
    supabase.rpc('employee_week_extras', { p_week_start: fromStr }),
  ])

  if (att.error) throw att.error
  if (work.error) throw work.error
  if (runs.error) throw runs.error
  if (extras.error) throw extras.error

  return {
    attendance: (att.data ?? []) as AttendanceRow[],
    work: (work.data ?? []).map((w) => ({
      employee_id: w.employee_id as string,
      section: w.section as Section,
      rate: Number(w.rate),
    })) as WorkRow[],
    runs: (runs.data ?? []).map((r) => ({
      employee_id: r.employee_id as string,
      days_worked: Number(r.days_worked),
      days_amount: Number(r.days_amount),
      work_amount: Number(r.work_amount),
      total_amount: Number(r.total_amount),
      extra_days: Number(r.extra_days),
      extra_days_amount: Number(r.extra_days_amount),
      advance_deduction: Number(r.advance_deduction),
      net_amount: Number(r.net_amount),
      details: r.details as RunRow['details'],
    })) as RunRow[],
    extras: (extras.data ?? []) as WeekExtras[],
    branchName: (branch.data?.name as string | undefined) ?? '',
  }
}

// ---------- الحساب ----------

function buildSlip(
  emp: Employee,
  attendance: AttendanceRow[],
  work: WorkRow[],
  extras: WeekExtras | undefined
): Slip {
  // اليوم بيتحسب لو الموظف اتسجل له حضور
  const days = new Set(
    attendance
      .filter((a) => a.employee_id === emp.id && a.check_in)
      .map((a) => a.work_date)
  ).size

  const grouped = new Map<string, WorkLine>()
  for (const w of work) {
    if (w.employee_id !== emp.id) continue
    const key = `${w.section}|${w.rate}`
    const existing = grouped.get(key)
    if (existing) {
      existing.count += 1
      existing.amount = round2(existing.amount + w.rate)
    } else {
      grouped.set(key, {
        section: w.section,
        label: SECTION_LABEL[w.section] ?? w.section,
        rate: w.rate,
        count: 1,
        amount: w.rate,
      })
    }
  }

  const workLines = [...grouped.values()].sort(
    (a, b) =>
      SECTION_ORDER.indexOf(a.section) - SECTION_ORDER.indexOf(b.section) ||
      a.rate - b.rate
  )

  const daysAmount = round2(days * emp.daily_rate)
  const workAmount = round2(workLines.reduce((sum, l) => sum + l.amount, 0))
  const extraDays = Number(extras?.extra_days ?? 0)
  const extraAmount = Number(extras?.extra_amount ?? 0)
  const gross = round2(daysAmount + extraAmount + workAmount)
  const advanceOutstanding = Number(extras?.advance_outstanding ?? 0)
  const advanceDeduction = Math.min(advanceOutstanding, Math.max(gross, 0))

  return {
    employee: emp,
    dailyRate: emp.daily_rate,
    days,
    daysAmount,
    workLines,
    workAmount,
    extraDays,
    extraAmount,
    total: gross,
    gross,
    advanceOutstanding,
    advanceDeduction,
    net: round2(gross - advanceDeduction),
  }
}

function slipFromRun(emp: Employee, run: RunRow, advanceOutstanding: number): Slip {
  return {
    employee: emp,
    dailyRate: Number(run.details?.daily_rate ?? emp.daily_rate),
    days: run.days_worked,
    daysAmount: run.days_amount,
    workLines: (run.details?.work ?? []).map((l) => ({
      ...l,
      rate: Number(l.rate),
      count: Number(l.count),
      amount: Number(l.amount),
    })),
    workAmount: run.work_amount,
    total: run.total_amount,
    extraDays: run.extra_days,
    extraAmount: run.extra_days_amount,
    gross: run.total_amount,
    advanceOutstanding,
    advanceDeduction: run.advance_deduction,
    net: run.net_amount,
  }
}

// ---------- الطباعة / PDF ----------

function slipHtml(s: Slip, branchName: string, period: string) {
  const workRows = s.workLines.length
    ? s.workLines
        .map(
          (l) =>
            `<tr><td>${esc(l.label)}</td><td>${l.count}</td><td dir="ltr">${money(
              l.rate
            )}</td><td dir="ltr">${money(l.amount)}</td></tr>`
        )
        .join('')
    : '<tr><td colspan="4" class="muted">مفيش شغل متسجل في الأسبوع ده</td></tr>'

  return `
  <section class="page">
    ${bandHeader({ title: 'كشف قبض أسبوعي', subtitle: period })}

    <div class="cards">
      <div class="card">
        <div class="label">الموظف</div>
        <div class="value">${esc(s.employee.full_name)}</div>
      </div>
      <div class="card">
        <div class="label">أيام الحضور</div>
        <div class="value">${s.days} يوم</div>
      </div>
      <div class="card">
        <div class="label">اليومية</div>
        <div class="value" dir="ltr" style="text-align:right">${money(s.dailyRate)}</div>
      </div>
    </div>

    <h3>الحضور</h3>
    <table>
      <thead><tr><th>عدد الأيام</th><th>اليومية</th><th>المبلغ</th></tr></thead>
      <tbody><tr><td>${s.days}</td><td dir="ltr">${money(
        s.dailyRate
      )}</td><td dir="ltr">${money(s.daysAmount)}</td></tr>
      ${s.extraDays > 0 ? `<tr><td>يوم زيادة (${num(s.extraDays)})</td><td dir="ltr">${money(s.dailyRate)}</td><td dir="ltr">${money(s.extraAmount)}</td></tr>` : ''}
      </tbody>
    </table>

    <h3>الشغل</h3>
    <table>
      <thead><tr><th>الجزء / الخدمة</th><th>العدد</th><th>النسبة</th><th>المبلغ</th></tr></thead>
      <tbody>${workRows}</tbody>
      <tfoot><tr><td colspan="3">إجمالي الشغل</td><td dir="ltr">${money(
        s.workAmount
      )}</td></tr></tfoot>
    </table>

    <div class="summary">
      <div><span>الإجمالي</span><span dir="ltr">${money(s.gross)}</span></div>
      <div><span>خصم السلف</span><span dir="ltr">${money(s.advanceDeduction ? -s.advanceDeduction : 0)}</span></div>
      <div><strong>الصافي</strong><strong dir="ltr">${money(s.net)}</strong></div>
    </div>
    <div class="total">
      <span>الصافي المستحق للموظف</span>
      <span class="amount" dir="ltr">${money(s.net)}</span>
    </div>

    <div class="note">${esc(BRAND.payslipNote)}</div>

    <div class="sign">
      <div>توقيع الموظف</div>
      <div>توقيع المسؤول</div>
    </div>

    <p class="thanks">${esc(BRAND.payslipThanks)}</p>

    ${footerHtml(branchName)}
  </section>`
}

function printSlips(slips: Slip[], branchName: string, period: string) {
  openPrintWindow(
    `كشف قبض - ${period}`,
    slips.map((s) => slipHtml(s, branchName, period)).join('')
  )
}

// ---------- مكونات صغيرة ----------

function Row({
  label,
  value,
  strong = false,
}: {
  label: ReactNode
  value: number
  strong?: boolean
}) {
  return (
    <div className="flex items-center justify-between" style={{ gap: 12 }}>
      <span className={strong ? 'font-bold' : 'text-ink-400'}>{label}</span>
      <span
        dir="ltr"
        className={strong ? 'text-lg font-bold' : 'font-semibold'}
      >
        {money(value)}
      </span>
    </div>
  )
}

function SlipCard({
  slip,
  approved,
  changed,
  approving,
  approvalPending,
  onApprove,
  onPrint,
}: {
  slip: Slip
  approved: boolean
  changed: boolean
  approving: boolean
  approvalPending: boolean
  onApprove: () => void
  onPrint: () => void
}) {
  return (
    <div
      className={`${cardClass} flex flex-col ${
        slip.employee.is_active ? '' : 'opacity-70'
      }`}
      style={{ ...pad(20), gap: 14 }}
    >
      <div className="flex items-start justify-between" style={{ gap: 8 }}>
        <h3 className="min-w-0 truncate text-lg font-bold">
          {slip.employee.full_name}
        </h3>
        <span
          className={`shrink-0 rounded-full text-xs font-semibold ${
            approved
              ? 'bg-emerald-500/15 text-emerald-400'
              : 'bg-ink-800 text-ink-400'
          }`}
          style={pad(4, 12)}
        >
          {approved ? 'معتمد' : 'لسه مش معتمد'}
        </span>
      </div>

      <div className="flex flex-col text-sm" style={{ gap: 8 }}>
        <Row
          label={<>الحضور ({slip.days} يوم × <bdi dir="ltr">{money(slip.dailyRate)}</bdi>)</>}
          value={slip.daysAmount}
        />
        {slip.extraDays > 0 && (
          <Row
            label={<>يوم زيادة ({num(slip.extraDays)} × <bdi dir="ltr">{money(slip.dailyRate)}</bdi>)</>}
            value={slip.extraAmount}
          />
        )}
        {slip.workLines.map((l) => (
          <Row
            key={`${l.section}-${l.rate}`}
            label={<>{l.label} ({l.count} × <bdi dir="ltr">{money(l.rate)}</bdi>)</>}
            value={l.amount}
          />
        ))}
        {slip.workLines.length === 0 && (
          <p className="text-ink-400">مفيش شغل متسجل الأسبوع ده.</p>
        )}

        <div className="border-t border-ink-700" style={{ marginTop: 4 }} />
        <Row label="الإجمالي" value={slip.gross} />
        {slip.advanceDeduction > 0 && <Row label="خصم السلف" value={-slip.advanceDeduction} />}
        <Row label="الصافي" value={slip.net} strong />
        {slip.advanceOutstanding > slip.advanceDeduction && (
          <p className="text-xs text-ink-400">
            فاضل سلفة <bdi dir="ltr">{money(slip.advanceOutstanding - slip.advanceDeduction)}</bdi> هتتخصم الأسابيع الجاية
          </p>
        )}
      </div>

      {changed && (
        <p
          className="rounded-lg bg-amber-500/10 text-xs text-amber-300"
          style={pad(10, 12)}
        >
          فيه تغييرات اتسجلت بعد الاعتماد. دوس &quot;تحديث الاعتماد&quot; تحت
          عشان الأرقام تتحدّث.
        </p>
      )}

      <div className="flex" style={{ gap: 8 }}>
        {(!approved || changed) && (
          <button
            type="button"
            disabled={approvalPending}
            onClick={onApprove}
            className={`${primaryBtnClass} flex-1`}
            style={{ ...pad(10, 16), gap: 6 }}
          >
            <MdCheckCircle size={18} />
            {approving
              ? 'جاري الاعتماد...'
              : approved
                ? 'تحديث الاعتماد'
                : 'اعتماد القبض'}
          </button>
        )}
        <button
          type="button"
          onClick={onPrint}
          className={`${ghostBtnClass} flex-1`}
          style={{ ...pad(10, 16), gap: 6 }}
        >
          <MdPrint size={18} />
          طباعة / PDF
        </button>
      </div>
    </div>
  )
}

// ---------- الصفحة ----------

export default function Payroll() {
  const { profile } = useAuth()
  const queryClient = useQueryClient()
  const [anchor, setAnchor] = useState(cairoToday)

  const branchId = profile?.branch_id ?? null

  // الأسبوع بيبدأ السبت وبينتهي الجمعة
  const from = startOfWeek(anchor, { weekStartsOn: 6 })
  const to = endOfWeek(anchor, { weekStartsOn: 6 })
  const fromStr = format(from, 'yyyy-MM-dd')
  const includesToday = format(startOfWeek(cairoToday(), { weekStartsOn: 6 }), 'yyyy-MM-dd') === fromStr
  const period = `من ${format(from, 'd MMMM', { locale: ar })} إلى ${format(
    to,
    'd MMMM yyyy',
    { locale: ar }
  )}`

  const employeesQuery = useQuery({
    queryKey: ['employees'],
    queryFn: fetchEmployees,
  })

  const weekQuery = useQuery({
    queryKey: ['payroll-week', branchId, fromStr],
    queryFn: () => fetchWeek(branchId as string, from, to),
    enabled: !!branchId,
  })

  const employees = employeesQuery.data ?? []
  const week = weekQuery.data

  // لكل موظف: الأرقام الحية + الأرقام المعتمدة (لو اتعمل اعتماد)
  const items = week
    ? employees
        .map((emp) => {
          const extras = week.extras.find((row) => row.employee_id === emp.id)
          const live = buildSlip(emp, week.attendance, week.work, extras)
          const run = week.runs.find((r) => r.employee_id === emp.id)
          const saved = run ? slipFromRun(emp, run, live.advanceOutstanding) : null
          return {
            live,
            saved,
            slip: saved ?? live,
            changed: !!saved && (
              Math.abs(saved.gross - live.gross) > 0.005 ||
              Math.abs(saved.advanceDeduction - live.advanceDeduction) > 0.005
            ),
          }
        })
        .filter(({ live, saved }) => live.employee.is_active || live.gross > 0 ||
          saved || live.extraDays > 0 || live.advanceDeduction > 0)
    : []

  const grandNet = round2(items.reduce((sum, i) => sum + i.slip.net, 0))
  const grandGross = round2(items.reduce((sum, i) => sum + i.slip.gross, 0))
  const grandDeductions = round2(items.reduce((sum, i) => sum + i.slip.advanceDeduction, 0))
  const approvedCount = items.filter((i) => i.saved).length
  // اعتماد موظف واحد في المرة
  const approveMutation = useMutation({
    mutationFn: async ({ live, weekStart }: { live: Slip; weekStart: string }) => {
      const { error } = await supabase.rpc('approve_payroll', {
        p_employee_id: live.employee.id,
        p_week_start: weekStart,
        p_days_worked: live.days,
        p_days_amount: live.daysAmount,
        p_work_amount: live.workAmount,
        p_details: { daily_rate: live.dailyRate, work: live.workLines },
      })
      if (error) throw error
    },
    onSuccess: async (_data, { live }) => {
      toast.success(`تم اعتماد ${live.employee.full_name}`)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['payroll-week'] }),
        queryClient.invalidateQueries({ queryKey: ['advance-balances'] }),
        queryClient.invalidateQueries({ queryKey: ['employee-money-history', live.employee.id] }),
      ])
    },
    onError: (e) => {
      console.error(e)
      const code = 'code' in e ? e.code : undefined
      toast.error(code === 'PGRST202' || code === '42883'
        ? 'دالة اعتماد القبض مش موجودة. شغّل ملف SQL رقم 18 وجرّب تاني'
        : 'مقدرتش أعتمد القبض. اتأكد إنك داخل بحساب مدير الفرع وجرّب تاني')
    },
  })

  const navBtnClass =
    'rounded-lg border border-ink-700 bg-ink-900 text-ink-100 transition ' +
    'hover:bg-ink-800 disabled:cursor-not-allowed disabled:opacity-40'

  return (
    <div className="flex max-w-5xl flex-col" style={{ ...centerX, gap: 24 }}>
      <section>
        <h1 className="text-2xl font-bold sm:text-3xl">القبض الأسبوعي</h1>
        <p className="text-ink-400" style={{ marginTop: 8 }}>
          حضور وشغل كل موظف في الأسبوع، واعتماد القبض وطباعة الكشف.
        </p>
      </section>

      {!branchId && (
        <p
          className="rounded-lg border border-brand-700 bg-brand-900/40 text-sm text-brand-100"
          style={pad(16)}
        >
          الصفحة دي لمدير الفرع بس. ادخل بحساب مدير فرع عشان تشوف القبض.
        </p>
      )}

      {/* التنقل بين الأسابيع */}
      <div className="flex items-center justify-between" style={{ gap: 8 }}>
        <button
          type="button"
          aria-label="الأسبوع السابق"
          onClick={() => setAnchor((a) => addWeeks(a, -1))}
          className={navBtnClass}
          style={pad(8)}
        >
          <MdChevronRight size={24} />
        </button>

        <div
          className="flex min-w-0 flex-col items-center text-center"
          style={{ gap: 4 }}
        >
          <p className="font-bold">{period}</p>
          {!includesToday && (
            <button
              type="button"
              onClick={() => setAnchor(cairoToday())}
              className="text-sm font-semibold text-brand-400 hover:underline"
            >
              ارجع للأسبوع الحالي
            </button>
          )}
        </div>

        <button
          type="button"
          aria-label="الأسبوع التالي"
          disabled={includesToday}
          onClick={() => setAnchor((a) => addWeeks(a, 1))}
          className={navBtnClass}
          style={pad(8)}
        >
          <MdChevronLeft size={24} />
        </button>
      </div>

      {(employeesQuery.isLoading || weekQuery.isLoading) && branchId && (
        <p className="text-ink-400">جاري التحميل...</p>
      )}

      {(employeesQuery.error || weekQuery.error) && (
        <p
          className="rounded-lg border border-brand-700 bg-brand-900/40 text-sm text-brand-100"
          style={pad(16)}
        >
          مقدرتش أحمّل القبض. اتأكد إنك داخل بحساب مدير الفرع وإن ملفات الـ SQL، ومنها ملف 18،
          اتشغلت.
        </p>
      )}

      {week && employees.length === 0 && (
        <p className="text-ink-400">
          لسه مفيش موظفين.{' '}
          <Link to="/branch/employees" className="text-brand-400 underline">
            ضيف الموظفين الأول
          </Link>
        </p>
      )}

      {week && items.length > 0 && (
        <>
          {/* الإجمالي والأزرار */}
          <section
            className={`${cardClass} flex flex-col sm:flex-row sm:items-center sm:justify-between`}
            style={{ ...pad(20), gap: 16 }}
          >
            <div>
              <p className="text-sm text-ink-400">صافي قبض الأسبوع</p>
              <p
                dir="ltr"
                className="text-right text-2xl font-bold"
                style={{ marginTop: 4 }}
              >
                {money(grandNet)}
              </p>
              <p className="text-sm text-ink-400" style={{ marginTop: 4 }}>
                الإجمالي <bdi dir="ltr">{money(grandGross)}</bdi>
                {' · '}خصم السلف <bdi dir="ltr">{money(grandDeductions)}</bdi>
              </p>
              <p className="text-sm text-ink-400" style={{ marginTop: 4 }}>
                معتمد {approvedCount} من {items.length}
              </p>
            </div>

            <div className="flex flex-col sm:flex-row" style={{ gap: 8 }}>
              <button
                type="button"
                onClick={() =>
                  printSlips(
                    items.map((i) => i.slip),
                    week.branchName,
                    period
                  )
                }
                className={ghostBtnClass}
                style={{ ...pad(12, 20), gap: 6 }}
              >
                <MdPrint size={20} />
                طباعة الكل
              </button>
            </div>
          </section>

          {/* كارت لكل موظف */}
          <section className="grid md:grid-cols-2" style={{ gap: 16 }}>
            {items.map((i) => (
              <SlipCard
                key={i.slip.employee.id}
                slip={i.slip}
                approved={!!i.saved}
                changed={i.changed}
                approving={approveMutation.isPending &&
                  approveMutation.variables?.live.employee.id === i.slip.employee.id &&
                  approveMutation.variables.weekStart === fromStr}
                approvalPending={approveMutation.isPending}
                onApprove={() => approveMutation.mutate({ live: i.live, weekStart: fromStr })}
                onPrint={() => printSlips([i.slip], week.branchName, period)}
              />
            ))}
          </section>

          <p className="text-xs text-ink-400">
            الحضور بيتحسب من تسجيل السيلز للموظفين، والشغل من الفواتير. اعتمد
            كل موظف لوحده من الكارت بتاعه، وبعد الاعتماد الأرقام بتتثبّت وبتظهر
            في الملخصات المالية بتاعت المناجر. في نافذة الطباعة اختار
            &quot;Save as PDF&quot; عشان تطلع ملف PDF.
          </p>
        </>
      )}
    </div>
  )
}
