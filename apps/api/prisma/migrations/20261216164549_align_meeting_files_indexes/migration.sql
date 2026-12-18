-- DropIndex
DROP INDEX "meeting_files_meeting_id_upload_status_created_at_idx";

-- DropIndex
DROP INDEX "meeting_files_preview_state_preview_lease_until_idx";

-- CreateIndex
CREATE INDEX "meeting_files_meeting_id_upload_status_uploaded_at_idx" ON "meeting_files"("meeting_id", "upload_status", "uploaded_at");

-- CreateIndex
CREATE INDEX "meeting_files_upload_status_preview_state_preview_lease_unt_idx" ON "meeting_files"("upload_status", "preview_state", "preview_lease_until");
