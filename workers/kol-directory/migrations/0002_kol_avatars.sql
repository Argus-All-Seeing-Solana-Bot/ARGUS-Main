ALTER TABLE kols ADD COLUMN avatar_data TEXT CHECK (avatar_data IS NULL OR length(avatar_data) <= 8192);
ALTER TABLE kols ADD COLUMN avatar_version TEXT;
