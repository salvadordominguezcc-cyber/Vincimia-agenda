-- 014_bandeja_crm.sql — Tablas de la Bandeja/CRM (Vincimia Agenda)
-- Aplicar en Supabase → SQL Editor → Run. UN SOLO ARCHIVO: con
-- este basta para que la Bandeja lea conversaciones reales.
-- Verificado 2026-12-08: `conversations` e `inbox_messages` NO
-- existen todavía en la nube (la migración 006 nunca se aplicó), así
-- que esto las crea desde cero, no migra datos. La tabla `memberships`
-- SÍ existe, así que las políticas de la 006 funcionan aquí.
-- Qué crea (idempotente: se puede correr dos veces):
--   conversations  + inbox_messages (base de la 006) con las
--     columnas de Messenger/Instagram de la 009 §2 (meta_sender_id,
--     meta_page_id) y las del CRM: tags, internal_notes, ai_summary,
--     last_read_at.
--   Índices y RLS con las políticas de la 006 (cada negocio ve solo
--   lo suyo por memberships; el rol anon no ve nada).
-- No toca citas, contactos, servicios, organizaciones ni el
-- interruptor de confirmaciones. No crea la tabla `flows` de la 006
-- (eso es de la página Flujos, aparte): si la 006 se aplica después,
-- sus políticas de conversations/inbox_messages ya existirán y esa
-- parte dará error de duplicado que se puede ignorar.
create table if not exists public.conversations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  contact_id uuid references public.contacts(id) on delete set null,
  contact_name text not null,
  contact_phone text,
  channel text not null default 'whatsapp'
    check (channel in ('whatsapp', 'facebook', 'instagram')),
  status text not null default 'abierta'
    check (status in ('abierta', 'asignada', 'resuelta')),
  assigned_to text,
  assigned_role text check (assigned_role in ('recepcionista', 'admin')),
  meta_sender_id text,
  meta_page_id text,
  tags text[] not null default '{}',
  internal_notes text not null default '',
  ai_summary text,
  last_read_at timestamptz,
  last_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.inbox_messages (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  sender text not null default 'paciente'
    check (sender in ('paciente', 'equipo', 'bot')),
  text text not null,
  meta_message_id text,
  is_draft boolean not null default false,
  created_at timestamptz not null default now()
);

-- Por si la 006 se aplicó a medias alguna vez: las columnas que
-- falten se agregan sin tocar los datos.
alter table public.conversations
  add column if not exists meta_sender_id text,
  add column if not exists meta_page_id text,
  add column if not exists tags text[] not null default '{}',
  add column if not exists internal_notes text not null default '',
  add column if not exists ai_summary text,
  add column if not exists last_read_at timestamptz;

alter table public.inbox_messages
  add column if not exists meta_message_id text,
  add column if not exists is_draft boolean not null default false;

alter table public.conversations enable row level security;
alter table public.inbox_messages enable row level security;

drop policy if exists "conversations_org" on public.conversations;
create policy "conversations_org" on public.conversations
  for all using (
    exists (select 1 from public.memberships m
      where m.organization_id = conversations.organization_id
      and m.user_id = auth.uid())
  );

drop policy if exists "inbox_messages_org" on public.inbox_messages;
create policy "inbox_messages_org" on public.inbox_messages
  for all using (
    exists (select 1 from public.memberships m
      where m.organization_id = inbox_messages.organization_id
      and m.user_id = auth.uid())
  );

create index if not exists idx_conversations_org_status
  on public.conversations (organization_id, status);
create index if not exists idx_inbox_messages_conversation
  on public.inbox_messages (conversation_id, created_at);
create index if not exists idx_conversations_meta_sender
  on public.conversations (organization_id, channel, meta_sender_id);
create index if not exists idx_conversations_phone
  on public.conversations (organization_id, contact_phone);
