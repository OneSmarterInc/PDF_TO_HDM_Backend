import os
import secrets
from pathlib import Path
from urllib.parse import urlsplit, unquote
from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parent.parent
load_dotenv(ROOT / '.env', override=False)
PRODUCTION = os.getenv('NODE_ENV') == 'production'
APP_ORIGIN = os.getenv('APP_ORIGIN', 'http://127.0.0.1:4317')

def exact_origin(value, name):
    parsed = urlsplit(value)
    parsed.port  # Validate any explicit port.
    if (parsed.scheme not in ('http', 'https') or not parsed.hostname or parsed.path or parsed.query
            or parsed.fragment or parsed.username is not None or parsed.password is not None
            or value != f'{parsed.scheme}://{parsed.netloc}' or '*' in parsed.netloc
            or any(character.isspace() for character in value)):
        raise ValueError(f'{name} must be an exact HTTP(S) origin.')
    if PRODUCTION and parsed.scheme != 'https':
        raise ValueError(f'Production {name} must use HTTPS.')
    return parsed

origin = exact_origin(APP_ORIGIN, 'APP_ORIGIN')
API_ORIGIN = os.getenv('API_ORIGIN') or APP_ORIGIN
api_origin = exact_origin(API_ORIGIN, 'API_ORIGIN')
FRONTEND_ALLOWED_ORIGINS = frozenset(
    exact_origin(value, 'FRONTEND_ALLOWED_ORIGINS').geturl()
    for item in os.getenv('FRONTEND_ALLOWED_ORIGINS', '').split(',')
    if (value := item.strip())
)
SECRET_KEY = os.getenv('DJANGO_SECRET_KEY') or secrets.token_hex(32)
DEBUG = False
ALLOWED_HOSTS = [origin.hostname, api_origin.hostname, '127.0.0.1', 'localhost', '[::1]']
ROOT_URLCONF = 'backend.urls'
INSTALLED_APPS = []
MIDDLEWARE = ['backend.middleware.PortalMiddleware']
USE_TZ = True
TIME_ZONE = 'UTC'
DATA_UPLOAD_MAX_MEMORY_SIZE = 31 * 1024 * 1024
DEFAULT_AUTO_FIELD = 'django.db.models.BigAutoField'
url = urlsplit(os.environ['DATABASE_URL'])
if url.scheme not in ('postgres', 'postgresql'):
    raise ValueError('DATABASE_URL must be PostgreSQL.')
ssl_mode = os.getenv('DATABASE_SSL_MODE', 'disable')
if ssl_mode not in ('disable', 'verify-full'):
    raise ValueError('Invalid DATABASE_SSL_MODE.')
if PRODUCTION and url.hostname not in ('localhost', '127.0.0.1', '::1') and ssl_mode != 'verify-full':
    raise ValueError('Remote production PostgreSQL requires verified TLS.')
if url.query:
    raise ValueError('Use DATABASE_SSL_MODE and DATABASE_SSL_CA_FILE, not URL query parameters.')
options = {'connect_timeout': 5, 'options': '-c statement_timeout=15000', 'sslmode': ssl_mode}
if ssl_mode == 'verify-full':
    options['sslrootcert'] = os.environ['DATABASE_SSL_CA_FILE']
DATABASES = {'default': {'ENGINE': 'django.db.backends.postgresql', 'NAME': unquote(url.path[1:]),
    'USER': unquote(url.username or ''), 'PASSWORD': unquote(url.password or ''),
    'HOST': url.hostname, 'PORT': url.port or 5432, 'OPTIONS': options,
    'CONN_MAX_AGE': 60, 'CONN_HEALTH_CHECKS': True}}

LOCAL_READER = os.getenv('LOCAL_READER_NO_LOGIN') == '1'
LOCAL_READER_HOST = origin.netloc
LOOPBACK_HOSTS = {'localhost', '127.0.0.1', '::1'}
if LOCAL_READER:
    if (PRODUCTION or origin.hostname not in LOOPBACK_HOSTS
            or os.getenv('HOST', '127.0.0.1') not in LOOPBACK_HOSTS
            or url.hostname not in LOOPBACK_HOSTS):
        raise ValueError('Login-free reader mode requires a local server and database.')
    ALLOWED_HOSTS = [origin.hostname]
