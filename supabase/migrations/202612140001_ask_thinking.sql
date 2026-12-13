-- Ask: let the model think before it answers (14 Dec 2026).
-- `effort` is how hard it may think: 'none' (off), 'low', 'medium' or 'high'. public.ask_config() returns the whole
-- row, so the function picks the new column up with no other change. Thinking tokens are billed as output and count
-- against max_out, so max_out may now go up to 8000 (the answer itself stays at 60 words, set in the prompt).
alter table ask_private.config add column effort text not null default 'none' check (effort in ('none','low','medium','high'));
alter table ask_private.config drop constraint config_max_out_check;
alter table ask_private.config add constraint config_max_out_check check (max_out between 50 and 8000);
