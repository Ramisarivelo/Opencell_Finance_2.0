ALTER TABLE "prediction_t15_batch" ADD COLUMN "revision" integer NOT NULL GENERATED ALWAYS AS IDENTITY (sequence name "prediction_t15_batch_revision_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1);
--> statement-breakpoint
ALTER TABLE prediction_t15_register ADD COLUMN engine_manifest_sha256 text;
