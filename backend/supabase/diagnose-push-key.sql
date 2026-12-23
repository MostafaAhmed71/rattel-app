-- رفيق: تشخيص مفتاح إشعارات Push (قراءة فقط، لا يغيّر شيئًا)
-- يعرض نوع المفتاح ودوره فقط، ولا يعرض المفتاح نفسه. لا تعدّله ليعرض القيمة.
SELECT count(*) OVER () AS copies,
       CASE WHEN k LIKE 'eyJ%' THEN 'legacy_jwt'
            WHEN k LIKE 'sb_secret_%' THEN 'new_secret'
            WHEN k LIKE 'sb_publishable_%' THEN 'new_publishable'
            ELSE 'other' END AS key_type,
       k <> btrim(k, E' \n\r\t"''<>') AS has_extra_characters,
       CASE WHEN k LIKE 'eyJ%.%.%' THEN
         convert_from(decode(p || repeat('=', (4 - length(p) % 4) % 4), 'base64'), 'UTF8')::jsonb ->> 'role'
       END AS jwt_role
  FROM (SELECT decrypted_secret AS k,
               translate(split_part(decrypted_secret, '.', 2), '-_', '+/') AS p
          FROM vault.decrypted_secrets WHERE name = 'fcm_function_key') s;
