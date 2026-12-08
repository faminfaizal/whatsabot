-- 005_group_msg_id: the WhatsApp message id of each registration's summary in the admin group, so an approver can
-- decide by replying to the summary instead of typing its ref (agreed with Min 2026-12-08; amends research W15).
-- Durable because a request can wait up to 30 days and the bot restarts in between (constitution IV justification in
-- specs/002-whatsapp-registration/data-model.md). Statements are separated by lines containing only "--;;".
-- Never edit this file once applied.

ALTER TABLE alphabot.registrations
  ADD COLUMN group_msg_id VARCHAR(64) NULL AFTER group_posted_at,
  ADD KEY ix_registrations_group_msg (group_msg_id)
