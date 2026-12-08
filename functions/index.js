// Recibe los formularios del sitio (POST a "/") en Cloudflare Pages.
// Guarda una copia en D1 (binding DB) y avisa por correo con FormSubmit.
// El correo de destino va en la variable de entorno FORM_TO (no en el código).
// Probado primero en la vista previa de la rama "cloudflare" en pages.dev.

const FORMS = ["cuestionario-proyecto", "project-questionnaire"];
const FIELDS = ["nombre", "negocio", "servicio", "meta-principal", "presupuesto", "contacto"];

export async function onRequestPost({ request, env }) {
  let data;
  try {
    const ct = request.headers.get("content-type") || "";
    if (ct.includes("application/x-www-form-urlencoded") || ct.includes("multipart/form-data")) {
      const fd = await request.formData();
      data = Object.fromEntries([...fd.entries()].map(([k, v]) => [k, String(v)]));
    } else {
      return json({ ok: false, error: "unsupported" }, 415);
    }
  } catch {
    return json({ ok: false, error: "bad request" }, 400);
  }

  // Honeypot: si un bot llenó el campo oculto, respondemos OK y no hacemos nada.
  if ((data["bot-field"] || "").trim() !== "") return json({ ok: true });

  const form = data["form-name"];
  if (!FORMS.includes(form)) return json({ ok: false, error: "unknown form" }, 400);

  const lead = {};
  for (const f of FIELDS) lead[f] = (data[f] || "").slice(0, 500);
  if (!lead.nombre || !lead.negocio || !lead.contacto) {
    return json({ ok: false, error: "missing fields" }, 400);
  }

  let saved = false;
  let mailed = false;
  let mailInfo = "";

  if (env.DB) {
    try {
      await env.DB.prepare(
        `CREATE TABLE IF NOT EXISTS leads (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          created_at TEXT NOT NULL,
          form_name TEXT, nombre TEXT, negocio TEXT, servicio TEXT,
          meta_principal TEXT, presupuesto TEXT, contacto TEXT, pagina TEXT
        )`
      ).run();
      await env.DB.prepare(
        `INSERT INTO leads (created_at, form_name, nombre, negocio, servicio, meta_principal, presupuesto, contacto, pagina)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        new Date().toISOString(), form, lead.nombre, lead.negocio, lead.servicio,
        lead["meta-principal"], lead.presupuesto, lead.contacto,
        (request.headers.get("referer") || "").slice(0, 300)
      ).run();
      saved = true;
    } catch (e) {
      console.log("D1 error", e && e.message);
    }
  }

  if (env.FORM_TO) {
    try {
      const origin = new URL(request.url).origin;
      const r = await fetch("https://formsubmit.co/ajax/" + encodeURIComponent(env.FORM_TO), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          Origin: origin,
          Referer: request.headers.get("referer") || origin + "/",
        },
        body: JSON.stringify({
          _subject: "Nuevo formulario askjc.agency: " + lead.negocio,
          _template: "table",
          _captcha: "false",
          Formulario: form,
          Nombre: lead.nombre,
          Negocio: lead.negocio,
          Servicio: lead.servicio,
          "Meta principal": lead["meta-principal"],
          Presupuesto: lead.presupuesto,
          Contacto: lead.contacto,
        }),
      });
      const body = await r.text();
      console.log("FormSubmit", r.status, body.slice(0, 300));
      mailed = r.ok;
      mailInfo = r.status + " " + body.replace(/[^A-Za-z0-9 .,:]/g, " ").slice(0, 160);
    } catch (e) {
      console.log("FormSubmit error", e && e.message);
      mailInfo = "error " + String(e && e.message).slice(0, 120);
    }
  }

  if (!saved && !mailed) return json({ ok: false, error: "not delivered" }, 500);
  return json({ ok: true, saved, mailed, mailInfo });
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}
