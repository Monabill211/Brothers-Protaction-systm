-- Ensure columns selected by the operations page exist.
-- Safe to run after the base invoice tables and inventory_items are created.
-- Adds columns only; it does not update or delete existing rows.

alter table public.invoices
  add column if not exists kind text not null default 'protection'
    check (kind in ('protection', 'manual')),
  add column if not exists car_year integer,
  add column if not exists car_color text;

alter table public.invoice_work
  add column if not exists skip_inventory boolean not null default false,
  add column if not exists inventory_item_id uuid
    references public.inventory_items(id) on delete set null,
  add column if not exists inventory_item_name text,
  add column if not exists custom_service_name text;
