-- رفيق: لماذا لم يصل Push؟ (قراءة فقط، بلا رموز أجهزة ولا مفاتيح ولا أسماء)
-- الجزء ١: رد send-push على آخر النداءات. الجزء ٢: آخر الإشعارات وعدد أجهزة أصحابها.
SELECT 'response' AS part, r.created AT TIME ZONE 'Asia/Riyadh' AS at,
       r.status_code::text AS status, left(COALESCE(r.content, r.error_msg), 200) AS detail,
       NULL::bigint AS devices, NULL::timestamp AS last_device_update
  FROM (SELECT * FROM net._http_response ORDER BY created DESC LIMIT 8) r
UNION ALL
SELECT 'notification', n.created_at AT TIME ZONE 'Asia/Riyadh', p.role, n.type,
       (SELECT count(*) FROM public.device_tokens d WHERE d.user_id = n.user_id),
       (SELECT max(d.updated_at) AT TIME ZONE 'Asia/Riyadh' FROM public.device_tokens d WHERE d.user_id = n.user_id)
  FROM (SELECT * FROM public.notifications ORDER BY created_at DESC LIMIT 8) n
  JOIN public.profiles p ON p.id = n.user_id
 ORDER BY at DESC;
