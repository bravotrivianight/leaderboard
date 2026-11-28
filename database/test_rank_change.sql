-- Rollback-safe test: inserts fake data, shows the leaderboard, then undoes everything.
-- Run in the Supabase SQL Editor after schema.sql and schema_v2.sql.
--
-- EXPECTED RESULT (event 2 is the latest counted event):
--   place 1  Delta   total 20  rank_change NULL (new)
--   place 2  Bravo   total 17  rank_change 0
--   place 3  Alpha   total 14  rank_change -2
--   place 4  Charlie total 11  rank_change -1   <- the 500 points from the
--                                                   brunch must NOT count

begin;

insert into teams (id) values
  ('aaaaaaaa-0000-0000-0000-00000000000a'),
  ('aaaaaaaa-0000-0000-0000-00000000000b'),
  ('aaaaaaaa-0000-0000-0000-00000000000c'),
  ('aaaaaaaa-0000-0000-0000-00000000000d');

insert into team_names (team_id, name) values
  ('aaaaaaaa-0000-0000-0000-00000000000a', 'Alpha'),
  ('aaaaaaaa-0000-0000-0000-00000000000b', 'Bravo'),
  ('aaaaaaaa-0000-0000-0000-00000000000c', 'Charlie'),
  ('aaaaaaaa-0000-0000-0000-00000000000d', 'Delta');

insert into events (id, event_date, theme) values
  ('eeeeeeee-0000-0000-0000-000000000001', '2026-01-07', 'Test night 1'),
  ('eeeeeeee-0000-0000-0000-000000000002', '2026-01-14', 'Test night 2');
insert into events (id, event_date, theme, format) values
  ('eeeeeeee-0000-0000-0000-000000000003', '2026-01-17', 'Test brunch', 'brunch');

insert into upload_batches (id, event_id, row_count) values
  ('bbbbbbbb-0000-0000-0000-000000000001', 'eeeeeeee-0000-0000-0000-000000000001', 3),
  ('bbbbbbbb-0000-0000-0000-000000000002', 'eeeeeeee-0000-0000-0000-000000000002', 4),
  ('bbbbbbbb-0000-0000-0000-000000000003', 'eeeeeeee-0000-0000-0000-000000000003', 1);

insert into scores (event_id, team_id, batch_id, points) values
  -- night 1
  ('eeeeeeee-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-00000000000a', 'bbbbbbbb-0000-0000-0000-000000000001', 10),
  ('eeeeeeee-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-00000000000b', 'bbbbbbbb-0000-0000-0000-000000000001', 8),
  ('eeeeeeee-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-00000000000c', 'bbbbbbbb-0000-0000-0000-000000000001', 5),
  -- night 2
  ('eeeeeeee-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-00000000000a', 'bbbbbbbb-0000-0000-0000-000000000002', 4),
  ('eeeeeeee-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-00000000000b', 'bbbbbbbb-0000-0000-0000-000000000002', 9),
  ('eeeeeeee-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-00000000000c', 'bbbbbbbb-0000-0000-0000-000000000002', 6),
  ('eeeeeeee-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-00000000000d', 'bbbbbbbb-0000-0000-0000-000000000002', 20),
  -- special brunch (should be ignored by the leaderboard)
  ('eeeeeeee-0000-0000-0000-000000000003', 'aaaaaaaa-0000-0000-0000-00000000000c', 'bbbbbbbb-0000-0000-0000-000000000003', 500);

select place, display_name, total_points, last_points, prev_place, rank_change
from public.get_leaderboard();

rollback;
