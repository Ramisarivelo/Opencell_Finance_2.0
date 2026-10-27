CREATE TABLE "prediction_upload" (
	"id" uuid PRIMARY KEY NOT NULL,
	"scope_id" text NOT NULL,
	"actor" text NOT NULL,
	"filename" text NOT NULL,
	"closing_date" text NOT NULL,
	"size" integer NOT NULL,
	"chunk_count" integer NOT NULL,
	"state" text DEFAULT 'OPEN' NOT NULL,
	"job_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "prediction_upload_size" CHECK ("prediction_upload"."size" > 0 AND "prediction_upload"."size" <= 104857600),
	CONSTRAINT "prediction_upload_state" CHECK ("prediction_upload"."state" IN ('OPEN','QUEUED'))
);
--> statement-breakpoint
CREATE TABLE "prediction_upload_chunk" (
	"upload_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"sha256" text NOT NULL,
	"size" integer NOT NULL,
	"sealed" jsonb NOT NULL,
	CONSTRAINT "prediction_upload_chunk_upload_id_seq_pk" PRIMARY KEY("upload_id","seq")
);
--> statement-breakpoint
ALTER TABLE "prediction_upload_chunk" ADD CONSTRAINT "prediction_upload_chunk_upload_id_prediction_upload_id_fk" FOREIGN KEY ("upload_id") REFERENCES "public"."prediction_upload"("id") ON DELETE cascade ON UPDATE no action;