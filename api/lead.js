// Recibe los leads del diagnóstico de la landing.
// Sin dependencias npm: Telegram, Resend y el CRM de Cobros se llaman con fetch directo.
//
// Variables de entorno en Vercel:
//   TELEGRAM_BOT_TOKEN  (obligatoria — canal principal)
//   TELEGRAM_CHAT_ID    (obligatoria — canal principal)
//   RESEND_API_KEY      (opcional — solo si el dominio está verificado en Resend)
//   OWNER_EMAIL         (opcional — uno o varios destinos separados por comas, por defecto desarrollo@mblcorporacion.es)
//   COBROS_CRM_CLAVE    (opcional — clave de entrada del CRM; sin ella el lead solo se avisa)
//   COBROS_CRM_URL      (opcional — otra dirección del CRM, para pruebas)

const { randomUUID } = require('node:crypto');

const esc = (s) =>
  String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

const clean = (s, max = 500) => String(s == null ? '' : s).trim().slice(0, max);

// «Instagram · reel-carta»: con esto Tracción dice qué canal y qué pieza trae clientes.
const CANALES = {
  instagram: 'Instagram', facebook: 'Facebook', linkedin: 'LinkedIn', tiktok: 'TikTok', youtube: 'YouTube',
  google: 'Google', bing: 'Bing', whatsapp: 'WhatsApp', chatgpt: 'ChatGPT', directo: 'Directo', 'sin-dato': 'Directo',
};
const REDES = ['instagram', 'facebook', 'linkedin', 'tiktok', 'youtube'];

// Cobros crea la campaña si no existe (100 como mucho) y esto llega del navegador: solo canales
// conocidos y nombres de pieza con forma de nombre. El dato tal cual va en `seguimiento`.
function campanaCrm(visita) {
  if (!visita.fuente) return 'Directo';
  if (!Object.hasOwn(CANALES, visita.fuente)) return 'Otras webs';
  const canal = CANALES[visita.fuente];
  return /^[a-z0-9][a-z0-9_-]{1,39}$/i.test(visita.campana) ? `${canal} · ${visita.campana.toLowerCase()}` : canal;
}

// Nombres exactos de los orígenes en el CRM de MBL. Si allí se renombra uno, hay que cambiarlo aquí.
const ORIGEN_WEB = 'Formulario mblcorporacion.es';
function origenCrm({ fuente, medio }) {
  const pago = /^(cpc|ppc|ads?|paid.*)$/i.test(medio);
  if (REDES.includes(fuente)) {
    return pago && ['instagram', 'facebook'].includes(fuente) ? 'Anuncio en Meta (Instagram o Facebook)' : 'Instagram o redes (sin anuncio)';
  }
  if (fuente === 'google') return pago ? 'Anuncio en Google' : 'Google (búsqueda o ficha)';
  return ORIGEN_WEB;
}

