-- Schema fingerprint (read-only). Run on staging before/after a migration, its rollback and
-- its reapply, and on production (read-only) for comparison. Equal md5 = identical object set.
select
  (select md5(string_agg(table_name||'.'||column_name||':'||data_type||':'||coalesce(column_default,'')||':'||is_nullable, '|' order by table_name, ordinal_position))
     from information_schema.columns where table_schema = 'public') col_md5,
  (select md5(string_agg(r.relname||'.'||k.conname||'='||pg_get_constraintdef(k.oid), '|' order by r.relname, k.conname))
     from pg_constraint k join pg_class r on r.oid = k.conrelid join pg_namespace n on n.oid = r.relnamespace where n.nspname = 'public') con_md5,
  (select md5(string_agg(indexdef, '|' order by indexname)) from pg_indexes where schemaname = 'public') idx_md5,
  (select md5(string_agg(tablename||policyname||cmd||array_to_string(roles, ',')||coalesce(qual,'')||coalesce(with_check,''), '|' order by tablename, policyname))
     from pg_policies where schemaname in ('public', 'storage')) pol_md5,
  (select md5(string_agg(p.oid::regprocedure::text||':'||coalesce((select string_agg(a::text, ',' order by a::text) from unnest(p.proacl) a), '')
                         ||':'||coalesce(array_to_string(p.proconfig, ','), '')||':'||p.prosecdef, '|' order by p.oid::regprocedure::text))
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'
       and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')) fn_acl_cfg_md5,
  (select md5(string_agg(c.relname||':'||coalesce((select string_agg(a::text, ',' order by a::text) from unnest(c.relacl) a), '')
                         ||':'||coalesce(array_to_string(c.reloptions, ','), ''), '|' order by c.relname))
     from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r', 'v')) rel_acl_md5,
  (select md5(string_agg(c.relname||'.'||t.tgname||'='||pg_get_triggerdef(t.oid), '|' order by c.relname, t.tgname))
     from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
     where n.nspname in ('public', 'auth') and not t.tgisinternal and t.tgname not like 'RI_%') trg_md5,
  (select md5(prosrc) from pg_proc where oid = 'public.ensure_free_trial(uuid)'::regprocedure) ensure_free_trial_body,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public') fn_count,
  (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r') table_count,
  (select coalesce(string_agg(id||':'||public::text||':'||coalesce(file_size_limit::text, ''), ','), 'none') from storage.buckets) buckets;
