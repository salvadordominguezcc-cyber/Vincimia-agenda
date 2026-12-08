-- 013_chat_booking.sql — Reserva de citas dentro del chat (sin link).
-- Aplicar en el SQL Editor de Supabase (proyecto vincimia-agenda).
-- Después de aplicarla: en Instagram/TikTok el flujo conversacional
-- guarda su paso en chat_booking_states; el Flow de WhatsApp y el
-- webview de Messenger crean citas con su propio source.
--
-- 1) Estado del flujo conversacional (Instagram / TikTok).
--    Una fila por paciente y canal; se borra al terminar o cancelar.
create table if not exists public.chat_booking_states (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  channel text not null check (channel in ('instagram_dm', 'tiktok_dm', 'messenger_webview')),
  sender_id text not null,
  state jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (organization_id, channel, sender_id)
);

-- 2) TikTok en la organización (el negocio se resuelve por su
--    tiktok_business_id, igual que Messenger/Instagram por su page id).
alter table public.organizations
  add column if not exists tiktok_business_id text,
  add column if not exists tiktok_bot_enabled boolean not null default false;

-- 3) Nuevos orígenes de cita. Los nombres de los CHECK son los
--    automáticos de Postgres (tabla_columna_check). Si el ADD falla
--    por un nombre distinto en la nube, ver el nombre real en
--    information_schema.table_constraints y ajustar el DROP.
alter table public.appointments
  drop constraint if exists appointments_source_check;
alter table public.appointments
  add constraint appointments_source_check
  check (source in (
    'google_calendar', 'excel_promoter', 'vincimia_link', 'whatsapp_bot',
    'vapi_voice', 'whatsapp_flow', 'messenger_webview', 'instagram_dm', 'tiktok_dm'
  ));

-- 4) Canal 'tiktok' en la bandeja (conversations).
alter table public.conversations
  drop constraint if exists conversations_channel_check;
alter table public.conversations
  add constraint conversations_channel_check
  check (channel in ('whatsapp', 'facebook', 'instagram', 'tiktok'));
