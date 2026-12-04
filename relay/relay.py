#!/usr/bin/env python3
# SPDX-License-Identifier: CC-BY-NC-SA-4.0 · BacheBus València © 2026 Juan Pedro Carbonell-Rivera
"""Servidor de BacheBus. Solo usa la biblioteca estándar de Python. Hace dos cosas, cada una opcional:

1. Reenvío de avisos a Ocoval por correo (POST /send). La web app no puede enviar correos con adjuntos
   por sí sola: este servicio recibe un aviso ya revisado y confirmado en la app y lo envía por SMTP.
   El destinatario es fijo (MAIL_TO): el cliente no puede cambiarlo, así que no es un relé abierto.
2. Recogida de revisiones «sí es un bache / no lo es» para reentrenar el modelo (POST /feedback) y su
   descarga por el proceso de reentrenamiento (GET /feedback/export).

Solo se aceptan ubicaciones dentro del término municipal de València (data/valencia-municipio.geojson).

Variables de entorno (correo):
  RELAY_TOKEN      clave compartida con la app para enviar correos (cadena larga y aleatoria)
  SMTP_HOST        servidor SMTP (obligatorio)
  SMTP_PORT        587 por defecto (465 = SSL directo)
  SMTP_STARTTLS    1 por defecto; 0 solo para un servidor SMTP interno sin cifrado
  SMTP_USER        usuario SMTP
  SMTP_PASS        contraseña SMTP o contraseña de aplicación
  MAIL_FROM        remitente, p. ej. "BacheBus <avisos@tu-dominio.es>" (obligatorio)
  MAIL_TO          destinatario fijo (por defecto incidencias@ocoval.es)
  MAIL_BCC         copia oculta opcional para archivo propio
  ALLOWED_ORIGIN   origen de la web app, p. ej. https://usuario.github.io (por defecto *)
  DAILY_LIMIT      máximo de correos por día (por defecto 60)
  PORT             puerto HTTP (por defecto 8080). Ponlo detrás de HTTPS (nginx, Caddy, PaaS).

Variables de entorno (revisiones):
  FEEDBACK_TOKEN   clave que usa la app para subir revisiones (puede ir en config.json, es decir, ser pública)
  TRAINER_TOKEN    clave secreta del reentrenamiento para descargar las revisiones
  FEEDBACK_DIR     carpeta donde se guardan (por defecto ./feedback)
  FEEDBACK_PER_IP_DAY / FEEDBACK_PER_DEVICE_DAY   límites diarios (500 / 300)
  TRUST_PROXY      1 si va detrás de un proxy que pone X-Forwarded-For
  VALENCIA_GEOJSON ruta del límite municipal (por defecto ../data/valencia-municipio.geojson)

Uso:  RELAY_TOKEN=... SMTP_HOST=... MAIL_FROM=... FEEDBACK_TOKEN=... TRAINER_TOKEN=... python3 relay.py
"""
import base64, datetime, hashlib, hmac, json, os, re, smtplib, ssl, sys, tempfile, threading, time, zipfile
from urllib.parse import parse_qs, urlparse
from email.message import EmailMessage
from email.utils import formatdate, make_msgid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ENV = os.environ
SMTP_TLS = ENV.get('SMTP_STARTTLS', '1') != '0'
TOKEN = ENV.get('RELAY_TOKEN', '')
SMTP_HOST, SMTP_PORT = ENV.get('SMTP_HOST', ''), int(ENV.get('SMTP_PORT', '587'))
SMTP_USER, SMTP_PASS = ENV.get('SMTP_USER', ''), ENV.get('SMTP_PASS', '')
MAIL_FROM, MAIL_TO, MAIL_BCC = ENV.get('MAIL_FROM', ''), ENV.get('MAIL_TO', 'incidencias@ocoval.es'), ENV.get('MAIL_BCC', '')
ORIGIN = ENV.get('ALLOWED_ORIGIN', '*')
DAILY_LIMIT = int(ENV.get('DAILY_LIMIT', '60'))
MAX_BODY = 16 * 1024 * 1024
FEEDBACK_TOKEN, TRAINER_TOKEN = ENV.get('FEEDBACK_TOKEN', ''), ENV.get('TRAINER_TOKEN', '')
FEEDBACK_DIR = ENV.get('FEEDBACK_DIR', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'feedback'))
PER_IP, PER_DEVICE = int(ENV.get('FEEDBACK_PER_IP_DAY', '500')), int(ENV.get('FEEDBACK_PER_DEVICE_DAY', '300'))
TRUST_PROXY = ENV.get('TRUST_PROXY', '0') == '1'
GEOJSON = ENV.get('VALENCIA_GEOJSON', os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'data', 'valencia-municipio.geojson'))
REASONS = {'', 'tapa', 'marca_vial', 'parche', 'sombra', 'otro'}
ID_RE, DEV_RE = re.compile(r'^[A-Za-z0-9_.-]{6,160}$'), re.compile(r'^[A-Za-z0-9_-]{4,40}$')
SALT = os.urandom(16)
EMAIL_RE = re.compile(r'^[^@\s<>"\r\n]{1,64}@[^@\s<>"\r\n]{1,190}\.[A-Za-z]{2,24}$')

