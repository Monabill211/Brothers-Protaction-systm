import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { format, isWithinInterval } from 'date-fns'
import { ar } from 'date-fns/locale'
import {
  MdChevronLeft,
  MdChevronRight,
  MdDeleteOutline,
  MdEdit,
  MdExpandLess,
  MdExpandMore,
} from 'react-icons/md'
import { toast } from 'sonner'
import { useAuth } from '../../auth/auth-context'
import { supabase } from '../../lib/supabase'
import { centerX, pad } from '../../lib/spacing'
import { money } from '../../lib/format'
import { SECTION_LABEL } from '../../lib/sections'
import {
  PERIODS,
  getRange,
  rangeLabel,
  shift,
  type Period,
} from '../../lib/periods'
import { EditInvoiceModal } from './Edting'

type Branch = { id: string; name: string }

export type Employee = {
  id: string
  full_name: string
  branch_id: string | null
}

export type Invoice = {
  id: string
  invoice_no: number
  branch_id: string
  car_model: string | null
  plate_number: string | null
  car_year: number | null
  car_color: string | null
  total_price: number
  notes: string | null
  created_at: string
  customer_name: string
  customer_phone: string | null
  kind: string
  lines: { description: string; amount: number }[]
  work: {
    employee_id: string
    section: string
    rate: number
    employee: string
    skip_inventory: boolean
    inventory_item_id: string | null
    inventory_item_name: string | null
    custom_service_name: string | null
  }[]
  expenses: { description: string; amount: number }[]
}

type OperationsExpense = {
  id: string
  branch_id: string
  date: string
  amount: number
  description: string
  type: string
  recorded_by: string | null
  invoice: string | null
  searchable: string[]
}

// Tailwind للـ layout والألوان بس، والـ padding/margin/gap كلها inline
const cardClass = 'rounded-2xl border border-ink-700 bg-ink-900'

const inputClass =
  'w-full rounded-lg border border-ink-700 bg-ink-950 text-base text-ink-100 ' +
  'placeholder:text-ink-400 outline-none transition ' +
  'focus:border-brand-500 focus:ring-2 focus:ring-brand-500/30'

const round2 = (n: number) => Math.round(n * 100) / 100

// ---------- الداتا ----------

// PostgREST ممكن يرجّع العلاقة كـ object أو array
function one<T>(v: unknown): T | undefined {
  return (Array.isArray(v) ? v[0] : v) as T | undefined
}

function parseInvoice(r: Record<string, unknown>): Invoice {
  const customer = one<{ name?: string; phone?: string | null }>(r.customers)

  const work = ((r.invoice_work ?? []) as Record<string, unknown>[]).map(
    (w) => ({
      employee_id: String(w.employee_id ?? ''),
      section: String(w.section),
      rate: Number(w.rate),
      skip_inventory: w.skip_inventory === true,
      inventory_item_id: (w.inventory_item_id as string | null) ?? null,
      inventory_item_name:
        (w.inventory_item_name as string | null) ??
        one<{ name?: string }>(w.inventory_items)?.name ??
        null,
      custom_service_name: (w.custom_service_name as string | null) ?? null,
      employee: one<{ full_name?: string }>(w.employees)?.full_name ?? '—',
    })
  )

  const expenses = (
    (r.invoice_expenses ?? []) as Record<string, unknown>[]
  ).map((e) => ({
    description: String(e.description),
    amount: Number(e.amount),
  }))

  // بنود الفاتورة العادية (اليدوي)، مرتبة زي ما اتكتبت
  const lines = ((r.invoice_lines ?? []) as Record<string, unknown>[])
    .slice()
    .sort((a, b) => Number(a.position) - Number(b.position))
    .map((l) => ({
      description: String(l.description),
      amount: Number(l.amount),
    }))

  return {
    id: String(r.id),
    invoice_no: Number(r.invoice_no),
    branch_id: String(r.branch_id),
    car_model: (r.car_model as string | null) ?? null,
    plate_number: (r.plate_number as string | null) ?? null,
    car_year: r.car_year == null ? null : Number(r.car_year),
    car_color: (r.car_color as string | null) ?? null,
    total_price: Number(r.total_price),
    notes: (r.notes as string | null) ?? null,
    created_at: String(r.created_at),
    customer_name: customer?.name ?? '—',
    customer_phone: customer?.phone ?? null,
    kind: String(r.kind ?? 'protection'),
    lines,
    work,
    expenses,
  }
}