// Contrato: docs/crm/ENTRADA-API.md en el repositorio de Cobros.
async function enviarCrm(lead) {
  const clave = process.env.COBROS_CRM_CLAVE;
  if (!clave) return null;
  const { visita } = lead;
  const seguimiento = Object.fromEntries(
    Object.entries({
      utm_source: visita.fuente,
      utm_medium: visita.medio,
      utm_campaign: visita.campana,
      landing_url: visita.entrada.startsWith('/') ? `https://mblcorporacion.es${visita.entrada}` : '',
    }).filter(([, v]) => v)
  );
  const envio = {
    tipo: 'contacto',
    nombre: lead.nombre,
    empresa: lead.empresa,
    telefono: lead.telefono,
    email: lead.email || undefined,
    origen: origenCrm(visita),
    campana: campanaCrm(visita),
    seguimiento: Object.keys(seguimiento).length ? seguimiento : undefined,
    mensaje: [
      `Le quita tiempo: ${lead.q1 || '—'}`,
      `Equipo: ${lead.q2 || '—'}`,
      `Objetivo: ${lead.q3 || '—'}`,
      `Sector: ${lead.sector || lead.sector_form || '—'}`,
      `Prefiere: ${lead.preferencia || '—'}`,
      lead.extra && `Comentario: ${lead.extra}`,
      lead.origen && `Visita: ${lead.origen}`,
    ].filter(Boolean).join('\n'),
    request_id: randomUUID(),
  };

  let motivo = '';
  const limite = Date.now() + 5000; // la persona está esperando la respuesta del formulario
  for (let intento = 0; intento < 3 && Date.now() < limite; intento++) {
    let r, cuerpo;
    try {
      r = await fetch(process.env.COBROS_CRM_URL || 'https://admin.mblcorporacion.es/api/crm/entrada', {
        method: 'POST',
        headers: { Authorization: `Bearer ${clave}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(envio),
        signal: AbortSignal.timeout(Math.max(500, Math.min(3000, limite - Date.now()))),
      });
      cuerpo = await r.json().catch(() => ({}));
    } catch (e) {
      motivo = 'sin respuesta'; // mismo request_id: si había entrado, no se duplica
      continue;
    }
    if (r.ok) return { ok: true, existente: !!cuerpo.existente };
    motivo = `${r.status} ${cuerpo.code || ''}`.trim();
    if (r.status === 400 && cuerpo.campos) {
      // Un dato que Cobros no admite (un teléfono mal escrito, un origen que ya no existe) no puede
      // dejar fuera a la persona: se quita ese campo y se manda el resto
      const malos = Object.keys(cuerpo.campos).map((c) => c.split('.')[0])
        .filter((c) => ['telefono', 'email', 'origen', 'campana', 'seguimiento'].includes(c) && envio[c]);
      if (!malos.length) break;
      for (const c of malos) {
        if (c === 'telefono' || c === 'email') envio.mensaje += `\n${c} tal como lo escribió: ${envio[c]}`;
        // Sin origen, Cobros pondría el de la clave, que puede no ser el de esta persona
        if (c === 'origen' && envio.origen !== ORIGEN_WEB) envio.origen = ORIGEN_WEB;
        else delete envio[c];
      }
      if (!envio.telefono && !envio.email) break;
      envio.request_id = randomUUID();
      continue;
    }
    if (!['ocupado', 'error', 'no_disponible'].includes(cuerpo.code) && r.status < 500) break;
    await new Promise((res) => setTimeout(res, 500));
  }
  console.error('[lead] no ha entrado en el CRM:', motivo); // sin datos personales
  return { ok: false, motivo };
}

const textoCrm = (crm) =>
  crm.ok ? (crm.existente ? 'ya estaba, apuntada la nueva entrada' : 'ficha creada') : `NO ha entrado (${crm.motivo}). Hay que apuntarlo a mano`;

async function enviarTelegram(lead) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) return { ok: false, motivo: 'sin credenciales de Telegram' };

  const texto =
    `🔔 <b>Nuevo lead — MBL Studio</b>\n\n` +
    `👤 <b>${esc(lead.nombre)}</b>\n` +
    `🏢 ${esc(lead.empresa)}\n` +
    `📞 ${esc(lead.telefono)}\n` +
    (lead.email ? `✉️ ${esc(lead.email)}\n` : '') +
    `💬 Prefiere: ${esc(lead.preferencia || 'no indicado')}\n\n` +
    `<b>Diagnóstico</b>\n` +
    `• Le quita tiempo: ${esc(lead.q1)}\n` +
    `• Equipo: ${esc(lead.q2)}\n` +
    `• Objetivo: ${esc(lead.q3)}\n` +
    `• Sector: ${esc(lead.sector || lead.sector_form || 'no indicado')}\n` +
    (lead.extra ? `\n📝 ${esc(lead.extra)}\n` : '') +
    `\n🌐 Origen: ${esc(lead.origen || 'directo')}` +
    (lead.crm ? `\n${lead.crm.ok ? '📇' : '⚠️'} CRM: ${esc(textoCrm(lead.crm))}` : '');

  const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text: texto,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    }),
    signal: AbortSignal.timeout(4000),
  });

  if (!r.ok) return { ok: false, motivo: `Telegram respondió ${r.status}` };
  return { ok: true };
}

async function enviarEmail(lead) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) return { ok: false, motivo: 'sin RESEND_API_KEY' };

  const destinos = (process.env.OWNER_EMAIL || 'desarrollo@mblcorporacion.es').split(',').map((d) => d.trim()).filter(Boolean);
  const filas = [
    ['Nombre', lead.nombre],
    ['Empresa', lead.empresa],
    ['Teléfono', lead.telefono],
    ['Email', lead.email || '—'],
    ['Prefiere contacto por', lead.preferencia || '—'],
    ['Le quita tiempo', lead.q1],
    ['Tamaño del equipo', lead.q2],
    ['Objetivo', lead.q3],
    ['Sector', lead.sector || lead.sector_form || '—'],
    ['Comentario', lead.extra || '—'],
    ['Origen', lead.origen || 'directo'],
    ...(lead.crm ? [['CRM', textoCrm(lead.crm)]] : []),
  ]
    .map(
      ([k, v]) =>
        `<tr><td style="padding:8px 14px;border-bottom:1px solid #eee;color:#666">${esc(k)}</td>` +
        `<td style="padding:8px 14px;border-bottom:1px solid #eee"><b>${esc(v)}</b></td></tr>`
    )
    .join('');

  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: 'MBL Studio <noreply@mblcorporacion.es>',
      to: destinos,
      reply_to: lead.email || undefined,
      subject: `[Lead] ${lead.empresa || lead.nombre} — ${lead.telefono}`,
      html:
        `<div style="font-family:system-ui,sans-serif;max-width:600px">` +
        `<h2 style="margin:0 0 4px">Nuevo lead del diagnóstico</h2>` +
        `<p style="color:#666;margin:0 0 20px">Recibido desde la web de MBL Studio</p>` +
        `<table style="width:100%;border-collapse:collapse;font-size:14px">${filas}</table>` +
        `</div>`,
    }),
    signal: AbortSignal.timeout(4000),
  });

  if (!r.ok) return { ok: false, motivo: `Resend respondió ${r.status}` };
  return { ok: true };
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ ok: false, error: 'Método no permitido' });
  }

  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};

  // Honeypot: campo invisible que solo rellenan los bots.
  // Devolvemos 200 para que el bot crea que ha funcionado y no reintente.
  if (clean(body.website)) return res.status(200).json({ ok: true });

  const lead = {
    nombre: clean(body.nombre, 120),
    empresa: clean(body.empresa, 160),
    telefono: clean(body.telefono, 40),
    email: clean(body.email, 160),
    preferencia: clean(body.preferencia, 40),
    sector: clean(body.sector, 60),
    sector_form: clean(body.sector_form, 60),
    q1: clean(body.q1, 200),
    q2: clean(body.q2, 200),
    q3: clean(body.q3, 200),
    extra: clean(body.extra, 1500),
    origen: clean(body.origen, 400),
    visita: {
      fuente: clean(body.visita?.fuente, 60).toLowerCase(),
      medio: clean(body.visita?.medio, 60),
      campana: clean(body.visita?.campana, 60),
      entrada: clean(body.visita?.entrada, 60),
    },
  };

  if (!lead.nombre || !lead.empresa || !lead.telefono) {
    return res.status(400).json({ ok: false, error: 'Faltan campos obligatorios' });
  }

  // Antes que los avisos, para que digan si la ficha está creada. Nunca lanza.
  lead.crm = await enviarCrm(lead);

  const [telegram, email] = await Promise.allSettled([enviarTelegram(lead), enviarEmail(lead)]);
  const ok = (r) => r.status === 'fulfilled' && r.value.ok;

  // Con que UNO de los canales llegue (o la ficha esté en el CRM), el lead está a salvo.
  if (!ok(telegram) && !ok(email) && !lead.crm?.ok) {
    const motivos = [telegram, email]
      .map((r) => (r.status === 'fulfilled' ? r.value.motivo : r.reason?.message))
      .filter(Boolean)
      .join(' | ');
    console.error('[lead] no se pudo entregar:', motivos, lead);
    return res.status(502).json({ ok: false, error: 'No se pudo entregar el aviso' });
  }

  return res.status(200).json({ ok: true });
};