_lock = threading.Lock()
_count = {'day': None, 'n': 0}


def load_boundary(path):
    g = json.load(open(path, encoding='utf-8'))
    g = g.get('geometry', g)
    return [g['coordinates']] if g['type'] == 'Polygon' else g['coordinates']


POLYS = load_boundary(GEOJSON) if os.path.exists(GEOJSON) else None


def _in_ring(x, y, ring):
    ins, j = False, len(ring) - 1
    for i in range(len(ring)):
        xi, yi = ring[i]; xj, yj = ring[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            ins = not ins
        j = i
    return ins


def inside_valencia(lat, lon):
    try:
        lat, lon = float(lat), float(lon)
    except (TypeError, ValueError):
        return False
    if POLYS is None:
        return False
    return any(_in_ring(lon, lat, p[0]) and not any(_in_ring(lon, lat, h) for h in p[1:]) for p in POLYS)


_fb = {'day': None, 'ip': {}, 'dev': {}}


def fb_quota(ip, dev):
    today = datetime.date.today().isoformat()
    with _lock:
        if _fb['day'] != today:
            _fb.update(day=today, ip={}, dev={})
        if _fb['ip'].get(ip, 0) >= PER_IP or _fb['dev'].get(dev, 0) >= PER_DEVICE:
            return False
        _fb['ip'][ip] = _fb['ip'].get(ip, 0) + 1
        _fb['dev'][dev] = _fb['dev'].get(dev, 0) + 1
        return True


def save_feedback(d, ip):
    fid, dev = str(d.get('id', '')), str(d.get('device', ''))
    if not ID_RE.match(fid) or not DEV_RE.match(dev):
        raise ValueError('identificador no válido')
    if d.get('verdict') not in ('si', 'no') or d.get('reason', '') not in REASONS:
        raise ValueError('respuesta no válida')
    box = d.get('box')
    if not (isinstance(box, list) and len(box) == 4 and all(isinstance(v, (int, float)) and 0 <= v <= 1 for v in box) and box[2] > 0.003 and box[3] > 0.003):
        raise ValueError('recuadro no válido')
    if not inside_valencia(d.get('lat'), d.get('lon')):
        raise LookupError('ubicación fuera del término municipal de València')
    img = base64.b64decode(d.get('image') or '', validate=True)
    if len(img) > 1536 * 1024 or not img.startswith(b'\xff\xd8'):
        raise ValueError('imagen no válida')
    meta = {'id': fid, 'device': dev, 'verdict': d['verdict'], 'reason': d.get('reason', ''), 'box': [float(v) for v in box],
            'lat': round(float(d['lat']), 5), 'lon': round(float(d['lon']), 5), 'score': float(d.get('score') or 0),
            'hits': int(d.get('hits') or 0), 'model': clean_line(d.get('model'), 60), 't': int(d.get('t') or 0),
            'received_at': time.time(), 'src': hashlib.sha256(SALT + ip.encode()).hexdigest()[:12]}
    os.makedirs(FEEDBACK_DIR, exist_ok=True)
    base = os.path.join(FEEDBACK_DIR, fid)
    with open(base + '.jpg', 'wb') as f:
        f.write(img)
    with open(base + '.json', 'w', encoding='utf-8') as f:
        json.dump(meta, f, ensure_ascii=False)
    return meta


def list_feedback(since=0.0):
    if not os.path.isdir(FEEDBACK_DIR):
        return []
    out = []
    for n in os.listdir(FEEDBACK_DIR):
        if n.endswith('.json'):
            try:
                m = json.load(open(os.path.join(FEEDBACK_DIR, n), encoding='utf-8'))
            except Exception:
                continue
            if m.get('received_at', 0) > since and os.path.exists(os.path.join(FEEDBACK_DIR, m['id'] + '.jpg')):
                out.append(m)
    return out


def take_quota():
    today = datetime.date.today().isoformat()
    with _lock:
        if _count['day'] != today:
            _count.update(day=today, n=0)
        if _count['n'] >= DAILY_LIMIT:
            return False
        _count['n'] += 1
        return True


def clean_line(s, n):
    return re.sub(r'[\r\n\t]+', ' ', str(s or '')).strip()[:n]


def build(payload):
    subject = clean_line(payload.get('subject'), 200)
    body = str(payload.get('body') or '')[:8000]
    if not subject or not body:
        raise ValueError('faltan asunto o texto')
    msg = EmailMessage()
    msg['From'], msg['To'], msg['Subject'] = MAIL_FROM, MAIL_TO, subject
    msg['Date'], msg['Message-ID'] = formatdate(localtime=True), make_msgid(domain=MAIL_FROM.split('@')[-1].strip('> ') or None)
    msg['X-BacheBus'] = 'aviso generado por herramienta y revisado por el remitente'
    if MAIL_BCC:
        msg['Bcc'] = MAIL_BCC
    reply = clean_line(payload.get('replyTo'), 254)
    if reply and EMAIL_RE.match(reply):
        msg['Reply-To'] = reply
    msg.set_content(body)
    atts = payload.get('attachments') or []
    if len(atts) > 3:
        raise ValueError('máximo 3 adjuntos')
    for a in atts:
        if a.get('contentType') != 'image/jpeg':
            raise ValueError('solo se admiten imágenes JPEG')
        data = base64.b64decode(a.get('data') or '', validate=True)
        if len(data) > 4 * 1024 * 1024 or not data.startswith(b'\xff\xd8'):
            raise ValueError('adjunto no válido')
        name = re.sub(r'[^A-Za-z0-9._-]', '_', str(a.get('filename') or 'foto.jpg'))[:80]
        msg.add_attachment(data, maintype='image', subtype='jpeg', filename=name)
    return msg


def send(msg):
    ctx = ssl.create_default_context()
    if SMTP_PORT == 465:
        with smtplib.SMTP_SSL(SMTP_HOST, SMTP_PORT, context=ctx, timeout=30) as s:
            if SMTP_USER: s.login(SMTP_USER, SMTP_PASS)
            s.send_message(msg)
    else:
        with smtplib.SMTP(SMTP_HOST, SMTP_PORT, timeout=30) as s:
            if SMTP_TLS: s.starttls(context=ctx)
            if SMTP_USER: s.login(SMTP_USER, SMTP_PASS)
            s.send_message(msg)


class Handler(BaseHTTPRequestHandler):
    server_version = 'BacheBusRelay/1.0'

    def cors(self):
        self.send_header('Access-Control-Allow-Origin', ORIGIN)
        self.send_header('Access-Control-Allow-Methods', 'POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type, Authorization')
        self.send_header('Access-Control-Max-Age', '600')

    def reply(self, code, obj):
        raw = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code); self.cors()
        self.send_header('Content-Type', 'application/json; charset=utf-8'); self.send_header('Content-Length', str(len(raw)))
        self.end_headers(); self.wfile.write(raw)

    def do_OPTIONS(self):
        self.send_response(204); self.cors(); self.end_headers()

    def authed(self, token):
        auth = self.headers.get('Authorization', '')
        return bool(token) and hmac.compare_digest(auth.encode(), ('Bearer ' + token).encode())

    def client_ip(self):
        if TRUST_PROXY and self.headers.get('X-Forwarded-For'):
            return self.headers['X-Forwarded-For'].split(',')[0].strip()
        return self.client_address[0]

    def read_json(self, limit):
        n = int(self.headers.get('Content-Length') or 0)
        if n <= 0 or n > limit:
            raise OverflowError('petición demasiado grande')
        return json.loads(self.rfile.read(n))

    def do_GET(self):
        u = urlparse(self.path)
        if u.path == '/health':
            return self.reply(200, {'ok': True, 'mail': bool(TOKEN and SMTP_HOST), 'to': MAIL_TO, 'feedback': bool(FEEDBACK_TOKEN), 'boundary': POLYS is not None})
        if u.path in ('/feedback/stats', '/feedback/export'):
            if not self.authed(TRAINER_TOKEN):
                return self.reply(401, {'ok': False, 'error': 'clave no válida'})
            since = float((parse_qs(u.query).get('since') or ['0'])[0] or 0)
            items = list_feedback(since)
            if u.path == '/feedback/stats':
                return self.reply(200, {'ok': True, 'total': len(items), 'si': sum(m['verdict'] == 'si' for m in items), 'no': sum(m['verdict'] == 'no' for m in items)})
            with tempfile.TemporaryFile() as tmp:
                with zipfile.ZipFile(tmp, 'w', zipfile.ZIP_STORED) as z:
                    for m in items:
                        z.write(os.path.join(FEEDBACK_DIR, m['id'] + '.jpg'), m['id'] + '.jpg')
                        z.writestr(m['id'] + '.json', json.dumps(m, ensure_ascii=False))
                size = tmp.tell(); tmp.seek(0)
                self.send_response(200); self.cors()
                self.send_header('Content-Type', 'application/zip'); self.send_header('Content-Length', str(size)); self.send_header('X-Count', str(len(items)))
                self.end_headers()
                while True:
                    chunk = tmp.read(1 << 20)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
            return
        self.reply(404, {'ok': False, 'error': 'no encontrado'})

    def do_POST(self):
        if self.path == '/feedback':
            return self.post_feedback()
        if self.path != '/send':
            return self.reply(404, {'ok': False, 'error': 'no encontrado'})
        if not (TOKEN and SMTP_HOST and MAIL_FROM):
            return self.reply(503, {'ok': False, 'error': 'envío de correo no configurado'})
        if not self.authed(TOKEN):
            return self.reply(401, {'ok': False, 'error': 'clave no válida'})
        try:
            payload = self.read_json(MAX_BODY)
        except OverflowError as e:
            return self.reply(413, {'ok': False, 'error': str(e)})
        except Exception:
            return self.reply(400, {'ok': False, 'error': 'JSON no válido'})
        if not inside_valencia(payload.get('lat'), payload.get('lon')):
            return self.reply(422, {'ok': False, 'error': 'ubicación fuera del término municipal de València'})
        try:
            msg = build(payload)
        except Exception as e:  # datos del cliente no válidos
            return self.reply(400, {'ok': False, 'error': str(e)[:200]})
        if not take_quota():
            return self.reply(429, {'ok': False, 'error': 'límite diario alcanzado'})
        try:
            send(msg)
        except Exception as e:
            return self.reply(502, {'ok': False, 'error': 'fallo SMTP: ' + str(e)[:160]})
        self.log_message('aviso enviado: %s', msg['Subject'])
        self.reply(200, {'ok': True, 'to': MAIL_TO})

    def post_feedback(self):
        if not FEEDBACK_TOKEN:
            return self.reply(503, {'ok': False, 'error': 'recogida de revisiones no configurada'})
        if not self.authed(FEEDBACK_TOKEN):
            return self.reply(401, {'ok': False, 'error': 'clave no válida'})
        try:
            d = self.read_json(3 * 1024 * 1024)
        except OverflowError as e:
            return self.reply(413, {'ok': False, 'error': str(e)})
        except Exception:
            return self.reply(400, {'ok': False, 'error': 'JSON no válido'})
        if not fb_quota(self.client_ip(), str(d.get('device', ''))):
            return self.reply(429, {'ok': False, 'error': 'límite diario alcanzado'})
        try:
            m = save_feedback(d, self.client_ip())
        except LookupError as e:
            return self.reply(422, {'ok': False, 'error': str(e)})
        except Exception as e:
            return self.reply(400, {'ok': False, 'error': str(e)[:200]})
        self.reply(200, {'ok': True, 'id': m['id']})


if __name__ == '__main__':
    mail_ok = all(ENV.get(k) for k in ('RELAY_TOKEN', 'SMTP_HOST', 'MAIL_FROM'))
    if not mail_ok and not FEEDBACK_TOKEN:
        sys.exit('Configura el correo (RELAY_TOKEN, SMTP_HOST, MAIL_FROM) o las revisiones (FEEDBACK_TOKEN, TRAINER_TOKEN).')
    if POLYS is None:
        sys.exit('No se encuentra el límite municipal: ' + GEOJSON)
    port = int(ENV.get('PORT', '8080'))
    print(f'BacheBus en :{port} · correo: {"→ " + MAIL_TO if mail_ok else "no"} · revisiones: {FEEDBACK_DIR if FEEDBACK_TOKEN else "no"}')
    ThreadingHTTPServer(('0.0.0.0', port), Handler).serve_forever()
