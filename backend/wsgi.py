import os
os.environ.setdefault('DJANGO_SETTINGS_MODULE','backend.settings')
from django.core.wsgi import get_wsgi_application
from django.conf import settings
from whitenoise import WhiteNoise

# Serve only CSS and icons from the preserved design; legacy HTML/JS is not exposed.
public_assets=WhiteNoise(get_wsgi_application())
public_assets.add_files(str(settings.ROOT/'public'/'icons'),prefix='icons/')
for name in ('style.css','portal.css','favicon.svg'):
    public_assets.add_file_to_dictionary('/'+name,str(settings.ROOT/'public'/name))

# Local instances can share a checkout. Match rebuilt bundle names as the
# frontend changes on disk, while production keeps its startup inventory.
application=WhiteNoise(public_assets,root=str(settings.ROOT/'frontend'/'dist'/'assets'),
                       prefix='assets/',autorefresh=not settings.PRODUCTION)
