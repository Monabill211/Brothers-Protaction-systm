import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { MdDeleteOutline } from 'react-icons/md'
import { toast } from 'sonner'
import { money, parseAmount } from '../../lib/format'
import { pad } from '../../lib/spacing'
import { supabase } from '../../lib/supabase'

type Kind = 'advance' | 'extra'
const labels = { advance: 'سلفة', extra: 'يوم زيادة' }
const tables = { advance: 'employee_advances', extra: 'employee_extra_days' }
const buttonClass =
  'rounded-lg border border-ink-700 text-sm font-semibold transition hover:bg-ink-800 disabled:opacity-60'
const inputClass =
  'w-full min-w-0 rounded-lg border border-ink-700 bg-ink-950 text-base text-ink-100 outline-none transition focus:border-brand-500 focus:ring-2 focus:ring-brand-500/30'

async function fetchBalances() {
  const { data, error } = await supabase.rpc('advance_balances')
  if (error) throw error
  const rows = (data ?? []) as { employee_id: string; balance: number }[]
  return new Map(rows.map((row) => [row.employee_id, Number(row.balance)]))
}

async function fetchHistory(employeeId: string) {
  const [advances, extras] = await Promise.all([
    supabase.from('employee_advances')
      .select('id, advance_date, amount, note, created_at, advance_deductions(amount, week_start)')
      .eq('employee_id', employeeId),
    supabase.from('employee_extra_days')
      .select('id, extra_date, days, note, created_at')
      .eq('employee_id', employeeId),
  ])
  if (advances.error) throw advances.error
  if (extras.error) throw extras.error

  const advanceEntries = (advances.data ?? []).map((row) => ({
    kind: 'advance' as const,
    id: row.id,
    date: row.advance_date,
    createdAt: row.created_at,
    note: row.note,
    amount: Number(row.amount),
    deducted: (row.advance_deductions ?? []).reduce((sum, d) => sum + Number(d.amount), 0),
  }))
  const extraEntries = (extras.data ?? []).map((row) => ({
    kind: 'extra' as const,
    id: row.id,
    date: row.extra_date,
    createdAt: row.created_at,
    note: row.note,
    days: Number(row.days),
  }))
  return [...advanceEntries, ...extraEntries].sort(
    (a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt)
  )
}

type HistoryEntry = Awaited<ReturnType<typeof fetchHistory>>[number]

function AdvanceStatus({ amount, deducted }: { amount: number; deducted: number }) {
  if (deducted <= 0) return <>لسه ماتخصمتش</>
  if (amount - deducted < 0.005) return <>اتخصمت بالكامل</>
  return <>اتخصم <bdi dir="ltr">{money(deducted)}</bdi> والباقي <bdi dir="ltr">{money(amount - deducted)}</bdi></>
}