async function fetchInvoices(from: Date, to: Date): Promise<Invoice[]> {
  const { data, error } = await supabase
    .from('invoices')
    .select(
      'id, invoice_no, branch_id, car_model, plate_number, car_year, car_color, total_price, notes, created_at, kind, ' +
        'customers(name, phone), ' +
        'invoice_lines(description, amount, position), ' +
        'invoice_work(employee_id, section, rate, skip_inventory, inventory_item_id, inventory_item_name, custom_service_name, inventory_items(name), employees(full_name)), ' +
        'invoice_expenses(description, amount)'
    )
    .gte('created_at', from.toISOString())
    .lte('created_at', to.toISOString())
    .order('created_at', { ascending: false })
  if (error) {
    console.error('Failed to load operations invoices:', error)
    throw error
  }

  return ((data ?? []) as unknown as Record<string, unknown>[]).map(
    parseInvoice
  )
}

async function fetchOperationsExpenses(
  from: Date,
  to: Date,
  branchId: string | null,
  isBranchManager: boolean
): Promise<OperationsExpense[]> {
  if (isBranchManager && !branchId) return []
  const fromDay = format(from, 'yyyy-MM-dd')
  const toDay = format(to, 'yyyy-MM-dd')

  let generalQuery = supabase
    .from('expenses')
    .select('id, branch_id, amount, reason, expense_date, created_at, profiles(full_name)')
    .gte('expense_date', fromDay)
    .lte('expense_date', toDay)
    .order('expense_date', { ascending: false })
    .order('created_at', { ascending: false })
  let invoiceQuery = supabase
    .from('invoice_expenses')
    .select('id, branch_id, invoice_id, description, amount, created_at, invoices(invoice_no, car_model, plate_number, customers(name))')
    .gte('created_at', from.toISOString())
    .lte('created_at', to.toISOString())
    .order('created_at', { ascending: false })

  if (branchId) {
    generalQuery = generalQuery.eq('branch_id', branchId)
    invoiceQuery = invoiceQuery.eq('branch_id', branchId)
  }

  const [generalResult, invoiceResult] = await Promise.all([
    generalQuery,
    invoiceQuery,
  ])
  if (generalResult.error) {
    console.error('Failed to load general operations expenses:', generalResult.error)
    throw generalResult.error
  }
  if (invoiceResult.error) {
    console.error('Failed to load invoice operations expenses:', invoiceResult.error)
    throw invoiceResult.error
  }

  const general = ((generalResult.data ?? []) as unknown as Record<string, unknown>[]).map((row) => {
    const profile = one<{ full_name?: string }>(row.profiles)
    const description = String(row.reason)
    return {
      id: `general-${String(row.id)}`,
      branch_id: String(row.branch_id),
      date: String(row.expense_date),
      amount: Number(row.amount),
      description,
      type: 'مصروف عام',
      recorded_by: profile?.full_name ?? null,
      invoice: null,
      searchable: [description, profile?.full_name ?? '', 'مصروف عام'],
    }
  })

  const jobExpenses = ((invoiceResult.data ?? []) as unknown as Record<string, unknown>[]).map((row) => {
    const invoice = one<Record<string, unknown>>(row.invoices)
    const customer = one<{ name?: string }>(invoice?.customers)
    const invoiceNo = invoice?.invoice_no == null ? null : String(invoice.invoice_no)
    const car = [invoice?.car_model, invoice?.plate_number].filter(Boolean).join(' · ')
    const invoiceLabel = invoiceNo
      ? `فاتورة #${invoiceNo}${customer?.name ? ` · ${customer.name}` : ''}${car ? ` · ${car}` : ''}`
      : car || customer?.name || `فاتورة ${String(row.invoice_id)}`
    const description = String(row.description)
    return {
      id: `job-${String(row.id)}`,
      branch_id: String(row.branch_id),
      date: String(row.created_at),
      amount: Number(row.amount),
      description,
      type: 'مصروف عملية',
      recorded_by: null,
      invoice: invoiceLabel,
      searchable: [description, invoiceLabel, invoiceNo ?? '', customer?.name ?? '', car, 'مصروف عملية'],
    }
  })

  return [...general, ...jobExpenses].sort(
    (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
  )
}

async function fetchBranches(): Promise<Branch[]> {
  const { data, error } = await supabase
    .from('branches')
    .select('id, name')
    .order('position', { ascending: true })
  if (error) throw error

  return (data ?? []) as Branch[]
}

async function fetchEmployees(): Promise<Employee[]> {
  const { data, error } = await supabase
    .from('employees')
    .select('id, full_name, branch_id')
    .order('full_name')
  if (error) throw error

  return (data ?? []) as Employee[]
}

// ---------- حسابات ----------

const jobExpensesOf = (inv: Invoice) =>
  round2(inv.expenses.reduce((s, e) => s + e.amount, 0))
const workCostOf = (inv: Invoice) =>
  round2(inv.work.reduce((s, w) => s + w.rate, 0))
const netOf = (inv: Invoice) =>
  round2(inv.total_price - jobExpensesOf(inv) - workCostOf(inv))

function tone(net: number) {
  if (net > 0) return 'text-emerald-400'
  if (net < 0) return 'text-brand-400'
  return 'text-ink-400'
}

function timeLabel(iso: string) {
  return new Date(iso).toLocaleTimeString('en-GB', {
    timeZone: 'Africa/Cairo',
    hour: '2-digit',
    minute: '2-digit',
  })
}

// ---------- مكونات صغيرة ----------

function Line({
  label,
  value,
  strong = false,
  valueClass = '',
}: {
  label: string
  value: number
  strong?: boolean
  valueClass?: string
}) {
  return (
    <div className="flex items-center justify-between" style={{ gap: 12 }}>
      <span className={strong ? 'font-bold' : 'text-ink-400'}>{label}</span>
      <span
        dir="ltr"
        className={`${strong ? 'text-base font-bold' : 'font-semibold'} ${valueClass}`}
      >
        {money(value)}
      </span>
    </div>
  )
}

function Stat({
  label,
  value,
  valueClass = '',
}: {
  label: string
  value: string
  valueClass?: string
}) {
  return (
    <div className={cardClass} style={pad(16)}>
      <p className="text-sm text-ink-400">{label}</p>
      <p
        dir="ltr"
        className={`text-right text-xl font-bold ${valueClass}`}
        style={{ marginTop: 6 }}
      >
        {value}
      </p>
    </div>
  )
}

function InvoiceCard({
  invoice,
  branchName,
  onEdit,
  onDelete,
}: {
  invoice: Invoice
  branchName: string
  onEdit: (inv: Invoice) => void
  onDelete?: (inv: Invoice) => void
}) {
  const [open, setOpen] = useState(false)
  const jobExpenses = jobExpensesOf(invoice)
  const workCost = workCostOf(invoice)
  const net = netOf(invoice)
  const when = new Date(invoice.created_at)

  return (
    <div className={cardClass}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-start justify-between text-start"
        style={{ ...pad(16, 20), gap: 12 }}
      >
        <div className="min-w-0">
          <div className="flex flex-wrap items-center" style={{ gap: 8 }}>
            <span className="font-bold">فاتورة #{invoice.invoice_no}</span>
            <span
              className="rounded-full bg-ink-800 text-xs font-semibold text-ink-100"
              style={pad(2, 10)}
            >
              {branchName}
            </span>
            {invoice.kind === 'manual' && (
              <span
                className="rounded-full bg-brand-600/15 text-xs font-semibold text-brand-400"
                style={pad(2, 10)}
              >
                فاتورة عادية
              </span>
            )}
          </div>
          <p className="truncate font-semibold" style={{ marginTop: 6 }}>
            {invoice.customer_name}
          </p>
          <p className="text-sm text-ink-400" style={{ marginTop: 2 }}>
            {[invoice.car_model, invoice.plate_number]
              .filter(Boolean)
              .join(' • ') || 'من غير بيانات عربية'}
          </p>
          <p className="text-xs text-ink-400" style={{ marginTop: 6 }}>
            {format(when, 'd MMMM yyyy', { locale: ar })} •{' '}
            <span dir="ltr">{timeLabel(invoice.created_at)}</span>
          </p>
        </div>

        <div className="flex shrink-0 items-center" style={{ gap: 4 }}>
          <span dir="ltr" className="font-bold">
            {money(invoice.total_price)}
          </span>
          {open ? <MdExpandLess size={24} /> : <MdExpandMore size={24} />}
        </div>
      </button>

      {open && (
        <div
          className="flex flex-col border-t border-ink-700 text-sm"
          style={{ ...pad(16, 20), gap: 16 }}
        >
          {invoice.kind === 'manual' && (
            <div className="flex flex-col" style={{ gap: 8 }}>
              <p className="font-bold">بنود الفاتورة</p>
              {invoice.lines.map((l, i) => (
                <div
                  key={i}
                  className="flex items-center justify-between"
                  style={{ gap: 12 }}
                >
                  <span>{l.description}</span>
                  <span dir="ltr" className="font-semibold">
                    {money(l.amount)}
                  </span>
                </div>
              ))}
            </div>
          )}

          {invoice.kind !== 'manual' && (
            <div className="flex flex-col" style={{ gap: 8 }}>
              <p className="font-bold">مين عمل إيه</p>
              {invoice.work.length === 0 && (
                <p className="text-ink-400">مفيش شغل متسجل.</p>
              )}
              {invoice.work.map((w, i) => (
                <div
                  key={i}
                  className="flex items-center justify-between"
                  style={{ gap: 12 }}
                >
                  <span>
                    {w.employee}{' '}
                    <span className="text-ink-400">
                      — {w.custom_service_name || SECTION_LABEL[w.section] || w.section}
                    </span>
                    {w.inventory_item_name && (
                      <span className="mr-2 text-xs text-ink-400">
                        الرول: {w.inventory_item_name}
                      </span>
                    )}
                    {w.skip_inventory && (
                      <span className="mr-2 rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-semibold text-amber-300">
                        No inventory deduction
                      </span>
                    )}
                  </span>
                  <span dir="ltr" className="font-semibold">
                    {money(w.rate)}
                  </span>
                </div>
              ))}
            </div>
          )}

          <div className="flex flex-col" style={{ gap: 8 }}>
            <p className="font-bold">مصروفات الشغل</p>
            {invoice.expenses.length === 0 && (
              <p className="text-ink-400">مفيش مصروفات.</p>
            )}
            {invoice.expenses.map((e, i) => (
              <div
                key={i}
                className="flex items-center justify-between"
                style={{ gap: 12 }}
              >
                <span>{e.description}</span>
                <span dir="ltr" className="font-semibold">
                  {money(e.amount)}
                </span>
              </div>
            ))}
          </div>

          <div
            className="flex flex-col border-t border-ink-700"
            style={{ paddingTop: 12, gap: 8 }}
          >
            <Line label="سعر الفاتورة" value={invoice.total_price} />
            <Line label="مصروفات الشغل" value={jobExpenses} />
            {invoice.kind !== 'manual' && (
              <Line label="نسب الموظفين" value={workCost} />
            )}
            <Line
              label="هامش العملية قبل المصروفات العامة"
              value={net}
              strong
              valueClass={tone(net)}
            />
          </div>

          {(invoice.customer_phone || invoice.notes) && (
            <div className="flex flex-col text-ink-400" style={{ gap: 4 }}>
              {invoice.customer_phone && (
                <p>
                  تليفون العميل:{' '}
                  <span dir="ltr" className="text-ink-100">
                    {invoice.customer_phone}
                  </span>
                </p>
              )}
              {invoice.notes && <p>ملاحظات: {invoice.notes}</p>}
            </div>
          )}

          <div
            className="flex flex-wrap justify-end border-t border-ink-700"
            style={{ paddingTop: 12, gap: 8 }}
          >
            {onDelete && (
              <button
                type="button"
                onClick={() => onDelete(invoice)}
                className="flex items-center rounded-lg border border-red-500/40 bg-red-500/10 text-sm font-semibold text-red-300 hover:bg-red-500/20"
                style={{ ...pad(8, 14), gap: 6 }}
              >
                <MdDeleteOutline size={18} aria-hidden="true" />
                حذف الفاتورة
              </button>
            )}
            <button
              type="button"
              onClick={() => onEdit(invoice)}
              className="flex items-center rounded-lg border border-brand-600/40 bg-brand-600/15 text-sm font-semibold text-brand-400 transition hover:bg-brand-600/25"
              style={{ ...pad(8, 14), gap: 6 }}
            >
              <MdEdit size={18} />
              تعديل الفاتورة
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

function DeleteInvoiceDialog({
  invoice,
  pending,
  error,
  onCancel,
  onConfirm,
}: {
  invoice: Invoice
  pending: boolean
  error: string | null
  onCancel: () => void
  onConfirm: () => void
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    dialog.showModal()
    cancelRef.current?.focus()
    return () => dialog.close()
  }, [])

  return (
    <dialog
      ref={dialogRef}
      dir="rtl"
      aria-labelledby="delete-invoice-title"
      aria-describedby="delete-invoice-warning"
      onCancel={(event) => {
        event.preventDefault()
        if (!pending) onCancel()
      }}
      className="m-auto w-[calc(100%-2rem)] max-w-md rounded-2xl border border-ink-700 bg-ink-900 text-ink-100 backdrop:bg-black/60"
      style={pad(20)}
    >
      <h2 id="delete-invoice-title" className="text-lg font-bold">
        حذف الفاتورة <bdi>#{invoice.invoice_no}</bdi>
      </h2>
      <p id="delete-invoice-warning" className="mt-2 text-sm text-ink-400">
        هيتم حذف الفاتورة وبنودها نهائيًا. الإجراء ده ما ينفعش تتراجع عنه.
      </p>
      {error && <p role="alert" className="mt-3 text-sm text-red-300">{error}</p>}
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <button
          ref={cancelRef}
          type="button"
          disabled={pending}
          onClick={onCancel}
          className="rounded-lg border border-ink-700 px-4 py-2 disabled:opacity-50"
        >
          إلغاء
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={onConfirm}
          className="rounded-lg bg-red-700 px-4 py-2 font-semibold text-white hover:bg-red-600 disabled:opacity-50"
        >
          {pending ? 'جاري الحذف...' : 'حذف الفاتورة'}
        </button>
      </div>
    </dialog>
  )
}

// ---------- الصفحة ----------

export default function Operations() {
  const queryClient = useQueryClient()
  const { session, profile } = useAuth()
  const canDelete = profile?.role === 'owner' && session?.user?.id === profile.id
  const [period, setPeriod] = useState<Period>('day')
  const [anchor, setAnchor] = useState(() => new Date())
  const [branchFilter, setBranchFilter] = useState<string>('all')
  const [search, setSearch] = useState('')
  const [editing, setEditing] = useState<Invoice | null>(null)
  const [deleting, setDeleting] = useState<Invoice | null>(null)

  const deleteInvoice = useMutation({
    mutationFn: async (invoice: Invoice) => {
      if (!canDelete) throw new Error('حذف الفواتير متاح للمالك فقط.')

      const { data, error } = await supabase.rpc('owner_delete_invoice', {
        p_invoice_id: invoice.id,
      })

      if (error) {
        const summary = error.code === 'PGRST202'
          ? 'شغّل ملف 15_owner_invoice_deletion.sql في Supabase الأول.'
          : error.code === '42501'
            ? 'تعذر الحذف بسبب صلاحيات الحساب.'
            : error.code === 'P0002'
              ? 'الفاتورة غير موجودة. حدّث قائمة الفواتير.'
              : 'تعذر حذف الفاتورة.'
        const details = [error.code, error.message, error.details, error.hint]
          .filter(Boolean)
          .join(' — ')
        throw new Error(details ? `${summary} ${details}` : summary)
      }
      if (data !== invoice.id) {
        throw new Error('Supabase ما أكدش حذف الفاتورة. حدّث القائمة واتأكد من حالة الفاتورة.')
      }
    },
    onSuccess: async (_, invoice) => {
      const operationsKey = ['operations']
      await queryClient.cancelQueries({ queryKey: operationsKey })
      queryClient.setQueriesData<Invoice[]>({ queryKey: operationsKey }, (cached) =>
        cached?.filter((row) => row.id !== invoice.id)
      )
      const affectedKeys = [
        operationsKey,
        ['finance'],
        ['customers'],
        ['customer-invoices'],
        ['inventory-movements'],
        ['service-alerts'],
        ['payroll-week'],
        ['closing-totals'],
        ['closing-details'],
      ]
      setDeleting(null)
      toast.success(`تم حذف الفاتورة #${invoice.invoice_no}`)
      await Promise.all(affectedKeys.map((queryKey) => queryClient.invalidateQueries({ queryKey })))
    },
  })

  const { from, to } = getRange(period, anchor)
  const includesToday = isWithinInterval(new Date(), { start: from, end: to })

  const branchesQuery = useQuery({
    queryKey: ['branches-list'],
    queryFn: fetchBranches,
  })

  const employeesQuery = useQuery({
    queryKey: ['employees-list'],
    queryFn: fetchEmployees,
  })

  const invoicesQuery = useQuery({
    queryKey: ['operations', format(from, 'yyyy-MM-dd'), format(to, 'yyyy-MM-dd')],
    queryFn: () => fetchInvoices(from, to),
  })

  const expensesQuery = useQuery({
    queryKey: [
      'operations-expenses',
      format(from, 'yyyy-MM-dd'),
      format(to, 'yyyy-MM-dd'),
      profile?.role === 'branch_manager' ? profile.branch_id : 'all-branches',
    ],
    queryFn: () =>
      fetchOperationsExpenses(
        from,
        to,
        profile?.role === 'branch_manager' ? profile.branch_id : null,
        profile?.role === 'branch_manager'
      ),
  })

  const branches = branchesQuery.data ?? []
  const employees = employeesQuery.data ?? []
  const branchName = (id: string) =>
    branches.find((b) => b.id === id)?.name ?? '—'

  const term = search.trim().toLowerCase()
  const invoices = (invoicesQuery.data ?? []).filter((inv) => {
    if (branchFilter !== 'all' && inv.branch_id !== branchFilter) return false
    if (!term) return true
    return [
      inv.customer_name,
      inv.plate_number ?? '',
      inv.car_model ?? '',
      String(inv.invoice_no),
    ].some((v) => v.toLowerCase().includes(term))
  })

  const expenses = (expensesQuery.data ?? []).filter((expense) => {
    if (branchFilter !== 'all' && expense.branch_id !== branchFilter) return false
    if (!term) return true
    return expense.searchable.some((value) => value.toLowerCase().includes(term))
  })

  const revenue = round2(invoices.reduce((s, i) => s + i.total_price, 0))
  const jobExpenses = round2(invoices.reduce((s, i) => s + jobExpensesOf(i), 0))
  const workCost = round2(invoices.reduce((s, i) => s + workCostOf(i), 0))
  const net = round2(revenue - jobExpenses - workCost)
  const expensesTotal = round2(expenses.reduce((sum, expense) => sum + expense.amount, 0))
  const generalExpensesTotal = round2(
    expenses
      .filter((expense) => expense.type === 'مصروف عام')
      .reduce((sum, expense) => sum + expense.amount, 0)
  )
  const netAfterExpenses = round2(net - generalExpensesTotal)

  const navBtnClass =
    'rounded-lg border border-ink-700 bg-ink-900 text-ink-100 transition ' +
    'hover:bg-ink-800 disabled:cursor-not-allowed disabled:opacity-40'

  const chip = (active: boolean) =>
    `shrink-0 rounded-full border text-sm font-semibold transition ${
      active
        ? 'border-brand-600 bg-brand-600 text-white'
        : 'border-ink-700 text-ink-400 hover:bg-ink-800 hover:text-ink-100'
    }`

  return (
    <div className="flex max-w-5xl flex-col" style={{ ...centerX, gap: 24 }}>
      <section>
        <h1 className="text-2xl font-bold sm:text-3xl">العمليات</h1>
        <p className="text-ink-400" style={{ marginTop: 8 }}>
          كل الفواتير في الفروع: مين عمل إيه، والمصروفات، وصافي كل عملية.
        </p>
      </section>

      {/* اختيار الفترة */}
      <div
        className="flex w-full rounded-xl border border-ink-700 bg-ink-900 sm:max-w-md"
        style={{ ...pad(4), gap: 4 }}
      >
        {PERIODS.map((p) => (
          <button
            key={p.key}
            type="button"
            onClick={() => {
              setPeriod(p.key)
              setAnchor(new Date())
            }}
            className={`flex-1 rounded-lg text-sm font-semibold transition ${
              period === p.key
                ? 'bg-brand-600 text-white'
                : 'text-ink-400 hover:bg-ink-800 hover:text-ink-100'
            }`}
            style={pad(8, 8)}
          >
            {p.label}
          </button>
        ))}
      </div>

      {/* التنقل بين الفترات */}
      <div className="flex items-center justify-between" style={{ gap: 8 }}>
        <button
          type="button"
          aria-label="الفترة السابقة"
          onClick={() => setAnchor((a) => shift(period, a, -1))}
          className={navBtnClass}
          style={pad(8)}
        >
          <MdChevronRight size={24} />
        </button>

        <div
          className="flex min-w-0 flex-col items-center text-center"
          style={{ gap: 4 }}
        >
          <p className="font-bold">{rangeLabel(period, from, to)}</p>
          {!includesToday && (
            <button
              type="button"
              onClick={() => setAnchor(new Date())}
              className="text-sm font-semibold text-brand-400 hover:underline"
            >
              ارجع للفترة الحالية
            </button>
          )}
        </div>

        <button
          type="button"
          aria-label="الفترة التالية"
          disabled={includesToday}
          onClick={() => setAnchor((a) => shift(period, a, 1))}
          className={navBtnClass}
          style={pad(8)}
        >
          <MdChevronLeft size={24} />
        </button>
      </div>

      {/* فلتر الفرع + البحث */}
      <div className="flex flex-col" style={{ gap: 12 }}>
        <div className="flex flex-wrap" style={{ gap: 8 }}>
          <button
            type="button"
            onClick={() => setBranchFilter('all')}
            className={chip(branchFilter === 'all')}
            style={pad(6, 16)}
          >
            كل الفروع
          </button>
          {branches.map((b) => (
            <button
              key={b.id}
              type="button"
              onClick={() => setBranchFilter(b.id)}
              className={chip(branchFilter === b.id)}
              style={pad(6, 16)}
            >
              {b.name}
            </button>
          ))}
        </div>

        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="ابحث باسم العميل أو رقم العربية أو رقم الفاتورة"
          className={`${inputClass} sm:max-w-md`}
          style={pad(12, 16)}
        />
      </div>

      {invoicesQuery.isLoading && <p className="text-ink-400">جاري التحميل...</p>}

      {(invoicesQuery.error || branchesQuery.error) && (
        <p
          className="rounded-lg border border-brand-700 bg-brand-900/40 text-sm text-brand-100"
          style={pad(16)}
        >
          حصل خطأ في تحميل العمليات
        </p>
      )}

      {invoicesQuery.data && (
        <>
          <section
            className="grid grid-cols-2 lg:grid-cols-4"
            style={{ gap: 12 }}
          >
            <Stat label="عدد العمليات" value={String(invoices.length)} />
            <Stat
              label="الإيرادات"
              value={money(revenue)}
              valueClass="text-emerald-400"
            />
            <Stat label="مصروفات الفواتير" value={money(jobExpenses)} />
            <Stat
              label="الربح قبل المصروفات العامة"
              value={money(net)}
              valueClass={tone(net)}
            />
          </section>

          {invoices.length === 0 ? (
            <p className="text-ink-400">مفيش عمليات في الفترة دي.</p>
          ) : (
            <section className="flex flex-col" style={{ gap: 12 }}>
              {invoices.map((inv) => (
                <InvoiceCard
                  key={inv.id}
                  invoice={inv}
                  branchName={branchName(inv.branch_id)}
                  onEdit={setEditing}
                  onDelete={canDelete ? (invoice) => {
                    deleteInvoice.reset()
                    setDeleting(invoice)
                  } : undefined}
                />
              ))}
            </section>
          )}

          <p className="text-xs text-ink-400">
            هامش العملية = سعر الفاتورة − مصروفات الفاتورة − نسب الموظفين. تُخصم
            المصروفات العامة في صافي الربح أسفل الصفحة.
          </p>
        </>
      )}

      <section className="flex flex-col" style={{ gap: 12 }}>
        <div className="flex flex-wrap items-center justify-between" style={{ gap: 12 }}>
          <h2 className="text-xl font-bold">مصروفات الشغل</h2>
        </div>

        {expensesQuery.isLoading && <p className="text-ink-400">جاري تحميل المصروفات...</p>}

        {expensesQuery.error && (
          <p
            className="rounded-lg border border-brand-700 bg-brand-900/40 text-sm text-brand-100"
            style={pad(16)}
          >
            حصل خطأ في تحميل المصروفات
          </p>
        )}

        {expensesQuery.data && expenses.length === 0 && (
          <p className="text-ink-400">لا توجد مصروفات</p>
        )}

        {expensesQuery.data && (
          <section className="grid grid-cols-1 sm:grid-cols-3" style={{ gap: 12 }}>
            <Stat label="إجمالي المصروفات" value={money(expensesTotal)} />
            <Stat label="الربح قبل المصروفات" value={money(net)} valueClass={tone(net)} />
            <Stat
              label="صافي الربح بعد المصروفات"
              value={money(netAfterExpenses)}
              valueClass={netAfterExpenses < 0 ? 'text-red-400' : tone(netAfterExpenses)}
            />
          </section>
        )}

        {expenses.length > 0 && (
          <div className="flex flex-col" style={{ gap: 10 }}>
            {expenses.map((expense) => (
              <article key={expense.id} className={cardClass} style={pad(16)}>
                <div className="flex flex-wrap items-start justify-between" style={{ gap: 12 }}>
                  <div className="flex flex-col" style={{ gap: 6 }}>
                    <div className="flex flex-wrap items-center" style={{ gap: 8 }}>
                      <span className="rounded-full border border-ink-700 text-xs text-ink-300" style={pad(4, 10)}>
                        {expense.type}
                      </span>
                      <span className="text-sm text-ink-400">
                        {format(
                          new Date(expense.date),
                          expense.date.length === 10 ? 'dd/MM/yyyy' : 'dd/MM/yyyy · HH:mm',
                          { locale: ar }
                        )}
                      </span>
                    </div>
                    <p className="font-semibold text-ink-100">{expense.description}</p>
                    {expense.invoice && (
                      <p className="text-sm text-ink-300">{expense.invoice}</p>
                    )}
                    {expense.recorded_by && (
                      <p className="text-xs text-ink-400">سجّله: {expense.recorded_by}</p>
                    )}
                  </div>
                  <p className="shrink-0 font-bold text-ink-100">{money(expense.amount)}</p>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      {editing && (
        <EditInvoiceModal
          invoice={editing}
          employees={employees}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null)
            queryClient.invalidateQueries({ queryKey: ['operations'] })
          }}
        />
      )}
      {canDelete && deleting && (
        <DeleteInvoiceDialog
          invoice={deleting}
          pending={deleteInvoice.isPending}
          error={deleteInvoice.error?.message ?? null}
          onCancel={() => setDeleting(null)}
          onConfirm={() => deleteInvoice.mutate(deleting)}
        />
      )}
    </div>
  )
}
