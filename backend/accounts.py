import re
import secrets
import uuid
from datetime import date
from django.http import JsonResponse
from django.db import transaction
from .db import one, query, decoded
from .security import ApiError, read_json, safe_user, password_hash, audit

AUDIT_SORTS = {'newest': 'created_at DESC, id DESC', 'oldest': 'created_at, id'}
USER_SORTS = {**AUDIT_SORTS, 'newest': 'created_at DESC, id',
              'name-asc': 'lower(full_name), id', 'name-desc': 'lower(full_name) DESC, id'}

def pagination(request):
    try:
        page=int(request.GET.get('page') or 1)
        size=int(request.GET.get('size') or 20)
        if not 1<=page<=100000 or not 1<=size<=100:
            raise ValueError()
        return page,size,(page-1)*size
    except ValueError:
        raise ApiError(400,'Invalid pagination.')
def account_input(body):
    clean={k:body.get(k,'').strip() if isinstance(body.get(k,''),str) else '' for k in ('username','full_name','email')}
    clean['username']=clean['username'].lower()
    if not re.fullmatch('[a-z0-9][a-z0-9._-]{2,63}',clean['username']):
        raise ApiError(400,'Username must contain 3–64 letters, numbers, dots, underscores or hyphens.')
    if not 1<=len(clean['full_name'])<=120 or re.search(r'[\x00-\x1f]',clean['full_name']):
        raise ApiError(400,'Enter a full name of 1–120 characters.')
    if len(clean['email'])>254 or clean['email'] and not re.fullmatch(r'[^\s@]+@[^\s@]+\.[^\s@]+',clean['email']):
        raise ApiError(400,'Enter a valid email address or leave it blank.')
    if body.get('role') not in ('user','admin') or type(body.get('active')) is not bool:
        raise ApiError(400,'Choose a valid role and account status.')
    return {**clean,'role':body['role'],'active':body['active']}
def temporary_credential():
    password = secrets.token_urlsafe(24)
    return password, password_hash(password)

def overview():
    counts = one("""SELECT count(*)::int AS total,
                    count(*) FILTER (WHERE active)::int AS active,
                    count(*) FILTER (WHERE NOT active)::int AS inactive,
                    count(*) FILTER (WHERE created_at>now()-interval '7 days')::int AS recent,
                    count(*) FILTER (WHERE role='admin')::int AS administrators,
                    count(*) FILTER (WHERE role='user')::int AS members,
                    count(*) FILTER (WHERE active AND must_change_password)::int AS password_changes
                    FROM users""")
    counts['documents'] = one("""SELECT count(*)::int AS total,
                    count(*) FILTER (WHERE status='complete')::int AS ready,
                    count(*) FILTER (WHERE status='queued')::int AS queued,
                    count(*) FILTER (WHERE status='processing')::int AS processing,
                    count(*) FILTER (WHERE status='error')::int AS failed,
                    count(*) FILTER (WHERE status='cancelled')::int AS cancelled,
                    count(*) FILTER (WHERE batch_id IS NOT NULL)::int AS batch_uploads
                    FROM documents""")
    counts.update(one("""SELECT count(*)::int AS events_today, now() AS refreshed_at
                         FROM audit_logs WHERE created_at >=
                         (date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')"""))
    counts['documentActivity'] = query("""
        WITH bounds AS (SELECT (now() AT TIME ZONE 'UTC')::date AS today),
        daily AS (
            SELECT (created_at AT TIME ZONE 'UTC')::date AS day,
                   count(*) FILTER (WHERE action='document_created')::int AS uploads,
                   count(*) FILTER (WHERE action='document_processed')::int AS completed
            FROM audit_logs CROSS JOIN bounds
            WHERE action IN ('document_created', 'document_processed')
              AND created_at >= ((today-6)::timestamp AT TIME ZONE 'UTC')
              AND created_at < ((today+1)::timestamp AT TIME ZONE 'UTC')
            GROUP BY 1
        )
        SELECT today-i AS day, coalesce(daily.uploads,0) AS uploads,
               coalesce(daily.completed,0) AS completed
        FROM bounds CROSS JOIN generate_series(0,6) AS offsets(i)
        LEFT JOIN daily ON daily.day=today-i
        ORDER BY 1
    """)
    counts['recentUsers'] = query('SELECT id,username,full_name,role,active,created_at FROM users ORDER BY created_at DESC,id LIMIT 5')
    counts['recentActivity'] = query("""SELECT id,actor_username,action,created_at FROM audit_logs
                                        ORDER BY created_at DESC,id DESC LIMIT 5""")
    return JsonResponse(counts)

