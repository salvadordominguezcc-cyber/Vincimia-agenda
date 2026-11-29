// ============================================================================
// Vincimia Agenda — Receptor Agenda → hoja de promotores (escritura inversa)
// Archivo oficial: AGENDA DE PROMOTORES 2026.xlsx
// ID: 1X5VFHwmrmH9_gtySF20nBL-XV7_V4Gzp
// Pestaña oficial: DENTIPLUS MEXICALI 1
// ----------------------------------------------------------------------------
// DIRECCIÓN: Agenda → hoja. Es lo contrario del script
// scripts/apps-script-sheets.gs (hoja → Agenda). Ese script NO se toca
// para esto; este archivo vive en un proyecto de Apps Script APARTE,
// pegado en la MISMA hoja (la original), en Extensiones → Apps Script.
// NO se prueba en la hoja original: primero en una COPIA convertida a
// Google Sheets, y solo si funciona se pega en la original.
//
// QUÉ HACE:
//   Una cita creada en Agenda (por el link público, por el bot de
//   WhatsApp o a mano en el panel) se escribe sola en la pestaña
//   DENTIPLUS MEXICALI 1, en el día y la hora que le tocan, para que
//   no se empalme con las citas que los promotores ya escribieron ahí.
//   - Busca el día por el día de la semana de la fecha de la cita
//     (la pestaña no trae fechas ni nombre de semana: es una plantilla
//     semanal que se reusa, así que el día sale de la fecha, no de un
//     rótulo).
//   - Busca la fila cuya columna A sea exactamente esa hora.
//   - Escribe el paciente en Paciente 1 (B) si está libre, si no en
//     Paciente 2 (E) si está libre. NUNCA sobrescribe una celda ocupada.
//   - Escribe la promoción/valoración en C o F, y la póliza en D o G.
//   - Si los dos lugares están ocupados, NO escribe nada y responde
//     success:false, status:"full".
//   - Si el día o la hora no existen en la pestaña, NO escribe nada y
//     responde success:false, status:"not_found".
//   - Acción "delete" (desde Vincimia: cancelar o reagendar): limpia
//     el lugar del paciente en esa fila. Si viene patient_slot (1/2),
//     limpia ese lugar; si no, busca el lugar cuyo nombre coincida
//     con el paciente. Nunca borra la fila entera: la hora queda.
//   - Cada intento (escrito, lleno o no encontrado) queda en la pestaña
//     AUDITORIA - DENTIPLUS MEXICALI, que se crea sola si no existe
//     y queda oculta.
//
// DIRECCIÓN CONTRARIA — AVISO DE BORRADO (hoja → Vincimia, onEdit):
//   Cuando alguien BORRA (limpia) el nombre de un paciente en la hoja,
//   el disparador instalable onEdit avisa a Vincimia
//   (POST /api/sheets/notify-delete). Vincimia SOLO marca la cita
//   para revisar ("[Revisar: borrado en la hoja]" en sus notas):
//   NUNCA la borra, NUNCA cambia su estado y NUNCA toca su evento
//   de Google. Si una promotora borra una celda por accidente, la
//   cita sigue viva y Salvador la revisa en el panel (insignia
//   "Revisar" + botón "Quitar marca").
//   - Solo se avisa cuando la celda del nombre (B o E) queda VACÍA.
//     Cambiar un nombre por otro no avisa.
//   - La fecha sale de la semana EN CURSO (la pestaña es una plantilla
//     semanal que se reusa: el día de la fila + el lunes de esta semana).
//   - Hace falta el disparador INSTALABLE: un onEdit simple no puede
//     llamar a webhooks externos. Se crea UNA VEZ con crearDisparador()
//     (abajo): ejecútala desde el editor (▶) y acepta los permisos.
//     Los cambios que hace el propio script (doPost) no disparan onEdit.
//
// CÓMO INSTALARLO (lo hace el dueño, una vez):
//   1. Haz una COPIA de la hoja original y conviértela a Google Sheets
//      (Archivo → Guardar como hoja de cálculo de Google). La prueba
//      va en esa copia, nunca en la original.
//   2. En la copia: Extensiones → Apps Script. Pega TODO este archivo.
//   3. Cambia CONFIG.SECRET por una palabra secreta inventada (la
//      misma que luego va en Cloudflare como SHEETS_RECEIVER_SECRET).
//      NUNCA la compartas por WhatsApp ni la pegues en el chat.
//   4. Guarda (Ctrl+S) → Desplegar → Nueva implementación →
//      Aplicación web → Ejecutar como: Yo → Quién tiene acceso:
//      Cualquier persona. Copia la URL que termina en /exec.
//   5. Esa URL va en Cloudflare (proyecto vincimia-agenda, Production)
//      como SHEETS_RECEIVER_URL, y el secreto como
//      SHEETS_RECEIVER_SECRET. Luego Retry deployment.
//   6. Si la prueba funciona en la copia, repite los pasos 2-4 en la
//      hoja ORIGINAL y usa esa URL en Cloudflare.
//
// ESTRUCTURA DE LA PESTAÑA (verificada 2026-11-26 por lectura directa
// de la copia de prueba, filas exactas):
//   Lunes a sábado, sin domingo. A=hora, B-D Paciente 1 (rosa),
//   E-G Paciente 2 (verde). Horarios: 9:30, 10:00, 10:30, 11:00,
//   11:30, 12:00, 14:00, 14:30, 15:00, 15:30, 16:00, 16:30, 17:00.
//   La hora de las 11:00 SÍ existe en la hoja (fila 6 lunes, etc.).
//   Comida 13:00-14:00 (barra roja, sin cita). Bloques de filas
//   (solo horarios, fila de día + encabezado quedan fuera):
//   lunes 3-16, martes 20-33, miércoles 37-50, jueves 54-67,
//   viernes 71-84, sábado 88-101, sábado termina fila 102 CERRADO.
//   OJO: las celdas de hora son valores de HORA (Date), no texto:
//   en la barra de fórmulas se ven como "11:00:00 a. m.". Por eso
//   toMinutes() debe leerlas con la zona horaria de la hoja, no con
//   getHours() a secas (la zona del script puede mover la hora).
// ============================================================================

