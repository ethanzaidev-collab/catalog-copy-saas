-- Changing a team's billing means calling the payment provider, and that no longer happens inside a
-- transaction: a slow answer would keep a database connection for as long as it takes, and the app has ten.
-- A lock therefore cannot keep two changes of one team apart any more. Whoever starts one writes down until
-- when it may take, and nobody else starts before that time has passed or the note is cleared.

alter table app.subscriptions add column busy_until timestamptz;
