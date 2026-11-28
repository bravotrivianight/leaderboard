-- DEMO DATA so you can see the leaderboard before real scores exist.
-- Run in the Supabase SQL Editor. Remove it later with demo_cleanup.sql.
--
-- Expected final standings (Nov 18 night):
--   1 Quiz Khalifa formerly Les Quizerables (41, no change)   2 Tequila Mockingbird (37, up 1)
--   3 Bee's Knees (34, down 1) and 3 "<b>Bold</b> Move" (34, up 1)  (a tie)
--   5 Wi-Fi Password Is Wrong (32, down 1)   6 Nacho Average Team (30, up 1)
--   7 Agatha Quiztie (24, down 1)            8 Set It & Forget It (17, NEW)
-- The brunch's 100 points for the Bee's Knees must NOT count.
-- "<b>Bold</b> Move" proves HTML in a team name shows as plain text.

begin;

insert into teams (id) values
  ('dddddddd-1111-0000-0000-000000000001'), ('dddddddd-1111-0000-0000-000000000002'),
  ('dddddddd-1111-0000-0000-000000000003'), ('dddddddd-1111-0000-0000-000000000004'),
  ('dddddddd-1111-0000-0000-000000000005'), ('dddddddd-1111-0000-0000-000000000006'),
  ('dddddddd-1111-0000-0000-000000000007'), ('dddddddd-1111-0000-0000-000000000008');

insert into events (id, event_date, theme, format) values
  ('dddddddd-2222-0000-0000-000000000001', '2026-11-04', 'Broadway Musicals', 'regular'),
  ('dddddddd-2222-0000-0000-000000000002', '2026-11-11', 'Host''s Fav Show',   'regular'),
  ('dddddddd-2222-0000-0000-000000000003', '2026-11-18', 'Friends',            'regular'),
  ('dddddddd-2222-0000-0000-000000000004', '2026-11-21', 'Demo Brunch',        'brunch');

-- Team 1 renamed during the Nov 18 event: shows as "Quiz Khalifa formerly Les Quizerables"
insert into team_names (team_id, name, is_current, event_id) values
  ('dddddddd-1111-0000-0000-000000000001', 'Les Quizerables', false, null),
  ('dddddddd-1111-0000-0000-000000000001', 'Quiz Khalifa',    true,  'dddddddd-2222-0000-0000-000000000003');
insert into team_names (team_id, name) values
  ('dddddddd-1111-0000-0000-000000000002', 'The Bee''s Knees'),
  ('dddddddd-1111-0000-0000-000000000003', '<b>Bold</b> Move'),
  ('dddddddd-1111-0000-0000-000000000004', 'Tequila Mockingbird'),
  ('dddddddd-1111-0000-0000-000000000005', 'Nacho Average Team'),
  ('dddddddd-1111-0000-0000-000000000006', 'Wi-Fi Password Is Wrong'),
  ('dddddddd-1111-0000-0000-000000000007', 'Agatha Quiztie'),
  ('dddddddd-1111-0000-0000-000000000008', 'Set It & Forget It');

insert into upload_batches (id, event_id, row_count) values
  ('dddddddd-3333-0000-0000-000000000001', 'dddddddd-2222-0000-0000-000000000001', 7),
  ('dddddddd-3333-0000-0000-000000000002', 'dddddddd-2222-0000-0000-000000000002', 7),
  ('dddddddd-3333-0000-0000-000000000003', 'dddddddd-2222-0000-0000-000000000003', 8),
  ('dddddddd-3333-0000-0000-000000000004', 'dddddddd-2222-0000-0000-000000000004', 1);

-- (event, team, batch, points)
insert into scores (event_id, team_id, batch_id, points)
select ('dddddddd-2222-0000-0000-00000000000' || e)::uuid,
       ('dddddddd-1111-0000-0000-00000000000' || t)::uuid,
       ('dddddddd-3333-0000-0000-00000000000' || e)::uuid,
       p
from (values
  (1,1,12),(1,2,15),(1,3,9),(1,4,11),(1,5,8),(1,6,14),(1,7,7),
  (2,1,14),(2,2,10),(2,3,13),(2,4,12),(2,5,9),(2,6,8),(2,7,11),
  (3,1,15),(3,2,9),(3,3,12),(3,4,14),(3,5,13),(3,6,10),(3,7,6),(3,8,17),
  (4,2,100)
) as v(e, t, p);

commit;

select place, display_name, total_points, last_points, prev_place, rank_change
from public.get_leaderboard();
