# Servidor de BacheBus (opcional)

Un solo programa en Python (solo biblioteca estándar, 3.9+) con dos funciones independientes:

1. **Reenvío de avisos a Ocoval** (`POST /send`). La web app no puede mandar correos con fotos adjuntas por sí misma. Sin esta parte, al pulsar «Enviar a Ocoval» la app prepara cada correo y el usuario lo envía desde su app de correo; con ella, el envío es automático en cuanto el usuario confirma la revisión. El destinatario es fijo (`MAIL_TO`, por defecto `incidencias@ocoval.es`), exige la clave `RELAY_TOKEN`, limita los envíos diarios y solo acepta JPEG de hasta 4 MB.
2. **Recogida de revisiones** (`POST /feedback`, `GET /feedback/export`, `GET /feedback/stats`). Guarda los recortes y las respuestas «sí es un bache / no lo es» que comparten los usuarios, para el reentrenamiento semanal (`train/retrain.py`). La clave de subida `FEEDBACK_TOKEN` puede ser pública (va en `config.json` de la app); la de descarga `TRAINER_TOKEN` es secreta.

Las dos rechazan con error 422 cualquier ubicación fuera del término municipal de València (`../data/valencia-municipio.geojson`).

```bash
# Correo (opcional)
export RELAY_TOKEN="$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')"
export SMTP_HOST=smtp.tu-proveedor.es SMTP_PORT=587 SMTP_USER=avisos@tu-dominio.es SMTP_PASS='…'
export MAIL_FROM='BacheBus <avisos@tu-dominio.es>'
# Revisiones (opcional)
export FEEDBACK_TOKEN="$(python3 -c 'import secrets; print(secrets.token_urlsafe(16))')"
export TRAINER_TOKEN="$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')"
export FEEDBACK_DIR=/var/lib/bachebus/feedback
# Común
export ALLOWED_ORIGIN=https://tu-usuario.github.io TRUST_PROXY=1
python3 relay.py           # escucha en :8080; ponlo detrás de HTTPS (nginx, Caddy o un PaaS)
```

- En la app: *Ajustes → URL del servidor de reenvío* y su clave (solo para quien envía avisos); el servidor de revisiones va en `config.json` (`feedbackUrl`, `feedbackKey`).
- En GitHub: secretos `FEEDBACK_URL` (la dirección del servidor) y `TRAINER_TOKEN`.
- Comprobación: `curl https://tu-servidor/health`.
- Las revisiones se guardan como `<id>.jpg` + `<id>.json` en `FEEDBACK_DIR`. Son recortes de calzada; aun así, define con tu entidad cuánto tiempo se conservan.
