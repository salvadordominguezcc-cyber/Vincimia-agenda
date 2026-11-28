# Fase 2 — lo que Salvador debe conectar (Google Calendar + WhatsApp)

El código de la Fase 2 ya está en la app. Nada se simula: si una
cuenta no está conectada, la página **Conectores** dice Pendiente y
por qué. Esta guía es lo que falta hacer **fuera del código**, una
vez, en Google Cloud, en Meta y en Cloudflare.

Proyecto: **vincimia-agenda** (Supabase ref `ktqhsmerzxukrsxqalnk`).
Correo del dueño: salvadordominguezcc@gmail.com.
Correo maestro de Vincimia: iavincimia@gmail.com (se usa como cuenta
secundaria de Google Calendar y para las llaves de IA).

---

## 1. Migración 004 en Supabase (WhatsApp)

Supabase → proyecto **vincimia-agenda** → **SQL Editor** → New query:

1. Abre el archivo `supabase/migrations/004_fase2_whatsapp.sql` del
   repo, copia TODO su contenido y pégalo en la consulta.
2. Pulsa **Run**. Debe decir **Success. No rows returned**.
3. No borra nada: solo agrega 3 columnas a `organizations`
   (`whatsapp_phone_number_id`, `whatsapp_business_number`,
   `whatsapp_connected`).

Google Calendar no necesita migración: sus columnas ya estaban en
`supabase/schema.sql`.

---

## 2. Google Calendar — cuenta secundaria

### 2.1 Crear el proyecto en Google Cloud

