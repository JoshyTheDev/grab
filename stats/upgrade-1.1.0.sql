-- Only for a database created by the first Worker. New databases use schema.sql alone.
ALTER TABLE totals ADD COLUMN day_files INTEGER NOT NULL DEFAULT 0;
ALTER TABLE totals ADD COLUMN day_bytes INTEGER NOT NULL DEFAULT 0;