def accounts(request,actor,route):
    if route=='stats' and request.method=='GET':
        return overview()
    if route=='audit':
        if request.method!='GET':
            raise ApiError(405,'Audit history is read-only.')
        return activity(request)
    if route=='users' and request.method=='GET':
        page,size,offset=pagination(request)
        role=request.GET.get('role',''); active=request.GET.get('active','')
        order=USER_SORTS.get(request.GET.get('sort','newest'))
        if role not in ('','admin','user') or active not in ('','true','false') or order is None:
            raise ApiError(400,'Invalid user filter or sort order.')
        search='%'+request.GET.get('q','')[:120]+'%'
        params=[search,search,search,role,role,active,active]
        where="WHERE (username ILIKE %s OR full_name ILIKE %s OR email ILIKE %s) AND (%s='' OR role=%s) AND (%s='' OR active::text=%s)"
        total=one('SELECT count(*) FROM users '+where,params)['count']
        rows=query('SELECT id,username,full_name,email,role,active,must_change_password,created_at,updated_at FROM users '+where+f' ORDER BY {order} LIMIT %s OFFSET %s',params+[size,offset])
        return JsonResponse({'rows':rows,'total':total,'page':page,'size':size})
    if route=='users' and request.method=='POST':
        body = account_input(read_json(request))
        password, hashed = temporary_credential()
        user_id = uuid.uuid4()
        with transaction.atomic():
            user=one('INSERT INTO users(id,username,full_name,email,role,active,password_hash) VALUES(%s,%s,%s,%s,%s,%s,%s) RETURNING *',[user_id,*body.values(),hashed])
            audit(request,actor,'user_created','users',user_id,{'role':body['role'],'active':body['active']})
        return JsonResponse({'user': safe_user(user), 'temporaryPassword': password}, status=201)
    match=re.fullmatch(r'users/([a-f0-9-]{36})(/reset-password)?',route)
    if match:
        try:
            user_id=uuid.UUID(match[1])
        except ValueError:
            raise ApiError(404,'User not found.')
        if request.method=='GET' and not match[2]:
            user=one('SELECT * FROM users WHERE id=%s',[user_id])
            if not user: raise ApiError(404,'User not found.')
            count=one('SELECT count(*) AS n FROM documents WHERE owner_id=%s',[user_id])['n']
            return JsonResponse({'user':safe_user(user),'documentCount':count})
        if request.method=='DELETE' and not match[2]:
            if actor['id']==user_id:
                raise ApiError(409,'You cannot delete your own account.')
            with transaction.atomic():
                # Serialize with role changes. The row lock also excludes new document owners.
                query('SELECT pg_advisory_xact_lock(4317003)')
                target=one('SELECT role,active FROM users WHERE id=%s FOR UPDATE',[user_id])
                if not target:
                    raise ApiError(404,'User not found.')
                if target['role']=='admin' and target['active'] and not one(
                        "SELECT id FROM users WHERE active AND role='admin' AND id<>%s LIMIT 1",[user_id]):
                    raise ApiError(409,'Keep at least one active administrator.')
                if not one("SELECT id FROM users WHERE id=%s AND active AND role='admin' AND NOT must_change_password",
                           [actor['id']]):
                    raise ApiError(403,'Administrator access required.')
                if one('SELECT id FROM documents WHERE owner_id=%s LIMIT 1',[user_id]):
                    raise ApiError(409,'This user owns documents. Deactivate the account to retain them.')
                query('DELETE FROM users WHERE id=%s',[user_id])
                audit(request,actor,'user_deleted','users',user_id,target)
            return JsonResponse({'ok':True})
        if request.method=='PATCH' and not match[2]:
            body=account_input(read_json(request))
            with transaction.atomic():
                query('SELECT pg_advisory_xact_lock(4317003)')
                old=one('SELECT * FROM users WHERE id=%s FOR UPDATE',[user_id])
                if not old: raise ApiError(404,'User not found.')
                if actor['id']==user_id and (not body['active'] or body['role']!='admin'):
                    raise ApiError(409,'You cannot deactivate or demote your own account.')
                if old['role']=='admin' and old['active'] and (not body['active'] or body['role']!='admin') and one("SELECT count(*) FROM users WHERE role='admin' AND active")['count']<=1:
                    raise ApiError(409,'Keep at least one active administrator.')
                user=one('UPDATE users SET username=%s,full_name=%s,email=%s,role=%s,active=%s,updated_at=now() WHERE id=%s RETURNING *',[*body.values(),user_id])
                if not body['active'] or body['role']!=old['role']:
                    query('DELETE FROM sessions WHERE user_id=%s',[user_id])
                audit(request,actor,'user_updated','users',user_id,{'fields':[k for k in body if body[k]!=old[k]]})
                if body['active']!=old['active']:
                    audit(request,actor,'user_activated' if body['active'] else 'user_deactivated','users',user_id,{'active':body['active']})
                if body['role']!=old['role']:
                    audit(request,actor,'role_changed','users',user_id,{'role':body['role']})
            return JsonResponse({'user':safe_user(user)})
        if request.method=='POST' and match[2]:
            if actor['id']==user_id: raise ApiError(409,'Use your own Change password screen.')
            password, hashed = temporary_credential()
            with transaction.atomic():
                user=one('UPDATE users SET password_hash=%s,must_change_password=true,password_changed_at=now(),updated_at=now() WHERE id=%s RETURNING id',[hashed,user_id])
                if not user: raise ApiError(404,'User not found.')
                query('DELETE FROM sessions WHERE user_id=%s',[user_id])
                audit(request,actor,'password_reset','users',user_id)
            return JsonResponse({'ok': True, 'temporaryPassword': password})
    raise ApiError(404,'Administrative endpoint not found.')
