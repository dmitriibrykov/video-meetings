-- CreateEnum
CREATE TYPE "meeting_file_kind" AS ENUM ('document', 'recording');

-- CreateEnum
CREATE TYPE "upload_status" AS ENUM ('pending', 'uploaded');

-- CreateEnum
CREATE TYPE "preview_state" AS ENUM ('pending', 'ready', 'failed', 'unsupported');

-- CreateTable
CREATE TABLE "meeting_files" (
    "id" UUID NOT NULL,
    "meeting_id" UUID NOT NULL,
    "uploader_id" UUID NOT NULL,
    "original_name" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "size" BIGINT NOT NULL,
    "storage_key" TEXT NOT NULL,
    "kind" "meeting_file_kind" NOT NULL,
    "upload_status" "upload_status" NOT NULL DEFAULT 'pending',
    "uploaded_at" TIMESTAMP(3),
    "preview_state" "preview_state" NOT NULL DEFAULT 'pending',
    "preview_key" TEXT,
    "preview_attempts" INTEGER NOT NULL DEFAULT 0,
    "preview_lease_until" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "meeting_files_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "meeting_files_storage_key_key" ON "meeting_files"("storage_key");

-- CreateIndex
CREATE INDEX "meeting_files_meeting_id_upload_status_created_at_idx" ON "meeting_files"("meeting_id", "upload_status", "created_at");

-- CreateIndex
CREATE INDEX "meeting_files_upload_status_created_at_idx" ON "meeting_files"("upload_status", "created_at");

-- CreateIndex
CREATE INDEX "meeting_files_preview_state_preview_lease_until_idx" ON "meeting_files"("preview_state", "preview_lease_until");

-- CreateIndex
CREATE INDEX "meeting_files_uploader_id_idx" ON "meeting_files"("uploader_id");

-- AddForeignKey
ALTER TABLE "meeting_files" ADD CONSTRAINT "meeting_files_meeting_id_fkey" FOREIGN KEY ("meeting_id") REFERENCES "meetings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meeting_files" ADD CONSTRAINT "meeting_files_uploader_id_fkey" FOREIGN KEY ("uploader_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