// --- CAMBIA ESTAS LÍNEAS -----------------------------------------------------
var CONFIG = {
  // Pestaña oficial de promotores de Dentiplus Mexicali.
  SHEET_NAME: "DENTIPLUS MEXICALI 1",
  // Pestaña de auditoría (se crea sola si no existe, queda OCULTA).
  AUDIT_SHEET_NAME: "AUDITORIA - DENTIPLUS MEXICALI",
  // Secreto compartido con Agenda (Cloudflare: SHEETS_RECEIVER_SECRET).
  // VACÍO = el receptor rechaza todo: hay que ponerlo antes de probar.
  SECRET: "",
  // --- Aviso de borrado hoja → Vincimia (onEdit, ver abajo) -------------
  // URL del aviso a Vincimia (no cambiar).
  NOTIFY_URL: "https://vincimia-agenda.pages.dev/api/sheets/notify-delete",
  // Secreto de la organización para avisar a Vincimia. Es el MISMO
  // excel_webhook_secret que usa el panel y el script hoja→Agenda
  // (API_SECRET_KEY). VACÍO = no se avisa nada (el resto sigue igual).
  NOTIFY_SECRET: "",
  // ID de la organización piloto (no es secreto; no cambiar).
  ORGANIZATION_ID: "11111111-1111-1111-1111-111111111111"
};
// -----------------------------------------------------------------------------

// Bloques de filas por día de la semana (JS: 1=lunes … 6=sábado).
// Domingo (0) no existe en la pestaña.
var DAY_BLOCKS = {
  1: { first: 3, last: 16 },   // Lunes
  2: { first: 20, last: 33 },  // Martes
  3: { first: 37, last: 50 },  // Miércoles
  4: { first: 54, last: 67 },  // Jueves
  5: { first: 71, last: 84 },  // Viernes
  6: { first: 88, last: 101 }  // Sábado (fila 102 = CERRADO)
};

/** "10:00" → 600 minutos. Acepta "9:30", "10:00" y horas tipo Date.
 *  CAUSA RAÍZ encontrada 2026-11-26 (depuración v3): las celdas de
 *  hora NO llegan como instanceof Date en Apps Script — llegan como
 *  objeto "Sat Dec 30 1899 09:41:56 GMT-0748" (la hora se mueve 12
 *  minutos por la zona horaria de 1899), así que toMinutes() devolvía
 *  null para todas. La solución es NO usar getValues() para la hora:
 *  se usa getDisplayValues(), que devuelve el texto tal como se ve
 *  en la hoja ("9:30", "10:00", "11:00:00 a. m."), y eso sí se parsea.
 *  Este toMinutes además busca la hora en cualquier parte del texto,
 *  por si llega una cadena con fecha. */
