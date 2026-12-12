-- Run after 01..14. Safe to rerun if an earlier version of 15 was applied.
begin;

alter table public.invoices enable row level security;

-- The permissive policy admits Owners; the restrictive policy also applies
-- to direct table deletes allowed by any broader FOR ALL policy.
drop policy if exists "invoices: owners can delete" on public.invoices;
create policy "invoices: owners can delete"
  on public.invoices
  for delete to authenticated
  using (public.app_role() = 'owner');

drop policy if exists "invoices: only owners can delete" on public.invoices;
create policy "invoices: only owners can delete"
  on public.invoices as restrictive
  for delete
  using (public.app_role() = 'owner');

grant delete on public.invoices to authenticated;

-- Invoice lines, work, and expenses already cascade. Retain the stock ledger
-- and the recorded stock usage when removing its invoice.
alter table public.inventory_movements
  drop constraint if exists inventory_movements_invoice_id_fkey,
  add constraint inventory_movements_invoice_id_fkey
    foreign key (invoice_id) references public.invoices(id) on delete set null;

create index if not exists inventory_movements_invoice_idx
  on public.inventory_movements (invoice_id)
  where invoice_id is not null;

create or replace function public.owner_delete_invoice(p_invoice_id uuid)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_deleted_id uuid;
begin
  if auth.uid() is null or public.app_role() is distinct from 'owner' then
    raise exception using errcode = '42501', message = 'Only Owners can delete invoices.';
  end if;

  delete from public.invoices
  where id = p_invoice_id
  returning id into v_deleted_id;

  if not found then
    raise exception using errcode = 'P0002', message = 'Invoice not found.';
  end if;

  return v_deleted_id;
end;
$$;

revoke all on function public.owner_delete_invoice(uuid) from public, anon;
grant execute on function public.owner_delete_invoice(uuid) to authenticated;

notify pgrst, 'reload schema';

commit;