1. Entra a [Google Cloud Console](https://console.cloud.google.com)
   con salvadordominguezcc@gmail.com.
2. Crea un proyecto nuevo, nombre sugerido **Vincimia Agenda**.
3. En **APIs & Services → Library**, busca **Google Calendar API** y
   pulsa **Enable**.
4. En **APIs & Services → OAuth consent screen**:
   - Tipo de usuario: **External**.
   - Nombre de la app: **Vincimia Agenda**, correo de soporte:
     salvadordominguezcc@gmail.com.
   - En **Test users** agrega el correo de la cuenta secundaria que
     se va a conectar (la que va a prestar su calendario, por
     ejemplo iavincimia@gmail.com). Mientras la app esté en modo
     "Testing", solo los correos de esa lista pueden conectar.
   - Scopes: agrega `https://www.googleapis.com/auth/calendar`,
     `openid`, `email`, `profile`.
5. En **APIs & Services → Credentials → Create Credentials →
   OAuth client ID**:
   - Tipo: **Web application**, nombre: **Vincimia Agenda Web**.
   - **Authorized redirect URI** (exacto, sin espacios):
     `https://vincimia-agenda.pages.dev/api/google-calendar/callback`
   - Guarda. Google te muestra el **Client ID** y el **Client
     Secret**: cópialos, son las dos llaves que van en Cloudflare.

### 2.2 Guardar las llaves en Cloudflare

Cloudflare → proyecto **vincimia-agenda** → **Settings →
Environment variables** → **Add** (Production):

| Variable | Valor |
|---|---|
| `GOOGLE_CLIENT_ID` | El Client ID de Google Cloud |
| `GOOGLE_CLIENT_SECRET` | El Client Secret de Google Cloud |
| `GOOGLE_REDIRECT_URI` | `https://vincimia-agenda.pages.dev/api/google-calendar/callback` |

Pulsa **Save** y luego en **Deployments → Retry deployment** del
último despliegue, para que las variables entren en vivo.

### 2.3 Conectar la cuenta secundaria en la app

1. Abre https://vincimia-agenda.pages.dev, entra y ve a
   **Dashboard → Conectores**.
2. En Google Calendar pulsa **Conectar cuenta secundaria**.
3. Google te pedirá elegir una cuenta: elige la **cuenta
   secundaria** (por ejemplo iavincimia@gmail.com), no tu correo
   personal. Es la cuenta cuyo calendario se va a sincronizar.
4. Acepta el permiso de calendario. La app vuelve a Conectores y
   debe decir **Conectado** con ese correo.
5. Pulsa **Sincronizar ahora**: las citas de la nube sin evento
   suben a Google y los eventos escritos a mano en Google bajan a la
   agenda sin empalmar (si chocan, quedan como conflicto).

La cuenta secundaria es aparte solo para la agenda: la app no toca
tu calendario personal.

---

## 3. WhatsApp — bot de confirmación

### 3.1 Crear la cuenta en Meta

1. Entra a [Meta for Developers](https://developers.facebook.com)
   con salvadordominguezcc@gmail.com y crea una app tipo
   **Business**, nombre sugerido **Vincimia Agenda**.
2. En la app, agrega el producto **WhatsApp** (si te lo pide, crea
   un portafolio de negocio / Business Portfolio).
3. En **WhatsApp → API Setup** verás un número de prueba de Meta.
   Para usar tu propio número de negocio: en **WhatsApp → Phone
   numbers → Add phone number**, registra el número de WhatsApp
   Business de la clínica (tiene que ser un número que pueda
   recibir SMS o llamada para verificarse). No puede ser el WhatsApp
   personal del mismo teléfono.
4. En **API Setup** copia:
   - **Phone number ID** (el ID del número, no el número en sí).
   - **Temporary access token** (dura 24 horas, solo para probar)
     o crea un **token permanente** en **Business Settings →
     System Users** (recomendado para producción).
5. Crea la **plantilla de confirmación** (opcional pero
   recomendada, para que el mensaje llegue aunque el paciente no
   haya escrito en las últimas 24 horas): en **WhatsApp → Message
   Templates → Create template**, categoría **Utility**, idioma
   **es_MX**, nombre sugerido `confirmacion_cita`, cuerpo con 4
   huecos en orden: nombre, servicio, fecha, hora. Ejemplo:
   `Hola {{1}}, tu cita de {{2}} está confirmada para el {{3}} a
   las {{4}}. Te esperamos.` Espera a que Meta la apruebe.

   **Plantilla de reseñas (opcional, módulo de Reseñas):** mismo
   camino, nombre sugerido `solicitud_resena`, categoría
   **Utility**, idioma **es_MX**, cuerpo con 3 huecos en orden:
   nombre del paciente, nombre del negocio, link de calificación.
   Ejemplo: `Hola {{1}}, gracias por tu visita a {{2}}. ¿Cómo
   calificarías tu experiencia hoy? Califica aquí: {{3}}` Espera a
   que Meta la apruebe. Sin esta plantilla, la solicitud de reseña
   se manda como texto libre (solo llega si el paciente escribió
   en las últimas 24 horas); si WhatsApp no está conectado, queda
   en cola en `review_requests` y no se simula el envío.
6. Configura el **webhook** en **WhatsApp → Configuration**:
   - **Callback URL:**
     `https://vincimia-agenda.pages.dev/api/webhook/whatsapp`
   - **Verify token:** inventa una palabra secreta (por ejemplo
     `vincimia-2026`) y guárdala: es la misma que va en Cloudflare.
   - Pulsa **Verify and save** y suscribe el campo **messages**.

### 3.2 Guardar las llaves en Cloudflare

Cloudflare → proyecto **vincimia-agenda** → **Settings →
Environment variables** → **Add** (Production):

| Variable | Valor |
|---|---|
| `WHATSAPP_TOKEN` | El token de la app de Meta |
| `WHATSAPP_PHONE_NUMBER_ID` | El Phone number ID de Meta |
| `WHATSAPP_VERIFY_TOKEN` | La misma palabra secreta del webhook |
| `WHATSAPP_TEMPLATE_NAME` | `confirmacion_cita` (solo si creaste la plantilla) |
| `WHATSAPP_REVIEW_TEMPLATE_NAME` | `solicitud_resena` (opcional, solo si creaste la plantilla de reseñas) |

Pulsa **Save** y **Retry deployment**.

### 3.3 Activar el bot en la app

1. En **Dashboard → Conectores**, en WhatsApp debe decir que el
   número está configurado.
2. Pulsa **Activar el bot**.
3. A partir de ahí, al confirmar una cita en la Agenda, el bot
   manda solo la confirmación por WhatsApp, con el aviso de llegar
   15 minutos antes si es la primera vez del paciente.
4. Si el paciente responde **Confirmo**, la cita queda confirmada;
   si responde **Cancelar**, queda cancelada. Cualquier otro
   mensaje recibe su resumen de cita.

### 3.4 Aviso al dueño con el FORMATO DE CITA (para el grupo)

Al confirmar una cita en la nube, además de la confirmación al
paciente, el bot llena solo el **FORMATO DE CITA** y se lo manda por
WhatsApp al dueño (Salvador), para que él lo reenvíe al grupo de
promotores. La tarjeta lleva: clínica, paciente, teléfono, fecha,
hora, tratamiento que busca (por defecto VALORACIÓN, porque las citas
de Agenda son normalmente de primera vez), promotora, por dónde llegó
y póliza (por defecto `PARTICULAR /SALVADOR`).

**El bot NO puede subirla directo al grupo:** la API de WhatsApp
Cloud de Meta solo manda mensajes 1 a 1, no a grupos. El reenvío al
grupo sigue siendo manual, pero ya con la tarjeta llena.

- **Número del dueño:** variable `OWNER_WHATSAPP_NUMBER` en
  Cloudflare (Production), en formato internacional sin `+`
  (ej. `526861140969`). Si no se pone, se usa el teléfono de dueño
  en Supabase si existe y, si no, `526861140969`.
- **Ventana de 24 horas:** el aviso es texto libre, así que solo
  llega si el dueño escribió al número 663 en las últimas 24 horas.
  Fuera de esa ventana Meta lo rechaza (error 131047) y la ruta lo
  registra como fallo en `owner_notify.reason`, sin romper la
  confirmación. No hay plantilla de aviso al dueño: no se inventó
  ninguna.
- **Si falla, nada se rompe:** el aviso al dueño es independiente
  de la confirmación al paciente. La respuesta de
  `/api/appointments/status` trae `owner_notify` con `done` y el
  motivo cuando no se pudo mandar.

### 3.4b Interruptor de confirmaciones de Vincimia (para no empalmarse con Confirmafy)

Mientras Confirmafy siga activo, en **Conectores → Confirmaciones de
Vincimia (formato Confirmafy)** hay un interruptor por negocio:

- **Activo (por defecto):** al confirmar, Vincimia crea/actualiza el
  evento en Google Calendar con el formato Confirmafy y manda el
  WhatsApp al paciente.
- **Inactivo:** al confirmar, la cita solo se guarda en Vincimia; no se
  crea ni actualiza el evento en Google y no se manda WhatsApp al
  paciente. Confirmafy sigue confirmando sin que nada se empalme ni le
  lleguen dos mensajes al paciente. Cuando se cancele Confirmafy, se
  vuelve a prender.

El valor vive en `organizations.vincimia_confirmations_enabled`
(**migración 010**: `supabase/migrations/010_confirmfy_toggle.sql`,
aplicarla en Supabase → SQL Editor antes de usar el interruptor; sin
ella el POST responde 503 y el comportamiento sigue siendo "activo").
El interruptor se guarda con la ruta `POST /api/confirmations/toggle`
(mismo secreto Bearer que el bot) y se lee con
`GET /api/confirmations/toggle`. El servidor lo respeta en
`/api/appointments/status` (WhatsApp) y en `pushAppointmentToGoogle`
(evento en Google, también en la sincronización manual). La cancelación
sí sigue borrando en Google el evento que ya existía. El aviso interno
al dueño (tarjeta FORMATO DE CITA) y la solicitud de reseña al
completar no dependen de este interruptor: no llegan al paciente.

### 3.5 Costo de los mensajes (Meta)

- Los mensajes que **manda el paciente nunca se cobran**.
- Los primeros **1,000 mensajes de servicio al mes por número son
  gratis**.
- Después, un mensaje de utilidad (confirmación) en México cuesta
  unos **$0.16 pesos** (tarifa de Meta vigente desde el 1 de
  octubre de 2026). Una clínica que manda 200 confirmaciones al mes
  pagaría unos $32 pesos al mes a Meta.
- El texto libre solo llega si el paciente escribió en las últimas
  24 horas; la plantilla llega siempre, por eso se recomienda.

---

## 4. Cómo probar (después del despliegue automático)

1. **Google:** Conectores → Conectar → Sincronizar ahora. Revisa
   que la cita aparezca en el Google Calendar de la cuenta
   secundaria y que un evento escrito a mano en Google aparezca en
   la Agenda.
2. **WhatsApp:** confirma una cita que esté en la nube (por ejemplo
   una creada por el webhook de Sheets o la semilla) y revisa que el
   paciente reciba el mensaje. Responde **Confirmo** desde ese
   teléfono y revisa que la cita quede confirmada en la Agenda.
3. **Sin cuentas conectadas:** Conectores debe decir Pendiente en
   las dos, y confirmar una cita debe seguir funcionando en la
   Agenda, con el mensaje listo para copiar a mano.

## 4b. Reserva por link ya en la nube (migración 2026-11-26)

Antes, la reserva pública solo guardaba la cita en el aparato y el
servidor respondía 404: no llegaba a Google ni a WhatsApp. Ahora:

- `POST /api/appointments/create` (ruta pública, 10 intentos/min
  por IP) crea la cita en Supabase en pendiente (o en pausa si el
  doctor exige anticipo), con contacto por teléfono/nombre,
  anti-empalme contra la nube y notas `Póliza: PARTICULAR /SALVADOR
  · Promoción: VALORACIÓN`. El link adopta el id de la nube, así
  que al confirmar en el panel ya dispara Google + WhatsApp + aviso
  al dueño (`/api/appointments/status`, sin cambios).
- Si la nube no responde, la cita queda solo en el aparato y la
  pantalla lo dice claro: no se finge sincronización.
- Ajustes → **Sincronizar con la nube**: sube las citas locales
  (`POST /api/appointments/migrate`, con mapa local_id → cloud_id)
  y baja las de la nube (`GET /api/appointments/list`). El
  Calendario también tiene botón **Sincronizar**. Nada se borra en
  silencio.
- Formato del evento en Google (igual al de la clínica, antes
  generado por Confirmafy; ahora lo genera Vincimia y Confirmafy se
  puede cancelar cuando la prueba pase): título `🟢 Nombre /
  teléfono / tratamiento` (🟡 si está pendiente), color por doctor
  (rojo Particular/general = colorId 11, morado ortodoncia = 3,
  turquesa endodoncia = 7), recordatorio 30 minutos antes, y
  descripción con póliza, promotora, canal y link
  `api.whatsapp.com/send` con el texto ya escrito para hablarle al
  cliente. La importación desde Google (`/api/google-calendar/sync`)
  ya entiende ese formato de título y su teléfono.
- `WHATSAPP_TEMPLATE_NAME` sigue siendo el punto a verificar en
  Cloudflare: sin esa variable, la confirmación sale como texto
  libre y solo llega si el paciente escribió al número 663 en las
  últimas 24 horas.

## 5. Límites honestos de esta Fase 2

- La sincronización trabaja sobre las **citas de la nube**
  (Supabase): las del webhook de Sheets, la semilla, el servidor y
  ahora también las del link público y las subidas desde Ajustes.
  Las citas creadas a mano en el panel (Nueva cita) siguen siendo
  locales hasta que se suban con el botón de Ajustes; el panel
  todavía lee sus datos del aparato (localStorage) y mezcla las de
  la nube con Sincronizar, no es todavía una lectura directa de
  Supabase con RLS en el navegador.
- Google usa la zona horaria de la clínica
  (America/Mexico_City, UTC-6).
- El bot contesta Confirmo / Cancelar; no agenda citas nuevas por
  chat todavía (eso es el bot de WhatsApp IA completo, con Gemini y
  Groq, que usa este mismo webhook como base).

---

## 6. Comentarios con palabra clave → DM (Facebook e Instagram)

El código ya está en la app (`src/lib/meta-comments.ts`). Cuando
alguien comenta una palabra clave en una publicación de la fanpage o
de Instagram, el bot le contesta por DM privado con el cerebro
unificado. Palabras clave por defecto: me interesa, info, precio,
agendar, cita, quiero, valoración, limpieza, brackets, resina,
ortodoncia (se cambian en `COMMENT_KEYWORDS`, en ese archivo).

### 6.1 Lo que hay que hacer en Meta (una vez)

En Meta hay UN callback por objeto: los comentarios llegan a la
MISMA URL que los mensajes. No se crea un webhook aparte.

1. **Permisos** (misma app "Dentiplus Agenda", App Review si hace
   falta para cuentas que no sean administradores de la app):
   - Facebook: `pages_messaging` (además de `pages_manage_metadata`
     y `pages_show_list`).
   - Instagram: `instagram_manage_comments` e
     `instagram_manage_messages` (además de `instagram_basic` y
     `pages_read_engagement`).
2. **Suscribir los webhooks** (App Dashboard → Webhooks):
   - Objeto **Page**, campo **`feed`**, callback URL
     `https://vincimia-agenda.pages.dev/api/webhook/messenger`
     (la misma que Messenger), verify token `META_VERIFY_TOKEN`.
   - Objeto **Instagram**, campo **`comments`**, callback URL
     `https://vincimia-agenda.pages.dev/api/webhook/instagram`
     (la misma que Instagram), mismo verify token.
   - La página también debe estar suscrita: suscribir la app a la
     página para el campo `feed` (o el webhook no entrega nada).
3. **Registrar el negocio en Supabase** (migración 009, SQL Editor):
   - `meta_page_id` = id de la fanpage,
     `meta_instagram_id` = id de la cuenta profesional de Instagram,
     y `messenger_bot_enabled` / `instagram_bot_enabled` = true.
   - Sin esto, el webhook recibe el comentario, lo registra y no
     contesta nada. No hay UI para esto todavía: es por SQL.
4. Las variables en Cloudflare son las mismas de Messenger e
   Instagram (`META_PAGE_ACCESS_TOKEN`, `META_INSTAGRAM_TOKEN`,
   `META_VERIFY_TOKEN`): no hay variables nuevas para comentarios.

### 6.2 Límites de Meta (no se pueden rodear)

- **Un solo DM por comentario**, y dentro de los **7 días** de
  publicado (en Instagram Live, solo durante el vivo). Meta lo
  impone: un segundo intento falla con el error 10900. El código no
  reintenta un envío fallido y marca el comentario como procesado
  para no contestarlo dos veces.
- Después del DM, más mensajes solo si la persona contesta, dentro
  de las 24 horas que abre su respuesta.
- El DM lleva un link a la publicación y cae en su bandeja principal
  o en solicitudes. Nunca a otra página de Facebook.
- Instagram: tope de 750 respuestas privadas por hora y por cuenta.
  Meta no manda webhook de los comentarios de la propia cuenta.
- El comentario y el DM quedan en la bandeja (Agenda → Bandeja de
  equipo) cuando las tablas de la migración 006 existen; si no
  existen, el webhook sigue contestando sin guardar nada.

### 6.3 Cómo probar

1. Publica algo en la fanpage o en Instagram.
2. Desde OTRA cuenta (no la de la clínica), comenta **"Me interesa"**
   o **"¿Cuánto cuesta la limpieza?"**.
3. Debe llegar un DM del bot con la respuesta (precios de bienvenida
   si pregunta por precios) y, si quiere agendar, el link de
   WhatsApp al 663 328 0701.
4. Un comentario sin palabra clave (por ejemplo "Qué bonito") queda
   en la bandeja y NO recibe DM.

## 7. Messenger e Instagram — conectar el bot en los otros 2 canales

El código ya está desplegado y las rutas responden (403 con un token
falso, 200 en la home). Falta solo la configuración de Meta y
Supabase; nada más de código.

### 7.1 Migración 009 en Supabase (SQL Editor)

Pegar el contenido de
`supabase/migrations/009_canales_messenger_instagram.sql`. Agrega a
`organizations`: `meta_page_id`, `meta_instagram_id`,
`messenger_bot_enabled`, `instagram_bot_enabled`,
`messenger_connected`, `instagram_connected`; y a `conversations`:
`meta_sender_id`, `meta_page_id` + índice. Sin esta migración el
webhook no puede encontrar el negocio por su id de Meta y no
contesta nada.

### 7.2 En Meta (misma app "Dentiplus Agenda" que WhatsApp)

1. Agregar los productos **Messenger** e **Instagram** a la app.
2. Sacar el **token de página** (`META_PAGE_ACCESS_TOKEN`) para
   Messenger.
3. Sacar el **token con permiso `instagram_messaging`**
   (`META_INSTAGRAM_TOKEN`), vinculado a la cuenta profesional
   @dentiplusmexicali.
4. Inventar un **verify token** (`META_VERIFY_TOKEN`) y ponerlo
   igual en Meta y en Cloudflare.

### 7.3 Variables en Cloudflare

Pages → Settings → Environment variables (Production):
`META_PAGE_ACCESS_TOKEN`, `META_INSTAGRAM_TOKEN`,
`META_VERIFY_TOKEN`. Después de agregarlas, redesplegar
(Deployments → Retry deployment, o cualquier push a `main`).

### 7.4 Suscribir los webhooks (App Dashboard → Webhooks)

- Messenger → `https://vincimia-agenda.pages.dev/api/webhook/messenger`
- Instagram → `https://vincimia-agenda.pages.dev/api/webhook/instagram`
- Mismo verify token (`META_VERIFY_TOKEN`). Suscribir la app a la
  página (o el webhook no entrega nada).

### 7.5 Registrar el negocio en Supabase (SQL Editor, no hay UI)

```sql
UPDATE organizations
SET meta_page_id = '<id de la fanpage>',
    meta_instagram_id = '<id de la cuenta profesional>',
    messenger_bot_enabled = true,
    instagram_bot_enabled = true
WHERE id = '11111111-1111-1111-1111-111111111111';
```

El id de la fanpage se ve en Meta Business Suite; el de Instagram,
en la cuenta profesional o por Graph API. Este paso también es el
que prende la automatización de comentarios → DM de la sección 6.

### 7.6 Llave de IA (opcional, recomendada)

`GEMINI_API_KEY` o `GROQ_API_KEY` en Cloudflare. Sin ella el bot
contesta con las respuestas locales (modo demo); con ella contesta
con la IA. Verificar el estado en vivo:
`https://vincimia-agenda.pages.dev/api/meta/status?organization_id=11111111-1111-1111-1111-111111111111`

### 7.7 Cómo probar

1. Messenger: escribirle a la fanpage desde OTRA cuenta.
2. Instagram: mandar un DM a @dentiplusmexicali desde OTRA cuenta.
3. Preguntar "¿Cuánto cuesta la limpieza?" y "Quiero agendar una
   cita": debe contestar el cerebro y, si quiere agendar, mandar el
   link de WhatsApp al 663 328 0701.

### 7.8 Límites de Meta (no se pueden rodear)

- Ventana de 24 horas en los 3 canales. Fuera de ella, Messenger
  necesita el tag de agente humano (NO implementado: el envío falla
  con el error de Meta, nunca se simula) e Instagram igual.
- El bot no escribe en grupos: solo 1 a 1.
- Los mensajes quedan en la bandeja (Agenda → Bandeja de equipo)
  cuando las tablas de la migración 006 existen.
