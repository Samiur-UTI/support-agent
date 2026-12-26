-- While the model is away, pickup leaves messages alone whose sender already got a holding text. So it needs to see that time.
-- It still can't read what a customer wrote. The release before this one doesn't use it, so a rollback works.
grant select (holding_sent_at) on messages to app_pickup;
