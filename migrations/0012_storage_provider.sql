-- Which store holds each video's files: 'r2' or 'b2'. Videos uploaded before this are in R2,
-- and stay there: switching STORAGE_PROVIDER never moves or copies a file.
ALTER TABLE assets ADD COLUMN storage TEXT NOT NULL DEFAULT 'r2';
