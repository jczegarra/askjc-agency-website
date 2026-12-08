// Recibe los formularios del sitio (POST a "/") en Cloudflare Pages.
// Guarda una copia en D1 (binding DB) y avisa por correo con el correo de Cloudflare,
// a través del Worker askjc-web-leads (Service binding MAILER), que envía a info@askjc.agency.
// La rama "cloudflare" es la de producción en Cloudflare Pages (askjc.agency y www).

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
  let mailError = "";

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

  if (env.MAILER) {
    try {
      const r = await env.MAILER.fetch("https://askjc-web-leads/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subject: "Nuevo formulario askjc.agency: " + lead.negocio,
          replyTo: lead.contacto,
          fields: {
            Formulario: form,
            Nombre: lead.nombre,
            Negocio: lead.negocio,
            Servicio: lead.servicio,
            "Meta principal": lead["meta-principal"],
            Presupuesto: lead.presupuesto,
            Contacto: lead.contacto,
          },
        }),
      });
      mailed = r.ok;
      if (!r.ok) {
        mailError = "mailer " + r.status;
        console.log("Mailer", r.status, (await r.text()).slice(0, 300));
      }
    } catch (e) {
      mailError = "mailer error";
      console.log("Mailer error", e && e.message);
    }
  }

  if (!saved && !mailed) return json({ ok: false, error: "not delivered" }, 500);
  return json(mailError ? { ok: true, saved, mailed, mailError } : { ok: true, saved, mailed });
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}
