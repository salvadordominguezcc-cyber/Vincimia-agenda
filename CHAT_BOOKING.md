# Reserva de citas dentro del chat (sin link) — Dentiplus Mexicali

Aprobado por Salvador el 2026-12-07. Cuatro canales: WhatsApp (Flow
nativo), Messenger (formulario en webview), Instagram (conversacional
con botones) y TikTok (conversacional con botones, API oficial de
TikTok Business Messaging).

## Reglas de negocio (no se tocaron)

- Servicios y precios de bienvenida, únicos permitidos: Valoración
  GRATIS $0 (30 min), Limpieza Profilaxis $250 (30 min), Limpieza
  Profunda $350 (45 min), Resina chica $250 (30 min), Reconstrucción
  de muela con resina $400 (45 min), Mensualidad Brackets metálicos
  $400 (60 min). Siempre "Resina chica" y "Reconstrucción de muela".
- Horario lun–sáb 09:00–18:00, comida 13:00–14:00 bloqueada, buffer
  30 min, sin inicios después de las 12:00 en la mañana ni de las
  17:00 en la tarde, máximo 2 pacientes por horario (el 3ro se rechaza).
- **Las confirmaciones de Vincimia siguen APAGADAS** (decisión de
  Salvador 2026-11-28). Las citas de estos canales nacen PENDIENTES
  (como las del agente de voz), NO se crea evento de Google, NO se
  manda la plantilla confirmacion_cita ni ningún WhatsApp de
  confirmación. Al paciente se le dice dentro del chat que su
  solicitud quedó registrada y que la clínica le confirma por WhatsApp.
- Español siempre, respuestas cortas.

## Cómo funciona cada canal

### 1. WhatsApp — Flow nativo (prioridad 1, listo para encender)

- El bot manda el Flow (formulario dentro de WhatsApp) cuando el
  paciente quiere agendar. Pantallas: tratamiento con precios →
  fecha → hora (solo huecos libres) → nombre completo → listo.
- Al completarlo, Meta manda un `nfm_reply` al webhook y se crea la
  cita pendiente con las mismas validaciones del agente de voz
  (máx. 2 por horario, re-chequeo del hueco antes de crear).
- Si el horario se ocupó entre tanto, se le reabre el Flow para
  elegir otro.
- Archivos: `whatsapp-flow/flow.json` (Flow v6.2),
  `src/lib/whatsapp-flow.ts` (envío),
  `src/app/api/whatsapp/flow/route.ts` (intercambio de datos,
  RSA-OAEP + AES-GCM), `src/app/api/webhook/whatsapp/route.ts`
  (recibe el `nfm_reply` y crea la cita).
- Si el Flow no está configurado (`WHATSAPP_FLOW_ID` vacío), el bot
  manda el link de reserva de antes. Nada se rompe.
- Pasos en Meta (comandos exactos en `whatsapp-flow/README.md`):
  generar par RSA 2048, subir la llave pública a la WABA, crear el
  Flow con `flow.json`, publicarlo, poner `WHATSAPP_FLOW_ID` y
  `WHATSAPP_FLOW_PRIVATE_KEY` en Cloudflare y redesplegar.

### 2. Messenger — formulario en webview

- Al pedir agendar, el bot manda un botón "Agendar cita" que abre
  `/reserva-chat` dentro de Messenger (sin salir del chat). Mismos
  campos y validaciones que el Flow. Al enviar, muestra la
  confirmación de registro.
- Archivos: `src/app/reserva-chat/page.tsx`,
  `src/lib/meta-channels.ts` (`graphSendWebviewButton`).
- No se puede probar aún: Messenger no está conectado (falta
  migración 009, `META_PAGE_ACCESS_TOKEN`, `META_VERIFY_TOKEN` y el
  registro de la página en `organizations.meta_page_id`).

### 3. Instagram — conversacional con botones

- El bot pregunta paso a paso con respuestas rápidas: tratamiento →
  día → hora → nombre → WhatsApp (opcional). Los botones usan
  payloads `BK|...` y el estado vive en `chat_booking_states`.
- Archivos: `src/lib/chat-booking-conv.ts` (máquina de estados),
  `src/lib/meta-channels.ts` (intercepción en `handleMetaIncoming`).
- No se puede probar aún: misma limitación de conexión que
  Messenger (`META_INSTAGRAM_TOKEN`, `meta_instagram_id`).

### 4. TikTok — conversacional con botones

- Igual que Instagram, con la API oficial de TikTok Business
  Messaging v1.3: tarjetas `QA_BUTTON_CARD` para los botones y
  webhook `im_receive_msg`.
- Archivos: `src/lib/tiktok.ts`, `src/app/api/webhook/tiktok/route.ts`.
- No se puede probar aún: falta cuenta TikTok Business con acceso a
  la API de mensajería (revisión de seguridad de TikTok, puede
  tardar semanas), `TIKTOK_ACCESS_TOKEN`, `TIKTOK_BUSINESS_ID` y
  `organizations.tiktok_business_id`.

## Núcleo compartido

- `src/lib/server-chat-booking.ts`: servicios, `createChatAppointment`
  (re-chequeo de hueco, máx. 2, idempotencia), estado del flujo
  (`chat_booking_states`), mensajes de registro.
