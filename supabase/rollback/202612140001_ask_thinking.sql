-- Undo 202612140001_ask_thinking.sql. Put max_out back under 2000 first if it was raised.
update ask_private.config set max_out = least(max_out, 2000);
alter table ask_private.config drop constraint config_max_out_check;
alter table ask_private.config add constraint config_max_out_check check (max_out between 50 and 2000);
alter table ask_private.config drop column effort;
