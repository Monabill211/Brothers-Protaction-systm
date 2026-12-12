-- Per-service roll selection and optional stock deduction.
-- Run after migrations 16 and 17. This migration only adds columns and
-- replaces create_invoice; it does not update or delete existing rows.

alter table public.invoice_work
  add column if not exists skip_inventory boolean not null default false,
  add column if not exists inventory_item_id uuid
    references public.inventory_items(id) on delete set null,
  add column if not exists inventory_item_name text,
  add column if not exists inventory_qty numeric;

alter table public.invoices
  add column if not exists car_year integer,
  add column if not exists car_color text;

create index if not exists invoice_work_inventory_item_idx
  on public.invoice_work (inventory_item_id)
  where inventory_item_id is not null;

create or replace function public.create_invoice(
  p_customer_id    uuid,
  p_customer_name  text,
  p_customer_phone text,
  p_car_model      text,
  p_plate_number   text,
  p_car_year       integer,
  p_car_color      text,
  p_total_price    numeric,
  p_notes          text,
  p_work           jsonb,
  p_expenses       jsonb,
  p_item_id        uuid,
  p_item_qty       numeric
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_customer uuid := p_customer_id;
  v_invoice uuid;
  v_no bigint;
  v_roll record;
  v_has_line_roll boolean;
begin
  if public.app_role() not in ('sales', 'branch_manager') then
    raise exception 'not allowed';
  end if;

  if p_total_price is null or p_total_price <= 0 then
    raise exception 'invalid price';
  end if;

  if jsonb_typeof(coalesce(p_work, '[]'::jsonb)) <> 'array'
     or jsonb_array_length(coalesce(p_work, '[]'::jsonb)) = 0 then
    raise exception 'no work selected';
  end if;

  if p_item_id is not null and not exists (
    select 1 from public.inventory_items i
     where i.id = p_item_id and i.branch_id = public.app_branch()
  ) then
    raise exception 'inventory item not found in your branch';
  end if;

  if exists (
    select 1 from jsonb_array_elements(p_work) w
     where nullif(w->>'inventory_item_id', '') is not null
       and not exists (
         select 1 from public.inventory_items i
          where i.id = (w->>'inventory_item_id')::uuid
            and i.branch_id = public.app_branch()
       )
  ) then
    raise exception 'inventory item not found in your branch';
  end if;

  if v_customer is null then
    if nullif(trim(p_customer_name), '') is null then
      raise exception 'customer name required';
    end if;
    insert into public.customers (name, phone)
    values (trim(p_customer_name), nullif(trim(p_customer_phone), ''))
    returning id into v_customer;
  elsif not exists (select 1 from public.customers where id = v_customer) then
    raise exception 'customer not found in your branch';
  end if;

  if exists (
    select 1 from jsonb_array_elements(p_work) w
     where not exists (
       select 1 from public.service_rates r
        where r.branch_id = public.app_branch()
          and r.section = w->>'section'
     )
  ) then
    raise exception 'missing service rate';
  end if;

  insert into public.invoices
    (customer_id, car_model, plate_number, car_year, car_color, total_price, notes)
  values (
    v_customer,
    nullif(trim(p_car_model), ''),
    nullif(trim(p_plate_number), ''),
    p_car_year,
    nullif(trim(p_car_color), ''),
    p_total_price,
    nullif(trim(p_notes), '')
  )
  returning id, invoice_no into v_invoice, v_no;

  v_has_line_roll := exists (
    select 1 from jsonb_array_elements(p_work) w
     where nullif(w->>'inventory_item_id', '') is not null
  );

  insert into public.invoice_work
    (invoice_id, employee_id, section, skip_inventory,
     inventory_item_id, inventory_item_name, inventory_qty)
  select
    v_invoice,
    (w->>'employee_id')::uuid,
    w->>'section',
    coalesce((w->>'skip_inventory')::boolean, false),
    coalesce(nullif(w->>'inventory_item_id', '')::uuid,
             case when not v_has_line_roll then p_item_id else null end),
    coalesce(
      (select i.name from public.inventory_items i
        where i.id = coalesce(nullif(w->>'inventory_item_id', '')::uuid,
                              case when not v_has_line_roll then p_item_id else null end)),
      nullif(w->>'inventory_item_name', '')
    ),
    coalesce(nullif(w->>'inventory_qty', '')::numeric,
             case when not v_has_line_roll and p_item_id is not null
                  then coalesce(p_item_qty, 1) else null end)
  from jsonb_array_elements(p_work) w;

  insert into public.invoice_expenses (invoice_id, description, amount)
  select v_invoice, trim(e->>'description'), (e->>'amount')::numeric
    from jsonb_array_elements(coalesce(p_expenses, '[]'::jsonb)) e;

  -- Only normal-mode work rows deduct stock. Skip-mode rows retain the roll
  -- id, name, and entered quantity, without calling the inventory ledger.
  if v_has_line_roll then
    for v_roll in
      select (w->>'inventory_item_id')::uuid as item_id,
             sum(coalesce(nullif(w->>'inventory_qty', '')::numeric, 1)) as qty
        from jsonb_array_elements(p_work) w
       where nullif(w->>'inventory_item_id', '') is not null
         and not coalesce((w->>'skip_inventory')::boolean, false)
       group by (w->>'inventory_item_id')::uuid
    loop
      perform public.deduct_inventory(v_roll.item_id, v_roll.qty, v_invoice);
    end loop;
  elsif p_item_id is not null
     and not exists (
       select 1 from jsonb_array_elements(p_work) w
        where coalesce((w->>'skip_inventory')::boolean, false)
     ) then
    -- Backward compatibility for callers using the original single-roll form.
    perform public.deduct_inventory(p_item_id, coalesce(p_item_qty, 1), v_invoice);
  end if;

  return jsonb_build_object('id', v_invoice, 'invoice_no', v_no);
end;
$$;

revoke all on function public.create_invoice(uuid, text, text, text, text, integer, text, numeric, text, jsonb, jsonb, uuid, numeric) from public, anon;
grant execute on function public.create_invoice(uuid, text, text, text, text, integer, text, numeric, text, jsonb, jsonb, uuid, numeric) to authenticated;

notify pgrst, 'reload schema';