function toMinutes(value) {
  if (value === null || value === undefined) return null;
  var s = String(value).trim();
  var m = s.match(/(\d{1,2})[:.](\d{2})/);
  if (!m) return null;
  var h = parseInt(m[1], 10);
  var min = parseInt(m[2], 10);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

function isEmptyCell(value) {
  return value === null || value === undefined || String(value).trim() === "";
}

function json(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/** Crea la pestaña de auditoría con su encabezado, si no existe.
 *  Queda OCULTA (decisión de Salvador 2026-11-26): solo se ve en
 *  Ver > Hojas ocultas. Su nombre indica que es de Dentiplus Mexicali. */
function getAuditSheet(ss) {
  var audit = ss.getSheetByName(CONFIG.AUDIT_SHEET_NAME);
  if (!audit) {
    audit = ss.insertSheet(CONFIG.AUDIT_SHEET_NAME);
    audit.appendRow([
      "Fecha/hora recepción",
      "Paciente",
      "Fecha cita",
      "Hora",
      "Tratamiento",
      "Promotor/Origen",
      "Resultado",
      "Detalle"
    ]);
    audit.setFrozenRows(1);
  }
  try { audit.hideSheet(); } catch (e) {}
  return audit;
}

function logAudit(ss, payload, result, detail) {
  try {
    var audit = getAuditSheet(ss);
    audit.appendRow([
      new Date(),
      payload.patient_name || "",
      payload.start_date || "",
      payload.start_time || "",
      payload.service_name || payload.treatment || "",
      payload.promoter_name || payload.source || "",
      result,
      detail || ""
    ]);
  } catch (e) {
    // La auditoría nunca debe romper la escritura: si falla, se ignora.
  }
}

/** Salud del receptor: abrir la URL en el navegador debe decir ok:true. */
function doGet() {
  return json({
    ok: true,
    service: "vincimia-agenda-a-sheets",
    sheet: CONFIG.SHEET_NAME,
    configured: CONFIG.SECRET !== "",
    actions: ["write", "delete"]
  });
}

function doPost(e) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var body = {};
  try {
    body = JSON.parse(e.postData.contents || "{}");
  } catch (err) {
    return json({ success: false, status: "bad_request", message: "JSON inválido." });
  }

  // 1. Secreto compartido. Sin secreto configurado, no se acepta nada.
  if (!CONFIG.SECRET || body.secret !== CONFIG.SECRET) {
    return json({ success: false, status: "unauthorized", message: "Secreto inválido o no configurado." });
  }

  var patientName = String(body.patient_name || "").trim();
  var startDate = String(body.start_date || "").trim(); // "2026-11-30"
  var startTime = String(body.start_time || "").trim(); // "10:00"
  var promotion = String(body.promotion || body.service_name || "VALORACIÓN").trim();
  // Sin póliza, la hoja usa NO POLIZA /SALVADOR (sin póliza + promotor).
  var policy = String(body.policy || "NO POLIZA /SALVADOR").trim().toUpperCase();
  if (!patientName || !startDate || !startTime) {
    logAudit(ss, body, "bad_request", "Faltan patient_name, start_date o start_time.");
    return json({ success: false, status: "bad_request", message: "Faltan patient_name, start_date o start_time." });
  }

  // 2. Día de la semana desde la FECHA (la pestaña no trae semana).
  //    Mediodía para que la zona horaria no mueva el día.
  var date = new Date(startDate + "T12:00:00");
  if (isNaN(date.getTime())) {
    logAudit(ss, body, "bad_request", "start_date inválida: " + startDate);
    return json({ success: false, status: "bad_request", message: "start_date inválida." });
  }
  var weekday = date.getDay(); // 0=domingo, 1=lunes … 6=sábado
  var block = DAY_BLOCKS[weekday];
  if (!block) {
    logAudit(ss, body, "not_found", "Domingo: no hay agenda en la pestaña.");
    return json({ success: false, status: "not_found", message: "No hay agenda ese día (domingo)." });
  }

  var targetMinutes = toMinutes(startTime);
  if (targetMinutes === null) {
    logAudit(ss, body, "bad_request", "start_time inválido: " + startTime);
    return json({ success: false, status: "bad_request", message: "start_time inválido." });
  }

  var sheet = ss.getSheetByName(CONFIG.SHEET_NAME);
  if (!sheet) {
    logAudit(ss, body, "not_found", "No existe la pestaña " + CONFIG.SHEET_NAME);
    return json({ success: false, status: "not_found", message: "No existe la pestaña " + CONFIG.SHEET_NAME });
  }

  // 3. Buscar la fila de esa hora dentro del bloque del día.
  //    La comida (13:00-14:00) y CERRADO no son horas de cita: no coinciden.
  // getDisplayValues, no getValues: las horas son objetos Date de 1899
  // que Apps Script no reconoce como Date y mueven la hora 12 minutos.
  // El texto visible ("9:30", "10:00") es el que se compara.
  // OJO 2026-11-28: las horas de la tarde se ven como "2:00"…"5:00"
  // (12 h, sin PM) y toMinutes las leía como AM (4:00 → 240 min), así
  // que ninguna cita de la tarde encontraba su fila. Después de ver
  // las 12:00, toda hora menor es PM (+12 h).
  var hours = sheet.getRange(block.first, 1, block.last - block.first + 1, 1).getDisplayValues();
  var row = null;
  var sawNoon = false;
  for (var i = 0; i < hours.length; i++) {
    var mins = toMinutes(hours[i][0]);
    if (mins === null) continue;
    if (mins === 720) sawNoon = true;
    if (sawNoon && mins < 720) mins += 720;
    if (mins === targetMinutes) {
      row = block.first + i;
      break;
    }
  }
  if (!row) {
    // Depuración temporal: deja en auditoría qué vio el receptor.
    var debugHours = [];
    var dbgNoon = false;
    for (var j = 0; j < hours.length; j++) {
      var hv = hours[j][0];
      var dm = toMinutes(hv);
      if (dm === 720) dbgNoon = true;
      if (dbgNoon && dm !== null && dm < 720) dm += 720;
      debugHours.push("fila " + (block.first + j) + ": tipo=" + (hv instanceof Date ? "Date" : typeof hv) + " valor=" + String(hv) + " min=" + dm);
    }
    logAudit(ss, body, "not_found", "Hora " + startTime + " no existe ese día. Bloque " + block.first + "-" + block.last + ", día semana=" + weekday + ". Visto: " + debugHours.join(" | "));
    return json({ success: false, status: "not_found", message: "Esa hora no existe en la agenda de ese día." });
  }

  // Acción "delete" (desde Vincimia: cancelar o reagendar una cita):
  // limpia el lugar del paciente en esa fila. Si viene patient_slot
  // (1/2), limpia ese lugar; si no, busca el lugar cuyo nombre
  // coincida con el paciente. Nunca borra la fila entera: la hora
  // (columna A) queda para la siguiente cita.
  if (String(body.action || "") === "delete") {
    var slotToClear = null;
    var slotNum = parseInt(body.patient_slot, 10);
    if (slotNum === 1 || slotNum === 2) {
      slotToClear = slotNum;
    } else {
      var n1 = String(sheet.getRange(row, 2).getValue() || "").trim().toLowerCase();
      var n2 = String(sheet.getRange(row, 5).getValue() || "").trim().toLowerCase();
      var want = patientName.toLowerCase();
      if (n1 && n1 === want) slotToClear = 1;
      else if (n2 && n2 === want) slotToClear = 2;
    }
    if (!slotToClear) {
      logAudit(ss, body, "not_found", "Borrar: el paciente no está en la fila " + row + ".");
      return json({ success: false, status: "not_found", message: "Ese paciente no está en esa fila de la hoja." });
    }
    if (slotToClear === 1) {
      sheet.getRange(row, 2, 1, 3).clearContent(); // B-D Paciente 1
    } else {
      sheet.getRange(row, 5, 1, 3).clearContent(); // E-G Paciente 2
    }
    var detailDel = "Borrado de fila " + row + ", Paciente " + slotToClear + ".";
    logAudit(ss, body, "deleted", detailDel);
    return json({
      success: true,
      status: "deleted",
      message: detailDel,
      row: row,
      slot: slotToClear,
      patient: patientName,
      start_date: startDate,
      start_time: startTime
    });
  }

  // 4. Paciente 1 si está libre, si no Paciente 2. Nunca sobrescribir.
  var name1 = sheet.getRange(row, 2).getValue();
  var name2 = sheet.getRange(row, 5).getValue();
  var slot = null;
  if (isEmptyCell(name1)) {
    slot = 1;
    sheet.getRange(row, 2).setValue(patientName); // B NOMBRE PACIENTE 1
    sheet.getRange(row, 3).setValue(promotion);   // C PROMOCION O VAL
    sheet.getRange(row, 4).setValue(policy);      // D POLIZA O SIN POLIZA
  } else if (isEmptyCell(name2)) {
    slot = 2;
    sheet.getRange(row, 5).setValue(patientName); // E NOMBRE PACIENTE 2
    sheet.getRange(row, 6).setValue(promotion);   // F PROMOCION O VAL
    sheet.getRange(row, 7).setValue(policy);      // G POLIZA O SIN POLIZA
  } else {
    logAudit(ss, body, "full", "Fila " + row + ": Paciente 1 y Paciente 2 ya ocupados.");
    return json({
      success: false,
      status: "full",
      message: "Ese horario ya tiene los dos pacientes ocupados.",
      row: row,
      patient: patientName
    });
  }

  var detail = "Escrito en fila " + row + ", Paciente " + slot + ".";
  logAudit(ss, body, "written", detail);
  return json({
    success: true,
    status: "written",
    message: detail,
    row: row,
    slot: slot,
    patient: patientName,
    start_date: startDate,
    start_time: startTime
  });
}

// ============================================================================
// AVISO DE BORRADO hoja → Vincimia (disparador INSTALABLE)
// ============================================================================

/** Crea el disparador instalable (UNA VEZ, desde el editor: ejecuta
 *  esta función con ▶ y acepta los permisos). Sin él, el aviso no
 *  puede llamar al webhook de Vincimia: un onEdit simple no tiene
 *  permiso para UrlFetchApp. Si ya existía uno, se borra y se crea
 *  de nuevo para no duplicar avisos. La función se llama
 *  avisarBorrado (no onEdit) a propósito: si existiera además un
 *  onEdit simple con el mismo nombre, el aviso se ejecutaría dos
 *  veces por cada borrado. */
function crearDisparador() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === "avisarBorrado") {
      ScriptApp.deleteTrigger(triggers[i]);
    }
  }
  ScriptApp.newTrigger("avisarBorrado")
    .forSpreadsheet(SpreadsheetApp.getActive())
    .onEdit()
    .create();
  SpreadsheetApp.getUi().alert(
    "Disparador creado. Cuando se borre un nombre en la pestaña " +
    CONFIG.SHEET_NAME + ", Vincimia marcará esa cita para revisar."
  );
}

