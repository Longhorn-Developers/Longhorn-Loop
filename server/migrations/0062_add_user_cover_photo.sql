-- Migration 0062: a person's own cover photo
--
-- cover_photo_url: the picture across the top of their profile, uploaded through
--   PATCH /users/me/profile (multipart `cover`). NULL draws the plain cover band.

ALTER TABLE users ADD COLUMN cover_photo_url TEXT;
