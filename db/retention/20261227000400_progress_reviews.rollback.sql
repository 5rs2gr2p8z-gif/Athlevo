-- Undoes the progress reviews. Loses the reviews themselves; nothing else refers to them.
begin;
drop table if exists public.coaching_progress_reviews;
commit;