export default function EmployeeMoney({ employeeId }: { employeeId: string }) {
  const queryClient = useQueryClient()
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date())
  const [form, setForm] = useState<Kind | null>(null)
  const [showHistory, setShowHistory] = useState(false)
  const [value, setValue] = useState('')
  const [date, setDate] = useState(today)
  const [note, setNote] = useState('')
  const historyKey = ['employee-money-history', employeeId]
  const balances = useQuery({ queryKey: ['advance-balances'], queryFn: fetchBalances })
  const history = useQuery({
    queryKey: historyKey,
    queryFn: () => fetchHistory(employeeId),
    enabled: showHistory,
  })
  const balance = balances.data?.get(employeeId) ?? 0

  function refresh() {
    return Promise.all([
      queryClient.invalidateQueries({ queryKey: ['advance-balances'] }),
      queryClient.invalidateQueries({ queryKey: historyKey }),
      queryClient.invalidateQueries({ queryKey: ['payroll-week'] }),
    ])
  }

  const save = useMutation({
    mutationFn: async ({ kind, amount }: { kind: Kind; amount: number }) => {
      const common = { employee_id: employeeId, note: note.trim() || null }
      const { error } = kind === 'advance'
        ? await supabase.from(tables.advance).insert({ ...common, amount, advance_date: date })
        : await supabase.from(tables.extra).insert({ ...common, days: amount, extra_date: date })
      if (error) throw error
    },
    onSuccess: async () => {
      toast.success('تم الحفظ')
      setForm(null)
      await refresh()
    },
    onError: (error) => {
      console.error(error)
      toast.error('مقدرتش أحفظ. جرّب تاني')
    },
  })

  const remove = useMutation({
    mutationFn: async ({ kind, id }: HistoryEntry) => {
      const { error } = await supabase.from(tables[kind]).delete().eq('id', id)
      if (error) throw error
    },
    onSuccess: async () => {
      toast.success('تم المسح')
      await refresh()
    },
    onError: async (error) => {
      if (error.message.toLowerCase().includes('advance already deducted')) {
        toast.error('مينفعش تمسح السلفة عشان اتخصم منها')
        await refresh()
      } else {
        console.error(error)
        toast.error('مقدرتش أمسح التسجيل')
      }
    },
  })

  function openForm(kind: Kind) {
    setForm(kind === form ? null : kind)
    setValue(kind === 'extra' ? '1' : '')
    setDate(today)
    setNote('')
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!form || save.isPending) return
    const amount = parseAmount(value)
    if (amount === null || amount <= 0) {
      toast.error(form === 'advance' ? 'اكتب مبلغ أكبر من صفر' : 'اكتب عدد الأيام')
      return
    }
    if (form === 'extra' && (amount < 0.5 || amount > 31 || amount % 0.5 !== 0)) {
      toast.error('اكتب عدد الأيام من نص يوم لحد 31 يوم')
      return
    }
    if (!date || (form === 'advance' && date > today)) {
      toast.error(form === 'advance' ? 'اختار تاريخ السلفة لحد النهارده' : 'اختار تاريخ اليوم الزيادة')
      return
    }
    save.mutate({ kind: form, amount })
  }

  return (
    <div className="flex flex-col border-t border-ink-700" style={{ paddingTop: 12, gap: 12 }}>
      {balance > 0 && (
        <span className="self-start rounded-full bg-amber-500/10 text-xs font-semibold text-amber-300" style={pad(4, 12)}>
          سلفة: <bdi dir="ltr">{money(balance)}</bdi>
        </span>
      )}
      {balances.isError && <p className="text-sm text-brand-400">مقدرتش أحمّل رصيد السلف</p>}
      <div className="flex flex-wrap" style={{ gap: 8 }}>
        {(['advance', 'extra'] as const).map((kind) => (
          <button key={kind} type="button" aria-expanded={form === kind} disabled={save.isPending}
            className={buttonClass} style={pad(8, 12)} onClick={() => openForm(kind)}>
            {labels[kind]}
          </button>
        ))}
        <button type="button" aria-expanded={showHistory} className={buttonClass} style={pad(8, 12)}
          onClick={() => setShowHistory((open) => !open)}>
          السجل
        </button>
      </div>

      {form && (
        <form onSubmit={submit} className="flex flex-col rounded-lg border border-ink-700" style={{ ...pad(12), gap: 10 }}>
          <label className="flex flex-col text-sm font-semibold" style={{ gap: 4 }}>
            {form === 'advance' ? 'مبلغ السلفة' : 'عدد الأيام'}
            <span className="relative block">
              <input
                key={form}
                type={form === 'advance' ? 'text' : 'number'}
                inputMode="decimal"
                min={form === 'extra' ? 0.5 : undefined}
                max={form === 'extra' ? 31 : undefined}
                step={form === 'extra' ? 0.5 : undefined}
                required
                dir="ltr"
                value={value}
                onChange={(event) => setValue(event.target.value)}
                className={`${inputClass} text-left`}
                style={{ ...pad(10, 12), paddingRight: form === 'advance' ? 56 : 12 }}
              />
              {form === 'advance' && (
                <span className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 text-ink-400">ج.م</span>
              )}
            </span>
          </label>
          <label className="flex flex-col text-sm font-semibold" style={{ gap: 4 }}>
            التاريخ
            <input type="date" required value={date} max={form === 'advance' ? today : undefined}
              onChange={(event) => setDate(event.target.value)} className={inputClass} style={pad(10, 12)} />
          </label>
          <label className="flex flex-col text-sm font-semibold" style={{ gap: 4 }}>
            ملاحظة (اختياري)
            <input value={note} onChange={(event) => setNote(event.target.value)} className={inputClass} style={pad(10, 12)} />
          </label>
          <button type="submit" disabled={save.isPending} style={pad(8, 16)}
            className="self-start rounded-lg bg-brand-600 text-sm font-bold text-white transition hover:bg-brand-700 disabled:opacity-60">
            {save.isPending ? 'جاري الحفظ...' : 'حفظ'}
          </button>
        </form>
      )}

      {showHistory && (
        <div className="flex flex-col text-sm" style={{ gap: 8 }}>
          {history.isLoading && <p className="text-ink-400">جاري التحميل...</p>}
          {history.isError && <p className="text-brand-400">مقدرتش أحمّل السجل</p>}
          {history.data?.length === 0 && <p className="text-ink-400">لسه مفيش سلف أو أيام زيادة</p>}
          {history.data?.map((entry) => (
            <div key={`${entry.kind}-${entry.id}`} className="flex items-start justify-between rounded-lg bg-ink-950"
              style={{ ...pad(10, 12), gap: 8 }}>
              <div className="min-w-0">
                <p className="font-semibold">
                  {labels[entry.kind]} · {entry.kind === 'advance'
                    ? <bdi dir="ltr">{money(entry.amount)}</bdi>
                    : `${entry.days} يوم`}
                </p>
                <time dateTime={entry.date} dir="ltr" className="text-ink-400">{entry.date}</time>
                {entry.note && <p className="wrap-break-word text-ink-400">{entry.note}</p>}
                {entry.kind === 'advance' && (
                  <p className="text-ink-400"><AdvanceStatus amount={entry.amount} deducted={entry.deducted} /></p>
                )}
              </div>
              {(entry.kind === 'extra' || entry.deducted === 0) && (
                <button type="button" aria-label={`مسح ${labels[entry.kind]}`} disabled={remove.isPending}
                  className={`${buttonClass} shrink-0 text-brand-400`} style={pad(8)}
                  onClick={() => {
                    if (window.confirm(`تمسح التسجيل ده (${labels[entry.kind]})؟`)) remove.mutate(entry)
                  }}>
                  <MdDeleteOutline size={18} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