/** Lunes de la semana en curso, en la zona horaria de la hoja.
 *  La pestaña es una plantilla semanal sin fechas: el día de la fila
 *  (lunes..sábado) + este lunes = la fecha de la cita. */
function mondayOfThisWeek_() {
  var tz = SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone();
  var todayStr = Utilities.formatDate(new Date(), tz, "yyyy-MM-dd");
  var p = todayStr.split("-");
  // El día de la semana de una fecha no depende de la zona horaria.
  var today = new Date(+p[0], +p[1] - 1, +p[2]);
  var dow = today.getDay(); // 0=domingo..6=sábado
  var monday = new Date(today);
  monday.setDate(today.getDate() - ((dow + 6) % 7));
  return monday;
}

function formatDate_(d) {
  var m = d.getMonth() + 1;
  var day = d.getDate();
  return d.getFullYear() + "-" + (m < 10 ? "0" : "") + m + "-" + (day < 10 ? "0" : "") + day;
}

/** Minutos de la hora de una fila (columna A), con la misma
 *  corrección PM que doPost (las tardes se ven "2:00"…"5:00" sin PM).
 *  Devuelve null si la fila no tiene hora de cita (comida, CERRADO). */
function minutesForRow_(sheet, block, row) {
  var hours = sheet.getRange(block.first, 1, block.last - block.first + 1, 1).getDisplayValues();
  var sawNoon = false;
  var target = null;
  for (var i = 0; i < hours.length; i++) {
    var mins = toMinutes(hours[i][0]);
    if (mins === null) continue;
    if (mins === 720) sawNoon = true;
    if (sawNoon && mins < 720) mins += 720;
    if (block.first + i === row) target = mins;
  }
  return target;
}

