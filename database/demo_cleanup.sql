-- Removes ONLY the demo data created by demo_data.sql.
-- Order matters: teams first (this also removes their names and scores),
-- then upload batches, then events.
delete from public.teams          where id::text like 'dddddddd-%';
delete from public.upload_batches where id::text like 'dddddddd-%';
delete from public.events         where id::text like 'dddddddd-%';
