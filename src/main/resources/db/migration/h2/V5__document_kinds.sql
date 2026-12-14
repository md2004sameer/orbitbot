ALTER TABLE ${appSchema}.documents ADD COLUMN document_kind VARCHAR(16) NOT NULL DEFAULT 'note';
ALTER TABLE ${appSchema}.documents ADD CONSTRAINT ck_document_kind CHECK (document_kind IN ('note', 'project', 'folder'));