def activity(request):
    page,size,offset=pagination(request)
    order=AUDIT_SORTS.get(request.GET.get('sort','newest'))
    if order is None:
        raise ApiError(400,'Invalid activity sort order.')
    start=request.GET.get('from') or None; end=request.GET.get('to') or None
    try:
        for value in (start,end):
            if value and (not re.fullmatch(r'\d{4}-\d{2}-\d{2}',value) or date.fromisoformat(value).isoformat()!=value): raise ValueError()
    except ValueError:
        raise ApiError(400,'Invalid date filter.')
    if start and end and start>end: raise ApiError(400,'Start date must be before end date.')
    search='%'+request.GET.get('q','')[:120]+'%'
    params=[search,search,search]
    where="WHERE (coalesce(actor_username,'') ILIKE %s OR action ILIKE %s OR coalesce(record_id,'') ILIKE %s)"
    for key,column,limit in [('user','actor_username',64),('action','action',64),('module','module',32)]:
        value=request.GET.get(key,'')[:limit]
        if value: where+=' AND '+column+'=%s'; params.append(value)
    if start: where+=" AND created_at >= %s::date AT TIME ZONE 'UTC'"; params.append(start)
    if end: where+=" AND created_at < (%s::date+interval '1 day') AT TIME ZONE 'UTC'"; params.append(end)
    total=one('SELECT count(*) FROM audit_logs '+where,params)['count']
    rows=query('SELECT * FROM audit_logs '+where+f' ORDER BY {order} LIMIT %s OFFSET %s',params+[size,offset])
    for row in rows: row['metadata']=decoded(row['metadata'])
    return JsonResponse({'rows':rows,'total':total,'page':page,'size':size})