- `src/app/api/chat-booking/slots|create|status/route.ts`: huecos,
  creación y estado de la cita (los usan el webview y el flujo
  conversacional).
- Migración `supabase/migrations/013_chat_booking.sql`: tabla
  `chat_booking_states`, columnas `tiktok_business_id` /
  `tiktok_bot_enabled` en organizations, orígenes nuevos en
  `appointments.source` (`vapi_voice`, `whatsapp_flow`,
  `messenger_webview`, `instagram_dm`, `tiktok_dm`) y canal
  `tiktok` en `conversations.channel`.
- Si la migración 013 no está aplicada, los flujos conversacionales
  caen al pase a WhatsApp de antes (no se deja al paciente sin
  respuesta); el Flow y el webview siguen creando citas con source
  `whatsapp_bot` como respaldo.

## El menú y el silencio del 2026-12-07 21:03

Prueba en vivo de Salvador: escribió "HolA" y el bot contestó con
un menú de opciones 1-4; al contestar "1" (valoración) y luego
"Ubicacion", el bot no respondió nada en 4 minutos.

Causa (revisado en código, no adivinado):

1. El menú 1-4 no existía en código: lo improvisó la IA en el
   saludo. Un "1" no tenía respuesta fija en ningún lado
   (`detectaIntencionCita("1")` es falso, `demoReply` no tenía rama
   para "1" ni para "ubicación"), y el prompt de la IA le prohibía
   dar direcciones sin darle nunca la dirección real.
2. El webhook esperaba a la IA en línea antes de contestar: Gemini
   (modelo `gemini-2.0-flash`, retirado, falla con 404/503 o se
   cuelga hasta 20 s) y luego Groq (hasta 20 s) sumaban hasta 40 s,
   más que el límite de ~30 s de la función edge. Si se pasaba, la
   función moría antes de mandar nada, el error se tragaba con
   `.catch(() => undefined)` y Meta no recibía ni 200: silencio
   total, sin rastro.

Arreglo (en este mismo despliegue):

- Menú fijo en código (`MENU_TEXT` en `src/lib/unified-bot.ts`):
  1. Valoración gratis, 2. Precios de bienvenida, 3. Póliza
  Particular, 4. Ubicación y horarios. El saludo lo muestra tal cual.
- `menuReply()` contesta "1"–"4", "0"/"menú", "ubicación"/"dirección"/
  "donde queda" y "horario" con respuestas fijas ANTES de llamar a
  la IA: "1" abre el Flow (o link/webview/conversacional según el
  canal); "ubicación" da la dirección real de Plaza Pepys, horario
  y mapa. "donde es mi cita" no se confunde con la ubicación: lo
  atiende quien conoce la cita, y su resumen ahora incluye la
  dirección de la clínica.
- El prompt de la IA ahora lleva el menú fijo, la dirección y el
  horario reales, y la regla de contestar un número solo según el menú.
- `replyWithAIBounded()` topa la IA a 10 s en total: si tarda, cae a
  la respuesta local a tiempo (WhatsApp, Messenger, Instagram y
  TikTok).
- Verificado con prueba unitaria: 12/12 casos ("1", "2", "3", "4",
  "Ubicacion", "ubicación", "donde queda", "donde es mi cita" → sin
  menú, "HolA" → sin menú, "0", "horario", "1.").

## Qué falta de Salvador (en orden)

1. **Aplicar la migración 013** en el SQL Editor de Supabase
   (proyecto vincimia-agenda). Sin ella, Instagram/TikTok no guardan
   el paso del flujo y caen al pase a WhatsApp.
2. **WhatsApp Flow en Meta** (ver `whatsapp-flow/README.md`): par
   RSA, subir llave pública, crear y publicar el Flow, poner
   `WHATSAPP_FLOW_ID` y `WHATSAPP_FLOW_PRIVATE_KEY` en Cloudflare.
3. **Messenger/Instagram**: migración 009, tokens en Cloudflare,
   registrar página e Instagram en la organización, encender el bot.
4. **TikTok**: cuenta Business + acceso a Business Messaging,
   tokens en Cloudflare, `tiktok_business_id` en la organización.
5. **Probar con Salvador**: escribir "Hola" (debe salir el menú
   1-4), contestar "1" (debe abrir el Flow) y "Ubicacion" (debe dar
   la dirección de Plaza Pepys).

## Archivos

- `src/lib/server-chat-booking.ts`, `src/lib/chat-booking-conv.ts`
- `src/lib/whatsapp-flow.ts`, `whatsapp-flow/flow.json`,
  `whatsapp-flow/README.md`
- `src/lib/tiktok.ts`, `src/lib/meta-channels.ts`,
  `src/lib/unified-bot.ts` (menú + tope de IA)
- `src/app/api/whatsapp/flow/route.ts`,
  `src/app/api/webhook/whatsapp/route.ts`,
  `src/app/api/webhook/tiktok/route.ts`,
  `src/app/api/chat-booking/*/route.ts`,
  `src/app/reserva-chat/page.tsx`
- `supabase/migrations/013_chat_booking.sql`, `.env.example`
