# WhatsApp Flow — Reserva de cita Dentiplus (sin link)

El paciente llena el formulario DENTRO de WhatsApp (nombre,
tratamiento, fecha, hora) y la cita nace pendiente en Vincimia
Agenda. Nada de esto se hace con el token en el repo: el token vive
en Cloudflare y estos pasos los corre Salvador (o Muse con el
token) desde una terminal.

## Archivos

- `flow.json` — la definición del Flow (versión 6.2, 4 pantallas):
  `DATOS` (nombre + tratamiento) → `HORARIO` (fecha) →
  `HORAS` (hora libre, la trae el endpoint) → `complete`.
  Si el día no tiene huecos, el endpoint manda a `SIN_HORARIOS`.
- El endpoint de intercambio de datos es
  `POST /api/whatsapp/flow` (ya está en el código). Descifra la
  petición de Meta (RSA + AES-GCM), valida la fecha y devuelve los
  horarios libres de ese día. La creación de la cita NO pasa por
  ahí: llega al webhook como `nfm_reply` y se crea en
  `src/app/api/webhook/whatsapp/route.ts`.

## Paso 1 — Llave RSA (una sola vez)

El endpoint de Meta cifra todo con una llave RSA. Genera el par:

```bash
cd whatsapp-flow
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out whatsapp-flow-private.pem
openssl pkey -in whatsapp-flow-private.pem -pubout -out whatsapp-flow-public.pem
```

- La llave PRIVADA (`whatsapp-flow-private.pem`) va a Cloudflare
  como variable `WHATSAPP_FLOW_PRIVATE_KEY` (pega el contenido
  completo del .pem, con sus saltos de línea). NUNCA va a GitHub
  ni al chat. Si se pierde, se genera otro par y se vuelve a
  subir la pública.
- La llave PÚBLICA se sube a Meta (paso 2).

## Paso 2 — Subir la llave pública a Meta

`WABA_ID` es el id de la cuenta de WhatsApp Business (Meta →
WhatsApp Manager → Configuración del número; NO es el id de la
app 1678858747151965 ni el id del número 1371578402715689).
`WHATSAPP_TOKEN` es el token que ya está en Cloudflare.

```bash
PUB=$(cat whatsapp-flow-public.pem)
curl -X POST "https://graph.facebook.com/v21.0/$WABA_ID/whatsapp_business_encryption" \
  -H "Authorization: Bearer $WHATSAPP_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"business_public_key\": $(python3 -c 'import json,sys; print(json.dumps(sys.stdin.read()))' <<<"$PUB")}"
```

Si responde error, verifica el `WABA_ID` y que el token tenga el
permiso `whatsapp_business_management`.

## Paso 3 — Crear el Flow en Meta

```bash
jq -n --slurpfile fj whatsapp-flow/flow.json \
  '{name:"reserva_cita_dentiplus", categories:["APPOINTMENT_BOOKING"], flow_json:$fj[0], endpoint_uri:"https://vincimia-agenda.pages.dev/api/whatsapp/flow"}' \
  > /tmp/flow-create.json

curl -X POST "https://graph.facebook.com/v21.0/$WABA_ID/flows" \
  -H "Authorization: Bearer $WHATSAPP_TOKEN" \
  -H "Content-Type: application/json" \
  -d @/tmp/flow-create.json
```

La respuesta trae el `id` del Flow. Si Meta rechaza el JSON,
revisa el mensaje: casi siempre es un componente con nombre
incorrecto o la versión.

## Paso 4 — Publicar el Flow

```bash
curl -X POST "https://graph.facebook.com/v21.0/$FLOW_ID/publish" \
  -H "Authorization: Bearer $WHATSAPP_TOKEN"
```

Verifica el estado:

```bash
curl "https://graph.facebook.com/v21.0/$FLOW_ID?fields=id,name,status,endpoint_uri" \
  -H "Authorization: Bearer $WHATSAPP_TOKEN"
```

Debe decir `"status": "PUBLISHED"`.

## Paso 5 — Pegar el id en Cloudflare y redesplegar

En Cloudflare Pages → vincimia-agenda → Settings → Environment
Variables (Production):

- `WHATSAPP_FLOW_ID` = el id del paso 3
- `WHATSAPP_FLOW_PRIVATE_KEY` = el .pem privado del paso 1

Después, redesplegar (Deployments → Retry deployment): las
variables nuevas solo entran con un despliegue nuevo.

## Cómo se prueba

1. Escribe al 663 328 0701 "quiero agendar una cita".
2. El bot contesta y manda el botón "Agendar cita" (Flow).
3. Llena nombre, tratamiento, fecha y hora dentro de WhatsApp.
4. La cita debe aparecer en el panel como PENDIENTE (sin
   confirmación de WhatsApp y sin evento de Google).
5. Si el horario ya estaba ocupado, el bot contesta en el chat
   pidiendo otro horario y vuelve a mandar el Flow.

## Si algo falla

- El Flow no aparece / el botón da error: revisa que el Flow esté
  PUBLISHED y que `WHATSAPP_FLOW_ID` sea el correcto.
- El Flow abre pero al elegir fecha no trae horas: revisa el
  endpoint `POST /api/whatsapp/flow` (ping) y que
  `WHATSAPP_FLOW_PRIVATE_KEY` esté bien pegada en Cloudflare.
- Sin `WHATSAPP_FLOW_ID`, el bot sigue mandando el link de reserva
  de antes: nada se rompe, solo no sale el formulario.