/** Detector de borrado: lo ejecuta el disparador INSTALABLE
 *  (crearDisparador). Cuando la celda del nombre de un paciente
 *  (B = Paciente 1, E = Paciente 2) queda vacía, avisa a Vincimia
 *  para que marque esa cita para revisar. No borra nada en Vincimia
 *  ni en Google: solo avisa. Los cambios del propio script no
 *  disparan el detector, así que doPost no genera avisos. */
function avisarBorrado(e) {
  try {
    if (!CONFIG.NOTIFY_SECRET) return; // Sin secreto, no se avisa.
    if (!e || !e.range) return;
    var sheet = e.range.getSheet();
    if (sheet.getName() !== CONFIG.SHEET_NAME) return;

    var r1 = e.range.getRow();
    var r2 = e.range.getLastRow();
    var c1 = e.range.getColumn();
    var c2 = e.range.getLastColumn();
    // Nombre anterior solo cuando se editó UNA celda; al borrar varias
    // celdas a la vez no hay oldValue y el aviso va sin nombre (el
    // endpoint igual encuentra la cita por día + hora + lugar).
    var singleCell = (r1 === r2 && c1 === c2);
    var oldName = singleCell ? String(e.oldValue || "").trim() : "";

    var monday = mondayOfThisWeek_();
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    for (var row = r1; row <= r2; row++) {
      // ¿En qué bloque (día) cae esta fila?
      var weekday = null;
      var block = null;
      for (var w = 1; w <= 6; w++) {
        if (row >= DAY_BLOCKS[w].first && row <= DAY_BLOCKS[w].last) {
          weekday = w;
          block = DAY_BLOCKS[w];
          break;
        }
      }
      if (!block) continue; // Encabezados, CERRADO, fuera de la agenda.
      // Columnas de nombre que se tocaron en esta fila: B=1, E=2.
      var slots = [];
      if (c1 <= 2 && c2 >= 2) slots.push(1);
      if (c1 <= 5 && c2 >= 5) slots.push(2);
      if (slots.length === 0) continue;
      var mins = minutesForRow_(sheet, block, row);
      if (mins === null) continue; // Sin hora (comida, CERRADO).
      var hh = Math.floor(mins / 60);
      var mm = mins % 60;
      var startTime = (hh < 10 ? "0" : "") + hh + ":" + (mm < 10 ? "0" : "") + mm;
      var date = new Date(monday);
      date.setDate(monday.getDate() + (weekday - 1));
      var startDate = formatDate_(date);

      for (var s = 0; s < slots.length; s++) {
        var slot = slots[s];
        var col = slot === 1 ? 2 : 5;
        var nowEmpty = isEmptyCell(sheet.getRange(row, col).getValue());
        if (!nowEmpty) continue; // Solo se avisa cuando queda vacía.
        var payload = {
          organization_id: CONFIG.ORGANIZATION_ID,
          patient_name: oldName,
          start_date: startDate,
          start_time: startTime,
          patient_slot: slot
        };
        var result = "error";
        var detail = "";
        try {
          var res = UrlFetchApp.fetch(CONFIG.NOTIFY_URL, {
            method: "post",
            contentType: "application/json",
            headers: { Authorization: "Bearer " + CONFIG.NOTIFY_SECRET },
            payload: JSON.stringify(payload),
            muteHttpExceptions: true
          });
          var out = JSON.parse(res.getContentText() || "{}");
          if (out.ok && out.marked) {
            result = "notificado";
            detail = "Cita marcada para revisar: " + (out.patient || oldName || "") + " " + startDate + " " + startTime + " (Paciente " + slot + ").";
          } else if (out.ok) {
            result = "sin_cita";
            detail = "Vincimia no encontró cita ese día a esa hora: " + (out.message || "");
          } else {
            detail = "Vincimia respondió error: " + (out.message || res.getContentText());
          }
        } catch (err) {
          detail = "No se pudo avisar a Vincimia: " + err;
        }
        logAudit(ss, payload, result, detail);
      }
    }
  } catch (err) {
    // El detector nunca debe romper la hoja: si algo falla, se ignora
    // (el aviso queda sin enviar y la cita sigue como estaba).
  }
}
